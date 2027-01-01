// The gates that measure the model: cache reuse, speed, quality, long answers, and Copilot.
#pragma once
#include "json.h"

namespace core {
namespace deploy {

struct GateCtx;

// Turn 2 reuses turn 1's prefix through the router's cache.
Json gatePromptCache(GateCtx& ctx);
// The model reaches its expected tokens a second.
Json gateSpeed(GateCtx& ctx);
// Fixed answers and one tool call come back right.
Json gateQuality(GateCtx& ctx);
// A long answer streams to its token cap.
Json gateLongAnswer(GateCtx& ctx);
// The app database names the registered Copilot model and this router's URL.
Json gateCopilot(GateCtx& ctx);

}  // namespace deploy
}  // namespace core
