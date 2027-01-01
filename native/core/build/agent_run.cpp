// Agent mode: the model drives the fourteen tools, up to twelve turns, until the gates pass.
#include "build/agent.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <limits>

#include "dashboard_rules.h"
#include "logic.h"
#include "loopback.h"

#include "build/agent_prompt.h"
#include "build/agent_tools.h"
#include "build/events.h"
#include "build/gates_common.h"
#include "build/run.h"

namespace core {
namespace deploy {

using std::string;
using std::vector;
using std::wstring;
using Clock = std::chrono::steady_clock;

namespace {

// One line, at most n chars, for log lines and short summaries.
// The router's chat-template capabilities for one model: which reasoning levels the template lists.
struct ThinkingCaps {
  bool readable = false;
  std::vector<std::string> levels;
  bool rejected = false;
};

ThinkingCaps probeThinkingCaps(Core& core, const std::string& model) {
  ThinkingCaps caps;
  HttpOptions options;
  options.timeout_ms = 15000;
  const HttpAnswer a = loopback_http("GET", routerPortFor(core), "/props?model=" + model, {}, options);
  if (a.status != 200) return caps;
  Json json;
  if (!Json::parse(a.body, json)) return caps;
  const Json& chatCaps = json["chat_template_caps"];
  if (chatCaps["reasoning_effort_levels"].is(Json::Array)) {
    caps.readable = true;
    for (const Json& level : chatCaps["reasoning_effort_levels"].items()) {
      if (level.is(Json::String)) caps.levels.push_back(level.string());
    }
  }
  caps.rejected = chatCaps["reasoning_effort_rejected"].boolean(false);
  return caps;
}

// The catalog context a recipe runs at: its preset's ctx-size, else the 32k the harness assumes.
int catalogContext(const Json& recipe) {
  const int ctx = static_cast<int>(recipe["preset"]["ctx-size"].number(0));
  return ctx > 0 ? ctx : 32768;
}

int builderContextOf(const Json& entry) {
  const int minCtx = entry["builder"]["minCtx"].integer(0);
  if (minCtx > 0) return minCtx;
  return catalogContext(entry);
}

// GPU memory (GB) one recipe needs at one context, or -1 when the catalog never measured it.
double needAtRecipe(Core& core, const std::string& id, int context) {
  std::vector<app::Recipe> recipes;
  if (!app::readCatalog(core.catalog(), recipes)) return -1;
  for (const app::Recipe& recipe : recipes) {
    if (recipe.id != id) continue;
    const double need = app::memoryAt(recipe, context);
    return need > 0 ? need : -1;
  }
  return -1;
}

std::string joinNames(const std::vector<std::string>& names) {
  std::string out;
  for (const std::string& name : names) {
    if (!out.empty()) out += ", ";
    out += name;
  }
  return out;
}

}  // namespace

AgentAttemptResult runAgentAttempt(Core& core, const std::string& recipeId, const std::string& builderModel,
                                  const Json& report, long long timeoutMs, double budgetGB,
                                  const std::function<void(const std::string&)>& log, AttemptContext& context) {
  constexpr long long kTurnCap = 12, kMaxTokens = 2048, kThinkingBudget = 1024, kTranscriptCap = 2000000;
  AgentAttemptResult result;
  result.outcome = "stopped";
  long long swaps = 0;
  if (budgetGB > 0) {
    const double builderNeed = needAtRecipe(core, builderModel, builderContextOf(core.recipe(builderModel)));
    const double targetNeed = needAtRecipe(core, recipeId, catalogContext(core.recipe(recipeId)));
    const bool together = builderNeed > 0 && targetNeed > 0 && builderNeed + targetNeed <= budgetGB;
    const int slots = dashboard_rules::modelsMaxFor(core.settings().modelModes, {builderModel, recipeId});
    auto needText = [](double need) { return need > 0 ? round1(need) : "?"; };
    if (!together) {
      log("switching models: " + builderModel + " (" + needText(builderNeed) + " GB) and " + recipeId + " (" +
          needText(targetNeed) + " GB) do not fit together in " + round1(budgetGB) +
          " GB; unloading before each load.");
      Json body;
      body.set("model", Json(recipeId));
      HttpOptions options;
      options.timeout_ms = 30000;
      const HttpAnswer unloaded =
          loopback_http("POST", routerPortFor(core), "/models/unload", body.dump(), options);
      swaps += 1;
      if (unloaded.status != 200)
        log("switching models: unload said: " +
            clip("POST /models/unload returned HTTP " + std::to_string(unloaded.status) + ".", 160));
    } else {
      log("both models fit in " + round1(budgetGB) + " GB (" + needText(builderNeed) + " + " +
          needText(targetNeed) + " GB)" + (slots > 1 ? ": no swaps." : ", but the router keeps one at a time."));
    }
  }

  const ThinkingCaps caps = probeThinkingCaps(core, builderModel);
  if (caps.rejected) {
    log("thinking: the template rejected reasoning controls; continuing with plain limits.");
  } else if (caps.readable) {
    log("thinking: template lists reasoning levels: " + (caps.levels.empty() ? "(none)" : joinNames(caps.levels)) +
        ".");
  }
  // Low effort with a capped budget, but only a level the template lists.
  std::string effort;
  if (!caps.readable ||
      std::find(caps.levels.begin(), caps.levels.end(), "low") != caps.levels.end())
    effort = "low";

  std::vector<ToolSchema> tools;
  for (const ToolDef& def : agentToolList()) tools.push_back({def.name, def.description, def.schema});
  const std::string system = buildAgentSystem(core.recipe(recipeId));
  std::vector<ChatMessage> messages = {{"system", system}, {"user", buildAgentUser(report, kTurnCap)}};
  const Clock::time_point deadline =
      Clock::now() + std::chrono::milliseconds(timeoutMs > 0 ? timeoutMs : 0);
  context.deadline = deadline;
  std::vector<long> cached;
  auto stopTimedOut = [&](const std::string& summary, long long toolCalls) {
    result.outcome = "stopped";
    result.summary = summary;
    result.swaps = swaps + 1;
    result.toolCalls = toolCalls;
    if (cached.size() > 1) result.cachedTokens = cached[1];
    if (result.cachedTokens < 0 && !cached.empty()) result.cachedTokens = cached[0];
    return result;
  };

  long long toolCalls = 0;
  long long transcriptChars = 0;
  for (const ChatMessage& message : messages) transcriptChars += static_cast<long long>(message.content.size());
  bool reachedGates = false;
  std::vector<std::string> failing;
  if (report["gates"].is(Json::Array)) {
    for (const Json& gate : report["gates"].items()) {
      if (gate["status"].string() == "fail") failing.push_back(gate["id"].string());
    }
  }
  for (long long turn = 1; turn <= kTurnCap; turn++) {
    if (Clock::now() >= deadline || context.cancel.wanted())
      return stopTimedOut("The time budget ran out before the builder model finished.", toolCalls);
    long long left =
        std::chrono::duration_cast<std::chrono::milliseconds>(deadline - Clock::now()).count();
    if (left < 1000) left = 1000;
    if (left > 120000) left = 120000;
    ChatRequest chat;
    chat.model = builderModel;
    chat.messages = messages;
    chat.toolSchemas = tools;
    chat.maxTokens = kMaxTokens;
    chat.reasoningEffort = effort;
    chat.enableThinking = true;
    chat.thinkingBudget = kThinkingBudget;
    chat.timeoutMs = left;
    chat.temperature = 0;
    chat.routerPort = routerPortFor(core);
    const ChatTurn said = chatOnce(chat, context);
    if (context.cancel.wanted()) return stopTimedOut("The time budget ran out before the builder model finished.", toolCalls);
    cached.push_back(said.cachedTokens);
    log("turn " + std::to_string(turn) + " cache: " +
        (said.cachedTokens >= 0 ? std::to_string(said.cachedTokens) : "unknown") + " tokens.");
    if (!said.ok) {
      result.outcome = "stopped";
      result.summary = clip(said.error, 200);
      result.swaps = swaps;
      result.toolCalls = toolCalls;
      return result;
    }
    if (said.calls.empty()) {
      const std::string text = clip(said.text, 200);
      result.outcome = toolCalls > 0 ? "acted" : "stopped";
      result.summary = text.empty() ? "The builder model stopped without calling a tool." : text;
      result.swaps = swaps + 1;
      result.toolCalls = toolCalls;
      result.reachedGates = reachedGates;
      if (cached.size() > 1) result.cachedTokens = cached[1];
      if (result.cachedTokens < 0 && !cached.empty()) result.cachedTokens = cached[0];
      return result;
    }
    ChatMessage assistant;
    assistant.role = "assistant";
    assistant.content = said.text;
    std::vector<Json> echoed;
    for (const ToolCall& call : said.calls) {
      Json one;
      one.set("id", Json(call.callId));
      one.set("type", Json("function"));
      Json function;
      function.set("name", Json(call.name));
      function.set("arguments", Json(call.argsText));
      one.set("function", function);
      echoed.push_back(one);
    }
    assistant.toolCalls = Json::array(std::move(echoed));
    messages.push_back(assistant);
    transcriptChars += static_cast<long long>(assistant.content.size());
    for (const ToolCall& call : said.calls) {
      toolCalls += 1;
      std::string text;
      if (call.args.is(Json::Null)) {
        text = call.name + " was called with arguments that are not JSON.";
      } else {
        const ToolOutcome outcome = runToolCall(
            core, call.name, call.args, context.tools);
        text = redactToolOutput(outcome.text);
      }
      ChatMessage toolMessage;
      toolMessage.role = "tool";
      toolMessage.content = text;
      toolMessage.toolCallId = call.callId;
      messages.push_back(toolMessage);
      transcriptChars += static_cast<long long>(text.size());
      if (call.name == "run_gates") {
        Json answered;
        if (!call.args.is(Json::Null) && Json::parse(text, answered)) {
          const Json& answeredReport = answered["report"].is(Json::Object) ? answered["report"] : answered;
          bool pass = answeredReport["pass"].boolean(false);
          const std::string answeredRecipe =
              answeredReport["recipe"].is(Json::String) ? answeredReport["recipe"].string() : "";
          if (pass && !answeredRecipe.empty() && answeredRecipe != recipeId) pass = false;
          if (pass && answeredReport["gates"].is(Json::Array)) {
            for (const std::string& id : failing) {
              bool gatePass = false;
              for (const Json& gate : answeredReport["gates"].items()) {
                if (gate["id"].string() == id && gate["status"].string() == "pass") {
                  gatePass = true;
                  break;
                }
              }
              if (!gatePass) {
                pass = false;
                break;
              }
            }
          } else if (pass) {
            pass = false;
          }
          if (pass) {
            result.outcome = "acted";
            result.summary = "Gates passed.";
            result.swaps = swaps + 1;
            result.toolCalls = toolCalls;
            result.reachedGates = true;
            if (cached.size() > 1) result.cachedTokens = cached[1];
            if (result.cachedTokens < 0 && !cached.empty()) result.cachedTokens = cached[0];
            return result;
          }
        }
        reachedGates = true;
      }
      if (transcriptChars > kTranscriptCap) {
        result.outcome = "stopped";
        result.summary = "The builder model gave no usable answer.";
        result.swaps = swaps;
        result.toolCalls = toolCalls;
        return result;
      }
    }
  }
  result.outcome = toolCalls > 0 ? "acted" : "stopped";
  result.summary = clip("The builder model did not finish within " + std::to_string(kTurnCap) + " tool turns.",
      200);
  result.swaps = swaps + 1;
  result.toolCalls = toolCalls;
  result.reachedGates = reachedGates;
  if (cached.size() > 1) result.cachedTokens = cached[1];
  if (result.cachedTokens < 0 && !cached.empty()) result.cachedTokens = cached[0];
  return result;
}

}  // namespace deploy
}  // namespace core
