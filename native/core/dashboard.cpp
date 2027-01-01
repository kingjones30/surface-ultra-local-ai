// The Dashboard: snapshot, load, unload, modes, engine. Rules in dashboard_rules.h; the router is read over
// loopback, the GPU through nvidia-smi, the router's memory through the Windows API.
#include <algorithm>
#include <cmath>
#include <map>
#include <mutex>
#include <set>
#include <string>

#include "copilot_center_rules.h"
#include "core.h"
#include "dashboard_rules.h"
#include "logic.h"
#include "loopback.h"
#include "net.h"
#include "routing.h"

// After the app's headers: the memory API needs the Windows types first.
#include <psapi.h>
#include <tlhelp32.h>

using std::string;
using std::wstring;
namespace rules = dashboard_rules;

namespace core {

namespace {

struct Dash {
  std::mutex m;         // for what is below
  std::mutex changing;  // held while a mode changes, which can take a while
  std::map<string, string> lastLoadErrors;  // model id -> why its last load failed
  string versionKey, version;               // engineVersion cache: one engine file
  bool versionNull = false;
};

struct Reply {
  int status = 0;
  string text;
  Json json;
  bool timedOut = false;
};

Reply requestJson(const char* method, int port, const string& target, const string& body, int timeoutMs) {
  Reply out;
  const HttpAnswer a = loopback_http(method, port, target, body, {.timeout_ms = timeoutMs});
  out.status = a.status;
  out.text = a.body;
  out.timedOut = a.timed_out;
  Json::parse(a.body, out.json);
  return out;
}

bool routerHealthy(int port) {
  const Reply health = requestJson("GET", port, "/health", {}, 3000);
  return health.status == 200 && health.json["status"].is(Json::String) &&
         health.json["status"].string() == "ok";
}

// ---- catalog and modes ----

rules::FitRecipe fitOf(const Json& recipe) {
  rules::FitRecipe out;
  out.id = recipe["id"].string();
  out.memoryGB = recipe["memoryGB"].number();
  const Json& ctx = recipe["preset"]["ctx-size"];
  if (ctx.is(Json::Number) && ctx.number() > 0 && ctx.number() == std::floor(ctx.number()))
    out.ctxSize = static_cast<int>(ctx.number());
  else if (ctx.is(Json::String))
    out.ctxSize = atoi(ctx.string().c_str());
  if (out.ctxSize < 0) out.ctxSize = 0;
  const Json& fit = recipe["fitGB"];
  if (fit.is(Json::Object)) {
    for (const auto& [name, gb] : fit.members()) {
      if (name.empty() || name.size() > 7 || name[0] == '0') continue;
      bool digits = true;
      for (const char c : name) digits = digits && c >= '0' && c <= '9';
      if (digits && gb.is(Json::Number) && gb.number() > 0) out.fitGB.push_back({atoi(name.c_str()), gb.number()});
    }
    std::sort(out.fitGB.begin(), out.fitGB.end());
  }
  return out;
}

void downloaded(const Core& c, std::vector<string>& ids, std::vector<rules::FitRecipe>& recipes) {
  const Settings s = c.settings();
  // The catalog outlives the loop: iterating a temporary's members would dangle.
  const Json catalog = c.catalog();
  for (const Json& recipe : catalog["recipes"].items()) {
    bool allThere = !recipe["files"].items().empty();
    for (const Json& f : recipe["files"].items()) {
      const wstring path = os::join(os::wide(s.modelsDir), os::wide(f["saveAs"].string()));
      if (static_cast<double>(os::fileSize(path)) != f["size"].number()) allThere = false;
    }
    if (allThere) {
      ids.push_back(recipe["id"].string());
      recipes.push_back(fitOf(recipe));
    }
  }
}

const char* modeWord(rules::Mode mode) {
  if (mode == rules::Mode::Always) return "always on";
  if (mode == rules::Mode::Iced) return "iced (parked, not served)";
  return "on demand";
}

// ---- the GPU: one nvidia-smi reading, parsed the way the Monitor does ----

std::vector<string> splitCsv(const string& line) {
  std::vector<string> out;
  string cur;
  bool quoted = false;
  for (size_t i = 0; i < line.size(); i++) {
    const char c = line[i];
    if (quoted) {
      if (c == '"') {
        if (i + 1 < line.size() && line[i + 1] == '"') {
          cur += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cur += c;
      }
    } else if (c == '"') {
      quoted = true;
    } else if (c == ',') {
      out.push_back(app::trim(cur));
      cur.clear();
    } else {
      cur += c;
    }
  }
  out.push_back(app::trim(cur));
  return out;
}

bool wordChar(char c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_';
}

// [N/A], N/A, "not supported" and its siblings: the card did not report this reading.
bool naToken(const string& raw) {
  if (raw.empty()) return true;
  string bare;
  for (const char c : app::lower(raw)) {
    if (c != ' ' && c != '\t' && c != '[' && c != ']') bare += c;
  }
  return bare == "n/a" || bare == "na" || bare == "notsupported" || bare == "insufficientpermissions" ||
         bare == "unknownerror";
}

// nvidia-smi numbers are plain or have a unit suffix. Grouping commas are thousands.
double parseMetric(const string& raw) {
  string text = app::trim(raw);
  if (naToken(text)) return app::kNone;
  string noPercent;
  for (const char c : text) {
    if (c != '%') noPercent += c;
  }
  // Whole-word units only: a unit letter inside a word (a card name) is kept.
  static const char* kUnits[] = {"mib", "gib", "mb", "gb", "w", "c"};
  string noUnits;
  for (size_t i = 0; i < noPercent.size();) {
    bool unit = false;
    for (const char* u : kUnits) {
      const size_t len = strlen(u);
      if (i + len <= noPercent.size() && app::lower(noPercent.substr(i, len)) == u &&
          (i == 0 || !wordChar(noPercent[i - 1])) &&
          (i + len >= noPercent.size() || !wordChar(noPercent[i + len]))) {
        i += len;
        unit = true;
        break;
      }
    }
    if (!unit) noUnits += noPercent[i++];
  }
  string stripped;
  for (size_t i = 0; i < noUnits.size();) {
    // The degree sign (U+00B0).
    if (static_cast<unsigned char>(noUnits[i]) == 0xC2 && i + 1 < noUnits.size() &&
        static_cast<unsigned char>(noUnits[i + 1]) == 0xB0) {
      i += 2;
    } else {
      stripped += noUnits[i++];
    }
  }
  text = app::trim(stripped);
  if (naToken(text)) return app::kNone;
  string normalized;
  {
    // Grouping thousands first (1,000,000); otherwise the first comma reads as a decimal point (1,5).
    size_t pos = 0;
    bool grouped = text.size() > 4 && text[0] >= '0' && text[0] <= '9';
    size_t head = 0;
    while (grouped && head < text.size() && text[head] >= '0' && text[head] <= '9') head++;
    grouped = grouped && head >= 1 && head <= 3 && head < text.size() && text[head] == ',';
    for (size_t i = head; grouped && i < text.size();) {
      if (text[i] != ',' || i + 4 > text.size()) {
        grouped = false;
        break;
      }
      for (size_t k = 1; grouped && k <= 3; k++) grouped = text[i + k] >= '0' && text[i + k] <= '9';
      if (!grouped) break;
      i += 4;
      if (i < text.size() && text[i] == '.') {
        i++;
        if (i >= text.size() || text[i] < '0' || text[i] > '9') {
          grouped = false;
          break;
        }
        while (i < text.size() && text[i] >= '0' && text[i] <= '9') i++;
      }
      pos = i;
    }
    grouped = grouped && pos == text.size();
    if (grouped) {
      for (const char c : text) {
        if (c != ',') normalized += c;
      }
    } else {
      normalized = text;
      const size_t comma = normalized.find(',');
      if (comma != string::npos) normalized[comma] = '.';
    }
  }
  size_t pos = 0;
  if (pos < normalized.size() && (normalized[pos] == '+' || normalized[pos] == '-')) pos++;
  size_t head = 0;
  while (pos < normalized.size() && normalized[pos] >= '0' && normalized[pos] <= '9') {
    pos++;
    head++;
  }
  if (head == 0) return app::kNone;
  if (pos < normalized.size() && normalized[pos] == '.') {
    pos++;
    size_t frac = 0;
    while (pos < normalized.size() && normalized[pos] >= '0' && normalized[pos] <= '9') {
      pos++;
      frac++;
    }
    if (frac == 0) return app::kNone;
  }
  if (pos != normalized.size()) return app::kNone;
  char* end = nullptr;
  const double value = strtod(normalized.c_str(), &end);
  if (!std::isfinite(value)) return app::kNone;
  return value;
}

string metricNote(const string& raw, const char* label) {
  const string text = app::trim(raw);
  if (naToken(text)) return "nvidia-smi did not report " + string(label) + ".";
  return "nvidia-smi returned \"" + text + "\" for " + label + ", which is not a number.";
}

struct Gpu {
  double usedMiB = app::kNone, totalMiB = app::kNone, util = app::kNone, tempC = app::kNone, powerW = app::kNone;
  string name, driver, unavailable, noteMemory, noteUtil, noteTemp, notePower, noteName, noteDriver;
};

Gpu readGpu() {
  static const char* kFields[] = {"utilization.gpu", "memory.used",         "memory.total",
                                  "temperature.gpu", "power.draw",           "name",
                                  "driver_version"};
  string fields;
  for (const char* f : kFields) fields += (fields.empty() ? "" : ",") + string(f);
  const process::Result r = process::run(
      {process::tool(L"nvidia-smi"), L"--query-gpu=" + os::wide(fields), L"--format=csv,noheader,nounits"}, 8000);
  Gpu out;
  string text = app::trim(r.output);
  if (text.empty()) text = app::trim(r.error);
  std::vector<string> rows;
  for (size_t from = 0; from <= text.size();) {
    size_t end = text.find('\n', from);
    if (end == string::npos) end = text.size();
    const string row = app::trim(text.substr(from, end - from));
    from = end + 1;
    if (!row.empty()) rows.push_back(row);
  }
  // The first CSV row wins: a header row (the field names) and failures do not count.
  string data;
  for (const string& row : rows) {
    if (row.find(',') == string::npos || app::lower(row).rfind("failed", 0) == 0) continue;
    const std::vector<string> parts = splitCsv(row);
    bool header = true;
    for (size_t i = 0; i < 7; i++) {
      const string cell = i < parts.size() ? app::lower(parts[i]) : string();
      if (cell != kFields[i]) header = false;
    }
    if (!header) {
      data = row;
      break;
    }
  }
  if (data.empty()) {
    if (text.empty()) {
      out.unavailable = r.error.empty() ? "nvidia-smi returned nothing." : r.error;
      return out;
    }
    for (const string& row : rows) {
      if (app::lower(row).rfind("failed", 0) != 0) {
        out.unavailable = row;
        return out;
      }
    }
    out.unavailable = rows.front();
    return out;
  }
  const std::vector<string> parts = splitCsv(data);
  const auto cell = [&](size_t i) { return i < parts.size() ? parts[i] : string(); };
  out.util = parseMetric(cell(0));
  out.usedMiB = parseMetric(cell(1));
  out.totalMiB = parseMetric(cell(2));
  out.tempC = parseMetric(cell(3));
  out.powerW = parseMetric(cell(4));
  if (!app::known(out.util)) out.noteUtil = metricNote(cell(0), "utilization");
  if (!app::known(out.usedMiB) || !app::known(out.totalMiB)) {
    // Memory used and memory total share one note, in that order.
    string both;
    if (!app::known(out.usedMiB)) both = metricNote(cell(1), "memory used");
    if (!app::known(out.totalMiB)) both += (both.empty() ? "" : " ") + metricNote(cell(2), "memory total");
    out.noteMemory = both;
  }
  if (!app::known(out.tempC)) out.noteTemp = metricNote(cell(3), "temperature");
  if (!app::known(out.powerW)) out.notePower = metricNote(cell(4), "power");
  if (naToken(cell(5)))
    out.noteName = "nvidia-smi did not report a graphics card name.";
  else
    out.name = cell(5);
  if (naToken(cell(6)))
    out.noteDriver = "nvidia-smi did not report a driver version.";
  else
    out.driver = cell(6);
  return out;
}

// ---- the router process's memory, through the Windows API ----

struct Mem {
  double bytes = app::kNone;
  string reason;
};

Mem routerMemory(const Core& c) {
  Mem out;
  string raw;
  if (!os::readFile(os::join(c.places.repo, L"config\\router.pid"), raw, 1 << 16)) {
    out.reason = "The router did not record a process id.";
    return out;
  }
  raw = app::trim(raw);
  if (raw.empty() || raw.size() > 10 || raw.find_first_not_of("0123456789") != string::npos) {
    out.reason = "The saved router process id is not a number.";
    return out;
  }
  const DWORD pid = static_cast<DWORD>(strtoul(raw.c_str(), nullptr, 10));
  const os::Handle snapshot(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0));
  if (!snapshot) {
    out.reason = "The router process memory could not be read.";
    return out;
  }
  std::map<DWORD, DWORD> parent;
  std::set<DWORD> alive;
  PROCESSENTRY32W e{sizeof e};
  for (BOOL more = Process32FirstW(snapshot.get(), &e); more; more = Process32NextW(snapshot.get(), &e)) {
    alive.insert(e.th32ProcessID);
    parent[e.th32ProcessID] = e.th32ParentProcessID;
  }
  if (!alive.count(pid)) {
    out.reason = "The saved router process is not running.";
    return out;
  }
  const os::Handle root(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid));
  wchar_t path[1024]{};
  DWORD size = 1024;
  if (!root || !QueryFullProcessImageNameW(root.get(), 0, path, &size) ||
      app::lower(os::utf8(path)).find("llama-server") == string::npos) {
    out.reason = "The saved process id is running, but it is not the model router.";
    return out;
  }
  std::set<DWORD> tree{pid};
  for (bool grew = true; grew;) {
    grew = false;
    for (const auto& [child, par] : parent) grew = (tree.count(par) && tree.insert(child).second) || grew;
  }
  double total = 0;
  for (const DWORD id : tree) {
    const os::Handle p(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, FALSE, id));
    PROCESS_MEMORY_COUNTERS counters{};
    if (!p || !GetProcessMemoryInfo(p.get(), &counters, sizeof counters)) {
      out.reason = id == pid ? "The router process memory could not be read."
                             : "A program started by the router did not report its memory.";
      out.bytes = app::kNone;
      return out;
    }
    total += static_cast<double>(counters.WorkingSetSize);
  }
  out.bytes = total;
  return out;
}

