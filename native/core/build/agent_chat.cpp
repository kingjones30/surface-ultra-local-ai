// One streamed turn with the builder model, through the router on this PC. The router speaks the OpenAI chat form,
// so the request is plain JSON and the answer arrives as server-sent events; stream_chat (engine/chat_stream.h) turns
// those into text, thinking and complete tool calls. The beat that keeps the connection alive also carries the stop
// signal: every callback checks the attempt's deadline and cancel flag, so a model that loops for ever is cut off.
#include "build/agent_chat.h"

#include <chrono>

#include "chat_stream.h"

namespace core {
namespace deploy {

namespace {

using Clock = std::chrono::steady_clock;

struct TurnSink {
  ChatTurn turn;
  AttemptContext* context = nullptr;
  Clock::time_point deadline = (Clock::time_point::max)();
};

int onEvent(void* user, su_event kind, const char* text, size_t length) {
  auto* sink = static_cast<TurnSink*>(user);
  if (sink->context && (sink->context->cancel.wanted() || Clock::now() > sink->deadline)) return 1;
  const string piece(text, length);
  if (kind == SU_EVENT_TEXT) {
    sink->turn.text += piece;
  } else if (kind == SU_EVENT_THINKING) {
    sink->turn.thinking += piece;
  } else if (kind == SU_EVENT_TOOL_CALL) {
    Json call;
    if (!Json::parse(piece, call)) {
      sink->turn.ok = false;
      sink->turn.error = "The builder model sent a tool call that is not JSON.";
      return 1;
    }
    ToolCall tool;
    tool.name = call["name"].string();
    tool.callId = call["id"].string();
    tool.argsText = call["arguments"].string();
    // Bad arguments fail the call, not the turn: the loop answers with the model's words, as the broker would.
    if (!tool.argsText.empty()) Json::parse(tool.argsText, tool.args);
    sink->turn.calls.push_back(std::move(tool));
  }
  return 0;
}

Json openAiTools(const vector<ToolSchema>& schemas) {
  Json tools = Json::array();
  for (const ToolSchema& schema : schemas) {
    Json function;
    function.set("name", Json(schema.name));
    function.set("description", Json(schema.description));
    function.set("parameters", schema.parameters);
    Json tool;
    tool.set("type", Json("function"));
    tool.set("function", function);
    vector<Json> items = std::move(tools).items();
    items.push_back(tool);
    tools = Json::array(std::move(items));
  }
  return tools;
}

}  // namespace

int routerPortFor(const Core& core) { return core.settings().routerPort; }

ChatTurn chatOnce(const ChatRequest& request, AttemptContext& context) {
  TurnSink sink;
  sink.deadline = (Clock::time_point::max)();
  sink.context = &context;
  if (request.timeoutMs > 0) sink.deadline = Clock::now() + std::chrono::milliseconds(request.timeoutMs);
  if (context.deadline != (Clock::time_point::max)() && context.deadline < sink.deadline)
    sink.deadline = context.deadline;

  vector<Json> items;
  for (const ChatMessage& message : request.messages) {
    Json m;
    m.set("role", Json(message.role));
    m.set("content", Json(message.content));
    if (!message.toolCallId.empty()) m.set("tool_call_id", Json(message.toolCallId));
    if (!message.toolCalls.is(Json::Null)) m.set("tool_calls", message.toolCalls);
    items.push_back(m);
  }
  const Json messages = Json::array(std::move(items));
  Json body;
  body.set("model", Json(request.model));
  body.set("messages", messages);
  body.set("temperature", Json(request.temperature));
  body.set("stream", Json(true));
  if (!request.toolSchemas.empty()) {
    body.set("tools", openAiTools(request.toolSchemas));
    body.set("tool_choice", Json("auto"));
  }
  if (!request.responseFormat.is(Json::Null)) body.set("response_format", request.responseFormat);
  Json kwargs;
  if (request.sendThinkingFlag || !request.enableThinking) {
    kwargs.set("enable_thinking", Json(request.enableThinking));
  }
  if (request.enableThinking && request.thinkingBudget > 0) {
    kwargs.set("thinking_budget", Json(static_cast<double>(request.thinkingBudget)));
  }
  if (request.enableThinking && !request.reasoningEffort.empty()) {
    kwargs.set("reasoning_effort", Json(request.reasoningEffort));
  }
  if (!kwargs.is(Json::Null)) body.set("chat_template_kwargs", kwargs);
  if (request.maxTokens > 0) body.set("max_tokens", Json(static_cast<double>(request.maxTokens)));

  su_chat_result result = {};
  result.size = sizeof(result);
  ChatOutcome outcome = stream_chat(request.routerPort, body, onEvent, &sink, &result);
  if (!sink.turn.error.empty()) return sink.turn;  // the turn itself refused the answer
  if (outcome.status == SU_CANCELLED) {
    sink.turn.ok = false;
    sink.turn.error = context.cancel.wanted() ? "Stopped." : "The builder model ran past its time.";
    return sink.turn;
  }
  if (outcome.status != SU_OK) {
    sink.turn.ok = false;
    sink.turn.error = outcome.error.empty() ? "The builder model could not be reached." : outcome.error;
    sink.turn.silent = outcome.silent;
    return sink.turn;
  }
  sink.turn.ok = true;
  sink.turn.finish = result.finish;
  sink.turn.promptTokens = result.prompt_tokens;
  sink.turn.cachedTokens = result.cached_tokens;
  sink.turn.completionTokens = result.generated_tokens;
  return sink.turn;
}

}  // namespace deploy
}  // namespace core
