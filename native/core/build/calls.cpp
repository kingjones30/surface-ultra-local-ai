// The calls of the Build page.
#include "build/calls.h"

#include "build/agent.h"
#include "build/copilot.h"
#include "build/events.h"
#include "build/journal.h"
#include "build/run.h"
#include "build/session.h"
#include "copilot_signin_rules.h"
#include "logic.h"

using std::string;
using std::vector;

namespace core {
namespace deploy {

namespace {

constexpr char kBusy[] = "A build is already running.";
constexpr char kSignIn[] = 
    "Sign in to GitHub Copilot first: press Sign in with GitHub on this page. Without it every Copilot attempt fails.";
constexpr char kBlocked[] =
    "Windows Smart App Control is blocking the AI engine, so no model can load. Open Smart App Control in Windows "
    "Security, choose Off, then try again.";

Json refused(const string& why, const char* flag = nullptr) {
  Json out = Json::object({{"ok", false}, {"error", why}});
  if (flag) out.set(flag, true);
  return out;
}

vector<string> recipeIds(const Core& core) {
  vector<string> ids;
  const Json catalog = core.catalog();
  for (const Json& recipe : catalog["recipes"].items())
    if (recipe["id"].is(Json::String)) ids.push_back(recipe["id"].string());
  return ids;
}

// What the page asks for, checked. Returns what is wrong with it.
string readOptions(const Core& core, const Json& body, DeployOptions& out) {
  const vector<string> ids = recipeIds(core);
  const bool script = body["script"].boolean(false);
  const auto given = [&](const char* name) { return body[name].is(Json::String) && !body[name].string().empty(); };
  out.recipe = validRecipeId(body["recipe"], ids);
  if (out.recipe.empty()) return "Pick a recipe from the catalog.";
  if (script && (given("model") || given("builderModel")))
    return "A script deploy uses no model. Pick Script or a model, not both.";
  if (!script && given("builderModel")) {
    out.builderModel = validRecipeId(body["builderModel"], ids);
    out.builderMode = given("builderMode") ? body["builderMode"].string() : "auto";
    if (out.builderModel.empty()) return "Pick a builder model from the list.";
    if (out.builderMode != "agent" && out.builderMode != "guided" && out.builderMode != "auto")
      return "Pick a builder mode: agent, guided or auto.";
  } else if (!script) {
    out.model = validModelId(body["model"]);
    if (out.model.empty()) return "Pick a Copilot model.";
  }
  if (!wholeNumber(body["timeBudgetMin"], out.timeBudgetMin))
    return "Time budget must be a whole number of minutes, 0 or more.";
  if (!script && !body["maxAttempts"].is(Json::Null) && !wholeNumber(body["maxAttempts"], out.maxAttempts))
    return "Attempts must be a whole number, 0 or more.";
  out.registerCopilot = body["registerCopilot"].boolean(true);
  out.dryRun = body["dryRun"].boolean(false);
  out.tuneSpeed = !script && body["tuneSpeed"].boolean(false);
  return {};
}

bool signedIn(const Core& core) {
  return copilot_signin_rules::loadSignIn(core.places.data).ok || !os::env(L"COPILOT_GITHUB_TOKEN").empty();
}

std::unique_ptr<Repairer> repairerFor(Core& core, const DeployOptions& options, const DeploySink& sink) {
  const double until = os::nowMs() + static_cast<double>(options.timeBudgetMin) * 60000;
  const auto left = [until] { return static_cast<long long>(until - os::nowMs()); };
  ToolUse tools;
  tools.strictSpeed = options.tuneSpeed;
  tools.registerCopilot = options.registerCopilot;
  tools.floor = journalHead(readJournal(core));
  if (!options.builderModel.empty()) {
    AgentOptions agent;
    agent.recipeId = options.recipe;
    agent.builderModel = options.builderModel;
    agent.builderMode = options.builderMode;
    agent.dryRun = options.dryRun;
    agent.tools = tools;
    agent.maxAttempts = options.maxAttempts;
    agent.timeBudgetMin = options.timeBudgetMin;
    AgentSink to;
    to.emit = sink.emit;
    to.log = sink.log;
    to.cancel = sink.cancel;
    to.budgetLeftMs = left;
    return std::make_unique<LocalAgentRepairer>(core, agent, to);
  }
  if (options.model.empty()) return nullptr;
  return std::make_unique<CopilotRepairer>(core,
      CopilotOptions{options.recipe, options.model, options.maxAttempts, tools},
      CopilotSink{sink.emit, sink.log, sink.cancel, left});
}

void build(Core& core, Session& session, const DeployOptions& options) {
  DeploySink sink;
  sink.emit = [&session](const Json& event) { session.event(event); };
  sink.log = [&session](const string& line) { session.log(line); };
  sink.cancel = session.cancel();
  DeployOutcome done;
  try {
    // A dry run changes nothing, so only a real build installs the engine.
    if (!options.dryRun) {
      const Json engine = core.ask("engine:ensure");
      if (!engine["ok"].boolean())
        fail(engine["error"].string("The AI engine is not installed. Open Engine to install it."));
    }
    Deploy deploy(core, options, sink);
    const std::unique_ptr<Repairer> repairer = repairerFor(core, options, sink);
    if (repairer) deploy.setRepairer(repairer.get());
    done = deploy.run();
  } catch (const std::exception& e) {
    done = {false, e.what(), {}};
  }
  session.log(sink.cancel.wanted() ? "The build was stopped." : done.pass ? "The build passed."
      : "The build did not pass: " + done.summary);
  session.end(done.pass, done.summary);
}

Json start(Core& core, const std::shared_ptr<Session>& session, const Json& body) {
  if (session->running()) return refused(kBusy);
  DeployOptions options;
  if (const string wrong = readOptions(core, body, options); !wrong.empty()) return refused(wrong);
  if (!options.dryRun) {
    // Both would only show after minutes of measuring.
    const bool github = !options.model.empty() && core.recipe(options.model).is(Json::Null);
    if (github && !signedIn(core)) return refused(kSignIn, "needsSignIn");
    if (core.knows("engine:smart-app-control") && core.ask("engine:smart-app-control")["blocked"].boolean())
      return refused(kBlocked, "smartAppControl");
  }
  const string by = !options.builderModel.empty() ? options.builderModel + " on this PC"
      : options.model.empty() ? "Super Ultra’s own script"
      : core.recipe(options.model)["id"].is(Json::String) ? "GitHub Copilot with " + options.model + " on this PC"
      : "GitHub Copilot";
  if (!session->begin(by, options.dryRun)) return refused(kBusy);
  session->log("Build " + options.recipe + (!options.builderModel.empty() ? ", repaired by " + options.builderModel
      : !options.model.empty() ? ", repaired by Copilot with " + options.model : string(" with the script")));
  os::work([&core, session, options] { build(core, *session, options); });
  return Json::object({{"ok", true}});
}

Json reports(const Core& core) {
  const std::wstring dir = os::join(stateDir(core), L"reports");
  vector<Json> items;
  for (const os::Entry& entry : os::list(dir)) {
    const string name = os::utf8(entry.name);
    string text;
    if (safeReportName(Json(name)).empty() || !os::readFile(os::join(dir, entry.name), text, 1 << 20)) continue;
    if (const Json summary = summarizeReport(name, text)) items.push_back(summary);
  }
  Json out = Json::array();
  for (const Json& item : sortReports(items)) out.push(item);
  return out;
}

Json report(const Core& core, const Json& name) {
  const std::wstring dir = os::join(stateDir(core), L"reports");
  const string safe = safeReportName(name);
  const std::wstring full = os::join(dir, os::wide(safe));
  string text;
  Json value;
  if (safe.empty() || !paths::inside(dir, full) || !os::readFile(full, text, 16 << 20) || !Json::parse(text, value))
    return {};
  return parseGateReport(value);
}

}  // namespace

void addBuild(Core& core) {
  const auto session = std::make_shared<Session>(core);
  core.on("build:snapshot", [session](const Args&) { return session->snapshot(); });
  core.on("build:start", [&core, session](const Args& args) { return start(core, session, arg(args, 0)); });
  core.on("build:stop", [session](const Args&) {
    session->stop();
    return Json::object({{"ok", true}});
  });
  core.on("build:reset", [session](const Args&) {
    return session->reset() ? Json::object({{"ok", true}}) : refused("A build is still running.");
  });
  core.on("build:models", [&core](const Args&) { return copilotModels(core); });
  core.on("build:reports", [&core](const Args&) { return reports(core); });
  core.on("build:report", [&core](const Args& args) { return report(core, arg(args, 0)); });
}

}  // namespace deploy
}  // namespace core
