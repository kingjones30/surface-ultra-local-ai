// The checklist for a PC that will not run a model: measures the facts, and repairs what the user chooses.
#include "copilot_center_rules.h"
#include "core.h"
#include "doctor_rules.h"
#include "logic.h"
#include "loopback.h"
#include "monitor_rules.h"
#include "trust.h"

#include <shellapi.h>
#include <shlobj.h>

#include <cmath>
#include <set>

using std::string;
using std::vector;
using std::wstring;

namespace core {

namespace {

constexpr const char* kRefusal = "That fix is not available.";

Json refuse(const string& why) { return Json::object({{"ok", false}, {"error", why}}); }
Json refuseDetail(const string& why) { return Json::object({{"ok", false}, {"detail", why}}); }

bool safeName(const string& name) {
  if (name.empty() || name.find("..") != string::npos) return false;
  if (name.find('/') != string::npos || name.find('\\') != string::npos) return false;
  if (name.size() > 1 && name[1] == ':') return false;  // a drive path
  if (name.starts_with("\\\\") || name.starts_with("\\") || name.starts_with("/")) return false;
  return true;
}

wstring reportFile(const Core& c) { return os::join(c.places.local, L"doctor\\last-report.json"); }

Json readReport(const Core& c) {
  string raw;
  Json report;
  if (!os::readFile(reportFile(c), raw, 1 << 20) || !Json::parse(raw, report)) return {};
  if (!report["at"].is(Json::String) || !report["items"].is(Json::Array)) return {};
  return report;
}

void writeReport(const Core& c, const Json& report) {
  const wstring dest = reportFile(c);
  os::makeFolders(os::parent(dest));
  const wstring tmp = dest + L".tmp";
  if (!os::writeFile(tmp, app::redact(report.dump(2)))) fail("The report could not be saved: " + os::errorText());
  if (!os::move(tmp, dest)) fail("The report could not be saved: " + os::errorText());
}

// ---- Copilot's database, only read, through the SQLite that is part of Windows

struct Sqlite {
  HMODULE lib = nullptr;
  int (*openV2)(const char*, void**, int, const char*) = nullptr;
  int (*prepare)(void*, const char*, int, void**, const char**) = nullptr;
  int (*bindText)(void*, int, const char*, int, void (*)(void*)) = nullptr;
  int (*step)(void*) = nullptr;
  const unsigned char* (*columnText)(void*, int) = nullptr;
  int (*columnBytes)(void*, int) = nullptr;
  int (*finalize)(void*) = nullptr;
  int (*close)(void*) = nullptr;
  const char* (*errmsg)(void*) = nullptr;

  ~Sqlite() {
    if (lib) FreeLibrary(lib);
  }

