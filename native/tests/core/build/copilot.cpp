// Copilot's side: the exact argv, the MCP and provider configs, the prompt words,
// finding the CLI, and the failure summaries that name the fix.
#include "build/support.h"

#include <windows.h>

#include "build/agent_prompt.h"
#include "build/copilot.h"
#include "build/events.h"

using std::string;
using std::vector;
using std::wstring;

static bool contains(const string& hay, const char* needle) { return hay.find(needle) != string::npos; }

static void copilotArgs() {
  using namespace core::deploy;
  const vector<wstring> args = copilotArguments("any-model", "fix the failing gate");
  const vector<wstring> want = {L"--model", L"any-model", L"--additional-mcp-config", L"@tools.json",
                                L"--disable-builtin-mcps", L"--available-tools", os::wide(availableToolsArgument()),
                                L"--allow-tool", L"super-ultra-builder", L"--deny-tool", L"shell,write,read,url,memory",
                                L"--no-ask-user", L"--no-custom-instructions", L"--no-auto-update", L"--output-format",
                                L"json", L"-p", L"fix the failing gate"};
  check(args == want, "copilot: argv exact order and values");
  check(agentToolNames().size() == 14, "copilot: fourteen agent tools");
  check(contains(availableToolsArgument(), "mcp:super-ultra-builder-set_preset_value"),
        "copilot: allow-list names a builder tool");
}

static void copilotConfigs() {
  using namespace core::deploy;
  Json tools;
  check(Json::parse(toolsFile(), tools), "copilot: tools file parses");
  const Json& server = tools["mcpServers"]["super-ultra-builder"];
  check(server["type"].string() == "http" && server["url"].string() == "http://{bridge}/tools" &&
            server["deferTools"].string() == "never" && server["tools"].items().size() == 1,
        "copilot: the tools are behind the container's way out");
  Json models;
  check(Json::parse(modelsFile(testRecipe()), models), "copilot: models file parses");
  const Json provider = models["providers"].items()[0], model = models["models"].items()[0];
  check(provider["type"].string() == "openai" && provider["baseUrl"].string() == "http://{bridge}/model/v1",
        "copilot: the model is behind the container's way out");
  check(model["id"].string() == "test-recipe" && model["provider"].string() == provider["name"].string() &&
            model["maxOutputTokens"].number(0) == 8192 &&
            model["capabilities"]["supports"]["toolCalls"].boolean(false), "copilot: the model's entry");
  check(!contains(modelsFile(testRecipe()) + toolsFile(), "127.0.0.1"), "copilot: no address of this PC is told");
}

static void copilotPrompt() {
  using namespace core::deploy;
  const Json recipe = testRecipe();
  Json report = Json::object({{"recipe", "test-recipe"},
                              {"pass", false},
                              {"gates",
                               Json::array({Json::object({{"id", "speed"},
                                                          {"status", "fail"},
                                                          {"detail", "below the catalog standard"}})})}});
  const string text = buildCopilotPrompt(recipe, report);
  check(contains(text, "test-recipe"), "copilot: prompt names the recipe");
  check(contains(text, "below the catalog standard"), "copilot: prompt carries the failing report");
  check(contains(text, "Change one preset setting at a time"), "copilot: prompt one-change rule");
  check(contains(text, "Call run_gates after each change."), "copilot: prompt run_gates rule");
  check(contains(text, "Call get_preset before you change anything"), "copilot: prompt get_preset rule");
  check(contains(text, "Never claim success yourself."), "copilot: prompt no self-claim rule");
  check(contains(text, "Use only these super-ultra-builder tools:"), "copilot: prompt tool scope");
  check(contains(text, "- ctx-size:"), "copilot: prompt lists a preset key");
  check(!contains(text, "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"),
        "copilot: prompt omits file hashes");
  check(!contains(text, "instead of acting when the problem is outside"),
        "copilot: prompt has no agent-only stop rules");
  const string system = buildAgentSystem(recipe);
  check(contains(system, "Not measured. This is a dry run."), "copilot: dry-run system text");
  check(!contains(system, "finishedAt"), "copilot: dry run invents no gate report");
  check(contains(system, "instead of acting when the problem is outside"),
        "copilot: stop rules stay in the agent system");
  const string user = buildAgentUser(report, 3);
  check(contains(user, "below the catalog standard") && contains(user, "3 tool turns left"),
        "copilot: user message carries report and turns left");
}

