// The Model Context Protocol as far as Copilot's program uses it: initialize, ping, tools/list and tools/call, each
// answered with one JSON body. No sessions, no streams, no batches.
#include "build/mcp.h"

#include <algorithm>
#include <exception>
#include <vector>

#include "logic.h"

using std::string;

namespace core {
namespace deploy {

namespace {

constexpr int kNotJson = -32700, kNotAMessage = -32600, kNoSuchMethod = -32601, kBadArguments = -32602;

Json failed(const Json& id, int code, const string& message) {
  return Json::object({{"jsonrpc", "2.0"}, {"id", id},
      {"error", Json::object({{"code", code}, {"message", message}})}});
}

Json done(const Json& id, const Json& result) {
  return Json::object({{"jsonrpc", "2.0"}, {"id", id}, {"result", result}});
}

// The client names the version it speaks, a date. This one is the same in all of them, so it gets its own back.
bool isVersion(const string& text) {
  return text.size() == 10 && std::all_of(text.begin(), text.end(), [](char c) {
    return (c >= '0' && c <= '9') || c == '-';
  });
}

Json welcome(const Json& id, const Json& params) {
  const string version = params["protocolVersion"].string();
  if (!isVersion(version)) return failed(id, kBadArguments, "initialize needs a protocolVersion");
  return done(id, Json::object({
      {"protocolVersion", version},
      {"capabilities", Json::object({{"tools", Json::object()}})},
      {"serverInfo", Json::object({{"name", "super-ultra-builder"}, {"version", "1.0.0"}})},
      {"instructions", "Set up a recipe only through these tools. Call run_gates after every change and use its report "
                       "as the result."}}));
}

Json toolList(const Json& id) {
  Json tools = Json::array();
  for (const ToolDef& tool : agentToolList())
    tools.push(Json::object({{"name", tool.name}, {"description", tool.description}, {"inputSchema", tool.schema}}));
  return done(id, Json::object({{"tools", tools}}));
}

}  // namespace

Json ToolTalk::call(const Json& id, const Json& params) {
  const string name = params["name"].string();
  if (name.empty()) return failed(id, kBadArguments, "a tool call needs a name");
  const Json& given = params["arguments"];
  if (!given.is(Json::Null) && !given.is(Json::Object))
    return failed(id, kBadArguments, "The arguments of " + name + " must be an object.");
  const Json args = given.is(Json::Object) ? given : Json::object();
  if (const string refused = checkToolCall(name, args); !refused.empty()) return failed(id, kBadArguments, refused);
  ToolOutcome outcome;
  try {
    std::lock_guard lock(one_);
    outcome = run_(name, args);
  } catch (const std::exception& e) {
    outcome = {false, e.what()};
  }
  Json result = Json::object({{"content", Json::array({Json::object(
      {{"type", "text"}, {"text", redactToolOutput(outcome.text)}})})}});
  if (!outcome.ok) result.set("isError", true);
  return done(id, result);
}

// Null for a notification: nobody waits for an answer to one.
Json ToolTalk::reply(const Json& message) {
  if (!message.is(Json::Object) || message["jsonrpc"].string() != "2.0" || message["method"].string().empty())
    return failed(message.is(Json::Object) ? message["id"] : Json(), kNotAMessage, "not a JSON-RPC 2.0 message");
  const Json& id = message["id"];
  if (id.is(Json::Null)) return Json();
  const string method = message["method"].string();
  const Json params = message["params"].is(Json::Object) ? message["params"] : Json::object();
  if (method == "ping") return done(id, Json::object());
  if (method == "initialize") return welcome(id, params);
  if (method == "tools/list") return toolList(id);
  if (method == "tools/call") return call(id, params);
  return failed(id, kNoSuchMethod, "Method not found");
}

ToolTalk::Reply ToolTalk::answer(std::string_view method, std::string_view body) {
  asked_++;
  // A client asks with GET whether there is a stream of news, and ends a session with DELETE: there is neither.
  if (method != "POST") return {405, {}};
  Json message;
  if (!Json::parse(string(body), message)) return {200, failed(Json(), kNotJson, "not JSON").dump()};
  const Json said = reply(message);
  if (said.is(Json::Null)) return {202, {}};
  return {200, said.dump()};
}

}  // namespace deploy
}  // namespace core
