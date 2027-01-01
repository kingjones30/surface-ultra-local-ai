// The local builder model behind the Repairer seam.
#include "build/agent.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <limits>

#include "logic.h"
#include "loopback.h"

#include "build/agent_prompt.h"
#include "build/agent_tools.h"
#include "build/events.h"
#include "build/gates_common.h"
#include "build/models.h"
#include "build/gates_runner.h"
#include "build/guided.h"
#include "build/recipe_files.h"
#include "build/router_tools.h"
#include "build/run.h"

namespace core {
namespace deploy {
namespace {

using std::string;
using std::vector;
using std::wstring;
using Clock = std::chrono::steady_clock;

string nowIso() { return os::isoTime(os::nowMs()); }

// "11 of 12" to a ratio, or -1 when the catalog never measured it.
double scoreRatio(const string& score) {
  int got = 0, total = 0, end = 0;
  if (sscanf_s(score.c_str(), "%d of %d%n", &got, &total, &end) != 2 || end != static_cast<int>(score.size()) ||
      total <= 0 || got < 0 || got > total)
    return -1;
  return static_cast<double>(got) / total;
}

}  // namespace

AgentUse normalizeAgentUse(const AgentOptions& options) {
  AgentUse use;
  string builder = options.builderModel;
  if (builder.empty() && options.localAgent) builder = options.model;
  use.enabled = !builder.empty();
  use.agent = "local";
  use.model = builder;
  use.builderMode = options.builderMode.empty() ? "auto" : options.builderMode;
  use.dryRun = options.dryRun;
  return use;
}

string resolveBuilderMode(Core& core, const string& builderModel) {
  const Json builder = core.recipe(builderModel)["builder"];
  const double agent = scoreRatio(app::trim(builder["agent"]["score"].string()));
  const double guided = scoreRatio(app::trim(builder["guided"]["score"].string()));
  // Agent wins ties: it can also handle failures the fix table does not list.
  if (agent >= 0 && (guided < 0 || agent >= guided)) return "agent";
  if (guided >= 0) return "guided";
  return "guided";
}

AgentBlock checkAgentFit(Core& core, const string& builderModel, double budgetGB) {
  if (!(budgetGB > 0)) return {};
  const Json entry = core.recipe(builderModel);
  if (!entry || !entry["id"].is(Json::String)) return {};
  vector<app::Recipe> recipes;
  if (!app::readCatalog(core.catalog(), recipes)) return {};
  const app::Recipe* found = nullptr;
  for (const app::Recipe& recipe : recipes) {
    if (recipe.id == builderModel) {
      found = &recipe;
      break;
    }
  }
  if (!found) return {};
  const Json& builder = entry["builder"];
  int context = 32768;
  const int minCtx = builder["minCtx"].integer(0);
  if (minCtx > 0) {
    context = minCtx;
  } else {
    const int catalogCtx = static_cast<int>(entry["preset"]["ctx-size"].number(0));
    if (catalogCtx > 0) context = catalogCtx;
  }
  app::Recipe at = *found;
  at.preset.set("ctx-size", Json(static_cast<double>(context)));
  const app::Fit fit = app::recipeFit(at, app::Budget{0, 0, budgetGB, budgetGB});
  if (fit.status != app::Fit::tooBig || !(fit.needGB > 0)) return {};
  AgentBlock blocked;
  blocked.blocked = true;
  blocked.title = "Builder does not fit";
  blocked.body = "The builder model " + builderModel + " needs about " + round1(fit.needGB) +
                 " GB even at its smallest context, but this PC gives one model about " + round1(budgetGB) +
                 " GB, so it does not fit this PC. Pick a smaller builder model. Nothing was changed.";
  return blocked;
}

long long bytesToDownload(Core& core, const string& recipe) {
  const Json entry = core.recipe(recipe);
  if (!entry || !entry["files"].is(Json::Array)) return 0;
  const wstring modelsDir = os::wide(core.settings().modelsDir);
  long long missing = 0;
  for (const Json& file : entry["files"].items()) {
    const long long size = static_cast<long long>(file["size"].number(-1));
    if (size < 0) continue;
    const wstring full = os::join(modelsDir, os::wide(file["saveAs"].string()));
    if (os::fileSize(full) == size) continue;
    // A partial download resumes: only what is not on disk counts.
    const long long part = os::fileSize(full + L".part");
    const long long have = (part >= 0 && part <= size) ? part : 0;
    missing += size - have;
  }
  return missing;
}

AgentBlock checkAgentDisk(const string& builderModel, double freeGiB, long long missingBytes) {
  if (!(freeGiB >= 0) || missingBytes <= 0) return {};
  const double needGiB = std::round((missingBytes / 1024.0 / 1024.0 / 1024.0) * 10) / 10;
  if (freeGiB >= needGiB + 5) return {};
  AgentBlock blocked;
  blocked.blocked = true;
  blocked.title = "No disk space";
  blocked.body = "The builder model " + builderModel + " needs " + round1(needGiB) +
                 " GB more on the models drive, plus 5 GB kept free, but only " + round1(freeGiB) +
                 " GB is free. Free some space or pick a smaller builder model. Nothing was downloaded or changed.";
  return blocked;
}

AgentVerify verifyBuilderModel(Core& core, const string& target, const string& builderModel,
                               const std::function<void(const std::string&)>& log,
                               const std::function<bool()>& stopped) {
  AgentVerify verify;
  if (!filesPresentLive(core, builderModel)) {
    log("builder download: " + builderModel + " is not on this PC yet, downloading it first");
    if (const string why = downloadModel(core, builderModel, stopped); !why.empty()) {
      verify.blocked = true;
      verify.title = "Builder download failed";
      verify.body = "The builder model " + builderModel +
                    " could not be downloaded: " + why +
                    ". Nothing was changed.";
      return verify;
    }
    if (!filesPresentLive(core, builderModel)) {
      verify.blocked = true;
      verify.title = "Builder download failed";
      verify.body = "The builder model " + builderModel +
                    " could not be downloaded: the files are still missing after the download. Nothing was changed.";
      return verify;
    }
  }
  log("builder check: " + builderModel + " for " + target);
  GateCtx ctx;
  ctx.core = &core;
  ctx.recipe = core.recipe(builderModel);
  ctx.standard = loadStandard(core, builderModel);
  ctx.onGate = [&](const Json&) {};
  ctx.stop = stopped;
  const Json report = runGateSet(ctx, {"files", "router", "load", "chat"});
  verify.swaps = 1;
  if (!report["pass"].boolean(false)) {
    string failing = "unknown";
    if (report["gates"].is(Json::Array)) {
      for (const Json& gate : report["gates"].items()) {
        if (gate["status"].string() == "fail") {
          failing = gate["id"].string();
          break;
        }
      }
    }
    verify.blocked = true;
    verify.title = "Builder failed its checks";
    verify.body = "The builder model " + builderModel + " does not pass its own checks (" + failing +
                  "), so it cannot fix " + target + ".";
  }
  return verify;
}

LocalAgentRepairer::LocalAgentRepairer(Core& core, AgentOptions options, AgentSink sink)
    : core_(core), options_(std::move(options)), sink_(std::move(sink)) {
  context_.tools = options_.tools;
  context_.tools.onRouter = true;
  context_.tools.stopped = [this] { return context_.over(); };
}

bool LocalAgentRepairer::repair(Json& report, std::string& summary) {
  auto log = [&](const std::string& line) {
    if (sink_.log) sink_.log(line);
  };
  auto emit = [&](const Json& event) {
    if (sink_.emit) sink_.emit(event);
  };
  context_.cancel = sink_.cancel;
  const auto stopped = [this] { return sink_.cancel.wanted(); };
  auto budgetLeft = [&] {
    return sink_.budgetLeftMs ? sink_.budgetLeftMs() : (std::numeric_limits<long long>::max)() / 2;
  };
  const AgentUse use = normalizeAgentUse(options_);
  if (!use.enabled || use.dryRun) {
    summary = "A dry run does not run the builder model.";
    return false;
  }
  if (use.builderMode != "auto" && use.builderMode != "agent" && use.builderMode != "guided") {
    summary = "Unknown builder mode '" + use.builderMode + "'. Use auto, agent or guided.";
    return false;
  }
  if (options_.maxAttempts <= 0) {
    summary = "No local-agent attempts were allowed";
    return false;
  }
  const std::string builder = use.model;
  const std::string mode =
      use.builderMode == "auto" ? resolveBuilderMode(core_, builder) : use.builderMode;
  log("builder mode: " + mode + " (requested " + use.builderMode + ") with " + builder + ".");
  const Json pc = checkPcLive(core_);
  const double budgetGB = pc["modelBudgetGB"].number(std::numeric_limits<double>::quiet_NaN());
  const double freeGiB = pc["freeDiskGB"].number(std::numeric_limits<double>::quiet_NaN());
  const int routerPort = routerPortFor(core_);

  for (long long attempt = 1; attempt <= options_.maxAttempts; attempt++) {
    if (stopped()) {
      summary = "The build was stopped.";
      return false;
    }
    if (budgetLeft() <= 0) {
      summary = "Time budget ran out before the next local-agent attempt";
      return false;
    }
    emit(Json::object({{"type", "agent"},
                       {"at", nowIso()},
                       {"attempt", static_cast<double>(attempt)},
                       {"status", "start"}}));
    log("agent attempt " + std::to_string(attempt) + " of " + std::to_string(options_.maxAttempts));
    emit(Json::object({{"type", "progress"},
                       {"at", nowIso()},
                       {"scope", "agent"},
                       {"done", static_cast<double>(attempt)},
                       {"total", static_cast<double>(options_.maxAttempts)}}));
    // One safe fix needs no model; stop-only menus need no question either.
    const MatchedFixes peek = matchFixes(report, tried_);
    const bool asksModel = !peek.fixes.empty() && !(peek.fixes[0].autoApply && peek.fixes[0].stop.empty()) &&
                           std::any_of(peek.fixes.begin(), peek.fixes.end(),
                                       [](const CandidateFix& fix) { return fix.stop.empty(); });
    const bool needsModel = mode == "agent" || asksModel;
    if (needsModel) {
      const AgentBlock fit = checkAgentFit(core_, builder, budgetGB);
      if (fit.blocked) {
        summary = fit.body;
        emit(Json::object({{"type", "agent"},
                           {"at", nowIso()},
                           {"attempt", static_cast<double>(attempt)},
                           {"status", "error"},
                           {"summary", summary}}));
        log("agent attempt " + std::to_string(attempt) + ": " + summary);
        return false;
      }
      if (!filesPresentLive(core_, builder)) {
        const AgentBlock disk = checkAgentDisk(builder, freeGiB, bytesToDownload(core_, builder));
        if (disk.blocked) {
          summary = disk.body;
          emit(Json::object({{"type", "agent"},
                             {"at", nowIso()},
                             {"attempt", static_cast<double>(attempt)},
                             {"status", "error"},
                             {"summary", summary}}));
          log("agent attempt " + std::to_string(attempt) + ": " + summary);
          return false;
        }
      }
    }
    if (!builderChecked_) {
      builderChecked_ = true;
      // A builder model that will be asked is checked here, as its own download step, when it is missing.
      if (asksModel) {
        const AgentVerify checked = verifyBuilderModel(
            core_, options_.recipeId, builder, log, stopped);
        swaps_ += checked.swaps;
        if (checked.blocked) {
          summary = checked.body;
          emit(Json::object({{"type", "agent"},
                             {"at", nowIso()},
                             {"attempt", static_cast<double>(attempt)},
                             {"status", "error"},
                             {"summary", summary}}));
          log("agent attempt " + std::to_string(attempt) + ": " + summary);
          return false;
        }
        log("Builder model " + builder + " passed its own checks.");
      }
    }
    // The download and the builder check used part of the build's time budget: the attempt gets only what is left.
    const long long timeoutMs = budgetLeft();
    if (timeoutMs <= 0) {
      summary = "Time budget ran out while the builder model was downloaded and checked";
      emit(Json::object({{"type", "agent"},
                         {"at", nowIso()},
                         {"attempt", static_cast<double>(attempt)},
                         {"status", "error"},
                         {"summary", summary}}));
      log(summary);
      return false;
    }
    const long long before = swaps_;
    std::string outcome, attemptSummary;
    long long toolCalls = 0;
    if (mode == "agent") {
      const AgentAttemptResult ran =
          runAgentAttempt(core_, options_.recipeId, builder, report, timeoutMs, budgetGB, log, context_);
      swaps_ += ran.swaps;
      outcome = ran.outcome;
      attemptSummary = ran.summary;
      toolCalls = ran.toolCalls;
    } else {
      GuidedAttempt ran = runGuidedAttempt(core_, routerPort, options_.recipeId, builder, report, tried_, timeoutMs,
                                           log, context_);
      tried_ = ran.tried;
      swaps_ += ran.swaps;
      outcome = ran.outcome;
      attemptSummary = ran.summary;
      toolCalls = ran.toolCalls;
    }
    if (swaps_ > before) {
      log("switching models: " + std::to_string(swaps_) + " swap(s) so far in this build.");
    }
    summary = swaps_ > 0 ? attemptSummary + " (model swaps so far: " + std::to_string(swaps_) + ")" : attemptSummary;
    emit(Json::object({{"type", "agent"},
                       {"at", nowIso()},
                       {"attempt", static_cast<double>(attempt)},
                       {"status", outcome == "acted" ? "done" : "error"},
                       {"summary", summary},
                       {"toolCalls", static_cast<double>(toolCalls)}}));
    log("agent attempt " + std::to_string(attempt) + ": " + summary);
    if (outcome == "stopped") return false;
    report = measureAgain(core_, report, options_.tools.strictSpeed, emit, stopped);
    if (report["pass"].boolean(false)) return true;
  }
  summary = "Gates still fail after " + std::to_string(options_.maxAttempts) + " local-agent attempts";
  return false;
}

}  // namespace deploy
}  // namespace core
