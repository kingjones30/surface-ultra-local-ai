// The fixes table for the local builder: code diagnoses, the model chooses.
//
// A 12B model cannot drive an open session, so the program does the thinking a small model
// is bad at: this table turns a failing gate id plus a pattern in the gate detail into an
// ordered list of candidate fixes. Each fix is exact tool calls with exact arguments. The
// model only picks one number from a short menu; the program runs the steps through the same
// tool layer Copilot uses. Every tool named here is callable and every preset key/value allowed.
#pragma once
#include <string>
#include <vector>

#include "core.h"

namespace core {
namespace deploy {

// One exact tool call. `recipe` is ambient (the recipe being built) and filled in by the runner.
struct FixStep {
  std::string tool;
  Json args;
};
struct CandidateFix {
  // Stable id, recorded in "already tried" so a fix is never repeated in one build.
  std::string id;
  // One menu line, e.g. 'Reload the router presets (start_router)'.
  std::string title;
  // One clause saying why, e.g. 'the router still lists the older presets file'.
  std::string why;
  // Exact tool calls in order. run_gates is appended by the runner, not listed here.
  std::vector<FixStep> steps;
  // True when code applies this fix without asking the model (exactly one safe fix).
  bool autoApply = false;
  // Set for "stop and tell the user": steps is empty and the runner stops with this sentence.
  std::string stop;
};
struct TriedFix {
  std::string id;
  // What the fix changed, e.g. 'ctx-size 131072 (load still out of memory)'.
  std::string changed;
};
struct MatchedFixes {
  // The gate the program is repairing.
  std::string gate;
  // Ordered candidates. Empty only when the gate id itself is unknown.
  std::vector<CandidateFix> fixes;
};

// Order matters: specific rows first, the row for the gate's general case last.
// Every row's first fix keeps the exact words the tools and gates print.
MatchedFixes matchFixes(const Json& report, const std::vector<TriedFix>& tried);

// Fill the table's placeholders from live state ($halfCtx, $revertKey/$catalogValue, $draftUp/$draftDown,
// $ubatchUp; $pinnedSaveAs is filled in from check_recipe_files when the fix runs). Null when the fix
// cannot run as written (already at the limit, nothing to revert, no trusted replacement).
struct ResolvedSteps {
  std::vector<FixStep> steps;  // empty + null when skipped
  bool skipped = false;
  std::string reason;
};
ResolvedSteps resolveSteps(const CandidateFix& fix, const Json& recipe, const Json& overrides);

}  // namespace deploy
}  // namespace core
