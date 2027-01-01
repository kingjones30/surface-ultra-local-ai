// This PC: its chip and memory, the programs the app works with, starting with Windows, and the GitHub Copilot app.
#include <shlobj.h>
#include <shobjidl.h>
#include <tlhelp32.h>
#include <wrl/client.h>

#include <algorithm>
#include <cmath>
#include <mutex>
#include <set>

#include "core.h"
#include "logic.h"

using Microsoft::WRL::ComPtr;
using std::string;
using std::wstring;

namespace core {

namespace {

Json ok(bool value) { return Json::object({{"ok", value}}); }

// ---- the PC

Json systemInfo(const Core& c) {
  const process::Result r = process::run({process::tool(L"nvidia-smi"), L"--query-gpu=name,driver_version,memory.total",
      L"--format=csv,noheader"},
      15000);
  std::vector<string> gpu;
  if (r.ok()) {
    const string line = r.output.substr(0, r.output.find('\n'));
    for (size_t from = 0; from <= line.size();) {
      const size_t end = std::min(line.find(',', from), line.size());
      gpu.push_back(app::trim(line.substr(from, end - from)));
      from = end + 1;
    }
  }
  const auto part = [&](size_t i) { return i < gpu.size() && !gpu[i].empty() ? Json(gpu[i]) : Json(); };
  MEMORYSTATUSEX memory{sizeof memory};
  GlobalMemoryStatusEx(&memory);
  SYSTEM_INFO machine;
  GetNativeSystemInfo(&machine);
  const auto gb = [](double bytes) { return std::floor(bytes / 1e9 * 10 + .5) / 10; };
  const double free = os::freeBytes(os::wide(c.settings().modelsDir));
  return Json::object({{"arch", "arm64"},
                       {"osArch", machine.wProcessorArchitecture == PROCESSOR_ARCHITECTURE_ARM64 ? "arm64" : "x64"},
                       {"gpuName", part(0)},
                       {"driver", part(1)},
                       {"gpuMem", part(2)},
                       {"totalMemGB", gb(static_cast<double>(memory.ullTotalPhys))},
                       {"freeMemGB", gb(static_cast<double>(memory.ullAvailPhys))},
                       {"freeDiskGB", std::isfinite(free) ? Json(gb(free)) : Json()},
                       {"modelsDir", c.settings().modelsDir}});
}

// ---- programs from winget

struct Program {
  const char *id, *label;
};
constexpr Program kPrograms[] = {{"GitHub.CopilotApp", "GitHub Copilot app"},
                                 {"GitHub.Copilot", "GitHub Copilot CLI"},
                                 {"Git.Git", "Git"},
                                 {"Python.Python.3.13", "Python 3.13"}};

// What winget says, now and then, when another program uses it in the same moment.
constexpr int kWingetInternalError = static_cast<int>(0x8A150001);

class Winget {
 public:
  // Asked on every page change, so an answer is kept for a minute. An install forgets it.
  Json status(const Core& c) {
    std::lock_guard lock(m_);
    if (known_ && GetTickCount64() - at_ < 60000) return known_;
    // The whole list at once: one start of winget, and one answer for all.
    process::Result r;
    bool whole = false;
    for (int tries = 0; tries < 3 && !whole; tries++) {
      if (tries) Sleep(700);
      r = process::run({process::tool(L"winget"), L"list", L"--accept-source-agreements", L"--disable-interactivity"},
          60000);
      whole = r.ok() && fromCatalog(r.output);
      if (!r.ok() && r.code != kWingetInternalError) break;
    }
    if (!whole)
      c.log("winget could not list the programs: " + (!r.started ? r.error : r.ok() ? "its catalogue was not available"
          : "code " + std::to_string(r.code)));
    Json list = Json::array();
    for (const Program& p : kPrograms) {
      const Json there = whole ? Json(lists(r.output, p.id)) : Json();  // null: it could not be found out
      list.push(Json::object({{"id", p.id}, {"label", p.label}, {"installed", there}}));
    }
    if (!whole) return list;
    at_ = GetTickCount64();
    return known_ = list;
  }
  Json install(Core& c, const string& id) {
    const bool listed = std::any_of(std::begin(kPrograms), std::end(kPrograms), [&](const Program& p) {
      return id == p.id;
    });
    process::Options options;
    if (!listed || !c.tracked.begin("winget:" + id, options.cancel)) return 1;
    c.log("> winget install --id " + id + " -e --silent --accept-package-agreements --accept-source-agreements");
    options.window = true;
    options.leaveChildren = true;
    options.line = [&](std::string_view line) { c.log(line); };
    const process::Result r = process::run({process::tool(L"winget"), L"install", L"--id", os::wide(id), L"-e",
        L"--silent", L"--accept-package-agreements", L"--accept-source-agreements"},
        0, options);
    c.tracked.end("winget:" + id);
    if (!r.started) c.log("winget did not start: " + r.error);
    std::lock_guard lock(m_);
    known_ = Json();
    return r.started ? r.code : 1;
  }

