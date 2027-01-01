#include "loopback.h"

#include <algorithm>
#include <winsock2.h>
#include <windows.h>
#include <iphlpapi.h>
#include <mstcpip.h>
#include <sddl.h>
#include <ws2tcpip.h>

#include <charconv>
#include <chrono>
#include <cstring>
#include <string_view>
#include <vector>

using std::string;
using std::string_view;
using Clock = std::chrono::steady_clock;

namespace {

constexpr size_t kMostHead = size_t{64} << 10;

string headerOf(const string& head, string_view name) {
  for (size_t at = head.find("\r\n"); at != string::npos; at = head.find("\r\n", at + 2)) {
    string_view line = string_view(head).substr(at + 2);
    line = line.substr(0, line.find("\r\n"));
    if (line.size() <= name.size() || line[name.size()] != ':' || _strnicmp(line.data(), name.data(), name.size()) != 0)
      continue;
    line.remove_prefix(name.size() + 1);
    while (line.starts_with(' ')) line.remove_prefix(1);
    return string(line);
  }
  return {};
}

// ---- whose program is it?

std::vector<char> userOf(HANDLE process) {  // the account's SID; empty: not told
  HANDLE token = nullptr;
  std::vector<char> user(sizeof(TOKEN_USER) + SECURITY_MAX_SID_SIZE);
  DWORD size = 0;
  if (!OpenProcessToken(process, TOKEN_QUERY, &token)) return {};
  const BOOL ok = GetTokenInformation(token, TokenUser, user.data(), static_cast<DWORD>(user.size()), &size);
  CloseHandle(token);
  if (!ok) return {};
  const PSID sid = reinterpret_cast<TOKEN_USER*>(user.data())->User.Sid;
  const char* bytes = static_cast<const char*>(sid);
  return {bytes, bytes + GetLengthSid(sid)};
}

// The process at the other end of this connection; when that row is not there yet, the one that listens on its port.
// 0: no program of this Windows does.
DWORD peerOf(SOCKET s) {
  sockaddr_in mine{}, other{};
  int size = sizeof mine;
  if (getsockname(s, reinterpret_cast<sockaddr*>(&mine), &size) != 0) return 0;
  size = sizeof other;
  if (getpeername(s, reinterpret_cast<sockaddr*>(&other), &size) != 0) return 0;
  std::vector<char> table(size_t{64} << 10);
  for (int i = 0; i < 4; i++) {
    ULONG room = static_cast<ULONG>(table.size());
    const DWORD r = GetExtendedTcpTable(table.data(), &room, FALSE, AF_INET, TCP_TABLE_OWNER_PID_ALL, 0);
    if (r == ERROR_INSUFFICIENT_BUFFER) {
      table.resize(room + 4096);
      continue;
    }
    if (r != NO_ERROR) return 0;
    const auto* rows = reinterpret_cast<const MIB_TCPTABLE_OWNER_PID*>(table.data());
    DWORD listener = 0;
    for (DWORD n = 0; n < rows->dwNumEntries; n++) {
      const MIB_TCPROW_OWNER_PID& row = rows->table[n];
      if (static_cast<u_short>(row.dwLocalPort) != other.sin_port) continue;
      const bool here = row.dwLocalAddr == other.sin_addr.s_addr;
      if (here && static_cast<u_short>(row.dwRemotePort) == mine.sin_port && row.dwState != MIB_TCP_STATE_LISTEN)
        return row.dwOwningPid;
      // Of two listeners Windows prefers the one for this very address.
      if (row.dwState == MIB_TCP_STATE_LISTEN && (here || (!row.dwLocalAddr && !listener))) listener = row.dwOwningPid;
    }
    return listener;
  }
  return 0;
}

// Whoever is signed in on this PC may listen on a free port and wait for somebody's chats. Only a program that is known
// to be another account's is refused: Windows' own relays (for Linux, for containers) have no process to look at.
bool belongsToSomeoneElse(SOCKET s) {
  const DWORD id = peerOf(s);
  if (id == 0 || id == 4 || id == GetCurrentProcessId()) return false;
  const HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, id);
  if (!process) return GetLastError() == ERROR_ACCESS_DENIED;
  static const std::vector<char> me = userOf(GetCurrentProcess());
  const std::vector<char> owner = userOf(process);
  CloseHandle(process);
  return !owner.empty() && !me.empty() && owner != me;
}

// ---- one exchange

class Exchange {
 public:
  Exchange(int port, const HttpOptions& options, HttpAnswer& answer)
      : port_(port), options_(options), answer_(answer) {}
  ~Exchange() {
    if (socket_ != INVALID_SOCKET) closesocket(socket_);
  }
  Exchange(const Exchange&) = delete;
  Exchange& operator=(const Exchange&) = delete;

  void run(const char* method, const string& path, const string& body) {
    if (!connected()) return;
    if (belongsToSomeoneElse(socket_)) {
      answer_.foreign = true;
      return;
    }
    if (!sendAll(request(method, path, body)) || !readHead()) return;
    if (_stricmp(headerOf(answer_.head, "Transfer-Encoding").c_str(), "chunked") == 0) return readChunks();
    readPlain(headerOf(answer_.head, "Content-Length"));
  }

 private:
  // Waits until the socket is ready, in short steps, so a cancel is noticed while the other side is silent.
  bool ready(short what) {
    for (;;) {
      WSAPOLLFD p{socket_, what, 0};
      const int r = WSAPoll(&p, 1, 200);
      if (options_.beat && !options_.beat()) {
        answer_.cancelled = true;
        return false;
      }
      if (r > 0) return (p.revents & (what | POLLHUP)) != 0;
      if (r < 0) return false;
      if (options_.timeout_ms && Clock::now() - heard_ > std::chrono::milliseconds(options_.timeout_ms)) {
        answer_.timed_out = true;
        return false;
      }
    }
  }

