// Guided repair: the program turns the first failing gate into a short menu of candidate fixes,
// the builder model picks one, and the program runs its exact tool calls.
#pragma once
#include <functional>
#include <string>
#include <vector>

#include "core.h"

#include "build/agent_chat.h"

namespace core {
namespace deploy {

struct CandidateFix;
struct TriedFix;

// The menu as the model sees it, and the schema that keeps its answer valid.
struct GuidedMenu {
  std::string prefix, suffix, text;
  Json schema;  // choiceSchema(maxChoice)
  long long maxChoice = 0;
};
GuidedMenu buildGuidedMenu(const Json& recipe, const Json& report, const std::vector<TriedFix>& tried,
                           const std::vector<CandidateFix>& fixes);

struct GuidedPick {
  bool valid = false;  // a numbered fix
  bool stop = false;   // the stop entry
  std::string fixId, why, stopText;
};
GuidedPick parseGuidedPick(const std::string& raw, const std::vector<CandidateFix>& fixes);

// One guided request shape for every builder model, from the catalog thinking block.
struct GuidedAsk {
  std::string reasoningEffort;  // or empty
  bool enableThinking = false;
  bool hasBudget = false;
  long long thinkingBudget = 0;
  long long maxTokens = 200;
};
GuidedAsk guidedAskParams(const Json& builderThinking);

struct GuidedAttempt {
  std::string outcome;  // acted, stopped
  std::string summary;  // the user's words
  std::vector<TriedFix> tried;
  long long swaps = 0, toolCalls = 0;
  double cachedTokens = -1;
};
// One guided pass: match, auto-apply or ask, run the steps. Verify and retry stay with the caller.
GuidedAttempt runGuidedAttempt(Core& core, int routerPort, const std::string& recipeId,
                              const std::string& builderModel, const Json& report,
                              const std::vector<TriedFix>& tried, long long timeoutMs,
                              const std::function<void(const std::string&)>& log, AttemptContext& context);

}  // namespace deploy
}  // namespace core
