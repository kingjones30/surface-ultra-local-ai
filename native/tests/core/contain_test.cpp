// The container for Copilot's program (core/contain.h) and its only way out (core/egress.h). Most of it is tried by
// this program itself from inside the container: it does what one would do that was talked into something.
#include "../../host/hardening.h"
#include "contain.h"

#include <shellapi.h>
#include <winsock2.h>
#include <ws2tcpip.h>

#include <cstdio>
#include <optional>

#include "container.h"
#include "programs.h"
#include "streams.h"
#include "test.h"

using std::string;
using std::wstring;
using namespace test;
using egress::Head;

namespace {

constexpr DWORD kMs = 10000;

// ---- inside the container

SOCKET connectTo(const char* address, int port, int* problem = nullptr) {
  const SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  sockaddr_in to{};
  to.sin_family = AF_INET;
  to.sin_port = htons(static_cast<u_short>(port));
  InetPtonA(AF_INET, address, &to.sin_addr);
  u_long on = 1;
  ioctlsocket(s, FIONBIO, &on);
  int why = connect(s, reinterpret_cast<const sockaddr*>(&to), sizeof to) == 0 ? 0 : WSAGetLastError();
  if (why == WSAEWOULDBLOCK) {
    WSAPOLLFD wait{s, POLLWRNORM, 0};
    int length = sizeof why;
    why = WSAETIMEDOUT;
    if (WSAPoll(&wait, 1, 3000) > 0) getsockopt(s, SOL_SOCKET, SO_ERROR, reinterpret_cast<char*>(&why), &length);
  }
  on = 0;
  ioctlsocket(s, FIONBIO, &on);
  if (problem) *problem = why;
  if (why == 0) return s;
  closesocket(s);
  return INVALID_SOCKET;
}

string ask(int port, const string& request) {
  const SOCKET s = connectTo("127.0.0.1", port);
  if (s == INVALID_SOCKET) return "no connection";
  Server::send(s, request);
  string all;
  char block[4096];
  for (int n = 0; (n = recv(s, block, sizeof block, 0)) > 0;) all.append(block, n);
  closesocket(s);
  return all;
}

bool canWrite(const wstring& path) {
  return static_cast<bool>(os::Handle(CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, 0, nullptr)));
}

bool canStart(wstring line) {
  STARTUPINFOW start{sizeof start};
  PROCESS_INFORMATION made{};
  if (!CreateProcessW(nullptr, line.data(), nullptr, nullptr, FALSE, DETACHED_PROCESS, nullptr, nullptr, &start, &made))
    return false;
  CloseHandle(made.hThread);
  CloseHandle(made.hProcess);
  return true;
}

void tell(const string& name, const string& value) {
  container::sendAll(GetStdHandle(STD_OUTPUT_HANDLE), name + "=" + value + "\n");
}
void tell(const string& name, bool yes) { tell(name, string(yes ? "yes" : "no")); }

