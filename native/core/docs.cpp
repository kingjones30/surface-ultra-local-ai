// Document collections: files in, passages out. The files are those of the Electron edition (chunks.json and
// vectors.f32), so existing collections open. The models that turn text into vectors and put passages in order are the
// AI services on this PC.
#include "docs.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <functional>

#include "docs_rules.h"
#include "docs_text.h"
#include "logic.h"
#include "loopback.h"
#include "paths.h"
#include "sandbox.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {

namespace {

// An answer of the services that was not usable. status 0: no HTTP answer at all.
struct DocsFailure : os::Failure {
  int status = 0;
  DocsFailure(int status, const string& message) : os::Failure(message), status(status) {}
};

string shown(const Json& v) {  // a plain value as text; the caller refuses lists and objects
  if (!v || v.is(Json::Null)) return {};
  if (v.is(Json::String)) return v.string();
  if (v.is(Json::Number) || v.is(Json::Bool)) return v.dump();
  fail("That argument is not valid.");
}

constexpr long long kIndexMost = 1ll << 32;

wstring docsRoot(const Core& c) { return os::join(c.places.local, L"docs"); }

bool collectionIdOk(std::string_view id) {
  if (id.size() < 1 || id.size() > 80) return false;
  for (char c : id) {
    if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-') continue;
    return false;
  }
  return true;
}

wstring collectionDir(const wstring& root, const string& id) {
  if (!collectionIdOk(id)) fail("That collection id is not valid.");
  const wstring base = os::fullPath(root), dir = os::fullPath(os::join(root, os::wide(id)));
  const wstring prefix = base.back() == L'\\' ? base : base + L"\\";
  if (dir.size() < prefix.size() || !os::sameText(std::wstring_view(dir).substr(0, prefix.size()), prefix))
    fail("That collection id is not valid.");
  return dir;
}

// The collection's folder, refusing links on the way.
wstring assertCollectionFolder(const wstring& root, const string& id) {
  const wstring dir = collectionDir(root, id);
  const os::FileInfo atRoot = os::info(root);
  if (atRoot.there && atRoot.link) fail("The documents folder is a link, so nothing was changed.");
  const os::FileInfo atDir = os::info(dir);
  if (atDir.there && atDir.link) fail("That collection folder is a link, so nothing was changed.");
  return dir;
}

struct StoredChunk {
  string id, fileId, fileName, text;
  int page = 0, pageEnd = 0;
};

struct StoredFile {
  string id, name, path, status, error;
  int pages = -1;  // -1: none
  long long chunks = 0;
  double seconds = 0;
  string updatedAt;
};

struct Collection {
  string id, name, createdAt, updatedAt;
  long long dim = 0;  // 0: none
  vector<StoredFile> files;
  vector<StoredChunk> chunks;
};

Json pageJson(int page) { return page == 0 ? Json() : Json(page); }

Json chunkJson(const StoredChunk& c) {
  return Json::object({{"id", c.id},
                       {"fileId", c.fileId},
                       {"fileName", c.fileName},
                       {"page", pageJson(c.page)},
                       {"pageEnd", pageJson(c.pageEnd)},
                       {"text", c.text}});
}

Json fileJson(const StoredFile& f) {
  return Json::object({{"id", f.id},
                       {"name", f.name},
                       {"path", f.path},
                       {"status", f.status},
                       {"error", f.error.empty() ? Json() : Json(f.error)},
                       {"pages", f.pages < 0 ? Json() : Json(f.pages)},
                       {"chunks", f.chunks},
                       {"seconds", f.seconds},
                       {"updatedAt", f.updatedAt}});
}

Json dataJson(const Collection& data) {
  Json files = Json::array(), chunks = Json::array();
  for (const StoredFile& f : data.files) files.push(fileJson(f));
  for (const StoredChunk& c : data.chunks) chunks.push(chunkJson(c));
  return Json::object({{"id", data.id},
                       {"name", data.name},
                       {"createdAt", data.createdAt},
                       {"updatedAt", data.updatedAt},
                       {"dim", data.dim ? Json(data.dim) : Json()},
                       {"files", files},
                       {"chunks", chunks}});
}

int pageOf(const Json& v) { return v.is(Json::Number) ? v.integer(-1) : 0; }

bool readChunk(const Json& j, StoredChunk& out) {
  if (!j.is(Json::Object)) return false;
  if (!j["id"].is(Json::String) || !j["fileId"].is(Json::String) || !j["fileName"].is(Json::String) ||
      !j["text"].is(Json::String))
    return false;
  if (j["page"] && !j["page"].is(Json::Number) && !j["page"].is(Json::Null)) return false;
  if (j["pageEnd"] && !j["pageEnd"].is(Json::Number) && !j["pageEnd"].is(Json::Null)) return false;
  out = StoredChunk{j["id"].string(), j["fileId"].string(), j["fileName"].string(), j["text"].string(),
                    pageOf(j["page"]), pageOf(j["pageEnd"])};
  return true;
}

bool readFileEntry(const Json& j, StoredFile& out) {
  if (!j.is(Json::Object)) return false;
  if (!j["id"].is(Json::String) || !j["name"].is(Json::String) || !j["path"].is(Json::String) ||
      !j["status"].is(Json::String))
    return false;
  if (j["error"] && !j["error"].is(Json::String) && !j["error"].is(Json::Null)) return false;
  StoredFile f;
  f.id = j["id"].string();
  f.name = j["name"].string();
  f.path = j["path"].string();
  f.status = j["status"].string();
  f.error = j["error"].is(Json::String) ? j["error"].string() : string();
  f.pages = j["pages"].is(Json::Number) ? j["pages"].integer(-1) : -1;
  f.chunks = j["chunks"].is(Json::Number) ? static_cast<long long>(j["chunks"].number(0)) : 0;
  f.seconds = j["seconds"].number(0);
  f.updatedAt = j["updatedAt"].string();
  out = std::move(f);
  return true;
}

bool readCollection(const Json& j, Collection& out) {
  if (!j.is(Json::Object)) return false;
  if (!j["id"].is(Json::String) || !j["name"].is(Json::String) || !j["createdAt"].is(Json::String) ||
      !j["updatedAt"].is(Json::String))
    return false;
  if (j["dim"] && !j["dim"].is(Json::Number) && !j["dim"].is(Json::Null)) return false;
  if (!j["files"].is(Json::Array) || !j["chunks"].is(Json::Array)) return false;
  Collection data;
  data.id = j["id"].string();
  data.name = j["name"].string();
  data.createdAt = j["createdAt"].string();
  data.updatedAt = j["updatedAt"].string();
  data.dim = j["dim"].is(Json::Number) ? static_cast<long long>(j["dim"].number(0)) : 0;
  if (data.dim < 0 || data.dim > 100000) return false;
  for (const Json& f : j["files"].items()) {
    StoredFile file;
    if (!readFileEntry(f, file)) return false;
    data.files.push_back(std::move(file));
  }
  for (const Json& c : j["chunks"].items()) {
    StoredChunk chunk;
    if (!readChunk(c, chunk)) return false;
    data.chunks.push_back(std::move(chunk));
  }
  out = std::move(data);
  return true;
}

// The version before stays beside it.
void writeKeeping(const wstring& file, std::string_view data) {
  string old;
  if (os::readFile(file, old, kIndexMost)) os::writeFile(file + L".bak", old);
  if (!os::writeFile(file, data)) fail("The collection could not be saved: " + os::errorText());
}

void saveCollection(const wstring& root, const Collection& data, const vector<float>& vectors) {
  if (data.dim > 0 && vectors.size() != static_cast<size_t>(data.dim) * data.chunks.size())
    fail("The index vectors do not match the passages.");
  const wstring dir = assertCollectionFolder(root, data.id);
  if (!os::makeFolders(dir)) fail("The collection could not be saved: " + os::errorText());
  writeKeeping(os::join(dir, L"chunks.json"), dataJson(data).dump(2));
  if (data.dim > 0) {
    writeKeeping(os::join(dir, L"vectors.f32"),
        {reinterpret_cast<const char*>(vectors.data()), vectors.size() * sizeof(float)});
  }
}

struct Loaded {
  Collection data;
  vector<float> vectors;
};

bool readChunks(const wstring& file, Collection& out) {
  string raw;
  Json parsed;
  return os::readFile(file, raw, kIndexMost) && Json::parse(raw, parsed) && readCollection(parsed, out);
}

Loaded loadCollection(const wstring& root, const string& id) {
  Loaded out;
  const wstring dir = assertCollectionFolder(root, id), chunks = os::join(dir, L"chunks.json");
  if (!readChunks(chunks, out.data)) fail("That collection is not on this PC.");
  if (!out.data.dim || out.data.chunks.empty()) return out;
  string flat;
  if (!os::readFile(os::join(dir, L"vectors.f32"), flat, kIndexMost))
    fail("The index vectors are missing. Re-index this collection.");
  const auto fits = [&](const Collection& c) {
    return flat.size() == static_cast<size_t>(c.dim) * c.chunks.size() * sizeof(float);
  };
  // The passages are written first. When the app ended before the vectors were, the passages before them still fit.
  if (Collection before; !fits(out.data) && readChunks(chunks + L".bak", before) && fits(before))
    out.data = std::move(before);
  if (!fits(out.data)) fail("The index file does not match its passages. Re-index this collection.");
  out.vectors.resize(flat.size() / sizeof(float));
  memcpy(out.vectors.data(), flat.data(), flat.size());
  return out;
}

Json summaryJson(const Collection& data) {
  Json files = Json::array();
  for (const StoredFile& f : data.files) files.push(fileJson(f));
  return Json::object({{"id", data.id},
                       {"name", data.name},
                       {"createdAt", data.createdAt},
                       {"updatedAt", data.updatedAt},
                       {"dim", data.dim ? Json(data.dim) : Json()},
                       {"chunks", static_cast<long long>(data.chunks.size())},
                       {"files", files}});
}

vector<Collection> listCollections(const wstring& root) {
  vector<Collection> out;
  if (!os::isFolder(root)) return out;
  for (const os::Entry& e : os::list(root)) {
    if (e.info.link) continue;
    Collection data;
    if (!readChunks(os::join(os::join(root, e.name), L"chunks.json"), data)) continue;
    if (data.id != os::utf8(e.name)) continue;
    out.push_back(std::move(data));
  }
  std::sort(out.begin(), out.end(), [](const Collection& a, const Collection& b) {
    return a.createdAt != b.createdAt ? a.createdAt < b.createdAt : a.name < b.name;
  });
  return out;
}

string trimJs(const string& s) {  // all of Unicode's blanks, not only those of ASCII
  const wstring wide = docs_text::decodeUtf8(s);
  size_t from = 0, to = wide.size();
  while (from < to && docs_rules::isSpace(wide[from])) from++;
  while (to > from && docs_rules::isSpace(wide[to - 1])) to--;
  return docs_text::encodeUtf8(wide.substr(from, to - from));
}

Collection createCollection(const wstring& root, const string& name, const string& id) {
  const string trimmed = trimJs(name);
  if (trimmed.empty()) fail("Type a name first.");
  const double now = os::nowMs();
  Collection data;
  data.id = id.empty() ? os::newId() : id;
  data.name = trimmed;
  data.createdAt = os::isoTime(now);
  data.updatedAt = data.createdAt;
  saveCollection(root, data, {});
  return data;
}

bool containsLink(const wstring& dir) {
  for (const os::Entry& e : os::list(dir)) {
    if (e.info.link) return true;
    if (e.info.folder && containsLink(os::join(dir, e.name))) return true;
  }
  return false;
}

// ---- the services on this PC's loopback

string serviceError(int status, const string& body) {
  Json parsed;
  if (Json::parse(body, parsed) && parsed.is(Json::Object) && parsed["detail"]) {
    if (parsed["detail"].is(Json::String)) return parsed["detail"].string();
    return parsed["detail"].dump();
  }
  const wstring wide = docs_text::decodeUtf8(body);
  size_t from = 0, to = wide.size();  // 300 characters at most
  while (from < to && docs_rules::isSpace(wide[from])) from++;
  while (to > from && docs_rules::isSpace(wide[to - 1])) to--;
  const string text = docs_text::encodeUtf8(wstring(wide.substr(from, to - from)).substr(0, 300));
  if (!text.empty()) return "The services answered " + std::to_string(status) + ": " + text;
  return "The services answered " + std::to_string(status) + ".";
}

int servicesPort(const Core& c) { return c.services().port; }

// Throws when the services are not usable.
void checkHealth(const Core& c) {
  const int port = servicesPort(c);
  const HttpAnswer a = loopback_http("GET", port, "/health", {}, {.timeout_ms = 4000});
  if (a.timed_out) throw DocsFailure(0, "Not reachable: the services did not answer in time.");
  if (!a.status) throw DocsFailure(0, "Not reachable: the services did not answer.");
  if (a.status != 200) throw DocsFailure(a.status, serviceError(a.status, a.body));
  Json health;
  if (!Json::parse(a.body, health) || !health.is(Json::Object))
    throw DocsFailure(0, "Not reachable: the services answered, but not in JSON.");
  if (health["status"].string() != "ok" || port <= 0 || port > 65535)
    throw DocsFailure(0, "The services are not running.");
}

struct EmbedResult {
  vector<vector<float>> vectors;
  size_t dim = 0;
  string model, backend;
  bool hasModel = false, hasBackend = false;
};

EmbedResult parseEmbeddings(const Json& body) {
  EmbedResult out;
  if (!body.is(Json::Object)) throw DocsFailure(0, "The embedding service returned something that was not JSON.");
  const Json& data = body["data"];
  if (!data.is(Json::Array)) throw DocsFailure(0, "The embedding service did not return vectors.");
  vector<Json> rows = data.items();
  std::sort(rows.begin(), rows.end(), [](const Json& a, const Json& b) {
    return a["index"].number(0) < b["index"].number(0);
  });
  for (const Json& row : rows) {
    const Json& list = row["embedding"];
    if (!list.is(Json::Array)) throw DocsFailure(0, "The embedding service returned a vector that was not numbers.");
    vector<float> vector;
    for (const Json& n : list.items()) {
      if (!n.is(Json::Number) || !std::isfinite(n.number(0)))
        throw DocsFailure(0, "The embedding service returned a vector that was not numbers.");
      vector.push_back(static_cast<float>(n.number(0)));
    }
    out.vectors.push_back(std::move(vector));
  }
  if (body["model"].is(Json::String)) {
    out.model = body["model"].string();
    out.hasModel = true;
  }
  if (body["backend"].is(Json::String)) {
    out.backend = body["backend"].string();
    out.hasBackend = true;
  }
  return out;
}

EmbedResult postEmbeddings(const Core& c, const vector<string>& texts, const char* inputType) {
  checkHealth(c);
  const int port = servicesPort(c);
  Json inputs = Json::array();
  for (const string& text : texts) inputs.push(text);
  const string payload = Json::object({{"input", inputs}, {"input_type", inputType}}).dump();
  const HttpAnswer a = loopback_http("POST", port, "/v1/embeddings", payload, {.timeout_ms = 300000});
  if (a.timed_out) throw DocsFailure(0, "The services did not answer in time.");
  if (!a.status) throw DocsFailure(0, "Could not reach the services.");
  if (a.status != 200) throw DocsFailure(a.status, serviceError(a.status, a.body));
  Json parsed;
  if (!Json::parse(a.body, parsed)) parsed = Json();
  EmbedResult out = parseEmbeddings(parsed);
  if (out.vectors.size() != texts.size())
    throw DocsFailure(0, "The embedding service returned a different number of vectors than texts.");
  out.dim = out.vectors.empty() ? 0 : out.vectors[0].size();
  if (!out.dim) throw DocsFailure(0, "The embedding service returned vectors of different sizes.");
  for (const vector<float>& v : out.vectors) {
    if (v.size() != out.dim) throw DocsFailure(0, "The embedding service returned vectors of different sizes.");
  }
  return out;
}

// Missing is not a number, null is zero, text is read when it is a plain number.
double jsNumberValue(const Json& v) {
  if (!v || v.is(Json::Null)) return 0;
  if (v.is(Json::Bool)) return v.boolean() ? 1 : 0;
  if (v.is(Json::Number)) return v.number(std::numeric_limits<double>::quiet_NaN());
  if (v.is(Json::String)) {
    const string t = trimJs(v.string());
    if (t.empty()) return 0;
    char* end = nullptr;
    const double n = strtod(t.c_str(), &end);
    if (end != t.c_str() + t.size()) return std::numeric_limits<double>::quiet_NaN();
    return n;
  }
  return std::numeric_limits<double>::quiet_NaN();  // a list or object is never a re-rank number
}

double jsNumber(const Json& parent, const char* key) {
  for (const auto& [k, v] : parent.members()) {
    if (k == key) return jsNumberValue(v);
  }
  return std::numeric_limits<double>::quiet_NaN();
}

struct RerankResult {
  bool ok = false;
  string model, backend, error;
  bool hasModel = false, hasBackend = false, hasResults = false;
  vector<docs_rules::RerankRow> results;
};

RerankResult postRerank(const Core& c, const string& question, const vector<string>& documents) {
  RerankResult out;
  const int port = servicesPort(c);
  Json docs = Json::array();
  for (const string& d : documents) docs.push(d);
  const string payload = Json::object({{"query", question}, {"documents", docs}}).dump();
  const HttpAnswer a = loopback_http("POST", port, "/v1/rerank", payload, {.timeout_ms = 300000});
  if (a.timed_out) {
    out.error = "Could not reach the services: The services did not answer in time.";
    return out;
  }
  if (!a.status) {
    out.error = "Could not reach the services.";
    return out;
  }
  if (a.status != 200) {
    out.error = serviceError(a.status, a.body);
    return out;
  }
  Json parsed;
  if (!Json::parse(a.body, parsed) || !parsed.is(Json::Object)) {
    out.error = "Could not reach the services: the re-rank answer was not JSON.";
    return out;
  }
  out.ok = true;
  if (parsed["model"].is(Json::String)) {
    out.model = parsed["model"].string();
    out.hasModel = true;
  }
  if (parsed["backend"].is(Json::String)) {
    out.backend = parsed["backend"].string();
    out.hasBackend = true;
  }
  const Json& results = parsed["results"];
  if (!results) return out;
  if (!results.is(Json::Array)) {
    out.ok = false;
    out.error = "Could not reach the services: the re-rank answer was not a list.";
    return out;
  }
  out.hasResults = true;
  for (const Json& row : results.items()) {
    if (!row.is(Json::Object)) continue;
    out.results.push_back({jsNumber(row, "index"), jsNumber(row, "relevance_score")});
  }
  return out;
}

// ---- reading files in

struct Draft {
  wstring text;
  int page = 0, pageEnd = 0, depth = 0;
};

struct Embedded {
  vector<docs_rules::DraftChunk> chunks;
  vector<float> flat;
  size_t dim = 0;
  string model, backend;
  bool hasModel = false, hasBackend = false;
};

EmbedResult embedOne(const Core& c, const string& text) {
  return postEmbeddings(c, {text}, "document");
}

// Too-long pieces are split in halves until the embedder takes them.
Embedded embedPieces(const Core& c, vector<Draft> pending, const std::function<void(size_t, size_t)>& onOne = {}) {
  Embedded out;
  vector<vector<float>> vecs;
  while (!pending.empty()) {
    Draft item = std::move(pending.front());
    pending.erase(pending.begin());
    if (onOne) onOne(out.chunks.size(), out.chunks.size() + pending.size() + 1);
    try {
      EmbedResult one = embedOne(c, docs_text::encodeUtf8(item.text));
      if (one.vectors.empty() || one.vectors[0].empty())
        throw DocsFailure(0, "The embedding service returned an empty vector.");
      if (out.dim && one.vectors[0].size() != out.dim)
        throw DocsFailure(0, "The embedding service changed vector size mid-file.");
      out.dim = one.vectors[0].size();
      out.model = one.model;
      out.backend = one.backend;
      out.hasModel = one.hasModel;
      out.hasBackend = one.hasBackend;
      docs_rules::DraftChunk chunk;
      chunk.text = std::move(item.text);
      chunk.page = item.page;
      chunk.pageEnd = item.pageEnd;
      out.chunks.push_back(std::move(chunk));
      vecs.push_back(std::move(one.vectors[0]));
    } catch (const DocsFailure& e) {
      const bool tooLong = e.status == 400 && item.depth < 3 && item.text.size() > 80;
      if (!tooLong) throw;
      const size_t mid = item.text.size() / 2;
      wstring left = docs_rules::trim(item.text.substr(0, mid));
      wstring right = docs_rules::trim(item.text.substr(mid));
      if (!right.empty()) pending.insert(pending.begin(), {right, item.page, item.pageEnd, item.depth + 1});
      if (!left.empty()) pending.insert(pending.begin(), {left, item.page, item.pageEnd, item.depth + 1});
    }
  }
  out.flat.resize(vecs.size() * out.dim);
  for (size_t i = 0; i < vecs.size(); i++) {
    if (!vecs[i].empty()) memcpy(out.flat.data() + i * out.dim, vecs[i].data(), vecs[i].size() * 4);
  }
  return out;
}

vector<float> replaceFile(Collection& data, const vector<float>& vectors, const string& fileId,
                           const vector<StoredChunk>& fresh, const vector<float>& freshFlat, size_t dim) {
  vector<size_t> keep;
  for (size_t i = 0; i < data.chunks.size(); i++) {
    if (data.chunks[i].fileId != fileId) keep.push_back(i);
  }
  const size_t oldDim = data.dim ? static_cast<size_t>(data.dim) : dim;
  vector<float> kept(keep.size() * oldDim, 0);
  if (oldDim && vectors.size() >= data.chunks.size() * oldDim) {
    for (size_t dst = 0; dst < keep.size(); dst++) {
      memcpy(kept.data() + dst * oldDim, vectors.data() + keep[dst] * oldDim, oldDim * 4);
    }
  }
  vector<float> merged(kept.size() + freshFlat.size(), 0);
  if (!kept.empty()) memcpy(merged.data(), kept.data(), kept.size() * 4);
  if (!freshFlat.empty()) memcpy(merged.data() + kept.size(), freshFlat.data(), freshFlat.size() * 4);
  vector<StoredChunk> keptChunks;
  for (size_t i : keep) keptChunks.push_back(data.chunks[i]);
  for (const StoredChunk& c : fresh) keptChunks.push_back(c);
  data.chunks = std::move(keptChunks);
  if (!data.chunks.empty()) data.dim = static_cast<long long>(dim ? dim : oldDim);
  return merged;
}

string docKind(const string& name) {
  const size_t dot = name.find_last_of('.');
  const string ext = dot == string::npos ? string() : name.substr(dot);
  string lower;
  for (char c : ext) lower += static_cast<char>(c >= 'A' && c <= 'Z' ? c + 32 : c);
  if (lower == ".pdf") return "pdf";
  if (lower == ".docx") return "docx";
  if (lower == ".md" || lower == ".markdown") return "md";
  if (lower == ".txt") return "txt";
  if (lower == ".html" || lower == ".htm") return "html";
  return {};
}

struct Progress {
  string collectionId, fileName, phase, error;
  int pages = -1;
  long long chunks = 0, embedded = 0;
  double seconds = 0;
};

Json progressJson(const Progress& p) {
  Json out =
      Json::object({{"collectionId", p.collectionId},
                    {"fileName", p.fileName},
                    {"phase", p.phase},
                    {"pages", p.pages < 0 ? Json() : Json(p.pages)},
                    {"chunks", p.chunks},
                    {"embedded", p.embedded},
                    {"seconds", floor(p.seconds * 100 + .5) / 100}});
  if (!p.error.empty()) out.set("error", p.error);
  return out;
}

struct DocRead {
  Docs& docs;
  Core& c;
  string collectionId, name, sourcePath, bytes;
  double started = 0;
  Progress report;
  string fileId;
  Collection data;
  vector<float> vectors;

