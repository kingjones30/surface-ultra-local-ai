// Guided repair: the program diagnoses, the model picks, the program acts.
#include "build/models.h"
#include "build/guided.h"

#include <chrono>
#include <cmath>
#include <string>
#include <vector>

#include "logic.h"
#include "pattern.h"

#include "build/agent_chat.h"
#include "build/agent_tools.h"
#include "build/events.h"
#include "build/fixes.h"
#include "build/preset.h"
#include "build/recipe_files.h"
#include "build/router_tools.h"
#include "build/run.h"

using std::string;
using std::vector;

namespace core {
namespace deploy {

namespace {

string recipeLine(const Json& recipe) {
  size_t files = 0;
  if (recipe["files"].is(Json::Array)) files = recipe["files"].items().size();
  return "Recipe: " + recipe["id"].string() + " — " + recipe["title"].string() + ". Memory: " +
         recipe["memoryGB"].dump() + " GB. Files: " + std::to_string(files) + ".";
}

string triedLine(const vector<TriedFix>& tried) {
  if (tried.empty()) return "Already tried: nothing yet.";
  string out = "Already tried: ";
  for (size_t i = 0; i < tried.size(); i++) {
    if (i > 0) out += "; ";
    out += tried[i].changed;
  }
  return out + ".";
}

Json choiceSchema(long long maxChoice) {
  Json choice;
  choice.set("type", Json("integer"));
  choice.set("minimum", Json(1.0));
  choice.set("maximum", Json(static_cast<double>(maxChoice)));
  Json why;
  why.set("type", Json("string"));
  why.set("minLength", Json(1.0));
  why.set("maxLength", Json(200.0));
  Json properties;
  properties.set("choice", choice);
  properties.set("why", why);
  Json schema;
  schema.set("type", Json("object"));
  schema.set("properties", properties);
  schema.set("required", Json::array({Json("choice"), Json("why")}));
  schema.set("additionalProperties", Json(false));
  Json wrapper;
  wrapper.set("name", Json("build_choice"));
  wrapper.set("strict", Json(true));
  wrapper.set("schema", schema);
  Json out;
  out.set("type", Json("json_schema"));
  out.set("json_schema", wrapper);
  return out;
}

string programSummary(const string& recipe, const Json& report, const vector<TriedFix>& tried,
                      const string& extra) {
  const Json& gates = report["gates"];
  const Json* failing = nullptr;
  if (gates.is(Json::Array)) {
    for (const Json& gate : gates.items()) {
      if (gate["status"].string() == "fail") {
        failing = &gate;
        break;
      }
    }
  }
  const string what = failing ? failing->operator[]("id").string() + ": "
      + clip(failing->operator[]("detail").string(), 200)
                          : "no gate failed";
  string done = "nothing was tried";
  if (!tried.empty()) {
    done.clear();
    for (size_t i = 0; i < tried.size(); i++) {
      if (i > 0) done += "; ";
      done += tried[i].changed;
    }
  }
  return extra + " Recipe: " + recipe + ". What failed: " + what + ". What was tried: " + done + ".";
}

struct RunSteps {
  long long toolCalls = 0;
  string changed, failed;
};

RunSteps runGuidedSteps(Core& core, const string& recipeId, const vector<FixStep>& steps, const ToolUse& use) {
  RunSteps ran;
  vector<string> done;
  string pinnedSaveAs;
  bool pinnedLookedUp = false;
  for (FixStep step : steps) {
    if (step.tool == "use_recipe_file" && step.args["saveAs"].string() == "$pinnedSaveAs") {
      if (!pinnedLookedUp) {
        pinnedLookedUp = true;
        Json checked;
        Json::parse(checkRecipeFilesText(core, recipeId), checked);
        if (checked["files"].is(Json::Array)) {
          for (const Json& file : checked["files"].items()) {
            if (file["canPin"].boolean(false)) {
              pinnedSaveAs = file["saveAs"].string();
              break;
            }
          }
        }
      }
      step.args.set("saveAs", pinnedSaveAs.empty() ? Json("$pinnedSaveAs") : Json(pinnedSaveAs));
    }
    ran.toolCalls++;
    const string problems = checkToolCall(step.tool, step.args);
    if (!problems.empty()) {
      done.push_back(step.tool + " failed");
      ran.changed = done[0];
      for (size_t i = 1; i < done.size(); i++) ran.changed += "; " + done[i];
      ran.changed += " (" + clip(problems, 160) + ")";
      ran.failed = problems;
      return ran;
    }
    try {
      const ToolOutcome result = runToolCall(core, step.tool, step.args, use);
      done.push_back(step.tool + (result.ok ? " ok" : " failed"));
      if (!result.ok) {
        ran.changed = done[0];
        for (size_t i = 1; i < done.size(); i++) ran.changed += "; " + done[i];
        ran.changed += " (" + clip(result.text, 160) + ")";
        ran.failed = result.text;
        return ran;
      }
    } catch (const std::exception& e) {
      done.push_back(step.tool + " failed");
      ran.changed = done[0];
      for (size_t i = 1; i < done.size(); i++) ran.changed += "; " + done[i];
      ran.changed += " (" + clip(e.what(), 160) + ")";
      ran.failed = string(step.tool) + " threw: " + clip(e.what(), 160);
      return ran;
    }
  }
  ran.changed.clear();
  for (size_t i = 0; i < done.size(); i++) {
    if (i > 0) ran.changed += "; ";
    ran.changed += done[i];
  }
  return ran;
}

}  // namespace

GuidedMenu buildGuidedMenu(const Json& recipe, const Json& report, const vector<TriedFix>& tried,
                           const vector<CandidateFix>& fixes) {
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
  if (!failing) fail("The gate report lists no gates, so there is no menu.");
  vector<CandidateFix> shown;
  for (size_t i = 0; i < fixes.size() && shown.size() < 4; i++) shown.push_back(fixes[i]);
  if (shown.empty()) fail("The fixes table lists no action, so there is no menu.");
  string prefix = "You set up the local recipe \"" + recipe["id"].string() +
                  "\" on this PC by picking ONE numbered action.\n"
                  "You cannot run tools. Reply with JSON only: {\"choice\": <number>, \"why\": \"<one sentence>\"}.\n"
                  "Pick the stop action only when no action below can plausibly help.\n\n" +
                  recipeLine(recipe) + "\n\n";
  const Json& failed = *failing;
  string suffix = triedLine(tried) + "\n\nThe one failing gate is \"" + failed["id"].string() +
                  "\". What was measured:\n" + clip(failed["detail"].string(), 500) +
                  "\nWhat you can pick:\n";
  for (size_t i = 0; i < shown.size(); i++) {
    suffix += std::to_string(i + 1) + ". " + shown[i].title + " — " + shown[i].why;
    if (!shown[i].stop.empty()) suffix += " Tell the user: " + shown[i].stop;
    suffix += "\n";
  }
  if (!suffix.empty() && suffix.back() == '\n') suffix.pop_back();
  GuidedMenu menu;
  menu.prefix = prefix;
  menu.suffix = suffix;
  menu.text = prefix + suffix;
  menu.maxChoice = static_cast<long long>(fixes.size() < 4 ? fixes.size() : 4);
  menu.schema = choiceSchema(menu.maxChoice);
  return menu;
}

GuidedPick parseGuidedPick(const string& raw, const vector<CandidateFix>& fixes) {
  vector<CandidateFix> shown;
  for (size_t i = 0; i < fixes.size() && shown.size() < 4; i++) shown.push_back(fixes[i]);
  string cleaned = Pattern("(?i)<think>[\\s\\S]*?</think>").replaceAll(raw, " ");
  // Trim without locale surprises.
  size_t begin = cleaned.find_first_not_of(" \t\n\r");
  size_t end = cleaned.find_last_not_of(" \t\n\r");
  if (begin == string::npos) return {};
  cleaned = cleaned.substr(begin, end - begin + 1);
  const size_t start = cleaned.rfind('{');
  const size_t stop = cleaned.rfind('}');
  GuidedPick pick;
  if (start == string::npos || stop == string::npos || stop <= start) return pick;
  Json value;
  if (!Json::parse(cleaned.substr(start, stop - start + 1), value) || !value.is(Json::Object)) return pick;
  const Json& choice = value["choice"];
  if (!choice.is(Json::Number) || choice.number(0) != std::floor(choice.number(0))) return pick;
  const long long n = static_cast<long long>(choice.number(0));
  if (n < 1 || n > static_cast<long long>(shown.size())) return pick;
  const CandidateFix& fix = shown[static_cast<size_t>(n) - 1];
  if (!fix.stop.empty()) {
    pick.stop = true;
    pick.stopText = fix.stop;
    return pick;
  }
  const Json& why = value["why"];
  if (!why.is(Json::String) || app::trim(why.string()).empty()) return pick;
  pick.valid = true;
  pick.fixId = fix.id;
  pick.why = app::trim(why.string()).substr(0, 200);
  return pick;
}

GuidedAsk guidedAskParams(const Json& builderThinking) {
  GuidedAsk ask;
  ask.maxTokens = 200;
  const bool hasThinking = builderThinking.is(Json::Object);
  const string off = hasThinking ? builderThinking["off"].string() : string();
  if (off == "budget") {
    // The switch is ignored; only a zero token budget ends the think now.
    ask.enableThinking = true;
    ask.hasBudget = true;
    ask.thinkingBudget = 0;
    return ask;
  }
  if (hasThinking && builderThinking["toggle"].is(Json::Bool) && !builderThinking["toggle"].boolean()) {
    // Always thinks: lowest real effort, room for the short think plus the answer.
    string effort;
    const Json& efforts = builderThinking["efforts"];
    if (efforts.is(Json::Array)) {
      for (const Json& level : efforts.items()) {
        if (level.is(Json::String) && !level.string().empty() && level.string() != "none") {
          effort = level.string();
          break;
        }
      }
    }
    ask.reasoningEffort = effort;
    ask.enableThinking = true;
    ask.maxTokens = 1024;
    return ask;
  }
  ask.reasoningEffort = "none";
  ask.enableThinking = false;
  return ask;
}

GuidedAttempt runGuidedAttempt(Core& core, int routerPort, const string& recipeId,
                              const string& builderModel, const Json& report,
                              const vector<TriedFix>& tried, long long timeoutMs,
                              const std::function<void(const std::string&)>& log, AttemptContext& context) {
  GuidedAttempt attempt;
  attempt.tried = tried;
  if (timeoutMs > 0) context.deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeoutMs);
  const auto stopped = [&context] { return context.over(); };
  const Json entry = core.recipe(recipeId);
  if (!entry || !entry["id"].is(Json::String)) {
    attempt.outcome = "stopped";
    attempt.summary = "Unknown recipe '" + recipeId + "'.";
    return attempt;
  }
  MatchedFixes matched;
  try {
    matched = matchFixes(report, tried);
  } catch (const std::exception& e) {
    attempt.outcome = "stopped";
    attempt.summary = programSummary(recipeId, report, tried, e.what());
    return attempt;
  }
  if (matched.fixes.empty()) {
    const Json& gates = report["gates"];
    string failing = "failing";
    if (gates.is(Json::Array)) {
      for (const Json& gate : gates.items()) {
        if (gate["status"].string() == "fail") {
          failing = gate["id"].string();
          break;
        }
      }
    }
    attempt.outcome = "stopped";
    attempt.summary = programSummary(recipeId, report, tried, "No known fix matches the " + failing + " gate.");
    return attempt;
  }
  const auto applyFix = [&](const CandidateFix& fix) {
    if (!fix.stop.empty()) {
      attempt.outcome = "stopped";
      attempt.summary = programSummary(recipeId, report, tried, fix.stop);
      return;
    }
    const Json preset = getPreset(core, recipeId);
    const ResolvedSteps resolved = resolveSteps(fix, entry, preset["overrides"]);
    if (resolved.skipped) {
      attempt.tried.push_back({fix.id, resolved.reason});
      attempt.outcome = "acted";
      attempt.summary = fix.title + ": skipped (" + resolved.reason + ")";
      return;
    }
    const RunSteps ran = runGuidedSteps(core, recipeId, resolved.steps,
                                        context.tools);
    attempt.tried.push_back({fix.id, ran.changed.empty() ? fix.title : ran.changed});
    attempt.toolCalls = ran.toolCalls;
    if (!ran.failed.empty()) log("local fix " + fix.id + ": " + clip(ran.failed, 200));
    attempt.outcome = "acted";
    attempt.summary = fix.title + ": " + (ran.changed.empty() ? "no step ran" : ran.changed) + ".";
  };
  const CandidateFix& first = matched.fixes[0];
  if (first.autoApply && first.stop.empty()) {
    log("local auto fix: " + first.id);
    applyFix(first);
    return attempt;
  }
  vector<CandidateFix> choices;
  for (const CandidateFix& fix : matched.fixes) {
    if (fix.stop.empty()) choices.push_back(fix);
  }
  if (choices.empty()) {
    const string stop = matched.fixes[0].stop.empty() ? "Nothing left to try." : matched.fixes[0].stop;
    attempt.outcome = "stopped";
    attempt.summary = programSummary(recipeId, report, tried, stop);
    return attempt;
  }
  if (!filesPresentLive(core, builderModel)) {
    log("builder download: " + builderModel + " is not on this PC yet, downloading it first");
    const string why = downloadModel(core, builderModel, stopped);
    if (!why.empty() || !filesPresentLive(core, builderModel)) {
      attempt.outcome = "stopped";
      attempt.summary = "The builder model " + builderModel +
                        " could not be downloaded: " +
                        (why.empty() ? "the files are still missing after the download" : why) +
                        ". Nothing was changed.";
      return attempt;
    }
  }
  const ModelLoad loaded = loadModelTool(core, builderModel, stopped);
  if (!loaded.ok) {
    attempt.outcome = "stopped";
    attempt.summary = programSummary(recipeId, report, tried,
                                     "The builder model " + builderModel + " did not load (" +
                                         clip(loaded.detail, 160) + "), so it cannot answer.");
    attempt.swaps = 1;
    return attempt;
  }
  attempt.swaps = 1;
  const GuidedMenu menu = buildGuidedMenu(entry, report, tried, matched.fixes);
  const Json thinking = core.recipe(builderModel)["thinking"];
  const GuidedAsk ask = guidedAskParams(thinking);
  if (timeoutMs <= 0) {
    attempt.outcome = "stopped";
    attempt.summary = programSummary(recipeId, report, tried, "No time left in the build budget");
    return attempt;
  }
  ChatRequest chat;
  chat.model = builderModel;
  chat.messages.push_back({"user", menu.text});
  chat.maxTokens = ask.maxTokens;
  chat.reasoningEffort = ask.reasoningEffort;
  chat.enableThinking = ask.enableThinking;
  chat.sendThinkingFlag = false;
  chat.thinkingBudget = ask.hasBudget ? ask.thinkingBudget : 0;
  chat.timeoutMs = 120000;
  chat.responseFormat = menu.schema;
  chat.temperature = 0;
  chat.routerPort = routerPort;
  const ChatTurn turn = chatOnce(chat, context);
  if (!turn.ok) {
    attempt.outcome = "stopped";
    attempt.summary = programSummary(recipeId, report, tried, "The builder model could not be reached (" + turn.error
        + ").");
    return attempt;
  }
  if (turn.cachedTokens >= 0)
    log("builder model cache: reused " + std::to_string(static_cast<long long>(turn.cachedTokens)) + " prompt tokens.");
  else
    log("builder model cache: no cached-token count in the answer.");
  if (app::trim(turn.text).empty()) {
    attempt.outcome = "stopped";
    attempt.summary = programSummary(recipeId, report, tried, "The builder model gave an empty answer.");
    attempt.cachedTokens = turn.cachedTokens;
    return attempt;
  }
  const GuidedPick picked = parseGuidedPick(turn.text, matched.fixes);
  if (!picked.valid && !picked.stop) {
    attempt.outcome = "stopped";
    attempt.summary = programSummary(recipeId, report, tried,
                                     "The builder model answered outside the menu (" + clip(turn.text, 120) + ").");
    attempt.cachedTokens = turn.cachedTokens;
    return attempt;
  }
  if (picked.stop) {
    attempt.outcome = "stopped";
    attempt.summary = programSummary(recipeId, report, tried,
        app::trim("The builder model chose to stop. " + picked.stopText));
    attempt.cachedTokens = turn.cachedTokens;
    return attempt;
  }
  const CandidateFix* fix = nullptr;
  for (const CandidateFix& candidate : matched.fixes) {
    if (candidate.id == picked.fixId) {
      fix = &candidate;
      break;
    }
  }
  if (!fix) {
    attempt.outcome = "stopped";
    attempt.summary =
        programSummary(recipeId, report, tried, "The builder model picked a number outside the menu.");
    attempt.cachedTokens = turn.cachedTokens;
    return attempt;
  }
  log("builder model picked " + picked.fixId + ": " + clip(picked.why, 120));
  applyFix(*fix);
  attempt.cachedTokens = turn.cachedTokens;
  return attempt;
}

}  // namespace deploy
}  // namespace core
