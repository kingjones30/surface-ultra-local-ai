// The model router of the standard engine: a program of its own that goes on when the app closes, so GitHub Copilot and
// others can use the same models. The app starts and stops it with its own checked scripts (Core::script).
#include "core.h"
#include "programs.h"

using std::string;
using std::wstring;

namespace core {

string Core::routerLog() const {
  constexpr long long kMost = 256 << 10;
  const os::Handle file(CreateFileW(os::join(places.repo, L"logs\\local-models.log").c_str(), GENERIC_READ,
      FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr));
  LARGE_INTEGER size{}, at{};
  if (!file || !GetFileSizeEx(file.get(), &size)) return {};
  at.QuadPart = std::max(0ll, size.QuadPart - kMost);
  string out(static_cast<size_t>(size.QuadPart - at.QuadPart), '\0');
  DWORD read = 0;
  if (!SetFilePointerEx(file.get(), at, nullptr, FILE_BEGIN)
      || !ReadFile(file.get(), out.data(), static_cast<DWORD>(out.size()), &read, nullptr)) return {};
  return out.substr(0, read);
}

namespace {

bool answers(const Core& c, int forMs = 0) {
  const double until = os::nowMs() + forMs;
  while (c.localJson("/health")["status"].string() != "ok") {
    if (os::nowMs() >= until) return false;
    Sleep(200);
  }
  return true;
}

Json status(const Core& c) {
  const Json models = c.localJson("/models");
  Json loaded = Json::array(), all = Json::array();
  for (const Json& m : models["data"].items()) {
    all.push(m["id"]);
    if (m["status"]["value"].string() == "loaded") loaded.push(m["id"]);
  }
  return Json::object({{"running", answers(c)}, {"loaded", loaded}, {"models", all}});
}

// Whether the running router is one that this copy of the app started. Null: none runs, or Windows does not say.
Json isOwn(const Core& c) {
  const DWORD id = process::listener(c.settings().routerPort);
  if (!id) return {};
  string noted;
  os::readFile(os::join(c.places.repo, L"config\\router.pid"), noted, 64);
  return strtoul(noted.c_str(), nullptr, 10) == id;
}

string start(Core& c) {
  if (answers(c)) return {};
  if (c.ask("script:run", {"Start-Local-Models.ps1", Json::array()}).integer(1) != 0) {
    return "The router did not start. The log has the details.";
  }
  return answers(c, 10000) ? string() : "The router started but does not answer yet.";
}

string stop(Core& c) {
  if (!answers(c)) return {};
  if (c.ask("script:run", {"Stop-Local-Models.ps1", Json::array()}).integer(1) != 0) {
    return "The router did not stop. The log has the details.";
  }
  if (!answers(c)) return {};
  return "The router on port " + std::to_string(c.settings().routerPort) +
         " was not started by this app, so it was left running.";
}

Json said(const string& problem) {
  if (problem.empty()) return Json::object({{"ok", true}});
  return Json::object({{"ok", false}, {"error", problem}});
}

}  // namespace

void addRouter(Core& c) {
  c.on("router:status", [&c](const Args&) { return status(c); });
  c.on("router:own", [&c](const Args&) { return isOwn(c); });
  c.on("router:start", [&c](const Args&) { return said(start(c)); });
  c.on("router:stop", [&c](const Args&) { return said(stop(c)); });
}

}  // namespace core
