// The only way out of the container a foreign program runs in. In there, a bridge (bridge.cpp) carries bytes to a named
// pipe of this process and decides nothing; here, every connection says first what it wants and gets one of three
// things: a tunnel to a listed host, a request to a listed part of a server on this PC, or an answer of the app itself.
#pragma once
#include <winsock2.h>
#include <windows.h>

#include <atomic>
#include <functional>
#include <list>
#include <map>
#include <mutex>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

#include "os.h"

namespace egress {

// The first lines of a request. Reading them is strict: whatever two readers could understand differently is bad.
struct Head {
  enum Kind { partial, bad, tunnel, request } kind = partial;
  std::string method;
  std::string host;    // of a tunnel: a name in lower case, never an address
  std::string name;    // of a request /name/path?query
  std::string path;    // "/path?query"
  std::string fields;  // the header lines that are passed on, each with its CR LF
  size_t length = 0;   // of the head itself
  size_t body = 0;
};
Head readHead(std::string_view bytes);

// An address of the public internet: not this PC, not the home or company network, nothing reserved.
bool isPublic(const std::string& address);

struct Reply {
  int status = 200;
  std::string body;  // JSON, or empty
};
struct Route {
  int port = 0;
  std::string below;  // only paths that begin with this
};
struct Allowed {
  std::vector<std::string> hosts;  // at port 443
  std::map<std::string, Route> routes;
  std::map<std::string, std::function<Reply(std::string_view method, std::string_view body)>> answers;
  std::function<void(const std::string&)> log;                // one line for what was refused, never with a query
  std::function<SOCKET(const std::string& host)> connect;  // tests: in place of the internet
  os::Cancel ended;  // the run is over: an answer that is still being made may stop
};

class WayOut {
 public:
  WayOut(const std::wstring& containerSid, Allowed allowed);  // throws os::Failure
  ~WayOut();  // ends every connection and waits for its thread
  const std::wstring& pipe() const { return name_; }
  void only(DWORD process) { client_ = process; }  // the bridge; nobody else is served

 private:
  struct Visit {
    std::thread thread;
    std::atomic<bool> done{false};
  };
  os::Handle instance(bool first);
  void listen(os::Handle first);
  void serve(HANDLE pipe);
  SOCKET dial(const std::string& host);
  void refuse(const std::string& what);
  void joinVisits(bool all);

  Allowed allowed_;
  std::wstring name_, access_;
  os::Handle stop_;
  std::atomic<DWORD> client_{0};
  std::atomic<int> refused_{0};
  std::atomic<unsigned long long> carried_{0};
  std::mutex lookups_;
  std::map<std::string, std::vector<std::string>> addresses_;
  std::list<Visit> visits_;  // of the listening thread
  std::thread listener_;
};

}  // namespace egress
