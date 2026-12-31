// What a build would do, for a dry run.
#include "build/run.h"

using std::string;

namespace core {
namespace deploy {

string planOf(const DeployOptions& options) {
  const string minutes = std::to_string(options.timeBudgetMin) + " minutes";
  const string attempts = std::to_string(options.maxAttempts) + (options.maxAttempts == 1 ? " attempt" : " attempts");
  string repair = "If something fails, stop there and say what. No model repairs it.";
  if (!options.builderModel.empty()) {
    repair = "If something fails, let " + options.builderModel + " repair it, with up to " + attempts
        + ". It is downloaded first when it is not on this PC. The two models take turns in memory.";
  } else if (!options.model.empty()) {
    repair = "If something fails, let Copilot repair it (model: " + options.model + "), with up to " + attempts + ".";
  }
  return "1. Look at this PC: processor, graphics card, memory and free disk space.\n"
      "2. Download the files of " + options.recipe + " that are missing or incomplete.\n"
      "3. Start the model router.\n"
      "4. Load the model and measure it against its standard.\n"
      "5. " + repair + "\n"
      "6. " + (options.registerCopilot ? "Add the model to GitHub Copilot and check that it is there."
          : "Leave GitHub Copilot as it is.") + "\n"
      "7. If the standard is not met after " + minutes + ", undo every change.";
}

}  // namespace deploy
}  // namespace core
