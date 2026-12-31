// The words the local agent loop sends the builder model. The system prompt is the same instruction Copilot gets,
// byte-stable for one recipe so the prompt cache reuses it; only the user message carries the fresh measurement.
#pragma once
#include <string>
#include <vector>

#include "core.h"

namespace core {
namespace deploy {

// The fourteen tools the builder model may call, in the order it sees them.
std::vector<std::string> agentToolNames();
// One comma-separated allow-list entry for the model runner.
std::string availableToolsArgument();
// The byte-stable system prompt for one recipe, plus the agent-only stop rules.
std::string buildAgentSystem(const Json& recipe);
// What one Copilot attempt gets: the same instruction with the failing report, no agent-only stop rules.
std::string buildCopilotPrompt(const Json& recipe, const Json& report);
// The changing user message: the failing report plus how many tool turns are left.
std::string buildAgentUser(const Json& report, long long turnsLeft);

}  // namespace deploy
}  // namespace core
