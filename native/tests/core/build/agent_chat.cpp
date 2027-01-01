// The local-agent attempt: mode validation, builder shape, disk words, and the stop on timeout.
#include "build/support.h"

#include "build/agent.h"
#include "build/agent_chat.h"

using std::string;
using std::vector;

using namespace core::deploy;

static Json failGateReport() {
  return Json::object(
      {{"recipe", "test-recipe"},
       {"startedAt", "2026-01-02T00:00:00.000Z"},
       {"finishedAt", "2026-01-02T00:00:01.000Z"},
       {"gates",
        Json::array({Json::object({{"id", "chat"},
                                   {"status", "fail"},
                                   {"measured", Json::object()},
                                   {"threshold", Json::object()},
                                   {"detail", "Chat failed: empty answer."},
                                   {"durationMs", 0}})})},
       {"pass", false}});
}

static void agentChatUse() {
  AgentOptions empty;
  const AgentUse off = normalizeAgentUse(empty);
  check(!off.enabled && off.agent == "local", "loop: no builder means no local agent");
  AgentOptions options;
  options.builderModel = "builder-model";
  options.builderMode = "guided";
  const AgentUse on = normalizeAgentUse(options);
  check(on.enabled && on.model == "builder-model" && on.builderMode == "guided",
        "loop: builder model and mode pass through");
  AgentOptions legacy;
  legacy.localAgent = true;
  legacy.model = "test-recipe";
  const AgentUse back = normalizeAgentUse(legacy);
  check(back.enabled && back.model == "test-recipe", "loop: legacy local agent uses the recipe");
  AgentOptions def;
  def.builderModel = "builder-model";
  check(normalizeAgentUse(def).builderMode == "auto", "loop: builder mode defaults to auto");
}

static void agentChatDisk() {
  check(!checkAgentDisk("b", 100, 10LL * 1024 * 1024 * 1024).blocked,
        "loop: roomy disk passes the builder check");
  check(!checkAgentDisk("b", 0, 0).blocked, "loop: nothing to download passes the builder check");
  const AgentBlock full = checkAgentDisk("b", 12, 10LL * 1024 * 1024 * 1024);
  check(full.blocked && full.title == "No disk space", "loop: full disk blocks the builder");
  check(full.body.find("GB more on the models drive") != string::npos &&
            full.body.find("is free") != string::npos,
        "loop: full-disk words name the shortfall");
}

static void agentChatTimeout() {
  // Router-free: a zero deadline ends the attempt before any chat call.
  Fixture f = makeFixture(L"loop-chat-timeout", 9975);
  core::Core core = makeCore(f);
  AttemptContext context{};
  vector<string> log;
  const AgentAttemptResult ran =
      runAgentAttempt(core, "test-recipe", "builder-model", failGateReport(), 0, 0.0,
                      [&](const string& line) { log.push_back(line); }, context);
  check(ran.outcome == "stopped", "loop: expired budget stops the agent attempt");
  check(ran.summary == "The time budget ran out before the builder model finished.",
        "loop: expired budget words");
  check(ran.toolCalls == 0, "loop: expired budget calls no tools");
}

void agentChatLoopAndEmpty() {
  // A model that only ever calls a tool that does not exist: the attempt still ends,
  // after the turn cap, instead of looping for ever. A model that answers nothing stops.
  ScriptedRouter scripted;
  scripted.streamChat = true;
  scripted.loopTools = true;
  check(scripted.start(), "loop: looping router starts");
  Fixture f = makeFixture(L"agent-loop", scripted.router.port);
  core::Core core = makeCore(f);
  AttemptContext context{};
  vector<string> logLines;
  auto log = [&](const string& line) { logLines.push_back(line); };
  {
    const AgentAttemptResult ran = runAgentAttempt(core, "test-recipe", "test-recipe",
                                                   failGateReport(), 60000, 0.0, log, context);
    check(ran.summary.find("12 tool turns") != string::npos, "loop: looping model hits the turn cap");
    check(ran.toolCalls == 12, "loop: looping model calls a tool every turn");
  }
  {
    scripted.loopTools = false;
    scripted.emptyAnswer = true;
    const AgentAttemptResult ran = runAgentAttempt(core, "test-recipe", "test-recipe",
                                                   failGateReport(), 60000, 0.0, log, context);
    check(ran.outcome == "stopped", "loop: empty answer stops the attempt");
    check(ran.summary == "The builder model stopped without calling a tool.",
          "loop: empty answer words");
  }
  scripted.finish();
}

void testAgentChat() {
  agentChatUse();
  agentChatDisk();
  agentChatTimeout();
  agentChatLoopAndEmpty();
}
