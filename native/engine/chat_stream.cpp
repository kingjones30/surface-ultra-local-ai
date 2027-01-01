#include "chat_stream.h"

#include <chrono>
#include <cstring>
#include <map>

using std::string;
using std::string_view;
using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;

namespace {

struct ToolCall {
  string id, name, arguments;
};

// Reads the server's events and passes them on. Every member function returns false when the caller wants to stop.
class Reader {
 public:
  Reader(su_events events, void* user, su_chat_result* result) : events_(events), user_(user), result_(result) {}

  bool bytes(const char* p, size_t n) {
    pending_.append(p, n);
    size_t from = 0;
    for (size_t end; (end = pending_.find('\n', from)) != string::npos; from = end + 1) {
      string_view line(pending_.data() + from, end - from);
      if (line.ends_with('\r')) line.remove_suffix(1);
      if (!line.starts_with("data:")) continue;
      line.remove_prefix(5);
      while (line.starts_with(' ')) line.remove_prefix(1);
      if (!event(line)) return false;
    }
    pending_.erase(0, from);
    return true;
  }
  // Called between the server's events, so that stopping is quick also while it says nothing.
  bool beat() {
    if (Clock::now() - told_ < 250ms) return true;
    return tell(SU_EVENT_PROGRESS, started_ ? R"({"stage":"wait"})" : R"({"stage":"prompt"})");
  }
  bool toolCalls() {
    for (const auto& [index, t] : tools_) {
      const Json call = Json::object({{"id", t.id}, {"name", t.name}, {"arguments", t.arguments}});
      if (!tell(SU_EVENT_TOOL_CALL, call.dump())) return false;
    }
    return true;
  }
  bool done = false, stopped = false;
  string error;

 private:
  bool tell(su_event kind, const string& s) {
    told_ = Clock::now();
    if (!stopped && events_ && events_(user_, kind, s.data(), s.size())) stopped = true;
    return !stopped;
  }

  bool event(string_view data) {
    Json j;
    if (data == "[DONE]") {
      done = true;
      return true;
    }
    if (!Json::parse(data, j)) return true;
    if (j["error"]) {
      error = j["error"]["message"].string("The engine reported an error.");
      return true;
    }
    if (const Json& p = j["prompt_progress"]; p && !started_) {
      const Json progress = Json::object({{"stage", "prompt"}, {"done", p["processed"]}, {"total", p["total"]}});
      if (!tell(SU_EVENT_PROGRESS, progress.dump())) return false;
    }
    if (result_ && !numbers(j)) return false;
    return j["choices"].items().empty() || piece(j["choices"].items()[0]);
  }

  bool numbers(const Json& j) {
    if (const Json& t = j["timings"]) {
      const int cached = t["cache_n"].integer(-1), fresh = t["prompt_n"].integer(-1);
      result_->cached_tokens = cached;
      if (fresh >= 0) result_->prompt_tokens = fresh + (cached > 0 ? cached : 0);
      result_->generated_tokens = t["predicted_n"].integer(-1);
      result_->draft_tokens = t["draft_n"].integer(-1);
      result_->draft_accepted = t["draft_n_accepted"].integer(-1);
      result_->prompt_ms = t["prompt_ms"].number(-1);
      result_->generate_ms = t["predicted_ms"].number(-1);
    }
    // A server that counts the whole answer says it once, at the end. That count is the one everybody means.
    if (const Json& u = j["usage"]; u["prompt_tokens"].is(Json::Number)) {
      result_->prompt_tokens = u["prompt_tokens"].integer(-1);
      result_->cached_tokens = u["prompt_tokens_details"]["cached_tokens"].integer(-1);
      result_->generated_tokens = u["completion_tokens"].integer(-1);
    }
    const int written = result_->generated_tokens;
    if (!j["timings"] || !started_ || written < 2 || result_->generate_ms <= 0 || Clock::now() - speedAt_ < 250ms)
      return true;
    speedAt_ = Clock::now();
    const double speed = written * 1000 / result_->generate_ms;
    return tell(SU_EVENT_PROGRESS, Json::object({{"stage", "write"}, {"done", written}, {"per_second", speed}}).dump());
  }

