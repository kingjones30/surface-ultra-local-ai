// The Dashboard's rules: model modes, the fit check, router readings and the tray menu. No I/O here, so
// every rule has its own test. The .cpp adds the calls, which read the router over loopback.
#pragma once
#include <map>
#include <optional>
#include <string>
#include <vector>

#include "json.h"
#include "logic.h"

namespace dashboard_rules {

enum class Mode { Swap, Always, Iced };

// The mode of one model: anything but always or iced is on demand.
Mode modeOf(const std::map<std::string, std::string>& modes, const std::string& id);
const char* modeName(Mode mode);  // swap, always, iced
// Router --models-max for these modes: one slot per always-on model, plus one swap slot. most: as many as the user lets
// Super Ultra keep ready (the Router page), 0 when the modes alone decide.
int modelsMaxFor(const std::map<std::string, std::string>& modes, const std::vector<std::string>& ids, int most = 0);

// ---- fit: which models this PC keeps loaded together ----

struct FitRecipe {
  std::string id;
  double memoryGB = 0;
  int ctxSize = 0;  // the preset's ctx-size, 0 when unknown
  std::vector<std::pair<int, double>> fitGB;
};

// GPU memory (GB) at a context: straight line between the measured fitGB points; the catalog memory at the
// catalog context. NaN when unknown.
double memoryAtRecipe(const FitRecipe& recipe, int context);

struct Need {
  double need = app::kNone;
  std::string status = "unknown";  // full, reduced, too-big, unknown
};

// The memory a recipe needs on this PC: the largest context that fits. NaN need when unknown.
Need needOf(const FitRecipe& recipe, double budgetGB);

struct AlwaysFit {
  bool ok = false;
  double totalGB = app::kNone, alwaysGB = app::kNone, largestSwapGB = app::kNone, budgetGB = app::kNone;
  std::string problem;  // empty when it fits
};

// The Always-on gate: every always-on model plus the largest swap model must fit the budget together.
AlwaysFit checkAlwaysFit(const std::vector<FitRecipe>& recipes, const std::map<std::string, std::string>& modes,
                         double budgetGB);

struct Together {
  std::vector<std::string> ids;
  double totalGB = app::kNone;  // NaN when the budget is unknown
};

// The set of models this PC can keep loaded together: the smallest first, until the budget is full.
Together togetherCombo(const std::vector<FitRecipe>& recipes, double budgetGB);

struct LoadPlan {
  std::vector<std::string> unloadFirst;  // loaded swap-mode models to unload first
  std::string reason;                    // empty when the load can go straight ahead
};

struct Loaded {
  std::string id;
  Mode mode = Mode::Swap;
};

// Which models a load replaces. There is one swap slot: loading a swap model first unloads any other loaded
// swap model. Reloading an always-on model frees the swap slot only when every slot is taken.
LoadPlan planLoad(const std::string& targetId, Mode targetMode, const std::vector<Loaded>& loaded, int modelsMax);

// A model that needs more than the free dedicated GPU memory asks the AI services to unload their idle
// models first (they reload on their next request).
bool servicesShouldUnload(double needGB, bool hasNeed, double freeGB, bool hasFree,
                          const std::vector<std::string>& servicesLoaded);

// ---- router readings ----

struct RouterModelState {
  std::string id, state, error;  // error: empty when the router recorded none
  bool hasError = false;
};

// Every model in the router's /models list, with the load error the router recorded, when it did.
std::vector<RouterModelState> parseRouterModelStates(const Json& body);

struct PromSample {
  std::string name;
  std::map<std::string, std::string> labels;
  double value = 0;
};

// Prometheus samples with labels, one per line. Lines that are not samples are skipped.
std::vector<PromSample> parsePrometheus(const std::string& text);

struct ModelAnalytics {
  double requests = app::kNone, tokensPerSec = app::kNone;
  // The engine serves no request count and no last-used time, so those stay unknown; the page says why.
};

// Analytics from one model's own /metrics?model=<id> body: the serving gauge while it reads above zero,
// else the cumulative average from the token counters.
ModelAnalytics analyticsFromModelMetrics(const std::string& text);
// The generating slot's own eval speed. NaN when no slot is generating.
double tokensPerSecFromSlots(const Json& body);

// The last router-log line that names this model (as a whole id) and reports a failure. Empty when none.
std::string lastRouterLogError(const std::string& logText, const std::string& id);

// ---- tray menu ----

struct TrayModelLine {
  std::string id, title;
  Mode mode = Mode::Swap;
  bool loaded = false;
};

// Modes for the scripts: config/model-modes.json in the repo copy, the same pattern as config/overrides.json.
// Only always and iced are written; anything else is on demand. Whole or not at all.
std::string writeModesFile(const std::wstring& repoRoot, const std::map<std::string, std::string>& modes);

// The recipe id of dashboard:load/unload/set-mode: one safe token.
bool validRecipeId(std::string_view id);
// As JavaScript prints a number: 59 stays "59", 52.1 stays "52.1".
std::string jsNumber(double value);

}  // namespace dashboard_rules
