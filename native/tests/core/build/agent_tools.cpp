// The agent tools: the fixed advertised list, the validate.ts-shaped refusals before anything runs,
// the runs that need no live router, and the redaction of model-visible text.
#include "build/support.h"

#include <cstdlib>
#include <cstring>

#include <windows.h>

#include "build/agent_tools.h"
#include "build/router_tools.h"

using std::string;
using std::vector;

static bool contains(const string& haystack, const string& needle) {
  return haystack.find(needle) != string::npos;
}

static Json recipeArgs(const string& recipe) { return Json::object({{"recipe", Json(recipe)}}); }

// Unknown tool, unknown argument, wrong type, too long: refused with words the model can use.
static void agentToolsValidate() {
  using namespace core::deploy;
  {
    const string refused = checkToolCall("explode_repo", Json::object());
    check(!refused.empty(), "tools: unknown tool refused");
    check(contains(refused, "explode_repo"), "tools: unknown tool names the tool");
    check(contains(refused, "no tool named"), "tools: unknown tool words");
  }
  check(contains(checkToolCall("check_pc", Json::object({{"extra", Json(true)}})), "Unrecognized key"),
        "tools: extra argument refused");
  check(contains(checkToolCall("set_preset_value",
                               Json::object({{"recipe", Json("qwen3.8-27b-fast")},
                                             {"key", Json("ctx-size")},
                                             {"value", Json(8192)},
                                             {"extra", Json(1)}})),
                 "Unrecognized key"),
        "tools: extra preset argument refused");
  check(contains(checkToolCall("download_recipe", Json::object({{"recipe", Json(7)}})),
                 "expected string, received number"),
        "tools: wrong recipe type refused");
  check(contains(checkToolCall("start_router", Json::object({{"restart", Json("yes")}})),
                 "expected boolean, received string"),
        "tools: wrong restart type refused");
  check(contains(checkToolCall("read_log", Json::object({{"source", Json("router")}, {"lines", Json("many")}})),
                 "expected number, received string"),
        "tools: wrong lines type refused");
  check(contains(checkToolCall("check_pc", Json(true)), "expected object, received boolean"),
        "tools: non-object args refused");
  check(contains(checkToolCall("download_recipe", Json::object()), "received undefined"),
        "tools: missing recipe refused");
  check(contains(checkToolCall("download_recipe", recipeArgs(string(400, 'x'))), "must match pattern"),
        "tools: oversized recipe refused");
  check(contains(checkToolCall("use_recipe_file",
                               Json::object({{"recipe", Json("gemma-4-26b-a4b-fast")},
                                             {"saveAs", Json(string(400, 'x'))}})),
                 "must match pattern"),
        "tools: oversized saveAs refused");
  check(checkToolCall("download_recipe", recipeArgs("A" + string(127, 'x'))).empty(),
        "tools: 128-char recipe accepted");
  check(!checkToolCall("download_recipe", recipeArgs("A" + string(128, 'x'))).empty(),
        "tools: 129-char recipe refused");
  check(!checkToolCall("download_recipe", recipeArgs(string(5 * (1 << 20), 'x'))).empty(),
        "tools: 5 MB of arguments refused");
  check(checkToolCall("read_log", Json::object({{"source", Json("router")}, {"lines", Json(1)}})).empty(),
        "tools: 1 line accepted");
  check(checkToolCall("read_log", Json::object({{"source", Json("router")}, {"lines", Json(200)}}))
            .empty(),
        "tools: 200 lines accepted");
  check(contains(checkToolCall("read_log",
                               Json::object({{"source", Json("router")}, {"lines", Json(10000)}})),
                 "Too big"),
        "tools: 10000 lines refused");
  check(contains(checkToolCall("read_log", Json::object({{"source", Json("../router")}})),
                 "Invalid option"),
        "tools: hostile log source refused");
  {
    Json gates = Json::array();
    for (int i = 0; i < 32; i++) gates.push(Json("files"));
    check(checkToolCall("run_gates",
                        Json::object({{"recipe", Json("gemma-4-26b-a4b-fast")}, {"gates", gates}}))
              .empty(),
          "tools: 32 gates accepted");
    gates.push(Json("files"));
    check(contains(checkToolCall("run_gates",
                                 Json::object({{"recipe", Json("gemma-4-26b-a4b-fast")},
                                               {"gates", gates}})),
                   "Too big"),
          "tools: 33 gates refused");
  }
  const char* kHostile[] = {"../x", "..\\x", "C:\\Windows", "a;b", "a&b", "a|b",
                            "`whoami`", "$(whoami)", "a\nb", "gemma/../../x"};
  for (const char* hostile : kHostile) {
    check(!checkToolCall("download_recipe", recipeArgs(hostile)).empty(),
          "tools: hostile recipe refused");
  }
  check(checkToolCall("download_recipe", recipeArgs("gemma-4-26b-a4b-fast")).empty(),
        "tools: normal recipe accepted");
  check(contains(checkToolCall("set_preset_value",
                               Json::object({{"recipe", Json("gemma-4-26b-a4b-fast")},
                                             {"key", Json("../fit")},
                                             {"value", Json(1)}})),
                 "Invalid option"),
        "tools: hostile preset key refused");
  check(contains(checkToolCall("set_preset_value",
                               Json::object({{"recipe", Json("gemma-4-26b-a4b-fast")},
                                             {"key", Json("ctx-size")},
                                             {"value", Json(100)}})),
                 "must be an integer from 8192 to 262144"),
        "tools: out-of-range preset refused");
  check(checkToolCall("set_preset_value",
                      Json::object({{"recipe", Json("qwen3.8-27b-fast")},
                                    {"key", Json("ctx-size")},
                                    {"value", Json(8192)}}))
            .empty(),
        "tools: in-range preset accepted");
}

