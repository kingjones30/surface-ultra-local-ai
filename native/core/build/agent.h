// The local builder model behind the Repairer seam: it asks the router's chat endpoint and runs the same fourteen
// tools Copilot gets, in this process. Guided mode turns the first failing gate into a small menu the model picks
// from; agent mode lets the model call tools freely for up to twelve turns. Attempts, the time budget, stop and
// undo work as in the build loop: every file the tools change is journaled, so a stopped or failed attempt can be
// rolled back, and stop lands between turns, between tool calls and inside gate polls.
#pragma once
#include <functional>
#include <string>
#include <vector>

#include "core.h"

#include "build/agent_chat.h"
#include "build/fixes.h"
#include "build/run.h"

namespace core {
namespace deploy {

// ---- setup

struct AgentOptions {
  std::string recipeId, model, builderModel;
  bool localAgent = false;  // legacy: the router is the Copilot model, so the builder is the same recipe
  std::string builderMode;  // "" | auto | agent | guided
  bool dryRun = false;
  ToolUse tools;
  long long maxAttempts = 5;
  long long timeBudgetMin = 90;
};
struct AgentUse {
  bool enabled = false;
  std::string agent, model, builderMode;  // agent is always "local" here
  bool dryRun = false;
};
AgentUse normalizeAgentUse(const AgentOptions& options);
// auto: the mode with the better measured builder score in the catalog record, agent on a tie, else guided.
std::string resolveBuilderMode(Core& core, const std::string& builderModel);

// ---- preflight: blocked carries the user's words, empty titles stay out of the report

struct AgentBlock {
  bool blocked = false;
  std::string title, body;
};
AgentBlock checkAgentFit(Core& core, const std::string& builderModel, double budgetGB);
AgentBlock checkAgentDisk(const std::string& builderModel, double freeGiB, long long missingBytes);
// Catalog sizes minus what is already on disk (full files at the exact size, else their .part files).
long long bytesToDownload(Core& core, const std::string& recipe);
struct AgentVerify {
  bool blocked = false;
  std::string title, body;
  long long swaps = 0;
};
// Downloads the builder when it is missing, then checks it passes its own files/router/load/chat gates.
AgentVerify verifyBuilderModel(Core& core, const std::string& target, const std::string& builderModel,
                               const std::function<void(const std::string&)>& log,
                               const std::function<bool()>& stopped);

// ---- agent mode: the model drives the tools, up to twelve turns, until the gates pass

struct AgentAttemptResult {
  std::string outcome;  // acted | stopped
  std::string summary;
  long long swaps = 0, toolCalls = 0;
  long cachedTokens = -1;
  bool reachedGates = false;
};
AgentAttemptResult runAgentAttempt(Core& core, const std::string& recipeId, const std::string& builderModel,
                                  const Json& report, long long timeoutMs, double budgetGB,
                                  const std::function<void(const std::string&)>& log, AttemptContext& context);

// ---- the Repairer the deploy calls when the gates fail

struct AgentSink {
  std::function<void(const Json&)> emit;  // one BuildEvent (wire shape)
  std::function<void(const std::string&)> log;
  os::Cancel cancel;                  // ends the turn of the model, then the attempt
  std::function<long long()> budgetLeftMs;  // the build's remaining time budget
};
class LocalAgentRepairer : public Repairer {
 public:
  LocalAgentRepairer(Core& core, AgentOptions options, AgentSink sink);
  bool repair(Json& report, std::string& summary) override;

 private:
  Core& core_;
  AgentOptions options_;
  AgentSink sink_;
  AttemptContext context_;
  std::vector<TriedFix> tried_;
  bool builderChecked_ = false;
  long long swaps_ = 0;
};

}  // namespace deploy
}  // namespace core
