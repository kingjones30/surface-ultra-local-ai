#include "build/models.h"

#include <algorithm>
#include <condition_variable>
#include <mutex>
#include <thread>

#include "dashboard_rules.h"
#include "logic.h"

using std::string;

namespace core {
namespace deploy {

string downloadModel(Core& core, const string& id, const std::function<bool()>& stop) {
  const auto stopped = [&] { return stop && stop(); };
  std::mutex m;
  std::condition_variable_any wake;
  // The download itself does not know the build, so somebody has to watch both.
  const std::jthread watch([&](std::stop_token over) {
    std::unique_lock lock(m);
    while (!wake.wait_for(lock, over, std::chrono::milliseconds(200), [&] { return over.stop_requested(); })) {
      if (!stopped()) continue;
      const Json recipe = core.recipe(id);
      for (const Json& file : recipe["files"].items()) core.ask("models:pause", {Json(id), file["saveAs"]});
    }
  });
  for (;;) {
    if (stopped()) return "it was stopped";
    const Json answer = core.ask("models:download", {Json(id)});
    if (answer["ok"].boolean()) return {};
    const string why = answer["error"].string("the download failed");
    if (stopped()) return "it was stopped";
    if (why != "already") return why;
    os::Cancel().sleep(500);  // the Models page is fetching it, too
  }
}

namespace {

const Json& statusOf(const Json& body, const string& id) {
  for (const Json& row : body["data"].items()) {
    if (row["id"].string() == id) return row["status"];
  }
  static const Json none;
  return none;
}

}  // namespace

string modelState(const Json& body, const string& id) {
  const Json& status = statusOf(body, id);
  if (!status) return {};
  const string& word = status.is(Json::String) ? status.string() : status["value"].string();
  if (word == "sleeping") return "loaded";
  return status["failed"].boolean() && word != "loaded" && word != "loading" ? "failed" : word;
}

Loading loadModel(GateCtx& ctx, const string& id, double timeoutSec) {
  const double started = os::nowMs(), deadline = started + timeoutSec * 1000;
  const auto done = [&](const string& state, const string& why = {}) {
    return Loading{state, why, (os::nowMs() - started) / 1000};
  };
  const auto look = [&] { return requestJson(ctx, "GET", "/models", {}, ctx.modelsMs); };
  const HttpJson first = look();
  const string before = modelState(first.json, id);
  if (before == "loaded") return done(before);
  const string missing = "The router has no model named '" + id
      + "'. Start the router again so it reads its list again, then load the model.";
  if (first.status == 200 && before.empty()) return done({}, missing);
  const HttpJson asked = requestJson(ctx, "POST", "/models/load", Json::object({{"model", id}}),
      static_cast<int>(std::clamp(deadline - os::nowMs(), 1000., 30000.)));
  if (asked.status == 404) return done({}, missing);
  if (!asked.status && !asked.timedOut) return done(before, "The router does not answer. " + asked.error);
  string state;
  for (long long told = 0;;) {
    const HttpJson now = look();
    if (now.status == 200) state = modelState(now.json, id);
    if (state == "loaded") return done(state);
    const double seconds = (os::nowMs() - started) / 1000;
    // What the router says about an earlier try is not believed in the first seconds.
    if (state == "failed" && (before != "failed" || seconds > 4)) {
      string why = app::redact(dashboard_rules::lastRouterLogError(ctx.core->routerLog(), id));
      const Json& code = statusOf(now.json, id)["exit_code"];
      if (why.empty() && code) why = "The model's program ended with code " + std::to_string(code.integer()) + ".";
      return done(state, why);
    }
    if (os::nowMs() >= deadline)
      return done(state, "It was not loaded within " + round1(timeoutSec) + " s.");
    if (stoppedEarly(ctx)) return done(state, "It was stopped.");
    if (ctx.onGate && static_cast<long long>(seconds) > told) {
      told = static_cast<long long>(seconds);
      ctx.onGate(Json::object({{"id", "load"}, {"status", "start"}, {"index", static_cast<double>(ctx.gateIndex)},
          {"total", static_cast<double>(ctx.gateTotal)}, {"detail", "Loading " + std::to_string(told) + " s"},
          {"elapsedSec", static_cast<double>(told)}}));
    }
    sleepPoll(ctx);
  }
}

}  // namespace deploy
}  // namespace core
