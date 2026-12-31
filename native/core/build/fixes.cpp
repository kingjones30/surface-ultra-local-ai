#include "build/fixes.h"
#include "build/preset.h"

#include <algorithm>
#include <cmath>
#include <string>
#include <vector>

#include "logic.h"

using std::string;
using std::vector;

namespace core {
namespace deploy {

namespace {

constexpr const char* kChanged = "Settings changed on this PC";

CandidateFix stopFix(const string& change) {
  CandidateFix fix;
  fix.id = "stop";
  fix.title = "Stop and tell the user";
  fix.why = change;
  fix.stop = change;
  return fix;
}

struct GateDetail {
  string gate, detail;
  Json measured;
};

GateDetail detailOf(const Json& report) {
  const Json& gates = report["gates"];
  const Json* failing = nullptr;
  if (gates.is(Json::Array)) {
    for (const Json& gate : gates.items()) {
      if (gate["status"].string() == "fail") {
        failing = &gate;
        break;
      }
    }
    if (!failing && !gates.items().empty()) failing = &gates.items()[0];
  }
  if (!failing) fail("The gate report lists no gates, so there is nothing to repair.");
  const Json& failed = *failing;
  GateDetail out;
  out.gate = failed["id"].string();
  out.detail = failed["detail"].string();
  out.measured = failed["measured"];
  return out;
}

bool hasNeedle(const string& detail, std::initializer_list<const char*> needles) {
  const string lower = app::lower(detail);
  for (const char* needle : needles) {
    if (lower.find(app::lower(needle)) != string::npos) return true;
  }
  return false;
}

FixStep presetStep(const string& key, const Json& value) {
  return {"set_preset_value", Json::object({{"key", key}, {"value", value}})};
}
FixStep toolStep(const string& name) { return {name, Json::object()}; }
FixStep toolArgs(const string& name, const Json& args) { return {name, args}; }
FixStep startRouterStep() { return {"start_router", Json::object()}; }

vector<CandidateFix> fresh(vector<CandidateFix> fixes, const vector<TriedFix>& tried) {
  vector<CandidateFix> out;
  for (CandidateFix& fix : fixes) {
    if (fix.id == "stop") {
      out.push_back(fix);
      continue;
    }
    bool done = false;
    for (const TriedFix& t : tried) {
      if (t.id == fix.id) {
        done = true;
        break;
      }
    }
    if (!done) out.push_back(fix);
  }
  return out;
}

}  // namespace

namespace {

MatchedFixes knownFixes(const Json& report, const vector<TriedFix>& tried) {
  const GateDetail failing = detailOf(report);
  const string& gate = failing.gate;
  // The note about changed settings names keys that would match the rows below.
  const string detail = failing.detail.substr(0, failing.detail.find(kChanged));
  MatchedFixes matched;
  matched.gate = gate;
  if (gate == "files") {
    if (hasNeedle(detail, {"HTTP 401", "HTTP 403", "HTTP 404", "HTTP 410", "moved or removed", "SHA-256 mismatch"})) {
      CandidateFix pin;
      pin.id = "files-pin-and-redownload";
      pin.title = "Check Hugging Face for the moved file and pin the trusted replacement (check_recipe_files, "
                  "use_recipe_file)";
      pin.why = "the publisher moved, replaced or removed a file";
      pin.steps = {toolStep("check_recipe_files"),
                   toolArgs("use_recipe_file", Json::object({{"saveAs", "$pinnedSaveAs"}})),
                   toolStep("download_recipe"), toolStep("start_router")};
      return {gate,
              fresh({pin, stopFix("A file is gone with no trusted replacement, or from an untrusted publisher. "
                                  "The recipe needs an update (Super Ultra fetches corrected recipes when it "
                                  "starts).")},
                    tried)};
    }
    if (hasNeedle(detail, {"no data arrived", "connection", "curl exit"})) {
      CandidateFix retry{"files-resume-download", "Download the recipe again (download_recipe)",
                         "the download resumes partial files, and a dropped connection is worth one retry",
                         {{"download_recipe", Json::object()}}, true, {}};
      return {gate,
              fresh({retry, stopFix("The download failed the same way twice. Check the internet connection, then "
                                    "run the build again.")},
                    tried)};
    }
    if (hasNeedle(detail, {"disk", "space"})) {
      return {gate,
              {stopFix("There is not enough free disk space. Free space (check_pc shows how much is free) and run "
                       "the build again.")}};
    }
    CandidateFix download{"files-download", "Download the recipe files (download_recipe)",
                          "a file is missing or partial, and the download resumes and checks every SHA-256",
                          {{"download_recipe", Json::object()}, {"start_router", Json::object()}}, true, {}};
    return {gate, fresh({download}, tried)};
  }
  if (gate == "router") {
    if (hasNeedle(detail, {"older copy"})) {
      CandidateFix reload{"router-reload", "Reload the router presets (start_router)",
                          "the running router has an older copy of the presets file",
                          {{"start_router", Json::object()}}, true, {}};
      CandidateFix restart{"router-restart", "Restart the router this repo started (start_router with restart)",
                           "the router is still not listing the recipe after a reload",
                           {toolArgs("start_router", Json::object({{"restart", true}}))}};
      return {gate, fresh({reload, restart}, tried)};
    }
    if (hasNeedle(detail, {"not in config/local-models.ini", "leaving out", "memory fit", "memoryBudgetGB"})) {
      CandidateFix down131{"router-ctx-131072",
                            "Lower ctx-size to 131072 and start the router (set_preset_value, start_router)",
                            "this PC's memory fit left the recipe out of the presets file",
                            {{presetStep("ctx-size", Json(131072.0))}, {startRouterStep()}}};
      CandidateFix down65{"router-ctx-65536",
                           "Lower ctx-size to 65536 and start the router (set_preset_value, start_router)",
                           "the recipe still does not fit at 131072",
                           {{presetStep("ctx-size", Json(65536.0))}, {startRouterStep()}}};
      CandidateFix down32{"router-ctx-32768",
                           "Lower ctx-size to 32768 and start the router (set_preset_value, start_router)",
                           "the recipe still does not fit at 65536",
                           {{presetStep("ctx-size", Json(32768.0))}, {startRouterStep()}}};
      return {gate, fresh({down131, down65, down32}, tried)};
    }
    if (hasNeedle(detail, {"not started by this repo", "was not started by this repo", "close the program"})) {
      return {gate, {stopFix("The port is held by a router this app did not start. Close that program, then run the "
                             "build again. Do not try other ports.")}};
    }
    return {gate, {stopFix("The router does not start. The router log names the reason: " + detail)}};
  }
  if (gate == "load") {
    if (hasNeedle(detail, {"out of memory", "cudamalloc", "failed to allocate", "unable to allocate"})) {
      CandidateFix halve{"load-halve-ctx", "Halve ctx-size (not below 32768) and load again (set_preset_value, "
                                            "start_router)",
                         "the load ran out of GPU memory and a smaller context needs less",
                         {{presetStep("ctx-size", Json("$halfCtx"))}, {startRouterStep()}}};
      CandidateFix ubatch{"load-ubatch-512", "Lower ubatch-size to 512 (set_preset_value, start_router)",
                          "a smaller batch needs less memory at load time",
                          {{presetStep("ubatch-size", Json(512.0))}, {startRouterStep()}}};
      CandidateFix kv{"load-kv-q8", "Use the q8_0 key and value cache (set_preset_value cache-type-k/v, "
                                     "start_router)",
                      "a smaller cache needs less memory",
                      {{presetStep("cache-type-k", Json("q8_0"))},
                       {presetStep("cache-type-v", Json("q8_0"))},
                       {startRouterStep()}}};
      CandidateFix spec{"load-spec-none", "Turn drafting off with spec-type none (set_preset_value, start_router)",
                        "the draft model needs memory too, and the main model matters more than speed",
                        {{presetStep("spec-type", Json("none"))}, {startRouterStep()}}};
      return {gate, fresh({halve, ubatch, kv, spec}, tried)};
    }
    if (hasNeedle(detail, {"draft", "mtp", "spec", "vocabulary"})) {
      CandidateFix off{"load-draft-off", "Turn drafting off with spec-type none (set_preset_value, start_router)",
                       "the draft or MTP head fails, so confirm the main model loads alone",
                       {{presetStep("spec-type", Json("none"))}, {startRouterStep()}}};
      return {gate,
              fresh({off, stopFix("The main model loads but no draft setting works with it. The recipe needs an "
                                  "update.")},
                    tried)};
    }
    if (hasNeedle(detail, {"unknown argument", "invalid value", "unsupported tensor"})) {
      CandidateFix revert{"load-revert-keys", "Set the changed keys back to the catalog values (set_preset_value)",
                          "the engine is older than the preset needs",
                          {{presetStep("$revertKey", Json("$catalogValue"))}, {startRouterStep()}}};
      return {gate,
              fresh({revert,
                     stopFix("The catalog preset itself is refused. The engine is too old for this recipe.")},
                    tried)};
    }
    if (hasNeedle(detail, {"timed out", "timeout", "not loaded within"})) {
      CandidateFix retry{"load-retry", "Load the model once more (load_model)",
                         "the first load of a large file can time out on a slow disk",
                         {{"load_model", Json::object()}}, true, {}};
      return {gate, fresh({retry}, tried)};
    }
    if (hasNeedle(detail, {"flash"})) {
      CandidateFix flash{"load-flash-off", "Turn flash attention off (set_preset_value flash-attn off, start_router)",
                         "the load fails in flash attention",
                         {{presetStep("flash-attn", Json("off"))}, {startRouterStep()}}};
      return {gate, fresh({flash}, tried)};
    }
    return {gate, {stopFix("The load failed for a reason outside the fixes table. The router log names the reason: " +
                           detail)}};
  }
  if (gate == "chat" || gate == "long-answer") {
    if (hasNeedle(detail, {"exited", "/health did not answer", "out of memory", "did not load"})) {
      CandidateFix halve{"load-halve-ctx", "Halve ctx-size (not below 32768) and load again (set_preset_value, "
                                            "start_router)",
                         "the server exited or ran out of memory, like a load failure",
                         {{presetStep("ctx-size", Json("$halfCtx"))}, {startRouterStep()}}};
      CandidateFix spec{"load-spec-none", "Turn drafting off with spec-type none (set_preset_value, start_router)",
                        "the server exited while drafting",
                        {{presetStep("spec-type", Json("none"))}, {startRouterStep()}}};
      return {gate, fresh({halve, spec}, tried)};
    }
    return {gate, {stopFix("The " + gate + " gate failed: " + detail)}};
  }
  if (gate == "prompt-cache") {
    CandidateFix cache{"cache-f16", "Use the f16 key and value cache (set_preset_value cache-type-k/v f16, "
                                     "start_router)",
                       "the quantized cache can break prompt reuse",
                       {{presetStep("cache-type-k", Json("f16"))},
                        {presetStep("cache-type-v", Json("f16"))},
                        {startRouterStep()}}};
    return {gate,
            fresh({cache, stopFix("Turn 2 still does not reuse turn 1's prompt. Caching stays on; the recipe needs "
                                  "an update.")},
                  tried)};
  }
  if (gate == "speed") {
    CandidateFix up{"speed-draft-up", "Raise spec-draft-n-max one step above the catalog value (set_preset_value, "
                                       "start_router)",
                    "more drafted tokens can raise speed",
                    {{presetStep("spec-draft-n-max", Json("$draftUp"))}, {startRouterStep()}}};
    CandidateFix down{"speed-draft-down",
                      "Lower spec-draft-n-max one step below the catalog value (set_preset_value, start_router)",
                      "fewer drafted tokens can raise speed when most drafts miss",
                      {{presetStep("spec-draft-n-max", Json("$draftDown"))}, {startRouterStep()}}};
    CandidateFix ubatch{"speed-ubatch-up", "Raise ubatch-size one step (set_preset_value, start_router)",
                        "a larger batch can raise speed on this GPU",
                        {{presetStep("ubatch-size", Json("$ubatchUp"))}, {startRouterStep()}}};
    CandidateFix flash{"speed-flash-on", "Turn flash attention on (set_preset_value flash-attn on, start_router)",
                       "flash attention is faster when the engine supports it",
                       {{presetStep("flash-attn", Json("on"))}, {startRouterStep()}}};
    return {gate, fresh({up, down, ubatch, flash}, tried)};
  }
  if (gate == "quality") {
    if (hasNeedle(detail, {"vision", "HERON"})) {
      CandidateFix img1{"quality-image-1024",
                        "Set image-min-tokens 1024 and measure again (set_preset_value, start_router)",
                        "the image got too few tokens to read small text",
                        {{presetStep("image-min-tokens", Json(1024.0))}, {startRouterStep()}}};
      CandidateFix img2{"quality-image-2048",
                        "Set image-min-tokens 2048 and measure again (set_preset_value, start_router)",
                        "1024 tokens still misread the text",
                        {{presetStep("image-min-tokens", Json(2048.0))}, {startRouterStep()}}};
      return {gate, fresh({img1, img2}, tried)};
    }
    return {gate, {stopFix("The quality gate failed: " + detail)}};
  }
  if (gate == "copilot") {
    CandidateFix reg{"copilot-register", "Register the recipe in the GitHub Copilot app (register_copilot)",
                     "the recipe is not registered as a Copilot provider model",
                     {{"register_copilot", Json::object()}}, true, {}};
    return {gate,
            fresh({reg, stopFix("The GitHub Copilot app did not close. Quit Copilot fully (also from the system "
                                "tray) and run the build again.")},
                  tried)};
  }
  return {gate, {}};
}

}  // namespace

MatchedFixes matchFixes(const Json& report, const vector<TriedFix>& tried) {
  MatchedFixes out = knownFixes(report, tried);
  if (!hasNeedle(detailOf(report).detail, {kChanged})) return out;
  // The recipe passed its checks with its own values, so what was changed here is the first suspect.
  std::erase_if(out.fixes, [](const CandidateFix& fix) { return fix.id == "load-revert-keys"; });
  const CandidateFix back{"load-revert-keys",
      "Put the settings changed on this PC back to the recipe's values (set_preset_value, start_router)",
      "the recipe passes these checks with its own values",
      {presetStep("$revertKey", Json("$catalogValue")), startRouterStep()}};
  const vector<CandidateFix> first = fresh({back}, tried);
  out.fixes.insert(out.fixes.begin(), first.begin(), first.end());
  return out;
}

ResolvedSteps resolveSteps(const CandidateFix& fix, const Json& recipe, const Json& overrides) {
  const auto currentValue = [&](const string& key) -> Json {
    if (overrides.is(Json::Object)) {
      const Json& ov = overrides[key];
      if (!ov.is(Json::Null)) return ov;
    }
    return recipe["preset"][key];
  };
  const auto numInRange = [&](const string& key, double value) {
    if (key != "ctx-size" && key != "spec-draft-n-max" && key != "image-min-tokens") return false;
    long long min = 0, max = 0;
    if (key == "ctx-size") {
      min = 8192;
      max = 262144;
    } else if (key == "spec-draft-n-max") {
      min = 1;
      max = 16;
    } else {
      min = 256;
      max = 4096;
    }
    return value == std::floor(value) && value >= min && value <= max;
  };
  ResolvedSteps out;
  for (const FixStep& step : fix.steps) {
    if (step.args["key"].string() == "$revertKey") {
      const vector<string> changed = changedSettings(recipe, overrides);
      if (changed.empty()) return {{}, true, fix.id + ": no changed key to set back."};
      for (const string& key : changed) out.steps.push_back(presetStep(key, recipe["preset"][key]));
      continue;
    }
    FixStep resolved{step.tool, Json::object()};
    for (const auto& [key, value] : step.args.members()) {
      const string text = value.is(Json::String) ? value.string() : string();
      const bool placeholder = value.is(Json::String) && !text.empty() && text[0] == '$';
      if (!placeholder) {
        resolved.args.set(key, value);
        continue;
      }
      if (text == "$pinnedSaveAs") {
        // Filled in from check_recipe_files when the fix runs (needs the network).
        resolved.args.set(key, value);
      } else if (text == "$halfCtx") {
        const double cur = currentValue("ctx-size").number(NAN);
        if (!std::isfinite(cur) || cur <= 32768)
          return {{}, true, fix.id + ": ctx-size is already at 32768."};
        const double floored = std::floor(cur / 2);
        const double half = floored < 32768.0 ? 32768.0 : floored;
        if (!numInRange("ctx-size", half))
          return {{}, true, fix.id + ": ctx-size " + std::to_string(half) + " is out of range."};
        resolved.args.set(key, Json(half));
      } else if (text == "$draftUp" || text == "$draftDown") {
        const double catalog = recipe["preset"]["spec-draft-n-max"].number(NAN);
        const double next = text == "$draftUp" ? catalog + 1 : catalog - 1;
        if (!numInRange("spec-draft-n-max", next))
          return {{}, true, fix.id + ": spec-draft-n-max " + std::to_string(next) + " is out of range."};
        resolved.args.set(key, Json(next));
      } else if (text == "$ubatchUp") {
        const double cur = currentValue("ubatch-size").number(NAN);
        double next = -1;
        for (double n : {256.0, 512.0, 1024.0, 2048.0}) {
          if (n > cur) {
            next = n;
            break;
          }
        }
        if (next < 0) return {{}, true, fix.id + ": ubatch-size is already at 2048."};
        resolved.args.set(key, Json(next));
      } else {
        static const char* known[] = {"$pinnedSaveAs", "$halfCtx", "$revertKey", "$catalogValue",
                                      "$draftUp",      "$draftDown", "$ubatchUp", nullptr};
        bool listed = false;
        for (const char** item = known; *item; item++) {
          if (text == *item) {
            listed = true;
            break;
          }
        }
        return {{}, true,
                fix.id + ": unknown placeholder " + (listed ? text : "(not a table placeholder)") + "."};
      }
    }
    out.steps.push_back(resolved);
  }
  return out;
}

}  // namespace deploy
}  // namespace core
