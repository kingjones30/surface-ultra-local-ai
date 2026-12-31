// The shared pieces of the measured gates: results, text answers, and waiting between polls.
#include "build/gates_common.h"

#include <chrono>
#include <string>
#include <thread>
#include <vector>

#include "core.h"
#include "logic.h"
#include "loopback.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {
namespace deploy {

// ---- gates

Json gateDone(const string& id, const string& status, const Json& measured, const Json& threshold,
              const string& detail, double startedMs) {
  return Json::object({{"id", id},
                       {"status", status},
                       {"measured", measured},
                       {"threshold", threshold},
                       {"detail", detail},
                       {"durationMs", os::nowMs() - startedMs}});
}

// The router's port, from the settings.
int routerPortOf(GateCtx& ctx) { return ctx.core->settings().routerPort; }

// Poll options that end the wait when the build stops.
HttpOptions beatOf(GateCtx& ctx, int timeoutMs) {
  HttpOptions options;
  options.timeout_ms = timeoutMs;
  if (ctx.stop) {
    auto stop = ctx.stop;
    options.beat = [stop]() { return !stop(); };
  }
  return options;
}

HttpJson requestJson(GateCtx& ctx, const string& method, const string& path, const Json& body, int timeoutMs) {
  HttpJson out;
  const string text = body ? body.dump() : string();
  const HttpAnswer a = loopback_http(method.c_str(), routerPortOf(ctx), path, text, beatOf(ctx, timeoutMs));
  out.status = a.status;
  out.timedOut = a.timed_out;
  if (a.status == 0) {
    out.error = a.timed_out ? "timed out" : "could not connect";
    return out;
  }
  if (!a.body.empty()) Json::parse(a.body, out.json);
  return out;
}

string round1(double n) {
  string out = std::to_string(std::round(n * 10) / 10);
  while (!out.empty() && out.back() == '0') out.pop_back();
  if (!out.empty() && out.back() == '.') out.pop_back();
  return out;
}

string percent(double part) { return round1(part * 100) + "%"; }

// usage.prompt_tokens, or -1 when the answer did not report it.
double promptTokensOf(const Json& body) {
  const Json& usage = body["usage"];
  if (!usage.is(Json::Object)) return -1;
  const Json& n = usage["prompt_tokens"];
  if (!n.is(Json::Number) || !std::isfinite(n.number())) return -1;
  return n.number();
}

// llama.cpp reports a reused prefix as usage.prompt_tokens_details.cached_tokens or timings.cache_n.
double cachedTokensOf(const Json& body) {
  const Json& usage = body["usage"];
  if (usage.is(Json::Object)) {
    const Json& details = usage["prompt_tokens_details"];
    if (details.is(Json::Object) && details["cached_tokens"].is(Json::Number) &&
        std::isfinite(details["cached_tokens"].number()))
      return details["cached_tokens"].number();
  }
  const Json& timings = body["timings"];
  if (timings.is(Json::Object) && timings["cache_n"].is(Json::Number) &&
      std::isfinite(timings["cache_n"].number()))
    return timings["cache_n"].number();
  return -1;
}

string partText(const Json& part) {
  if (part.is(Json::String)) return part.string();
  if (part.is(Json::Object) && part["text"].is(Json::String)) return part["text"].string();
  return {};
}

// The answer text, whether content is one string or a list of parts.
string messageText(const Json& message) {
  if (!message.is(Json::Object)) return {};
  const Json& content = message["content"];
  if (content.is(Json::String)) return app::trim(content.string());
  if (content.is(Json::Array)) {
    string out;
    for (const Json& part : content.items()) out += partText(part);
    return app::trim(out);
  }
  return {};
}

Json choiceMessage(const Json& body) {
  if (!body.is(Json::Object) || !body["choices"].is(Json::Array) || body["choices"].items().empty()) return {};
  const Json& first = body["choices"].items()[0];
  if (!first.is(Json::Object)) return {};
  return first["message"];
}

// Router model state. Empty means the id is not listed.
// True when config/local-models.ini has a [recipe] section.
bool presetsFileLists(const Core& core, const string& recipe) {
  string raw;
  if (!os::readFile(os::join(core.places.repo, L"config\\local-models.ini"), raw, 1 << 20)) return false;
  size_t at = 0;
  while (at <= raw.size()) {
    size_t end = raw.find('\n', at);
    if (end == string::npos) end = raw.size();
    if (app::trim(raw.substr(at, end - at)) == "[" + recipe + "]") return true;
    if (end == raw.size()) break;
    at = end + 1;
  }
  return false;
}

bool stoppedEarly(GateCtx& ctx) { return ctx.stop && ctx.stop(); }

void sleepPoll(GateCtx& ctx) {
  const int slice = std::min(ctx.loadPollMs, 100);
  for (int left = ctx.loadPollMs; left > 0 && !stoppedEarly(ctx); left -= slice) {
    std::this_thread::sleep_for(std::chrono::milliseconds(std::min(left, slice)));
  }
}

Pattern compileExpect(const string& pattern) {
  try {
    return Pattern(pattern);
  } catch (const std::invalid_argument& e) {
    fail("A pattern of the standard cannot be read: " + string(e.what()) + ": " + pattern);
  }
}

}  // namespace deploy
}  // namespace core
