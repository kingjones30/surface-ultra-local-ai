// The calls the page makes.
#include "build/support.h"
#include "copilot_signin_rules.h"

using std::string;
using std::vector;
using std::wstring;

void testBuildCalls() { 
   using namespace core::deploy;
  Fixture f = makeFixture(L"calls", 9961);
  core::Core core = makeCore(f);
  core::deploy::addBuild(core);
  struct Pushed {
    std::mutex mutex;
    vector<std::pair<string, Json>> items;
  };
  Pushed pushed;
  core.pushed = [&](const string& channel, const Json& value) {
    std::lock_guard lock(pushed.mutex);
    pushed.items.emplace_back(channel, value);
  };
  const Json snapshot = core.ask("build:snapshot", {});
  check(!snapshot["running"].boolean() && !snapshot["started"].boolean() && snapshot["seq"].integer() == 0,
        "calls: idle snapshot");
  // Wrong types and unknown names are refused with the page's words.
  check(core.ask("build:start", {Json("x")})["error"].string() == "Pick a recipe from the catalog.",
        "calls: string body refused");
  check(core.ask("build:start", {Json::array({Json("x")})})["error"].string() == "Pick a recipe from the catalog.",
        "calls: array recipe refused");
  check(core.ask("build:start", {Json::object({{"recipe", "nope"}, {"script", true}, {"timeBudgetMin", 90}})})["error"]
                .string() == "Pick a recipe from the catalog.",
        "calls: unknown recipe refused");
  check(core.ask("build:start", {Json::object({{"recipe", "test-recipe"},
                                               {"script", true},
                                               {"model", "gpt-5.6-sol"},
                                               {"timeBudgetMin", 90}})})["error"]
                .string() == "A script deploy uses no model. Pick Script or a model, not both.",
        "calls: model with script refused");
  check(core.ask("build:start", {Json::object({{"recipe", "test-recipe"}, {"timeBudgetMin", 90}})})["error"].string() ==
            "Pick a Copilot model.",
        "calls: model build refused");
  check(core.ask("build:start", {Json::object({{"recipe", "test-recipe"},
                                               {"script", true},
                                               {"timeBudgetMin", "90m"}})})["error"]
                .string() == "Time budget must be a whole number of minutes, 0 or more.",
        "calls: bad budget refused");
  check(core.ask("build:start", {Json::object({{"recipe", "test-recipe"},
                                               {"script", true},
                                               {"timeBudgetMin", -1}})})["error"]
                .string() == "Time budget must be a whole number of minutes, 0 or more.",
        "calls: negative budget refused");
  // What would only show after minutes of measuring is said before anything starts.
  const wstring token = os::env(L"COPILOT_GITHUB_TOKEN");
  SetEnvironmentVariableW(L"COPILOT_GITHUB_TOKEN", nullptr);
  const Json signIn = core.ask("build:start", {Json::object({{"recipe", "test-recipe"},
                                                             {"model", "gpt-5.6-sol"},
                                                             {"timeBudgetMin", 90}})});
  check(!signIn["ok"].boolean() && signIn["needsSignIn"].boolean(), "calls: GitHub's model needs the sign-in");
  if (!token.empty()) SetEnvironmentVariableW(L"COPILOT_GITHUB_TOKEN", token.c_str());
  bool blocks = true;
  core.on("engine:smart-app-control", [&](const core::Args&) { return Json::object({{"blocked", blocks}}); });
  const Json blocked = core.ask("build:start", {Json::object({{"recipe", "test-recipe"},
                                                              {"script", true},
                                                              {"timeBudgetMin", 90}})});
  check(!blocked["ok"].boolean() && blocked["smartAppControl"].boolean(), "calls: an engine that Windows blocks");
  blocks = false;
  check(core.ask("build:snapshot", {})["seq"].integer() == 0, "calls: neither began a build");
  // A script dry run finishes on its own with the page's events.
  check(core.ask("build:start", {Json::object({{"recipe", "test-recipe"},
                                               {"script", true},
                                               {"dryRun", true},
                                               {"timeBudgetMin", 90}})})["ok"]
                .boolean(),
        "calls: dry start accepted");
  Json running = core.ask("build:snapshot", {});
  for (int i = 0; i < 200 && running["running"].boolean(); i++) {
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    running = core.ask("build:snapshot", {});
  }
  check(!running["running"].boolean() && running["dryRun"].boolean(), "calls: dry run finishes");
  bool dryStep = false, done = false;
  for (const Json& event : running["events"].items()) {
    if (event["type"].string() == "step" && event["step"].string() == "dry-run") dryStep = true;
    if (event["type"].string() == "done") done = true;
  }
  check(dryStep && done, "calls: dry events in snapshot");
  check(running["exitCode"].integer() == 1, "calls: dry exit code");
  bool streamed = false;
  {
    std::lock_guard lock(pushed.mutex);
    for (const auto& [channel, value] : pushed.items) {
      if (channel == "build-stream" && value["kind"].string() == "exit") streamed = true;
    }
  }
  check(streamed, "calls: exit streamed");
  check(core.ask("build:reset", {})["ok"].boolean(), "calls: reset works");
  check(core.ask("build:stop", {})["ok"].boolean(), "calls: stop works");
  // Reports list newest first; paths and broken files read as nothing.
  put(os::join(f.repo, L"builder\\state\\reports\\test-recipe-2026-01-02T00-00-00-000Z.json"),
      "{\"recipe\":\"test-recipe\",\"startedAt\":\"2026-01-02T00:00:00.000Z\","
      "\"finishedAt\":\"2026-01-02T00:00:00.000Z\",\"pass\":true,\"gates\":[]}");
  put(os::join(f.repo, L"builder\\state\\reports\\notes.txt"), "no");
  put(os::join(f.repo, L"builder\\state\\reports\\broken.json"), "{");
  const Json reports = core.ask("build:reports", {});
  check(reports.items().size() == 1 && reports.items()[0]["pass"].boolean(), "calls: reports listed");
  const Json report =
      core.ask("build:report", {Json("test-recipe-2026-01-02T00-00-00-000Z.json")});
  check(report["recipe"].string() == "test-recipe", "calls: report read");
  check(core.ask("build:report", {Json("../secret.json")}).is(Json::Null), "calls: dot-dot report refused");
  check(core.ask("build:report", {Json("notes.txt")}).is(Json::Null), "calls: txt report refused");
  check(core.ask("build:report", {Json("missing.json")}).is(Json::Null), "calls: missing report null");
  check(core.ask("build:report", {Json("broken.json")}).is(Json::Null), "calls: broken report null");
  check(core.ask("build:report", {Json(7)}).is(Json::Null), "calls: number report null");
}

