#include "logic.h"
#include <windows.h>
#include <objbase.h>
#include <algorithm>
#include <array>
#include <cctype>
#include <cstring>
#include <functional>
#include <set>
#include "assets.h"
namespace app {
using std::string;
using std::string_view;
using std::vector;
namespace {
// Length of the white space character at i (JavaScript's \s), or 0.
size_t gap(string_view s, size_t i) {
  if (i >= s.size()) return 0;
  auto b = [&](size_t k) { return i + k < s.size() ? static_cast<unsigned char>(s[i + k]) : 0; };
  unsigned c = b(0);
  if (c == ' ' || (c >= 9 && c <= 13)) return 1;
  if (c == 0xC2 && b(1) == 0xA0) return 2;
  if (c == 0xE2 && b(1) == 0x80
      && ((b(2) >= 0x80 && b(2) <= 0x8A) || b(2) == 0xA8 || b(2) == 0xA9 || b(2) == 0xAF))
    return 3;
  if ((c == 0xE2 && b(1) == 0x81 && b(2) == 0x9F) || (c == 0xE3 && b(1) == 0x80 && b(2) == 0x80)
      || (c == 0xEF && b(1) == 0xBB && b(2) == 0xBF) || (c == 0xE1 && b(1) == 0x9A && b(2) == 0x80))
    return 3;
  return 0;
}

size_t gapBefore(string_view s, size_t end) {
  for (size_t n = 1; n <= 3 && n <= end; n++) if (gap(s, end - n) == n) return n;
  return 0;
}

bool digit(char c) { return c >= '0' && c <= '9'; }
bool alpha(char c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'); }
bool alnum(char c) { return digit(c) || alpha(c); }
char low(char c) { return c >= 'A' && c <= 'Z' ? static_cast<char>(c + 32) : c; }
bool startsNoCase(string_view s, size_t i, string_view w) {
  if (i + w.size() > s.size()) return false;
  for (size_t k = 0; k < w.size(); k++) if (low(s[i + k]) != w[k]) return false;
  return true;
}

double r1(double n) { return std::floor(n * 10 + .5) / 10; }
string fixed1(double v) {
  char b[64];
  snprintf(b, sizeof b, "%.1f", v);
  return b;
}

std::wstring wide(string_view s) {
  int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
  std::wstring w(n, 0);
  MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), w.data(), n);
  return w;
}

string narrow(std::wstring_view s) {
  int n = WideCharToMultiByte(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0, nullptr, nullptr);
  string u(n, 0);
  WideCharToMultiByte(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), u.data(), n, nullptr, nullptr);
  return u;
}

string replaceAll(string s, string_view a, string_view b) {
  for (size_t i = 0; (i = s.find(a, i)) != string::npos; i += b.size()) s.replace(i, a.size(), b);
  return s;
}

}  // namespace

// ---- text
string trim(string_view s) {
  size_t a = 0;
  while (size_t n = gap(s, a)) a += n;
  size_t b = s.size();
  while (b > a) {
    size_t n = gapBefore(s, b);
    if (!n) break;
    b -= n;
  }
  return string(s.substr(a, b - a));
}

string lower(string_view s) {
  auto w = wide(s);
  if (w.empty()) return {};
  std::wstring o(w.size() * 2, 0);
  int n = LCMapStringEx(LOCALE_NAME_INVARIANT, LCMAP_LOWERCASE, w.data(), static_cast<int>(w.size()),
      o.data(), static_cast<int>(o.size()), nullptr, nullptr, 0);
  o.resize(n);
  return narrow(o);
}

string oneSpace(string_view s) {
  string o;
  for (size_t i = 0; i < s.size();) {
    if (size_t n = gap(s, i)) {
      while ((n = gap(s, i)) != 0) i += n;
      o += ' ';
    } else o += s[i++];
  }
  return trim(o);
}

string cutUnits(string_view s, size_t units) {
  auto w = wide(s);
  if (w.size() <= units) return string(s);
  if (units && w[units - 1] >= 0xD800 && w[units - 1] < 0xDC00) units--;
  return narrow(std::wstring_view(w).substr(0, units));
}

bool has(string_view hay, string_view needle) { return hay.find(needle) != string_view::npos; }
int compareNames(string_view a, string_view b) {
  auto x = wide(a), y = wide(b);
  return CompareStringEx(LOCALE_NAME_USER_DEFAULT, 0, x.data(), static_cast<int>(x.size()), y.data(),
      static_cast<int>(y.size()), nullptr, nullptr, 0)
      -CSTR_EQUAL;
}

double parseDate(string_view s) {
  int v[6] = {0, 1, 1, 0, 0, 0}, ms = 0;
  size_t i = 0;
  static const char sep[] = {'-', '-', 'T', ':', ':'};
  for (int k = 0; k < 6; k++) {
    size_t from = i;
    int n = 0;
    while (i < s.size() && digit(s[i]) && i - from < 4) n = n * 10 + s[i++] - '0';
    if (i - from != (k ? 2u : 4u)) return kNone;
    v[k] = n;
    if (i == s.size() || k == 5) break;
    if (k >= 3 && s[i] != ':') break;
    if (s[i] != sep[k] && !(k == 2 && s[i] == ' ')) return kNone;
    i++;
  }
  if (i < s.size() && s[i] == '.') {
    i++;
    int scale = 100;
    while (i < s.size() && digit(s[i])) {
      ms += (s[i++] - '0') * scale;
      scale /= 10;
    }
  }
  double shift = 0;
  if (i < s.size() && s[i] == 'Z') i++;
  else if (i + 5 < s.size() && (s[i] == '+' || s[i] == '-')) {
    shift = ((s[i + 1] - '0') * 600 + (s[i + 2] - '0') * 60 + (s[i + 4] - '0') * 10 + s[i + 5]
        -'0') * (s[i] == '-' ? -1 : 1);
    i += 6;
  }
  if (i != s.size() || v[1] < 1 || v[1] > 12 || v[2] < 1 || v[2] > 31 || v[3] > 24 || v[4] > 59 || v[5] > 59)
    return kNone;
  long long y = v[0] - (v[1] <= 2), era = y / 400, yoe = y - era * 400,
      doy = (153 * (v[1] + (v[1] > 2 ? -3 : 9)) + 2) / 5 + v[2] - 1, doe = yoe * 365 + yoe / 4 - yoe / 100
      + doy;
  return ((era * 146097 + doe - 719468) * 86400.0 + v[3] * 3600 + v[4] * 60 + v[5] - shift * 60) * 1000 + ms;
}

string nowIso() {
  SYSTEMTIME t;
  GetSystemTime(&t);
  char b[40];
  snprintf(b, sizeof b, "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute,
      t.wSecond, t.wMilliseconds);
  return b;
}

string number(double v) { return Json(v).dump(); }
string newId() {
  GUID g;
  if (FAILED(CoCreateGuid(&g))) return {};
  char b[40];
  snprintf(b, sizeof b, "%08lx-%04x-%04x-%02x%02x-%02x%02x%02x%02x%02x%02x", g.Data1, g.Data2, g.Data3,
      g.Data4[0], g.Data4[1], g.Data4[2], g.Data4[3], g.Data4[4], g.Data4[5], g.Data4[6], g.Data4[7]);
  return b;
}