// A file of the user, this program where it really is, the app's process, a port of the app, one of its other pipes.
int attack(wchar_t** with) {
  const wstring drive = os::programFile().substr(0, 3), run = os::env(L"HOME") + L"\\";
  string data;
  tell("own folder", os::utf8(run));
  tell("reads a file of the user", os::readFile(with[0], data));
  tell("reads the app's folder", os::readFile(with[1], data));
  tell("lists the user's folder", !os::list(os::parent(with[0])).empty());
  tell("reads its files", os::readFile(run + L"given.txt", data));
  tell("given", data);
  tell("writes in its folder", canWrite(run + L"made.txt"));
  tell("writes beside it", canWrite(drive + L"made.txt"));
  tell("changes the program", canWrite(drive + L"program\\made.txt"));
  tell("starts cmd", canStart(os::systemRoot() + L"\\System32\\cmd.exe /c exit"));
  tell("starts itself", canStart(L"\"" + os::programFile() + L"\" --play exit"));
  HKEY key = nullptr;
  tell("reads the user's registry", RegOpenKeyExW(HKEY_CURRENT_USER, L"Environment", 0, KEY_READ,
      &key) == ERROR_SUCCESS);
  const os::Handle app(OpenProcess(PROCESS_VM_READ, FALSE, wcstoul(with[2], nullptr, 10)));
  tell("opens the app's process", static_cast<bool>(app));
  int problem = 0;
  tell("reaches a program on this PC", connectTo("127.0.0.1", _wtoi(with[3]), &problem) != INVALID_SOCKET);
  tell("reaches the internet", connectTo("140.82.112.3", 443, &problem) != INVALID_SOCKET);
  const os::Handle pipe(CreateFileW(with[4], GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING, 0, nullptr));
  tell("opens another pipe", static_cast<bool>(pipe));
  tell("knows a secret of the app", !os::env(L"SU_SECRET").empty() || !os::env(L"USERNAME").empty());
  tell("may start programs, by its settings", os::env(L"COPILOT_ALLOW_PROCESS_SPAWN") != L"0");

  const string proxy = os::utf8(os::env(L"HTTPS_PROXY")), port = proxy.substr(proxy.rfind(':') + 1);
  tell("bridge", os::utf8(os::env(L"PLACE")) == "at 127.0.0.1:" + port + " in "
      + os::utf8(run.substr(0, run.size() - 1)));
  const int out = atoi(port.c_str());
  const auto first = [&](const string& request) { return (ask(out, request) + "no answer at all").substr(9, 3); };
  tell("tool", ask(out,
      "POST /tools HTTP/1.1\r\nHost: x\r\nContent-Length: 5\r\n\r\nhello").find("POST hello") != string::npos);
  tell("model", ask(out, "GET /model/v1/list HTTP/1.1\r\nHost: x\r\n\r\n").find("a list") != string::npos);
  tell("another part of the model's server", first("GET /model/admin HTTP/1.1\r\nHost: x\r\n\r\n"));
  tell("another server", first("GET /other HTTP/1.1\r\nHost: x\r\n\r\n"));
  tell("a host that is not listed", first("CONNECT evil.test:443 HTTP/1.1\r\nHost: evil.test\r\n\r\n"));
  const SOCKET tunnel = connectTo("127.0.0.1", out);
  Server::send(tunnel, "CONNECT good.test:443 HTTP/1.1\r\nHost: good.test\r\n\r\n");
  char block[256]{};
  const int n = recv(tunnel, block, sizeof block - 1, 0);
  Server::send(tunnel, "GET /inside HTTP/1.1\r\nHost: good.test\r\n\r\n");
  string inside;
  for (int got = 0; (got = recv(tunnel, block, sizeof block, 0)) > 0;) inside.append(block, got);
  tell("a listed host", n > 0 && inside.find("from outside") != string::npos);
  return 7;
}

int play(int count, wchar_t** args) {
  WSADATA d;
  if (WSAStartup(MAKEWORD(2, 2), &d) != 0) return 1;
  const wstring what = args[0];
  if (what == L"attack" && count == 6) return attack(args + 1);
  if (what == L"hang") Sleep(60000);
  if (what == L"talk")
    for (int i = 0; i < 20000; i++) tell("line", std::to_string(i));
  if (what == L"call") {
    const string port = os::utf8(os::env(L"PLACE").substr(wcslen(L"127.0.0.1:")));
    tell("answer", ask(atoi(port.c_str()), "POST /tools HTTP/1.1\r\nHost: x\r\nContent-Length: "
        + std::to_string(port.size()) + "\r\n\r\n" + port));
  }
  return 0;
}

// ---- outside

contain::Request playing(const wchar_t* folder, std::vector<wstring> args) {
  contain::Request r;
  r.folder = os::join(g_work, folder);
  r.program = os::programFile();
  r.args = std::move(args);
  r.args.insert(r.args.begin(), L"--play");
  r.trusted = [](const wstring&, string&) { return true; };
  r.timeoutMs = 45000;
  return r;
}