// The deployRequest shapes: script, local-builder and Copilot bodies carry the words build:start checks.
void testAppCalls() {
  using namespace core::deploy;
  Fixture f = makeFixture(L"app-calls", 9961);
  core::Core core = makeCore(f);
  core::deploy::addBuild(core);
  check(core.ask("build:start", {Json::object({{"recipe", "test-recipe"},
                                               {"script", true},
                                               {"builderModel", "test-recipe"},
                                               {"timeBudgetMin", 90}})})["error"]
                .string() == "A script deploy uses no model. Pick Script or a model, not both.",
        "calls: script with builderModel refused");
  check(core.ask("build:start", {Json::object({{"recipe", "test-recipe"},
                                               {"builderModel", "no-such-model"},
                                               {"builderMode", "auto"},
                                               {"maxAttempts", 5},
                                               {"timeBudgetMin", 90}})})["error"]
                .string() == "Pick a builder model from the list.",
        "calls: unknown builder model refused");
  check(core.ask("build:start", {Json::object({{"recipe", "test-recipe"},
                                               {"builderModel", "test-recipe"},
                                               {"builderMode", "turbo"},
                                               {"maxAttempts", 5},
                                               {"timeBudgetMin", 90}})})["error"]
                .string() == "Pick a builder mode: agent, guided or auto.",
        "calls: bad builder mode refused");
  check(core.ask("build:start", {Json::object({{"recipe", "test-recipe"},
                                               {"builderModel", "test-recipe"},
                                               {"builderMode", "auto"},
                                               {"maxAttempts", "5x"},
                                               {"timeBudgetMin", 90}})})["error"]
                .string() == "Attempts must be a whole number, 0 or more.",
        "calls: bad attempts refused");
  check(core.ask("build:start", {Json::object({{"recipe", "test-recipe"},
                                               {"builderModel", "test-recipe"},
                                               {"builderMode", "auto"},
                                               {"maxAttempts", -1},
                                               {"timeBudgetMin", 90}})})["error"]
                .string() == "Attempts must be a whole number, 0 or more.",
        "calls: negative attempts refused");
  check(core.ask("build:start", {Json::object({{"recipe", "test-recipe"},
                                               {"model", ""},
                                               {"maxAttempts", 5},
                                               {"timeBudgetMin", 90}})})["error"]
                .string() == "Pick a Copilot model.",
        "calls: blank copilot model refused");
  check(core.ask("build:start", {Json::object({{"recipe", "test-recipe"},
                                               {"model", "has spaces"},
                                               {"maxAttempts", 5},
                                               {"timeBudgetMin", 90}})})["error"]
                .string() == "Pick a Copilot model.",
        "calls: spaced copilot model refused");
  check(core.ask("build:start", {Json::object({{"recipe", "test-recipe"},
                                               {"builderModel", "test-recipe"},
                                               {"builderMode", "agent"},
                                               {"maxAttempts", 5},
                                               {"timeBudgetMin", 1.5}})})["error"]
                .string() == "Time budget must be a whole number of minutes, 0 or more.",
        "calls: fractional budget refused");
  check(core.ask("build:start", {Json::object({{"recipe", "test-recipe"},
                                               {"script", true},
                                               {"dryRun", true},
                                               {"timeBudgetMin", 90}})})["ok"]
                .boolean(),
        "calls: script dry start accepted");
  Json running = core.ask("build:snapshot", {});
  for (int i = 0; i < 200 && running["running"].boolean(); i++) {
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
    running = core.ask("build:snapshot", {});
  }
  check(!running["running"].boolean() && running["started"].boolean() &&
            running["dryRun"].boolean(),
        "calls: dry snapshot shows finished dry run");
  check(core.ask("build:reset", {})["ok"].boolean(), "calls: reset accepted");
  Json idle = core.ask("build:snapshot", {});
  check(!idle["started"].boolean() && !idle["dryRun"].boolean() &&
            idle["events"].items().empty() && idle["log"].items().empty(),
        "calls: reset returns snapshot to idle");
  check(core.ask("build:stop", {})["ok"].boolean(), "calls: stop idle accepted");
}

