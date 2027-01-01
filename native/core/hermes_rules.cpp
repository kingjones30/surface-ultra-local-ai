// Reading Hermes Agent: pure text rules over what its CLI prints.
#include "hermes_rules.h"

#include <algorithm>

#include "logic.h"

using std::string;
using std::wstring;

namespace hermes_rules {

namespace {

std::vector<string> linesOf(const string& text) {
  std::vector<string> lines;
  for (size_t from = 0; from <= text.size();) {
    size_t end = text.find_first_of("\r\n", from);
    if (end == string::npos) end = text.size();
    lines.push_back(text.substr(from, end - from));
    from = end + 1;
    if (from < text.size() && text[from - 1] == '\r' && text[from] == '\n') from++;
  }
  return lines;
}

// A YAML scalar as Hermes prints it: plain, 'single' or "double" quoted.
string scalar(const string& raw) {
  const string text = app::trim(raw);
  if (text.size() >= 2 &&
      ((text.front() == '\'' && text.back() == '\'') || (text.front() == '"' && text.back() == '"'))) {
    string inner = text.substr(1, text.size() - 2);
    string out;
    for (size_t i = 0; i < inner.size(); i++) {
      if (inner[i] == '\'' && i + 1 < inner.size() && inner[i + 1] == '\'') {
        out += '\'';
        i++;
      } else {
        out += inner[i];
      }
    }
    return out;
  }
  return text;
}

bool validModelId(std::string_view id) {
  if (id.empty() || id.size() > 80) return false;
  const char first = id.front();
  if (!((first >= 'a' && first <= 'z') || (first >= 'A' && first <= 'Z') || (first >= '0' && first <= '9')))
    return false;
  for (const char c : id) {
    const bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '.'
        || c == '-';
    if (!ok) return false;
  }
  return true;
}

bool validPublishId(const string& id) {
  if (id.empty()) return false;
  for (const char c : id) {
    const bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '.'
        || c == '-';
    if (!ok) return false;
  }
  return true;
}

}  // namespace

HermesProvider parseHermesProvider(const std::string& text) {
  HermesProvider out;
  bool inModels = false, sawKey = false;
  for (const string& line : linesOf(text)) {
    const string stripped = app::trim(line);
    if (stripped.empty() || stripped.front() == '#') continue;
    // A top-level `key:` or `key: value` line. Indented lines never match: the key must lead the line.
    size_t keyEnd = 0;
    if (!line.empty() && (line[0] == '_' || (line[0] >= 'a' && line[0] <= 'z') || (line[0] >= 'A' && line[0] <= 'Z'))) {
      keyEnd = 1;
      while (keyEnd < line.size() &&
             (line[keyEnd] == '_' || line[keyEnd] == '-' || (line[keyEnd] >= 'a' && line[keyEnd] <= 'z') ||
              (line[keyEnd] >= 'A' && line[keyEnd] <= 'Z') || (line[keyEnd] >= '0' && line[keyEnd] <= '9')))
        keyEnd++;
    }
    if (keyEnd > 0 && keyEnd < line.size() && line[keyEnd] == ':') {
      const string key = line.substr(0, keyEnd);
      string rest = line.substr(keyEnd + 1);
      const bool bare = app::trim(rest).empty();
      sawKey = true;
      inModels = key == "models" && bare;
      if (!bare) {
        const string value = scalar(rest);
        if (key == "base_url") {
          out.baseUrl = value;
          out.hasBaseUrl = true;
        } else if (key == "default_model") {
          out.defaultModel = value;
          out.hasDefaultModel = true;
        }
      }
      continue;
    }
    if (!inModels) continue;
    // One `  <model id>:` line per model.
    if (line.size() < 4 || line[0] != ' ' || line[1] != ' ' || line[2] == ' ') continue;
    const size_t colon = line.find(':', 2);
    if (colon == string::npos) continue;
    // After the colon only blank space or an inline `{...}` mapping counts.
    const string rest = app::trim(line.substr(colon + 1));
    if (!rest.empty() && (rest.size() < 2 || rest.front() != '{' || rest.back() != '}')) continue;
    const string id = scalar(line.substr(2, colon - 2));
    if (validModelId(id) && std::find(out.models.begin(), out.models.end(), id) == out.models.end())
      out.models.push_back(id);
  }
  out.present = sawKey;
  return out;
}

HermesDefault parseHermesDefault(const std::string& text) {
  HermesDefault out;
  for (const string& line : linesOf(text)) {
    string key;
    for (const char* name : {"provider", "default", "model"}) {
      const string with = string(name) + ":";
      if (line.size() > with.size() && line.compare(0, with.size(), with) == 0 &&
          (line[with.size()] == ' ' || line[with.size()] == '\t')) {
        key = name;
        break;
      }
    }
    if (key.empty()) continue;
    const string value = scalar(line.substr(key.size() + 1));
    if (value.empty()) continue;
    if (key == "provider") {
      out.provider = value;
      out.hasProvider = true;
    } else if (!out.hasModel || key == "default") {
      out.model = value;
      out.hasModel = true;
    }
  }
  return out;
}

bool hermesKeyNotSet(const std::string& text) { return app::lower(text).find("config key not set") != string::npos; }

bool providerMatchesRouter(const HermesProvider& provider, int port) {
  if (!provider.present || !provider.hasBaseUrl) return false;
  const string& url = provider.baseUrl;
  if (url.compare(0, 7, "http://") != 0) return false;
  const string rest = url.substr(7);
  const size_t slash = rest.find('/');
  const string authority = slash == string::npos ? rest : rest.substr(0, slash);
  string path = slash == string::npos ? "/" : rest.substr(slash);
  for (size_t q = 0; q < path.size(); q++) {
    if (path[q] == '?' || path[q] == '#') {
      path.erase(q);
      break;
    }
  }
  while (path.size() > 1 && path.back() == '/') path.pop_back();
  if (path != "/v1") return false;
  const size_t colon = authority.rfind(':');
  int urlPort = 80;
  if (colon != string::npos) {
    const string digits = authority.substr(colon + 1);
    if (digits.empty() || digits.size() > 5) return false;
    for (const char c : digits) {
      if (c < '0' || c > '9') return false;
    }
    urlPort = atoi(digits.c_str());
  }
  return urlPort == port;
}

std::wstring findHermes(const std::wstring& pathEnv, const std::function<bool(const std::wstring&)>& exists) {
  for (size_t from = 0; from <= pathEnv.size();) {
    size_t end = pathEnv.find(L';', from);
    if (end == wstring::npos) end = pathEnv.size();
    wstring dir = pathEnv.substr(from, end - from);
    while (!dir.empty() && (dir.front() == L' ' || dir.front() == L'\t')) dir.erase(dir.begin());
    while (!dir.empty() && (dir.back() == L' ' || dir.back() == L'\t')) dir.pop_back();
    if (dir.size() >= 2 && dir.front() == L'"' && dir.back() == L'"') dir = dir.substr(1, dir.size() - 2);
    from = end + 1;
    // Like the builder's spawn: relative PATH entries never count. Only absolute Windows paths.
    const bool absolute = (dir.size() > 2 && ((dir[0] >= L'A' && dir[0] <= L'Z') || (dir[0] >= L'a' && dir[0] <= L'z'))
        && dir[1] == L':' && (dir[2] == L'\\' || dir[2] == L'/'))
        || (dir.size() > 2 && dir[0] == L'\\' && dir[1] == L'\\');
    if (!absolute) continue;
    while (!dir.empty() && (dir.back() == L'\\' || dir.back() == L'/')) dir.pop_back();
    for (const wchar_t* ext : {L".com", L".exe"}) {
      const wstring full = dir + L"\\hermes" + ext;
      if (exists(full)) return full;
    }
  }
  return L"";
}

std::string downloadedKey(std::vector<std::string> ids) {
  std::sort(ids.begin(), ids.end());
  ids.erase(std::unique(ids.begin(), ids.end()), ids.end());
  string out;
  for (size_t i = 0; i < ids.size(); i++) {
    if (i) out += ',';
    out += ids[i];
  }
  return out;
}

bool hermesNeedsRepublish(bool keep, const std::string& lastKey, bool hasLastKey, const std::string& currentKey) {
  return keep && hasLastKey && !currentKey.empty() && lastKey != currentKey;
}

std::vector<std::string> hermesPublishArgs(const std::string& defaultId, bool hasDefault) {
  if (hasDefault && validPublishId(defaultId)) return {"-Default", defaultId};
  return {};
}

}  // namespace hermes_rules
