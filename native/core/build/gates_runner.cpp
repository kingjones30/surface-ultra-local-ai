// The gate order, the standards file, and the runner that measures them in turn.
#include "build/preset.h"
#include "build/gates_runner.h"

#include <map>
#include <string>
#include <vector>

#include "build/gates_common.h"
#include "build/journal.h"
#include "build/gates_fast.h"
#include "build/gates_model.h"
#include "core.h"
#include "logic.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {
namespace deploy {

// ---- standards

namespace {

const vector<string>& gateOrder() {
  static const vector<string> order = {"files", "router", "load", "chat", "prompt-cache",
                                       "speed", "quality", "long-answer", "copilot"};
  return order;
}

const vector<string>& speedKinds() {
  static const vector<string> kinds = {"prose", "codeEdit", "longPrompt"};
  return kinds;
}

bool isGate(const string& id) {
  const vector<string>& order = gateOrder();
  return std::find(order.begin(), order.end(), id) != order.end();
}

Json readJsonFile(const wstring& file, const string& label) {
  string raw;
  if (!os::readFile(file, raw, 1 << 20)) fail(label + " could not be read.");
  if (raw.substr(0, 3) == "\xEF\xBB\xBF") raw = raw.substr(3);
  Json value;
  if (!Json::parse(raw, value)) fail(label + " is not valid JSON.");
  return value;
}

double needNumber(const Json& value, const string& label) {
  if (!value.is(Json::Number) || !std::isfinite(value.number()))
    fail("Standard field " + label + " must be a finite number.");
  return value.number();
}

Json needSpeedKinds(const Json& value, const string& label) {
  Json out = Json::object();
  if (value && !value.is(Json::Object)) fail("Standard field " + label + " must be an object.");
  if (value.is(Json::Object)) {
    for (const auto& [key, item] : value.members()) {
      if (std::find(speedKinds().begin(), speedKinds().end(), key) == speedKinds().end())
        fail("Standard field " + label + "." + key + " is not a speed kind.");
      out.set(key, needNumber(item, label + "." + key));
    }
  }
  return out;
}

Json asStandard(const Json& value, const string& label) {
  if (!value.is(Json::Object)) fail(label + " must be a JSON object.");
  const Json& quality = value["quality"].is(Json::Object) ? value["quality"] : Json();
  if (!quality["fixedAnswers"].is(Json::Array) || quality["fixedAnswers"].items().empty())
    fail("Standard field quality.fixedAnswers must be a non-empty list.");
  long long index = 0;
  for (const Json& item : quality["fixedAnswers"].items()) {
    if (!item.is(Json::Object) || !item["prompt"].is(Json::String) || !item["expectRegex"].is(Json::String))
      fail("Standard field quality.fixedAnswers[" + std::to_string(index)
          + "] must have prompt and expectRegex strings.");
    compileExpect(item["expectRegex"].string());
    index++;
  }
  if (!value["gates"].is(Json::Array) || value["gates"].items().empty())
    fail("Standard field gates must be a non-empty list.");
  Json gates = Json::array();
  for (const Json& id : value["gates"].items()) {
    if (!id.is(Json::String) || !isGate(id.string()))
      fail("Unknown gate '" + (id.is(Json::String) ? id.string() : string()) + "' in standards.");
    gates.push(id);
  }
  return Json::object({{"promptCacheReuseMin", needNumber(value["promptCacheReuseMin"], "promptCacheReuseMin")},
                       {"speedMinRatio", needNumber(value["speedMinRatio"], "speedMinRatio")},
                       {"loadTimeoutSec", needNumber(value["loadTimeoutSec"], "loadTimeoutSec")},
                       {"expectedTokS", needSpeedKinds(value["expectedTokS"], "expectedTokS")},
                       {"quality",
                        Json::object({{"fixedAnswers", quality["fixedAnswers"]},
                                      {"vision", quality["vision"].boolean(false)},
                                      {"toolCall", quality["toolCall"].boolean(false)}})},
                       {"gates", gates}});
}

}  // namespace

Json loadStandard(const Core& core, const string& recipe) {
  const wstring dir = os::join(core.places.repo, L"standards");
  const wstring basePath = os::join(dir, L"default.json");
  if (!os::isFile(basePath)) fail("Standard not found: " + os::utf8(basePath));
  const Json base = readJsonFile(basePath, "standards/default.json");
  const wstring recipesDir = os::join(dir, L"recipes");
  if (unsafeFilePath(recipe) || recipe.find("..") != string::npos || recipe.find('/') != string::npos ||
      recipe.find('\\') != string::npos)
    fail("Invalid recipe id '" + recipe + "'.");
  const wstring recipePath = os::join(recipesDir, os::wide(recipe) + L".json");
  if (!os::isFile(recipePath)) return asStandard(base, "standards/default.json");
  const Json over = readJsonFile(recipePath, "standards/recipes/" + recipe + ".json");
  if (!base.is(Json::Object) || !over.is(Json::Object)) fail("Standards files must be JSON objects.");
  const Json& baseQuality = base["quality"].is(Json::Object) ? base["quality"] : Json();
  const Json& overQuality = over["quality"].is(Json::Object) ? over["quality"] : Json();
  Json mergedExpected = needSpeedKinds(base["expectedTokS"], "expectedTokS");
  if (over["expectedTokS"].is(Json::Object)) {
    const Json extra = needSpeedKinds(over["expectedTokS"], "expectedTokS");
    for (const auto& [key, item] : extra.members()) mergedExpected.set(key, item);
  }
  Json merged = Json::object(
      {{"promptCacheReuseMin", over["promptCacheReuseMin"] ? over["promptCacheReuseMin"] : base["promptCacheReuseMin"]},
       {"speedMinRatio", over["speedMinRatio"] ? over["speedMinRatio"] : base["speedMinRatio"]},
       {"loadTimeoutSec", over["loadTimeoutSec"] ? over["loadTimeoutSec"] : base["loadTimeoutSec"]},
       {"expectedTokS", mergedExpected},
       {"quality",
        Json::object({{"fixedAnswers", overQuality["fixedAnswers"] ? overQuality["fixedAnswers"]
            : baseQuality["fixedAnswers"]},
                      {"vision", overQuality["vision"] ? overQuality["vision"] : baseQuality["vision"]},
                      {"toolCall", overQuality["toolCall"] ? overQuality["toolCall"] : baseQuality["toolCall"]}})},
       {"gates", over["gates"] ? over["gates"] : base["gates"]}});
  return asStandard(merged, "standards/recipes/" + recipe + ".json");
}

vector<string> gatesBeforeCopilot(const Json& standard) {
  vector<string> out;
  if (standard["gates"].is(Json::Array)) {
    for (const Json& id : standard["gates"].items()) {
      if (id.string() != "copilot") out.push_back(id.string());
    }
  }
  return out;
}

namespace {

Json runOne(GateCtx& ctx, const string& id) {
  if (id == "files") return gateFiles(ctx);
  if (id == "router") return gateRouter(ctx);
  if (id == "load") return gateLoad(ctx);
  if (id == "chat") return gateChat(ctx);
  if (id == "prompt-cache") return gatePromptCache(ctx);
  if (id == "speed") return gateSpeed(ctx);
  if (id == "quality") return gateQuality(ctx);
  if (id == "long-answer") return gateLongAnswer(ctx);
  if (id == "copilot") return gateCopilot(ctx);
  fail("Unknown gate '" + id + "'.");
  return {};
}

}  // namespace

Json runGateSet(GateCtx& ctx, const vector<string>& ids) {
  for (const string& id : ids) {
    if (!isGate(id)) fail("Unknown gate '" + id + "'.");
  }
  const string& recipe = ctx.recipe["id"].string();
  const double startedAt = os::nowMs();
  const long long total = static_cast<long long>(ids.size());
  Json results = Json::array();
  std::map<string, string> status;
  string stopBecause;
  for (long long index = 0; index < total; index++) {
    const string& id = ids[static_cast<size_t>(index)];
    ctx.gateIndex = static_cast<int>(index);
    ctx.gateTotal = static_cast<int>(total);
    if (!stopBecause.empty()) {
      const Json skipped = gateDone(id, "skip", Json::object(), Json::object(),
                                    "Not tested: " + stopBecause + ".", os::nowMs());
      results.push(skipped);
      status[id] = "skip";
      if (ctx.onGate)
        ctx.onGate(Json::object({{"id", id},
                                 {"status", "skip"},
                                 {"index", static_cast<double>(index)},
                                 {"total", static_cast<double>(total)},
                                 {"durationMs", skipped["durationMs"]},
                                 {"detail", skipped["detail"]}}));
      continue;
    }
    // A model that does not load can answer nothing, so the checks after it would only repeat that.
    const bool noModel = status.count("load") && status["load"] != "pass";
    const string need = id == "load" ? "router" : id == "speed" || noModel ? "load" : "";
    if (!need.empty() && status[need] != "pass") {
      stopBecause = need == "load" ? "the model did not load" : "the router does not answer";
      const Json skipped = gateDone(id, "skip", Json::object(), Json::object(),
                                    "Not tested: " + stopBecause + ".", os::nowMs());
      results.push(skipped);
      status[id] = "skip";
      if (ctx.onGate)
        ctx.onGate(Json::object({{"id", id},
                                 {"status", "skip"},
                                 {"index", static_cast<double>(index)},
                                 {"total", static_cast<double>(total)},
                                 {"durationMs", skipped["durationMs"]},
                                 {"detail", skipped["detail"]}}));
      continue;
    }
    if (ctx.onGate)
      ctx.onGate(Json::object({{"id", id},
                               {"status", "start"},
                               {"index", static_cast<double>(index)},
                               {"total", static_cast<double>(total)}}));
    Json result;
    try {
      result = runOne(ctx, id);
    } catch (const std::exception& e) {
      result = gateDone(id, "fail", Json::object(), Json::object(),
                        "Failed: " + string(e.what()) + ".", os::nowMs());
    }
    status[id] = result["status"].string();
    if (status[id] == "fail" && id != "files" && id != "copilot") {
      if (const string note = changedNote(*ctx.core, recipe); !note.empty())
        result.set("detail", result["detail"].string() + " " + note);
    }
    results.push(result);
    if (ctx.onGate)
      ctx.onGate(Json::object({{"id", id},
                               {"status", result["status"]},
                               {"index", static_cast<double>(index)},
                               {"total", static_cast<double>(total)},
                               {"durationMs", result["durationMs"]},
                               {"detail", result["detail"]}}));
  }
  bool pass = total > 0;
  for (const Json& gate : results.items()) {
    const string& s = gate["status"].string();
    if (s != "pass" && s != "warn") pass = false;
  }
  const Json report = Json::object({{"recipe", recipe},
                                    {"startedAt", os::isoTime(startedAt)},
                                    {"finishedAt", app::nowIso()},
                                    {"gates", results},
                                    {"pass", pass}});
  string summary;
  for (const Json& gate : results.items()) summary += (summary.empty() ? "" : " ") + gate["id"].string() + "="
      + gate["status"].string();
  const string line = os::isoTime(os::nowMs()) + " " + recipe + " " + (pass ? "PASS" : "FAIL") + " " + summary + "\n";
  string existing;
  const wstring logFile = os::join(stateDir(*ctx.core), L"builder.log");
  if (os::readFile(logFile, existing, 4 << 20)) os::writeFile(logFile, existing + line);
  else os::writeFile(logFile, line);
  return report;
}

Json runGates(GateCtx& ctx) {
  vector<string> ids;
  if (ctx.standard["gates"].is(Json::Array)) {
    for (const Json& id : ctx.standard["gates"].items()) ids.push_back(id.string());
  }
  return runGateSet(ctx, ids);
}

}  // namespace deploy
}  // namespace core