// ---- services health, parsed like the Monitor ----

Json servicesStatus(const Core& c) {
  const int port = c.services().port;
  const Reply r = requestJson("GET", port, "/health", {}, 8000);
  const auto view = [&](bool running, const string& error, const Json& body) {
    bool npuReadyNull = true;
    bool npuReady = false;
    string npuError;
    Json loaded = Json::array();
    if (running && body.is(Json::Object)) {
      const auto pushLoaded = [&](const string& name) {
        if (!app::trim(name).empty()) loaded.push(Json(name));
      };
      // Names that /health says are actually in memory. Compiled-but-idle models stay off the list.
      if (body["npu"].is(Json::Object)) {
        const Json& npu = body["npu"];
        if (npu["ready"].is(Json::Bool)) {
          npuReadyNull = false;
          npuReady = npu["ready"].boolean();
        }
        if (npu["error"].is(Json::String) && !app::trim(npu["error"].string()).empty())
          npuError = npu["error"].string();
        if (npu["speech"].is(Json::Object)) {
          for (const auto& [name, info] : npu["speech"].members()) {
            if (info.is(Json::Object) && info["loaded"].is(Json::Bool) && info["loaded"].boolean())
              pushLoaded(name);
          }
        }
        if (npu["models"].is(Json::Object)) {
          for (const auto& [_, group] : npu["models"].members()) {
            if (!group.is(Json::Object)) continue;
            for (const auto& [name, info] : group.members()) {
              if (info.is(Json::Object) && info["loaded_buckets"].is(Json::Array) &&
                  !info["loaded_buckets"].items().empty())
                pushLoaded(name);
            }
          }
        }
      }
      if (body["cpu_models_loaded"].is(Json::Object)) {
        for (const auto& [name, on] : body["cpu_models_loaded"].members()) {
          if (on.is(Json::Bool) && on.boolean()) pushLoaded(name);
        }
      }
    }
    // One list, each name once.
    Json unique = Json::array();
    for (const Json& name : loaded.items()) {
      bool seen = false;
      for (const Json& have : unique.items()) seen = seen || have.string() == name.string();
      if (!seen) unique.push(name);
    }
    return Json::object({{"running", running},
                         {"error", error.empty() ? Json() : Json(error)},
                         {"npuReady", npuReadyNull ? Json() : Json(npuReady)},
                         {"npuError", npuError.empty() ? Json() : Json(npuError)},
                         {"loaded", unique},
                         {"port", port}});
  };
  if (r.status != 200) return view(false, "The services did not answer.", Json());
  return view(true, {}, r.json);
}

