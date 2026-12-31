// The AI engine's files: install, update, and which release is there. An update is unpacked and tried beside the
// running engine, swapped in file by file, and undone when the new one does not start.
#include <shlobj.h>

#include <mutex>

#include "archive.h"
#include "core.h"
#include "download.h"
#include "logic.h"
#include "trust.h"

using std::string;
using std::wstring;

namespace core {

namespace {

constexpr wchar_t kExe[] = L"llama-server.exe", kRecord[] = L"engine-source.json", kStaging[] = L".engine-update",
    kOld[] = L".old-update", kSwapping[] = L".engine-swapping";
constexpr DWORD kBlockedBySmartAppControl = 0xC0E90002;

bool present(const wstring& dir) { return os::isFile(os::join(dir, kExe)); }

string tagOf(const string& url) {  // "engine-12974-4" from a GitHub release address
  constexpr std::string_view part = "/releases/download/engine-";
  const size_t at = url.find(part);
  if (at == string::npos) return {};
  const size_t from = at + part.size() - 7, end = url.find('/', from);
  const string tag = url.substr(from, end == string::npos ? 0 : end - from);
  return tag.find_first_not_of("0123456789-", 7) == string::npos ? tag : string();
}

struct Installed {
  string sha256, tag;
  bool ours = false;  // installed by this app; an engine the user built is never replaced
};
Installed installed(const wstring& dir) {
  Installed out;
  string raw;
  Json j;
  if (os::readFile(os::join(dir, kRecord), raw, 1 << 16) && Json::parse(raw, j)
      && trust::isSha256(j["sha256"].string())) {
    out.sha256 = app::lower(j["sha256"].string());
    out.tag = j["tag"].string().empty() ? tagOf(j["url"].string()) : j["tag"].string();
    out.ours = true;
    return out;
  }
  // From before that record existed: the archive it left tells which release it is.
  static std::mutex m;
  static std::map<wstring, string> known;
  const wstring zip = os::join(dir, L"engine.zip");
  const os::FileInfo i = os::info(zip);
  if (!i.there || i.folder) return out;
  const wstring key = zip + L"|" + std::to_wstring(i.size) + L"|" + std::to_wstring(i.changed);
  std::lock_guard lock(m);
  if (!known.count(key)) known[key] = trust::sha256File(zip);
  out.sha256 = known[key];
  out.ours = !out.sha256.empty();
  if (trust::sameHash(out.sha256, build().engineSha256)) out.tag = tagOf(build().engineUrl);
  return out;
}

string version(const wstring& dir) {
  if (!present(dir)) return {};
  const process::Result r = process::run({os::join(dir, kExe), L"--version"}, 15000);
  const size_t at = app::lower(r.output).find("version:");
  if (at == string::npos) return {};
  return app::trim(r.output.substr(at + 8, r.output.find('\n', at) - at - 8));
}

class Work {
 public:
  Work(Core& core, wstring folder) : c(core), dir(std::move(folder)) {}

  // Downloads, checks and unpacks this version's engine into `to`.
  bool fetch(const wstring& to, const os::Cancel& stop) {
    if (build().engineUrl.empty()) return no("not-published");
    if (!os::makeFolders(to)) return no("The engine folder could not be made: " + os::errorText());
    download::Job job;
    job.url = build().engineUrl;
    job.sha256 = build().engineSha256;
    job.name = "The AI engine";
    job.path = os::join(to, L"engine.zip");
    job.stop = stop;
    int shown = -1;
    job.tell = [&](const download::Progress& p) {
      const int percent = p.total > 0 ? static_cast<int>(p.received * 100 / p.total) : -1;
      if (string(p.state) == "verifying") return step("check", 100);
      if (percent == shown) return;
      shown = percent;
      step("download", percent, p.total / 1e6);
      if (percent > 0 && percent % 10 == 0) c.log("Downloading the AI engine: " + std::to_string(percent) + "%");
    };
    const download::End end = download::run(job, error);
    if (end == download::End::stopped) return no("The engine download was stopped. Download it again to resume.");
    if (end == download::End::failed) return no(error);
    step("unpack", 100);
    if (!archive::unpack(job.path, to, error)) return no("The AI engine could not be installed: " + error);
    if (!present(to)) return no("The engine download did not contain llama-server.exe.");
    const Json record = Json::object({{"url", job.url}, {"sha256", app::lower(job.sha256)}, {"tag", tagOf(job.url)},
        {"installedAt", app::nowIso()}});
    // Without it the engine would count as one the user brought along, and never be updated.
    if (!os::writeFile(os::join(to, kRecord), record.dump(2) + "\n"))
      return no("The AI engine could not be installed: " + os::errorText());
    return true;
  }