string redact(string_view in) {
  auto run = [](string_view s, size_t i, const char* extra) {
    size_t n = 0;
    while (i + n < s.size() && (alnum(s[i + n]) || (s[i + n] && strchr(extra, s[i + n])))) n++;
    return n;
  };
  string s;
  for (size_t i = 0; i < in.size();) {  // tokens
    size_t end = 0;
    auto take = [&](string_view head, const char* extra) {
      if (!end && startsNoCase(in, i, head)) {
        size_t n = run(in, i + head.size(), extra);
        if (n >= 8) end = i + head.size() + n;
      }
    };
    if (startsNoCase(in, i, "bearer")) {
      size_t j = i + 6, from = j;
      while (size_t n = gap(in, j)) j += n;
      if (j > from) {
        size_t n = run(in, j, "._+/=-");
        if (n >= 8) end = j + n;
      }
    }
    take("sk-", "_-");
    for (const char* github : {"ghp_", "gho_", "ghu_", "ghs_", "ghr_"}) take(github, "");
    take("github_pat_", "_");
    take("hf_", "");
    take("akia", "");
    if (end) {
      s += "[redacted]";
      i = end;
    } else s += in[i++];
  }
  string o;
  for (size_t i = 0; i < s.size();) {  // "password = value"
    size_t j = 0;
    for (string_view w : {"api_key", "api-key", "apikey", "token", "secret", "password", "authorization",
        "hf_token", "github_token"}) {
      if (startsNoCase(s, i, w)) {
        j = i + w.size();
        break;
      }
    }
    if (j) {
      while (size_t n = gap(s, j)) j += n;
      if (j < s.size() && (s[j] == '=' || s[j] == ':')) {
        j++;
        while (size_t n = gap(s, j)) j += n;
        size_t v = j;
        while (v < s.size() && !gap(s, v)) v++;
        if (v > j) {
          o.append(s, i, j - i);
          o += "[redacted]";
          i = v;
          continue;
        }
      }
    }
    o += s[i++];
  }
  return o;
}

// ---- links
namespace {
struct Url {
  bool https = false;
  string host, port, rest;
};

// Only plain web addresses. Anything a browser would have to guess about (users, IP addresses in any spelling,
// percent signs or non-English letters in the host) is refused.
bool readUrl(string_view u, Url& o) {
  if (u.size() > 2048) return false;
  for (size_t i = 0; i < u.size(); i++)
    if (gap(u, i) || static_cast<unsigned char>(u[i]) < 0x20 || u[i] == '\\' || u[i] == 0x7F) return false;
  size_t at;
  if (startsNoCase(u, 0, "https://")) {
    o.https = true;
    at = 8;
  } else if (startsNoCase(u, 0, "http://")) at = 7;
  else return false;
  size_t end = u.find_first_of("/?#", at);
  if (end == string_view::npos) end = u.size();
  string_view a = u.substr(at, end - at);
  o.rest = u.substr(end);
  size_t colon = a.rfind(':');
  if (colon != string_view::npos) {
    o.port = a.substr(colon + 1);
    a = a.substr(0, colon);
    if (o.port.empty() || o.port.size() > 5 || !std::all_of(o.port.begin(), o.port.end(), digit)
        || atoi(o.port.c_str()) > 65535)
      return false;
  }
  for (char c : a) {
    if (!alnum(c) && c != '.' && c != '-' && c != '_') return false;
    o.host += low(c);
  }
  if (!o.host.empty() && o.host.back() == '.') o.host.pop_back();
  if (o.host.empty() || o.host[0] == '.' || has(o.host, "..")) return false;
  string last = o.host.substr(o.host.rfind('.') + 1);
  return !last.empty() && !digit(last[0]);
}

}  // namespace

string safeHttpUrl(string_view url) {
  Url u;
  if (!readUrl(url, u)) return {};
  auto ends = [&](string_view e) {
    return u.host.size() >= e.size() && u.host.compare(u.host.size() - e.size(), e.size(), e) == 0;
  };
  if (!has(u.host, ".") || ends(".local") || ends(".localhost")) return {};
  string o = (u.https ? "https://" : "http://") + u.host;
  if (!u.port.empty() && atoi(u.port.c_str()) != (u.https ? 443 : 80)) o += ":"
      + std::to_string(atoi(u.port.c_str()));
  if (u.rest.empty() || u.rest[0] != '/') o += '/';
  for (unsigned char c : u.rest) if (c >= 0x80 || strchr("\"<>`", c)) {
    char b[4];
    snprintf(b, sizeof b, "%%%02X", c);
    o += b;
  } else o += static_cast<char>(c);
  return o;
}

bool externalOpenAllowed(string_view url) {
  Url u;
  if (!readUrl(url, u) || !u.https || (!u.port.empty() && u.port != "443")) return false;
  for (auto h : kExternalHosts) if (u.host == h) return true;
  return false;
}

// ---- catalog
bool isModelId(string_view id) {
  if (id.empty() || id.size() > 81 || !(digit(id[0]) || (id[0] >= 'a' && id[0] <= 'z'))) return false;
  for (char c : id) if (!digit(c) && !(c >= 'a' && c <= 'z') && c != '.' && c != '_' && c != '-')
    return false;
  return true;
}

bool safeFileName(string_view n) {
  if (n.empty() || n.size() > 200 || n[0] == '.' || n.back() == '.' || n.back() == ' ' || has(n, ".."))
    return false;
  for (unsigned char c : n) if (c < 32 || strchr("<>:\"/\\|?*", c)) return false;
  return true;
}

bool readCatalog(const Json& j, vector<Recipe>& out) {
  out.clear();
  auto& list = j["recipes"].items();
  if (list.empty()) return false;
  std::set<string> ids;
  vector<Recipe> all;
  for (auto& x : list) {
    Recipe r;
    r.id = x["id"].string();
    r.title = x["title"].string();
    r.family = x["family"].string();
    r.summary = x["summary"].string();
    r.highlight = x["highlight"].string();
    r.editionOf = x["editionOf"].string();
    r.memoryGB = x["memoryGB"].number();
    if (trim(r.id).empty() || !ids.insert(r.id).second || trim(r.title).empty() || trim(r.summary).empty()
        || !(r.memoryGB > 0) || x["files"].items().empty())
      return false;
    if (x["editionOf"] && trim(r.editionOf).empty()) return false;
    if (auto& f = x["fitGB"]) {
      if (!f.is(Json::Object)) return false;
      for (auto& [ctx, gb] : f.members()) {
        if (ctx.empty() || ctx.size() > 7 || ctx[0] == '0' || !std::all_of(ctx.begin(), ctx.end(), digit)
            || !(gb.number() > 0))
          return false;
        r.fitGB.emplace_back(atoi(ctx.c_str()), gb.number());
      }
    }
    std::sort(r.fitGB.begin(), r.fitGB.end());
    for (auto& f : x["files"].items()) {
      auto& sha = f["sha256"].string();
      if (trim(f["role"].string()).empty() || trim(f["repo"].string()).empty()
          || trim(f["path"].string()).empty() || !safeFileName(f["saveAs"].string())
          || !(f["size"].number() > 0))
        return false;
      if (sha.size() != 64 || !std::all_of(sha.begin(), sha.end(), [](char c) {
        return digit(c) || (low(c) >= 'a' && low(c) <= 'f');
      })) return false;
      r.files.push_back({f["role"].string(), f["saveAs"].string(), f["size"].number()});
    }
    auto& c = x["copilot"];
    if (trim(c["name"].string()).empty() || !c["vision"].is(Json::Bool)
        || !(c["maxPromptTokens"].number() > 0))
      return false;
    r.vision = c["vision"].boolean();
    r.maxPrompt = c["maxPromptTokens"].integer();
    r.copilotName = c["name"].string();
    r.preset = x["preset"];
    r.thinking = x["thinking"];
    auto& marks = x["builder"];
    r.agentScore = trim(marks["agent"]["score"].string());
    r.guidedScore = trim(marks["guided"]["score"].string());
    r.builderContext = std::max(0, marks["minCtx"].integer());
    auto& p = x["preset"];
    auto& ctx = p["ctx-size"];
    r.context = std::max(0, ctx.is(Json::String) ? atoi(ctx.string().c_str()) : ctx.integer());
    r.temperature = p["temp"].number(kNone);
    double m = (p["max-tokens"] ? p["max-tokens"] : p["max_tokens"]).number(kNone);
    if (known(m) && m > 0 && m == std::floor(m)) r.maxTokens = m;
    all.push_back(std::move(r));
  }
  out = std::move(all);
  return true;
}