// ---- snapshot ----

string engineVersion(Core& c, const std::shared_ptr<Dash>& state) {
  const wstring exe = os::join(os::wide(c.settings().engineDir), L"llama-server.exe");
  const os::FileInfo info = os::info(exe);
  const string key = os::utf8(exe) + "|" + std::to_string(info.changed) + "|" + std::to_string(info.size);
  {
    std::lock_guard lock(state->m);
    if (state->versionKey == key) return state->versionNull ? string() : state->version;
  }
  string version;
  if (info.there && !info.folder) {
    // The first `version:` line of the engine's own answer.
    const process::Result r = process::run({exe, L"--version"}, 15000);
    const string both = r.output;
    for (size_t from = 0; from <= both.size();) {
      size_t end = both.find('\n', from);
      if (end == string::npos) end = both.size();
      const string line = app::trim(both.substr(from, end - from));
      from = end + 1;
      if (line.size() > 8 && app::lower(line.substr(0, 8)) == "version:") {
        version = app::trim(line.substr(8));
        break;
      }
    }
  }
  std::lock_guard lock(state->m);
  state->versionKey = key;
  state->versionNull = version.empty();
  state->version = version;
  return version;
}

Json snapshot(Core& c, const std::shared_ptr<Dash>& state) {
  const Settings s = c.settings();
  if (string problem = rules::writeModesFile(c.places.repo, s.modelModes); !problem.empty()) fail(problem);
  const int port = s.routerPort;
  const Gpu gpu = readGpu();
  const bool running = routerHealthy(port);
  const Reply models = requestJson("GET", port, "/models", {}, 4000);
  const Reply slots = requestJson("GET", port, "/slots", {}, 4000);
  const string version = engineVersion(c, state);
  const Json services = servicesStatus(c);

  MEMORYSTATUSEX memory{sizeof memory};
  GlobalMemoryStatusEx(&memory);
  const double osGB = std::round(static_cast<double>(memory.ullTotalPhys) / 1e9 * 10) / 10;
  const std::optional<app::Budget> budget =
      app::known(gpu.totalMiB) ? app::gpuBudget(gpu.totalMiB, osGB) : std::optional<app::Budget>();
  const double budgetGB = budget ? budget->budgetGB : app::kNone;

  const std::vector<rules::RouterModelState> states = rules::parseRouterModelStates(models.json);
  std::vector<string> downloadedIds;
  std::vector<rules::FitRecipe> fits;
  downloaded(c, downloadedIds, fits);
  // Titles for the page, from the same catalog the fits came from.
  const Json catalog = c.catalog();
  std::map<string, rules::RouterModelState> stateById;
  for (const auto& st : states) stateById[st.id] = st;
  std::vector<string> loadedIds;
  for (const auto& st : states) {
    if (st.state == "loaded" || st.state == "sleeping") loadedIds.push_back(st.id);
  }

  // Metrics only for models that are loaded and awake: asking for any other model would load it.
  std::map<string, rules::ModelAnalytics> perModel;
  bool anyMetrics = false;
  const bool slotsOk = slots.status == 200 && slots.json.is(Json::Array);
  const double slotsSpeed = slotsOk ? rules::tokensPerSecFromSlots(slots.json) : app::kNone;
  if (running) {
    for (const rules::FitRecipe& recipe : fits) {
      const auto at = stateById.find(recipe.id);
      if (at == stateById.end() || at->second.state != "loaded") continue;
      if (rules::modeOf(s.modelModes, recipe.id) == rules::Mode::Iced) continue;
      const Reply m = requestJson("GET", port, "/metrics?model=" + net::encode(recipe.id) + "&autoload=false", {},
                                  4000);
      if (m.status == 200 && m.text.find("llamacpp:") != string::npos) {
        anyMetrics = true;
        perModel[recipe.id] = rules::analyticsFromModelMetrics(m.text);
      }
    }
  }
  string analyticsNote;
  if (!running) {
    analyticsNote = "The engine is stopped, so there are no counters to read.";
  } else if (std::none_of(states.begin(), states.end(),
                           [](const rules::RouterModelState& st) { return st.state == "loaded"; })) {
    analyticsNote = "No model is loaded, so there are no counters to read.";
  } else if (anyMetrics || slotsOk) {
    analyticsNote =
        "The engine serves token counters per loaded model, but no request count and no last-used time, so those two stay empty.";
  } else {
    analyticsNote =
        "The loaded models served no counters: this engine was started without --metrics. Start the engine again from here to turn them on. Nothing is estimated.";
  }

  const Mem routerMem = running && loadedIds.size() == 1 ? routerMemory(c) : Mem{};
  const string logTail = std::any_of(states.begin(), states.end(), [](const rules::RouterModelState& st) {
    return st.state == "failed";
  }) ? c.routerLog() : string();

  Json modelList = Json::array();
  for (const rules::FitRecipe& recipe : fits) {
    const rules::Mode mode = rules::modeOf(s.modelModes, recipe.id);
    const auto at = stateById.find(recipe.id);
    const bool listed = at != stateById.end();
    const string routerState = mode == rules::Mode::Iced ? "iced" : (listed ? at->second.state : string());
    const bool loaded = listed && (at->second.state == "loaded" || at->second.state == "sleeping");
    if (loaded) {
      std::lock_guard lock(state->m);
      state->lastLoadErrors.erase(recipe.id);
    }
    rules::ModelAnalytics analytics = perModel.count(recipe.id) ? perModel[recipe.id] : rules::ModelAnalytics{};
    if (loaded && app::known(slotsSpeed)) analytics.tokensPerSec = slotsSpeed;
    const rules::Need fit = rules::needOf(recipe, budgetGB);
    string lastError;
    if (!loaded) {
      std::lock_guard lock(state->m);
      const auto remembered = state->lastLoadErrors.find(recipe.id);
      if (listed && at->second.state == "failed") {
        lastError = remembered != state->lastLoadErrors.end() ? remembered->second
                                                              : rules::lastRouterLogError(logTail, recipe.id);
        if (lastError.empty()) lastError = at->second.error;
      } else if (listed && at->second.hasError) {
        lastError = at->second.error;
      } else if (remembered != state->lastLoadErrors.end()) {
        lastError = remembered->second;
      }
    }
    string health;
    if (!running)
      health = "router stopped";
    else if (mode == rules::Mode::Iced)
      health = "iced";
    else if (loaded)
      health = at->second.state;
    else
      health = listed ? at->second.state : "not listed";
    double measuredGB = app::kNone;
    string measuredNote;
    if (loaded) {
      if (loadedIds.size() == 1 && app::known(routerMem.bytes)) {
        measuredGB = std::round(routerMem.bytes / 1e9 * 10) / 10;
      } else if (loadedIds.size() == 1) {
        measuredNote = routerMem.reason.empty() ? "The router process memory could not be read." : routerMem.reason;
      } else {
        measuredNote = "Per-model memory is not reported by the router; only the whole router process is measured.";
      }
    }
    // The catalog memory is what the presets writer runs: the recipe's memory at its own context.
    Json entry = Json::object(
        {{"id", recipe.id},
         {"title", [&] {
            for (const Json& r : catalog["recipes"].items()) {
              if (r["id"].string() == recipe.id && r["title"].is(Json::String)) return r["title"].string();
            }
            return recipe.id;
          }()},
         {"mode", rules::modeName(mode)},
         {"routerState", listed || mode == rules::Mode::Iced ? Json(routerState) : Json()},
         {"loaded", loaded},
         {"catalogGB", recipe.memoryGB},
         {"needGB", app::known(fit.need) ? Json(fit.need) : Json()},
         {"measuredGB", app::known(measuredGB) ? Json(measuredGB) : Json()},
         {"measuredNote", measuredNote.empty() ? Json() : Json(measuredNote)},
         {"health", health},
         {"lastError", lastError.empty() ? Json() : Json(lastError)},
         {"analytics",
          Json::object({{"requests", app::known(analytics.requests) ? Json(analytics.requests) : Json()},
                        {"tokensPerSec", app::known(analytics.tokensPerSec) ? Json(analytics.tokensPerSec) : Json()},
                        {"lastUsedAt", Json()}})},
         {"analyticsNote", analyticsNote}});
    modelList.push(std::move(entry));
  }

  const rules::Together together =
      rules::togetherCombo([&] {
        std::vector<rules::FitRecipe> open;
        for (const auto& f : fits) {
          if (rules::modeOf(s.modelModes, f.id) != rules::Mode::Iced) open.push_back(f);
        }
        return open;
      }(), budgetGB);
  Json togetherIds = Json::array();
  for (const string& id : together.ids) togetherIds.push(id);

  Json gpuJson = Json::object({{"name", gpu.name.empty() ? Json() : Json(gpu.name)},
                               {"driver", gpu.driver.empty() ? Json() : Json(gpu.driver)},
                               {"utilization", app::known(gpu.util) ? Json(gpu.util) : Json()},
                               {"memoryUsedMiB", app::known(gpu.usedMiB) ? Json(gpu.usedMiB) : Json()},
                               {"memoryTotalMiB", app::known(gpu.totalMiB) ? Json(gpu.totalMiB) : Json()},
                               {"temperatureC", app::known(gpu.tempC) ? Json(gpu.tempC) : Json()},
                               {"powerW", app::known(gpu.powerW) ? Json(gpu.powerW) : Json()},
                               {"unavailable", gpu.unavailable.empty() ? Json() : Json(gpu.unavailable)},
                               {"notes",
                                   Json::object({{"utilization", gpu.noteUtil.empty() ? Json() : Json(gpu.noteUtil)},
                                                        {"memory", gpu.noteMemory.empty() ? Json()
                                                            : Json(gpu.noteMemory)},
                                                        {"temperature", gpu.noteTemp.empty() ? Json()
                                                            : Json(gpu.noteTemp)},
                                                        {"power", gpu.notePower.empty() ? Json() : Json(gpu.notePower)},
                                                        {"name", gpu.noteName.empty() ? Json() : Json(gpu.noteName)},
                                                        {"driver", gpu.noteDriver.empty() ? Json()
                                                            : Json(gpu.noteDriver)}})},
                               {"freeMiB", app::known(gpu.totalMiB) && app::known(gpu.usedMiB)
                                               ? Json(gpu.totalMiB - gpu.usedMiB)
                                               : Json()}});
  return Json::object(
      {{"at", os::nowMs()},
       {"engine",
        Json::object({{"running", running},
                      {"port", port},
                      {"version", version.empty() ? Json() : Json(version)},
                      {"error", running ? Json() : Json("The router did not answer its health check.")}})},
       {"gpu", gpuJson},
       {"budget", budget ? Json::object({{"dedicatedGB", budget->dedicatedGB},
                                         {"sharedGB", budget->sharedGB},
                                         {"usableGB", budget->usableGB},
                                         {"budgetGB", budget->budgetGB}})
                         : Json()},
       {"models", modelList},
       {"services", services},
       {"servicesRawLoaded", services["loaded"]},
       {"together",
        Json::object({{"ids", togetherIds},
                      {"totalGB", app::known(together.totalGB) ? Json(together.totalGB) : Json()}})},
       {"modelsMax", rules::modelsMaxFor(s.modelModes, downloadedIds, mostReady(c))}});
}

