// What the core's tests share: counting, a fresh folder, and a small server on this PC that can also misbehave.
#pragma once
#include <algorithm>
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#include <atomic>
#include <cstdio>
#include <functional>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "os.h"

namespace test {

inline int good = 0, bad = 0;
inline void check(bool ok, const std::string& what) {
  if (ok) {
    good++;
    printf("ok %s\n", what.substr(0, what.find('\n')).c_str());  // so a test that hangs says how far it came
    return;
  }
  bad++;
  printf("FAIL %s\n", what.c_str());
}
inline void same(const std::string& got, const std::string& want, const std::string& what) {
  check(got == want, what + "\n     got  " + got.substr(0, 300) + "\n     want " + want.substr(0, 300));
}

struct Asked {
  std::string method, path, head, body;
  std::string header(const std::string& name) const {
    const size_t at = head.find("\r\n" + name + ": ");
    if (at == std::string::npos) return {};
    const size_t from = at + name.size() + 4;
    return head.substr(from, head.find("\r\n", from) - from);
  }
};
// One thread per connection; the answer is written as it is, so it can be wrong in every way.
class Server {
 public:
  using Answer = std::function<void(const Asked&, SOCKET)>;
  explicit Server(Answer a) : answer_(std::move(a)) {
    s_ = socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in a4{};
    a4.sin_family = AF_INET;
    a4.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    bind(s_, reinterpret_cast<sockaddr*>(&a4), sizeof a4);
    int n = sizeof a4;
    getsockname(s_, reinterpret_cast<sockaddr*>(&a4), &n);
    port = ntohs(a4.sin_port);
    listen(s_, 16);
    accepting_ = std::thread([this] {
      for (;;) {
        const SOCKET k = accept(s_, nullptr, nullptr);
        if (k == INVALID_SOCKET) return;
        std::lock_guard lock(m_);
        serving_.emplace_back([this, k] { serve(k); });
      }
    });
  }
  ~Server() {
    over = true;
    closesocket(s_);
    accepting_.join();
    for (auto& t : serving_) t.join();
  }
  static void send(SOCKET k, std::string_view data) {
    while (!data.empty()) {
      const int n = ::send(k, data.data(), static_cast<int>(std::min(data.size(), size_t{1} << 20)), 0);
      if (n <= 0) return;
      data.remove_prefix(n);
    }
  }
  static std::string page(const std::string& body, const char* status = "200 OK", const std::string& more = {}) {
    return std::string("HTTP/1.1 ") + status + "\r\nContent-Length: " + std::to_string(body.size()) + "\r\n" + more
        + "Connection: close\r\n\r\n" + body;
  }
  std::string url(const std::string& path) const { return "http://127.0.0.1:" + std::to_string(port) + path; }
  int port = 0;
  std::atomic<int> calls{0};
  std::atomic<bool> over{false};

 private:
  void serve(SOCKET k) {
    calls++;
    std::string in;
    char b[8192];
    size_t end = std::string::npos;
    while ((end = in.find("\r\n\r\n")) == std::string::npos) {
      const int n = recv(k, b, sizeof b, 0);
      if (n <= 0) break;
      in.append(b, n);
    }
    if (end != std::string::npos) {
      Asked a;
      a.method = in.substr(0, in.find(' '));
      const size_t from = a.method.size() + 1;
      a.path = in.substr(from, in.find(' ', from) - from);
      a.head = in.substr(0, end + 2);
      a.body = in.substr(end + 4);
      const size_t length = strtoull(a.header("Content-Length").c_str(), nullptr, 10);
      while (a.body.size() < length) {
        const int n = recv(k, b, sizeof b, 0);
        if (n <= 0) break;
        a.body.append(b, n);
      }
      answer_(a, k);
    }
    shutdown(k, SD_SEND);
    closesocket(k);
  }
  Answer answer_;
  SOCKET s_ = INVALID_SOCKET;
  std::mutex m_;
  std::thread accepting_;
  std::vector<std::thread> serving_;
};

inline std::wstring g_work;
inline std::wstring fresh(const std::wstring& name) {
  const std::wstring dir = os::join(g_work, name);
  os::removeTree(dir);
  os::makeFolders(dir);
  return dir;
}

}  // namespace test
