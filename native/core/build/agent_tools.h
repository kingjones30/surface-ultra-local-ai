// The fixed tools a model gets: the same 14 the Copilot agent sees, with typed arguments checked
// before use. Unknown tool, unknown argument, wrong type, too long: refused with words the model
// can use. What a model writes is never a path, a command line or an address: the schemas only
// allow recipe ids, gate ids, preset keys and bounded numbers.
#pragma once
#include <functional>
#include <string>
#include <vector>

#include "core.h"

namespace core {
namespace deploy {

struct ToolDef {
  std::string name, description;
  Json schema;
};
const std::vector<ToolDef>& agentToolList();

// "" when the call may run; otherwise the refusal words for the model.
std::string checkToolCall(const std::string& name, const Json& args);

// Runs a checked call in this process. ok=false carries the tool's own failure words.
// a tool that ran but reports a failure still returns ok=true with its JSON.
struct ToolOutcome {
  bool ok = false;
  std::string text;
};
struct ToolUse {
  std::function<bool()> stopped;  // ends a download, a load and the checks; the other tools take a moment only
  bool strictSpeed = false;       // a slow reading fails run_gates instead of warning
  bool registerCopilot = true;    // false: GitHub Copilot stays as it is
  bool onRouter = false;          // the model that calls is served by this router, so it cannot do without it
  long long floor = 0;            // the last journal entry of earlier builds, which a rollback leaves alone
};
ToolOutcome runToolCall(Core& core, const std::string& name, const Json& args, const ToolUse& use = {});

// One row of the preset check, for prompts that list what the model may change.
struct PresetRuleDesc {
  std::string key;
  bool isInt = false;
  long long min = 0, max = 0;
  std::vector<std::string> values;
};
std::vector<PresetRuleDesc> presetRules();

// Tool text the model may see: profile paths and secret-shaped values are replaced.
std::string redactToolOutput(const std::string& text);

}  // namespace deploy
}  // namespace core