  StoredFile fail(const string& message, int pages) {
    StoredFile file;
    file.id = fileId;
    file.name = name;
    file.path = sourcePath;
    file.status = "error";
    file.error = message;
    file.pages = pages;
    file.chunks = 0;
    for (const StoredChunk& chunk : data.chunks) {
      if (chunk.fileId == fileId) file.chunks++;
    }
    file.seconds = floor((os::nowMs() - started) / 10 + .5) / 100;
    file.updatedAt = os::isoTime(os::nowMs());
    vector<StoredFile> kept;
    for (const StoredFile& f : data.files) {
      if (f.id != fileId) kept.push_back(f);
    }
    kept.push_back(file);
    data.files = std::move(kept);
    data.updatedAt = file.updatedAt;
    saveCollection(docsRoot(c), data, vectors);
    report.phase = "error";
    report.pages = pages;
    report.chunks = file.chunks;
    report.seconds = file.seconds;
    report.error = message;
    c.push("docs:progress", progressJson(report));
    return file;
  }
};

bool readInSandbox(std::string_view kind, std::string_view bytes, vector<docs_text::Part>& out, string& error) {
  const sandbox::Result r = sandbox::run(string(kind), bytes, 180000, size_t{256} << 20);
  Json parts;
  if (r.ok && Json::parse(r.data, parts)) {
    for (const Json& p : parts.items()) out.push_back({p[0].integer(), p[1].string()});
    return true;
  }
  error = r.error.empty() ? "This file could not be read. It may be damaged." : r.error;
  return false;
}

StoredFile addDocument(Docs& docs, Core& c, const string& collectionId, const string& name, const string& sourcePath,
                       const string& bytes, const string& fileIdIn) {
  DocRead r{docs, c, collectionId, name, sourcePath, bytes, os::nowMs()};
  r.report = {collectionId, name, "reading", {}, -1, 0, 0, 0};
  r.fileId = fileIdIn;
  Loaded loaded = loadCollection(docsRoot(c), collectionId);
  r.data = std::move(loaded.data);
  r.vectors = std::move(loaded.vectors);
  const StoredFile* existing = nullptr;
  for (const StoredFile& f : r.data.files) {
    if ((!r.fileId.empty() && f.id == r.fileId) || (r.fileId.empty() && f.path == sourcePath)) existing = &f;
  }
  if (existing) r.fileId = existing->id;
  if (r.fileId.empty()) r.fileId = os::newId();
  r.report.phase = "reading";
  c.push("docs:progress", progressJson(r.report));
  try {
    const string kind = docKind(name);
    if (kind.empty()) return r.fail("Use a PDF, Word, Markdown, text, or HTML file.", -1);
    vector<docs_text::Part> parts;
    string textError;
    if (!(docs.readText ? docs.readText : readInSandbox)(kind, bytes, parts, textError)) return r.fail(textError, -1);
    int pages = -1;
    if (kind == "pdf") {
      for (const docs_text::Part& part : parts) {
        if (part.page > pages) pages = part.page;
      }
    }
    vector<docs_rules::TextPart> textParts;
    for (const docs_text::Part& part : parts) {
      docs_rules::TextPart in;
      in.page = part.page;
      in.text = docs_text::decodeUtf8(part.text);
      textParts.push_back(std::move(in));
    }
    wstring joined;
    for (const docs_rules::TextPart& part : textParts) joined += part.text;
    if (docs_rules::trim(joined).empty()) return r.fail("No text found in this file.", pages);
    vector<docs_rules::DraftChunk> drafts =
        docs_rules::chunkDocument(textParts, {docs_rules::kChunkTargetTokens, docs_rules::kChunkOverlapTokens,
                                              docs_rules::kChunkMaxTokens});
    if (drafts.empty()) return r.fail("No text found in this file.", pages);
    r.report.phase = "embedding";
    r.report.pages = pages;
    r.report.chunks = static_cast<long long>(drafts.size());
    c.push("docs:progress", progressJson(r.report));
    vector<Draft> pending;
    for (const docs_rules::DraftChunk& d : drafts) pending.push_back({d.text, d.page, d.pageEnd, 0});
    Embedded embedded = embedPieces(c, std::move(pending), [&](size_t done, size_t total) {
      r.report.phase = "embedding";
      r.report.pages = pages;
      r.report.chunks = static_cast<long long>(total);
      r.report.embedded = static_cast<long long>(done);
      c.push("docs:progress", progressJson(r.report));
    });
    if (r.data.dim && static_cast<long long>(embedded.dim) != r.data.dim)
      return r.fail("The embedding size does not match this collection. Re-index the other files before adding this one.",
                    pages);
    vector<StoredChunk> stored;
    for (const docs_rules::DraftChunk& d : embedded.chunks) {
      StoredChunk chunk;
      chunk.id = os::newId();
      chunk.fileId = r.fileId;
      chunk.fileName = name;
      chunk.page = d.page;
      chunk.pageEnd = d.pageEnd;
      chunk.text = docs_text::encodeUtf8(d.text);
      stored.push_back(std::move(chunk));
    }
    vector<float> merged =
        replaceFile(r.data, r.vectors, r.fileId, stored, embedded.flat, embedded.dim);
    StoredFile file;
    file.id = r.fileId;
    file.name = name;
    file.path = sourcePath;
    file.status = "ready";
    file.pages = pages;
    file.chunks = static_cast<long long>(stored.size());
    file.seconds = floor((os::nowMs() - r.started) / 10 + .5) / 100;
    file.updatedAt = os::isoTime(os::nowMs());
    vector<StoredFile> kept;
    for (const StoredFile& f : r.data.files) {
      if (f.id != r.fileId) kept.push_back(f);
    }
    kept.push_back(file);
    r.data.files = std::move(kept);
    r.data.updatedAt = file.updatedAt;
    r.data.dim = static_cast<long long>(embedded.dim);
    saveCollection(docsRoot(c), r.data, merged);
    r.report.phase = "done";
    r.report.chunks = file.chunks;
    r.report.embedded = file.chunks;
    r.report.seconds = file.seconds;
    c.push("docs:progress", progressJson(r.report));
    return file;
  } catch (const std::exception& e) {
    return r.fail(e.what(), -1);
  }
}

string safeName(const string& name) {
  const size_t cut = name.find_last_of("/\\");
  string base = cut == string::npos ? name : name.substr(cut + 1);
  if (base.empty()) base = "document";
  string cleaned;
  for (char c : base) {
    const bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' ||
                    c == '_' || c == ' ' || c == '-';
    cleaned += ok ? c : '_';
  }
  if (cleaned.size() > 120) cleaned.resize(120);
  return cleaned.empty() ? "document" : cleaned;
}

struct Found {
  Json passages = Json::array();
  string embedModel, embedBackend, rerankModel, rerankBackend;
  bool hasEmbedModel = false, hasEmbedBackend = false, hasRerankModel = false, hasRerankBackend = false;
};

Found retrievePassages(Core& c, const string& collectionId, const string& question) {
  Loaded loaded = loadCollection(docsRoot(c), collectionId);
  if (loaded.data.chunks.empty() || !loaded.data.dim)
    fail("This collection has no passages yet. Add a document that contains text.");
  const size_t dim = static_cast<size_t>(loaded.data.dim);
  EmbedResult embedded = postEmbeddings(c, {question}, "query");
  if (embedded.dim != dim || embedded.vectors.empty())
    fail("The embedding size does not match this collection. Re-index it.");
  const vector<docs_rules::ScoredIndex> top =
      docs_rules::cosineTopK(embedded.vectors[0], loaded.vectors, dim, docs_rules::kCosineK);
  if (top.empty()) fail("No passages matched.");
  vector<size_t> candidates;
  vector<string> documents;
  for (const docs_rules::ScoredIndex& row : top) {
    candidates.push_back(row.index);
    documents.push_back(loaded.data.chunks[row.index].text);
  }
  RerankResult ranked = postRerank(c, question, documents);
  if (!ranked.ok || !ranked.hasResults)
    fail(ranked.error.empty() ? "The services did not re-rank these passages." : ranked.error);
  const vector<docs_rules::MappedRank> picked = docs_rules::mapRerank(candidates, ranked.results, docs_rules::kRerankK);
  Found out;
  int n = 0;
  for (const docs_rules::MappedRank& row : picked) {
    const StoredChunk& chunk = loaded.data.chunks[row.chunkIndex];
    Json passage = Json::object({{"n", ++n},
                                 {"chunkId", chunk.id},
                                 {"fileName", chunk.fileName},
                                 {"page", pageJson(chunk.page)},
                                 {"pageEnd", pageJson(chunk.pageEnd)},
                                 {"text", chunk.text},
                                 {"score", std::isfinite(row.score) ? Json(row.score) : Json()}});
    out.passages.push(passage);
  }
  if (!out.passages.items().size()) fail("No passages matched.");
  out.embedModel = embedded.model;
  out.embedBackend = embedded.backend;
  out.hasEmbedModel = embedded.hasModel;
  out.hasEmbedBackend = embedded.hasBackend;
  out.rerankModel = ranked.model;
  out.rerankBackend = ranked.backend;
  out.hasRerankModel = ranked.hasModel;
  out.hasRerankBackend = ranked.hasBackend;
  return out;
}

wstring copyOriginal(const wstring& root, const string& collectionId, const string& fileId, const string& name,
                     const string& bytes) {
  for (char c : fileId) {
    if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-') continue;
    fail("That file id is not valid.");
  }
  if (fileId.empty() || fileId.size() > 80) fail("That file id is not valid.");
  const wstring dir = os::join(collectionDir(root, collectionId), L"originals\\" + os::wide(fileId));
  if (!os::makeFolders(dir)) fail("The file could not be saved: " + os::errorText());
  const wstring dest = os::join(dir, os::wide(safeName(name)));
  if (!os::writeFile(dest, bytes)) fail("The file could not be saved: " + os::errorText());
  return dest;
}

void removeCollection(const wstring& root, const string& id) {
  const wstring dir = assertCollectionFolder(root, id);
  if (!os::isFile(os::join(dir, L"chunks.json")) && !os::isFolder(dir))
    fail("That collection is not on this PC.");
  if (!os::info(dir).there) fail("That collection is not on this PC.");
  if (containsLink(dir)) fail("That collection contains a link, so it was not removed.");
  if (!os::removeTree(dir)) fail("The collection was not removed: " + os::errorText());
}

// ---- the calls

Json attempt(const std::function<Json()>& fn) {
  try {
    return fn();
  } catch (const std::exception& e) {
    return Json::object({{"ok", false}, {"error", e.what()}});
  }
}

// One change to a collection at a time.
Json withLock(Docs& docs, const string& id, const std::function<Json()>& fn) {
  {
    std::lock_guard lock(docs.m);
    if (!docs.busy.insert(id).second)
      return Json::object({{"ok", false}, {"error", "This collection is still being read. Wait for it to finish."}});
  }
  const Json out = attempt(fn);
  std::lock_guard lock(docs.m);
  docs.busy.erase(id);
  return out;
}

struct Indexed {
  bool hasFile = false;
  StoredFile file;
  string error;
};

Indexed indexFile(Docs& docs, Core& c, const string& collectionId, const string& path, const string& fileId = {}) {
  const paths::Checked opened = paths::userFile(path, c.limits());
  if (!opened.ok) return {false, {}, opened.error};
  const wstring full = opened.path;
  const string name = os::utf8(os::fileName(full));
  if (docKind(name).empty()) return {false, {}, name + ": use a PDF, Word, Markdown, text, or HTML file."};
  if (os::fileSize(full) > docs_rules::kMaxDocumentBytes)
    return {false, {}, name + " is larger than 80 MB, so it was not read."};
  string bytes;
  if (!os::readFile(full, bytes, docs_rules::kMaxDocumentBytes)) return {false, {}, "That file is not there."};
  StoredFile file = addDocument(docs, c, collectionId, name, os::utf8(full), bytes, fileId);
  return {true, file, file.error};
}

}  // namespace

