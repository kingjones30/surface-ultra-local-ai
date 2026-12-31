// One recipe's files against Hugging Face: which need downloading, and pinning a trusted
// publisher's re-uploaded or moved file for this PC.
#include "build/recipe_files.h"

#include <cmath>
#include <map>
#include <string>
#include <vector>

#include "net.h"

#include "logic.h"
#include "pattern.h"

#include "build/journal.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {
namespace deploy {

namespace {

// Every file of a repo as path -> size and SHA-256, with the listing's HTTP status.
struct RepoFile {
  double size = 0;
  string sha256;  // empty: the listing names no blob hash
};
struct RepoTree {
  int status = 0;
  std::map<string, RepoFile> files;
  string error;
};

bool validRepoName(const string& repo) {
  static const Pattern name("[A-Za-z0-9][A-Za-z0-9._-]{0,95}/[A-Za-z0-9][A-Za-z0-9._-]{0,95}");
  return name.is(repo);
}

RepoTree repoFiles(const string& repo) {
  RepoTree out;
  if (!validRepoName(repo)) {
    out.error = "\"" + repo + "\" is not a Hugging Face repo name (owner/name)";
    return out;
  }
  const size_t slash = repo.find('/');
  const string api = "https://huggingface.co/api/models/" + repo.substr(0, slash) + "/" + repo.substr(slash + 1) +
                     "/tree/main";
  // One page: the native HTTP answer carries no Link header for the next one. Model repos hold a
  // handful of files, so the whole listing arrives at once; a repo larger than one page reads short.
  net::Request request;
  request.url = api + "?recursive=true";
  request.headers["Accept"] = "application/json";
  const net::Answer answer = net::send(request);
  if (!answer.complete) {
    out.error = answer.error.empty() ? "no answer" : answer.error;
    return out;
  }
  out.status = answer.status;
  if (answer.status != 200) return out;
  Json items;
  if (!Json::parse(answer.body, items) || !items.is(Json::Array)) {
    out.status = 0;
    out.error = "Hugging Face answered HTTP 200 with a body that is not a list";
    return out;
  }
  for (const Json& item : items.items()) {
    if (!item.is(Json::Object) || item["type"].string() != "file") continue;
    const string path = item["path"].string();
    if (path.empty()) continue;
    RepoFile file;
    file.size = item["size"].number(-1);
    const Json lfs = item["lfs"];
    if (lfs.is(Json::Object) && lfs["oid"].is(Json::String)) file.sha256 = lfs["oid"].string();
    out.files[path] = file;
  }
  return out;
}

// The publisher's renamed repo, when the name ends in -old, -legacy, -deprecated or -archive(d).
vector<string> renamedRepos(const string& repo) {
  const size_t slash = repo.find('/');
  if (slash == string::npos) return {};
  const string owner = repo.substr(0, slash);
  string name = repo.substr(slash + 1);
  static const Pattern ending("(?i)-(?:old|legacy|deprecated|archived?)$");
  const string stripped = ending.replaceAll(name, "");
  if (stripped != name) return {owner + "/" + stripped};
  return {};
}

// The same file name elsewhere in the listing, when exactly one file has it.
const RepoFile* sameNameElsewhere(const std::map<string, RepoFile>& files, const string& wanted, string& path) {
  const size_t slash = wanted.rfind('/');
  const string base = slash == string::npos ? wanted : wanted.substr(slash + 1);
  const RepoFile* hit = nullptr;
  for (const auto& [at, file] : files) {
    if (at == wanted) continue;
    const size_t other = at.rfind('/');
    if ((other == string::npos ? at : at.substr(other + 1)) != base) continue;
    if (hit) return nullptr;
    hit = &file;
    path = at;
  }
  return hit;
}

string lowerHex(string text) {
  for (char& c : text) {
    if (c >= 'A' && c <= 'F') c = static_cast<char>(c + ('a' - 'A'));
  }
  return text;
}

struct CheckResult {
  string state = "ok";  // ok, changed, moved, gone, unreadable
  string note;
  bool trusted = false;
  bool hasFix = false;
  string fixRepo, fixPath;
  double fixSize = 0;
  string fixSha256;
};

struct CheckedFile {
  string saveAs, role, publisher;
  CheckResult result;
};

string publisherOf(const string& repo) {
  const size_t slash = repo.find('/');
  return slash == string::npos ? repo : repo.substr(0, slash);
}

vector<CheckedFile> checkRecipe(Core& core, const string& recipeId) {
  const Json entry = core.recipe(recipeId);
  if (!entry || !entry["id"].is(Json::String)) fail("Unknown recipe '" + recipeId + "'.");
  vector<CheckedFile> files;
  if (!entry["files"].is(Json::Array)) return files;
  std::map<string, RepoTree> cache;
  const auto tree = [&](const string& repo) -> const RepoTree& {
    auto cached = cache.find(repo);
    if (cached != cache.end()) return cached->second;
    return cache.emplace(repo, repoFiles(repo)).first->second;
  };
  std::map<string, bool> trusted;
  if (core.catalog()["trustedPublishers"].is(Json::Array)) {
    for (const Json& publisher : core.catalog()["trustedPublishers"].items()) {
      if (publisher.is(Json::String)) trusted[publisher.string()] = true;
    }
  }
  const Json& list = entry["files"];
  for (size_t index = 0; index < list.items().size(); index++) {
    const Json& file = list.items()[index];
    CheckedFile checked;
    checked.saveAs = file["saveAs"].string();
    checked.role = file["role"].string();
    checked.publisher = publisherOf(file["repo"].string());
    CheckResult& r = checked.result;
    const string repo = file["repo"].string();
    const string path = file["path"].string();
    r.trusted = trusted.count(publisherOf(repo)) > 0;
    const RepoTree& listing = tree(repo);
    const auto finish = [&](const string& state, const string& note) {
      r.state = state;
      r.note = note;
    };
    if (listing.status == 0 || listing.status == 429 || listing.status >= 500) {
      finish("unreadable", listing.status ? "Hugging Face answered HTTP " + std::to_string(listing.status)
                                          : "no answer (" + listing.error + ")");
      files.push_back(checked);
      continue;
    }
    const auto hit = listing.files.find(path);
    if (listing.status == 200 && hit != listing.files.end()) {
      const string catalogSha = lowerHex(file["sha256"].string());
      if (hit->second.size != file["size"].number(-1) ||
          (!hit->second.sha256.empty() && hit->second.sha256 != catalogSha)) {
        r.state = "changed";
        r.note = "the publisher replaced the file (" + file["size"].dump() + " -> " +
                 Json(hit->second.size).dump() + " bytes)";
        if (!hit->second.sha256.empty()) {
          r.hasFix = true;
          r.fixRepo = repo;
          r.fixPath = path;
          r.fixSize = hit->second.size;
          r.fixSha256 = hit->second.sha256;
        }
      }
      files.push_back(checked);
      continue;
    }
    // Gone from the listing, or the repo never answered 200.
    r.state = "gone";
    r.note = listing.status == 200 ? "the file is no longer in the repo"
                                   : "the repo answered HTTP " + std::to_string(listing.status);
    if (listing.status == 200) {
      string elsewhere;
      if (const RepoFile* same = sameNameElsewhere(listing.files, path, elsewhere); same && !same->sha256.empty()) {
        r.state = "moved";
        r.hasFix = true;
        r.fixRepo = repo;
        r.fixPath = elsewhere;
        r.fixSize = same->size;
        r.fixSha256 = same->sha256;
        r.note += "; same file name at " + elsewhere;
      }
    }
    if (r.state == "gone") {
      for (const string& candidate : renamedRepos(repo)) {
        const RepoTree& other = tree(candidate);
        if (other.status != 200) continue;
        const auto same = other.files.find(path);
        string elsewhere;
        const RepoFile* hitFile = nullptr;
        if (same != other.files.end())
          hitFile = &same->second;
        else
          hitFile = sameNameElsewhere(other.files, path, elsewhere);
        if (hitFile && !hitFile->sha256.empty()) {
          r.state = "moved";
          r.hasFix = true;
          r.fixRepo = candidate;
          r.fixPath = hitFile == &same->second ? path : elsewhere;
          r.fixSize = hitFile->size;
          r.fixSha256 = hitFile->sha256;
          r.note += "; same file name in " + candidate;
          break;
        }
      }
    }
    files.push_back(checked);
  }
  return files;
}

string fileStatusText(const string& saveAs, const CheckResult& r) {
  const bool canPin = r.trusted && r.hasFix && (r.state == "changed" || r.state == "moved");
  string text = saveAs + ": " + r.state + " (" + r.note + ")";
  if (canPin) return text + ". use_recipe_file can pin the replacement";
  if (r.state == "unreadable") return text + ". Hugging Face did not answer; try again later";
  return text + ". No trusted replacement: the recipe needs an update";
}

}  // namespace

std::string checkRecipeFilesText(Core& core, const std::string& recipe) {
  const vector<CheckedFile> files = checkRecipe(core, recipe);
  Json list = Json::array();
  vector<string> bad;
  for (const CheckedFile& file : files) {
    const CheckResult& r = file.result;
    const bool canPin = r.trusted && r.hasFix && (r.state == "changed" || r.state == "moved");
    Json replacement;
    if (r.hasFix)
      replacement =
          Json::object({{"repo", r.fixRepo}, {"path", r.fixPath}, {"size", r.fixSize}});
    list.push(Json::object({{"saveAs", file.saveAs},
                             {"role", file.role},
                             {"publisher", file.publisher},
                             {"trusted", r.trusted},
                             {"state", r.state},
                             {"note", r.note},
                             {"replacement", replacement},
                             {"canPin", canPin}}));
    if (r.state != "ok") bad.push_back(fileStatusText(file.saveAs, r));
  }
  string summary;
  if (bad.empty())
    summary = "All " + std::to_string(files.size()) + " files of " + recipe +
              " match Hugging Face. A download failure is not caused by the files: look at the network, the disk "
              "and the builder log.";
  else {
    for (const string& line : bad) summary += (summary.empty() ? "" : " ") + line + ".";
  }
  return Json::object({{"recipe", recipe}, {"files", list}, {"summary", summary}}).dump();
}

std::string useRecipeFileText(Core& core, const std::string& recipe, const std::string& saveAs) {
  const vector<CheckedFile> files = checkRecipe(core, recipe);
  const CheckedFile* hit = nullptr;
  for (const CheckedFile& file : files) {
    if (file.saveAs == saveAs) {
      hit = &file;
      break;
    }
  }
  if (!hit)
    return Json::object(
               {{"ok", false},
                {"detail", recipe + " has no file saved as " + saveAs
                    + ". Call check_recipe_files for the file names."}})
        .dump();
  const CheckResult& r = hit->result;
  if (r.state == "ok")
    return Json::object({{"ok", true}, {"detail", saveAs + " already matches Hugging Face; nothing to change."}})
        .dump();
  if (r.state == "unreadable")
    return Json::object({{"ok", false},
                         {"detail", "Hugging Face did not answer for " + saveAs + " (" + r.note +
                                       "). Try again later; nothing was changed."}})
        .dump();
  if (!r.hasFix || (r.state != "changed" && r.state != "moved")) {
    string note = r.note;
    if (!note.empty() && note.back() != '.') note += ".";
    return Json::object({{"ok", false},
                         {"detail", saveAs + ": " + note + " There is no replacement with the same file name, so "
                                       "the recipe needs an update from its maintainers. Nothing was changed."}})
        .dump();
  }
  // The entry this pin replaces, from the recipe list the catalog read.
  const Json entry = core.recipe(recipe);
  const Json* pinnedFile = nullptr;
  if (entry["files"].is(Json::Array)) {
    for (const Json& file : entry["files"].items()) {
      if (file["saveAs"].string() == saveAs) {
        pinnedFile = &file;
        break;
      }
    }
  }
  if (!pinnedFile)
    return Json::object({{"ok", false},
                         {"detail", recipe + " has no file saved as " + saveAs
                             + ". Call check_recipe_files for the file names."}})
        .dump();
  const Json& pinned = *pinnedFile;
  if (!r.trusted)
    return Json::object(
               {{"ok", false},
                {"detail", saveAs + " comes from " + publisherOf(pinned["repo"].string()) +
                               ", which is not in the recipe list's trusted publishers, so its new file is not used "
                               "without a person checking it. Nothing was changed."}})
        .dump();
  const wstring livePath = os::join(core.places.repo, L"config\\live-catalog.json");
  string text;
  string base = "catalog";
  if (os::readFile(livePath, text, 16 << 20)) {
    Json parsed;
    if (Json::parse(text, parsed) && parsed["recipes"].is(Json::Array)) base = "live";
  }
  if (base == "catalog") {
    const wstring shipped = os::join(core.places.install, L"repo\\recipes\\catalog.json");
    if (!os::readFile(shipped, text, 16 << 20)) fail("The recipe list is missing, so nothing was changed.");
  }
  const long long journalEntry = appendEntry(
      core, "use_recipe_file", Json::object({{"recipe", recipe}, {"saveAs", saveAs}}), {snapshot(livePath)});
  try {
    Json doc;
    if (!Json::parse(text, doc) || !doc["recipes"].is(Json::Array))
      fail("The recipe list is missing, so nothing was changed.");
    bool hitEntry = false;
    Json recipes = Json::array();
    for (const Json& recipeEntry : doc["recipes"].items()) {
      if (!recipeEntry["files"].is(Json::Array)) {
        recipes.push(recipeEntry);
        continue;
      }
      Json outFiles = Json::array();
      for (const Json& listed : recipeEntry["files"].items()) {
        if (listed["repo"].string() == pinned["repo"].string() &&
            listed["path"].string() == pinned["path"].string() && listed["saveAs"].string() == saveAs &&
            listed["size"].number(-1) == pinned["size"].number(-1) &&
            listed["sha256"].string() == pinned["sha256"].string()) {
          Json patchedFile = listed;
          patchedFile.set("repo", r.fixRepo);
          patchedFile.set("path", r.fixPath);
          patchedFile.set("size", Json(r.fixSize));
          patchedFile.set("sha256", r.fixSha256);
          outFiles.push(patchedFile);
          hitEntry = true;
        } else {
          outFiles.push(listed);
        }
      }
      Json patchedRecipe = recipeEntry;
      patchedRecipe.set("files", outFiles);
      recipes.push(patchedRecipe);
    }
    doc.set("recipes", recipes);
    if (!hitEntry) fail("The recipe list has no such file any more. Nothing was changed.");
    // The newer date makes the app take this list and not the one it came with.
    const string now = app::nowIso();
    doc.set("updatedAt", now.substr(0, now.rfind('.')) + "Z");
    os::makeFolders(os::parent(livePath));
    if (!os::writeFile(livePath, doc.dump(2) + "\n")) fail("The recipe list could not be written, so nothing was changed.");
    markResult(core, journalEntry, "ok");
  } catch (...) {
    markResult(core, journalEntry, "error");
    throw;
  }
  const string where =
      r.fixRepo == pinned["repo"].string() ? r.fixPath : r.fixRepo + "/" + r.fixPath;
  return Json::object(
             {{"ok", true},
              {"detail", "Pinned " + saveAs + " to " + where + " (" + Json(r.fixSize).dump() +
                             " bytes; SHA-256 " + r.fixSha256.substr(0, 12) +
                             "... from Hugging Face) for every recipe that uses it, on this PC only "
                             "(config/live-catalog.json). Call download_recipe next, then run_gates."}})
      .dump();
}

}  // namespace deploy
}  // namespace core
