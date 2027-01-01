// The builder's tools as Copilot's program asks for them.
#include "build/support.h"

#include <thread>

#include "build/mcp.h"

using std::string;
using std::vector;
using core::deploy::ToolOutcome;
using core::deploy::ToolTalk;

namespace {

string message(const char* method, const Json& params = Json(), const Json& id = Json(1)) {
  Json m = Json::object({{"jsonrpc", "2.0"}, {"method", method}});
  if (!id.is(Json::Null)) m.set("id", id);
  if (!params.is(Json::Null)) m.set("params", params);
  return m.dump();
}

Json ask(ToolTalk& talk, const string& body) {
  const ToolTalk::Reply reply = talk.answer("POST", body);
  Json answer;
  check(reply.status == 200 && Json::parse(reply.body, answer), "mcp: answered");
  return answer;
}

Json call(const char* name, const Json& args) { return Json::object({{"name", name}, {"arguments", args}}); }

int errorOf(const Json& answer) { return static_cast<int>(answer["error"]["code"].number(0)); }

}  // namespace

void testMcp() {
  vector<string> ran;
  ToolOutcome next{true, "done"};
  ToolTalk talk([&](const string& name, const Json& args) {
    ran.push_back(name + args.dump());
    if (next.text == "throw") throw os::Failure("it broke");
    return next;
  });
  check(talk.asked() == 0, "mcp: nothing asked yet");

  // Copilot asks for the tools only when the first answer says that there are some.
  const Json hello = ask(talk, message("initialize", Json::object({{"protocolVersion", "2025-06-18"}})));
  check(hello["result"]["capabilities"]["tools"].is(Json::Object), "mcp: says that it has tools");
  check(hello["result"]["protocolVersion"].string() == "2025-06-18", "mcp: speaks the client's version");
  check(errorOf(ask(talk, message("initialize", Json::object({{"protocolVersion", "<script>"}})))) == -32602,
        "mcp: a version is a date");
  check(errorOf(ask(talk, message("initialize"))) == -32602, "mcp: no version, no welcome");

  const Json listed = ask(talk, message("tools/list"));
  check(listed["result"]["tools"].items().size() == 14, "mcp: fourteen tools");
  for (const Json& tool : listed["result"]["tools"].items())
    check(!tool["name"].string().empty() && !tool["description"].string().empty() &&
              tool["inputSchema"].is(Json::Object), "mcp: a tool has a name, words and a schema");

  const Json said = ask(talk, message("tools/call", call("list_recipes", Json::object()), Json("seven")));
  check(said["id"].string() == "seven" && said["result"]["content"].items()[0]["text"].string() == "done" &&
            !said["result"]["isError"].boolean(false), "mcp: a tool runs and answers");
  check(ran.size() == 1 && ran[0] == "list_recipes{}", "mcp: it ran once");

  // Nothing runs that is not on the list or has other arguments.
  check(errorOf(ask(talk, message("tools/call", call("no_such_tool", Json::object())))) == -32602, "mcp: unknown tool");
  check(errorOf(ask(talk, message("tools/call", call("set_preset_value", Json::object({{"recipe", "test-recipe"},
            {"key", "nope"}, {"value", 1}}))))) == -32602, "mcp: unknown key");
  check(errorOf(ask(talk, message("tools/call", call("download_recipe", Json("test-recipe"))))) == -32602,
        "mcp: arguments must be an object");
  check(errorOf(ask(talk, message("tools/call"))) == -32602, "mcp: a call has a name");
  check(errorOf(ask(talk, message("tools/run"))) == -32601, "mcp: unknown method");
  check(errorOf(ask(talk, "{\"jsonrpc\":")) == -32700, "mcp: not JSON");
  check(errorOf(ask(talk, "[" + message("ping") + "]")) == -32600, "mcp: no batches");
  check(errorOf(ask(talk, "{\"id\":1,\"method\":\"ping\"}")) == -32600, "mcp: no version of JSON-RPC");
  check(errorOf(ask(talk, message("tools/call", call("run_gates", Json::object({{"recipe",
            string(5 << 20, 'a')}}))))) == -32602, "mcp: 5 MB of argument");
  check(ran.size() == 1, "mcp: none of them ran");

  // What went wrong is told to the model, without the user's paths and secrets.
  const string home = os::utf8(os::env(L"USERPROFILE"));
  next = {false, home + "\\x and ghp_" + string(36, 'a')};
  const Json bad = ask(talk, message("tools/call", call("check_pc", Json::object())));
  const string words = bad["result"]["content"].items()[0]["text"].string();
  check(bad["result"]["isError"].boolean(false) && !home.empty() && words.find(home) == string::npos &&
            words.find("ghp_") == string::npos, "mcp: a failure is told without paths and secrets");
  next = {true, "throw"};
  check(ask(talk, message("tools/call", call("check_pc", Json::object())))["result"]["isError"].boolean(false),
        "mcp: a tool that throws has failed");

  const ToolTalk::Reply note = talk.answer("POST", message("notifications/initialized", Json(), Json()));
  check(note.status == 202 && note.body.empty(), "mcp: a notification has no answer");
  check(talk.answer("GET", "").status == 405 && talk.answer("DELETE", "").status == 405, "mcp: no stream, no session");

  // Several requests at once: the tools still run one after the other.
  std::atomic<int> inside{0}, most{0}, times{0};
  ToolTalk busy([&](const string&, const Json&) {
    most = std::max(most.load(), ++inside);
    std::this_thread::yield();
    inside--;
    times++;
    return ToolOutcome{true, "ok"};
  });
  vector<std::thread> threads;
  for (int t = 0; t < 8; t++)
    threads.emplace_back([&] {
      for (int i = 0; i < 200; i++) busy.answer("POST", message("tools/call", call("check_pc", Json::object())));
    });
  for (std::thread& t : threads) t.join();
  check(times == 1600 && most == 1 && busy.asked() == 1600, "mcp: one tool at a time");
}