void addDocs(Core& c, const std::shared_ptr<Docs>& docs) {
  c.on("docs:info", [&c](const Args&) { return Json::object({{"root", os::utf8(docsRoot(c))}}); });
  c.on("docs:list", [&c](const Args&) {
    Json all = Json::array();
    for (const Collection& data : listCollections(docsRoot(c))) all.push(summaryJson(data));
    return Json::object({{"collections", all}});
  });
  c.on("docs:create", [&c](const Args& a) {
    return attempt([&] {
      Collection data = createCollection(docsRoot(c), shown(arg(a, 0)), {});
      return Json::object({{"ok", true}, {"collection", summaryJson(data)}});
    });
  });
  c.on("docs:rename", [&c, docs](const Args& a) {
    return withLock(*docs, shown(arg(a, 0)), [&] {
      Loaded loaded = loadCollection(docsRoot(c), shown(arg(a, 0)));
      const string name = trimJs(shown(arg(a, 1)));
      if (name.empty()) fail("Type a name first.");
      loaded.data.name = name;
      loaded.data.updatedAt = os::isoTime(os::nowMs());
      saveCollection(docsRoot(c), loaded.data, loaded.vectors);
      return Json::object({{"ok", true}, {"collection", summaryJson(loaded.data)}});
    });
  });
  c.on("docs:delete", [&c, docs](const Args& a) {
    const string id = shown(arg(a, 0));
    return withLock(*docs, id, [&] {
      removeCollection(docsRoot(c), id);
      return Json::object({{"ok", true}});
    });
  });
  c.on("docs:add", [&c, docs](const Args& a) {
    const string id = shown(arg(a, 0));
    const Json& incoming = arg(a, 1);
    return withLock(*docs, id, [&]() -> Json {
      Json files = Json::array(), errors = Json::array();
      if (!incoming.is(Json::Array)) return Json::object({{"ok", true}, {"files", files}, {"errors", errors}});
      for (const Json& item : incoming.items()) {
        try {
          if (item.is(Json::String)) {
            Indexed r = indexFile(*docs, c, id, item.string());
            if (r.hasFile) files.push(fileJson(r.file));
            if (!r.error.empty() && (!r.hasFile || r.file.status != "error")) errors.push(r.error);
            continue;
          }
          const string name = item.is(Json::Object) ? shown(item["name"]) : string();
          const Json& at = item.is(Json::Object) ? item["path"] : Json();
          if (at.is(Json::String)) {
            Indexed r = indexFile(*docs, c, id, at.string());
            if (r.hasFile) files.push(fileJson(r.file));
            if (!r.error.empty() && (!r.hasFile || r.file.status != "error")) errors.push(r.error);
            continue;
          }
          const Json& blob = item.is(Json::Object) ? item["data"] : Json();
          if (!blob.is(Json::String)) {
            errors.push((name.empty() ? "A file" : name) + " could not be read.");
            continue;
          }
          const string bytes = app::unbase64(blob.string());
          if (bytes.empty() && !blob.string().empty()) {  // not decodable text
            errors.push((name.empty() ? "A file" : name) + " could not be read.");
            continue;
          }
          if (docKind(name).empty()) {
            errors.push(name + ": use a PDF, Word, Markdown, text, or HTML file.");
            continue;
          }
          if (bytes.size() > static_cast<size_t>(docs_rules::kMaxDocumentBytes)) {
            errors.push(name + " is larger than 80 MB, so it was not read.");
            continue;
          }
          const string fileId = os::newId();
          const wstring stored = copyOriginal(docsRoot(c), id, fileId, name, bytes);
          StoredFile file = addDocument(*docs, c, id, name, os::utf8(stored), bytes, fileId);
          files.push(fileJson(file));
        } catch (const std::exception& e) {
          errors.push(e.what());
        }
      }
      return Json::object({{"ok", true}, {"files", files}, {"errors", errors}});
    });
  });
  c.on("docs:reindex", [&c, docs](const Args& a) {
    const string id = shown(arg(a, 0)), fileId = shown(arg(a, 1));
    return withLock(*docs, id, [&]() -> Json {
      try {
        Loaded loaded = loadCollection(docsRoot(c), id);
        const StoredFile* found = nullptr;
        for (const StoredFile& f : loaded.data.files) {
          if (f.id == fileId) found = &f;
        }
        if (!found) return Json::object({{"ok", false}, {"error", "That file is not in this collection."}});
        if (!os::isFile(os::wide(found->path)))
          return Json::object({{"ok", false}, {"error", "That file is no longer where it was saved."}});
        Indexed r = indexFile(*docs, c, id, found->path, found->id);
        Json out = Json::object({{"ok", r.hasFile && r.file.status == "ready"}});
        if (r.hasFile) out.set("file", fileJson(r.file));
        if (!r.error.empty()) out.set("error", r.error);
        return out;
      } catch (const std::exception& e) {
        return Json::object({{"ok", false}, {"error", e.what()}});
      }
    });
  });
  c.on("docs:ask", [&c](const Args& a) {
    const string id = shown(arg(a, 0));
    const string asked = trimJs(shown(arg(a, 1)));
    if (asked.empty()) return Json::object({{"ok", false}, {"error", "Type a question first."}});
    try {
      Found found = retrievePassages(c, id, asked);
      return Json::object({{"ok", true},
                           {"passages", found.passages},
                           {"embedModel", found.hasEmbedModel ? Json(found.embedModel) : Json()},
                           {"embedBackend", found.hasEmbedBackend ? Json(found.embedBackend) : Json()},
                           {"rerankModel", found.hasRerankModel ? Json(found.rerankModel) : Json()},
                           {"rerankBackend", found.hasRerankBackend ? Json(found.rerankBackend) : Json()}});
    } catch (const std::exception& e) {
      return Json::object({{"ok", false}, {"error", e.what()}});
    }
  });
}

void addDocs(Core& c) { addDocs(c, std::make_shared<Docs>()); }

}  // namespace core