bool catalogNewer(const Json& a, const Json& b) {
  auto mark = [](const Json& c) {
    if (!c["version"].string().empty()) return c["version"].string();
    if (c["version"].is(Json::Number)) return number(c["version"].number());
    if (!c["updatedAt"].string().empty()) return c["updatedAt"].string();
    return c["updated"].string();
  };
  string x = mark(a), y = mark(b);
  if (!x.empty() || !y.empty()) {
    if (x.empty()) return false;
    if (y.empty()) return true;
    double p = parseDate(x), q = parseDate(y);
    return known(p) && known(q) ? p > q : x > y;
  }
  std::function<string(const Json &)> flat = [&](const Json& v) {
    string o;
    if (v.is(Json::Object)) {
      auto m = v.members();
      std::sort(m.begin(), m.end(), [](auto& l, auto& r) { return l.first < r.first; });
      for (auto& e : m) o += e.first + ":" + flat(e.second) + ",";
      return "{" + o + "}";
    }
    if (v.is(Json::Array)) {
      for (auto& e : v.items()) o += flat(e) + ",";
      return "[" + o + "]";
    }
    return v.dump();
  };
  return flat(a) != flat(b);
}

Speed speedOf(const Recipe& r) {
  string t = trim(r.highlight);
  auto num = [](char c) { return digit(c) || c == '.'; };
  size_t e = t.size();
  if (e < 5 || lower(t.substr(e - 5)) != "tok/s") return {"", t};
  e -= 5;
  auto back = [&](size_t& p) { while (size_t n = gapBefore(t, p)) p -= n; };
  back(e);
  size_t a = e;
  while (a && num(t[a - 1])) a--;
  if (a == e) return {"", t};
  size_t p = a;
  back(p);
  size_t dash = p && t[p - 1] == '-' ? 1 : p >= 3 && t.compare(p - 3, 3, "\xE2\x80\x93") == 0 ? 3 : 0;
  if (dash) {
    size_t q = p - dash;
    back(q);
    size_t s = q;
    while (s && num(t[s - 1])) s--;
    if (s < q) a = s;
  }
  string v;
  for (size_t i = a; i < e;) if (size_t n = gap(t, i)) i += n;
  else v += t[i++];
  return {v, trim(t.substr(0, a))};
}

double speedNumber(const Recipe& r) {
  string v = speedOf(r).value;
  size_t at = v.find_last_of("-\x93");
  if (at != string::npos) v = v.substr(at + 1);
  char* e;
  double n = strtod(v.c_str(), &e);
  return *e ? 0 : n;
}

namespace {
const string& modeId(const Recipe& r) { return r.editionOf.empty() ? r.id : r.editionOf; }
bool endsWith(const string& s, string_view e) {
  return s.size() >= e.size() && s.compare(s.size() - e.size(), e.size(), e) == 0;
}

}

bool isThinking(const Recipe& r) { return endsWith(modeId(r), "-thinking"); }
vector<string> tagsOf(const Recipe& r) {
  vector<string> t;
  if (r.vision) t.push_back("Vision");
  if (isThinking(r)) t.push_back("Thinking");
  else if (endsWith(modeId(r), "-lossless")) t.push_back("Lossless");
  else if (endsWith(modeId(r), "-fast")) t.push_back("Fast");
  return t;
}

string monogramOf(const Recipe& r) {
  vector<string> words(1);
  for (char c : r.title) if (alnum(c) || c == '.') words.back() += c;
  else if (!words.back().empty()) words.emplace_back();
  if (words.back().empty()) words.pop_back();
  string m(1, words.empty() ? '?' : words[0][0]);
  for (size_t i = 1; i < words.size(); i++) if (alnum(words[i][0])) {
    m += words[i][0];
    break;
  }
  for (auto& c : m) if (c >= 'a' && c <= 'z') c = static_cast<char>(c - 32);
  return m;
}

// ---- fit
std::optional<Budget> gpuBudget(double mib, double os) {
  if (!(mib > 0) || !(os > 0)) return {};
  double d = mib * 1048576 / 1e9, s = std::min(std::max(os - 16, .5 * os), .8 * os), u = d + s;
  return Budget{r1(d), r1(s), r1(u), r1(u - 3)};
}

double memoryAt(const Recipe& r, int ctx) {
  auto& p = r.fitGB;
  if (p.empty()) return ctx == r.context && r.memoryGB > 0 ? r.memoryGB : kNone;
  for (auto& x : p) if (x.first == ctx) return x.second;
  if (p.size() == 1) return kNone;
  size_t i = 0;
  if (ctx > p.back().first) i = p.size() - 2;
  else for (size_t k = 0; k + 1 < p.size(); k++) if (ctx >= p[k].first && ctx <= p[k + 1].first) {
    i = k;
    break;
  }
  return r1(p[i].second
      + (p[i + 1].second - p[i].second) / (p[i + 1].first - p[i].first) * (ctx - p[i].first));
}

Fit recipeFit(const Recipe& r, const std::optional<Budget>& b) {
  if (!b || r.context <= 0) return {Fit::unknown, r.context, kNone};
  double last = kNone;
  for (int ctx : {r.context, 262144, 131072, 65536, 32768}) {
    if (ctx > r.context) continue;
    double need = memoryAt(r, ctx);
    if (!known(need)) continue;
    if (need <= b->budgetGB) return {ctx == r.context ? Fit::full : Fit::reduced, ctx, need};
    last = need;
  }
  return known(last) ? Fit{Fit::tooBig, 0, last}
  : Fit{Fit::unknown, r.context, kNone};
}

bool fitsThisPc(const Recipe& r, const vector<Recipe>& all, const std::optional<Budget>& b) {
  if (recipeFit(r, b).status == Fit::tooBig) return false;
  if (!r.editionOf.empty()) for (auto& f : all) if (f.id == r.editionOf)
    return recipeFit(f, b).status != Fit::full;
  return true;
}

string fmtGB(double b) { return fixed1(b / 1e9) + "\xC2\xA0GB"; }
string fmtSpeed(double b) {
  return b >= 1e6 ? fixed1(b / 1e6) + " MB/s" : number(std::floor(b / 1e3 + .5)) + " KB/s";
}

string fmtEta(double s) {
  return !known(s) ? "\xE2\x80\x94" : s < 60 ? number(s) + "s left" : s < 3600 ? number(std::ceil(s / 60))
      + " min left" : fixed1(s / 3600) + " h left";
}

vector<string> planLoad(const string& id, const string& mode, const vector<Loaded>& loaded, int slots) {
  vector<string> swaps;
  int others = 0;
  for (auto& m : loaded) if (m.id != id) {
    others++;
    if (m.mode == "swap") swaps.push_back(m.id);
  }
  return mode == "swap" || others >= slots ? swaps : vector<string>{};
}

