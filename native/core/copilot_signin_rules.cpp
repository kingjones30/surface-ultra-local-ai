// Build with Copilot's sign-in: pure text rules plus the encrypted store. The child itself runs in the .cpp.
#include "copilot_signin_rules.h"

#include "logic.h"
#include "trust.h"

using std::string;
using std::wstring;

namespace copilot_signin_rules {

namespace {

bool tokenChar(char c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_';
}

// One safe token: what the Copilot page offers from `copilot help config`.
bool validModelId(const string& id) {
  if (id.empty() || id.size() > 200 || id.front() == '-') return false;
  for (const char c : id) {
    const bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
                    c == '.' || c == '_' || c == ':' || c == '+' || c == '/' || c == '@' || c == '-';
    if (!ok) return false;
  }
  return true;
}

wstring signInFile(const std::wstring& dataDir) { return os::join(dataDir, L"copilot-signin.bin"); }

}  // namespace

bool looksLikeToken(std::string_view value) {
  const string v(value);
  const auto tail = [&](size_t at) {
    if (v.size() - at < 30) return false;
    for (size_t i = at; i < v.size(); i++) {
      if (!tokenChar(v[i])) return false;
    }
    return true;
  };
  if (v.compare(0, 11, "github_pat_") == 0) return tail(11);
  if (v.size() > 4 && (v.compare(0, 4, "gho_") == 0 || v.compare(0, 4, "ghu_") == 0)) return tail(4);
  return false;
}

FoundSignIn loginFromCopilotConfig(const std::string& text) {
  FoundSignIn out;
  // Comment lines first, then JSON, like the CLI writes it.
  string json;
  for (size_t from = 0; from <= text.size();) {
    size_t end = text.find('\n', from);
    if (end == string::npos) end = text.size();
    string line = text.substr(from, end - from);
    from = end + 1;
    if (!line.empty() && line.back() == '\r') line.pop_back();
    size_t lead = 0;
    while (lead < line.size() && (line[lead] == ' ' || line[lead] == '\t')) lead++;
    if (lead + 1 < line.size() && line[lead] == '/' && line[lead + 1] == '/') continue;
    json += line + "\n";
  }
  Json value;
  if (!Json::parse(json, value) || !value.is(Json::Object)) return out;
  const Json& user = value["lastLoggedInUser"];
  if (!user.is(Json::Object)) return out;
  if (!user["host"].is(Json::String) || !user["login"].is(Json::String)) return out;
  const string host = user["host"].string(), login = user["login"].string();
  if (host.empty() || login.empty()) return out;
  const Json& tokens = value["authTokens"];
  if (!tokens.is(Json::Object)) return out;
  for (const string& key : {host + ":" + login, host + ":" + login + ":github"}) {
    const Json& entry = tokens[key];
    if (entry.is(Json::Object) && entry["token"].is(Json::String) && looksLikeToken(entry["token"].string())) {
      out.ok = true;
      out.token = entry["token"].string();
      out.login = login;
      return out;
    }
  }
  return out;
}

Prompt loginPrompt(const std::string& line) {
  Prompt out;
  // The page: the first https://github.com/ URL on the line, without trailing dots or commas.
  for (size_t at = line.find("https://github.com/"); at != string::npos; at = line.find("https://github.com/", at + 1))
  {
    size_t end = at;
    while (end < line.size() && line[end] != ' ' && line[end] != '\t' && line[end] != '\r' && line[end] != '\n' &&
           line[end] != '\'' && line[end] != '"' && line[end] != ')')
      end++;
    string url = line.substr(at, end - at);
    while (!url.empty() && (url.back() == '.' || url.back() == ',' || url.back() == ';' || url.back() == ':'))
      url.pop_back();
    if (!url.empty()) {
      out.url = url;
      out.hasUrl = true;
      break;
    }
  }
  // The code: "enter [the] code[:]<space> ABCD-1234", case-insensitive, always shown upper-case.
  const string folded = app::lower(line);
  for (size_t at = folded.find("enter "); at != string::npos; at = folded.find("enter ", at + 1)) {
    // A word boundary before "enter": "reenter the code ..." names no code.
    if (at > 0) {
      const char before = line[at - 1];
      if ((before >= 'a' && before <= 'z') || (before >= 'A' && before <= 'Z') || (before >= '0' && before <= '9') ||
          before == '_')
        continue;
    }
    size_t pos = at + 6;
    if (folded.compare(pos, 4, "the ") == 0) pos += 4;
    if (folded.compare(pos, 4, "code") != 0) continue;
    pos += 4;
    if (pos < line.size() && line[pos] == ':') pos++;
    // At least one blank.
    if (pos >= line.size() || (line[pos] != ' ' && line[pos] != '\t')) continue;
    while (pos < line.size() && (line[pos] == ' ' || line[pos] == '\t')) pos++;
    if (pos + 9 <= line.size()) {
      const string code = line.substr(pos, 9);
      bool codeOk = code[4] == '-';
      for (size_t i = 0; codeOk && i < 9; i++) {
        if (i == 4) continue;
        const char c = code[i];
        if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'))) codeOk = false;
      }
      const size_t after = pos + 9;
      const bool boundary =
          after >= line.size() || !((line[after] >= 'a' && line[after] <= 'z') ||
                                    (line[after] >= 'A' && line[after] <= 'Z') ||
                                    (line[after] >= '0' && line[after] <= '9') || line[after] == '_');
      if (codeOk && boundary) {
        out.code.clear();
        for (const char c : code) out.code += (c >= 'a' && c <= 'z') ? static_cast<char>(c - 32) : c;
        out.hasCode = true;
        break;
      }
    }
  }
  return out;
}

std::string redactTokens(const std::string& line) {
  // github_pat_… (word characters) and gh[opsu]_… (letters and digits), 20 or more.
  string out;
  for (size_t i = 0; i < line.size();) {
    bool fine = false;
    size_t len = 0;
    if (line.compare(i, 11, "github_pat_") == 0) {
      fine = true;
      len = 11;
    } else if ((line.compare(i, 4, "gho_") == 0 || line.compare(i, 4, "ghp_") == 0 ||
                line.compare(i, 4, "ghs_") == 0 || line.compare(i, 4, "ghu_") == 0)) {
      fine = true;
      len = 4;
    }
    if (fine) {
      size_t end = i + len;
      if (len == 11) {
        while (end < line.size() && tokenChar(line[end])) end++;
      } else {
        while (end < line.size() && ((line[end] >= 'a' && line[end] <= 'z') ||
                                     (line[end] >= 'A' && line[end] <= 'Z') || (line[end] >= '0' && line[end] <= '9')))
          end++;
      }
      if (end - (i + len) >= 20) {
        out += "<token>";
        i = end;
        continue;
      }
    }
    out += line[i];
    i++;
  }
  return out;
}

std::string loginFailure(const std::vector<std::string>& tail) {
  string text;
  for (size_t i = 0; i < tail.size(); i++) text += (i ? " " : "") + tail[i];
  const string folded = app::lower(text);
  if (folded.find("expired") != string::npos)
    return "The sign-in code expired before it was approved. Press Sign in with GitHub for a new one.";
  if (folded.find("access_denied") != string::npos || folded.find("access denied") != string::npos ||
      folded.find("denied") != string::npos || folded.find("declined") != string::npos)
    return "GitHub did not approve the sign-in. Press Sign in with GitHub to try again.";
  string last;
  for (size_t i = tail.size() >= 2 ? tail.size() - 2 : 0; i < tail.size(); i++) last += (last.empty() ? "" : " ")
      + tail[i];
  last = app::trim(last);
  if (!last.empty()) return "The sign-in did not finish: " + last;
  return "The sign-in did not finish. Press Sign in with GitHub to try again.";
}

std::vector<std::string> parseCopilotModels(const std::string& helpText) {
  std::vector<string> lines;
  for (size_t from = 0; from <= helpText.size();) {
    size_t end = helpText.find('\n', from);
    if (end == string::npos) end = helpText.size();
    string line = helpText.substr(from, end - from);
    from = end + 1;
    if (!line.empty() && line.back() == '\r') line.pop_back();
    lines.push_back(line);
  }
  size_t start = lines.size();
  for (size_t i = 0; i < lines.size(); i++) {
    // Only the lines right after the `model` heading count: other settings have quoted lists too.
    size_t pos = 0;
    while (pos < lines[i].size() && (lines[i][pos] == ' ' || lines[i][pos] == '\t')) pos++;
    if (lines[i].compare(pos, 7, "`model`") == 0 && pos + 7 < lines[i].size() && lines[i][pos + 7] == ':') {
      start = i;
      break;
    }
  }
  std::vector<string> models;
  if (start >= lines.size()) return models;
  for (size_t i = start + 1; i < lines.size(); i++) {
    // One `- "id"` line: anything else ends the model list.
    const string& line = lines[i];
    size_t pos = 0;
    while (pos < line.size() && (line[pos] == ' ' || line[pos] == '\t')) pos++;
    if (pos >= line.size() || line[pos] != '-') break;
    pos++;
    while (pos < line.size() && (line[pos] == ' ' || line[pos] == '\t')) pos++;
    if (pos >= line.size() || line[pos] != '"') break;
    const size_t close = line.find('"', pos + 1);
    if (close == string::npos) break;
    if (!app::trim(line.substr(close + 1)).empty()) break;
    const string id = line.substr(pos + 1, close - pos - 1);
    // Ids that are not one safe token are dropped, and each id is kept once.
    if (validModelId(id) && std::find(models.begin(), models.end(), id) == models.end()) models.push_back(id);
  }
  return models;
}

std::wstring copilotCliFrom(const std::wstring& localAppData, const std::wstring& pathEnv,
                            const std::function<bool(const std::wstring&)>& exists) {
  if (!localAppData.empty()) {
    // The installed CLI first: it works inside the build sandbox, VS Code's shim does not.
    const wstring installed = localAppData + L"\\GitHubCopilotCLI\\copilot.exe";
    if (exists(installed)) return installed;
  }
  for (size_t from = 0; from <= pathEnv.size();) {
    size_t end = pathEnv.find(L';', from);
    if (end == wstring::npos) end = pathEnv.size();
    wstring dir = pathEnv.substr(from, end - from);
    from = end + 1;
    while (!dir.empty() && (dir.front() == L' ' || dir.front() == L'\t')) dir.erase(dir.begin());
    while (!dir.empty() && (dir.back() == L' ' || dir.back() == L'\t')) dir.pop_back();
    // One pair of quotes goes, and it skips the shim folder with or without a trailing slash.
    if (dir.size() >= 2 && dir.front() == L'"' && dir.back() == L'"') dir = dir.substr(1, dir.size() - 2);
    string folded = app::lower(os::utf8(dir));
    while (!folded.empty() && (folded.back() == '\\' || folded.back() == '/' || folded.back() == '"'))
      folded.pop_back();
    const bool shim = (folded.size() >= 13 && folded.compare(folded.size() - 13, 13, "\\copilot-shim") == 0)
        || (folded.size() >= 13 && folded.compare(folded.size() - 13, 13, "/copilot-shim") == 0);
    // Never VS Code's shim folder, and never a relative entry (it could be the current folder).
    if (shim) continue;
    const bool absolute = (dir.size() > 2 && ((dir[0] >= L'A' && dir[0] <= L'Z') || (dir[0] >= L'a' && dir[0] <= L'z'))
        && dir[1] == L':' && (dir[2] == L'\\' || dir[2] == L'/'))
        || (dir.size() > 2 && dir[0] == L'\\' && dir[1] == L'\\');
    if (!absolute) continue;
    while (!dir.empty() && (dir.back() == L'\\' || dir.back() == L'/')) dir.pop_back();
    for (const wchar_t* ext : {L".com", L".exe"}) {
      const wstring full = dir + L"\\copilot" + ext;
      if (exists(full)) return full;
    }
  }
  return L"";
}

SignIn loadSignIn(const std::wstring& dataDir) {
  SignIn out;
  string raw;
  if (!os::readFile(signInFile(dataDir), raw, 1 << 20)) return out;
  // What another user or edition wrote cannot be read here: then the page asks for a new sign-in.
  const string plain = trust::unprotect(raw);
  if (plain.empty()) return out;
  Json value;
  if (!Json::parse(plain, value) || !value.is(Json::Object)) return out;
  if (!value["token"].is(Json::String) || value["token"].string().empty()) return out;
  if (!value["login"].is(Json::String)) return out;
  out.ok = true;
  out.token = value["token"].string();
  out.login = value["login"].string();
  return out;
}

bool saveSignIn(const std::wstring& dataDir, const std::string& token, const std::string& login) {
  if (token.empty() || login.empty()) return false;
  const string plain = Json::object({{"token", token}, {"login", login}}).dump();
  const string sealed = trust::protect(plain);
  if (sealed.empty()) return false;  // Windows could not encrypt the sign-in for this user.
  os::makeFolders(dataDir);
  return os::writeFile(signInFile(dataDir), sealed);
}

void clearSignIn(const std::wstring& dataDir) { os::removeFile(signInFile(dataDir)); }

}  // namespace copilot_signin_rules