// Model-visible text never leaks profile paths or secret-shaped values.
static void agentToolsRedact() {
  using namespace core::deploy;
  {
    const std::wstring before = os::env(L"USERPROFILE");
    SetEnvironmentVariableW(L"USERPROFILE", L"C:\\Users\\tester");
    const string home = "C:\\Users\\tester";
    const string out = redactToolOutput("home " + home + " done");
    check(out.find(home) == string::npos, "security: profile path removed");
    check(contains(out, "%USERPROFILE%"), "security: profile placeholder kept");
    SetEnvironmentVariableW(L"USERPROFILE", before.c_str());
  }
  {
    SetEnvironmentVariableW(L"COPILOT_GITHUB_TOKEN", L"unit-test-token-value");
    check(redactToolOutput("saw unit-test-token-value here").find("unit-test-token-value") ==
              string::npos,
          "security: env secret value removed");
    SetEnvironmentVariableW(L"COPILOT_GITHUB_TOKEN", nullptr);
    check(contains(redactToolOutput("call Bearer abcdefghijklmnop now"), "call [redacted] now"),
          "security: bearer token redacted");
    check(contains(redactToolOutput("token=abcdefghijklmnop"), "token=[redacted]"),
          "security: token assignment redacted");
    check(redactToolOutput("ghp_" + string(36, 'a')) == "[redacted]", "security: a token without a name redacted");
  }
}

// Calls that run without a live router: the refusal path, preset journaling,
// recipe listing, log reads, and rollback on an empty journal.
static void agentToolsRun() {
  using namespace core::deploy;
  Fixture f = makeFixture(L"tools-exec", 9971);
  core::Core core = makeCore(f);
  const ToolOutcome unknown = runToolCall(core, "no_such_tool", Json::object({}));
  check(!unknown.ok, "tools: unknown tool does not run");
  const ToolOutcome badArgs =
      runToolCall(core, "download_recipe", Json::object({}), {});
  check(!badArgs.ok && !badArgs.text.empty(), "tools: bad args do not run");
  const ToolOutcome preset = runToolCall(
      core, "get_preset", Json::object({{"recipe", "test-recipe"}}), {});
  check(preset.ok && !preset.text.empty(), "tools: get_preset runs");
  const ToolOutcome set = runToolCall(
      core, "set_preset_value",
      Json::object({{"recipe", "test-recipe"}, {"key", "ctx-size"}, {"value", 8192}}),
      {});
  check(set.ok, "tools: set_preset_value runs");
  const vector<Json> entries = readJournal(core);
  check(!entries.empty() && entries.back()["tool"].string() == "set_preset_value" &&
            entries.back()["result"].string() == "ok",
        "tools: set_preset_value journaled");
  const ToolOutcome listed = runToolCall(core, "list_recipes", Json::object({}), {});
  check(listed.ok && listed.text.find("test-recipe") != string::npos,
        "tools: list_recipes names the fixture recipe");
  const ToolOutcome log = runToolCall(core, "read_log", Json::object({{"source", "router"}}),
                                      {});
  check(log.ok && log.text.find("text") != string::npos, "tools: read_log runs");
  const ToolOutcome back =
      runToolCall(core, "rollback", Json::object({{"toEntry", 0}}), {});
  check(back.ok, "tools: rollback runs");
}

