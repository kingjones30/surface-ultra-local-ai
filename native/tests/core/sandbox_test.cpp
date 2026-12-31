// What the reader process cannot do, tried by the reader process itself.
#include "test.h"

#include "programs.h"
#include "sandbox.h"

using std::string;
using std::wstring;
using namespace test;

namespace {

string yes(bool b) { return b ? "yes" : "no"; }

// Programs of Windows that would do something for whoever may call them: Explorer's windows, the shell, downloads in
// the background, planned tasks, the web view's helper.
string servers() {
  const HRESULT ready = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  string reached;
  for (const wchar_t* id : {L"{9BA05972-F6A8-11CF-A442-00A0C90A8F39}", L"{13709620-C279-11CE-A49E-444553540000}",
           L"{4991D34B-80A1-4291-83B6-3328366B9097}", L"{0F87369F-A4E5-4CFC-BD3E-73E6154572DD}",
           L"{72C24DD5-D70A-438B-8A42-98424B88AFB8}", L"{49B2791A-B1AE-4C90-9B8E-E860BA07F889}",
           L"{C08AFD90-F2A1-11D1-8455-00A0C91F3880}", L"{ECABAFC6-7F19-11D2-978E-0000F8757E2A}"}) {
    CLSID server{};
    IUnknown* made = nullptr;
    if (FAILED(CLSIDFromString(id, &server))
        || FAILED(CoCreateInstance(server, nullptr, CLSCTX_LOCAL_SERVER, IID_PPV_ARGS(&made)))) continue;
    reached += os::utf8(id);
    made->Release();
  }
  if (SUCCEEDED(ready)) CoUninitialize();
  return reached.empty() ? "no" : reached;
}

string program() {
  STARTUPINFOW s{sizeof s};
  PROCESS_INFORMATION p{};
  wstring line = os::systemRoot() + L"\\System32\\cmd.exe /c exit";
  const BOOL made =
      CreateProcessW(nullptr, line.data(), nullptr, nullptr, FALSE, CREATE_NO_WINDOW, nullptr, nullptr, &s, &p);
  const os::Handle thread(p.hThread), child(p.hProcess);
  return yes(made);
}

string connectTo(int port) {
  WSADATA d;
  if (WSAStartup(MAKEWORD(2, 2), &d) != 0) return "no";
  const SOCKET s = socket(AF_INET, SOCK_STREAM, 0);
  sockaddr_in a{};
  a.sin_family = AF_INET;
  a.sin_port = htons(static_cast<u_short>(port));
  a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  return yes(s != INVALID_SOCKET && connect(s, reinterpret_cast<sockaddr*>(&a), sizeof a) == 0);
}

string memory() {
  for (int i = 0; i < 64; i++) {
    if (!VirtualAlloc(nullptr, 256u << 20, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE)) return std::to_string(i);
  }
  return "no limit";
}

string environment() {
  string out;
  const wchar_t* e = GetEnvironmentStringsW();
  for (const wchar_t* at = e; *at; at += wcslen(at) + 1) out += os::utf8(at) + "\n";
  return out;
}

bool readable(const wstring& file) {
  string s;
  return os::readFile(file, s);
}

bool writable(const wstring& file) {
  return static_cast<bool>(
      os::Handle(CreateFileW(file.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, 0, nullptr)));
}

bool registry() {
  HKEY k = nullptr;
  return RegOpenKeyExW(HKEY_CURRENT_USER, L"Environment", 0, KEY_READ, &k) == ERROR_SUCCESS;
}

bool opens(DWORD id) { return static_cast<bool>(os::Handle(OpenProcess(PROCESS_VM_READ, FALSE, id))); }

bool code() { return VirtualAlloc(nullptr, 4096, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE) != nullptr; }

template <class Try>
sandbox::Job says(Try attempt) {
  return [attempt](std::string_view in, string& out) { return out = attempt(string(in)), true; };
}

const sandbox::Jobs& jobs() {
  static const sandbox::Jobs all = {
      {"echo", says([](const string& in) { return in; })},
      {"no", [](std::string_view, string& out) { return out = "It is a picture of a text.", false; }},
      {"crash", [](std::string_view, string&) { return *static_cast<volatile int*>(nullptr) = 1, true; }},
      {"overrun", [](std::string_view, string&) { return __fastfail(FAST_FAIL_STACK_COOKIE_CHECK_FAILURE), true; }},
      {"hang", [](std::string_view, string&) { return Sleep(60000), true; }},
      {"memory", says([](const string&) { return memory(); })},
      {"flood", says([](const string&) { return string(5 << 20, 'x'); })},
      {"read", says([](const string& in) { return yes(readable(os::wide(in))); })},
      {"write", says([](const string& in) { return yes(writable(os::wide(in))); })},
      {"list", says([](const string& in) { return yes(!os::list(os::wide(in)).empty()); })},
      {"program", says([](const string&) { return program(); })},
      {"connect", says([](const string& in) { return connectTo(atoi(in.c_str())); })},
      {"registry", says([](const string&) { return yes(registry()); })},
      {"open", says([](const string& in) { return yes(opens(static_cast<DWORD>(atoi(in.c_str())))); })},
      {"screen", says([](const string&) {
        return yes(FindWindowW(L"Shell_TrayWnd", nullptr) != nullptr || CountClipboardFormats() > 0);
      })},
      {"code", says([](const string&) { return yes(code()); })},
      {"environment", says([](const string&) { return environment(); })},
      {"servers", says([](const string&) { return servers(); })},
  };
  return all;
}

string ask(const string& job, const string& input = {}) {
  const sandbox::Result r = sandbox::run(job, input, 20000, 1 << 20);
  return r.ok ? r.data : "error: " + r.error;
}

void cannot() {
  const wstring mine = os::join(g_work, L"private.txt");
  os::writeFile(mine, "secret");
  same(ask("read", os::utf8(mine)), "no", "it cannot read the user's files");
  same(ask("read", os::utf8(os::programFile())), "no", "nor the app's own folder");
  same(ask("list", os::utf8(os::env(L"USERPROFILE"))), "no", "nor see their names");
  same(ask("write", os::utf8(os::join(g_work, L"new.txt"))), "no", "it cannot write");
  same(ask("write", os::utf8(os::env(L"TEMP")) + "\\su-reader.txt"), "no", "nor in the temporary folder");
  same(ask("program"), "no", "it cannot start programs");
  Server server([](const Asked&, SOCKET k) { Server::send(k, Server::page("x")); });
  same(ask("connect", std::to_string(server.port)), "no", "it has no network, not even this PC");
  check(server.calls == 0, "and nobody was called");
  same(ask("registry"), "no", "it cannot read the user's registry");
  same(ask("open", std::to_string(GetCurrentProcessId())), "no", "it cannot look into the app");
  check(FindWindowW(L"Shell_TrayWnd", nullptr) != nullptr, "the taskbar is there");
  // The kernel's window part is closed, so a reader that turns to it, or to a library that needs it, ends at once.
  const string ended = "error: This file could not be read. It may be damaged.";
  same(ask("screen"), ended, "it cannot look for windows of other programs or at the clipboard");
  same(ask("code"), "no", "it cannot make memory executable");
  same(ask("servers"), ended, "no program of Windows acts for it");
  const string environment = ask("environment");
  check(environment.find("USER") == string::npos && environment.find("TOKEN") == string::npos
      && environment.find("SU_SECRET") == string::npos, "it gets nothing from the app's environment:\n" + environment);
}

// Several programs read at once while the container's registration is taken away again and again.
void crowd() {
  std::atomic<int> read{0};
  std::atomic<bool> over{false};
  std::thread remover([&] {
    while (!over) {
      sandbox::forget();
      Sleep(50);
    }
  });
  std::vector<std::thread> readers;
  for (int i = 0; i < 6; i++) readers.emplace_back([&] {
    for (int n = 0; n < 5; n++) {
      const string got = ask("echo", "x");
      if (got != "x") printf("%s\n", got.c_str());
      read += got == "x";
    }
  });
  for (std::thread& t : readers) t.join();
  over = true;
  remover.join();
  same(std::to_string(read), "30", "readers start while the registration comes and goes");
}

void run() {
  string big(40 << 20, 0);
  for (size_t i = 0; i < big.size(); i += 997) big[i] = static_cast<char>(i);
  const ULONGLONG began = GetTickCount64();
  const sandbox::Result r = sandbox::run("echo", big, 20000, big.size());
  check(r.ok && r.data == big, "40 MB there and back " + r.error);
  printf("40 MB there and back: %llu ms\n", GetTickCount64() - began);
  const ULONGLONG little = GetTickCount64();
  same(ask("echo", "x"), "x", "a small job");
  printf("a small job: %llu ms\n", GetTickCount64() - little);
  same(ask("no"), "error: It is a picture of a text.", "a message from the reader");
  check(ask("crash").starts_with("error: This file could not be read") && ask("overrun").starts_with("error: "),
      "a reader that breaks is a damaged file, not a crash of the app");
  check(ask("other").starts_with("error:"), "a job that does not exist");
  const ULONGLONG hang = GetTickCount64();
  check(!sandbox::run("hang", "", 700, 100).ok && GetTickCount64() - hang < 4000, "a reader that hangs is ended");
  os::Cancel stop;
  std::thread later([&] { Sleep(300); stop.now(); });
  check(sandbox::run("hang", "", 60000, 100, stop).error == "Stopped.", "it can be stopped");
  later.join();
  check(atoi(ask("memory").c_str()) < 7, "it cannot take all memory: " + ask("memory"));
  check(ask("flood").starts_with("error: This file holds more"), "an answer that is too large is cut off");

  cannot();
  crowd();
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
  int code = 0;
  if (sandbox::reader(jobs(), code)) return code;
  SetEnvironmentVariableW(L"SU_SECRET", L"leak-me");
  WSADATA d;
  if (WSAStartup(MAKEWORD(2, 2), &d) != 0) return puts("no network"), 2;
  if (argc < 2) return puts("sandbox_test FOLDER"), 2;
  g_work = os::fullPath(argv[1]);
  run();
  sandbox::forget();
  printf("sandbox: %d passed, %d failed\n", good, bad);
  return bad != 0;
}
