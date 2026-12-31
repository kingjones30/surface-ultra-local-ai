// HTTP to a program on this PC. It can only ever connect to 127.0.0.1, so nothing said here can leave the machine, and
// it says nothing to a program of another Windows account that took the port first.
#pragma once
#include <functional>
#include <string>

struct HttpAnswer {
  int status = 0;    // 0: no connection, or the connection broke before the answer started
  std::string body;  // whole answer, unless a chunk callback took it
  std::string head;  // the answer's first lines; header("X-Model") reads one
  std::string header(const char* name) const;
  bool cancelled = false, timed_out = false, complete = false;
  bool foreign = false;  // the port belongs to another account's program: nothing was sent
};
struct HttpOptions {
  int timeout_ms = 5000;                           // longest silence; 0 waits for ever
  std::function<bool()> beat;                      // called at least every 200 ms; false cancels
  std::function<bool(const char*, size_t)> chunk;  // takes the body of a 200 answer as it comes; false cancels
  std::string type = "application/json";           // of the body that is sent
};
inline constexpr size_t kMostAnswer = size_t{256} << 20;  // a longer body, or one piece of it, is broken off
HttpAnswer loopback_http(const char* method, int port, const std::string& path, const std::string& body = {},
    const HttpOptions& options = {});
