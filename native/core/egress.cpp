#include "egress.h"

#include <sddl.h>
#include <ws2tcpip.h>

#include <algorithm>
#include <condition_variable>
#include <memory>

#include "container.h"
#include "logic.h"
#include "streams.h"

using std::string;
using std::string_view;
using std::wstring;
using streams::End;

namespace egress {

namespace {

constexpr size_t kMostHead = 16 << 10, kMostBody = 32 << 20;
constexpr int kMostFields = 100;
constexpr DWORD kHeadMs = 10000, kWriteMs = 30000, kIdleMs = 10 * 60 * 1000;
constexpr DWORD kMostVisits = 32;
constexpr unsigned long long kMostBytes = 2ull << 30;  // in one run, both ways together
constexpr int kMostLines = 200;
constexpr auto kQuickAnswer = std::chrono::seconds(3), kSignOfLife = std::chrono::seconds(15);

bool letterOrDigit(char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'); }

bool only(string_view text, string_view marks) {
  return !text.empty() && std::all_of(text.begin(), text.end(), [&](char c) {
    return letterOrDigit(c) || marks.find(c) != string_view::npos;
  });
}

// example.com:443 and nothing else. A name whose last part is a number is an address in disguise.
bool tunnelHost(string target, string& host) {
  if (!target.ends_with(":443")) return false;
  target.resize(target.size() - 4);
  if (target.ends_with('.')) target.pop_back();
  host = app::lower(target);
  const string last = host.substr(host.rfind('.') + 1);
  return host.size() <= 253 && only(host, ".-") && host.find('.') != string::npos && !last.empty() &&
         !(last[0] >= '0' && last[0] <= '9');
}

// "/name/path?query". Dots, escapes and backslashes that could climb out of a listed path are not taken at all.
bool requestTarget(const string& target, string& name, string& path) {
  if (target.empty() || target[0] != '/') return false;
  const size_t query = std::min(target.find('?'), target.size());
  const size_t slash = std::min(target.find('/', 1), query);
  name = target.substr(1, slash - 1);
  path = slash == target.size() || target[slash] != '/' ? "/" + target.substr(slash) : target.substr(slash);
  const string bare = path.substr(0, path.find('?'));
  return name.size() <= 32 && only(name, "-_") && only(bare, "/-_.:") && bare.find("/.") == string::npos &&
         bare.find("//") == string::npos;
}

bool passedOn(const string& field) {
  static const string_view own[] = {"host", "connection", "keep-alive", "proxy-connection", "proxy-authorization",
                                    "te", "trailer", "upgrade", "expect", "content-length"};
  return std::find(std::begin(own), std::end(own), field) == std::end(own);
}

string firstLine(int status) {
  switch (status) {
    case 200: return "HTTP/1.1 200 OK\r\n";
    case 202: return "HTTP/1.1 202 Accepted\r\n";
    case 403: return "HTTP/1.1 403 Forbidden\r\n";
    case 405: return "HTTP/1.1 405 Method Not Allowed\r\n";
    case 502: return "HTTP/1.1 502 Bad Gateway\r\n";
  }
  return "HTTP/1.1 500 Internal Server Error\r\n";
}

bool say(End& to, const Reply& reply) {
  string text = firstLine(reply.status);
  if (!reply.body.empty()) text += "Content-Type: application/json\r\n";
  text += "Content-Length: " + std::to_string(reply.body.size()) + "\r\nConnection: close\r\n\r\n" + reply.body;
  return to.write(text, kWriteMs);
}

// A tool may work for many minutes, and a client gives up on a silent server after five. So an answer that takes
// longer begins at once as a stream of events, with a sign of life now and then, and ends with its one message.
void sayWhenReady(End& to, const std::function<Reply()>& make) {
  std::mutex m;
  std::condition_variable ready;
  bool done = false, streaming = false;
  Reply reply{500, {}};
  std::thread worker([&] {
    Reply made{500, {}};
    try {
      made = make();
    } catch (const std::exception&) {
    }
    std::lock_guard lock(m);
    reply = std::move(made);
    done = true;
    ready.notify_all();
  });
  std::unique_lock lock(m);
  while (!ready.wait_for(lock, streaming ? kSignOfLife : kQuickAnswer, [&] { return done; })) {
    to.write(streaming ? ": working\n\n" : firstLine(200) + "Content-Type: text/event-stream\r\nCache-Control: no-cache"
                                           "\r\nConnection: close\r\n\r\n", kWriteMs);
    streaming = true;
  }
  lock.unlock();
  worker.join();
  if (streaming) to.write("event: message\ndata: " + reply.body + "\n\n", kWriteMs);
  else say(to, reply);
}

SOCKET connectTo(const sockaddr* to, int size, int family, HANDLE stop) {
  const SOCKET s = socket(family, SOCK_STREAM, IPPROTO_TCP);
  if (s == INVALID_SOCKET) return s;
  u_long on = 1;
  ioctlsocket(s, FIONBIO, &on);
  int problem = connect(s, to, size) == 0 ? 0 : WSAGetLastError();
  WSAPOLLFD wait{s, POLLWRNORM, 0};
  for (DWORD ms = 0; problem == WSAEWOULDBLOCK && ms < kHeadMs
      && WaitForSingleObject(stop, 0) == WAIT_TIMEOUT; ms += 100) {
    if (WSAPoll(&wait, 1, 100) <= 0) continue;
    int length = sizeof problem;
    getsockopt(s, SOL_SOCKET, SO_ERROR, reinterpret_cast<char*>(&problem), &length);
  }
  on = 0;
  ioctlsocket(s, FIONBIO, &on);
  const BOOL now = TRUE;
  setsockopt(s, IPPROTO_TCP, TCP_NODELAY, reinterpret_cast<const char*>(&now), sizeof now);
  if (problem == 0) return s;
  closesocket(s);
  return INVALID_SOCKET;
}

SOCKET connectHere(int port, HANDLE stop) {
  sockaddr_in to{};
  to.sin_family = AF_INET;
  to.sin_port = htons(static_cast<u_short>(port));
  to.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  return connectTo(reinterpret_cast<const sockaddr*>(&to), sizeof to, AF_INET, stop);
}

SOCKET connectOut(const string& address, HANDLE stop) {
  sockaddr_in v4{};
  v4.sin_family = AF_INET;
  v4.sin_port = htons(443);
  if (InetPtonA(AF_INET, address.c_str(), &v4.sin_addr) == 1)
    return connectTo(reinterpret_cast<const sockaddr*>(&v4), sizeof v4, AF_INET, stop);
  sockaddr_in6 v6{};
  v6.sin6_family = AF_INET6;
  v6.sin6_port = htons(443);
  if (InetPtonA(AF_INET6, address.c_str(), &v6.sin6_addr) != 1) return INVALID_SOCKET;
  return connectTo(reinterpret_cast<const sockaddr*>(&v6), sizeof v6, AF_INET6, stop);
}

std::vector<string> publicAddresses(const string& host) {
  std::vector<string> out;
  ADDRINFOW hints{}, *list = nullptr;
  hints.ai_socktype = SOCK_STREAM;
  if (GetAddrInfoW(os::wide(host).c_str(), nullptr, &hints, &list) != 0) return out;
  for (const ADDRINFOW* at = list; at; at = at->ai_next) {
    char text[INET6_ADDRSTRLEN]{};
    const void* raw = at->ai_family == AF_INET
        ? static_cast<const void*>(&reinterpret_cast<const sockaddr_in*>(at->ai_addr)->sin_addr)
        : static_cast<const void*>(&reinterpret_cast<const sockaddr_in6*>(at->ai_addr)->sin6_addr);
    if (at->ai_family != AF_INET && at->ai_family != AF_INET6) continue;
    if (InetNtopA(at->ai_family, raw, text, sizeof text) && isPublic(text)) out.push_back(text);
  }
  FreeAddrInfoW(list);
  return out;
}

}  // namespace

Head readHead(string_view bytes) {
  Head head;
  const auto bad = [&] {
    head = Head{};
    head.kind = Head::bad;
    return head;
  };
  const size_t end = bytes.substr(0, kMostHead).find("\r\n\r\n");
  const string_view seen = bytes.substr(0, end == string_view::npos ? std::min(bytes.size(), kMostHead) : end);
  for (size_t i = 0; i < seen.size(); i++) {
    const unsigned char c = static_cast<unsigned char>(seen[i]);
    if (c == '\r' && (i + 1 == seen.size() || seen[i + 1] == '\n')) continue;
    if (c == '\n' && i && seen[i - 1] == '\r') continue;
    if ((c < ' ' && c != '\t') || c == 0x7f) return bad();
  }
  if (end == string_view::npos) return bytes.size() < kMostHead ? head : bad();
  std::vector<string> lines;
  for (size_t at = 0; at <= seen.size();) {
    const size_t stop = std::min(seen.find("\r\n", at), seen.size());
    lines.emplace_back(seen.substr(at, stop - at));
    at = stop + 2;
  }
  if (lines.size() > kMostFields + 1) return bad();
  const string& first = lines[0];
  const size_t one = first.find(' '), two = first.rfind(' ');
  if (one == string::npos || one == two || first.find(' ', one + 1) != two) return bad();
  const string target = first.substr(one + 1, two - one - 1), version = first.substr(two + 1);
  head.method = first.substr(0, one);
  if (version != "HTTP/1.1" && version != "HTTP/1.0") return bad();
  bool length = false, host = false;
  for (size_t i = 1; i < lines.size(); i++) {
    const size_t colon = lines[i].find(':');
    if (colon == string::npos || !only(lines[i].substr(0, colon), "!#$%&'*+-.^_`|~")) return bad();
    const string field = app::lower(lines[i].substr(0, colon)), value = app::trim(lines[i].substr(colon + 1));
    if (field == "transfer-encoding") return bad();
    if (field == "host" && std::exchange(host, true)) return bad();
    if (field == "content-length") {
      if (std::exchange(length, true) || value.empty() || value.size() > 9 ||
          value.find_first_not_of("0123456789") != string::npos)
        return bad();
      head.body = std::stoul(value);
    }
    if (passedOn(field)) head.fields += lines[i] + "\r\n";
  }
  head.length = end + 4;
  if (head.body > kMostBody) return bad();
  if (head.method == "CONNECT") {
    if (head.body || !tunnelHost(target, head.host)) return bad();
    head.kind = Head::tunnel;
    return head;
  }
  if (head.method != "GET" && head.method != "POST" && head.method != "DELETE") return bad();
  if (!requestTarget(target, head.name, head.path)) return bad();
  head.kind = Head::request;
  return head;
}

bool isPublic(const string& address) {
  IN_ADDR v4{};
  if (InetPtonA(AF_INET, address.c_str(), &v4) == 1) {
    const UINT8 a = v4.S_un.S_un_b.s_b1, b = v4.S_un.S_un_b.s_b2, c = v4.S_un.S_un_b.s_b3;
    const bool closed = a == 0 || a == 10 || a == 127 || a >= 224 || (a == 100 && b >= 64 && b < 128) ||
        (a == 169 && b == 254) || (a == 172 && b >= 16 && b < 32) || (a == 192 && b == 168) ||
        (a == 192 && b == 0 && (c == 0 || c == 2)) || (a == 192 && b == 88 && c == 99) ||
        (a == 198 && (b == 18 || b == 19)) || (a == 198 && b == 51 && c == 100) || (a == 203 && b == 0 && c == 113);
    return !closed;
  }
  IN6_ADDR v6{};
  if (InetPtonA(AF_INET6, address.c_str(), &v6) != 1) return false;
  // Public addresses begin with 2 or 3. In there, 2001:0000-01ff holds tunnels and tests, 2001:db8 examples, and 2002
  // hides an address of the old kind.
  const UINT8* b = v6.u.Byte;
  if ((b[0] & 0xe0) != 0x20) return false;
  if (b[0] == 0x20 && b[1] == 0x02) return false;
  return !(b[0] == 0x20 && b[1] == 0x01 && (b[2] < 2 || (b[2] == 0x0d && b[3] == 0xb8)));
}

WayOut::WayOut(const wstring& containerSid, Allowed allowed)
    : allowed_(std::move(allowed)), stop_(CreateEventW(nullptr, TRUE, FALSE, nullptr)) {
  if (!streams::network()) throw os::Failure("Windows' network is not ready.");
  name_ = L"\\\\.\\pipe\\super-ultra-" + os::wide(os::newId());
  // Windows asks for both, the container and the sign-in its program runs under. Who came is checked after that.
  access_ = L"D:P(A;;GA;;;" + container::ownSid() + L")(A;;GRGW;;;" + container::signInSid() + L")(A;;GRGW;;;" +
            containerSid + L")";
  os::Handle first = instance(true);
  if (!first) throw os::Failure(os::errorText());
  listener_ = std::thread([this, pipe = std::move(first)]() mutable { listen(std::move(pipe)); });
}

WayOut::~WayOut() {
  allowed_.ended.now();
  SetEvent(stop_.get());
  listener_.join();
}

os::Handle WayOut::instance(bool first) {
  PSECURITY_DESCRIPTOR access = nullptr;
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(access_.c_str(), SDDL_REVISION_1, &access, nullptr))
    return {};
  const std::unique_ptr<void, decltype(&LocalFree)> freed(access, LocalFree);
  SECURITY_ATTRIBUTES attributes{sizeof attributes, access, FALSE};
  return os::Handle(CreateNamedPipeW(name_.c_str(),
      PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | (first ? FILE_FLAG_FIRST_PIPE_INSTANCE : 0),
      PIPE_TYPE_BYTE | PIPE_REJECT_REMOTE_CLIENTS, kMostVisits, 1 << 16, 1 << 16, 0, &attributes));
}

void WayOut::listen(os::Handle pipe) {
  const os::Handle came(CreateEventW(nullptr, TRUE, FALSE, nullptr));
  while (WaitForSingleObject(stop_.get(), 0) == WAIT_TIMEOUT) {
    joinVisits(false);
    if (!pipe) pipe = instance(false);
    if (!pipe) {  // as many as there may be are at work: the next one waits at its own end
      WaitForSingleObject(stop_.get(), 20);
      continue;
    }
    OVERLAPPED o{};
    o.hEvent = came.get();
    const BOOL now = ConnectNamedPipe(pipe.get(), &o);
    const DWORD why = now ? ERROR_PIPE_CONNECTED : GetLastError();
    bool connected = why == ERROR_PIPE_CONNECTED;
    if (why == ERROR_IO_PENDING) {
      const HANDLE any[] = {came.get(), stop_.get()};
      if (WaitForMultipleObjects(2, any, FALSE, INFINITE) != WAIT_OBJECT_0) CancelIoEx(pipe.get(), &o);
      DWORD none = 0;
      connected = GetOverlappedResult(pipe.get(), &o, &none, TRUE) != FALSE;
    }
    ULONG who = 0;
    if (!connected || !GetNamedPipeClientProcessId(pipe.get(), &who) || who != client_) {
      pipe.reset();
      continue;
    }
    // The next one is there before this one can end: a pipe without any instance has no name that could be opened.
    os::Handle next = instance(false);
    Visit& visit = visits_.emplace_back();
    visit.thread = std::thread([this, &visit, raw = pipe.release()] {
      serve(raw);
      visit.done = true;
    });
    pipe = std::move(next);
  }
  joinVisits(true);
}

void WayOut::joinVisits(bool all) {
  for (auto at = visits_.begin(); at != visits_.end();) {
    if (!all && !at->done) {
      ++at;
      continue;
    }
    at->thread.join();
    at = visits_.erase(at);
  }
}

void WayOut::refuse(const string& what) {
  const int n = refused_++;
  if (!allowed_.log || n > kMostLines) return;
  allowed_.log(n == kMostLines ? "Copilot asked for more that is closed to it." : "Closed to Copilot: " + what);
}

// Each name is looked up once in a run, so it cannot begin to mean another machine half-way.
SOCKET WayOut::dial(const string& host) {
  if (allowed_.connect) return allowed_.connect(host);
  std::vector<string> addresses;
  {
    std::lock_guard lock(lookups_);
    const auto [at, fresh] = addresses_.try_emplace(host);
    if (fresh) at->second = publicAddresses(host);
    addresses = at->second;
  }
  for (const string& address : addresses) {
    const SOCKET s = connectOut(address, stop_.get());
    if (s != INVALID_SOCKET) return s;
  }
  return INVALID_SOCKET;
}

void WayOut::serve(HANDLE raw) {
  End client(raw, stop_.get());
  string bytes;
  Head head;
  char block[8192];
  for (const ULONGLONG until = GetTickCount64() + kHeadMs; (head = readHead(bytes)).kind == Head::partial;) {
    const ULONGLONG now = GetTickCount64();
    const int n = now < until ? client.read(block, sizeof block, static_cast<DWORD>(until - now)) : -1;
    if (n <= 0) return;
    bytes.append(block, static_cast<size_t>(n));
  }
  if (head.kind == Head::bad) {
    refuse("a request that is not understood");
    say(client, {403, {}});
    return;
  }
  const auto within = [this](size_t n) { return (carried_ += n) <= kMostBytes; };
  string rest = bytes.substr(head.length);

  if (head.kind == Head::tunnel) {
    if (std::find(allowed_.hosts.begin(), allowed_.hosts.end(), head.host) == allowed_.hosts.end()) {
      refuse(head.host);
      say(client, {403, {}});
      return;
    }
    const SOCKET s = dial(head.host);
    if (s == INVALID_SOCKET) {
      say(client, {502, {}});
      return;
    }
    End server(s, stop_.get());
    if (client.write("HTTP/1.1 200 Connection established\r\n\r\n", kWriteMs) && server.write(rest, kWriteMs))
      streams::relay(client, server, kIdleMs, [&](bool, size_t n) { return within(n); });
    return;
  }

  if (const auto answer = allowed_.answers.find(head.name); answer != allowed_.answers.end()) {
    while (rest.size() < head.body) {
      const int n = client.read(block, sizeof block, kHeadMs);
      if (n <= 0) return;
      rest.append(block, static_cast<size_t>(n));
    }
    rest.resize(head.body);
    sayWhenReady(client, [&] { return answer->second(head.method, rest); });
    return;
  }

  const auto route = allowed_.routes.find(head.name);
  if (route == allowed_.routes.end() || !head.path.starts_with(route->second.below)) {
    const string path = head.path.substr(0, head.path.find('?'));
    refuse("/" + head.name + (path == "/" ? "" : path));
    say(client, {403, {}});
    return;
  }
  const SOCKET s = connectHere(route->second.port, stop_.get());
  if (s == INVALID_SOCKET) {
    say(client, {502, {}});
    return;
  }
  End server(s, stop_.get());
  string request = head.method + " " + head.path + " HTTP/1.1\r\nHost: 127.0.0.1:"
      + std::to_string(route->second.port) +
                   "\r\nConnection: close\r\n" + head.fields;
  if (head.body) request += "Content-Length: " + std::to_string(head.body) + "\r\n";
  rest.resize(std::min(rest.size(), head.body));
  size_t left = head.body - rest.size();
  if (!server.write(request + "\r\n" + rest, kWriteMs)) return;
  // The body and not a byte more, so no second request can hide behind the first.
  streams::relay(client, server, kIdleMs, [&](bool fromClient, size_t n) {
    if (fromClient && n > left) return false;
    if (fromClient) left -= n;
    return within(n);
  });
}

}  // namespace egress
