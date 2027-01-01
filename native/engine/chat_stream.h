// One streamed answer from a server on this PC that speaks the OpenAI chat form, as su_engine.h wants it. The drivers
// for separate engine processes share it.
#pragma once
#include <string>

#include "json.h"
#include "loopback.h"
#include "su_engine.h"

struct ChatOutcome {
  su_status status = SU_FAILED;
  std::string error;
  bool silent = false;  // nothing answered on that port; answer says more
  HttpAnswer answer;
};

// Why nothing is said to the program on this port.
std::string foreign_port(int port);

// The server's own words for a refusal, or "The engine answered HTTP 500."
std::string http_error(const HttpAnswer& a);

// Checks a chat() request and turns it into the server's. Only the fields of the contract go through, so a request can
// never carry an engine setting by accident. Empty: fine, otherwise what is wrong with it.
std::string chat_body(const char* request, Json& body);

ChatOutcome stream_chat(int port, const Json& body, su_events events, void* user, su_chat_result* result);