// The build the page shows is kept in a file: after a normal end, after a stop and after the app was closed in it.
void testSession() {
  using namespace core::deploy;
  Fixture f = makeFixture(L"session", 9961);
  core::Core core = makeCore(f);
  const Json step = Json::object({{"type", "step"}, {"at", "2026-12-30T10:00:00.000Z"}, {"step", "check_pc"}, {"status", "ok"}});
  const auto progress = [](double done) {
    return Json::object({{"type", "progress"}, {"at", "2026-12-30T10:00:00.000Z"}, {"progress", Json::object({{"scope", "download"},
        {"label", "x"}, {"done", done}, {"total", 10}, {"state", "running"}})}});
  };
  {
    Session session(core);
    session.stop();
    check(!session.snapshot()["started"].boolean() && !session.cancel().wanted(), "session: nothing to stop");
    check(session.begin("Tester", false) && !session.begin("Tester", false), "session: one at a time");
    session.event(step);
    for (int i = 1; i <= 9; i++) session.event(progress(i));
    session.log("token=abcdefghijkl " + string(2000, 'x'));
    for (int i = 0; i < 500; i++) session.log("line");
    const Json now = session.snapshot();
    check(now["events"].items().size() == 2 && now["events"].items()[1]["progress"]["done"].number() == 9,
          "session: only the newest progress is kept");
    check(now["log"].items().size() == 400, "session: the log has a limit");
    check(!session.reset(), "session: a running one is not forgotten");
  }
  core.tracked.end("build");
  {
    Session session(core);  // as after a crash: the file still says that it runs
    const Json now = session.snapshot();
    check(!now["running"].boolean() && now["started"].boolean() && now["exitCode"].is(Json::Null), "session: closed in the middle");
    check(now["error"].string().find("was closed while") != string::npos, "session: and it says so");
    check(now["events"].items().size() == 1, "session: with what had happened by then");
    check(session.begin("Tester", false), "session: another one starts");
    session.log("Application Control policy has blocked this file");
    session.end(false, "It broke.");
  }
  {
    Session session(core);
    const Json now = session.snapshot();
    check(now["exitCode"].integer(0) == 1 && now["error"].string() == "It broke." && now["smartAppControl"].boolean(),
          "session: a failed one is still there");
    check(session.begin("Tester", false), "session: a third one");
    session.stop();
    check(session.cancel().wanted() && session.snapshot()["stopped"].boolean(), "session: stopping");
    session.end(true, "");
    check(session.snapshot()["exitCode"].integer(0) == 1, "session: a stopped one did not pass");
  }
  {
    Session session(core);
    check(session.snapshot()["stopped"].boolean() && session.snapshot()["error"].is(Json::Null), "session: a stopped one is still there");
    check(session.reset() && !session.snapshot()["started"].boolean(), "session: forgotten");
  }
  check(!Session(core).snapshot()["started"].boolean(), "session: also on the disk");
  put(os::join(f.data, L"build-session.json"), "{\"started\":true,\"events\":[7,{\"type\":\"step\"}],\"log\":[7,\"a\"]}");
  const Json odd = Session(core).snapshot();
  check(odd["events"].items().empty() && odd["log"].items().size() == 1, "session: a damaged file does no harm");

  const vector<string> models = copilot_signin_rules::parseCopilotModels("  `theme`: x\n    - \"dark\"\n  `model`: AI model\n    - \"gpt-6\"\n    - \"a b\"\n"
      "    - \"gpt-6\"\n    - \"claude-x.5\"\n\n    - \"late\"\n");
  check(models == vector<string>{"gpt-6", "claude-x.5"}, "copilot: the models in its help");
}