// The prompt table matches the checked ranges, and the restart plan only
// restarts a router this repo started when asked.
static void agentToolsRules() {
  using namespace core::deploy;
  bool sawCtx = false;
  for (const PresetRuleDesc& rule : presetRules()) {
    if (rule.key == "ctx-size") {
      sawCtx = true;
      check(rule.isInt && rule.min == 8192 && rule.max == 262144, "tools: ctx-size rule range");
    }
    if (rule.key == "flash-attn") {
      bool on = false, off = false;
      for (const string& value : rule.values) {
        if (value == "on") on = true;
        if (value == "off") off = true;
      }
      check(on && off, "tools: flash-attn rule values");
    }
  }
  check(sawCtx, "tools: rules name ctx-size");
  check(!routerRestartPlan(false, true, true, true), "tools: restart needs a running router");
  check(routerRestartPlan(true, false, true, true), "tools: restart honors a request alone");
  check(!routerRestartPlan(true, true, false, true), "tools: restart needs an owned router");
  check(routerRestartPlan(true, true, true, true), "tools: restart runs when asked and owned");
  check(routerRestartPlan(true, true, true, false), "tools: changed overrides restart unasked");
  check(!routerRestartPlan(true, false, true, false), "tools: no change and no request means no restart");
}

void agentToolsCalls() {
  using namespace core::deploy;
  check(checkToolCall("check_pc", Json::object({})).empty(), "tools: check_pc takes no args");
  check(checkToolCall("list_recipes", Json::object({})).empty(), "tools: list_recipes takes no args");
  check(checkToolCall("stop_router", Json::object({})).empty(), "tools: stop_router takes no args");
  check(!checkToolCall("stop_router", Json::object({{"restart", true}})).empty(),
        "tools: stop_router rejects start_router keys");
  check(checkToolCall("start_router", Json::object({})).empty(), "tools: start_router restart optional");
  check(checkToolCall("get_preset", Json::object({{"recipe", "test-recipe"}})).empty(),
        "tools: get_preset needs only the recipe");
  check(checkToolCall("set_preset_value",
                      Json::object({{"recipe", Json("qwen3.8-27b-fast")},
                                    {"key", Json("flash-attn")},
                                    {"value", Json("on")}}))
            .empty(),
        "tools: enum preset value passes");
  check(!checkToolCall("set_preset_value",
                       Json::object({{"recipe", Json("qwen3.8-27b-fast")},
                                     {"key", Json("temp")},
                                     {"value", Json(0.6)}}))
             .empty(),
        "tools: unknown preset key refused");
  check(!checkToolCall("set_preset_value",
                       Json::object({{"recipe", Json("qwen3.8-27b-fast")},
                                     {"key", Json("flash-attn")},
                                     {"value", Json("maybe")}}))
             .empty(),
        "tools: preset enum refused");
  check(!checkToolCall("set_preset_value",
                       Json::object({{"recipe", Json("qwen3.8-27b-fast")}, {"key", Json("ctx-size")}}))
             .empty(),
        "tools: preset value required");
  check(checkToolCall("run_gates", Json::object({{"recipe", "inkling-2-mini-fast"}})).empty(),
        "tools: run_gates gates optional");
  Json bad = Json::array({Json("nope")});
  check(!checkToolCall("run_gates",
                       Json::object({{"recipe", Json("inkling-2-mini-fast")}, {"gates", bad}}))
             .empty(),
        "tools: run_gates unknown gate refused");
  check(!checkToolCall("run_gates",
                       Json::object({{"recipe", Json("inkling-2-mini-fast")}, {"gates", Json("files")}}))
             .empty(),
        "tools: run_gates gates type checked");
  check(checkToolCall("read_log", Json::object({{"source", Json("router")}})).empty(),
        "tools: read_log lines optional");
  check(!checkToolCall("read_log", Json::object({})).empty(), "tools: read_log source required");
  check(!checkToolCall("read_log", Json::object({{"source", Json("router")}, {"lines", Json(0)}}))
             .empty(),
        "tools: read_log lines floor refused");
  check(!checkToolCall("read_log", Json::object({{"source", Json("router")}, {"lines", Json(201)}}))
             .empty(),
        "tools: read_log lines cap refused");
  check(checkToolCall("rollback", Json::object({})).empty(), "tools: rollback entry optional");
  check(checkToolCall("rollback", Json::object({{"toEntry", Json(2)}})).empty(),
        "tools: rollback entry ok");
  check(!checkToolCall("rollback", Json::object({{"toEntry", Json(-1)}})).empty(),
        "tools: rollback entry floor refused");
  check(checkToolCall("use_recipe_file",
                      Json::object({{"recipe", Json("inkling-2-mini-fast")},
                                    {"saveAs", Json("model.gguf")}}))
            .empty(),
        "tools: use_recipe_file good args pass");
  check(!checkToolCall("use_recipe_file", Json::object({{"recipe", Json("inkling-2-mini-fast")}}))
             .empty(),
        "tools: use_recipe_file saveAs required");
  check(!checkToolCall("use_recipe_file",
                       Json::object({{"recipe", Json("inkling-2-mini-fast")}, {"saveAs", Json("../x")}}))
             .empty(),
        "tools: use_recipe_file saveAs pattern refused");
}

void testAgentTools() {
  agentToolsValidate();
  agentToolsCalls();
  agentToolsRun();
  agentToolsRedact();
  agentToolsRules();
}