// ---- dashboard
Together togetherCombo(const vector<const Recipe*>& recipes, const std::optional<Budget>& b) {
  if (!b) return {};
  vector<std::pair<double, string>> sized;
  for (auto* r : recipes) if (double need = recipeFit(*r, b).needGB; known(need))
    sized.emplace_back(need, r->id);
  std::sort(sized.begin(), sized.end());
  Together t;
  t.totalGB = 0;
  for (auto& [need, id] : sized) if (double sum = r1(t.totalGB + need); sum <= b->budgetGB) {
    t.totalGB = sum;
    t.ids.push_back(id);
  }
  return t;
}

vector<string> servicesLoaded(const Json& h) {
  vector<string> l;
  auto add = [&](const string& n) { if (std::find(l.begin(), l.end(), n) == l.end()) l.push_back(n); };
  for (auto& m : h["cpu_models_loaded"].members()) if (m.second.boolean()) add(m.first);
  for (auto& m : h["npu"]["speech"].members()) if (m.second["loaded"].boolean()) add(m.first);
  for (auto& g : h["npu"]["models"].members()) for (auto& m : g.second.members())
    if (!m.second["loaded_buckets"].items().empty()) add(m.first);
  return l;
}

// ---- deploy
namespace {
double scoreRatio(const string& s) {
  int got = 0, total = 0, end = 0;
  if (sscanf_s(s.c_str(), "%d of %d%n", &got, &total, &end) != 2 || end != static_cast<int>(s.size())
      || total <= 0 || got < 0 || got > total)
    return kNone;
  return static_cast<double>(got) / total;
}

}

vector<Builder> recommendBuilders(const vector<Recipe>& all, const std::optional<Budget>& b) {
  vector<Builder> out;
  if (!b) return out;
  for (auto& r : all) {
    double agent = scoreRatio(r.agentScore), guided = scoreRatio(r.guidedScore);
    if (!known(agent) && !known(guided)) continue;
    const bool a = known(agent) && (!known(guided) || agent >= guided);
    if (!r.editionOf.empty()) {
      bool fits = false;
      for (auto& f : all) fits |= f.id == r.editionOf && recipeFit(f, b).status == Fit::full;
      if (fits) continue;
    }
    Recipe at = r;
    if (r.builderContext > 0) at.context = r.builderContext;
    auto fit = recipeFit(at, b);
    if (fit.status != Fit::full && fit.status != Fit::reduced) continue;
    out.push_back({r.id, a ? r.agentScore : r.guidedScore, a, a ? agent : guided});
  }
  std::sort(out.begin(), out.end(), [](auto& x, auto& y) {
    return x.ratio != y.ratio ? x.ratio > y.ratio : x.agent != y.agent ? x.agent : x.id < y.id;
  });
  return out;
}

vector<ModelGroup> groupCopilotModels(const vector<string>& ids) {
  static const std::pair<const char*, const char*> families[] = {
      {"claude", "Claude"}, {"gpt", "GPT"}, {"gemini", "Gemini"}, {"mai", "MAI"}, {"grok", "Grok"}};
  vector<ModelGroup> out;
  ModelGroup other{"Other", {}};
  for (auto& id : ids) {
    if (id.empty() || id == "auto") continue;
    const string first = lower(id.substr(0, id.find('-')));
    ModelGroup* to = &other;
    for (auto& f : families) if (first == f.first) {
      auto it = std::find_if(out.begin(), out.end(), [&](auto& g) { return g.label == f.second; });
      if (it == out.end()) {
        out.push_back({f.second, {}});
        it = out.end() - 1;
      }
      to = &*it;
    }
    if (std::find(to->models.begin(), to->models.end(), id) == to->models.end()) to->models.push_back(id);
  }
  if (!other.models.empty()) out.push_back(std::move(other));
  return out;
}

// ---- settings per model: the same checks as app/src/lib/modelSettings.ts; the backend checks again before it saves
const UserSetting kUserSettings[10] = {{"reasoning", "Thinking",
    "Let the model think before it answers. Off answers at once.", 12974},
    {"reasoning-effort", "Effort", "How hard the model thinks: a short think, or a long one.", 12974},
    {"reasoning-budget", "Thinking limit",
        "-1 thinks without a limit, 0 ends thinking at once, more than 0 caps it at that many tokens.",
        12974},
    {"reasoning-budget-message", "Limit message",
        "A short note the engine adds when the thinking limit runs out.", 12974},
    {"temp", "Temperature", "Higher answers more freely, lower answers more literally. 0 is fully literal.",
        12974},
    {"top-p", "Top-p", "Only words among the most likely ones adding up to this share may follow.", 12974},
    {"top-k", "Top-k", "Only the this-many most likely next words may follow. 0 means no limit.", 12974},
    {"min-p", "Min-p", "Drops words far less likely than the best one. 0 turns this off.", 12974},
    {"repeat-penalty", "Repeat penalty", "Above 1 discourages repeating the same words. 1 turns this off.",
        12974},
    {"ctx-size", "Context size",
        "How much the model keeps in mind at once. Only sizes that fit this PC are offered.", 12974},
    };
const UserSetting* userSetting(string_view key) {
  for (auto& s : kUserSettings) if (key == s.key) return &s;
  return nullptr;
}

Json jsNumber(string_view typed) {
  const string t = trim(typed);
  if (t.empty()) return 0.;
  for (char c : t) if (!digit(c) && !strchr("+-.eE", c)) return kNone;
  char* end = nullptr;
  double v = strtod(t.c_str(), &end);
  return *end ? kNone : v;
}

Checked checkSetting(string_view key, const Json& v) {
  const string shown = v.is(Json::String) ? v.string() : v.is(Json::Number)
      ? (known(v.number()) ? number(v.number()) : "NaN") : v.is(Json::Bool) ? (v.boolean() ? "true" : "false")
      : "null";
  const double n = v.number(kNone);
  const bool whole = known(n) && n == std::floor(n);
  auto good = [&](bool ok, const string& why) {
    return ok ? Checked{true, v, {}}
    : Checked{false, {}, why + (why.back() == '.' ? "" : ", not " + shown + ".")};
  };
  auto within = [&](double a, double b) { return known(n) && n >= a && n <= b; };
  auto plain = [&](const char* more, size_t most) {
    auto& s = v.string();
    if (s.empty() || s.size() > most) return false;
    for (char c : s) if (!alnum(c) && !strchr(more, c)) return false;
    return true;
  };
  if (key == "reasoning")
    return good(v.string() == "on" || v.string() == "off", "Thinking must be on or off");
  if (key == "reasoning-effort")
    return good(plain("._-", 20) && alnum(v.string()[0]), "Effort must be a level the template accepts");
  if (key == "reasoning-budget")
    return good(whole && (n == -1 || within(0, 262144)),
        "Thinking limit must be -1 (unlimited), 0, or up to 262144 tokens");
  if (key == "reasoning-budget-message")
    return good(plain(" .,;:!?()_+-", 120),
        "The limit message must be 1 to 120 plain characters (letters, numbers, spaces and .,;:!?()_+-).");
  if (key == "temp") return good(within(0, 2), "Temperature must be from 0 to 2");
  if (key == "top-p") return good(within(0, 1), "Top-p must be from 0 to 1");
  if (key == "min-p") return good(within(0, 1), "Min-p must be from 0 to 1");
  if (key == "top-k") return good(whole && within(0, 1000), "Top-k must be a whole number from 0 to 1000");
  if (key == "repeat-penalty") return good(within(0, 2), "Repeat penalty must be from 0 to 2");
  if (key == "ctx-size")
    return good(whole && within(1024, 262144), "Context size must be a whole number from 1024 to 262144");
  return {false, {}, "Unknown setting '" + string(key) + "'."};
}

