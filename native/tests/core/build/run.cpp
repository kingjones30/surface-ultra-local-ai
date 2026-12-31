// The script deploy through the loop.
#include "build/support.h"

using std::string;
using std::vector;
using std::wstring;

static Json fakeGates(bool pass, const string& id = "chat") {
  return Json::object({{"recipe", "test-recipe"},
                       {"startedAt", "2026-01-02T00:00:00.000Z"},
                       {"finishedAt", "2026-01-02T00:00:01.000Z"},
                       {"gates",
                        Json::array({Json::object({{"id", id},
                                                   {"status", pass ? "pass" : "fail"},
                                                   {"measured", Json::object()},
                                                   {"threshold", Json::object()},
                                                   {"detail", pass ? "ok" : "broken"},
                                                   {"durationMs", 1}})})},
                       {"pass", pass}});
}

struct FixRepairer : core::deploy::Repairer {
  bool repair(Json& report, string& summary) override {
    if (report["gates"].is(Json::Array)) {
      Json gates = Json::array();
      for (const Json& gate : report["gates"].items()) {
        Json fixed = gate;
        fixed.set("status", "pass");
        gates.push(fixed);
      }
      report.set("gates", gates);
    }
    report.set("pass", true);
    summary = "fixed by test";
    return true;
  }
};

