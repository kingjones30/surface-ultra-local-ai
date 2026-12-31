// The script deploy itself: steps, gates, reports, and undoing its own changes.
#include "build/run.h"

#include <algorithm>
#include <cmath>
#include <functional>
#include <string>
#include <vector>

#include "build/copilot_list.h"
#include "build/gates_common.h"
#include "build/gates_runner.h"
#include "build/journal.h"
#include "build/models.h"
#include "build/script_tools.h"
#include "core.h"
#include "logic.h"
#include "loopback.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {
namespace deploy {

// ---- the run

namespace {

// Bytes of one catalog file already on disk: the full file at the exact catalog size,
// else the .part file it resumes (a .part larger than the catalog size counts 0).
double bytesOnDisk(const wstring& full, double size) {
  if (size <= 0) return 0;
  const long long have = os::fileSize(full);
  if (have == static_cast<long long>(size)) return size;
  const long long part = os::fileSize(full + L".part");
  if (part <= 0 || static_cast<double>(part) > size) return 0;
  return static_cast<double>(part);
}

string pcDetail(const Json& info) {
  string out = info["gpu"].string("No NVIDIA graphics found");
  if (info["driver"].is(Json::String)) out += ", driver " + info["driver"].string();
  if (info["modelBudgetGB"].is(Json::Number)) out += ", " + round1(info["modelBudgetGB"].number()) + " GB for models";
  if (info["freeDiskGB"].is(Json::Number)) out += ", " + round1(info["freeDiskGB"].number()) + " GB free on the disk";
  return out;
}

}  // namespace

// The live PC: ARM64, NVIDIA GPU, memory, free disk and the engine, as the scripts see them.
Json checkPcLive(const Core& core) {
  bool arm64 = false;
  {
    SYSTEM_INFO info = {};
    GetNativeSystemInfo(&info);
    arm64 = info.wProcessorArchitecture == PROCESSOR_ARCHITECTURE_ARM64;
  }
  string gpu, driver;
  long long gpuMemoryMiB = -1;
  {
    const wstring exe = process::findOnPath(L"nvidia-smi");
    if (!exe.empty()) {
      const process::Result r =
          process::run({exe, L"--query-gpu=name,driver_version,memory.total", L"--format=csv,noheader"}, 15000);
      if (r.started && r.code == 0) {
        const GpuInfo parsed = parseNvidiaSmiCsv(r.output);
        gpu = parsed.gpu;
        driver = parsed.driver;
        if (parsed.hasMemoryMiB) gpuMemoryMiB = parsed.memoryMiB;
      }
    }
  }
  double memoryBytes = -1;
  {
    MEMORYSTATUSEX state = {};
    state.dwLength = sizeof(state);
    if (GlobalMemoryStatusEx(&state)) memoryBytes = static_cast<double>(state.ullTotalPhys);
  }
  const Settings settings = core.settings();
  double freeDiskGB = -1;
  {
    const double free = os::freeBytes(os::wide(settings.modelsDir));
    if (std::isfinite(free) && free >= 0) freeDiskGB = std::round(free / (1024.0 * 1024.0 * 1024.0) * 10) / 10;
  }
  const double budget = modelBudgetGB(gpuMemoryMiB, memoryBytes);
  const wstring engine = os::join(os::wide(settings.engineDir), L"llama-server.exe");
  const bool found = os::isFile(engine);
  EngineDesc described = {"", "", false};
  if (found) {
    const process::Result r = process::run({engine, L"--version"}, 15000);
    described = describeEngine(true, r.started ? r.code : -1, r.output, r.error, r.timedOut);
  } else {
    described = describeEngine(false, 0, {}, {}, false);
  }
  Json info = Json::object({{"arm64", arm64},
                            {"gpu", gpu.empty() ? Json() : Json(gpu)},
                            {"driver", driver.empty() ? Json() : Json(driver)},
                            {"gpuMemoryMiB", gpuMemoryMiB < 0 ? Json() : Json(static_cast<double>(gpuMemoryMiB))},
                            {"freeDiskGB", freeDiskGB < 0 ? Json() : Json(freeDiskGB)},
                            {"memoryGB",
                             memoryBytes < 0 ? Json()
                                 : Json(std::round(memoryBytes / (1024.0 * 1024.0 * 1024.0) * 10) / 10)},
                            {"modelBudgetGB", std::isfinite(budget) ? Json(budget) : Json()},
                            {"enginePath", os::utf8(engine)},
                            {"engineFound", found},
                            {"engineVersion", described.version.empty() ? Json() : Json(described.version)},
                            {"engineProblem", described.problem.empty() ? Json() : Json(described.problem)}});
  return info;
}

bool filesPresentLive(const Core& core, const string& recipe) {
  const Json entry = core.recipe(recipe);
  if (!entry || !entry["files"].is(Json::Array)) return false;
  const wstring modelsDir = os::wide(core.settings().modelsDir);
  for (const Json& file : entry["files"].items()) {
    const wstring full = os::join(modelsDir, os::wide(file["saveAs"].string()));
    if (os::fileSize(full) != static_cast<long long>(file["size"].number(-1))) return false;
  }
  return true;
}

Json measureAgain(Core& core, const Json& report, bool strictSpeed, const std::function<void(const Json&)>& emit,
                  const std::function<bool()>& stopped) {
  const string recipe = report["recipe"].string();
  GateCtx ctx;
  ctx.core = &core;
  ctx.recipe = core.recipe(recipe);
  ctx.standard = loadStandard(core, recipe);
  ctx.strictSpeed = strictSpeed;
  ctx.stop = stopped;
  ctx.onGate = [&](const Json& progress) {
    if (emit) emit(Json::object({{"type", "gate"}, {"at", app::nowIso()}, {"gate", progress}}));
  };
  vector<string> ids;
  if (report["gates"].is(Json::Array))
    for (const Json& gate : report["gates"].items()) ids.push_back(gate["id"].string());
  const Json now = runGateSet(ctx, ids);
  if (emit) emit(Json::object({{"type", "gates"}, {"at", app::nowIso()}, {"report", now}}));
  return now;
}

Deploy::Deploy(Core& core, DeployOptions options, DeploySink sink, DeployDeps deps)
    : core_(core), options_(std::move(options)), sink_(std::move(sink)), deps_(std::move(deps)) {
  fillDefaults();
}

void Deploy::fillDefaults() {
  if (!deps_.checkPc) deps_.checkPc = [this] { return checkPcLive(core_); };
  if (!deps_.filesPresent) deps_.filesPresent = [this](const string& recipe) { return filesPresentLive(core_,
      recipe); };
  if (!deps_.downloadRecipe) {
    deps_.downloadRecipe = [this](const string& recipe) {
      const string why = downloadModel(core_, recipe, [this] { return sink_.cancel.wanted() || expired(); });
      return why.empty() ? ToolResult{true, "downloaded", {}} : ToolResult{false, why, {}};
    };
  }
  if (!deps_.startRouter) {
    deps_.startRouter = [this] {
      const wstring iniPath = os::join(core_.places.repo, L"config\\local-models.ini");
      const wstring pidPath = os::join(core_.places.repo, L"config\\router.pid");
      const long long entry =
          appendEntry(core_, "start_router", Json::object(), {snapshot(iniPath), snapshot(pidPath)});
      const int code = core_.script("Start-Local-Models.ps1", {}, {}, [this] { return sink_.cancel.wanted(); });
      const bool ok = code == 0;
      markResult(core_, entry, ok ? "ok" : "error");
      // A running router reloads the presets file; a recipe downloaded since it started is listed.
      const HttpAnswer health = loopback_http("GET", routerPort(), "/health", {}, {.timeout_ms = 5000});
      const bool up = health.status == 200;
      string detail = !ok ? "Start-Local-Models.ps1 failed." : up ? "It answers." : "";
      if (!up) detail += string(detail.empty() ? "" : " ") + "The router does not answer /health.";
      return ToolResult{ok && up, detail, "http://127.0.0.1:" + std::to_string(routerPort())};
    };
  }
  if (!deps_.registerCopilot) {
    deps_.registerCopilot = [this](const string& recipe) {
      const ListChange change = addToCopilot(core_, recipe, [this] { return sink_.cancel.wanted(); });
      return ToolResult{change.ok, change.detail, {}};
    };
  }
  if (!deps_.runGates) {
    deps_.runGates = [this](const string& recipe, const vector<string>& gates) {
      GateCtx ctx;
      ctx.core = &core_;
      ctx.recipe = core_.recipe(recipe);
      ctx.standard = loadStandard(core_, recipe);
      ctx.strictSpeed = options_.tuneSpeed;
      ctx.onGate = [this](const Json& progress) {
        emitStepGate(progress);
      };
      ctx.stop = [this] { return sink_.cancel.wanted(); };
      return runGateSet(ctx, gates);
    };
  }
  if (!deps_.writeReport) {
    deps_.writeReport = [this](const Json& report, const string& atIso) { return writeGateReport(core_, report,
        atIso); };
  }
  if (!deps_.rollback) {
    deps_.rollback = [this] { return undoTo(core_, 0, floor_); };
  }
  repairer_ = &scriptRepairer_;
}

bool Deploy::expired() const {
  if (options_.timeBudgetMin <= 0) return true;
  return os::nowMs() - startedMs_ >= static_cast<double>(options_.timeBudgetMin) * 60000.0;
}

wstring Deploy::modelsDir() const { return os::wide(core_.settings().modelsDir); }
int Deploy::routerPort() const { return core_.settings().routerPort; }

void Deploy::emitStep(const string& step, const string& status, const string& detail) {
  Json event = Json::object({{"type", "step"}, {"at", app::nowIso()}, {"step", step}, {"status", status}});
  if (!detail.empty()) event.set("detail", detail);
  if (sink_.emit) sink_.emit(event);
  sink_.log(step + ": " + status + (detail.empty() ? "" : " (" + detail + ")"));
}

void Deploy::emitStepGate(const Json& progress) {
  // A live gate event on the page: the wire fields wrapped into one gate update.
  if (sink_.emit) sink_.emit(Json::object({{"type", "gate"}, {"at", app::nowIso()}, {"gate", progress}}));
}

// Runs and logs one step with start/ok/fail events, like the loop's own step helper.
ToolResult Deploy::step(const string& name, const std::function<ToolResult()>& fn) {
  emitStep(name, "start", {});
  ToolResult result{false, "did not run", {}};
  try {
    result = fn();
  } catch (const std::exception& e) {
    result = {false, e.what(), {}};
  }
  emitStep(name, result.ok ? "ok" : "fail", result.detail);
  return result;
}

// One measurement run: live gate events, then the gates report. Warns stay a pass here.
Json Deploy::measure(const string& label, const vector<string>& gates) {
  emitStep(label, "start", {});
  Json report;
  try {
    report = deps_.runGates(options_.recipe, gates);
  } catch (const std::exception& e) {
    report = Json::object({{"recipe", options_.recipe},
                           {"startedAt", app::nowIso()},
                           {"finishedAt", app::nowIso()},
                           {"gates", Json::array()},
                           {"pass", false}});
    sink_.log(label + ": fail (" + e.what() + ")");
    emitStep(label, "fail", "fail");
    return report;
  }
  if (sink_.emit) sink_.emit(Json::object({{"type", "gates"}, {"at", app::nowIso()}, {"report", report}}));
  bool warn = false;
  if (report["gates"].is(Json::Array)) {
    for (const Json& gate : report["gates"].items()) {
      if (gate["status"].string() == "warn") warn = true;
    }
  }
  const string outcome = !report["pass"].boolean() ? "fail" : (warn ? "pass, speed below target" : "pass");
  emitStep(label, report["pass"].boolean() ? "ok" : "fail", outcome);
  return report;
}

long long Deploy::safeRollback() {
  long long reverted = 0;
  try {
    reverted = deps_.rollback();
  } catch (const std::exception& e) {
    sink_.log("rollback: fail (" + string(e.what()) + ")");
    if (sink_.emit)
      sink_.emit(Json::object({{"type", "rollback"}, {"at", app::nowIso()}, {"reverted", 0}}));
    return 0;
  }
  if (sink_.emit) sink_.emit(Json::object({{"type", "rollback"}, {"at", app::nowIso()}, {"reverted", reverted}}));
  sink_.log("rollback: reverted " + std::to_string(reverted));
  return reverted;
}

wstring Deploy::saveReport(const Json& report) {
  const wstring path = deps_.writeReport(report, report["finishedAt"].string());
  sink_.log("report: " + os::utf8(path));
  return path;
}

DeployOutcome Deploy::finish(bool pass, const string& summary, const Json& report) {
  DeployOutcome done{pass, summary, report};
  if (sink_.emit)
    sink_.emit(Json::object(
        {{"type", "done"}, {"at", app::nowIso()}, {"pass", pass}, {"summary", summary}, {"report", report}}));
  if (!pass) sink_.log("done: fail (" + summary + ")");
  return done;
}

DeployOutcome Deploy::fail(const string& summary) {
  if (closed_) return {false, summary, last_};
  closed_ = true;
  safeRollback();
  const Json written =
      last_ ? last_
            : Json::object({{"recipe", options_.recipe},
                            {"startedAt", os::isoTime(startedMs_)},
                            {"finishedAt", app::nowIso()},
                            {"gates", Json::array()},
                            {"pass", false}});
  try {
    saveReport(written);
  } catch (const std::exception& e) {
    sink_.log("report: fail (" + string(e.what()) + ")");
  }
  return finish(false, summary, last_);
}

DeployOutcome Deploy::emitDryRun() {
  sink_.log("What the build would do:\n" + planOf(options_));
  if (sink_.emit)
    sink_.emit(Json::object({{"type", "step"},
                             {"at", app::nowIso()},
                             {"step", "dry-run"},
                             {"status", "ok"},
                             {"detail", planOf(options_)}}));
  return finish(false, "Dry run: nothing was changed", Json());
}

DeployOutcome Deploy::run() {
  if (options_.dryRun) return emitDryRun();
  Repairer* repairer = repairer_ ? repairer_ : &scriptRepairer_;
  try {
    startedMs_ = os::nowMs();
    // Rollback stays above the journal entries of earlier builds.
    floor_ = journalHead(readJournal(core_));
    sink_.log("check_pc: " + options_.recipe);
    const ToolResult checked = step("check_pc", [&] { return ToolResult{true, pcDetail(deps_.checkPc()), {}}; });
    if (!checked.ok) return fail(checked.detail);
    if (sink_.cancel.wanted()) return fail("The build was stopped.");
    // A failed download or router start ends the deploy with the step's own words.
    const bool present = deps_.filesPresent(options_.recipe);
    Json setupFailure;
    if (!present) {
      sink_.log("files: missing, download_recipe");
      const Json entry = core_.recipe(options_.recipe);
      double total = 0;
      if (entry["files"].is(Json::Array)) {
        for (const Json& file : entry["files"].items()) total += file["size"].number(0);
      }
      const double started = os::nowMs();
      if (sink_.emit)
        sink_.emit(Json::object({{"type", "progress"},
                                 {"at", app::nowIso()},
                                 {"scope", "download"},
                                 {"label", options_.recipe},
                                 {"done", 0},
                                 {"total", total},
                                 {"rate", 0},
                                 {"state", "downloading"}}));
      const ToolResult downloaded = step("download_recipe", [&] { return deps_.downloadRecipe(options_.recipe); });
      double received = 0;
      if (entry["files"].is(Json::Array)) {
        for (const Json& file : entry["files"].items())
          received += bytesOnDisk(os::join(modelsDir(), os::wide(file["saveAs"].string())), file["size"].number(0));
      }
      if (sink_.emit)
        sink_.emit(Json::object({{"type", "progress"},
                                 {"at", app::nowIso()},
                                 {"scope", "download"},
                                 {"label", options_.recipe},
                                 {"done", received},
                                 {"total", total},
                                 {"rate", static_cast<double>(static_cast<long long>(
                                             std::max(0.0, received) * 1000 / std::max(1.0, os::nowMs() - started)))},
                                 {"state", downloaded.ok ? "done" : "error"}}));
      if (!downloaded.ok)
        setupFailure = Json::object(
            {{"recipe", options_.recipe},
             {"startedAt", os::isoTime(startedMs_)},
             {"finishedAt", app::nowIso()},
             {"gates",
              Json::array({gateDone("files", "fail", Json::object({{"setupStep", "download_recipe"}}),
                                    Json::object(), "download_recipe failed: " + downloaded.detail, os::nowMs())})},
             {"pass", false}});
    } else {
      sink_.log("files: present");
      emitStep("files", "ok", "All of them are here.");
    }
    if (!setupFailure && !sink_.cancel.wanted()) {
      sink_.log("start_router");
      const ToolResult router = step("start_router", [&] { return deps_.startRouter(); });
      if (!router.ok)
        setupFailure = Json::object(
            {{"recipe", options_.recipe},
             {"startedAt", os::isoTime(startedMs_)},
             {"finishedAt", app::nowIso()},
             {"gates",
              Json::array({gateDone("router", "fail", Json::object({{"setupStep", "start_router"}}), Json::object(),
                                    "start_router failed: " + router.detail, os::nowMs())})},
             {"pass", false}});
    }
    const Json standard = loadStandard(core_, options_.recipe);
    const vector<string> mainGates = gatesBeforeCopilot(standard);
    if (mainGates.empty() && !setupFailure) {
      const string at = app::nowIso();
      last_ = Json::object(
          {{"recipe", options_.recipe}, {"startedAt", at}, {"finishedAt", at}, {"gates", Json::array()},
              {"pass", true}});
      sink_.log("run_gates: no gates before copilot");
    } else {
      if (setupFailure && sink_.emit)
        sink_.emit(Json::object({{"type", "gates"}, {"at", app::nowIso()}, {"report", setupFailure}}));
      string gateList;
      for (const string& gate : mainGates) gateList += (gateList.empty() ? "" : ",") + gate;
      last_ = setupFailure ? setupFailure : measure("run_gates " + gateList, mainGates);
      if (!last_["pass"].boolean()) {
        string summary;
        const bool fixed = repairer->repair(last_, summary);
        string reason;
        if (setupFailure && last_["gates"].is(Json::Array) && !last_["gates"].items().empty())
          reason = last_["gates"].items()[0]["detail"].string() + " ";
        if (!fixed) return fail(reason + summary);
        // A later repair step fixed the gates: the deploy goes on with its report.
      }
    }
    if (sink_.cancel.wanted()) return fail("The build was stopped.");
    if (options_.registerCopilot) {
      if (expired()) return fail("Time budget ran out before register_copilot");
      sink_.log("register_copilot");
      const ToolResult registered = step("register_copilot", [&] { return deps_.registerCopilot(options_.recipe); });
      if (!registered.ok) sink_.log("register_copilot: " + registered.detail);
      Json copilotReport = measure("run_gates copilot", {"copilot"});
      // The copilot registration did not exist when the main gates ran: merge like the loop does.
      vector<Json> extra =
          copilotReport["gates"].is(Json::Array) ? copilotReport["gates"].items() : vector<Json>();
      vector<Json> copilotOnly;
      for (const Json& gate : extra) {
        if (gate["id"].string() == "copilot") copilotOnly.push_back(gate);
      }
      if (copilotOnly.empty()) copilotOnly = extra;
      Json all = Json::array();
      if (last_["gates"].is(Json::Array)) {
        for (const Json& gate : last_["gates"].items()) {
          if (gate["id"].string() != "copilot") all.push(gate);
        }
      }
      for (const Json& gate : copilotOnly) all.push(gate);
      last_ = Json::object({{"recipe", last_["recipe"]},
                            {"startedAt", last_["startedAt"]},
                            {"finishedAt", copilotReport["finishedAt"]},
                            {"gates", all},
                            {"pass", last_["pass"].boolean() && copilotReport["pass"].boolean()}});
      if (!last_["pass"].boolean()) {
        string summary;
        const bool fixed = repairer->repair(last_, summary);
        if (!fixed) {
          last_.set("pass", false);
          return fail(summary);
        }
      }
    }
    wstring saved;
    try {
      saved = saveReport(last_);
    } catch (const std::exception& e) {
      sink_.log("report: fail (" + string(e.what()) + ")");
    }
    closed_ = true;
    bool slow = false;
    string slowDetail;
    if (last_["gates"].is(Json::Array)) {
      for (const Json& gate : last_["gates"].items()) {
        if (gate["status"].string() == "warn") {
          slow = true;
          slowDetail = gate["detail"].string();
        }
      }
    }
    string summary = "Gates passed for " + options_.recipe + ".";
    if (slow) summary += " " + slowDetail;
    summary += " Report: " + os::utf8(saved);
    sink_.log("done: pass (" + os::utf8(saved) + ")");
    return finish(true, summary, last_);
  } catch (const std::exception& e) {
    sink_.log("error: " + string(e.what()));
    return fail(e.what());
  }
}


}  // namespace deploy
}  // namespace core
