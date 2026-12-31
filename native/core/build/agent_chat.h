#pragma once
#include <atomic>
#include <chrono>
#include <string>
#include <vector>

#include "core.h"

#include "build/agent_tools.h"

// One streamed turn with the builder model. The chat goes through engine/chat_stream.h to the router's port: the
// request is OpenAI-shaped JSON, the answer arrives as text, thinking and complete tool calls. Stopping is
// cooperative — the attempt sets cancel or a deadline, and the next beat ends the turn.
namespace core {
namespace deploy {
using std::string;
using std::vector;

struct ChatMessage {
  string role, content;  // "system" | "user" | "assistant" | "tool"
  string toolCallId;  // "tool" role only: which call this answers
  Json toolCalls;  // "assistant" role only: OpenAI tool_calls array, Null: none
};

struct ToolSchema {
  string name, description;
  Json parameters;  // JSON Schema for the arguments object
};

// What one model call may do. Stop and the time budget are checked on every answer piece, so a model that loops for
// ever is cut off mid-answer rather than at the next turn.
struct AttemptContext {
  os::Cancel cancel;
  ToolUse tools;
  std::chrono::steady_clock::time_point deadline = (std::chrono::steady_clock::time_point::max)();
  bool over() const { return cancel.wanted() || std::chrono::steady_clock::now() >= deadline; }
};

struct ChatRequest {
  string model;
  vector<ChatMessage> messages;
  vector<ToolSchema> toolSchemas;  // empty: no tools offered
  long long thinkingBudget = 0;  // tokens, 0: none
  bool enableThinking = true;  // false: the thinking block asks for none
  bool sendThinkingFlag = false;  // false: leave chat_template_kwargs out
  long long timeoutMs = 120000;
  long long maxTokens = 0;  // 0: leave out
  double temperature = 0;
  string reasoningEffort;  // empty: leave out
  Json responseFormat;  // Null: none
  int routerPort = 0;
};

struct ToolCall {
  string name, callId;
  Json args;  // the arguments object, Null when the model sent text that is not JSON
  string argsText;  // raw, echoed back in the transcript
};

struct ChatTurn {
  bool ok = false;
  string error;  // empty: usable answer
  bool silent = false;  // nothing answered on that port
  string text, thinking, finish;  // finish: "stop" | "length" | "tool_calls"
  vector<ToolCall> calls;
  long promptTokens = -1, completionTokens = -1, cachedTokens = -1;  // -1: not reported
};

int routerPortFor(const Core& core);
ChatTurn chatOnce(const ChatRequest& request, AttemptContext& context);

}  // namespace deploy
}  // namespace core
