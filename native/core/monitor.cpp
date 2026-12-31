// The machine around the models: graphics card, router, services, disk.
#include "core.h"
#include "logic.h"
#include "loopback.h"
#include "monitor_rules.h"

#include <tlhelp32.h>

#include <psapi.h>

#include <algorithm>
#include <cctype>
#include <cmath>

using std::string;
using std::vector;
using std::wstring;

namespace core {

namespace {

const vector<string> kGpuFields = {"utilization.gpu", "memory.used", "memory.total", "temperature.gpu",
                                   "power.draw", "name", "driver_version"};

struct Fetched {
  bool failed = false;
  string error;
  int status = 0;
  Json json;
};

Fetched getJson(int port, const string& path, int timeoutMs) {
  const HttpAnswer a = loopback_http("GET", port, path, {}, {.timeout_ms = timeoutMs});
  if (a.status == 0) return {true, "No answer in time.", 0, {}};
  Json j;
  if (!Json::parse(a.body, j)) {
    return {true, "The answer from port " + std::to_string(port) + " was not JSON.", a.status, {}};
  }
  return {false, {}, a.status, j};
}

Json readGpu() {
  const string query =
      "--query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,name,driver_version";
  const process::Result r =
      process::run({process::tool(L"nvidia-smi"), os::wide(query), L"--format=csv,noheader,nounits"}, 8000);
  Json reading = monitor_rules::parseNvidiaSmiCsv(r.output, kGpuFields);
  if (!r.started) reading.set("unavailable", "nvidia-smi is not on this PC, so the graphics card could not be read.");
  else if (app::trim(r.output).empty()) reading.set("unavailable", "nvidia-smi returned nothing.");
  return reading;
}

// The pid the router wrote to config/router.pid, plus the working sets of the
// processes it started. A child that cannot be asked counts as zero; the call
// answers with words instead of numbers when the pid itself is unusable.
Json routerMemory(const Core& c) {
  const auto fail = [](const string& why) { return Json::object({{"bytes", Json()}, {"reason", why}}); };
  string saved;
  if (!os::readFile(os::join(c.places.repo, L"config\\router.pid"), saved, 256)) {
    return fail("The router did not record a process id.");
  }
  saved = app::trim(saved);
  if (saved.empty() || !std::all_of(saved.begin(), saved.end(), [](unsigned char ch) { return isdigit(ch); })) {
    return fail(saved.empty() ? "The router did not record a process id."
        : "The saved router process id is not a number.");
  }
  unsigned long id = 0;
  try {
    id = std::stoul(saved);
  } catch (...) {
    return fail("The saved router process id is not a number.");
  }
  if (id == 0 || id > 0xFFFFFFFFUL) return fail("The saved router process is not running.");
  const os::Handle snap(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0));
  if (!snap) return fail("The router process memory could not be read.");
  struct Seen {
    DWORD pid = 0, parent = 0;
  };
  vector<Seen> all;
  PROCESSENTRY32W e{sizeof e};
  for (BOOL more = Process32FirstW(snap.get(), &e); more; more = Process32NextW(snap.get(), &e)) {
    all.push_back({e.th32ProcessID, e.th32ParentProcessID});
  }
  bool rootThere = false;
  for (const Seen& s : all) {
    if (s.pid == id) rootThere = true;
  }
  if (!rootThere) return fail("The saved router process is not running.");
  const os::Handle root(OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, FALSE, static_cast<DWORD>(id)));
  PROCESS_MEMORY_COUNTERS pmc{};
  pmc.cb = sizeof pmc;
  wchar_t image[1024]{};
  DWORD imageSize = 1024;
  const bool rootRead = root && K32GetProcessMemoryInfo(root.get(), &pmc, sizeof pmc) &&
                        QueryFullProcessImageNameW(root.get(), 0, image, &imageSize);
  if (!rootRead) return fail("The router process memory could not be read.");
  string base = app::lower(os::utf8(wstring(image, imageSize)));
  const size_t cut = base.find_last_of("\\/");
  if (cut != string::npos) base = base.substr(cut + 1);
  if (base.ends_with(".exe")) base.resize(base.size() - 4);
  if (base != "llama-server") {
    return fail("The saved process id is running, but it is not the model router.");
  }
  Json rows = Json::array();
  rows.push(Json::object(
      {{"pid", static_cast<double>(id)}, {"parent", Json()}, {"bytes", static_cast<double>(pmc.WorkingSetSize)}}));
  for (const Seen& s : all) {
    if (s.parent != id || s.pid == id) continue;
    double bytes = 0;
    const os::Handle child(OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, FALSE, s.pid));
    PROCESS_MEMORY_COUNTERS kid{};
    kid.cb = sizeof kid;
    if (child && K32GetProcessMemoryInfo(child.get(), &kid, sizeof kid))
      bytes = static_cast<double>(kid.WorkingSetSize);
    rows.push(Json::object({{"pid", static_cast<double>(s.pid)}, {"parent", static_cast<double>(id)},
        {"bytes", bytes}}));
  }
  return Json::object({{"bytes", monitor_rules::sumProcessTree(rows, static_cast<double>(id))}, {"reason", Json()}});
}