  // Only renames, so it is over in a moment. If the program ends in the middle anyway, recover() finds the note.
  bool swapIn(const wstring& staging) {
    if (!os::writeFile(os::join(dir, kSwapping), "")) return no(os::errorText());
    for (const wstring& file : os::filesUnder(staging)) {
      Move m{os::join(dir, file), os::join(staging, file), {}};
      if (os::isFile(m.target)) {
        m.backup = m.target + kOld;
        os::removeFile(m.backup);
        if (!os::move(m.target, m.backup)) return no(os::utf8(file) + ": " + os::errorText());
      }
      moves.push_back(m);
      if (!os::makeFolders(os::parent(m.target)) || !os::move(m.staged, m.target))
        return no(os::utf8(file) + ": " + os::errorText());
    }
    os::removeFile(os::join(dir, kSwapping));
    return true;
  }
  void swapBack() {
    for (auto m = moves.rbegin(); m != moves.rend(); ++m) {
      if (os::isFile(m->target)) os::move(m->target, m->staged);
      if (!m->backup.empty()) os::move(m->backup, m->target);
    }
    os::removeFile(os::join(dir, kSwapping));
  }
  void sweep() const {  // one still in use stays for the next time
    for (const wstring& file : os::filesUnder(dir)) {
      if (file.ends_with(kOld)) os::removeFile(os::join(dir, file));
    }
  }

  void step(const char* phase, int percent, double megabytes = 0) const {
    Json p = Json::object({{"phase", phase}, {"percent", percent < 0 ? Json() : Json(percent)}});
    p.set("totalMB", megabytes > 0 ? Json(std::floor(megabytes + .5)) : Json());
    c.push("engine:progress", p);
  }
  bool no(const string& why) {
    error = why;
    step("failed", -1);
    return false;
  }

  Core& c;
  const wstring dir;
  string error;

