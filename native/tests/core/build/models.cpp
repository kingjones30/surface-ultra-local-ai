// Getting a model onto the PC and into the router: a program that ends while it loads, and a stop during both.
#include "build/support.h"

#include "build/agent_tools.h"
#include "build/journal.h"
#include "build/models.h"
#include "build/preset.h"
#include "build/router_tools.h"

using std::string;
using namespace core::deploy;

void testModels() {
  const auto stateWith = [](Json status) {
    return modelState(Json::object({{"data", Json::array({Json::object({{"id", "m"}, {"status", std::move(status)}})})}}), "m");
  };
  check(stateWith(Json::object({{"value", "sleeping"}})) == "loaded", "models: a sleeping one is loaded");
  check(stateWith(Json::object({{"value", "unloaded"}, {"failed", true}, {"exit_code", 1}})) == "failed", "models: failed");
  check(stateWith(Json::object({{"value", "loading"}, {"failed", true}})) == "loading", "models: a new try counts");
  check(stateWith("loaded") == "loaded" && stateWith(Json()).empty(), "models: plain words, and none");

  FakeRouter router;
  std::atomic<int> asked{0};
  std::atomic<bool> crashes{true};
  router.handle = [&](const string&, const string& path, const string&) -> string {
    if (path == "/models/load") {
      asked = 1;
      return httpJson(200, "{\"success\":true}");
    }
    if (path != "/models") return httpJson(404, "{}");
    const char* status = !asked ? "{\"value\":\"unloaded\"}" : asked++ < 3 || !crashes ? "{\"value\":\"loading\"}"
        : "{\"value\":\"unloaded\",\"failed\":true,\"exit_code\":-7}";
    return httpJson(200, string("{\"data\":[{\"id\":\"test-recipe\",\"status\":") + status + "}]}");
  };
  check(router.start(), "models: router starts");
  const Fixture f = makeFixture(L"models", router.port);
  core::Core core = makeCore(f);
  double began = os::nowMs();
  ModelLoad ran = loadModelTool(core, "test-recipe", {});
  check(!ran.ok && ran.state == "failed" && ran.detail == "The model's program ended with code -7.", "models: " + ran.detail);
  check(os::nowMs() - began < 5000, "models: a crash is noticed at once");
  put(os::join(f.repo, L"logs\\local-models.log"), "1.0 I srv load: spawning\n2.0 E test-recipe: error: out of memory\n");
  asked = 0;
  ran = loadModelTool(core, "test-recipe", {});
  check(ran.detail.find("out of memory") != string::npos, "models: the reason comes from the log: " + ran.detail);
  crashes = false;
  asked = 0;
  began = os::nowMs();
  ran = loadModelTool(core, "test-recipe", [&] { return os::nowMs() - began > 600; });
  check(!ran.ok && os::nowMs() - began < 5000, "models: a stop ends the wait");
  router.finish();

  // A download that never ends, until it is paused.
  std::atomic<bool> paused{false}, elsewhere{false};
  core.on("models:pause", [&](const core::Args&) {
    paused = true;
    return Json::object({{"ok", true}});
  });
  core.on("models:download", [&](const core::Args&) {
    if (elsewhere.exchange(false)) return Json::object({{"ok", false}, {"error", "already"}});
    if (paused) return Json::object({{"ok", true}});
    while (!paused) Sleep(20);
    return Json::object({{"ok", false}, {"error", "paused"}});
  });
  began = os::nowMs();
  const string why = downloadModel(core, "test-recipe", [&] { return os::nowMs() - began > 400; });
  check(why == "it was stopped" && paused && os::nowMs() - began < 5000, "models: a stop ends a download: " + why);
  elsewhere = true;
  check(downloadModel(core, "test-recipe", {}).empty(), "models: a download of the Models page is waited for");
  const string told = runToolCall(core, "register_copilot", Json::object({{"recipe", "test-recipe"}}), {.registerCopilot = false}).text;
  check(told.find("leaves GitHub Copilot as it is") != string::npos, "models: Copilot stays as it is when it has to");

  // A builder can undo what its own build changed, and nothing before that.
  setPresetValue(core, "test-recipe", "ubatch-size", 1024);
  ToolUse use{.onRouter = true, .floor = journalHead(readJournal(core))};
  setPresetValue(core, "test-recipe", "ubatch-size", 512);
  const string undone = runToolCall(core, "rollback", Json::object(), use).text;
  check(getPreset(core, "test-recipe")["overrides"]["ubatch-size"].integer() == 1024, "models: earlier builds stay: " + undone);
  check(runToolCall(core, "stop_router", Json::object(), use).text.find("serves the model") != string::npos,
        "models: a model does not stop the router that serves it");
}