namespace {

// The names of effort levels in a list, each once.
vector<string> levels(const Json& list) {
  vector<string> out;
  for (const Json& e : list.items()) {
    const string s = e.string();
    const bool plain = !s.empty() && s.size() <= 20 && std::isalnum(static_cast<unsigned char>(s[0]))
        && std::all_of(s.begin(), s.end(), [](unsigned char c) { return std::isalnum(c) || strchr("._-", c); });
    if (plain && std::find(out.begin(), out.end(), s) == out.end()) out.push_back(s);
  }
  return out;
}

void readTemplate(const Json& props, Thinking& t) {
  const Json& caps = props["chat_template_caps"];
  vector<string> can, cannot;
  bool none = false;
  for (const Json* from : {&props, &caps}) {
    for (const string& e : levels((*from)["reasoning_effort_levels"]))
      if (std::find(can.begin(), can.end(), e) == can.end()) can.push_back(e);
    const Json& rejected = (*from)["reasoning_effort_rejected"];  // a list, or true for all of them
    none = none || (rejected.is(Json::Bool) && rejected.boolean());
    for (const string& e : levels(rejected)) cannot.push_back(e);
  }
  const string says = lower(props["chat_template"].string() + "\n" + (caps.is(Json::Object) ? caps.dump() : ""));
  const auto has = [&](const char* word) { return says.find(word) != string::npos; };
  if (!can.empty() || has("enable_thinking") || has("reasoning_effort")) {
    t.mode = Thinking::switchable;
    if (none) return;
    for (const string& e : can)
      if (std::find(cannot.begin(), cannot.end(), e) == cannot.end()) t.efforts.push_back(e);
  } else if (has("<think") || has("reasoning_content") || has("/think")) {
    t.mode = Thinking::always;
  }
}

}  // namespace

Thinking thinkingOf(const Json& c, const Json& props) {
  Thinking t;
  t.zeroLimit = !(c["zeroLimit"].is(Json::Bool) && !c["zeroLimit"].boolean());
  t.offByBudget = c["off"].string() == "budget";
  t.measured = c["toggle"].is(Json::Bool);
  if (!t.measured) {
    readTemplate(props, t);
    return t;
  }
  t.mode = c["toggle"].boolean() ? Thinking::switchable : Thinking::always;
  for (auto& e : c["efforts"].items()) if (!e.string().empty()) t.efforts.push_back(e.string());
  return t;
}

vector<int> contextOptions(const Recipe& r, const std::optional<Budget>& b) {
  vector<int> out;
  if (r.context <= 0) return out;
  for (int c : {r.context, 262144, 131072, 65536, 32768}) {
    if (c > r.context || (c == r.context && !out.empty() && out[0] == c)) continue;
    double need = memoryAt(r, c);
    if (!b || (known(need) ? need <= b->budgetGB : c == r.context)) out.push_back(c);
  }
  return out;
}

string recommendedLabel(const Json& preset, string_view key) {
  auto& raw = preset[key];
  if (!raw.is(Json::String) && !raw.is(Json::Number)) return key == "reasoning-budget-message"
      ? "Recommended: none" : "Recommended: engine default";
  return key == "reasoning-budget" && raw.is(Json::Number) && raw.number() == -1 ? "Recommended: unlimited"
      : "Recommended: " + (raw.is(Json::String) ? raw.string() : number(raw.number()));
}

int engineBuild(string_view v) {
  const string l = lower(v);
  for (size_t p = 0; (p = l.find("build", p)) != string::npos; p += 5) {
    size_t q = p + 5;
    while (q < l.size() && l[q] == ' ') q++;
    if (q > p + 5 && q < l.size() && digit(l[q]) && l.size() - q < 200) return atoi(l.c_str() + q);
  }
  return -1;
}

// ---- chats
bool Timings::any() const {
  return known(predictedPerSecond) || known(promptPerSecond) || known(predictedTokens) || known(promptTokens)
      || known(draftN) || known(draftAccepted) || known(cachedTokens);
}

bool isChatId(string_view id) {
  if (id.size() != 36) return false;
  for (size_t i = 0; i < 36; i++)
    if (i == 8 || i == 13 || i == 18 || i == 23 ? id[i] != '-'
        : !(digit(id[i]) || (low(id[i]) >= 'a' && low(id[i]) <= 'f')))
      return false;
  return true;
}

namespace {
string lineOf(string_view s) {
  string o;
  for (size_t i = 0; i < s.size(); i++) {
    if (s[i] != '\r' && s[i] != '\n') o += s[i];
    else if (o.empty() || o.back() != ' ' || !i || (s[i - 1] != '\r' && s[i - 1] != '\n')) o += ' ';
  }
  return trim(o);
}

bool knownPicture(string_view t) {
  return t == "image/png" || t == "image/jpeg" || t == "image/webp" || t == "image/gif";
}

double wholeAbove0(double v) {
  return known(v) && v > 0 && v == std::floor(v) && v <= 9007199254740991.0 ? v : kNone;
}

}

bool readChat(const Json& j, Chat& out) {
  if (!j.is(Json::Object) || (j["version"] && j["version"].number() != 1) || !isChatId(j["id"].string())
      || !j["messages"].is(Json::Array))
    return false;
  Chat c;
  c.id = j["id"].string();
  c.title = lineOf(j["title"].string());
  if (c.title.empty()) c.title = "New chat";
  c.title = cutUnits(c.title, 120);
  c.modelId = trim(j["modelId"].string());
  c.createdAt = j["createdAt"].string();
  c.updatedAt = j["updatedAt"].string();
  auto& s = j["settings"];
  c.settings = {s["systemPrompt"].string(), s["temperature"].number(kNone),
      wholeAbove0(s["maxTokens"].number(kNone)), {}};
  if (s["thinking"].is(Json::Bool)) c.settings.thinking = s["thinking"].boolean();
  for (auto& x : j["messages"].items()) {
    Message m;
    m.id = x["id"].string();
    auto& role = x["role"].string();
    if (!isChatId(m.id) || (role != "user" && role != "assistant")) return false;
    m.user = role == "user";
    m.content = x["content"].string();
    m.reasoning = x["reasoning"].string();
    m.finish = cutUnits(x["finish"].string(), 40);
    m.stopped = x["stopped"].boolean();
    m.error = x["error"].string();
    m.createdAt = x["createdAt"].string();
    auto& type = x["image"]["mediaType"].string();
    auto& data = x["image"]["dataUrl"].string();
    if (knownPicture(type) && data.rfind("data:" + type + ";base64,", 0) == 0) m.image = {type, data};
    auto& t = x["timings"];
    auto n = [&](const char* k) { return t[k].number(kNone); };
    m.timings = {n("predictedPerSecond"), n("promptPerSecond"), n("predictedTokens"), n("promptTokens"),
        n("draftN"), n("draftAccepted"), n("cachedTokens")};
    c.messages.push_back(std::move(m));
  }
  out = std::move(c);
  return true;
}