 private:
  // While another program refreshes winget's catalogue, the list has every program but none of their ids. A list with
  // ids has "winget" in its last column at least once: Windows itself brings programs from there, Edge for one.
  static bool fromCatalog(const string& output) {
    for (size_t end = output.find('\n'); end != string::npos; end = output.find('\n', end + 1)) {
      const string line = app::trim(output.substr(end < 40 ? 0 : end - 40, std::min<size_t>(end, 40)));
      if (line.ends_with(" winget")) return true;
    }
    return false;
  }
  // One line for each program, with its id in a column of its own.
  static bool lists(const string& output, std::string_view id) {
    const auto blank = [&](size_t i) { return i >= output.size() || isspace(static_cast<unsigned char>(output[i])); };
    for (size_t at = output.find(id); at != string::npos; at = output.find(id, at + 1)) {
      if ((!at || blank(at - 1)) && blank(at + id.size())) return true;
    }
    return false;
  }
  std::mutex m_;
  Json known_;
  ULONGLONG at_ = 0;
};

// ---- starting with Windows

constexpr wchar_t kRouterLink[] = L"Super Ultra Model Router.lnk", kServicesLink[] = L"Super Ultra AI Services.lnk";

// Null in a copy that keeps its data somewhere else (tests): the shortcuts belong to the installed app.
wstring startupFolder(const Core& c) {
  const wstring own = os::env(L"SUPER_ULTRA_STARTUP");
  if (!own.empty()) return own;
  return os::env(L"SUPER_ULTRA_NATIVE_DATA").empty() ? os::folder(FOLDERID_Startup)
      : os::join(c.places.data, L"no-startup");
}

// Shortcuts of versions up to 1.0.10 had other names. Left behind, each would start its server a second time.
wstring link(const Core& c, const wchar_t* name) {
  const wstring dir = startupFolder(c), now = os::join(dir, name);
  const wstring old = os::join(dir, name == kRouterLink ? L"Surface Ultra Local Models Router.lnk"
      : L"Surface Ultra AI Services.lnk");
  if (os::isFile(old)) {
    if (os::isFile(now)) os::removeFile(old);
    else os::move(old, now);
  }
  return now;
}

bool makeLink(const wstring& file, const wstring& target, const wstring& arguments, const wstring& dir,
    const wchar_t* what) {
  ComPtr<IShellLinkW> s;
  ComPtr<IPersistFile> f;
  if (FAILED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&s)))) return false;
  s->SetPath(target.c_str());
  s->SetArguments(arguments.c_str());
  s->SetWorkingDirectory(dir.c_str());
  s->SetDescription(what);
  s->SetShowCmd(SW_SHOWMINNOACTIVE);
  return SUCCEEDED(s.As(&f)) && SUCCEEDED(f->Save(file.c_str(), TRUE));
}

// At sign-in Windows starts this program, not a script: "--start router" checks the scripts before it runs one.
struct Start {
  const char* what;      // after --start
  const wchar_t* link;
  const wchar_t* words;  // Windows shows them with the shortcut
  const char* script;
};
constexpr Start kRouterStart{"router", kRouterLink, L"Start the local model router at sign-in", "Start-At-SignIn.ps1"},
    kServicesStart{"services", kServicesLink, L"Start the AI services at sign-in", "Start-AI-Services.ps1"};

bool startAtSignIn(Core& c, const Start& start, bool on) {
  const wstring file = link(c, start.link);
  if (!on) return os::removeFile(file), false;
  os::makeFolders(os::parent(file));
  return makeLink(file, os::programFile(), L"--start " + os::wide(start.what), c.places.install, start.words)
      && os::isFile(file);
}

// A shortcut from before this program started them itself ran the script of this app's folder. Others are left alone.
void renewStart(Core& c, const Start& start) {
  const wstring file = link(c, start.link);
  ComPtr<IShellLinkW> s;
  ComPtr<IPersistFile> f;
  wchar_t arguments[4096] = L"";
  if (!os::isFile(file) || FAILED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&s)))
      || FAILED(s.As(&f)) || FAILED(f->Load(file.c_str(), STGM_READ))
      || FAILED(s->GetArguments(arguments, ARRAYSIZE(arguments)))) return;
  if (app::lower(os::utf8(arguments)).find(app::lower(os::utf8(c.places.repo + L"\\"))) != string::npos)
    startAtSignIn(c, start, true);
}

int runStart(Core& c, const string& what) {
  for (const Start& start : {kRouterStart, kServicesStart}) {
    if (what != start.what) continue;
    // Values that a script saved for a start without the app. The app hands over the current ones.
    os::removeFile(os::join(c.places.repo, L"config\\sign-in.json"));
    return c.script(start.script, {});
  }
  return 1;
}

Json lastSignIn(const Core& c) {  // written by Start-At-SignIn.ps1
  string raw;
  Json j;
  if (!os::readFile(os::join(c.places.repo, L"logs\\sign-in.json"), raw, 1 << 16) || !Json::parse(raw, j)) return {};
  if (!app::known(app::parseDate(j["at"].string())) || !j["ok"].is(Json::Bool)) return {};
  return Json::object({{"at", j["at"]}, {"ok", j["ok"]}, {"detail", app::cutUnits(j["detail"].string(), 400)}});
}