bool waitUntilUnloaded(int port, const std::vector<string>& ids, int timeoutMs) {
  for (const double start = os::nowMs(); os::nowMs() - start < timeoutMs;) {
    const Reply models = requestJson("GET", port, "/models", {}, 8000);
    bool left = false;
    for (const auto& st : rules::parseRouterModelStates(models.json)) {
      if (std::find(ids.begin(), ids.end(), st.id) == ids.end()) continue;
      if (st.state == "loaded" || st.state == "sleeping" || st.state == "loading") left = true;
    }
    if (!left) return true;
    Sleep(1000);
  }
  return false;
}

string rememberFailure(const std::shared_ptr<Dash>& state, const string& id, const string& detail) {
  std::lock_guard lock(state->m);
  state->lastLoadErrors[id] = detail;
  return detail;
}

Json loadModel(Core& c, const std::shared_ptr<Dash>& state, const string& id) {
  if (!rules::validRecipeId(id)) return Json::object({{"ok", false}, {"detail", "That model id is not valid."}});
  const Settings s = c.settings();
  if (rules::modeOf(s.modelModes, id) == rules::Mode::Iced)
    return Json::object({{"ok", false}, {"detail", id + " is iced. Thaw it first."}});
  const Json snap = snapshot(c, state);
  const Json* model = nullptr;
  for (const Json& m : snap["models"].items()) {
    if (m["id"].string() == id) {
      model = &m;
      break;
    }
  }
  if (!model) return Json::object({{"ok", false}, {"detail", id + " is not downloaded."}});
  if (!snap["engine"]["running"].boolean())
    return Json::object({{"ok", false}, {"detail", "The engine is stopped. Start it first."}});
  if ((*model)["loaded"].boolean()) return Json::object({{"ok", true}, {"detail", id + " is already loaded."}});
  // Several models may stay: the guard makes room only when memory is short, and says no rather than fill it up.
  if (const std::optional<Loaded> guarded = guardedLoad(c, id)) {
    if (guarded->ok) {
      std::lock_guard lock(state->m);
      state->lastLoadErrors.erase(id);
      return Json::object({{"ok", true}, {"detail", id + " is loaded."}});
    }
    string detail = guarded->error;
    if (detail.empty()) detail = rules::lastRouterLogError(c.routerLog(), id);
    if (detail.empty()) detail = id + " did not load.";
    return Json::object({{"ok", false}, {"detail", rememberFailure(state, id, detail)}});
  }
  const int port = s.routerPort;
  std::vector<rules::Loaded> loaded;
  for (const Json& m : snap["models"].items()) {
    if (!m["loaded"].boolean()) continue;
    rules::Loaded l;
    l.id = m["id"].string();
    l.mode = rules::modeOf(s.modelModes, l.id);
    loaded.push_back(l);
  }
  const rules::LoadPlan plan =
      rules::planLoad(id, rules::modeOf(s.modelModes, id), loaded, snap["modelsMax"].integer(1));
  string notes;
  if (!plan.unloadFirst.empty()) {
    std::vector<string> unloaded;
    for (const string& other : plan.unloadFirst) {
      const Reply r = requestJson("POST", port, "/models/unload", Json::object({{"model", other}}).dump(), 60000);
      if (r.status >= 200 && r.status < 300) unloaded.push_back(other);
    }
    if (!unloaded.empty()) {
      waitUntilUnloaded(port, unloaded, 60000);
      for (size_t i = 0; i < unloaded.size(); i++) notes += (i ? ", " : "") + unloaded[i];
      notes += string(unloaded.size() == 1 ? " was" : " were") + " unloaded first, so " + id +
               " takes the swap slot. ";
    }
  }
  const Gpu gpu = plan.unloadFirst.empty() ? Gpu{} : readGpu();
  const bool read = app::known(gpu.totalMiB) && app::known(gpu.usedMiB);
  const double freeGB = read ? std::round((gpu.totalMiB - gpu.usedMiB) * 1048576 / 1e9 * 10) / 10 : app::kNone;
  {
    Json services = snap["services"];
    std::vector<string> servicesLoaded;
    for (const Json& name : services["loaded"].items()) servicesLoaded.push_back(name.string());
    const double need = (*model)["needGB"].number(app::kNone);
    if (rules::servicesShouldUnload(need, app::known(need), freeGB, app::known(freeGB), servicesLoaded)) {
      const Reply r = requestJson("POST", c.services().port, "/admin/unload-idle",
                                  Json::object({{"idle_seconds", 0}}).dump(), 30000);
      const bool freed = r.status >= 200 && r.status < 300;
      notes += freed ? "The AI services unloaded their idle models; they reload on their next request. "
                     : "The AI services did not answer the unload request. ";
      Sleep(500);
    }
  }
  const Reply r = requestJson("POST", port, "/models/load", Json::object({{"model", id}}).dump(), 60000);
  if (r.status < 200 || r.status >= 300) {
    const string detail = notes + id + " did not load (the router answered "
        + (r.status ? "HTTP " + std::to_string(r.status) : "nothing") + ").";
    return Json::object({{"ok", false}, {"detail", rememberFailure(state, id, detail)}});
  }
  // The router loads in the background: poll until the model settles. A "failed" from an earlier attempt is not
  // believed in the first seconds.
  const double start = os::nowMs();
  for (;;) {
    const Reply after = requestJson("GET", port, "/models", {}, 8000);
    const std::vector<rules::RouterModelState> states = rules::parseRouterModelStates(after.json);
    const auto at = std::find_if(states.begin(), states.end(), [&](const auto& st) { return st.id == id; });
    if (at != states.end() && (at->state == "loaded" || at->state == "sleeping")) {
      std::lock_guard lock(state->m);
      state->lastLoadErrors.erase(id);
      return Json::object({{"ok", true}, {"detail", notes + id + " is loaded."}});
    }
    if (at != states.end() && at->state == "failed" && os::nowMs() - start > 4000) break;
    if (os::nowMs() - start > 300000) break;
    Sleep(2000);
  }
  const Reply after = requestJson("GET", port, "/models", {}, 8000);
  const std::vector<rules::RouterModelState> states = rules::parseRouterModelStates(after.json);
  const auto at = std::find_if(states.begin(), states.end(), [&](const auto& st) { return st.id == id; });
  string detail;
  if (at != states.end() && at->state == "failed") detail = rules::lastRouterLogError(c.routerLog(), id);
  if (detail.empty() && at != states.end() && at->hasError) detail = at->error;
  if (detail.empty())
    detail = id + " did not reach the loaded state (state: " + (at == states.end() ? "unknown" : at->state) + ").";
  return Json::object({{"ok", false}, {"detail", rememberFailure(state, id, notes + detail)}});
}

