// GitHub Copilot as the repair model: one run of its program per attempt, then the gates again.
#include "build/copilot.h"

#include <algorithm>
#include <climits>
#include <mutex>

#include "contain.h"
#include "copilot_signin_rules.h"
#include "logic.h"
#include "pattern.h"

#include "build/agent_prompt.h"
#include "build/events.h"
#include "build/mcp.h"
#include "build/script_tools.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {
namespace deploy {

namespace {

constexpr char kToolServer[] = "super-ultra-builder";
constexpr char kRouter[] = "surface-ultra-router";

constexpr char kNotFound[] =
    "The GitHub Copilot CLI was not found. Install it from Essentials, then run the build again.";
constexpr char kNotSignedIn[] =
    "GitHub Copilot could not sign in for Build with Copilot: there is no sign-in, or GitHub no longer accepts it. "
    "On Build with Copilot, sign out, press Sign in with GitHub, then run the build again.";
constexpr char kNoTools[] =
    "Copilot started but could not reach Super Ultra's builder tools, so it changed nothing. This is a Super Ultra "
    "problem, not your model or your settings: check for a Super Ultra update, then run the build again.";

// GitHub's own list of what Copilot needs, for its sign-in, its models and its telemetry.
const vector<string> kGitHubHosts = {
    "github.com", "api.github.com", "github.githubassets.com", "avatars.githubusercontent.com",
    "collector.github.com", "copilot-telemetry.githubusercontent.com", "copilot-proxy.githubusercontent.com",
    "origin-tracker.githubusercontent.com", "default.exp-tas.com", "api.githubcopilot.com",
    "api.individual.githubcopilot.com", "api.business.githubcopilot.com", "api.enterprise.githubcopilot.com"};

// The words of a message record, in either of the two shapes the program has used.
string wordsOf(const Json& record) {
  const Json& data = record["data"];
  const Json& content = data["content"].is(Json::Null) ? record["content"] : data["content"];
  return app::trim(content.string());
}

}  // namespace

vector<wstring> copilotArguments(const string& model, const string& prompt) {
  return {L"--model", os::wide(model), L"--additional-mcp-config", L"@tools.json", L"--disable-builtin-mcps",
          L"--available-tools", os::wide(availableToolsArgument()), L"--allow-tool", os::wide(kToolServer),
          L"--deny-tool", L"shell,write,read,url,memory", L"--no-ask-user", L"--no-custom-instructions",
          L"--no-auto-update", L"--output-format", L"json", L"-p", os::wide(prompt)};
}

string toolsFile() {
  const Json server = Json::object({{"type", "http"}, {"url", "http://{bridge}/tools"},
                                    {"tools", Json::array({"*"})}, {"deferTools", "never"}});
  return Json::object({{"mcpServers", Json::object({{kToolServer, server}})}}).dump(2) + "\n";
}

string modelsFile(const Json& recipe) {
  const Json& copilot = recipe["copilot"];
  const Json provider = Json::object({{"name", kRouter}, {"type", "openai"}, {"baseUrl", "http://{bridge}/model/v1"}});
  const Json supports = Json::object({{"vision", copilot["vision"].boolean(false)}, {"toolCalls", true}});
  const Json model = Json::object({{"id", recipe["id"].string()}, {"provider", kRouter},
                                   {"name", copilot["name"].string()},
                                   {"maxPromptTokens", copilot["maxPromptTokens"].number(0)}, {"maxOutputTokens", 8192},
                                   {"capabilities", Json::object({{"supports", supports}})}});
  return Json::object({{"providers", Json::array({provider})}, {"models", Json::array({model})}}).dump(2) + "\n";
}

CopilotSaid readCopilotOutput(const string& output, bool timedOut) {
  CopilotSaid said;
  string words, problem;
  vector<string> other;
  for (const string& raw : splitTextLines(output)) {
    const string line = app::trim(raw);
    Json record;
    if (line.empty()) continue;
    if (line.front() != '{' || !Json::parse(line, record)) {
      other.push_back(line);
      continue;
    }
    const string type = record["type"].string();
    if (type == "tool.execution_start" || record["event"]["type"].string() == "tool.execution_start") said.toolCalls++;
    if (type == "assistant.message" && !wordsOf(record).empty()) words = wordsOf(record);
    if (type == "session.error" && !app::trim(record["data"]["message"].string()).empty())
      problem = "Copilot: " + app::trim(record["data"]["message"].string());
  }
  if (!words.empty()) said.summary = clip(words, 400);
  else if (!problem.empty()) said.summary = clip(problem, 400);
  else if (timedOut) said.summary = "Copilot timed out before it exited";
  else {
    string last;
    for (size_t i = other.size() - std::min<size_t>(other.size(), 3); i < other.size(); i++) last += other[i] + " ";
    said.summary = other.empty() ? "Copilot exited with no assistant message" : clip(last, 400);
  }
  return said;
}

string copilotCannotWork(const string& text) {
  static const Pattern signIn(
      "(?i)No authentication information found|run the '/login' command|Set the COPILOT_GITHUB_TOKEN|"
      "not (signed|logged) in|Bad credentials|\\b401 Unauthorized\\b|\\bstatus( code)?:? 401\\b");
  return signIn.in(text) ? kNotSignedIn : string();
}

namespace {

// Everything about a run that does not depend on what it is for. Empty program: Copilot is not installed.
contain::Request request(const Core& core) {
  contain::Request ask;
  ask.folder = os::join(core.places.data, L"agent");
  ask.program = copilot_signin_rules::copilotCliFrom(os::env(L"LOCALAPPDATA"), os::env(L"PATH"), os::isFile);
  return ask;
}

}  // namespace

Json copilotModels(Core& core) {
  static std::mutex one;
  static Json known;
  std::lock_guard lock(one);
  if (known) return known;
  const auto no = [](const string& why) { return Json::object({{"ok", false}, {"models", Json::array()}, {"error", why}}); };
  contain::Request ask = request(core);
  if (ask.program.empty()) return no(kNotFound);
  ask.args = {L"help", L"config"};
  ask.timeoutMs = 60000;
  const contain::Outcome ran = contain::run(std::move(ask));
  if (!ran.started) return no(ran.error);
  Json models = Json::array();
  for (const string& id : copilot_signin_rules::parseCopilotModels(ran.output)) models.push(id);
  if (models.items().empty())
    core.log("Copilot's list of models could not be read (" + std::to_string(ran.code) + "): " + ran.output.substr(0, 400));
  if (models.items().empty()) return no("Could not read the models from your Copilot CLI.");
  return known = Json::object({{"ok", true}, {"models", models}});
}

CopilotRepairer::CopilotRepairer(Core& core, CopilotOptions options, CopilotSink sink)
    : core_(core), options_(std::move(options)), sink_(std::move(sink)) {}

CopilotRepairer::Attempt CopilotRepairer::attempt(const Json& report) {
  Attempt out;
  out.failed = true;
  contain::Request ask = request(core_);
  const auto stopped = [this, over = ask.allowed.ended] {
    return over.wanted() || sink_.cancel.wanted();
  };
  if (ask.program.empty()) {
    out.cannotWork = out.said.summary = kNotFound;
    return out;
  }
  ask.files[L"tools.json"] = toolsFile();
  const Json local = core_.recipe(options_.model);
  const bool here = local["id"].is(Json::String);
  // Copilot knows a model of one's own as provider/model; the bare name is only looked up at GitHub.
  ask.args = copilotArguments(here ? string(kRouter) + "/" + options_.model : options_.model,
      buildCopilotPrompt(core_.recipe(options_.recipeId), report));
  if (here) {
    // A model on this PC: nothing leaves it, and there is no sign-in to hand over.
    ask.files[L"models.json"] = modelsFile(local);
    ask.env[L"COPILOT_PROVIDERS_CONFIG"] = L"{run}\\models.json";
    ask.env[L"COPILOT_OFFLINE"] = L"true";
    ask.allowed.routes["model"] = {core_.settings().routerPort, "/v1/"};
  } else {
    ask.allowed.hosts = kGitHubHosts;
    const copilot_signin_rules::SignIn saved = copilot_signin_rules::loadSignIn(core_.places.data);
    const wstring token = saved.ok ? os::wide(saved.token) : os::env(L"COPILOT_GITHUB_TOKEN");
    if (token.empty()) {
      out.cannotWork = out.said.summary = kNotSignedIn;
      return out;
    }
    ask.env[L"COPILOT_GITHUB_TOKEN"] = token;
  }
  ToolUse use = options_.tools;
  use.onRouter = here;
  use.stopped = stopped;
  ToolTalk tools([&](const string& name, const Json& args) { return runToolCall(core_, name, args, use); });
  ask.allowed.answers["tools"] = [&](std::string_view method, std::string_view body) {
    const ToolTalk::Reply reply = tools.answer(method, body);
    return egress::Reply{reply.status, reply.body};
  };
  ask.timeoutMs = static_cast<int>(std::clamp<long long>(sink_.budgetLeftMs ? sink_.budgetLeftMs() : INT_MAX, 1,
      INT_MAX));
  ask.allowed.log = sink_.log;
  ask.cancel = sink_.cancel;
  const contain::Outcome ran = contain::run(std::move(ask));
  if (!ran.started) {
    out.cannotWork = out.said.summary = ran.error;
    return out;
  }
  out.said = readCopilotOutput(app::redact(ran.output), ran.timedOut);
  if (ran.cancelled) out.said.summary = "Stopped.";
  out.failed = ran.timedOut || ran.cancelled;
  if (out.failed) return out;
  out.cannotWork = copilotCannotWork(out.said.summary);
  if (out.cannotWork.empty() && tools.asked() == 0 && out.said.toolCalls == 0) out.cannotWork = kNoTools;
  out.failed = !out.cannotWork.empty();
  return out;
}

bool CopilotRepairer::repair(Json& report, string& summary) {
  const auto stopped = [this] { return sink_.cancel.wanted(); };
  const auto tell = [this](long long attempt, const char* status, const CopilotSaid* said) {
    Json event = Json::object({{"type", "agent"}, {"at", app::nowIso()}, {"attempt", static_cast<double>(attempt)},
                               {"status", status}});
    if (said) {
      event.set("summary", said->summary);
      event.set("toolCalls", static_cast<double>(said->toolCalls));
    }
    if (sink_.emit) sink_.emit(event);
    if (sink_.log)
      sink_.log("agent attempt " + std::to_string(attempt) +
                (said ? ": " + said->summary : " of " + std::to_string(options_.maxAttempts)));
  };
  summary = "No Copilot attempts were allowed";
  if (options_.maxAttempts <= 0) return false;
  if (summary = contain::unavailable(); !summary.empty()) return false;
  for (long long n = 1; n <= options_.maxAttempts; n++) {
    summary = "The build was stopped.";
    if (stopped()) return false;
    summary = "Time budget ran out before the next Copilot attempt";
    if (sink_.budgetLeftMs && sink_.budgetLeftMs() <= 0) return false;
    tell(n, "start", nullptr);
    Attempt made;
    try {
      made = attempt(report);
    } catch (const std::exception& e) {
      made.said.summary = made.cannotWork = e.what();
      made.failed = true;
    }
    tell(n, made.failed ? "error" : "done", &made.said);
    summary = made.cannotWork;
    if (!summary.empty()) return false;
    summary = "The build was stopped.";
    if (stopped()) return false;
    report = measureAgain(core_, report, options_.tools.strictSpeed, sink_.emit, stopped);
    summary = "Gates passed";
    if (report["pass"].boolean(false)) return true;
  }
  summary = "Gates still fail after " + std::to_string(options_.maxAttempts) + " Copilot attempt" + (options_.maxAttempts == 1 ? "" : "s");
  return false;
}

}  // namespace deploy
}  // namespace core
