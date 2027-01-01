#include "updates.h"

#include <algorithm>
#include <mutex>

#include "core.h"
#include "download.h"
#include "logic.h"
#include "net.h"
#include "trust.h"

using std::string;
using std::string_view;
using std::wstring;

namespace updates {

namespace {

struct Version {
  double core[3]{};
  std::vector<string> pre;
};

bool digits(string_view s) { return !s.empty() && s.find_first_not_of("0123456789") == string_view::npos; }

bool read(string_view s, Version& v) {
  if (s.starts_with('v')) s.remove_prefix(1);
  s = s.substr(0, s.find('+'));
  string_view pre;
  if (const size_t dash = s.find('-'); dash != string_view::npos) {
    pre = s.substr(dash + 1);
    s = s.substr(0, dash);
    if (pre.empty()) return false;
  }
  for (int i = 0; i < 3; i++) {
    const size_t dot = i < 2 ? s.find('.') : s.size();
    if (dot == string_view::npos) return false;
    const string_view part = s.substr(0, dot);
    if (!digits(part) || part.size() > 9 || (part.size() > 1 && part[0] == '0')) return false;
    v.core[i] = strtod(string(part).c_str(), nullptr);
    s.remove_prefix(std::min(dot + 1, s.size()));
  }
  while (!pre.empty()) {
    const size_t dot = std::min(pre.find('.'), pre.size());
    const string part(pre.substr(0, dot));
    if (part.empty()
        || part.find_first_not_of("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-") != string::npos)
      return false;
    v.pre.push_back(part);
    pre.remove_prefix(std::min(dot + 1, pre.size()));
  }
  return true;
}

int order(const string& a, const string& b) {
  const bool x = digits(a), y = digits(b);
  if (x != y) return x ? -1 : 1;  // numbers sort below words
  if (x && a.size() != b.size()) return a.size() < b.size() ? -1 : 1;
  const int c = a.compare(b);
  return c < 0 ? -1 : c > 0 ? 1 : 0;
}

// The version a program carries in its own resources.
string versionOf(const wstring& file) {
  DWORD none = 0;
  std::vector<char> data(GetFileVersionInfoSizeW(file.c_str(), &none));
  struct Language {
    WORD language, codepage;
  }* lang = nullptr;
  UINT size = 0;
  if (data.empty() || !GetFileVersionInfoW(file.c_str(), 0, static_cast<DWORD>(data.size()), data.data())) return {};
  if (!VerQueryValueW(data.data(), L"\\VarFileInfo\\Translation", reinterpret_cast<void **>(&lang), &size)
      || size < sizeof *lang)
    return {};
  wchar_t name[64];
  swprintf_s(name, L"\\StringFileInfo\\%04x%04x\\ProductVersion", lang->language, lang->codepage);
  wchar_t* text = nullptr;
  if (!VerQueryValueW(data.data(), name, reinterpret_cast<void**>(&text), &size) || !size) return {};
  return app::trim(os::utf8({text, wcsnlen(text, size)}));
}

}  // namespace

std::optional<int> compare(string_view a, string_view b) {
  Version x, y;
  if (!read(a, x) || !read(b, y)) return {};
  for (int i = 0; i < 3; i++) {
    if (x.core[i] != y.core[i]) return x.core[i] < y.core[i] ? -1 : 1;
  }
  if (x.pre.empty() || y.pre.empty()) return x.pre.empty() == y.pre.empty() ? 0 : x.pre.empty() ? 1 : -1;
  for (size_t i = 0; i < std::min(x.pre.size(), y.pre.size()); i++) {
    if (const int c = order(x.pre[i], y.pre[i])) return c;
  }
  return x.pre.size() == y.pre.size() ? 0 : x.pre.size() < y.pre.size() ? -1 : 1;
}

bool readFeed(string_view json, Offer& out) {
  Json j;
  if (!Json::parse(json, j)) return false;
  out = {j["version"].string(), j["file"].string(), j["sha256"].string(), j["size"].number()};
  return compare(out.version, out.version) && paths::safeSaveAs(out.file) && app::lower(out.file).ends_with(".exe") &&
         trust::isSha256(out.sha256) && out.size > 0 && out.size < 1e9;
}

string refuse(const wstring& file, const string& running, const string& offered) {
  const trust::Signature s = trust::signatureOf(file);
  if (s.state != trust::Signature::valid || s.publisher != kPublisher)
    return "Refusing an update that is not signed by Myron Jones.";
  const string inside = versionOf(file);
  if (inside != offered) return "Refusing an update that is not the version it was offered as.";
  if (compare(inside, running).value_or(-1) <= 0) return "Refusing to install an older version.";
  return {};
}

string feedOf(const string& repoUrl, bool beta, const string& channel) {
  // Each channel has a fixed release that always carries its newest feed.
  return repoUrl + (beta ? "/releases/download/native-beta/"
      : channel == "nightly" ? "/releases/download/native-nightly/" : "/releases/latest/download/") + "native-update.json";
}

}  // namespace updates