// The whole folder, links left out. os::list
// cannot tell an empty folder from an unreadable one, so an unreadable folder
// inside counts as empty here instead of failing the call.
Json directoryBytes(const string& modelsDir) {
  const auto fail = [](const string& why) { return Json::object({{"bytes", Json()}, {"reason", why}}); };
  const wstring root = os::wide(modelsDir);
  const os::FileInfo at = os::info(root);
  if (!at.there) return fail("The models folder is not there yet.");
  if (!at.folder || at.link) return fail("The models path is not a folder.");
  double total = 0;
  vector<wstring> stack = {root};
  while (!stack.empty()) {
    const wstring current = stack.back();
    stack.pop_back();
    const vector<os::Entry> entries = os::list(current);
    for (const os::Entry& e : entries) {
      if (e.info.link) continue;
      if (e.info.folder) {
        stack.push_back(os::join(current, e.name));
      } else {
        total += static_cast<double>(e.info.size);
      }
    }
  }
  return Json::object({{"bytes", total}, {"reason", Json()}});
}

Json downServices(const string& error) {
  return Json::object(
      {{"running", false}, {"error", error}, {"npuReady", Json()}, {"npuError", Json()}, {"loaded", Json::array()}});
}

Json servicesView(const Core& c) {
  const Json h = c.ask("services:health");
  if (!h["running"].boolean()) {
    const string error = h["error"].string();
    return downServices(error.empty() || error.starts_with("Not reachable") ? "Voice and search is not running."
        : error);
  }
  return Json::object({{"running", true},
                       {"error", Json()},
                       {"npuReady", h["npuReady"]},
                       {"npuError", app::trim(h["npuError"].string()).empty() ? Json() : h["npuError"]},
                       {"loaded", monitor_rules::parseServicesHealth(h["raw"])["loaded"]}});
}

Json sample(const Core& c) {
  const Settings s = c.settings();
  const Json gpu = readGpu();
  const Fetched health = getJson(s.routerPort, "/health", 4000);
  const Fetched models = getJson(s.routerPort, "/models", 4000);
  const Json memory = routerMemory(c);
  const Json services = servicesView(c);
  const Json folder = directoryBytes(s.modelsDir);

  Json freeBytes, freeReason;
  if (s.modelsDir.empty()) {
    freeReason = "The models folder is not set.";
  } else {
    const double free = os::freeBytes(os::wide(s.modelsDir));
    if (!std::isfinite(free) || free < 0) {
      freeReason = "Free space on the models drive could not be read.";
    } else {
      freeBytes = free;
    }
  }

  const bool healthy = !health.failed && health.status == 200 && health.json.is(Json::Object) &&
                       health.json["status"].string() == "ok";
  Json router;
  if (models.failed && health.failed) {
    router = Json::object({{"reachable", false},
                           {"healthy", false},
                           {"error", health.error},
                           {"loaded", Json::array()},
                           {"loading", Json()}});
  } else if (models.failed) {
    router = Json::object({{"reachable", healthy},
                           {"healthy", healthy},
                           {"error", models.error},
                           {"loaded", Json::array()},
                           {"loading", Json()}});
  } else {
    router = monitor_rules::parseRouterModels(models.json, healthy);
    if (!healthy && !router["error"]) {
      router.set("healthy", false);
      router.set("error", health.failed ? Json(health.error) : Json("The router health check did not answer ok."));
    }
  }
  router.set("memoryBytes", memory["bytes"]);
  router.set("memoryReason", memory["reason"]);

  return Json::object({{"at", os::nowMs()},
                       {"gpu", gpu},
                       {"router", router},
                       {"services", services},
                       {"disk",
                        Json::object({{"freeBytes", freeBytes},
                                      {"freeReason", freeReason},
                                      {"folderBytes", folder["bytes"]},
                                      {"folderReason", folder["reason"]}})}});
}

}  // namespace

void addMonitor(Core& c) { c.on("monitor:sample", [&c](const Args&) { return sample(c); }); }

}  // namespace core
