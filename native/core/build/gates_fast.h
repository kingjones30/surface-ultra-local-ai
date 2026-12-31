// The gates that read this PC: files, the router, loading, and a first chat.
#pragma once
#include <string>

#include "json.h"

namespace core {
namespace deploy {

struct GateCtx;

// Every recipe file present, same size, same SHA-256.
Json gateFiles(GateCtx& ctx);
// The router answers /health and lists the recipe's model.
Json gateRouter(GateCtx& ctx);
// The model reaches loaded before the deadline.
Json gateLoad(GateCtx& ctx);
// The model answers one question with non-empty text.
Json gateChat(GateCtx& ctx);
// The 60-rule script the prompt-cache gate asks about twice.
std::string cacheScript();
// One chat message with a text content.
Json chatMessage(const std::string& role, const std::string& text);

}  // namespace deploy
}  // namespace core