void testDeploy() { 
   using namespace core::deploy;
  const string scriptSummary =
      "A script deploy stops at the first failed check. Deploy again with a model on this PC or with Copilot to "
      "have it repaired.";
  auto run = [](const wchar_t* name, DeployCalls& calls, DeployOptions options, FixRepairer* fix = nullptr) {
    Fixture f = makeFixture(name, 9961);
    core::Core core = makeCore(f);
    DeployDeps deps;
    deps.checkPc = [] { return Json::object({{"arm64", true}}); };
    deps.filesPresent = [&](const string&) { return calls.present; };
    deps.downloadRecipe = [&](const string&) {
      calls.order.push_back("download");
      return ToolResult{calls.downloadOk, calls.downloadDetail, {}};
    };
    deps.startRouter = [&] {
      calls.order.push_back("startRouter");
      return ToolResult{calls.routerOk, "router up", "http://127.0.0.1:9961"};
    };
    deps.registerCopilot = [&](const string&) {
      calls.order.push_back("register");
      return ToolResult{calls.registerOk, calls.registerOk ? "registered" : "copilot closed", {}};
    };
    deps.runGates = [&](const string&, const vector<string>& gates) {
      calls.order.push_back(gates.size() == 1 && gates[0] == "copilot" ? "gates:copilot" : "gates:main");
      return gates.size() == 1 && gates[0] == "copilot" ? calls.copilotGates : calls.mainGates;
    };
    deps.rollback = [&] {
      calls.rollbacks++;
      return 0;
    };
    struct Rec {
      vector<Json> events;
      vector<string> log;
    };
    Rec rec;
    DeploySink sink;
    sink.emit = [&](const Json& event) { rec.events.push_back(event); };
    sink.log = [&](const string& line) { rec.log.push_back(line); };
    if (calls.stopped) sink.cancel.now();
    Deploy deploy(core, options, sink, deps);
    if (fix) deploy.setRepairer(fix);
    const DeployOutcome done = deploy.run();
    return std::make_tuple(done, rec.events, rec.log, f);
  };
  // The documented order, no agent anywhere: the report lists every measured gate.
  {
    DeployCalls calls;
    calls.mainGates = fakeGates(true, "chat");
    calls.copilotGates = fakeGates(true, "copilot");
    DeployOptions options{"test-recipe", 90, true, false};
    const auto [done, events, log, fixture] = run(L"deploy-pass", calls, options);
    (void)fixture;
    check(done.pass && done.summary.find("Gates passed for test-recipe. Report: ") == 0, "deploy: pass summary");
    check(calls.order == vector<string>({"download", "startRouter", "gates:main", "register", "gates:copilot"}),
          "deploy: order");
    check(done.report["gates"].items().size() == 2, "deploy: merged gates");
    string kinds;
    for (const Json& event : events) kinds += event["type"].string() + " ";
    check(kinds.find("done") != string::npos, "deploy: done emitted");
    bool one = false;
    for (const os::Entry& entry : os::list(os::join(fixture.repo, L"builder\\state\\reports"))) {
      if (entry.name.size() >= 12 && os::utf8(entry.name).rfind("test-recipe-", 0) == 0) one = true;
    }
    check(one, "deploy: report written");
  }
  // Files already there: no download, a files step says present.
  {
    DeployCalls calls;
    calls.present = true;
    calls.mainGates = fakeGates(true);
    calls.copilotGates = fakeGates(true);
    DeployOptions options{"test-recipe", 90, true, false};
    const auto [done, events, log, fixture] = run(L"deploy-present", calls, options);
    (void)fixture;
    (void)log;
    check(done.pass && calls.order == vector<string>({"startRouter", "gates:main", "register", "gates:copilot"}),
          "deploy: present skips download");
    bool present = false;
    for (const Json& event : events) {
      if (event["type"].string() == "step" && event["step"].string() == "files" &&
          event["status"].string() == "ok" && event["detail"].string() == "All of them are here.")
        present = true;
    }
    check(present, "deploy: files present step");
  }
  // A failed gate stops the deploy with the script words, rolls back, and never registers.
  {
    DeployCalls calls;
    calls.mainGates = fakeGates(false);
    calls.copilotGates = fakeGates(true);
    DeployOptions options{"test-recipe", 90, true, false};
    const auto [done, events, log, fixture] = run(L"deploy-fail", calls, options);
    (void)fixture;
    (void)log;
    check(!done.pass && done.summary == scriptSummary, "deploy: failed gate summary");
    check(calls.rollbacks == 1, "deploy: rollback called");
    check(calls.order == vector<string>({"download", "startRouter", "gates:main"}), "deploy: no register");
    bool rolledBack = false;
    for (const Json& event : events) {
      if (event["type"].string() == "rollback" && event["reverted"].integer() == 0) rolledBack = true;
    }
    check(rolledBack, "deploy: rollback emitted");
  }
  // A failed download names itself before the script words.
  {
    DeployCalls calls;
    calls.downloadOk = false;
    calls.downloadDetail = "no space";
    calls.mainGates = fakeGates(true);
    calls.copilotGates = fakeGates(true);
    DeployOptions options{"test-recipe", 90, true, false};
    const auto [done, events, log, fixture] = run(L"deploy-download", calls, options);
    (void)events;
    (void)log;
    (void)fixture;
    check(!done.pass && done.summary == "download_recipe failed: no space " + scriptSummary,
          "deploy: download summary");
    check(calls.order == vector<string>({"download"}), "deploy: download stops first");
    check(done.report["gates"].items()[0]["measured"]["setupStep"].string() == "download_recipe",
          "deploy: setup step marked");
  }
  // A broken PC check and a stop end the same way: fail, roll back, report.
  {
    DeployCalls calls;
    calls.mainGates = fakeGates(true);
    calls.copilotGates = fakeGates(true);
    Fixture f = makeFixture(L"deploy-crash", 9961);
    core::Core core = makeCore(f);
    DeployDeps deps;
    deps.checkPc = []() -> Json { throw std::runtime_error("no pc"); };
    vector<Json> events;
    DeploySink sink;
    sink.emit = [&](const Json& event) { events.push_back(event); };
    sink.log = [](const string&) {};
    Deploy deploy(core, {"test-recipe", 90, true, false}, sink, deps);
    const DeployOutcome done = deploy.run();
    check(!done.pass && done.summary == "no pc" && done.report.is(Json::Null), "deploy: pc crash");
  }
  {
    DeployCalls calls;
    calls.stopped = true;
    calls.mainGates = fakeGates(true);
    calls.copilotGates = fakeGates(true);
    DeployOptions options{"test-recipe", 90, true, false};
    const auto [done, events, log, fixture] = run(L"deploy-stopped", calls, options);
    (void)events;
    (void)log;
    (void)fixture;
    check(!done.pass && done.summary == "The build was stopped.", "deploy: stopped");
  }
  // A dry run says what it would do, and does none of it.
  {
    DeployCalls calls;
    DeployOptions options{"test-recipe", 90, true, true};
    const auto [done, events, log, fixture] = run(L"deploy-dry", calls, options);
    (void)fixture;
    check(!done.pass && done.summary == "Dry run: nothing was changed", "deploy: dry summary");
    check(calls.order.empty(), "deploy: dry run calls nothing");
    string text;
    for (const string& line : log) text += line + "\n";
    check(text.find(planOf(options)) != string::npos, "deploy: dry plan");
    bool stepped = false, ended = false;
    for (const Json& event : events) {
      if (event["type"].string() == "step" && event["step"].string() == "dry-run" &&
          event["detail"].string() == planOf(options))
        stepped = true;
      if (event["type"].string() == "done") ended = true;
    }
    check(stepped && ended, "deploy: dry events");
  }
  // A failed registration is only a note when the copilot gate still passes.
  {
    DeployCalls calls;
    calls.registerOk = false;
    calls.mainGates = fakeGates(true);
    calls.copilotGates = fakeGates(true);
    DeployOptions options{"test-recipe", 90, true, false};
    const auto [done, events, log, fixture] = run(L"deploy-regfail", calls, options);
    (void)events;
    (void)log;
    (void)fixture;
    check(done.pass, "deploy: failed register still passes");
  }
  // The budget ends it before the registration.
  {
    DeployCalls calls;
    calls.mainGates = fakeGates(true);
    calls.copilotGates = fakeGates(true);
    DeployOptions options{"test-recipe", 0, true, false};
    const auto [done, events, log, fixture] = run(L"deploy-expired", calls, options);
    (void)events;
    (void)log;
    (void)fixture;
    check(!done.pass && done.summary == "Time budget ran out before register_copilot",
          "deploy: budget before register");
    check(calls.order == vector<string>({"download", "startRouter", "gates:main"}), "deploy: no late register");
  }
  // A later repair step can fix the gates: the seam is called and the deploy goes on.
  {
    DeployCalls calls;
    calls.mainGates = fakeGates(false);
    calls.copilotGates = fakeGates(true);
    FixRepairer fix;
    DeployOptions options{"test-recipe", 90, true, false};
    const auto [done, events, log, fixture] = run(L"deploy-fixed", calls, options, &fix);
    (void)events;
    (void)log;
    (void)fixture;
    check(done.pass && calls.order == vector<string>({"download", "startRouter", "gates:main", "register",
                                                      "gates:copilot"}),
          "deploy: repair seam continues");
  }
}