Json unloadModel(Core& c, const string& id) {
  if (!rules::validRecipeId(id)) return Json::object({{"ok", false}, {"detail", "That model id is not valid."}});
  const Reply r =
      requestJson("POST", c.settings().routerPort, "/models/unload", Json::object({{"model", id}}).dump(), 60000);
  if (r.status < 200 || r.status >= 300)
    return Json::object({{"ok", false},
        {"detail", id + " was not unloaded (the router answered "
            + (r.status ? "HTTP " + std::to_string(r.status) : "nothing") + ")."}});
  return Json::object({{"ok", true}, {"detail", id + " is unloaded."}});
}

bool copilotDbExists() {
  const wstring db = os::env(L"USERPROFILE") + L"\\.copilot\\data.db";
  return os::isFile(db);
}

Json setModeNow(Core& c, const std::shared_ptr<Dash>& state, const string& id, const string& mode) {
  // Mode changes run one at a time: two quick changes would otherwise both save from the same settings.
  std::lock_guard lock(state->changing);
  if (!rules::validRecipeId(id)) return Json::object({{"ok", false}, {"detail", "That model id is not valid."}});
  if (mode != "swap" && mode != "always" && mode != "iced")
    return Json::object({{"ok", false}, {"detail", "That mode is not valid."}});
  const Settings s = c.settings();
  std::vector<string> downloadedIds;
  std::vector<rules::FitRecipe> fits;
  downloaded(c, downloadedIds, fits);
  if (std::find(downloadedIds.begin(), downloadedIds.end(), id) == downloadedIds.end())
    return Json::object({{"ok", false}, {"detail", id + " is not downloaded."}});
  const rules::Mode current = rules::modeOf(s.modelModes, id);
  const rules::Mode wanted = mode == "always" ? rules::Mode::Always : mode == "iced" ? rules::Mode::Iced
      : rules::Mode::Swap;
  if (current == wanted)
    return Json::object(
        {{"ok", true}, {"detail", id + " is already " + (mode == "iced" ? "iced" : modeWord(wanted)) + "."}});
  std::map<string, string> nextModes = s.modelModes;
  nextModes[id] = mode;
  // Always on must fit next to the largest swap model; thawing a model must not break that.
  const bool thawing = current == rules::Mode::Iced && wanted != rules::Mode::Iced;
  const auto alwaysCount = [&](const std::map<string, string>& m) {
    int n = 0;
    for (const string& known : downloadedIds) {
      if (rules::modeOf(m, known) == rules::Mode::Always) n++;
    }
    return n;
  };
  if (wanted == rules::Mode::Always || (thawing && alwaysCount(nextModes) > 0)) {
    const Gpu gpu = readGpu();
    MEMORYSTATUSEX memory{sizeof memory};
    GlobalMemoryStatusEx(&memory);
    const double osGB = std::round(static_cast<double>(memory.ullTotalPhys) / 1e9 * 10) / 10;
    const std::optional<app::Budget> budget =
        app::known(gpu.totalMiB) ? app::gpuBudget(gpu.totalMiB, osGB) : std::optional<app::Budget>();
    const rules::AlwaysFit check = rules::checkAlwaysFit(fits, nextModes, budget ? budget->budgetGB : app::kNone);
    if (!check.ok) {
      const string problem = check.problem.empty() ? "Always on does not fit this PC." : check.problem;
      return Json::object(
          {{"ok", false}, {"detail", wanted == rules::Mode::Always ? problem : id + " was not thawed. " + problem}});
    }
  }
  // Ice takes the model out of Copilot's list, and thaw puts it back.
  string copilotNote;
  const bool touchesCopilot = (wanted == rules::Mode::Iced && current != rules::Mode::Iced) || thawing;
  if (touchesCopilot && copilotDbExists()) {
    std::vector<string> args{"-Recipe", id};
    if (wanted == rules::Mode::Iced) args.push_back("-Remove");
    int code = 1;
    bool reopened = true;
    try {
      const auto guarded = copilot_center_rules::withCopilotClosed(copilotGuard(c), [&] {
        return c.script("Add-Copilot-Provider.ps1", args);
      }, reopened);
      code = guarded;
      if (!reopened) copilotNote = " Copilot could not be reopened; open it from the Start menu.";
    } catch (const os::Failure& e) {
      return Json::object({{"ok", false}, {"detail", e.what()}});
    }
    if (code != 0) {
      return Json::object({{"ok", false},
                           {"detail", wanted == rules::Mode::Iced ? id
                               + " was not iced, because it could not be removed from Copilot. See Logs." : id
                               + " was not thawed, because it could not be added back to Copilot. See Logs."}});
    }
    copilotNote = (wanted == rules::Mode::Iced ? " It was also removed from Copilot's list."
                                               : " It was also added back to Copilot's list.") +
                  copilotNote;
  } else if (touchesCopilot) {
    copilotNote = " Copilot is not installed on this PC, so its list was not changed.";
  }
  if (wanted == rules::Mode::Iced) unloadModel(c, id);
  // The Settings page may have saved since this change started: read the settings again.
  const Settings latest = c.settings();
  std::map<string, string> savedModes = latest.modelModes;
  savedModes[id] = mode;
  Settings next = latest;
  next.modelModes = savedModes;
  try {
    c.save(next);
  } catch (const os::Failure& e) {
    return Json::object({{"ok", false}, {"detail", e.what()}});
  }
  if (string problem = rules::writeModesFile(c.places.repo, savedModes); !problem.empty())
    return Json::object({{"ok", false}, {"detail", problem}});
  const bool wasRunning = routerHealthy(latest.routerPort);
  const int code = c.script("Start-Local-Models.ps1", {"-PresetsOnly"});
  if (!wasRunning)
    return Json::object({{"ok", true},
        {"detail", id + " is now " + modeWord(wanted) + ". The engine is stopped; this applies when it starts."
            + copilotNote}});
  if (code != 0)
    return Json::object({{"ok", true},
        {"detail", id + " is now " + modeWord(wanted)
            + ". The presets file was rewritten, but the router did not apply it. Start the engine again to apply."
            + copilotNote}});
  const string restarted = alwaysCount(latest.modelModes) != alwaysCount(savedModes)
                               ? " The engine restarts when the number of always-on models changes, so loaded models load again." : "";
  return Json::object({{"ok", true}, {"detail", id + " is now " + modeWord(wanted) + "." + restarted + copilotNote}});
}

}  // namespace

void addDashboard(Core& c) {
  const auto state = std::make_shared<Dash>();
  c.on("dashboard:snapshot", [&c, state](const Args&) { return snapshot(c, state); });
  c.on("dashboard:memory", [](const Args&) {
    const Gpu gpu = readGpu();
    const bool read = app::known(gpu.totalMiB) && app::known(gpu.usedMiB);
    MEMORYSTATUSEX memory{sizeof memory};
    GlobalMemoryStatusEx(&memory);
    return Json::object({{"gpuTotalMiB", app::known(gpu.totalMiB) ? Json(gpu.totalMiB) : Json()},
                         {"gpuFreeMiB", read ? Json(gpu.totalMiB - gpu.usedMiB) : Json()},
                         {"memoryGB", std::round(static_cast<double>(memory.ullTotalPhys) / 1e8) / 10}});
  });
  c.on("dashboard:load", [&c, state](const Args& a) { return loadModel(c, state, arg(a, 0).string()); });
  c.on("dashboard:unload", [&c](const Args& a) { return unloadModel(c, arg(a, 0).string()); });
  c.on("dashboard:set-mode", [&c, state](const Args& a) {
    return setModeNow(c, state, arg(a, 0).string(), arg(a, 1).string());
  });
}

}  // namespace core
