// HTTPS to the few places the app needs, with Windows' own client (WinHTTP). Every address, also each one a server
// redirects to, must be on the list; nothing is sent along: no cookies, no Windows sign-in, no user name.
#pragma once
#include <functional>
#include <charconv>
#include <map>
#include <string>
#include <string_view>

#include "os.h"

namespace net {

struct Url {
  bool secure = false;
  std::string host, path;  // path with its query; always starts with /
  int port = 0;
};
bool parse(std::string_view text, Url& out);           // http and https, without a user name in it
bool downloadAllowed(std::string_view url);  // https on GitHub and Hugging Face, or this PC itself (for tests)
// Where a server sends the client next. Empty: nowhere, as from https to http.
std::string redirect(std::string_view from, std::string_view location);
std::string encode(std::string_view text);             // for one part of a path or a query

struct Request {
  std::string url, method = "GET", body;
  std::map<std::string, std::string> headers;
  long long from = 0;                                  // resume: ask for the rest only
  int stallMs = 60000;                                 // give up when nothing arrives for so long
  size_t most = 16u << 20;                             // of a body that is kept in memory
  bool (*allowed)(std::string_view url) = downloadAllowed;
  std::function<void(int status, double length)> begun;     // length: NaN when the server does not say
  std::function<bool(const char* data, size_t size)> chunk;  // takes the body of a 200 or 206; false stops
  os::Cancel cancel;
};
struct Answer {
  int status = 0;                                      // 0: no answer
  std::string body, error;                             // error: in words, when there is no complete answer
  bool complete = false, cancelled = false, stalled = false, refused = false;
};
Answer send(const Request& request);

}  // namespace net