  bool load() {
    lib = LoadLibraryExW(L"winsqlite3.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!lib) return false;
    openV2 = reinterpret_cast<decltype(openV2)>(GetProcAddress(lib, "sqlite3_open_v2"));
    prepare = reinterpret_cast<decltype(prepare)>(GetProcAddress(lib, "sqlite3_prepare_v2"));
    bindText = reinterpret_cast<decltype(bindText)>(GetProcAddress(lib, "sqlite3_bind_text"));
    step = reinterpret_cast<decltype(step)>(GetProcAddress(lib, "sqlite3_step"));
    columnText = reinterpret_cast<decltype(columnText)>(GetProcAddress(lib, "sqlite3_column_text"));
    columnBytes = reinterpret_cast<decltype(columnBytes)>(GetProcAddress(lib, "sqlite3_column_bytes"));
    finalize = reinterpret_cast<decltype(finalize)>(GetProcAddress(lib, "sqlite3_finalize"));
    close = reinterpret_cast<decltype(close)>(GetProcAddress(lib, "sqlite3_close"));
    errmsg = reinterpret_cast<decltype(errmsg)>(GetProcAddress(lib, "sqlite3_errmsg"));
    return openV2 && prepare && bindText && step && columnText && columnBytes && finalize && close && errmsg;
  }
};

struct CopilotDb {
  bool found = false;
  string error;
  Json rows = Json::array();
};

CopilotDb copilotRows(const vector<string>& ids) {
  CopilotDb out;
  const wstring db = copilotDatabase();
  if (!os::isFile(db)) return out;
  out.found = true;
  Sqlite sqlite;
  if (!sqlite.load()) {
    out.error = "Copilot's model list could not be read. winsqlite3.dll could not be loaded.";
    return out;
  }
  void* handle = nullptr;
  if (sqlite.openV2(os::utf8(db).c_str(), &handle, 0x1, nullptr) != 0 || !handle) {
    out.error = string("Copilot's model list could not be read. ") +
                (handle ? sqlite.errmsg(handle) : "The database could not be opened.");
    if (handle) sqlite.close(handle);
    return out;
  }
  string sql =
      "SELECT pm.model_id, mp.settings_json FROM provider_models pm "
      "JOIN model_providers mp ON mp.id = pm.provider_id";
  if (!ids.empty()) {
    sql += " WHERE pm.model_id IN (";
    for (size_t i = 0; i < ids.size(); i++) sql += i ? ",?" : "?";
    sql += ")";
  }
  void* asked = nullptr;
  if (sqlite.prepare(handle, sql.c_str(), -1, &asked, nullptr) != 0 || !asked) {
    out.error = string("Copilot's model list could not be read. ") + sqlite.errmsg(handle);
    sqlite.close(handle);
    return out;
  }
  for (size_t i = 0; i < ids.size(); i++) {
    sqlite.bindText(asked, static_cast<int>(i + 1), ids[i].c_str(), -1,
                    reinterpret_cast<void (*)(void*)>(-1));
  }
  const auto cell = [&](int column) {
    const unsigned char* text = sqlite.columnText(asked, column);
    const int bytes = sqlite.columnBytes(asked, column);
    return text && bytes > 0 ? string(reinterpret_cast<const char*>(text), static_cast<size_t>(bytes)) : string();
  };
  int step = sqlite.step(asked);
  while (step == 100) {
    const string modelId = cell(0);
    const string settings = cell(1);
    Json parsed;
    if (Json::parse(settings, parsed) && parsed["baseUrl"].is(Json::String)) {
      out.rows.push(Json::object({{"modelId", modelId}, {"baseUrl", parsed["baseUrl"]}}));
    }
    step = sqlite.step(asked);
  }
  if (step != 101) out.error = string("Copilot's model list could not be read. ") + sqlite.errmsg(handle);
  sqlite.finalize(asked);
  sqlite.close(handle);
  return out;
}

Json blankFacts() {
  return Json::object({{"platform", "win32"},
                       {"archLabel", ""},
                       {"arm64", false},
                       {"driverVersion", Json()},
                       {"driverName", Json()},
                       {"driverError", Json()},
                       {"enginePresent", false},
                       {"engineVersion", Json()},
                       {"engineError", Json()},
                       {"engineSacBlocked", false},
                       {"routerRunning", false},
                       {"routerError", Json()},
                       {"servicesRunning", false},
                       {"servicesError", Json()},
                       {"npuReady", Json()},
                       {"npuError", Json()},
                       {"recipes", Json::object({{"intact", Json::array()}, {"partial", Json::array()}})},
                       {"copilotInstalled", false},
                       {"copilotDbFound", false},
                       {"copilotDbError", Json()},
                       {"providers", Json::array()},
                       {"freeBytes", Json()},
                       {"diskError", Json()}});
}

void emitDone(const Core& c, const Json& facts, const string& id) {
  const Json items = doctor_rules::reduceDoctor(facts);
  for (const Json& row : items.items()) {
    if (row["id"].string() == id) c.push("doctor:progress", Json::object({{"phase", "done"}, {"item", row}}));
  }
}

bool httpOk(int port, const string& path) {
  const HttpAnswer a = loopback_http("GET", port, path, {}, {.timeout_ms = 4000});
  if (a.status != 200) return false;
  Json j;
  return Json::parse(a.body, j) && j["status"].string() == "ok";
}

Json seenFiles(const string& modelsDir, const Json& recipes) {
  Json seen = Json::object();
  for (const Json& recipe : recipes.items()) {
    if (!recipe["files"].is(Json::Array)) continue;
    for (const Json& file : recipe["files"].items()) {
      const string saveAs = file["saveAs"].string();
      if (!safeName(saveAs) || seen[saveAs]) continue;
      const wstring full = os::join(os::wide(modelsDir), os::wide(saveAs));
      const os::FileInfo st = os::info(full);
      const bool exists = st.there && !st.folder;
      const bool part = os::isFile(full + L".part");
      seen.set(saveAs, Json::object({{"exists", exists},
                                     {"size", exists ? Json(static_cast<double>(st.size)) : Json()},
                                     {"part", part}}));
    }
  }
  return seen;
}

int askScript(Core& c, const string& name, const vector<string>& args) {
  Json list = Json::array();
  for (const string& a : args) list.push(a);
  return c.ask("script:run", {name, list}).integer();
}

Json measure(Core& c) {
  Json facts = blankFacts();
  const Settings settings = c.settings();
  Json recipes = Json::array();
  for (const Json& r : c.catalog()["recipes"].items()) {
    if (r["id"].is(Json::String)) recipes.push(r);
  }

  c.push("doctor:progress", Json::object({{"phase", "start"}, {"id", "arm"}}));
  SYSTEM_INFO machine{};
  GetNativeSystemInfo(&machine);
  const wstring envArch = os::env(L"PROCESSOR_ARCHITECTURE");
  facts.set("archLabel", envArch.empty() ? (machine.wProcessorArchitecture == PROCESSOR_ARCHITECTURE_ARM64
                                                ? "ARM64"
                                                : "AMD64")
                                         : os::utf8(envArch));
  facts.set("arm64", machine.wProcessorArchitecture == PROCESSOR_ARCHITECTURE_ARM64);
  emitDone(c, facts, "arm");

  c.push("doctor:progress", Json::object({{"phase", "start"}, {"id", "driver"}}));
  {
    const process::Result smi = process::run({process::tool(L"nvidia-smi"), L"--query-gpu=name,driver_version",
                                              L"--format=csv,noheader,nounits"},
                                             8000);
    if (!smi.started) {
      facts.set("driverError", "nvidia-smi is not on this PC, so the driver could not be read.");
    } else {
      const Json reading = monitor_rules::parseNvidiaSmiCsv(smi.output, {"name", "driver_version"});
      const string version = reading["driver"].string();
      const string name = reading["name"].string();
      if (!version.empty()) facts.set("driverVersion", version);
      if (!name.empty()) facts.set("driverName", name);
      if (version.empty()) {
        const string unavailable = reading["unavailable"].string();
        const string note = reading["notes"]["driver"].string();
        facts.set("driverError", !unavailable.empty() ? unavailable
                                  : !note.empty()     ? note
                                                      : "nvidia-smi did not report a driver version.");
      }
    }
  }
  emitDone(c, facts, "driver");

  c.push("doctor:progress", Json::object({{"phase", "start"}, {"id", "engine"}}));
  {
    const wstring exe = os::join(os::wide(settings.engineDir), L"llama-server.exe");
    facts.set("enginePresent", os::isFile(exe));
    if (!facts["enginePresent"].boolean()) {
      facts.set("engineError", "The engine program llama-server.exe is not in the engine folder.");
    } else {
      const string version = c.ask("engine:version").string();
      if (!version.empty()) {
        facts.set("engineVersion", version);
      } else {
        facts.set("engineError", "llama-server.exe did not print a version.");
        facts.set("engineSacBlocked", c.ask("engine:smart-app-control")["blocked"].boolean());
      }
    }
  }
  emitDone(c, facts, "engine");

  c.push("doctor:progress", Json::object({{"phase", "start"}, {"id", "router"}}));
  facts.set("routerRunning", httpOk(settings.routerPort, "/health"));
  if (!facts["routerRunning"].boolean()) facts.set("routerError", "The model router is not running.");
  emitDone(c, facts, "router");

  c.push("doctor:progress", Json::object({{"phase", "start"}, {"id", "services"}}));
  const Json health = c.ask("services:health");
  if (health["running"].boolean()) {
    facts.set("servicesRunning", true);
    facts.set("npuReady", health["npuReady"]);
    facts.set("npuError", health["npuError"]);
  } else {
    const string error = health["error"].string();
    // No answer at all is the plain case; anything else is worth reading.
    facts.set("servicesError", error.empty() || error.starts_with("Not reachable") ? "Voice and search is not running."
        : error);
  }
  emitDone(c, facts, "services");

  c.push("doctor:progress", Json::object({{"phase", "start"}, {"id", "recipes"}}));
  facts.set("recipes", doctor_rules::summarizeRecipes(recipes, seenFiles(settings.modelsDir, recipes)));
  emitDone(c, facts, "recipes");

  c.push("doctor:progress", Json::object({{"phase", "start"}, {"id", "copilot"}}));
  {
    const wstring programs = os::join(os::folder(FOLDERID_LocalAppData), L"Programs\\GitHub Copilot\\");
    const bool installed = os::isFile(programs + L"GitHub Copilot.exe") || os::isFile(programs + L"github.exe");
    facts.set("copilotInstalled", installed);
    if (installed) {
      vector<string> intact;
      for (const Json& r : facts["recipes"]["intact"].items()) intact.push_back(r["id"].string());
      const CopilotDb db = copilotRows(intact);
      facts.set("copilotDbFound", db.found);
      if (!db.error.empty()) facts.set("copilotDbError", db.error);
      facts.set("providers", doctor_rules::providerGaps(facts["recipes"]["intact"], db.rows,
                                                        c.router() + "/v1"));
    }
  }
  emitDone(c, facts, "copilot");

  c.push("doctor:progress", Json::object({{"phase", "start"}, {"id", "disk"}}));
  if (settings.modelsDir.empty()) {
    facts.set("diskError", "The models folder is not set.");
  } else {
    const double free = os::freeBytes(os::wide(settings.modelsDir));
    if (!std::isfinite(free) || free < 0) {
      facts.set("diskError", "Free space on the models drive could not be read.");
    } else {
      facts.set("freeBytes", free);
    }
  }
  emitDone(c, facts, "disk");
  return facts;
}

Json runChecks(Core& c) {
  const Json facts = measure(c);
  return Json::object(
      {{"at", os::isoTime(os::nowMs())}, {"items", doctor_rules::reduceDoctor(facts)}, {"hash", Json()}});
}

Json hashRecipe(Core& c, const string& recipeId) {
  const Json recipe = recipeId.empty() ? Json() : c.recipe(recipeId);
  if (!recipe) return refuseDetail("Pick a model from the catalog.");
  if (!recipe["files"].is(Json::Array) || recipe["files"].items().empty()) {
    return refuseDetail("That model has no files in the catalog.");
  }
  const string modelsDir = c.settings().modelsDir;
  vector<string> lines;
  bool ok = true;
  for (const Json& file : recipe["files"].items()) {
    const string saveAs = file["saveAs"].string();
    if (!safeName(saveAs)) {
      ok = false;
      lines.push_back(saveAs + " was skipped because the name is not a single file name.");
      continue;
    }
    const wstring full = os::join(os::wide(modelsDir), os::wide(saveAs));
    const os::FileInfo st = os::info(full);
    const bool exists = st.there && !st.folder;
    const double size = exists ? static_cast<double>(st.size) : -1;
    string sha;
    if (exists && size == file["size"].number(-2)) {
      sha = trust::sha256File(full, [&c, &saveAs, size](double seen) {
        c.push("doctor:hash-progress",
               Json::object({{"saveAs", saveAs}, {"seen", seen}, {"total", size}}));
        return true;
      });
    }
    const Json judged = doctor_rules::judgeHashFile(
        file, Json::object({{"exists", exists}, {"size", size}, {"sha256", sha.empty() ? Json() : Json(sha)}}));
    if (!judged["ok"].boolean()) ok = false;
    lines.push_back(judged["detail"].string());
  }
  string detail;
  for (const string& line : lines) detail += (detail.empty() ? "" : " ") + line;
  return Json::object({{"ok", ok}, {"detail", detail}});
}

Json applyFix(Core& c, const string& action, const vector<string>& recipeIds) {
  if (action != "start-router" && action != "start-services" && action != "add-copilot" && action != "redownload" &&
      action != "smart-app-control") {
    return refuseDetail(kRefusal);
  }
  if (action == "smart-app-control") {
    if (string error; process::openLink("windowsdefender://smartapp", error)) {
      return Json::object(
          {{"ok", true},
           {"detail", "Windows Security is open on Smart App Control. Choose Off, then select Run checks again."}});
    }
    return refuseDetail("Windows Security did not open.");
  }
  if (action == "start-router" || action == "start-services") {
    const string script = action == "start-router" ? "Start-Local-Models.ps1" : "Start-AI-Services.ps1";
    const int code = askScript(c, script, {});
    if (code == 0) {
      const string done = action == "start-router" ? "The router start script finished."
                                                   : "The voice and search start script finished.";
      return Json::object({{"ok", true}, {"detail", done}});
    }
    const string name = action == "start-router" ? "router" : "voice and search";
    return refuseDetail("The " + name + " start script stopped with code " + std::to_string(code) +
                        ". The log has the details.");
  }
  vector<string> ids;
  for (const string& id : recipeIds) {
    if (!id.empty() && c.recipe(id) && std::find(ids.begin(), ids.end(), id) == ids.end()) ids.push_back(id);
  }
  if (ids.empty()) return refuseDetail("Pick a model from the catalog.");
  if (action == "add-copilot") {
    vector<string> failed;
    bool reopened = true;
    copilot_center_rules::withCopilotClosed(copilotGuard(c), [&] {
      for (const string& id : ids) {
        const int code = askScript(c, "Add-Copilot-Provider.ps1", {"-Recipe", id});
        if (code != 0) failed.push_back(id + " was not added (script code " + std::to_string(code) + ").");
      }
      return true;
    }, reopened);
    string detail;
    for (const string& f : failed) detail += f + " ";
    if (!failed.empty()) return refuseDetail(detail + "The log has the details.");
    return Json::object({{"ok", true},
        {"detail", reopened ? "Added to Copilot."
            : "Added to Copilot. Open the Copilot app again from the Start menu."}});
  }
  vector<string> problems;
  for (const string& id : ids) {
    const Json result = c.ask("models:download", {id});
    if (!result["ok"].boolean()) {
      const string error = result["error"].string();
      problems.push_back(error.empty() ? id + " did not download." : error);
    }
  }
  if (!problems.empty()) {
    string detail;
    for (const string& p : problems) detail += (detail.empty() ? "" : " ") + p;
    return refuseDetail(detail);
  }
  return Json::object({{"ok", true}, {"detail", "The download finished."}});
}

}  // namespace

void addDoctor(Core& c) {
  c.on("doctor:last", [&c](const Args&) { return readReport(c); });
  c.on("doctor:run", [&c](const Args&) {
    const Json report = runChecks(c);
    try {
      writeReport(c, report);
    } catch (const std::exception& e) {
      c.log(e.what());
    }
    return report;
  });
  c.on("doctor:fix", [&c](const Args& a) {
    vector<string> ids;
    if (arg(a, 1).is(Json::Array)) {
      for (const Json& id : arg(a, 1).items()) {
        if (id.is(Json::String)) ids.push_back(id.string());
      }
    }
    try {
      return applyFix(c, arg(a, 0).string(), ids);
    } catch (const std::exception& e) {
      return refuseDetail(e.what());
    }
  });
  c.on("doctor:hash", [&c](const Args& a) {
    const Json result = hashRecipe(c, arg(a, 0).string());
    Json current = readReport(c);
    if (!current) current = Json::object({{"at", os::isoTime(os::nowMs())}, {"items", Json::array()}});
    current.set("hash", Json::object({{"recipeId", arg(a, 0).string()},
                                      {"at", os::isoTime(os::nowMs())},
                                      {"ok", result["ok"]},
                                      {"detail", result["detail"]}}));
    try {
      writeReport(c, current);
    } catch (const std::exception& e) {
      c.log(e.what());
    }
    return result;
  });
  c.on("doctor:copy", [&c](const Args&) {
    const Json report = readReport(c);
    if (!report) return refuse("Run checks first.");
    return Json::object({{"ok", true}, {"text", app::redact(doctor_rules::reportMarkdown(report))}});
  });
}

}  // namespace core

