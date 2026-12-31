// The security properties that can be read from the finished program and from the running process: how the program file
// is protected, what it is linked with, and that the engine layer talks to this PC only.
//   guard_test SuperUltra.exe
#include <algorithm>
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <dbghelp.h>
#include <atomic>
#include <cstdio>
#include <fstream>
#include <set>
#include <thread>
#include "../engine/engine.h"
#include "../engine/loopback.h"
#include "../host/hardening.h"
using std::string;
namespace {
int g_ok = 0, g_bad = 0;
void check(bool ok, const string& what) {
  if (ok) g_ok++;
  else {
    g_bad++;
    printf("FAIL %s\n", what.c_str());
  }
}

// The program file as Windows sees it, without running it.
class Program {
 public:
  explicit Program(const wchar_t* path) : image_(LoadLibraryExW(path, nullptr,
      LOAD_LIBRARY_AS_IMAGE_RESOURCE | LOAD_LIBRARY_AS_DATAFILE)) {
    if (!image_) return;
    base_ = reinterpret_cast<const char*>(reinterpret_cast<ULONG_PTR>(image_) & ~ULONG_PTR{3});
    head = reinterpret_cast<const IMAGE_NT_HEADERS64*>(base_
        + reinterpret_cast<const IMAGE_DOS_HEADER*>(base_)->e_lfanew);
  }
  template<class T> const T* directory(int which) const {
    const DWORD at = head->OptionalHeader.DataDirectory[which].VirtualAddress;
    return at ? reinterpret_cast<const T*>(base_ + at) : nullptr;
  }
  std::set<string> libraries() const {
    std::set<string> out;
    const auto name = [&](DWORD at) {
      string s(base_ + at);
      for (char& c : s) c = static_cast<char>(tolower(c));
      out.insert(s);
    };
    for (auto* i = directory<IMAGE_IMPORT_DESCRIPTOR>(IMAGE_DIRECTORY_ENTRY_IMPORT); i && i->Name; i++)
      name(i->Name);
    for (auto* i = directory<IMAGE_DELAYLOAD_DESCRIPTOR>(IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT); i
        && i->DllNameRVA; i++)
      name(i->DllNameRVA);
    return out;
  }
  const IMAGE_NT_HEADERS64* head = nullptr;
 private:
  HMODULE image_;
  const char* base_ = nullptr;
};

void program(const wchar_t* path) {
  wchar_t full[MAX_PATH];
  GetFullPathNameW(path, MAX_PATH, full, nullptr);
  const Program p(full);
  check(p.head != nullptr, "the program can be read");
  if (!p.head) return;
  const WORD flags = p.head->OptionalHeader.DllCharacteristics;
  check(flags & IMAGE_DLLCHARACTERISTICS_DYNAMIC_BASE && flags & IMAGE_DLLCHARACTERISTICS_HIGH_ENTROPY_VA,
      "it loads at a random address");
  check(flags & IMAGE_DLLCHARACTERISTICS_NX_COMPAT, "its data cannot be executed");
  check(flags & IMAGE_DLLCHARACTERISTICS_GUARD_CF, "calls are checked (control flow guard)");
  const auto* load = p.directory<IMAGE_LOAD_CONFIG_DIRECTORY64>(IMAGE_DIRECTORY_ENTRY_LOAD_CONFIG);
  check(load && load->GuardFlags& IMAGE_GUARD_CF_FUNCTION_TABLE_PRESENT,
      "the table of valid call targets is there");
  check(load && load->DependentLoadFlags == LOAD_LIBRARY_SEARCH_SYSTEM32,
      "linked libraries come from System32 only");
  check(!p.directory<char>(IMAGE_DIRECTORY_ENTRY_EXPORT), "it offers no functions to other programs");
  // Everything it is linked with is part of Windows: no web view, no Node, no runtime to install.
  wchar_t system[MAX_PATH];
  GetSystemDirectoryW(system, MAX_PATH);
  for (const string& name : p.libraries()) {
    const std::wstring file = std::wstring(system) + L"\\" + std::wstring(name.begin(), name.end());
    const bool windows = name.starts_with("api-ms-win")
        || GetFileAttributesW(file.c_str()) != INVALID_FILE_ATTRIBUTES;
    check(windows && !name.starts_with("vcruntime") && !name.starts_with("msvcp")
        && !name.starts_with("webview"), name + " is part of Windows");
  }
}

void process() {
  hardening::begin();
  for (const string& what : hardening::missing()) check(false, "in force: " + what);
  check(!LoadLibraryW(L"\\\\127.0.0.1\\nothing\\x.dll"), "no library from a network share");
  // It lies beside this test. The installer lies in Downloads, where anybody may have put anything.
  const std::wstring beside = std::wstring(L"llama_router.dll");
  check(!LoadLibraryW(beside.c_str()), "no library from the program's own folder by its bare name");
}

// A small server on every address of this PC. It notes who called and what was asked.
struct Server {
  SOCKET s;
  int port = 0;
  std::atomic<int> calls{0};
  string from, asked, reply;
  std::thread t;
  explicit Server(string answer) : reply(std::move(answer)) {
    s = socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in a{};
    a.sin_family = AF_INET;
    bind(s, reinterpret_cast<sockaddr*>(&a), sizeof a);
    int n = sizeof a;
    getsockname(s, reinterpret_cast<sockaddr*>(&a), &n);
    port = ntohs(a.sin_port);
    listen(s, 4);
    t = std::thread([this] {
      for (;;) {
        sockaddr_in c{};
        int m = sizeof c;
        SOCKET k = accept(s, reinterpret_cast<sockaddr*>(&c), &m);
        if (k == INVALID_SOCKET) return;
        char b[4096], ip[64] = "";
        int r = recv(k, b, sizeof b, 0);
        inet_ntop(AF_INET, &c.sin_addr, ip, sizeof ip);
        from = ip;
        asked.assign(b, std::max(r, 0));
        calls++;
        send(k, reply.data(), static_cast<int>(reply.size()), 0);
        closesocket(k);
      }
    });
  }
  ~Server() {
    closesocket(s);
    t.join();
  }
};

void loopback() {
  Server target("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
  auto a = loopback_http("GET", 135, "/");  // Windows' own service, which runs as another account
  check(a.foreign && !a.status, "another account's program is told nothing");
  a = loopback_http("GET", target.port, "/health");
  check(!a.foreign, "a program of this account is talked to");
  check(a.status == 200 && a.body == "ok" && target.from == "127.0.0.1", "requests go to 127.0.0.1");
  check(target.asked.find("Host: 127.0.0.1:" + std::to_string(target.port)) != string::npos
      && target.asked.find("Authorization") == string::npos, "requests name this PC and carry no key");
  Server moved("HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:" + std::to_string(target.port)
      + "/x\r\nContent-Length: 0\r\n\r\n");
  a = loopback_http("GET", moved.port, "/");
  check(a.status == 302 && target.calls == 1, "a redirect is not followed");
}

// The driver of the standard engine only talks to a router; it starts and stops nothing itself.
void driver() {
  int port;
  {
    Server free("");
    port = free.port;
  }  // a port nothing listens on
  string error;
  const auto e = Engine::open(L"", Json::object({{"port", port}}), [](std::string_view) {}, error);
  check(!!e, "the engine opens");
  if (!e) return;
  check(!e->start(), "with no router, start says so and runs no program");
  check(bool(e->stop()), "stop with nothing running is quiet");
}

}  // namespace

int wmain(int argc, wchar_t **argv) {
  WSADATA d;
  if (WSAStartup(MAKEWORD(2, 2), &d) != 0) return puts("no network"), 2;
  if (argc != 2) return puts("guard_test SuperUltra.exe"), 2;
  process();
  program(argv[1]);
  loopback();
  driver();
  printf("guard: %d passed, %d failed\n", g_ok, g_bad);
  return g_bad != 0;
}