static void copilotOutput() {
  using namespace core::deploy;
  const CopilotSaid said = readCopilotOutput(
      "{\"type\":\"tool.execution_start\"}\r\n{\"event\":{\"type\":\"tool.execution_start\"}}\n"
      "{\"type\":\"assistant.message\",\"data\":{\"content\":\"first\"}}\n"
      "{\"type\":\"assistant.message\",\"content\":\"Raised the\\n batch.\"}\n{\"type\":\"assistant.message\"}\n",
          false);
  check(said.toolCalls == 2 && said.summary == "Raised the batch.", "copilot: its last words and its tool calls");
  check(readCopilotOutput("{\"type\":\"session.error\",\"data\":{\"message\":\"no such model\"}}\nx\n",
      false).summary ==
            "Copilot: no such model", "copilot: its own reason");
  check(readCopilotOutput("a\nb\n\nc\nd\n", false).summary == "b c d", "copilot: the last lines when it said nothing");
  check(readCopilotOutput("", false).summary == "Copilot exited with no assistant message", "copilot: nothing at all");
  check(readCopilotOutput("a", true).summary == "Copilot timed out before it exited", "copilot: out of time");
  check(readCopilotOutput("{\"type\":7}\n{\"type\":\"assistant.message\",\"data\":[1]}\n{\"event\":3}",
      false).toolCalls == 0,
        "copilot: odd records count for nothing");
  const string umlauts = [] { string s; for (int i = 0; i < 300; i++) s += "\xC3\xA4"; return s; }();
  Json one;
  check(Json::parse(Json(clip(umlauts, 401)).dump(), one) && clip(umlauts, 401).size() == 403,
        "copilot: a long line is never cut through a character");
  for (const char* text : {"Error: No authentication information found.", "HTTP 401 Unauthorized: Bad credentials",
                           "Set the COPILOT_GITHUB_TOKEN environment variable", "You are not logged in",
                               "status code: 401"})
    check(contains(copilotCannotWork(text), "Sign in with GitHub"), "copilot: no sign-in is said so");
  for (const char* text : {"Raised the batch to 401 tokens; speed is 41 t/s", "Gates still fail", ""})
    check(copilotCannotWork(text).empty(), "copilot: other words are not a sign-in problem");
}

static void copilotRefusals() {
  using namespace core::deploy;
  Fixture f = makeFixture(L"copilot-run", 9961);
  core::Core core = makeCore(f);
  const wstring local = os::env(L"LOCALAPPDATA"), path = os::env(L"PATH");
  SetEnvironmentVariableW(L"LOCALAPPDATA", f.data.c_str());
  SetEnvironmentVariableW(L"PATH", f.data.c_str());
  vector<string> statuses;
  CopilotSink sink;
  sink.emit = [&](const Json& event) { statuses.push_back(event["status"].string()); };
  Json report = Json::object({{"recipe", "test-recipe"}, {"pass", false}, {"gates", Json::array()}});
  string summary;
  CopilotOptions options;
  options.recipeId = "test-recipe";
  options.model = "any-model";
  check(!CopilotRepairer(core, options, sink).repair(report, summary)
      && contains(summary, "Install it from Essentials") &&
            statuses == vector<string>{"start", "error"}, "copilot: a missing program is said once");
  put(os::join(f.data, L"GitHubCopilotCLI\\copilot.exe"), "not a program");
  const wstring token = os::env(L"COPILOT_GITHUB_TOKEN");
  SetEnvironmentVariableW(L"COPILOT_GITHUB_TOKEN", nullptr);
  check(!CopilotRepairer(core, options, sink).repair(report, summary) && contains(summary, "Sign in with GitHub"),
        "copilot: without a sign-in nothing starts");
  options.model = "test-recipe";
  check(!CopilotRepairer(core, options, sink).repair(report, summary) && !summary.empty() &&
            !contains(summary, "Sign in"), "copilot: a program GitHub did not sign never starts");
  sink.budgetLeftMs = [] { return 0LL; };
  check(!CopilotRepairer(core, options, sink).repair(report, summary) && contains(summary, "Time budget"),
        "copilot: no time left ends it before it starts");
  sink.cancel.now();
  CopilotRepairer stopped(core, options, sink);
  check(!stopped.repair(report, summary) && summary == "The build was stopped.", "copilot: stopped before it starts");
  SetEnvironmentVariableW(L"COPILOT_GITHUB_TOKEN", token.empty() ? nullptr : token.c_str());
  SetEnvironmentVariableW(L"LOCALAPPDATA", local.c_str());
  SetEnvironmentVariableW(L"PATH", path.c_str());
}

void testCopilot() {
  copilotArgs();
  copilotConfigs();
  copilotPrompt();
  copilotOutput();
  copilotRefusals();
}