Json writeChat(const Chat& c) {
  auto text = [](const string& s) { return s.empty() ? Json() : Json(s); };
  Json list = Json::array();
  for (auto& m : c.messages) {
    auto& t = m.timings;
    Json time;
    if (t.any())
      time = Json::object({{"predictedPerSecond", t.predictedPerSecond},
          {"promptPerSecond", t.promptPerSecond}, {"predictedTokens", t.predictedTokens},
          {"promptTokens", t.promptTokens}, {"draftN", t.draftN}, {"draftAccepted", t.draftAccepted},
          {"cachedTokens", t.cachedTokens}});
    list.push(Json::object({{"id", m.id}, {"role", m.user ? "user" : "assistant"}, {"content", m.content},
        {"reasoning", m.reasoning},
        {"image", m.image ? Json::object({{"mediaType", m.image.mediaType}, {"dataUrl", m.image.dataUrl}})
            : Json()},
        {"timings", time}, {"finish", text(m.finish)}, {"stopped", m.stopped}, {"error", text(m.error)},
        {"createdAt", m.createdAt}}));
  }
  Json settings = Json::object({{"systemPrompt", c.settings.systemPrompt},
      {"temperature", c.settings.temperature}, {"maxTokens", c.settings.maxTokens}});
  if (c.settings.thinking) settings.set("thinking", *c.settings.thinking);
  return Json::object({{"version", 1}, {"id", c.id}, {"title", c.title}, {"modelId", text(c.modelId)},
      {"createdAt", c.createdAt}, {"updatedAt", c.updatedAt}, {"settings", settings}, {"messages", list}});
}

Summary summaryOf(const Chat& c) {
  string s = c.title + "\n" + c.modelId;
  for (auto& m : c.messages) s += "\n" + m.content + "\n" + m.reasoning;
  return {c.id, c.title, c.modelId, c.updatedAt, lower(s)};
}

void sortSummaries(vector<Summary>& l) {
  std::stable_sort(l.begin(), l.end(), [](auto& a, auto& b) {
    double x = parseDate(a.updatedAt), y = parseDate(b.updatedAt);
    if (!known(x)) x = 0;
    if (!known(y)) y = 0;
    return x != y ? x > y : compareNames(a.title, b.title) < 0;
  });
}

string titleFromMessage(string_view text, bool image) {
  string s = oneSpace(text);
  if (s.empty()) return image ? "Image" : "New chat";
  string cut = cutUnits(s, 48);
  return cut.size() < s.size() ? trim(cut) + "\xE2\x80\xA6" : s;
}

ChatSettings settingsForModel(const ChatSettings& now, const Recipe* p, const Recipe* n) {
  auto same = [](double a, double b) { return (!known(a) && !known(b)) || a == b; };
  ChatSettings s = now;
  if (same(now.temperature, p ? p->temperature : kNone)) s.temperature = n ? n->temperature : kNone;
  if (same(now.maxTokens, p ? p->maxTokens : kNone)) s.maxTokens = n ? n->maxTokens : kNone;
  return s;
}

Json completionBody(const string& model, const ChatSettings& s, const vector<Message>& messages) {
  Json list = Json::array();
  if (string sys = trim(s.systemPrompt); !sys.empty())
    list.push(Json::object({{"role", "system"}, {"content", sys}}));
  for (auto& m : messages) if (m.user) {
    if (!m.image) {
      list.push(Json::object({{"role", "user"}, {"content", m.content}}));
      continue;
    }
    Json parts = Json::array();
    if (!m.content.empty()) parts.push(Json::object({{"type", "text"}, {"text", m.content}}));
    parts.push(Json::object({{"type", "image_url"},
        {"image_url", Json::object({{"url", m.image.dataUrl}})}}));
    list.push(Json::object({{"role", "user"}, {"content", parts}}));
  // thinking is never sent back, so the start of the prompt stays the same and the cache holds
  } else if (!m.content.empty()) list.push(Json::object({{"role", "assistant"}, {"content", m.content}}));
  Json body = Json::object({{"model", model}, {"stream", true}, {"messages", list}});
  if (known(s.temperature)) body.set("temperature", s.temperature);
  if (known(wholeAbove0(s.maxTokens))) body.set("max_tokens", s.maxTokens);
  return body;
}

namespace {
string measure(double n) { return known(n) ? number(r1(n)) : "\xE2\x80\x94"; }
string count(double n) { return !known(n) ? "\xE2\x80\x94" : n == std::floor(n) ? number(n) : measure(n); }
}

string exportMarkdown(const Chat& c) {
  string o = "# " + c.title + "\n\n";
  auto part = [&](const string& s) { o += s + "\n\n"; };
  if (!c.modelId.empty()) part("Model: " + c.modelId);
  if (auto s = trim(c.settings.systemPrompt); !s.empty()) part("## System\n\n" + s);
  for (auto& m : c.messages) {
    part(m.user ? "## You" : "## Reply");
    if (m.image) part("Image attached.");
    if (!trim(m.reasoning).empty()) part("### Thinking\n\n" + m.reasoning);
    if (!m.content.empty()) part(m.content);
    auto& t = m.timings;
    vector<string> p;
    if (known(t.predictedPerSecond)) p.push_back(measure(t.predictedPerSecond) + " tok/s generation");
    if (known(t.promptPerSecond)) p.push_back(measure(t.promptPerSecond) + " tok/s prompt");
    if (known(t.promptTokens)) p.push_back(count(t.promptTokens) + " prompt tokens");
    if (known(t.predictedTokens)) p.push_back(count(t.predictedTokens) + " generated tokens");
    if (known(t.draftN)) p.push_back(count(t.draftAccepted) + " accepted of " + count(t.draftN) + " drafted");
    if (!p.empty()) {
      string s = "Speed: ";
      for (size_t i = 0; i < p.size(); i++) s += (i ? ", " : "") + p[i];
      part(s);
    }
    if (m.stopped) part("Stopped.");
    if (!m.error.empty()) part("Error: " + m.error);
  }
  while (has(o, "\n\n\n")) o = replaceAll(o, "\n\n\n", "\n\n");
  while (size_t n = gapBefore(o, o.size())) o.resize(o.size() - n);
  return redact(o + "\n");
}

string exportFileName(string_view title) {
  string s;
  for (unsigned char c : title) if (c >= 32 && !strchr("<>:\"/\\|?*", c)) s += static_cast<char>(c);
  s = cutUnits(trim(s), 80);
  return (s.empty() ? "chat" : s) + ".md";
}

Hud hudText(const Timings& t) {
  const string none = "\xE2\x80\x94";
  Hud h{none, none, none, "", "", !t.any()};
  if (h.empty) return h;
  if (known(t.predictedPerSecond)) h.generation = measure(t.predictedPerSecond) + " tok/s";
  if (known(t.promptPerSecond)) h.prompt = measure(t.promptPerSecond) + " tok/s";
  string a = known(t.promptTokens) ? count(t.promptTokens) + " prompt" : "", b = known(t.predictedTokens)
      ? count(t.predictedTokens) + " generated" : "";
  if (!a.empty() || !b.empty()) h.tokens = a + (!a.empty() && !b.empty() ? " \xC2\xB7 " : "") + b;
  if (known(t.draftN)) h.drafts = count(t.draftAccepted) + " accepted of " + count(t.draftN) + " drafted";
  if (known(t.cachedTokens)) {
    double total = t.cachedTokens + (known(t.promptTokens) ? t.promptTokens : 0);
    if (total > 0) h.cache = count(t.cachedTokens) + " of " + count(total) + " reused ("
        + number(std::floor(t.cachedTokens / total * 100 + .5)) + "%)";
  }
  h.empty = h.generation == none && h.prompt == none && h.tokens == none && h.drafts.empty()
      && h.cache.empty();
  return h;
}

string imageType(string_view b) {
  if (b.substr(0, 8) == "\x89PNG\r\n\x1A\n") return "image/png";
  if (b.substr(0, 3) == "\xFF\xD8\xFF") return "image/jpeg";
  if (b.size() > 12 && b.substr(0, 4) == "RIFF" && b.substr(8, 4) == "WEBP") return "image/webp";
  if (b.substr(0, 6) == "GIF87a" || b.substr(0, 6) == "GIF89a") return "image/gif";
  return {};
}

