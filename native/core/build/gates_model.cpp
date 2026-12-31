// The gates that measure the model: cache reuse, speed, quality, long answers, and Copilot.
#include "build/gates_model.h"

#include <cmath>
#include <string>
#include <vector>

#include "build/events.h"
#include "build/gates_common.h"
#include "build/gates_fast.h"
#include "copilot_center_rules.h"
#include "core.h"
#include "logic.h"
#include "loopback.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {
namespace deploy {

Json gatePromptCache(GateCtx& ctx) {
  const double started = os::nowMs();
  const string& id = ctx.recipe["id"].string();
  const double reuseMin = ctx.standard["promptCacheReuseMin"].number(0.9);
  const Json threshold = Json::object({{"promptCacheReuseMin", reuseMin}});
  const string system = cacheScript();
  Json turn1Messages =
      Json::array({chatMessage("system", system), chatMessage("user", "What does rule 7 say? One sentence.")});
  const HttpJson turn1 = requestJson(
      ctx, "POST", "/v1/chat/completions",
      Json::object(
          {{"model", id}, {"messages", turn1Messages}, {"max_tokens", 120}, {"temperature", 0}, {"stream", false}}),
      ctx.longMs);
  if (turn1.timedOut || turn1.status == 0)
    return gateDone("prompt-cache", "fail", Json::object(), threshold,
                    "Prompt cache failed: turn 1 did not answer (" + turn1.error + ").", started);
  if (turn1.status != 200)
    return gateDone("prompt-cache", "fail", Json::object({{"httpStatus", static_cast<double>(turn1.status)}}),
                    threshold, "Prompt cache failed: turn 1 returned HTTP " + std::to_string(turn1.status) + ".",
                    started);
  const double turn1Prompt = promptTokensOf(turn1.json);
  const string turn1Text = messageText(choiceMessage(turn1.json));
  if (turn1Prompt < 0)
    return gateDone("prompt-cache", "fail", Json::object(), threshold,
                    "Prompt cache failed: turn 1 did not report usage.prompt_tokens.", started);
  Json turn2Messages = Json::array({chatMessage("system", system),
                                    chatMessage("user", "What does rule 7 say? One sentence."),
                                    chatMessage("assistant", turn1Text),
                                    chatMessage("user", "And rule 42? One sentence.")});
  const HttpJson turn2 = requestJson(
      ctx, "POST", "/v1/chat/completions",
      Json::object(
          {{"model", id}, {"messages", turn2Messages}, {"max_tokens", 120}, {"temperature", 0}, {"stream", false}}),
      ctx.longMs);
  if (turn2.timedOut || turn2.status == 0)
    return gateDone("prompt-cache", "fail", Json::object({{"turn1PromptTokens", turn1Prompt}}), threshold,
                    "Prompt cache failed: turn 2 did not answer (" + turn2.error + ").", started);
  if (turn2.status != 200)
    return gateDone("prompt-cache", "fail",
                    Json::object({{"turn1PromptTokens", turn1Prompt},
                        {"httpStatus", static_cast<double>(turn2.status)}}),
                    threshold, "Prompt cache failed: turn 2 returned HTTP " + std::to_string(turn2.status) + ".",
                    started);
  const double cached = cachedTokensOf(turn2.json);
  const double turn2Prompt = promptTokensOf(turn2.json);
  const double minCached = reuseMin * turn1Prompt;
  Json measured = Json::object(
      {{"turn1PromptTokens", turn1Prompt}, {"turn2PromptTokens", turn2Prompt < 0 ? -1 : turn2Prompt}});
  if (cached < 0)
    return gateDone("prompt-cache", "fail", measured, Json::object({{"promptCacheReuseMin", reuseMin},
                                                                    {"minCachedTokens", minCached}}),
                    "Prompt cache failed: turn 2 did not report cached_tokens or timings.cache_n.", started);
  measured.set("turn2CachedTokens", cached);
  const Json fullThreshold =
      Json::object({{"promptCacheReuseMin", reuseMin}, {"minCachedTokens", minCached}});
  if (cached >= minCached)
    return gateDone("prompt-cache", "pass", measured, fullThreshold,
                    "Prompt cache passed: turn 2 reused " + round1(cached) + " tokens, which is at least " +
                        percent(reuseMin) + " of turn 1's " + round1(turn1Prompt) + " prompt tokens.",
                    started);
  return gateDone("prompt-cache", "fail", measured, fullThreshold,
                  "Prompt cache failed: turn 2 reused " + round1(cached) + " tokens, below " +
                      percent(reuseMin) + " of turn 1's " + round1(turn1Prompt) + " prompt tokens (" +
                      round1(minCached) + ").",
                  started);
}

namespace {

struct BenchPrompt {
  string kind, prompt;
  long long maxTokens = 0;
};

vector<BenchPrompt> benchPrompts() {
  string code;
  for (long long i = 1; i <= 40; i++) {
    code += "def handler_" + std::to_string(i) +
            "(request, user_id):\n    data = load_record(user_id)\n    if data is None:\n        return "
            "error_response(404)\n    return render(data, request)\n";
  }
  string lines;
  for (long long i = 1; i <= 300; i++) {
    lines += "Log line " + std::to_string(i) + ": service=api status=200 latency_ms=" + std::to_string(i % 97) +
             " user=u" + std::to_string(i % 13) + " path=/v1/items/" + std::to_string(i) + "\n";
  }
  vector<BenchPrompt> prompts;
  prompts.push_back({"prose", "Explain in about 150 words how a hash map handles collisions.", 400});
  prompts.push_back({"codeEdit",
                     "Here is a Python file:\n\n" + code +
                         "\nRewrite the whole file exactly, but rename load_record to fetch_record everywhere. "
                         "Output only the code.",
                     800});
  prompts.push_back({"longPrompt", lines + "\nSummarize the latency pattern in two sentences.", 200});
  return prompts;
}

string kindKey(const string& kind) {
  if (kind == "prose") return "proseTokS";
  if (kind == "codeEdit") return "codeEditTokS";
  return "longPromptTokS";
}

string kindLabel(const string& kind) {
  if (kind == "prose") return "prose";
  if (kind == "codeEdit") return "code edit";
  return "long prompt";
}

}  // namespace

Json gateSpeed(GateCtx& ctx) {
  const double started = os::nowMs();
  const string& id = ctx.recipe["id"].string();
  const double ratio = ctx.standard["speedMinRatio"].number(0.7);
  const Json& expected = ctx.standard["expectedTokS"];
  Json measured = Json::object();
  Json threshold = Json::object({{"speedMinRatio", ratio}});
  vector<string> failures, slow, notes;
  for (const BenchPrompt& spec : benchPrompts()) {
    vector<double> samples;
    string requestError;
    for (long long run = 0; run < 2; run++) {
      HttpJson res = requestJson(ctx, "POST", "/v1/chat/completions",
                                 Json::object({{"model", id},
                                               {"messages", Json::array({chatMessage("user", spec.prompt)})},
                                               {"max_tokens", static_cast<double>(spec.maxTokens)},
                                               {"cache_prompt", false},
                                               {"stream", false}}),
                                 ctx.longMs);
      double tok = std::numeric_limits<double>::quiet_NaN();
      if (res.status == 200 && res.json.is(Json::Object) && res.json["timings"].is(Json::Object) &&
          res.json["timings"]["predicted_per_second"].is(Json::Number))
        tok = res.json["timings"]["predicted_per_second"].number();
      if (std::isfinite(tok)) samples.push_back(tok);
      else requestError = res.status != 200 ? "HTTP " + std::to_string(res.status) : "no timings.predicted_per_second";
    }
    const bool judged = expected.is(Json::Object) && expected[spec.kind].is(Json::Number);
    if (samples.empty()) {
      measured.set(spec.kind + "Error", requestError.empty() ? "request failed" : requestError);
      if (judged) failures.push_back(kindLabel(spec.kind) + " request failed ("
          + (requestError.empty() ? "no timings" : requestError) + ")");
      else notes.push_back(kindLabel(spec.kind) + " request failed and was not judged");
      continue;
    }
    double sum = 0;
    for (double s : samples) sum += s;
    const double avg = sum / static_cast<double>(samples.size());
    measured.set(kindKey(spec.kind), avg);
    measured.set(spec.kind + "Runs", static_cast<double>(samples.size()));
    if (!judged) {
      notes.push_back(kindLabel(spec.kind) + " " + round1(avg) + " tok/s was recorded and not judged");
      continue;
    }
    const double bar = expected[spec.kind].number() * ratio;
    threshold.set(kindKey(spec.kind), bar);
    if (avg >= bar) notes.push_back(kindLabel(spec.kind) + " " + round1(avg) + " tok/s (bar " + round1(bar) + ")");
    else
      slow.push_back(kindLabel(spec.kind) + " " + round1(avg) + " tok/s is " +
                      std::to_string(static_cast<long long>(std::round((1 - avg / bar) * 100))) + "% below " +
                      round1(bar) + " (" + percent(ratio) + " of " + round1(expected[spec.kind].number()) + ")");
  }
  if (!failures.empty() || (!slow.empty() && ctx.strictSpeed)) {
    string all;
    for (const string& f : failures) all += (all.empty() ? "" : "; ") + f;
    for (const string& s : slow) all += (all.empty() ? "" : "; ") + s;
    return gateDone("speed", "fail", measured, threshold, "Speed failed: " + all + ".", started);
  }
  if (!slow.empty()) {
    string all;
    for (const string& s : slow) all += (all.empty() ? "" : "; ") + s;
    return gateDone("speed", "warn", measured, threshold,
                    "Speed is below target: " + all +
                        ". Other apps running or battery power can slow this, so it is not counted as a failure.",
                    started);
  }
  string recorded;
  for (const string& note : notes) recorded += (recorded.empty() ? "" : "; ") + note;
  if (recorded.empty()) recorded = "no prompt kinds were judged";
  return gateDone("speed", "pass", measured, threshold, "Speed passed: " + recorded + ".", started);
}

namespace {

bool toolCallOk(const Json& body) {
  const Json message = choiceMessage(body);
  if (!message.is(Json::Object) || !message["tool_calls"].is(Json::Array)) return false;
  for (const Json& call : message["tool_calls"].items()) {
    if (!call.is(Json::Object) || !call["function"].is(Json::Object)) continue;
    const Json& fn = call["function"];
    if (fn["name"].string() != "get_weather") continue;
    const Json& args = fn["arguments"];
    const string text = args.is(Json::String) ? args.string() : args.dump();
    if (app::lower(text).find("lisbon") != string::npos) return true;
  }
  return false;
}

Json weatherTool() {
  Json city = Json::object({{"type", "string"}, {"description", "City name"}});
  Json parameters = Json::object({{"type", "object"}});
  parameters.set("properties", Json::object({{"city", city}}));
  parameters.set("required", Json::array({Json("city")}));
  Json function = Json::object({{"name", "get_weather"}, {"description", "Get the current weather for a city."}});
  function.set("parameters", parameters);
  Json tool = Json::object({{"type", "function"}});
  tool.set("function", function);
  return tool;
}

}  // namespace

Json gateQuality(GateCtx& ctx) {
  const double started = os::nowMs();
  const string& id = ctx.recipe["id"].string();
  const Json& quality = ctx.standard["quality"];
  bool hasProjector = false;
  if (ctx.recipe["files"].is(Json::Array)) {
    for (const Json& file : ctx.recipe["files"].items()) {
      if (file["role"].string() == "mmproj") hasProjector = true;
    }
  }
  const bool runVision = quality["vision"].boolean(false) && hasProjector;
  Json measured = Json::object();
  Json threshold = Json::object();
  vector<string> failures;
  long long fixedPassed = 0;
  const Json& fixed = quality["fixedAnswers"];
  const long long fixedCount = fixed.is(Json::Array) ? static_cast<long long>(fixed.items().size()) : 0;
  threshold.set("fixedAnswers", static_cast<double>(fixedCount));
  threshold.set("vision", runVision);
  threshold.set("toolCall", quality["toolCall"].boolean(false));
  if (fixed.is(Json::Array)) {
    for (long long i = 0; i < fixedCount; i++) {
      const Json& item = fixed.items()[static_cast<size_t>(i)];
      threshold.set("expect" + std::to_string(i), item["expectRegex"]);
      string text;
      const HttpJson res = requestJson(ctx, "POST", "/v1/chat/completions",
                                       Json::object({{"model", id},
                                                     {"messages", Json::array({chatMessage("user",
                                                         item["prompt"].string())})},
                                                     {"max_tokens", 2048},
                                                     {"temperature", 0},
                                                     {"stream", false}}),
                                       180000);
      if (res.timedOut || res.status == 0) {
        failures.push_back("fixed answer " + std::to_string(i + 1) + " did not answer (" + res.error + ")");
        measured.set("fixed" + std::to_string(i), "error");
        continue;
      }
      if (res.status != 200) {
        failures.push_back("fixed answer " + std::to_string(i + 1) + " returned HTTP " + std::to_string(res.status));
        measured.set("fixed" + std::to_string(i), "HTTP " + std::to_string(res.status));
        continue;
      }
      text = messageText(choiceMessage(res.json));
      measured.set("fixed" + std::to_string(i), clip(text));
      if (compileExpect(item["expectRegex"].string()).in(text)) fixedPassed++;
      else failures.push_back("fixed answer " + std::to_string(i + 1) + " did not match");
    }
  }
  measured.set("fixedPassed", static_cast<double>(fixedPassed));
  if (runVision) {
    const wstring imagePath =
        os::join(ctx.core->places.repo, L"builder\\assets\\heron-6274.png");
    if (!os::isFile(imagePath)) {
      failures.push_back("the vision image builder/assets/heron-6274.png is missing");
      measured.set("vision", "missing-image");
    } else {
      string png;
      string b64;
      if (os::readFile(imagePath, png, 8 << 20)) {
        b64 = app::base64(png);
      }
      Json imagePart = Json::object({{"type", "image_url"}});
      imagePart.set("image_url", Json::object({{"url", "data:image/png;base64," + b64}}));
      Json textPart =
          Json::object({{"type", "text"}, {"text", "What text is written in this image? Reply with the text only."}});
      Json userMessage = Json::object({{"role", "user"}});
      userMessage.set("content", Json::array({textPart, imagePart}));
      Json visionBody = Json::object(
          {{"model", id}, {"max_tokens", 512}, {"temperature", 0}, {"stream", false}});
      visionBody.set("messages", Json::array({userMessage}));
      const HttpJson res = requestJson(ctx, "POST", "/v1/chat/completions", visionBody, 180000);
      if (res.timedOut || res.status == 0) {
        failures.push_back("vision did not answer (" + res.error + ")");
        measured.set("vision", "fail");
      } else {
        const string text = messageText(choiceMessage(res.json));
        measured.set("visionText", clip(text, 80));
        if (res.status != 200) {
          failures.push_back("vision returned HTTP " + std::to_string(res.status));
          measured.set("vision", "fail");
        } else if (Pattern("(?i)\\bheron\\s*6274\\b").in(text)) {
          measured.set("vision", "pass");
        } else {
          failures.push_back("vision text did not contain HERON 6274");
          measured.set("vision", "fail");
        }
      }
    }
  } else {
    measured.set("vision", "skip");
  }
  if (quality["toolCall"].boolean(false)) {
    const HttpJson res = requestJson(
        ctx, "POST", "/v1/chat/completions",
        Json::object({{"model", id},
                      {"messages", Json::array({chatMessage("user", "What is the weather in Lisbon right now?")})},
                      {"tools", Json::array({weatherTool()})},
                      {"temperature", 0},
                      {"max_tokens", 1024},
                      {"stream", false}}),
        180000);
    if (res.timedOut || res.status == 0) {
      failures.push_back("tool call did not answer (" + res.error + ")");
      measured.set("toolCall", "fail");
    } else if (res.status != 200) {
      failures.push_back("tool call returned HTTP " + std::to_string(res.status));
      measured.set("toolCall", "fail");
    } else if (toolCallOk(res.json)) {
      measured.set("toolCall", "pass");
    } else {
      failures.push_back("get_weather was not called for Lisbon");
      measured.set("toolCall", "fail");
    }
  } else {
    measured.set("toolCall", "skip");
  }
  if (!failures.empty()) {
    string all;
    for (const string& f : failures) all += (all.empty() ? "" : "; ") + f;
    return gateDone("quality", "fail", measured, threshold, "Quality failed: " + all + ".", started);
  }
  const string visionNote = runVision ? "the image text was HERON 6274" : "vision was not required";
  const string toolNote =
      quality["toolCall"].boolean(false) ? "get_weather was called for Lisbon" : "the tool call was not required";
  return gateDone("quality", "pass", measured, threshold,
                  "Quality passed: " + std::to_string(fixedPassed) + " fixed answers matched, " + visionNote +
                      ", and " + toolNote + ".",
                  started);
}

Json gateLongAnswer(GateCtx& ctx) {
  const double started = os::nowMs();
  const string& id = ctx.recipe["id"].string();
  string reason;
  double completionTokens = -1;
  {
    const HttpJson res = requestJson(
        ctx, "POST", "/v1/chat/completions",
        Json::object({{"model", id},
                      {"messages",
                       Json::array({chatMessage("user", "Write a continuous explanation of how a hash map handles "
                                                        "collisions. Keep writing until you are stopped.")})},
                      {"max_tokens", 1500},
                      {"temperature", 0},
                      {"stream", false}}),
        ctx.longMs);
    if (res.timedOut || res.status == 0)
      return gateDone("long-answer", "fail", Json::object(), Json::object({{"maxTokens", 1500}}),
                      "Long answer failed: the completion did not answer (" + res.error + ").", started);
    if (res.status != 200)
      return gateDone("long-answer", "fail", Json::object({{"httpStatus", static_cast<double>(res.status)}}),
                      Json::object({{"maxTokens", 1500}}),
                      "Long answer failed: the completion returned HTTP " + std::to_string(res.status) + ".",
                      started);
    if (res.json["choices"].is(Json::Array) && !res.json["choices"].items().empty() &&
        res.json["choices"].items()[0]["finish_reason"].is(Json::String))
      reason = res.json["choices"].items()[0]["finish_reason"].string();
    if (res.json["usage"].is(Json::Object) && res.json["usage"]["completion_tokens"].is(Json::Number) &&
        std::isfinite(res.json["usage"]["completion_tokens"].number()))
      completionTokens = res.json["usage"]["completion_tokens"].number();
  }
  bool healthOk = false;
  string healthError;
  {
    const HttpJson health = requestJson(ctx, "GET", "/health", {}, ctx.healthMs);
    healthOk = health.status == 200 && health.json.is(Json::Object) && health.json["status"].string() == "ok";
    if (!healthOk) healthError = health.status == 0 ? health.error : "HTTP " + std::to_string(health.status);
  }
  const bool reasonOk = reason == "length" || reason == "stop";
  Json measured = Json::object({{"finishReason", reason.empty() ? "missing" : reason}, {"healthOk", healthOk}});
  if (completionTokens >= 0) measured.set("completionTokens", completionTokens);
  const Json threshold = Json::object({{"finishReason", "length or stop"}, {"health", "ok"}, {"maxTokens", 1500}});
  if (reasonOk && healthOk)
    return gateDone("long-answer", "pass", measured, threshold,
                    "Long answer passed: finish_reason is " + reason + " and /health is ok afterwards.", started);
  if (!reasonOk && !healthOk)
    return gateDone("long-answer", "fail", measured, threshold,
                    "Long answer failed: finish_reason is " + (reason.empty() ? "missing" : reason) +
                        ", and /health did not answer (" + healthError + ").",
                    started);
  if (!reasonOk)
    return gateDone("long-answer", "fail", measured, threshold,
                    "Long answer failed: finish_reason is " + (reason.empty() ? "missing" : reason) + ".", started);
  return gateDone("long-answer", "fail", measured, threshold,
                  "Long answer failed: finish_reason is " + reason + ", then /health did not answer (" + healthError +
                      ").",
                  started);
}

// The copilot gate reads the app database the registration script wrote. Without a SQL engine here it
// checks the database bytes for the registered model id and the router base URL; both are stored as text.
Json gateCopilot(GateCtx& ctx) {
  const double started = os::nowMs();
  const string& id = ctx.recipe["id"].string();
  const string base = ctx.core->settings().routerPort > 0
                          ? "http://127.0.0.1:" + std::to_string(ctx.core->settings().routerPort)
                          : string();
  const string wanted = normUrl(base + "/v1");
  const Json threshold = Json::object({{"modelId", id}, {"baseUrl", wanted}});
  const wstring dbPath = copilotDatabase();
  string db;
  if (!os::readFile(dbPath, db, 64 << 20))
    return gateDone("copilot", "fail", Json::object({{"present", false}}), threshold,
                    "Copilot failed: the Copilot database was not found at " + os::utf8(dbPath) + ".", started);
  string extra;
  const wstring wal = dbPath + L"-wal";
  string walBytes;
  if (os::readFile(wal, walBytes, 64 << 20)) extra = walBytes;
  const string low = app::lower(db + extra);
  const bool hasId = low.find(app::lower(id)) != string::npos;
  const bool hasBase = low.find(wanted) != string::npos;
  if (hasId && hasBase)
    return gateDone("copilot", "pass", Json::object({{"present", true}, {"baseUrl", wanted}}), threshold,
                    "Copilot passed: provider model id " + id + " uses base URL " + wanted + ".", started);
  if (hasId)
    return gateDone("copilot", "fail", Json::object({{"present", true}, {"baseUrl", wanted}}), threshold,
                    "Copilot failed: model id " + id + " is registered, but not with base URL " + wanted + ".",
                    started);
  return gateDone("copilot", "fail", Json::object({{"present", false}}), threshold,
                  "Copilot failed: no provider has model id " + id + ".", started);
}

}  // namespace deploy
}  // namespace core