namespace core {

namespace {

constexpr double kEvery = 4 * 3600 * 1000.;

struct State {
  std::mutex m;
  string status = "idle", version, error;
  Json percent;
  updates::Offer offer;
  wstring file;
  std::optional<bool> isSigned;
};

Json shown(const Core& c, State& s) {
  const Settings now = c.settings();
  std::lock_guard lock(s.m);
  return Json::object({{"privateEdition", build().privateEdition},
                       {"currentVersion", build().version},
                       {"channel", now.updateChannel},
                       {"lastCheckedAt", now.lastUpdateCheckAt.empty() ? Json() : Json(now.lastUpdateCheckAt)},
                       {"status", s.status},
                       {"availableVersion", s.version.empty() ? Json() : Json(s.version)},
                       {"percent", s.percent},
                       {"signed", s.isSigned ? Json(*s.isSigned) : Json()},
                       {"publisherName", updates::kPublisher},
                       {"error", s.error.empty() ? Json() : Json(s.error)}});
}

void set(const Core& c, State& s, const string& status, const string& error = {}, Json percent = {}) {
  {
    std::lock_guard lock(s.m);
    s.status = status;
    s.error = error;
    s.percent = std::move(percent);
  }
  c.push("update-status", shown(c, s));
}

void fetchUpdate(Core& c, State& s, const updates::Offer& offer, const string& feed) {
  const wstring dir = os::join(c.places.data, L"update");
  os::removeTree(dir);  // only ever holds the one installer that is being fetched
  download::Job job;
  job.url = feed.substr(0, feed.rfind('/') + 1) + net::encode(offer.file);
  job.sha256 = offer.sha256;
  job.size = offer.size;
  job.name = "Super Ultra " + offer.version;
  job.path = os::join(dir, L"SuperUltra-Update.exe");
  int last = -1;
  job.tell = [&](const download::Progress& p) {
    const int percent = p.total > 0 ? static_cast<int>(p.received * 100 / p.total) : 0;
    if (percent != last) set(c, s, "downloading", {}, last = percent);
  };
  string error;
  if (download::run(job, error) != download::End::done) return set(c, s, "error", error);
  if (string why = updates::refuse(job.path, build().version, offer.version); !why.empty()) {
    os::removeTree(dir);
    return set(c, s, "error", why);
  }
  {
    std::lock_guard lock(s.m);
    s.file = job.path;
    s.offer = offer;
  }
  set(c, s, "downloaded", {}, 100);
}

// A version that the installer had to take back (setup/install.cpp). It is not offered a second time.
string undone(const Core& c) {
  string raw;
  Json j;
  return os::readFile(os::join(c.places.data, L"update-failed.json"), raw, 1 << 16) && Json::parse(raw, j)
      ? j["version"].string() : string();
}

Json check(Core& c, State& s) {
  if (!s.isSigned) {
    const trust::Signature own = trust::signatureOf(os::programFile());
    std::lock_guard lock(s.m);
    s.isSigned = own.state == trust::Signature::valid && own.publisher == updates::kPublisher;
  }
  if (build().privateEdition || !build().repoUrl.starts_with("https://github.com/")) {
    set(c, s, "none");
    return shown(c, s);
  }
  os::Cancel stop;
  if (!c.tracked.begin("update", stop)) return shown(c, s);
  set(c, s, "checking");
  Settings now = c.settings();
  now.lastUpdateCheckAt = app::nowIso();
  c.save(now);
  net::Request r;
  r.url = updates::feedOf(build().repoUrl, build().beta, now.updateChannel);
  r.stallMs = 20000;
  r.most = 1 << 16;
  const net::Answer a = net::send(r);
  updates::Offer offer;
  if (a.status == 404) {
    set(c, s, "none", "No release is published at " + build().repoUrl.substr(8) + " yet.");
  } else if (a.status != 200 || !a.complete) {
    set(c, s, "error", a.error.empty() ? "The update server answered HTTP " + std::to_string(a.status) + "." : a.error);
  } else if (!updates::readFeed(a.body, offer)) {
    set(c, s, "error", "The update list could not be read.");
  } else if (updates::compare(offer.version, build().version).value_or(-1) <= 0) {
    set(c, s, "none");
  } else if (offer.version == undone(c)) {
    set(c, s, "error", "Version " + offer.version
        + " did not start on this PC, so the version from before is back. The next one will be tried again.");
  } else {
    {
      std::lock_guard lock(s.m);
      s.version = offer.version;
    }
    set(c, s, "available", {}, 0);
    fetchUpdate(c, s, offer, r.url);
  }
  c.tracked.end("update");
  return shown(c, s);
}

// Starts the installer. The file stays open from the check until it runs, so it cannot be exchanged in between.
Json install(Core& c, State& s, bool reopen) {
  const auto no = [](const string& why) { return Json::object({{"ok", false}, {"error", why}}); };
  wstring file;
  updates::Offer offer;
  {
    std::lock_guard lock(s.m);
    if (s.status != "downloaded") return no("No update is ready.");
    file = s.file;
    offer = s.offer;
  }
  const os::Handle held(CreateFileW(file.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr));
  string why = held ? updates::refuse(file, build().version, offer.version)
      : "The update is not there any more. Check again.";
  if (why.empty() && !trust::sameHash(trust::sha256File(file), offer.sha256))
    why = "The update was changed after the download, so it was not installed.";
  if (!why.empty()) {
    set(c, s, "error", why);
    return no(why);
  }
  std::vector<wstring> command = {file, L"/S"};
  if (reopen) command.push_back(L"/reopen");
  wstring line = process::quote(command);
  STARTUPINFOW start{sizeof start};
  PROCESS_INFORMATION made{};
  if (!CreateProcessW(file.c_str(), line.data(), nullptr, nullptr, FALSE, 0, nullptr, os::parent(file).c_str(), &start,
      &made))
    return no(os::errorText());
  CloseHandle(made.hThread);
  CloseHandle(made.hProcess);
  c.push("quit", true);
  return Json::object({{"ok", true}});
}

}  // namespace

void addUpdates(Core& c) {
  const auto s = std::make_shared<State>();
  c.on("updates:get", [&c, s](const Args&) { return shown(c, *s); });
  c.on("updates:check", [&c, s](const Args&) {
    const Json recipes = c.ask("catalog:refresh");
    const Json state = check(c, *s);
    return Json::object({{"state", state}, {"recipesUpdated", recipes["updated"]},
        {"catalogMeta", c.ask("catalog:meta")}});
  });
  // An app that stays open for days still finds new versions. Called now and then; it decides whether it is time.
  c.on("updates:tick", [&c, s](const Args&) -> Json {
    const double last = app::parseDate(c.settings().lastUpdateCheckAt), now = os::nowMs();
    {
      std::lock_guard lock(s->m);
      if (s->status == "downloaded" || c.tracked.running("update")) return false;
    }
    if (app::known(last) && last <= now && now - last < kEvery) return false;
    c.ask("catalog:refresh");
    check(c, *s);
    return true;
  });
  c.on("updates:setChannel", [&c, s](const Args& a) {
    Settings now = c.settings();
    now.updateChannel = arg(a, 0).string() == "nightly" ? "nightly" : "stable";
    c.save(now);
    return check(c, *s);
  });
  c.on("updates:install", [&c, s](const Args&) { return install(c, *s, true); });
  c.on("updates:install-on-quit", [&c, s](const Args&) {
    c.tracked.settle(4000);  // what was told to stop: an engine update finishes its renames, a download its last write
    return install(c, *s, false);
  });
}

}  // namespace core