// ---- the GitHub Copilot app: found by where its program is, never by its name alone

struct Running {
  DWORD id = 0, parent = 0;
  bool copilot = false;
};
std::vector<Running> processes() {
  std::vector<Running> out;
  const os::Handle all(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0));
  PROCESSENTRY32W e{sizeof e};
  for (BOOL more = Process32FirstW(all.get(), &e); more; more = Process32NextW(all.get(), &e)) {
    Running r{e.th32ProcessID, e.th32ParentProcessID, false};
    const os::Handle p(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, r.id));
    wchar_t path[1024];
    DWORD size = 1024;
    if (p && QueryFullProcessImageNameW(p.get(), 0, path, &size))
      r.copilot = app::lower(os::utf8(path)).find("\\github copilot\\") != string::npos;
    out.push_back(r);
  }
  return out;
}
std::set<DWORD> copilotProcesses() {
  std::set<DWORD> out;
  for (const Running& r : processes()) {
    if (r.copilot) out.insert(r.id);
  }
  return out;
}
bool waitForCopilotToEnd(int ms) {
  for (const ULONGLONG until = GetTickCount64() + ms;;) {
    if (copilotProcesses().empty()) return true;
    if (GetTickCount64() > until) return false;
    Sleep(300);
  }
}

// Asks its windows to close. The app also runs without a window; what is left after a while is ended with its helpers.
Json closeCopilot() {
  std::set<DWORD> ids = copilotProcesses();
  EnumWindows([](HWND w, LPARAM l) -> BOOL {
    DWORD owner = 0;
    GetWindowThreadProcessId(w, &owner);
    if (reinterpret_cast<std::set<DWORD>*>(l)->count(owner) && IsWindowVisible(w)) PostMessageW(w, WM_CLOSE, 0, 0);
    return TRUE;
  }, reinterpret_cast<LPARAM>(&ids));
  if (waitForCopilotToEnd(8000)) return ok(true);
  const std::vector<Running> all = processes();
  ids = copilotProcesses();
  for (bool grew = true; grew;) {
    grew = false;
    for (const Running& r : all) grew = (ids.count(r.parent) && r.id && ids.insert(r.id).second) || grew;
  }
  for (const DWORD id : ids) {
    const os::Handle p(OpenProcess(PROCESS_TERMINATE, FALSE, id));
    if (p) TerminateProcess(p.get(), 1);
  }
  return ok(waitForCopilotToEnd(5000));
}

Json openCopilot(const Core& c) {
  const wstring dir = os::folder(FOLDERID_LocalAppData) + L"\\Programs\\GitHub Copilot\\";
  for (const wchar_t* name : {L"GitHub Copilot.exe", L"github.exe"}) {
    const os::FileInfo i = os::info(dir + name);
    if (!i.there || i.folder || i.link) continue;
    string error;
    if (process::open(dir + name, error)) return ok(true);
    c.log("Could not open GitHub Copilot: " + error);
    return Json::object({{"ok", false}, {"error", "Windows did not start GitHub Copilot: " + error}});
  }
  return Json::object({{"ok", false},
      {"error", "Could not find the GitHub Copilot app. Open it from the Start menu."}});
}

}  // namespace

void addSystem(Core& c) {
  c.on("system", [&c](const Args&) { return systemInfo(c); });
  c.on("link:open", [&c](const Args& a) {
    string error;
    if (process::openLink(arg(a, 0).string(), error)) return Json::object({{"ok", true}});
    c.log(error);
    return Json::object({{"ok", false}, {"error", error}});
  });

  const auto winget = std::make_shared<Winget>();
  c.on("winget:status", [&c, winget](const Args&) { return winget->status(c); });
  c.on("winget:install", [&c, winget](const Args& a) { return winget->install(c, arg(a, 0).string()); });

  c.on("startup:status", [&c](const Args&) { return Json(os::isFile(link(c, kRouterLink))); });
  c.on("startup:last", [&c](const Args&) { return lastSignIn(c); });
  c.on("startup:set", [&c](const Args& a) { return Json(startAtSignIn(c, kRouterStart, arg(a, 0).boolean())); });
  c.on("startup:renew", [&c](const Args&) {
    for (const Start& start : {kRouterStart, kServicesStart}) renewStart(c, start);
    return Json();
  });
  c.on("startup:run", [&c](const Args& a) { return Json(runStart(c, text(a, 0, "Say what to start."))); });
  c.on("npu:startupStatus", [&c](const Args&) { return Json::object({{"on", os::isFile(link(c, kServicesLink))}}); });
  c.on("npu:setStartup", [&c](const Args& a) {
    const bool wanted = arg(a, 0).boolean(), on = startAtSignIn(c, kServicesStart, wanted);
    return Json::object({{"ok", on == wanted}, {"on", on}});
  });

  c.on("copilot:status", [](const Args&) { return Json::object({{"running", !copilotProcesses().empty()}}); });
  c.on("copilot:close", [](const Args&) { return closeCopilot(); });
  c.on("copilot:open", [&c](const Args&) { return openCopilot(c); });
}

}  // namespace core
