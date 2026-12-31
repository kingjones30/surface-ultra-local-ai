// The shared pieces of the measured gates: results, text answers, and waiting between polls.
#pragma once
#include <functional>
#include <string>
#include <vector>

#include "core.h"
#include "pattern.h"

namespace core {
namespace deploy {

struct GateCtx {
  Core* core = nullptr;
  Json recipe, standard;
  bool strictSpeed = false;  // a slow reading fails; otherwise it only warns
  int healthMs = 5000, modelsMs = 5000, chatMs = 120000, longMs = 900000;
  int loadPollMs = 250;
  int gateIndex = 0, gateTotal = 1;         // set by the runner before each gate
  std::function<void(const Json&)> onGate;  // top-level wire progress {id,status,index,total,...}
  std::function<bool()> stop;               // true ends the wait between polls
};
// One finished gate row, with the time it took.
Json gateDone(const std::string& id, const std::string& status, const Json& measured,
              const Json& threshold, const std::string& detail, double startedMs);

// One HTTP answer from the router, parsed as JSON. Never throws: a bad body is json null.
struct HttpJson {
  int status = 0;
  Json json;
  bool timedOut = false;
  std::string error;
};
// Sends one router request and parses its answer as JSON.
HttpJson requestJson(GateCtx& ctx, const std::string& method, const std::string& path, const Json& body,
                     int timeoutMs);
// One decimal, without trailing zeros, for words to the user.
std::string round1(double n);
std::string percent(double part);  // of 1
// usage.prompt_tokens, or -1 when the answer did not report it.
double promptTokensOf(const Json& body);
// llama.cpp reports a reused prefix as usage.prompt_tokens_details.cached_tokens or timings.cache_n.
double cachedTokensOf(const Json& body);
// The answer text, whether content is one string or a list of parts.
std::string messageText(const Json& message);
// The first choice's message, or Null when the answer has none.
Json choiceMessage(const Json& body);
// Router model state. Empty means the id is not listed.
// True when config/local-models.ini has a [recipe] section.
bool presetsFileLists(const Core& core, const std::string& recipe);
// True when the build was stopped while waiting between polls.
bool stoppedEarly(GateCtx& ctx);
// Waits between load polls, in slices so a stop lands fast.
void sleepPoll(GateCtx& ctx);
Pattern compileExpect(const std::string& pattern);  // of a standard; fails the call when it cannot be read

}  // namespace deploy
}  // namespace core