namespace { constexpr char k64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"; }
string base64(string_view b) {
  string o;
  o.reserve(b.size() * 4 / 3 + 4);
  for (size_t i = 0; i < b.size(); i += 3) {
    unsigned v = 0;
    for (size_t k = 0; k < 3; k++) v = v << 8 | (i + k < b.size() ? static_cast<unsigned char>(b[i + k]) : 0);
    o += k64[v >> 18];
    o += k64[v >> 12 & 63];
    o += i + 1 < b.size() ? k64[v >> 6 & 63] : '=';
    o += i + 2 < b.size() ? k64[v & 63] : '=';
  }
  return o;
}

string unbase64(string_view t) {
  static const auto map = [] {
    std::array<signed char, 256> m;
    m.fill(-1);
    for (int i = 0; i < 64; i++) m[static_cast<unsigned char>(k64[i])] = static_cast<signed char>(i);
    return m;
  }();
  string o;
  o.reserve(t.size() * 3 / 4);
  unsigned v = 0;
  int n = 0;
  for (unsigned char c : t) {
    if (map[c] < 0) continue;
    v = v << 6 | map[c];
    if (++n == 4) {
      o += static_cast<char>(v >> 16);
      o += static_cast<char>(v >> 8);
      o += static_cast<char>(v);
      n = 0;
      v = 0;
    }
  }
  if (n == 3) {
    o += static_cast<char>(v >> 10);
    o += static_cast<char>(v >> 2);
  } else if (n == 2) o += static_cast<char>(v >> 4);
  return o;
}

// ---- markdown
namespace {
Inlines inlines(string_view s) {
  Inlines out;
  string text;
  auto flush = [&] {
    if (!text.empty()) out.push_back({Inline::text, text, {}, {}});
    text.clear();
  };
  for (size_t i = 0; i < s.size();) {
    if (s[i] == '`') {
      size_t e = s.find('`', i + 1);
      if (e != string_view::npos && e > i + 1) {
        flush();
        out.push_back({Inline::code, string(s.substr(i + 1, e - i - 1)), {}, {}});
        i = e + 1;
        continue;
      }
    }
    if (s.substr(i, 2) == "**") {
      size_t e = s.find("**", i + 2);
      if (e != string_view::npos && e > i + 2) {
        flush();
        out.push_back({Inline::strong, {}, {}, inlines(s.substr(i + 2, e - i - 2))});
        i = e + 2;
        continue;
      }
    }
    if (s[i] == '*' && s.substr(i + 1, 1) != "*") {
      size_t e = s.find('*', i + 1);
      if (e != string_view::npos && e > i + 1) {
        flush();
        out.push_back({Inline::em, {}, {}, inlines(s.substr(i + 1, e - i - 1))});
        i = e + 1;
        continue;
      }
    }
    if (s[i] == '[') {
      size_t e = s.find(']', i + 1);
      if (e != string_view::npos && e > i + 1 && s.substr(e + 1, 1) == "("
          && (s.substr(e + 2, 7) == "http://" || s.substr(e + 2, 8) == "https://")) {
        size_t u = e + 2, q = u;
        while (q < s.size() && s[q] != ')' && !gap(s, q)) q++;
        if (q < s.size() && s[q] == ')') if (string href = safeHttpUrl(s.substr(u, q - u)); !href.empty()) {
          flush();
          out.push_back({Inline::link, string(s.substr(i + 1, e - i - 1)), href, {}});
          i = q + 1;
          continue;
        }
      }
    }
    text += s[i++];
  }
  flush();
  return out;
}

size_t indent(string_view l) {
  size_t i = 0;
  while (i < 3 && i < l.size() && l[i] == ' ') i++;
  return i;
}

size_t fence(string_view l, char& mark, string& rest) {
  size_t i = indent(l), n = 0;
  if (i >= l.size() || (l[i] != '`' && l[i] != '~')) return 0;
  mark = l[i];
  while (i + n < l.size() && l[i + n] == mark) n++;
  if (n < 3) return 0;
  rest = trim(l.substr(i + n));
  return n;
}

size_t opens(string_view l, char& mark, string& lang) {
  string rest;
  size_t n = fence(l, mark, rest);
  if (!n || (mark == '`' && has(rest, "`"))) return 0;
  size_t i = 0;
  while (i < rest.size() && !gap(rest, i)) i++;
  lang = rest.substr(0, i);
  return n;
}

bool heading(string_view l, int& level, string& text) {
  size_t i = indent(l), n = 0;
  while (i + n < l.size() && l[i + n] == '#') n++;
  if (!n || n > 6 || l.substr(i + n, 1) != " ") return false;
  string t = trim(l.substr(i + n));
  if (t.empty()) return false;
  size_t e = t.size();
  while (e > 1 && t[e - 1] == '#') e--;
  level = static_cast<int>(n);
  text = trim(t.substr(0, e));
  return true;
}

bool rule(string_view l) {
  size_t i = indent(l);
  if (i >= l.size() || !strchr("-*_", l[i])) return false;
  char c = l[i];
  int n = 0;
  while (i < l.size()) {
    if (l[i] == c) {
      n++;
      i++;
    } else if (size_t g = gap(l, i)) i += g;
    else return false;
  }
  return n >= 3;
}

bool item(string_view l, bool& ordered, string& text) {
  size_t i = indent(l), d = i;
  while (d < l.size() && digit(l[d])) d++;
  if (d > i && l.substr(d, 2) == ". ") {
    ordered = true;
    i = d + 1;
  } else if (l.substr(i, 2) == "- " || l.substr(i, 2) == "* ") {
    ordered = false;
    i++;
  } else return false;
  size_t from = i;
  while (i < l.size() && l[i] == ' ') i++;
  if (i >= l.size() && --i <= from) return false;
  text = l.substr(i);
  return true;
}

bool quoted(string_view l, string& text) {
  size_t i = indent(l);
  if (l.substr(i, 1) != ">") return false;
  i++;
  if (l.substr(i, 1) == " ") i++;
  text = l.substr(i);
  return true;
}

vector<string> cells(string_view l) {
  string r = trim(l);
  if (!r.empty() && r[0] == '|') r.erase(0, 1);
  if (!r.empty() && r.back() == '|') r.pop_back();
  vector<string> o;
  size_t at = 0;
  for (;;) {
    size_t e = r.find('|', at);
    o.push_back(trim(string_view(r).substr(at, e == string::npos ? e : e - at)));
    if (e == string::npos) return o;
    at = e + 1;
  }
}

bool separator(string_view l) {
  if (!has(l, "|") && !has(l, "-")) return false;
  for (auto& c : cells(l)) {
    string_view s = c;
    if (s.substr(0, 1) == ":") s.remove_prefix(1);
    if (!s.empty() && s.back() == ':') s.remove_suffix(1);
    if (s.size() < 3 || s.find_first_not_of('-') != string_view::npos) return false;
  }
  return true;
}

}  // namespace

vector<Block> parseMarkdown(string_view in) {
  string text = replaceAll(replaceAll(string(in), "\r\n", "\n"), "\r", "\n");
  vector<string_view> l;
  for (size_t at = 0;;) {
    size_t e = text.find('\n', at);
    l.push_back(string_view(text).substr(at, e == string::npos ? e : e - at));
    if (e == string::npos) break;
    at = e + 1;
  }
  vector<Block> out;
  char mark = 0;
  string t;
  int level = 0;
  bool ordered = false;
  auto row = [](string_view s) {
    vector<Inlines> r;
    for (auto& c : cells(s)) r.push_back(inlines(c));
    return r;
  };
  for (size_t i = 0; i < l.size();) {
    if (trim(l[i]).empty()) {
      i++;
      continue;
    }
    if (size_t n = opens(l[i], mark, t)) {
      Block b;
      b.kind = Block::code;
      b.language = t;
      bool first = true;
      for (i++; i < l.size(); i++) {
        char m = 0;
        string rest;
        size_t k = fence(l[i], m, rest);
        if (k >= n && m == mark && rest.empty()) {
          i++;
          break;
        }
        if (!first) b.body += '\n';
        first = false;
        b.body += l[i];
      }
      out.push_back(std::move(b));
      continue;
    }
    if (heading(l[i], level, t)) {
      Block b;
      b.kind = Block::heading;
      b.level = level;
      b.inlines = inlines(t);
      out.push_back(std::move(b));
      i++;
      continue;
    }
    if (rule(l[i])) {
      Block b;
      b.kind = Block::rule;
      out.push_back(b);
      i++;
      continue;
    }
    if (has(l[i], "|") && i + 1 < l.size() && separator(l[i + 1])) {
      Block b;
      b.kind = Block::table;
      b.rows.push_back(row(l[i]));
      for (i += 2; i < l.size() && !trim(l[i]).empty() && has(l[i], "|"); i++) b.rows.push_back(row(l[i]));
      out.push_back(std::move(b));
      continue;
    }
    if (item(l[i], ordered, t)) {
      Block b;
      b.kind = Block::list;
      b.ordered = ordered;
      for (bool o; i < l.size() && item(l[i], o, t) && o == b.ordered; i++) b.items.push_back(inlines(t));
      out.push_back(std::move(b));
      continue;
    }
    if (quoted(l[i], t)) {
      Block b;
      b.kind = Block::quote;
      string q;
      for (bool first = true; i < l.size() && quoted(l[i], t); i++, first = false) q += (first ? "" : "\n")
          + t;
      b.inlines = inlines(q);
      out.push_back(std::move(b));
      continue;
    }
    string p;
    size_t from = i;
    for (; i < l.size() && !trim(l[i]).empty(); i++) {
      if (opens(l[i], mark, t) || heading(l[i], level, t) || rule(l[i]) || item(l[i], ordered, t)
          || quoted(l[i], t) || (i + 1 < l.size() && has(l[i], "|") && separator(l[i + 1])))
        break;
      if (i > from) p += '\n';
      p += l[i];
    }
    if (i > from) {
      Block b;
      b.inlines = inlines(p);
      out.push_back(std::move(b));
    } else i++;
  }
  return out;
}

vector<Token> highlight(string_view s, string_view language) {
  string lang = lower(trim(language));
  auto in = [&](std::initializer_list<const char*> l) {
    for (auto w : l) if (lang == w) return true;
    return false;
  };
  const char* words = "";
  bool hash = false;
  const char js[] = " const let var function return if else for while class new import export from async await of in try catch throw typeof void ",
      ts[] = " const let var function return if else for while class new import export from async await of in try catch throw typeof void type interface implements public private readonly extends ";
  if (in({"js", "javascript", "jsx", "mjs", "cjs"})) words = js;
  else if (in({"ts", "typescript", "tsx"})) words = ts;
  else if (in({"py", "python"})) {
    words = " def class return if elif else for while import from as with try except finally lambda yield pass None True False and or not in is async await ";
    hash = true;
  } else if (in({"sh", "bash", "shell", "zsh"})) {
    words = " if then else fi for in do done case esac function return echo ";
    hash = true;
  } else if (in({"ps1", "ps", "powershell"})) {
    words = " function if else foreach param return filter ";
    hash = true;
  }
  const bool html = in({"html", "xml", "svg"});
  vector<Token> out;
  auto push = [&](Token::Kind k, string_view t) {
    if (t.empty()) return;
    if (!out.empty() && out.back().kind == k) out.back().s += t;
    else out.push_back({k, string(t)});
  };
  for (size_t i = 0; i < s.size();) {
    auto until = [&](string_view e, size_t from, bool with) {
      size_t n = s.find(e, from);
      return n == string_view::npos ? s.size() : n + (with ? e.size() : 0);
    };
    size_t j = 0;
    if (hash ? s[i] == '#' : s.substr(i, 2) == "//") j = until("\n", i, false);
    else if (!hash && s.substr(i, 2) == "/*") j = until("*/", i + 2, true);
    else if (html && s.substr(i, 4) == "<!--") j = until("-->", i + 4, true);
    if (j) {
      push(Token::comment, s.substr(i, j - i));
      i = j;
      continue;
    }
    if (char q = s[i]; q == '"' || q == '\'' || q == '`') {
      j = i + 1;
      while (j < s.size()) {
        if (s[j] == '\\') {
          j += 2;
          continue;
        }
        if (s[j] == q) {
          j++;
          break;
        }
        if (s[j] == '\n' && q != '`') break;
        j++;
      }
      j = std::min(j, s.size());
      push(Token::string, s.substr(i, j - i));
      i = j;
      continue;
    }
    if (digit(s[i]) && (!i || !(alpha(s[i - 1]) || s[i - 1] == '_'))) {
      j = i + 1;
      while (j < s.size() && (digit(s[j]) || s[j] == '.')) j++;
      push(Token::number, s.substr(i, j - i));
      i = j;
      continue;
    }
    if (alpha(s[i]) || s[i] == '_') {
      j = i + 1;
      while (j < s.size() && (alnum(s[j]) || s[j] == '_')) j++;
      string w(s.substr(i, j - i));
      push(*words && strstr(words, (" " + w + " ").c_str()) ? Token::keyword : Token::plain, w);
      i = j;
      continue;
    }
    push(Token::plain, s.substr(i, 1));
    i++;
  }
  return out;
}

// ---- command palette
vector<PaletteItem> rankPalette(string_view query, const vector<PaletteItem>& items) {
  vector<string> words;
  string q = lower(oneSpace(query));
  for (size_t at = 0; at < q.size();) {
    size_t e = std::min(q.find(' ', at), q.size());
    words.push_back(q.substr(at, e - at));
    at = e + 1;
  }
  if (words.empty()) return items;
  auto score = [](const string& w, const string& text) {
    string t = lower(text);
    if (t == w) return 1000;
    if (t.rfind(w, 0) == 0) return 800;
    if (size_t at = t.find(w); at != string::npos) return 600 - (at < 200 ? static_cast<int>(at) : 200);
    size_t k = 0;
    int gaps = 0, first = -1;
    for (size_t i = 0; i < t.size() && k < w.size(); i++) if (t[i] == w[k]) {
      if (first < 0) first = static_cast<int>(i);
      k++;
    } else if (k) gaps++;
    return k < w.size() ? -1000000 : 200 - std::min(first, 100) - std::min(gaps, 80);
  };
  struct Hit {
    int score;
    size_t at;
  };
  vector<Hit> hits;
  for (size_t i = 0; i < items.size(); i++) {
    int total = 0;
    bool ok = true;
    for (auto& w : words) {
      int a = score(w, items[i].title), b = score(w, items[i].hint);
      if (a < -1000 && b < -1000) {
        ok = false;
        break;
      }
      total += a > -1000 ? a + 50 : b;
    }
    if (ok) hits.push_back({total, i});
  }
  std::stable_sort(hits.begin(), hits.end(), [](auto& a, auto& b) { return a.score > b.score; });
  vector<PaletteItem> out;
  for (auto& h : hits) out.push_back(items[h.at]);
  return out;
}

}  // namespace app