  bool piece(const Json& choice) {
    const Json& delta = choice["delta"];
    if (const string& why = choice["finish_reason"].string(); !why.empty() && result_) {
      strncpy_s(result_->finish, why.c_str(), _TRUNCATE);
    }
    for (const auto& [key, kind] : {std::pair{"reasoning_content", SU_EVENT_THINKING}, {"content", SU_EVENT_TEXT}}) {
      const string& s = delta[key].string();
      if (s.empty()) continue;
      started_ = true;
      if (!tell(kind, s)) return false;
    }
    for (const Json& t : delta["tool_calls"].items()) {
      started_ = true;
      ToolCall& call = tools_[t["index"].integer()];
      if (const string& id = t["id"].string(); !id.empty()) call.id = id;
      call.name += t["function"]["name"].string();
      call.arguments += t["function"]["arguments"].string();
    }
    return true;
  }

  su_events events_;
  void* user_;
  su_chat_result* result_;
  string pending_;
  std::map<int, ToolCall> tools_;
  bool started_ = false;
  Clock::time_point told_ = Clock::now(), speedAt_ = told_;
};

su_status statusFor(int http) {
  switch (http) {
    case 400: return SU_BAD_REQUEST;
    case 404: return SU_NOT_FOUND;
    case 503: return SU_BUSY;
    default: return SU_FAILED;
  }
}

}  // namespace

string foreign_port(int port) {
  return "The program on port " + std::to_string(port)
      + " belongs to another Windows account, so nothing was sent to it. " "Choose another port in Settings.";
}

string http_error(const HttpAnswer& a) {
  Json j;
  if (Json::parse(a.body, j)) {
    for (const string& s : {j["error"].string(), j["error"]["message"].string(), j["message"].string()}) {
      if (!s.empty()) return s;
    }
  }
  return "The engine answered HTTP " + std::to_string(a.status) + ".";
}

string chat_body(const char* request, Json& body) {
  Json in;
  if (!request || !Json::parse(request, in) || in["model"].string().empty() || in["messages"].items().empty()) {
    return "The chat request needs a model and at least one message.";
  }
  body = Json::object({{"model", in["model"]}, {"messages", in["messages"]}, {"stream", true}});
  for (const char* key : {"tools", "tool_choice", "temperature", "top_p", "seed", "max_tokens", "stop"}) {
    if (in[key]) body.set(key, in[key]);
  }
  if (const string& thinking = in["thinking"].string(); !thinking.empty()) {
    Json kwargs = Json::object({{"enable_thinking", thinking != "off"}});
    if (thinking != "off" && thinking != "on") kwargs.set("reasoning_effort", thinking);
    body.set("chat_template_kwargs", kwargs);
  }
  return {};
}

ChatOutcome stream_chat(int port, const Json& body, su_events events, void* user, su_chat_result* result) {
  Reader reader(events, user, result);
  HttpOptions options;
  options.timeout_ms = 0;  // the first words wait for the model to load; the caller can stop at any moment
  options.beat = [&] { return reader.beat(); };
  options.chunk = [&](const char* p, size_t n) { return reader.bytes(p, n); };
  const HttpAnswer a = loopback_http("POST", port, "/v1/chat/completions", body.dump(), options);
  if (a.cancelled || reader.stopped) return {SU_CANCELLED, "Stopped."};
  if (a.foreign) return {SU_FAILED, foreign_port(port)};
  if (a.status == 0) return {a.timed_out ? SU_TIMEOUT : SU_NOT_RUNNING, "The engine did not answer.", true, a};
  if (a.status != 200) return {statusFor(a.status), http_error(a)};
  if (!reader.error.empty()) return {SU_FAILED, reader.error};
  if (!reader.done) return {SU_FAILED, "The engine stopped in the middle of the answer."};
  if (!reader.toolCalls()) return {SU_CANCELLED, "Stopped."};
  return {SU_OK, {}};
}