 private:
  struct Move {
    wstring target, staged, backup;
  };
  std::vector<Move> moves;
};

// An update that was cut off between its renames left files of two versions. The old ones go back into place.
void recover(Core& c, const wstring& dir) {
  if (!os::isFile(os::join(dir, kSwapping))) return;
  for (const wstring& file : os::filesUnder(dir)) {
    if (!file.ends_with(kOld)) continue;
    const wstring old = os::join(dir, file);
    if (!os::move(old, old.substr(0, old.size() - wcslen(kOld)))) return;  // still in use: tried again the next time
  }
  os::removeFile(os::join(dir, kSwapping));
  c.log("An engine update was interrupted. The engine from before is back in place.");
}

Json failed(const string& why) { return Json::object({{"ok", false}, {"error", why}}); }

// One install or update at a time.
struct Turn {
  Core& c;
  os::Cancel stop;
  const bool mine;
  explicit Turn(Core& core) : c(core), mine(core.tracked.begin("engine", stop)) {}
  ~Turn() {
    if (mine) c.tracked.end("engine");
  }
};

Json install(Core& c) {
  if (build().engineUrl.empty()) return failed("not-published");
  const Settings s = c.settings();
  if (string problem = paths::folderProblem(s.engineDir, c.limits()); !problem.empty()) return failed(problem);
  Turn turn(c);
  if (!turn.mine) return failed("The engine is being installed. Try again when that finishes.");
  Work w(c, os::wide(s.engineDir));
  c.log("Installing the AI engine in " + s.engineDir + ".");
  if (!w.fetch(w.dir, turn.stop)) return failed(w.error);
  w.step("done", 100);
  c.log("The AI engine is installed.");
  return Json::object({{"ok", true}, {"installed", true}, {"engineDir", s.engineDir}});
}

Json update(Core& c) {
  if (build().engineUrl.empty()) return failed("not-published");
  if (c.tracked.running("build"))
    return failed("A build is running and uses the engine. Update the engine when it finishes.");
  if (c.tracked.running("bench"))
    return failed("A benchmark is running and uses the engine. Update the engine when it finishes.");
  if (c.tracked.running("script:Start-Local-Models.ps1") || c.tracked.running("script:Stop-Local-Models.ps1")) {
    return failed("The engine is starting or stopping. Try again when that finishes.");
  }
  const Settings s = c.settings();
  if (string problem = paths::folderProblem(s.engineDir, c.limits()); !problem.empty()) return failed(problem);
  Turn turn(c);
  if (!turn.mine) return failed("The engine is being installed. Try again when that finishes.");
  Work w(c, os::wide(s.engineDir));
  recover(c, w.dir);
  if (!present(w.dir)) return failed("There is no engine to update in this folder. Download the AI engine instead.");
  const Installed now = installed(w.dir);
  if (!now.ours) {
    return failed("The engine in " + s.engineDir
        + " was not installed by Super Ultra, so it is not replaced. Use the recommended folder to get updates.");
  }
  w.sweep();
  if (trust::sameHash(now.sha256, build().engineSha256))
    return Json::object({{"ok", true}, {"current", true}, {"tag", now.tag}});

  const wstring staging = os::join(w.dir, kStaging);
  const auto clean = [&] { os::removeTree(staging); };
  clean();
  const string tag = tagOf(build().engineUrl);
  c.log("Updating the AI engine to " + tag + ". The engine keeps running while the new one downloads.");
  if (!w.fetch(staging, turn.stop)) return clean(), failed(w.error);
  if (version(staging).empty()) return clean(),
      failed("The new engine did not start on this PC, so the engine was not changed. See Logs.");

  w.step("switch", 100);
  const auto answers = [&] { return c.localJson("/health")["status"].string() == "ok"; };
  const bool wasRunning = answers();
  if (wasRunning) {
    c.script("Stop-Local-Models.ps1", {});
    if (answers()) {
      clean();
      return failed("The engine on port " + std::to_string(s.routerPort)
          + " is running and Super Ultra did not start it, so it was not stopped and nothing was changed. Stop it, then update the engine.");
    }
  }
  const auto restart = [&] { return wasRunning && c.script("Start-Local-Models.ps1", {}) == 0 && answers(); };
  const auto undone = [&](const string& why) {
    w.swapBack();
    clean();
    Json out = failed(why);
    out.set("routerRestarted", restart());
    return out;
  };
  if (!w.swapIn(staging))
    return undone("The engine files could not be replaced, so the engine was not changed: " + w.error);
  const string started = version(w.dir);
  if (started.empty())
    return undone("The new engine did not start after the swap, so the previous engine was put back. See Logs.");
  clean();
  w.sweep();
  const bool restarted = restart();
  if (wasRunning && !restarted)
    c.log("The engine was updated, but it did not start again. Start it from the Dashboard; Logs says why.");
  c.log("The AI engine is updated to " + tag + ": " + started + ".");
  w.step("done", 100);
  return Json::object({{"ok", true}, {"version", started}, {"tag", tag}, {"routerRestarted", restarted},
      {"restartFailed", wasRunning && !restarted}});
}

Json status(Core& c) {
  const Settings s = c.settings();
  const wstring dir = os::wide(s.engineDir);
  if (!c.tracked.running("engine")) recover(c, dir);
  const bool there = present(dir);
  const Installed now = there ? installed(dir) : Installed{};
  const bool newer = now.ours && !build().engineUrl.empty() && !trust::sameHash(now.sha256, build().engineSha256);
  Json offer;
  if (newer) offer = Json::object({{"tag", tagOf(build().engineUrl)}, {"sha256", app::lower(build().engineSha256)}});
  return Json::object({{"engineDir", s.engineDir},
                       {"present", there},
                       {"published", !build().engineUrl.empty()},
                       {"recommendedDir", c.defaults().engineDir},
                       {"installedTag", now.tag.empty() ? Json() : Json(now.tag)},
                       {"installedByApp", now.ours},
                       {"update", offer}});
}

// Windows' Smart App Control stops programs that no known publisher signed. The app finds that out and explains it;
// changing the setting stays the user's own decision, in Windows Security.
Json smartAppControl(const Core& c) {
  DWORD value = 0, size = sizeof value;
  const LSTATUS read = RegGetValueW(HKEY_LOCAL_MACHINE, L"SYSTEM\\CurrentControlSet\\Control\\CI\\Policy",
      L"VerifiedAndReputablePolicyState", RRF_RT_REG_DWORD, nullptr, &value, &size);
  const char* state = read != ERROR_SUCCESS || value > 2 ? "unknown" : value == 0 ? "off" : value == 1 ? "on"
      : "evaluation";
  bool blocked = false;
  const wstring dir = os::wide(c.settings().engineDir);
  if (value != 0 && present(dir)) {
    const process::Result r = process::run({os::join(dir, kExe), L"--version"}, 15000);
    const bool refused = static_cast<DWORD>(r.code) == kBlockedBySmartAppControl;
    const bool silent = !r.timedOut && r.code != 0 && app::lower(r.output).find("version") == string::npos;
    blocked = refused || (value == 1 && silent);
  }
  return Json::object({{"state", state}, {"blocked", blocked}});
}

Json setFolder(Core& c, const string& dir) {
  if (string problem = paths::folderProblem(dir, c.limits()); !problem.empty()) return failed(problem);
  if (!paths::realFileInside(os::wide(dir), os::join(os::wide(dir), kExe)).ok)
    return failed("That folder does not contain llama-server.exe.");
  Settings s = c.settings();
  s.engineDir = dir;
  c.save(s);
  return Json::object({{"ok", true}, {"engineDir", dir}});
}

Json useRecommended(Core& c) {
  Settings s = c.settings();
  s.engineDir = c.defaults().engineDir;
  c.save(s);
  if (present(os::wide(s.engineDir))) return Json::object({{"ok", true}, {"engineDir", s.engineDir}});
  return install(c);
}

// Before anything that needs the engine: it is there, or it is installed now.
Json ensure(Core& c) {
  const string dir = c.settings().engineDir;
  if (present(os::wide(dir))) return Json::object({{"ok", true}, {"installed", false}});
  if (build().engineUrl.empty()) {
    return failed("The AI engine (llama-server.exe) is not in " + dir
        + ", and this copy of the app has no engine download. Open Engine and choose a folder that has llama-server.exe, or build it there.");
  }
  c.log("The AI engine is not installed yet, so it is being installed first. This happens once.");
  return install(c);
}

Json runScript(Core& c, const Args& args) {
  const string name = arg(args, 0).string();
  std::vector<string> list;
  for (const Json& a : arg(args, 1).items()) {
    if (!a.is(Json::String)) return 1;
    list.push_back(a.string());
  }
  if (!c.checkScript(name, list).empty()) return 1;
  const bool removing = std::find(list.begin(), list.end(), "-Remove") != list.end();
  if (name == "Start-Local-Models.ps1" || (name == "Install-Startup.ps1" && !removing)) {
    if (const Json r = ensure(c); !r["ok"].boolean()) {
      c.log(r["error"].string());
      return 1;
    }
  }
  if (name == "Install-Startup.ps1") return c.ask("startup:set", {!removing}).boolean() == removing ? 1 : 0;
  return c.script(name, list);
}

}  // namespace

void addEngine(Core& c) {
  c.on("engine:status", [&c](const Args&) { return status(c); });
  c.on("engine:version", [&c](const Args&) { return Json(version(os::wide(c.settings().engineDir))); });
  c.on("engine:download", [&c](const Args&) { return install(c); });
  c.on("engine:update", [&c](const Args&) { return update(c); });
  c.on("engine:ensure", [&c](const Args&) { return ensure(c); });
  c.on("engine:use-recommended", [&c](const Args&) { return useRecommended(c); });
  c.on("engine:use-folder", [&c](const Args& a) { return setFolder(c, text(a, 0, "Choose a folder.")); });
  c.on("engine:smart-app-control", [&c](const Args&) { return smartAppControl(c); });
  c.on("engine:open-smart-app-control", [](const Args&) {
    string error;
    return process::openLink("windowsdefender://smartapp", error) ? Json::object({{"ok", true}}) : failed(error);
  });
  c.on("script:run", [&c](const Args& a) { return runScript(c, a); });
}

}  // namespace core