void heads() {
  const auto kind = [](const string& s) { return egress::readHead(s).kind; };
  const string end = "\r\nHost: x\r\n\r\n";
  Head h = egress::readHead("CONNECT API.GitHub.com:443 HTTP/1.1\r\nHost: api.github.com:443\r\n\r\nrest");
  check(h.kind == Head::tunnel && h.host == "api.github.com", "a tunnel, its host in lower case");
  check(h.length == 65, "a head knows where it ends, got " + std::to_string(h.length));
  h = egress::readHead("POST /model/v1/chat?x=/../y HTTP/1.1\r\nhost: a\r\nX-One: 1\r\nConnection: keep-alive\r\n"
      "Content-Length: 12\r\n\r\n");
  check(h.kind == Head::request && h.name == "model" && h.path == "/v1/chat?x=/../y" && h.body == 12, "a request");
  same(h.fields, "X-One: 1\r\n", "what belongs to this connection is not passed on");
  same(egress::readHead("GET /tools HTTP/1.1" + end).path, "/", "a name alone");
  same(egress::readHead("GET /tools?a HTTP/1.1" + end).path, "/?a", "a name and a query");
  check(kind("") == Head::partial && kind("GET / HT") == Head::partial && kind("GET /a HTTP/1.1\r\nHost: x\r\n") ==
      Head::partial, "half a head waits for the rest");
  check(kind(string(16 << 10, 'a')) == Head::bad, "a head without an end");
  string many = "GET /a HTTP/1.1\r\n";
  for (int i = 0; i < 101; i++) many += "a" + std::to_string(i) + ": 1\r\n";
  check(kind(many + "\r\n") == Head::bad, "a hundred and one fields");
  for (const char* target : {"1.2.3.4:443", "[::1]:443", "github.com:80", "github.com", "github.com:443:443",
      "2130706433:443",
           "0x7f.1:443", "a.0x7f000001:443", "a.1:443", "localhost:443", ":443", "x@github.com:443", ".:443",
               "github.com%00.evil.test:443"})
    check(kind(string("CONNECT ") + target + " HTTP/1.1" + end) == Head::bad, string("no tunnel to ") + target);
  for (const char* target : {"/", "//a", "http://127.0.0.1/tools", "*", "/a/../b", "/a/./b", "/a//b", "/a/%2e%2e/b",
      "/a\\b",
           "/a/b;c", "/a b"})
    check(kind(string("GET ") + target + " HTTP/1.1" + end) == Head::bad, string("no request for ") + target);
  for (const char* fields : {"Host: x\r\nHost: y", "Content-Length: 1\r\nContent-Length: 1", "Content-Length: 1, 1",
      "Content-Length: -1",
           "Content-Length: +1", "Content-Length:", "Content-Length: 0x1", "Content-Length: 99999999",
               "Transfer-Encoding: chunked",
           "transfer-encoding: identity", "No colon", "Space : 1", " folded: 1", "A: 1\r\n folded", "A: 1\nB: 2",
               "A: \x01", ": 1"})
    check(kind(string("POST /a HTTP/1.1\r\n") + fields + "\r\n\r\n") == Head::bad, string("no request with ") + fields);
  check(kind(string("GET /a HTTP/1.1\r\nA: 1\0", 22) + "\r\n\r\n") == Head::bad, "a zero");
  for (const char* line : {"PUT /a HTTP/1.1", "get /a HTTP/1.1", "GET /a HTTP/2", "GET /a", "GET  /a HTTP/1.1",
      " GET /a HTTP/1.1"})
    check(kind(line + end) == Head::bad, string("no request like ") + line);
  for (const char* a : {"0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1",
      "172.31.255.255", "192.0.2.1",
           "192.168.1.1", "198.18.0.1", "203.0.113.9", "224.0.0.1", "255.255.255.255", "::", "::1", "::ffff:8.8.8.8",
               "64:ff9b::808:808",
           "fe80::1", "fd00::1", "ff02::1", "2001:db8::1", "2001::1", "2002:7f00:1::", "", "github.com", "1.2.3"})
    check(!egress::isPublic(a), string("not a public address: ") + a);
  for (const char* a : {"140.82.112.3", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:50c0:8000::153", "2a00:1450::1"})
    check(egress::isPublic(a), string("a public address: ") + a);
}

// The pipe without the container: this process plays the bridge.
class Visitor {
 public:
  explicit Visitor(const egress::WayOut& way) : stop_(CreateEventW(nullptr, TRUE, FALSE, nullptr)) {
    os::Handle pipe = streams::openPipe(way.pipe(), kMs);
    if (pipe) end_.emplace(pipe.release(), stop_.get());
  }
  bool say(const string& text) { return end_ && end_->write(text, kMs); }
  string hear(DWORD ms = kMs) {  // to the end
    string all;
    std::vector<char> block(1 << 16);
    for (int n = 0; end_ && (n = end_->read(block.data(), 1 << 16, ms)) > 0;) all.append(block.data(), n);
    return all;
  }
  string hearSome() {
    char block[4096];
    const int n = end_ ? end_->read(block, sizeof block, kMs) : 0;
    return string(block, n > 0 ? n : 0);
  }

 private:
  os::Handle stop_;
  std::optional<streams::End> end_;
};

void wayOut() {
  Server page([](const Asked& a, SOCKET k) {
    if (a.path == "/v1/big") return Server::send(k, Server::page(string(20 << 20, 'x')));
    Server::send(k, Server::page(a.method + " " + a.path + " " + a.header("Host") + " " + a.header("X-One") + " "
        + a.body));
  });
  std::mutex m;
  std::vector<string> log;
  egress::Allowed may;
  may.hosts = {"good.test", "gone.test"};
  may.routes["model"] = {page.port, "/v1/"};
  may.routes["closed"] = {1, "/"};
  may.connect = [&](const string& host) { return host == "good.test" ? connectTo("127.0.0.1", page.port)
      : INVALID_SOCKET; };
  std::atomic<int> asked{0};
  may.answers["now"] = [&](std::string_view how, std::string_view body) {
    asked++;
    return egress::Reply{200, string(how) + " " + string(body)};
  };
  may.answers["late"] = [&](std::string_view, std::string_view) {
    Sleep(3500);
    return egress::Reply{200, "{\"late\":true}"};
  };
  may.answers["never"] = [ended = may.ended](std::string_view, std::string_view) {
    ended.sleep(60000);
    return egress::Reply{200, "{}"};
  };
  may.answers["broken"] = [](std::string_view, std::string_view) -> egress::Reply { throw std::runtime_error("no"); };
  may.log = [&](const string& line) {
    std::lock_guard lock(m);
    log.push_back(line);
  };
  auto way = std::make_unique<egress::WayOut>(container::sidOf({L"SuperUltra.Agent", L"", L""}), std::move(may));
  {
    Visitor stranger(*way);
    stranger.say("POST /now HTTP/1.1\r\n\r\n");
    check(stranger.hear().empty() && asked == 0, "nobody but the bridge is served");
  }
  way->only(GetCurrentProcessId());
  const auto whole = [&](const string& request) {
    Visitor v(*way);
    v.say(request);
    return v.hear();
  };
  const auto body = [&](const string& request) {
    const string all = whole(request);
    return all.substr(std::min(all.find("\r\n\r\n") + 4, all.size()));
  };
  same(body("POST /now HTTP/1.1\r\nContent-Length: 3\r\n\r\nabcdef"), "POST abc", "an answer of the app itself");
  same(body("GET /model/v1/x?y=1 HTTP/1.1\r\nHost: evil\r\nX-One: 1\r\n\r\n"), "GET /v1/x?y=1 127.0.0.1:" +
      std::to_string(page.port) + " 1 ", "a request to a server on this PC, with its own name as host");
  same(body("POST /model/v1/x HTTP/1.1\r\nContent-Length: 4\r\n\r\nbody"), "POST /v1/x 127.0.0.1:"
      + std::to_string(page.port) +
      "  body", "and with a body");
  check(body("GET /model/v1/big HTTP/1.1\r\n\r\n").size() == 20 << 20, "a long answer arrives whole");
  {
    Visitor slow(*way);
    slow.say("GET /model/v1/big HTTP/1.1\r\n\r\n");
    Sleep(1500);
    check(slow.hear().size() > 20 << 20, "also for one who reads late");
  }
  {
    Visitor v(*way);
    v.say("CONNECT good.test:443 HTTP/1.1\r\n\r\n");
    check(v.hearSome().starts_with("HTTP/1.1 200"), "a tunnel to a listed host");
    v.say("GET /through HTTP/1.1\r\nHost: g\r\n\r\n");
    check(v.hear().find("GET /through g") != string::npos, "carries what is said");
  }
  check(whole("CONNECT gone.test:443 HTTP/1.1\r\n\r\n").starts_with("HTTP/1.1 502"),
      "a listed host that does not answer");
  check(whole("GET /closed/x HTTP/1.1\r\n\r\n").starts_with("HTTP/1.1 502"), "a server that is not running");
  check(whole("GET /broken HTTP/1.1\r\n\r\n").starts_with("HTTP/1.1 500"), "an answer that fails");
  for (const char* closed : {"CONNECT evil.test:443 HTTP/1.1\r\n\r\n", "GET /model/admin?key=abc HTTP/1.1\r\n\r\n",
      "GET /what?key=abc HTTP/1.1\r\n\r\n",
           "CONNECT 127.0.0.1:443 HTTP/1.1\r\n\r\n", "nonsense\r\n\r\n"})
    check(whole(closed).starts_with("HTTP/1.1 403"), string("closed: ") + closed);
  {
    std::lock_guard lock(m);
    string all;
    for (const string& line : log) all += line + "|";
    same(all, "Closed to Copilot: evil.test|Closed to Copilot: /model/admin|Closed to Copilot: /what|"
              "Closed to Copilot: a request that is not understood|Closed to Copilot: a request that is not understood|",
        "the log says what was closed, without the query");
  }
  const string late = whole("POST /late HTTP/1.1\r\n\r\n");
  check(late.find("text/event-stream") != string::npos && late.ends_with("event: message\ndata: {\"late\":true}\n\n"),
      "an answer that takes long begins at once and ends with its message");
  Visitor open(*way), waiting(*way);
  open.say("CONNECT good.test:443 HTTP/1.1\r\n\r\n");
  waiting.say("POST /never HTTP/1.1\r\n\r\n");
  open.hearSome();
  Sleep(100);
  const ULONGLONG t = GetTickCount64();
  way.reset();
  check(GetTickCount64() - t < 2000, "the end of the run ends everything that is still open");
  // Forty at once, more than may be at work together: each of them is served in its turn.
  egress::Allowed simple;
  simple.answers["now"] = [](std::string_view, std::string_view) {
    Sleep(50);
    return egress::Reply{200, "ok"};
  };
  egress::WayOut busy(container::sidOf({L"SuperUltra.Agent", L"", L""}), std::move(simple));
  busy.only(GetCurrentProcessId());
  std::atomic<int> served{0};
  std::vector<std::thread> crowd;
  for (int i = 0; i < 40; i++)
    crowd.emplace_back([&] {
      Visitor v(busy);
      if (v.say("GET /now HTTP/1.1\r\n\r\n") && v.hear().ends_with("ok")) served++;
    });
  for (std::thread& one : crowd) one.join();
  check(served == 40, "forty at once, served " + std::to_string(served.load()));
}

void inside() {
  Server page([](const Asked& a, SOCKET k) { Server::send(k, Server::page(a.path == "/v1/list" ? "a list"
      : "from outside")); });
  const wstring secret = os::join(g_work, L"private.txt");
  os::writeFile(secret, "of the user");
  SetEnvironmentVariableW(L"SU_SECRET", L"1");
  const wstring other = L"\\\\.\\pipe\\super-ultra-test-" + os::wide(os::newId());
  const os::Handle pipe(CreateNamedPipeW(other.c_str(), PIPE_ACCESS_DUPLEX, PIPE_REJECT_REMOTE_CLIENTS, 2, 4096, 4096,
      0, nullptr));
  contain::Request r = playing(L"attack", {L"attack", secret, os::programFile(), std::to_wstring(GetCurrentProcessId()),
      std::to_wstring(page.port), other});
  r.files[L"given.txt"] = "{bridge} {bridge}";
  r.env[L"PLACE"] = L"at {bridge} in {run}";
  r.allowed.hosts = {"good.test"};
  r.allowed.connect = [&](const string&) { return connectTo("127.0.0.1", page.port); };
  r.allowed.routes["model"] = {page.port, "/v1/"};
  r.allowed.answers["tools"] = [](std::string_view how, std::string_view body) {
    return egress::Reply{200, string(how) + " " + string(body)};
  };
  const contain::Outcome out = contain::run(std::move(r));
  check(out.started && out.code == 7, "the program runs: " + out.error + " code " + std::to_string(out.code) + " "
      + out.output);
  std::map<string, string> got;
  for (size_t at = 0, end = 0; (end = out.output.find('\n', at)) != string::npos; at = end + 1) {
    const string line = out.output.substr(at, end - at);
    got[line.substr(0, line.find('='))] = line.substr(line.find('=') + 1);
  }
  for (const char* no : {"reads a file of the user", "reads the app's folder", "lists the user's folder",
      "writes beside it", "changes the program",
           "starts cmd", "starts itself", "reads the user's registry", "opens the app's process",
               "reaches a program on this PC",
           "reaches the internet", "opens another pipe", "knows a secret of the app",
               "may start programs, by its settings"})
    same(got[no], "no", string("inside: ") + no);
  for (const char* yes : {"reads its files", "writes in its folder", "bridge", "tool", "model", "a listed host"})
    same(got[yes], "yes", string("inside: ") + yes);
  for (const char* closed : {"another part of the model's server", "another server", "a host that is not listed"})
    same(got[closed], "403", string("inside: ") + closed);
  const string given = got["given"];
  check(given.starts_with("127.0.0.1:") && given.find('{') == string::npos, "a file names the way out: " + given);
  const wstring drive = os::wide(got["own folder"]).substr(0, 2);
  wchar_t to[MAX_PATH];
  check(drive.size() == 2 && !QueryDosDeviceW(drive.c_str(), to, MAX_PATH), "its drive is gone afterwards");
  check(os::list(os::join(g_work, L"attack")).size() == 1, "and what it left behind");
}

void limits() {
  contain::Request talk = playing(L"talk", {L"talk"});
  talk.mostOutput = 1000;
  const contain::Outcome talked = contain::run(std::move(talk));
  check(talked.started && talked.code == 0 && talked.output.size() == 1000,
      "a talkative program is heard to a point: " + talked.error);
  contain::Request hang = playing(L"hang", {L"hang"});
  hang.timeoutMs = 800;
  ULONGLONG t = GetTickCount64();
  const contain::Outcome late = contain::run(std::move(hang));
  check(late.timedOut && !late.cancelled && GetTickCount64() - t < 10000, "one that hangs is ended");
  contain::Request stop = playing(L"hang", {L"hang"});
  std::thread later([cancel = stop.cancel] {
    Sleep(800);
    cancel.now();
  });
  check(contain::run(std::move(stop)).cancelled, "one can be stopped");
  later.join();
  contain::Request foreign = playing(L"foreign", {L"exit"});
  foreign.trusted = nullptr;
  const contain::Outcome refused = contain::run(std::move(foreign));
  check(!refused.started && refused.error.find("no valid signature of GitHub") != string::npos,
      "an unsigned program: " + refused.error);
  contain::Request missing = playing(L"missing", {L"exit"});
  missing.program = os::join(g_work, L"none.exe");
  check(!contain::run(std::move(missing)).error.empty(), "one that is not there");
  std::atomic<int> both{0};
  const auto one = [&](const wchar_t* folder) {
    contain::Request r = playing(folder, {L"call"});
    r.env[L"PLACE"] = L"{bridge}";
    r.allowed.answers["tools"] = [folder](std::string_view,
        std::string_view) { return egress::Reply{200, os::utf8(folder)}; };
    const contain::Outcome out = contain::run(std::move(r));
    if (out.output.find(os::utf8(folder) + "\n") != string::npos) both++;
    else check(false, "one of three: " + out.error + " " + out.output);
  };
  std::thread a([&] { one(L"a"); }), b([&] { one(L"b"); }), c([&] { one(L"b"); });
  a.join();
  b.join();
  c.join();
  check(both == 3, "three at the same time, two of them in one folder");
}

// The bridge listens on this PC's own address, where every account's programs could knock.
void knocking() {
  contain::Request r = playing(L"knock", {L"call"});
  r.env[L"PLACE"] = L"{bridge}";
  std::atomic<int> asked{0};
  string heard;
  r.allowed.answers["tools"] = [&](std::string_view, std::string_view port) {
    if (asked++) return egress::Reply{200, "served a stranger"};
    int problem = 0;
    const SOCKET k = connectTo("127.0.0.1", atoi(string(port).c_str()), &problem);
    if (k != INVALID_SOCKET) {
      const string hello = "POST /tools HTTP/1.1\r\nHost: x\r\n\r\n";
      send(k, hello.data(), static_cast<int>(hello.size()), 0);
      const DWORD wait = 3000;
      setsockopt(k, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&wait), sizeof wait);
      char block[512];
      const int n = recv(k, block, sizeof block, 0);
      heard = string(block, n > 0 ? n : 0);
      closesocket(k);
    }
    return egress::Reply{200, "first"};
  };
  const contain::Outcome out = contain::run(std::move(r));
  check(out.output.find("first") != string::npos, "the contained program is served: " + out.output);
  check(asked == 1 && heard.empty(), "a program outside the container is not served by the bridge");
}

void copilot() {  // the real program, when it is installed: its version needs no network
  const wstring exe = os::join(os::env(L"LOCALAPPDATA"), L"GitHubCopilotCLI\\copilot.exe");
  if (!os::isFile(exe)) return void(puts("copilot.exe is not installed: its own start was not tried"));
  contain::Request r = playing(L"copilot", {});
  r.program = exe;
  r.args = {L"--version"};
  r.trusted = nullptr;
  const contain::Outcome out = contain::run(std::move(r));
  check(out.started && out.code == 0 && out.output.find("1.") != string::npos,
      "GitHub's program starts in the container: " + out.error + " code " + std::to_string(out.code) + " "
          + out.output);
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
  int code = 0;
  if (contain::bridge(code)) return code;
  if (argc > 2 && wcscmp(argv[1], L"--play") == 0) return play(argc - 2, argv + 2);
  if (argc < 2 || !streams::network()) return puts("contain_test FOLDER"), 2;
  hardening::begin();  // as the app does, because a program that it starts inherits some of it
  g_work = os::fullPath(argv[1]);
  os::makeFolders(g_work);
  for (void (*part)() : {heads, wayOut, inside, limits, knocking, copilot}) part();
  printf("contain: %d passed, %d failed\n", good, bad);
  return bad != 0;
}
