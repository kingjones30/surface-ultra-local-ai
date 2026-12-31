// The script deploy itself: steps, gates, reports, and undoing its own changes.
#pragma once
#include <functional>
#include <string>
#include <vector>

#include "core.h"

namespace core {
namespace deploy {

// Who repairs a build that failed: a model on this PC or Copilot. A script build has none and stops.
struct Repairer {
  virtual ~Repairer() = default;
  // False when the gates still fail: fills summary with the reason in the user's words.
  virtual bool repair(Json& report, std::string& summary) = 0;
};
class ScriptRepairer : public Repairer {
 public:
  bool repair(Json&, std::string& summary) override {
    summary =
        "A script deploy stops at the first failed check. Deploy again with a model on this PC or with "
        "Copilot to have it repaired.";
    return false;
  }
};

// The live PC: ARM64, NVIDIA GPU, memory, free disk and the engine, as the scripts see them.
Json checkPcLive(const Core& core);
bool filesPresentLive(const Core& core, const std::string& recipe);

// The same gates once more after a repair, told to the page like the first time.
Json measureAgain(Core& core, const Json& report, bool strictSpeed, const std::function<void(const Json&)>& emit,
                  const std::function<bool()>& stopped);

struct DeployOptions {
  std::string recipe;
  long long timeBudgetMin = 90;
  bool registerCopilot = true, dryRun = false;
  // Empty: script deploy. Set by build:start for the local agent.
  std::string builderModel, builderMode;  // mode: auto | agent | guided
  // Empty: not the Copilot path. Set by build:start for Copilot repair.
  std::string model;
  long long maxAttempts = 5;
  bool tuneSpeed = false;  // a slow reading fails instead of warning
};
struct DeploySink {
  std::function<void(const Json&)> emit;  // one BuildEvent (wire shape)
  std::function<void(const std::string&)> log;
  os::Cancel cancel;  // ends the deploy between steps
};
struct ToolResult {
  bool ok = false;
  std::string detail, base;
};
// Every step the deploy takes, so tests can run it without a PC. Empty functions use the real ones.
struct DeployDeps {
  std::function<Json()> checkPc;
  std::function<bool(const std::string&)> filesPresent;
  std::function<ToolResult(const std::string&)> downloadRecipe;
  std::function<ToolResult()> startRouter;
  std::function<ToolResult(const std::string&)> registerCopilot;
  std::function<Json(const std::string&, const std::vector<std::string>&)> runGates;
  std::function<std::wstring(const Json&, const std::string&)> writeReport;
  std::function<long long()> rollback;
};
struct DeployOutcome {
  bool pass = false;
  std::string summary;
  Json report;  // Null when nothing was measured
};
class Deploy {
 public:
  Deploy(Core& core, DeployOptions options, DeploySink sink, DeployDeps deps = {});
  void setRepairer(Repairer* repairer) { repairer_ = repairer; }
  DeployOutcome run();

 private:
  Core& core_;
  DeployOptions options_;
  DeploySink sink_;
  DeployDeps deps_;
  Repairer* repairer_ = nullptr;
  ScriptRepairer scriptRepairer_;
  double startedMs_ = 0;
  bool closed_ = false;
  long long floor_ = 0;  // rollback stays above the journal entries of earlier builds
  Json last_;            // last measured report; Null until one
  void fillDefaults();
  bool expired() const;
  void emitStep(const std::string& step, const std::string& status, const std::string& detail);
  void emitStepGate(const Json& progress);
  // Runs and logs one step with start/ok/fail events.
  ToolResult step(const std::string& name, const std::function<ToolResult()>& fn);
  Json measure(const std::string& label, const std::vector<std::string>& gates);
  long long safeRollback();
  std::wstring saveReport(const Json& report);
  DeployOutcome finish(bool pass, const std::string& summary, const Json& report);
  DeployOutcome fail(const std::string& summary);
  DeployOutcome emitDryRun();
  std::wstring modelsDir() const;
  int routerPort() const;
};

// What a build would do, one step per line, for a dry run.
std::string planOf(const DeployOptions& options);

}  // namespace deploy
}  // namespace core