  bool connected() {
    socket_ = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (socket_ == INVALID_SOCKET) return false;
    const BOOL on = TRUE;
    setsockopt(socket_, IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char*>(&on), sizeof on);
    // A closed port answers at once instead of after Windows' two seconds of retries.
    TCP_INITIAL_RTO_PARAMETERS once{TCP_INITIAL_RTO_UNSPECIFIED_RTT, TCP_INITIAL_RTO_NO_SYN_RETRANSMISSIONS};
    DWORD n = 0;
    WSAIoctl(socket_, SIO_TCP_INITIAL_RTO, &once, sizeof once, nullptr, 0, &n, nullptr, nullptr);
    sockaddr_in to{};
    to.sin_family = AF_INET;
    to.sin_port = htons(static_cast<u_short>(port_));
    to.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    // It waits, but on this PC only 0.1 ms. Without waiting, Windows ends the connecting on a thread of its own, and
    // the next call pays a tick of the clock for it: 15 ms on every request.
    if (connect(socket_, reinterpret_cast<const sockaddr*>(&to), sizeof to) != 0) return false;
    u_long nonblocking = 1;
    return ioctlsocket(socket_, FIONBIO, &nonblocking) == 0;
  }

  string request(const char* method, const string& path, const string& body) const {
    string out = string(method) + " " + path + " HTTP/1.1\r\nHost: 127.0.0.1:" + std::to_string(port_)
        + "\r\nConnection: close\r\nAccept: */*\r\n";
    if (!body.empty()) out += "Content-Type: " + options_.type + "\r\nContent-Length: " + std::to_string(body.size())
        + "\r\n";
    return out + "\r\n" + body;
  }

  bool sendAll(const string& out) {
    for (size_t sent = 0; sent < out.size();) {
      const size_t piece = std::min(out.size() - sent, size_t{1} << 20);
      const int r = send(socket_, out.data() + sent, static_cast<int>(piece), 0);
      if (r > 0) {
        sent += static_cast<size_t>(r);
        heard_ = Clock::now();
      } else if (WSAGetLastError() != WSAEWOULDBLOCK || !ready(POLLWRNORM)) {
        return false;
      }
    }
    heard_ = Clock::now();
    return true;
  }

  // One more piece into the buffer; false at the end, or on an error or a cancel.
  bool more() {
    char block[1 << 13];
    for (;;) {
      const int r = recv(socket_, block, sizeof block, 0);
      if (r > 0) {
        buffer_.append(block, static_cast<size_t>(r));
        heard_ = Clock::now();
        return true;
      }
      if (r == 0) {
        ended_ = true;
        return false;
      }
      if (WSAGetLastError() != WSAEWOULDBLOCK || !ready(POLLRDNORM)) return false;
    }
  }

  bool readHead() {
    size_t split;
    while ((split = buffer_.find("\r\n\r\n")) == string::npos) {
      if (buffer_.size() > kMostHead || !more()) return false;
    }
    string head = buffer_.substr(0, split + 2);
    buffer_.erase(0, split + 4);
    if (head.size() < 12 || !head.starts_with("HTTP/")) return false;
    answer_.status = atoi(head.c_str() + 9);
    answer_.head = std::move(head);
    return true;
  }

  bool take(const char* p, size_t size) {
    if (options_.chunk && answer_.status == 200) {
      if (size == 0 || options_.chunk(p, size)) return true;
      answer_.cancelled = true;
      return false;
    }
    if (size > kMostAnswer - answer_.body.size()) return false;
    answer_.body.append(p, size);
    return true;
  }

  void readChunks() {
    for (;;) {
      size_t line;
      while ((line = buffer_.find("\r\n")) == string::npos) {
        if (buffer_.size() > kMostHead || !more()) return;
      }
      size_t size = 0;
      const auto number = std::from_chars(buffer_.data(), buffer_.data() + line, size, 16);
      if (number.ec != std::errc() || size > kMostAnswer) return;
      if (size == 0) {
        answer_.complete = true;
        return;
      }
      const size_t whole = line + 2 + size + 2;
      while (buffer_.size() < whole) {
        if (!more()) return;
      }
      if (!take(buffer_.data() + line + 2, size)) return;
      buffer_.erase(0, whole);
    }
  }

  void readPlain(const string& length) {
    const bool open = length.empty();  // it ends when the other side closes the connection
    size_t left = 0;
    const auto number = std::from_chars(length.data(), length.data() + length.size(), left);
    if (!open && (number.ec != std::errc() || left > kMostAnswer)) return;
    for (;;) {
      const size_t size = open ? buffer_.size() : std::min(buffer_.size(), left);
      if (!take(buffer_.data(), size)) return;
      buffer_.clear();
      left -= open ? 0 : size;
      if (!open && left == 0) {
        answer_.complete = true;
        return;
      }
      if (!more()) {
        answer_.complete = open && ended_;
        return;
      }
    }
  }

  int port_;
  const HttpOptions& options_;
  HttpAnswer& answer_;
  SOCKET socket_ = INVALID_SOCKET;
  string buffer_;
  bool ended_ = false;
  Clock::time_point heard_ = Clock::now();
};

}  // namespace

string HttpAnswer::header(const char* name) const { return headerOf(head, name); }

HttpAnswer loopback_http(const char* method, int port, const string& path, const string& body,
    const HttpOptions& options) {
  static const bool network = [] {
    WSADATA d;
    return WSAStartup(MAKEWORD(2, 2), &d) == 0;
  }();
  HttpAnswer answer;
  if (!network) return answer;
  Exchange(port, options, answer).run(method, path, body);
  return answer;
}
