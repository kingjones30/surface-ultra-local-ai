// GitHub Copilot as the repair model. Its program runs in a container of this app (contain.h): it sees its own folder
// and nothing else of the PC, reaches GitHub or one model on this PC, and changes a set-up only through the builder's
// fourteen tools.
#pragma once
#include <functional>
#include <string>
#include <vector>

#include "core.h"

#include "build/agent_tools.h"

#include "build/run.h"

namespace core {
namespace deploy {

// What follows copilot.exe on its command line.
std::vector<std::wstring> copilotArguments(const std::string& model, const std::string& prompt);
// The two files its folder holds. {bridge} stands for the address of the container's way out, known once it is open.
std::string toolsFile();
std::string modelsFile(const Json& recipe);

struct CopilotSaid {
  long long toolCalls = 0;
  std::string summary;  // its last words, or why there are none
};
// Reads the JSON lines it prints. Any other line counts as an error message.
CopilotSaid readCopilotOutput(const std::string& output, bool timedOut);
// The reason another attempt would end the same way, in words for the user; empty when another one may help.
std::string copilotCannotWork(const std::string& text);

// The models that Copilot's program knows, as its own help lists them: {ok, models} or {ok, error}.
Json copilotModels(Core& core);

struct CopilotOptions {
  std::string recipeId, model;  // model: one of Copilot's own, or a recipe id for a model on this PC
  long long maxAttempts = 5;
  ToolUse tools;
};
struct CopilotSink {
  std::function<void(const Json&)> emit;
  std::function<void(const std::string&)> log;
  os::Cancel cancel;
  std::function<long long()> budgetLeftMs;
};
class CopilotRepairer : public Repairer {
 public:
  CopilotRepairer(Core& core, CopilotOptions options, CopilotSink sink);
  bool repair(Json& report, std::string& summary) override;

 private:
  struct Attempt {
    CopilotSaid said;
    std::string cannotWork;  // ends the repair
    bool failed = false;
  };
  Attempt attempt(const Json& report);

  Core& core_;
  CopilotOptions options_;
  CopilotSink sink_;
};

}  // namespace deploy
}  // namespace core
