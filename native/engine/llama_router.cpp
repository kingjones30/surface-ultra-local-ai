// Engine driver for llama.cpp's llama-server in router mode, the engine Super Ultra uses today. Nothing outside this
// file knows about its web addresses or its field names. It only talks to a router that runs; starting and stopping
// one is the core's work (core/router.cpp).
#define SU_ENGINE_BUILD
#include "llama_router.h"

#include <chrono>
#include <cmath>
#include <map>
#include <thread>

#include "chat_stream.h"
#include "json.h"
#include "loopback.h"
#include "su_engine.h"

using namespace std::chrono_literals;
using std::string;
using std::string_view;
using Clock = std::chrono::steady_clock;

struct su_engine {
  int port = 9930;
};

namespace {

thread_local string t_error;
su_status fail(su_status s, string why) {
  t_error = std::move(why);
  return s;
}

su_status silent(const su_engine* e, const HttpAnswer& a) {
  if (a.cancelled) return fail(SU_CANCELLED, "Stopped.");
  if (a.foreign) return fail(SU_FAILED, foreign_port(e->port));
  if (a.timed_out) return fail(SU_TIMEOUT, "The engine did not answer in time.");
  return fail(SU_NOT_RUNNING, "The router is not answering on port " + std::to_string(e->port)
      + ". Start it from Home, then come back.");
}

su_status give(const Json& j, su_sink out, void* user) {
  const string s = j.dump();
  out(user, s.data(), s.size());
  return SU_OK;
}

int tell(su_events events, void* user, su_event kind, string_view s) {
  return events ? events(user, kind, s.data(), s.size()) : 0;
}

// ---- one model in the router's own list

bool lists(const Json& list, string_view word) {
  for (const Json& v : list.items()) {
    if (v.string() == word) return true;
  }
  return false;
}

string stateOf(const Json& m) {
  const string& word = m["status"]["value"].string();
  if (word == "loaded" || word == "sleeping") return "loaded";
  if (word == "loading" || word == "failed") return word;
  return m["status"]["failed"].boolean() ? "failed" : "unloaded";
}

string failureOf(const Json& m) {
  const Json& s = m["status"];
  for (const char* key : {"error", "failed_reason", "message"}) {
    if (!s[key].string().empty()) return s[key].string();
  }
  if (stateOf(m) != "failed") return {};
  if (!s["exit_code"].is(Json::Number)) return "The model failed to load.";
  return "The model process exited with code " + std::to_string(s["exit_code"].integer()) + ".";
}

// What follows a flag on the model's command line, or a name in its preset.
string setting(const Json& m, string_view flag, string_view name) {
  const auto& args = m["status"]["args"].items();
  for (size_t i = 0; i + 1 < args.size(); i++) {
    if (args[i].string() == flag) return args[i + 1].string();
  }
  const string& preset = m["status"]["preset"].string();
  const string start = "\n" + string(name) + " = ";
  const size_t at = preset.find(start);
  if (at == string::npos) return {};
  const size_t from = at + start.size();
  return preset.substr(from, preset.find('\n', from) - from);
}

bool readsImages(const Json& m) {
  if (lists(m["architecture"]["input_modalities"], "image") || lists(m["sidecars"], "mmproj")) return true;
  return m["modalities"]["vision"].boolean() || !setting(m, "--mmproj", "mmproj").empty();
}

// SU_OK with the model's entry, or why there is none.
su_status find(const su_engine* e, const string& id, Json& out) {
  const HttpAnswer a = loopback_http("GET", e->port, "/models");
  if (a.status == 0) return silent(e, a);
  Json j;
  if (a.status != 200 || !Json::parse(a.body, j)) return fail(SU_FAILED, http_error(a));
  for (const Json& m : j["data"].items()) {
    if (m["id"].string() != id) continue;
    out = m;
    return SU_OK;
  }
  return fail(SU_NOT_FOUND, "The engine does not have a model called " + id + ".");
}

Json props(const su_engine* e, int timeoutMs) {
  Json j;
  const HttpAnswer a = loopback_http("GET", e->port, "/props", {}, {timeoutMs});
  if (a.status != 200 || !Json::parse(a.body, j)) return {};
  return j;
}

// ---- the interface

su_status create(const char* config, su_sink, void*, su_engine** out) {
  Json c;
  if (!out || !config || !Json::parse(config, c) || !c.is(Json::Object)) {
    return fail(SU_BAD_REQUEST, "The engine settings are not valid JSON.");
  }
  const int port = c["port"].integer(9930);
  if (port < 1 || port > 65535) return fail(SU_BAD_REQUEST, "The router port is not valid.");
  *out = new su_engine{port};
  return SU_OK;
}

void destroy(su_engine* e) { delete e; }

su_status describe(su_engine* e, su_sink out, void* user) {
  const Json can = Json::object({{"prompt_cache", true}, {"images", true}, {"tools", true}, {"thinking", true},
      {"in_process", false}, {"starts", false}});
  return give(Json::object({{"name", "llama.cpp"}, {"version", props(e, 1500)["build_info"].string()},
      {"capabilities", can}}),
      out, user);
}

su_status start(su_engine* e, su_events, void*) {
  const HttpAnswer a = loopback_http("GET", e->port, "/health", {}, {3000});
  return a.status == 200 ? SU_OK : silent(e, a);
}

su_status stop(su_engine* e) {
  if (loopback_http("GET", e->port, "/health", {}, {3000}).status != 200) return SU_OK;
  return fail(SU_UNSUPPORTED, "The router is a program of its own. Stop it from Home.");
}

su_status state(su_engine* e, su_sink out, void* user) {
  static thread_local std::map<int, int> slots;  // by port; it does not change while a router runs
  Json models = Json::array(), list;
  const HttpAnswer a = loopback_http("GET", e->port, "/models", {}, {900});
  if (a.timed_out) return fail(SU_TIMEOUT, "The engine did not answer in time.");
  if (a.status != 200 || !Json::parse(a.body, list) || !list["data"].is(Json::Array)) {
    slots.erase(e->port);
    return give(Json::object({{"running", false}, {"slots", 0}, {"models", models}}), out, user);
  }
  int& count = slots[e->port];
  if (!count) count = props(e, 900)["max_instances"].integer(1);
  for (const Json& m : list["data"].items()) {
    if (m["id"].string().empty()) continue;
    const int context = atoi(setting(m, "--ctx-size", "ctx-size").c_str());
    Json x = Json::object({{"id", m["id"].string()}, {"state", stateOf(m)}, {"images", readsImages(m)},
        {"context", context}});
    if (const string why = failureOf(m); !why.empty()) x.set("error", why);
    models.push(std::move(x));
  }
  return give(Json::object({{"running", true}, {"slots", count}, {"models", models}}), out, user);
}

su_status load(su_engine* e, const char* model, su_events events, void* user) {
  Json want, m;
  if (!model || !Json::parse(model, want) || want["id"].string().empty()) {
    return fail(SU_BAD_REQUEST, "The model description has no id.");
  }
  const string id = want["id"].string();
  if (const su_status s = find(e, id, m)) return s;
  if (stateOf(m) == "loaded") return SU_OK;
  const auto goesOn = [&] { return !tell(events, user, SU_EVENT_PROGRESS, R"({"stage":"load"})"); };
  const HttpAnswer a = loopback_http("POST", e->port, "/models/load", Json::object({{"model", id}}).dump(),
      {60000, goesOn});
  if (a.status == 0) return silent(e, a);
  if (a.status != 200 && stateOf(m) != "loading")
    return fail(a.status == 404 ? SU_NOT_FOUND : SU_FAILED, http_error(a));
  // The answer only accepts the request. A "failed" from an earlier try is not believed in the first seconds.
  for (const auto began = Clock::now(); Clock::now() - began < 5min; std::this_thread::sleep_for(200ms)) {
    if (!goesOn()) return fail(SU_CANCELLED, "Stopped waiting. The model may still finish loading.");
    if (const su_status s = find(e, id, m)) return s;
    const string now = stateOf(m);
    if (now == "loaded") return SU_OK;
    if (now != "loading" && Clock::now() - began > 4s) {
      return fail(SU_FAILED, id + " did not load. The engine's log has the details.");
    }
  }
  return fail(SU_TIMEOUT, id + " did not load in 5 minutes.");
}

su_status unload(su_engine* e, const char* name) {
  const string id = name ? name : "";
  Json m;
  if (const su_status s = find(e, id, m)) return s;
  if (stateOf(m) != "loaded" && stateOf(m) != "loading") return SU_OK;
  const HttpAnswer a = loopback_http("POST", e->port, "/models/unload", Json::object({{"model", id}}).dump(), {60000});
  if (a.status == 0) return silent(e, a);
  if (a.status != 200) return fail(SU_FAILED, http_error(a));
  for (int i = 0; i < 150; i++) {
    if (const su_status s = find(e, id, m)) return s;
    if (stateOf(m) == "unloaded" || stateOf(m) == "failed") return SU_OK;
    std::this_thread::sleep_for(200ms);
  }
  return fail(SU_TIMEOUT, id + " is still unloading.");
}

su_status chat(su_engine* e, const char* request, su_events events, void* user, su_chat_result* result) {
  if (result) {
    if (result->size < sizeof(su_chat_result)) return fail(SU_BAD_REQUEST, "su_chat_result.size is not set.");
    *result = {result->size, -1, -1, -1, -1, -1, -1, -1, {}};
  }
  Json body, m;
  if (const string problem = chat_body(request, body); !problem.empty()) return fail(SU_BAD_REQUEST, problem);
  if (const su_status s = find(e, body["model"].string(), m)) return s;
  for (const char* key : {"return_progress", "timings_per_token", "cache_prompt"}) body.set(key, true);
  const ChatOutcome r = stream_chat(e->port, body, events, user, result);
  if (r.silent) return silent(e, r.answer);
  return r.status == SU_OK ? SU_OK : fail(r.status, r.error);
}

string encoded(string_view s) {
  string out;
  for (const unsigned char c : s) {
    if (isalnum(c) || (c && strchr("._-", c))) {
      out += static_cast<char>(c);
    } else {
      char hex[4];
      snprintf(hex, sizeof hex, "%%%02X", c);
      out += hex;
    }
  }
  return out;
}

// It counts no requests and keeps no time of the last use, so those stay out.
su_status stats(su_engine* e, const char* id, su_sink out, void* user) {
  // autoload=false: without it the question itself loads the model, and unloads another one to make room.
  const string path = "/metrics?autoload=false&model=" + encoded(id ? id : "");
  const HttpAnswer a = loopback_http("GET", e->port, path, {}, {4000});
  if (a.status == 0) return silent(e, a);
  if (a.status != 200 || a.body.find("llamacpp:") == string::npos) {
    return fail(SU_UNSUPPORTED, "The router serves no counters for this model.");
  }
  Json j = Json::object();
  if (const double speed = router_speed(a.body); !std::isnan(speed)) j.set("per_second", speed);
  return give(j, out, user);
}

const char* lastError(su_engine*) { return t_error.c_str(); }

const su_engine_api kApi = {sizeof(su_engine_api), SU_ENGINE_ABI, create, destroy, describe, start, stop,
                            state, load, unload, chat, nullptr, lastError, stats};

// One line of /metrics: its name without labels, and its value. False: it has none.
bool metric(string_view line, string_view& name, double& value) {
  while (!line.empty() && (line.back() == '\r' || line.back() == ' ')) line.remove_suffix(1);
  const size_t end = line.find_first_of("{ "), at = line.rfind(' ');
  if (line.empty() || line[0] == '#' || end == string_view::npos || at == string_view::npos) return false;
  const string number(line.substr(at + 1));
  char* stop = nullptr;
  value = strtod(number.c_str(), &stop);
  name = line.substr(0, end);
  return !number.empty() && !*stop && std::isfinite(value);
}

}  // namespace

// The speed it writes at now, while that is above zero, else the average since the model was loaded.
double router_speed(string_view text) {
  double now = 0, tokens = 0, seconds = 0;
  while (!text.empty()) {
    const size_t end = text.find('\n');
    string_view name;
    double value = 0;
    if (metric(text.substr(0, end), name, value)) {
      if (name == "llamacpp:predicted_tokens_seconds") now = value;
      if (name == "llamacpp:tokens_predicted_total") tokens = value;
      if (name == "llamacpp:tokens_predicted_seconds_total") seconds = value;
    }
    text.remove_prefix(end == string_view::npos ? text.size() : end + 1);
  }
  const auto rounded = [](double v) { return std::floor(v * 10 + .5) / 10; };
  if (now > 0) return rounded(now);
  return tokens > 0 && seconds > 0 ? rounded(tokens / seconds) : NAN;
}

const su_engine_api* llama_router_api() { return &kApi; }

#ifdef SU_ENGINE_DLL
extern "C" const su_engine_api* su_engine_get(uint32_t abi) { return abi == SU_ENGINE_ABI ? &kApi : nullptr; }
#endif
