// The gate order, the standards file, and the runner that measures them in turn.
#pragma once
#include <string>
#include <vector>

#include "core.h"

namespace core {
namespace deploy {

struct GateCtx;

Json loadStandard(const Core& core, const std::string& recipe);  // throws os::Failure on a bad file
// The standard gates except copilot: that registration does not exist yet.
std::vector<std::string> gatesBeforeCopilot(const Json& standard);
// Measures the named gates in order, skipping what an earlier failure stops,
// and folds them into one gates report.
Json runGateSet(GateCtx& ctx, const std::vector<std::string>& ids);
Json runGates(GateCtx& ctx);  // standard gates in order, with the same stops and skips

}  // namespace deploy
}  // namespace core
