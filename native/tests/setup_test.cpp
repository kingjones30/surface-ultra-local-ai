// The installer against everything that can go wrong. A copy of this program plays the app: what it does depends on
// the files beside it (see play()).
//   setup_test FOLDER
#include "install.h"

#include <algorithm>
#include <windows.h>

#include <shellapi.h>
#include <shlobj.h>
#include <wrl/client.h>

#include <cstdio>
#include <map>
#include <thread>

#include "archive.h"
#include "json.h"
#include "os.h"
#include "programs.h"

using Microsoft::WRL::ComPtr;
using std::string;
using std::wstring;

namespace {

int g_ok = 0, g_bad = 0;
void check(bool ok, const string& what) {
  ok ? g_ok++ : g_bad++;
  if (!ok) printf("FAILED %s\n", what.c_str());
}

// ---- the played app

UINT g_quit = 0;
bool g_stubborn = false;
LRESULT CALLBACK windowProc(HWND h, UINT m, WPARAM w, LPARAM l) {
  if (m == g_quit && !g_stubborn) PostQuitMessage(0);
  return DefWindowProcW(h, m, w, l);
}
int play(bool checking) {
  const wstring dir = os::parent(os::programFile());
  const auto beside = [&](const wchar_t* name) { return os::isFile(os::join(dir, name)); };
  if (checking) return beside(L"broken.txt") ? 1 : 0;
  if (beside(L"dies.txt")) return 3;
  if (beside(L"hangs.txt")) return Sleep(60000), 0;
  g_stubborn = beside(L"stubborn.txt");
  g_quit = RegisterWindowMessageW(setup::kQuitMessage);
  WNDCLASSW wc{};
  wc.lpfnWndProc = windowProc;
  wc.hInstance = GetModuleHandleW(nullptr);
  wc.lpszClassName = setup::kWindowClass;
  RegisterClassW(&wc);
  CreateWindowW(setup::kWindowClass, L"played", WS_OVERLAPPED, 0, 0, 10, 10, nullptr, nullptr, wc.hInstance, nullptr);
  int count = 0;
  wchar_t** words = CommandLineToArgvW(GetCommandLineW(), &count);
  const bool trial = count == 3 && wcscmp(words[1], setup::kTrialOption) == 0;
  if (trial || (count == 3 && wcscmp(words[1], setup::kStartedOption) == 0)) {
    const os::Handle started(OpenEventW(EVENT_MODIFY_STATE, FALSE, (wstring(L"Local\\") + words[2]).c_str()));
    if (started) SetEvent(started.get());
    if (trial) return 0;
  }
  SetTimer(nullptr, 0, 90000, [](HWND, UINT, UINT_PTR, DWORD) { PostQuitMessage(0); });
  MSG msg;
  while (GetMessageW(&msg, nullptr, 0, 0) > 0) DispatchMessageW(&msg);
  return 0;
}

// ---- helpers

string u16(unsigned v) { return {static_cast<char>(v), static_cast<char>(v >> 8)}; }
string u32(unsigned v) { return u16(v & 0xffff) + u16(v >> 16); }
string zipOf(const std::map<string, string>& files) {
  string out, list;
  for (const auto& [name, data] : files) {
    const unsigned size = static_cast<unsigned>(data.size());
    const string about = u16(20) + u16(0x800) + u16(0) + u16(0) + u16(0x5c21) + u32(archive::crc32(data)) + u32(size)
        + u32(size) + u16(static_cast<unsigned>(name.size())) + u16(0);
    list += u32(0x02014b50) + u16(20) + about + u16(0) + u16(0) + u16(0) + u32(0)
        + u32(static_cast<unsigned>(out.size())) + name;
    out += u32(0x04034b50) + about + name + data;
  }
  const unsigned count = static_cast<unsigned>(files.size());
  return out + list + u32(0x06054b50) + u16(0) + u16(0) + u16(count) + u16(count)
      + u32(static_cast<unsigned>(list.size())) + u32(static_cast<unsigned>(out.size())) + u16(0);
}

wstring g_root;
setup::Places g_places;
string g_program;

string package(const string& version, const std::map<string, string>& more = {}) {
  std::map < string,
      string > files = {{"SuperUltra.exe", g_program}, {"Uninstall.exe", "remover"},
          {"repo/scripts/a.ps1", "script " + version}, {"repo/VERSION", version}};
  files.insert(more.begin(), more.end());
  return zipOf(files);
}
setup::Outcome install(const string& version, const string& zip, setup::Wish wish = {}) {
  wish.patience = std::min(wish.patience, 4000);
  return setup::install(g_places, zip, version, wish, [](int, const char*) {});
}
string content(const wstring& file) {
  string s;
  os::readFile(file, s);
  return s;
}
string there() { return content(os::join(g_places.program, L"repo\\VERSION")); }
bool leftovers() { return os::isFolder(g_places.program + L".new") || os::isFolder(g_places.program + L".old"); }
// Only the played app of this test: the user's own window has the same class, and is none of our business.
bool appOpen(DWORD* id = nullptr) {
  for (HWND w = nullptr; (w = FindWindowExW(nullptr, w, setup::kWindowClass, nullptr)) != nullptr;) {
    DWORD process = 0, size = MAX_PATH;
    GetWindowThreadProcessId(w, &process);
    const os::Handle h(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, process));
    wchar_t path[MAX_PATH];
    if (!h || !QueryFullProcessImageNameW(h.get(), 0, path, &size) || !os::sameText(os::parent(path), g_places.program))
      continue;
    if (id) *id = process;
    return true;
  }
  return false;
}
void openApp() {
  string error;
  process::open(os::join(g_places.program, setup::kProgram), error);
  for (int i = 0; i < 50 && !appOpen(); i++) Sleep(100);
}
void endApp() {  // only the played one
  DWORD id = 0;
  while (appOpen(&id)) {
    const os::Handle h(OpenProcess(PROCESS_TERMINATE | SYNCHRONIZE, FALSE, id));
    TerminateProcess(h.get(), 0);
    WaitForSingleObject(h.get(), 3000);
  }
}
string registered(const wchar_t* name) {
  wchar_t text[1000] = L"";
  DWORD size = sizeof text;
  RegGetValueW(HKEY_CURRENT_USER, g_places.registry.c_str(), name, RRF_RT_REG_SZ, nullptr, text, &size);
  return os::utf8(text);
}
void autostart(const wchar_t* name, const wstring& script) {
  ComPtr<IShellLinkW> s;
  ComPtr<IPersistFile> f;
  if (FAILED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&s)))) return;
  s->SetPath(L"C:\\Windows\\System32\\cmd.exe");
  s->SetArguments((L"-File \"" + script + L"\"").c_str());
  s.As(&f);
  f->Save(os::join(g_places.startup, name).c_str(), TRUE);
}

// ---- the cases

void installs() {
  const wstring menu = os::join(g_places.startMenu, L"Super Ultra Test.lnk"),
      desktop = os::join(g_places.desktop, L"Super Ultra Test.lnk");
  setup::Outcome r = install("1.0.0", package("1.0.0"));
  check(r.ok, "a first installation works: " + r.error);
  check(there() == "1.0.0" && setup::installed(g_places) == "1.0.0" && !leftovers(),
      "the files are there and nothing else");
  check(os::isFile(menu) && os::isFile(desktop), "shortcuts on the Start menu and the desktop");
  check(registered(L"DisplayVersion") == "1.0.0"
      && registered(L"UninstallString").find("Uninstall.exe") != string::npos, "Windows' list of apps knows it");

  os::removeFile(desktop);
  os::writeFile(os::join(g_places.program, L"my notes.txt"), "mine");
  openApp();
  r = install("1.1.0", package("1.1.0", {{"new.txt", "n"}}), {.reopen = true, .forwards = true});
  check(r.ok, "an update while the app is open works: " + r.error);
  check(there() == "1.1.0" && appOpen() && !leftovers(), "the app is open again in its new version");
  check(!os::isFile(desktop), "a shortcut that was deleted does not come back");
  check(content(os::join(g_places.program, L"my notes.txt")) == "mine", "a file that somebody added stays");
  check(registered(L"DisplayVersion") == "1.1.0", "the list of apps shows the new version");
  endApp();

  r = install("1.2.0", package("1.2.0"));
  check(r.ok && !os::isFile(os::join(g_places.program, L"new.txt")), "a file the next version no longer has goes away");
}

void refusals() {
  setup::Outcome r = install("1.1.9", package("1.1.9"), {.forwards = true});
  check(!r.ok && r.error.find("newer") != string::npos && there() == "1.2.0",
      "an update never goes back to an older version");
  openApp();
  DWORD before = 0, after = 0;
  appOpen(&before);
  r = install("1.3.0", package("1.3.0", {{"broken.txt", ""}}), {.reopen = true});
  appOpen(&after);
  check(!r.ok && there() == "1.2.0" && before && before == after && !leftovers(),
      "a version that fails its own check changes nothing; the open app stays open");
  const string good = package("1.3.0");
  r = install("1.3.0", good.substr(0, good.size() / 2));
  check(!r.ok && r.error.find("damaged") != string::npos && there() == "1.2.0" && !leftovers(),
      "half an installer is refused");
  string changed = good;
  changed[good.find("script 1.3.0")] = 'S';
  r = install("1.3.0", changed);
  check(!r.ok && r.error.find("damaged") != string::npos && there() == "1.2.0" && !leftovers(),
      "a changed byte is found");
  for (const char* name : {"../evil.txt", "repo/../../evil.txt", "C:/evil.txt", "/evil.txt", "repo/con", "a:b"}) {
    r = install("1.3.0", package("1.3.0", {{name, "x"}}));
    check(!r.ok && there() == "1.2.0" && !leftovers(), string("a file cannot be called ") + name);
  }
  check(!os::isFile(os::join(g_root, L"evil.txt")), "nothing was written outside");
  endApp();
}

void goesBack() {
  for (const char* how : {"dies.txt", "hangs.txt"}) {
    openApp();
    const setup::Outcome r = install("1.4.0", package("1.4.0", {{how, ""}}), {.reopen = true, .patience = 2500});
    check(!r.ok && r.error.find("The version from before is back") != string::npos,
        string("a version that does not come up is taken back: ") + how + ": " + r.error);
    check(there() == "1.2.0" && appOpen() && !leftovers(), string("the old version is open again: ") + how);
    check(content(os::join(g_places.data, L"update-failed.json")).find("1.4.0") != string::npos,
        "the app can read which version failed");
    endApp();
    os::removeFile(os::join(g_places.data, L"update-failed.json"));
    const setup::Outcome quiet = install("1.4.0", package("1.4.0", {{how, ""}}), {.patience = 2500});
    check(!quiet.ok && there() == "1.2.0" && !appOpen() && !leftovers(),
        string("an update while the app is closed is tried, too, and opens no window: ") + how);
    check(content(os::join(g_places.data, L"update-failed.json")).find("1.4.0") != string::npos,
        "and the app can read that later");
  }
  install("1.2.1", package("1.2.1", {{"stubborn.txt", ""}}));
  check(!os::isFile(os::join(g_places.data, L"update-failed.json")), "the next good version clears that");
  openApp();
  const setup::Outcome r = install("1.4.0", package("1.4.0"), {.patience = 1500});
  check(!r.ok && r.error.find("still open") != string::npos && there() == "1.2.1" && !leftovers(),
      "an app that does not end is left alone");
  endApp();
}

void interrupted() {
  os::move(g_places.program, g_places.program + L".old");  // cut off between the two renames
  setup::Outcome r = install("1.5.0", package("1.5.0", {{"broken.txt", ""}}));
  check(!r.ok && there() == "1.2.1", "a cut off update finds the old version again");
  os::makeFolders(g_places.program + L".new\\repo");
  os::writeFile(g_places.program + L".new\\installed.json",
      R"({"version":"9","files":["repo/VERSION","../../outside.txt"]})");
  os::writeFile(g_places.program + L".new\\repo\\VERSION", "9");
  os::writeFile(os::join(g_root, L"outside.txt"), "keep");
  r = install("1.5.0", package("1.5.0"));
  check(r.ok && there() == "1.5.0" && !leftovers(), "half unpacked files from before are cleared away: " + r.error);
  check(os::isFile(os::join(g_root, L"outside.txt")), "a list of files cannot name one outside");

  const os::Handle held(CreateFileW(os::join(g_places.program, L"repo\\VERSION").c_str(), GENERIC_READ, FILE_SHARE_READ,
      nullptr, OPEN_EXISTING, 0, nullptr));
  std::thread other;
  string second;
  r = setup::install(g_places, package("1.6.0"), "1.6.0", {.patience = 1000}, [&](int percent, const char*) {
    if (percent == 5) other = std::thread([&] { second = install("1.6.1", package("1.6.1")).error; });
  });
  other.join();
  check(!r.ok && r.error.find("could not be replaced") != string::npos && there() == "1.5.0" && !leftovers(),
      "a file in use: the old version stays whole: " + r.error);
  check(second.find("Another installation") != string::npos, "two installers do not run at the same time");
}

void removes() {
  autostart(L"Super Ultra Model Router.lnk", os::join(g_places.data, L"repo\\scripts\\Start-At-SignIn.ps1"));
  autostart(L"Other.lnk", L"C:\\somewhere\\else\\Start-At-SignIn.ps1");
  os::makeFolders(g_places.data);
  os::writeFile(os::join(g_places.data, L"settings.json"), "{}");
  openApp();
  setup::Outcome r = setup::remove(g_places, false, 4000, [](int, const char*) {});
  check(r.ok && !appOpen(), "it can be removed while it is open: " + r.error);
  check(os::list(g_places.program).size() == 1 && os::isFile(os::join(g_places.program, L"my notes.txt")),
      "only what was installed goes, the added file stays");
  check(!os::isFile(os::join(g_places.startMenu, L"Super Ultra Test.lnk")) && registered(L"DisplayVersion").empty(),
      "its shortcut and its entry in Windows' list are gone");
  check(!os::isFile(os::join(g_places.startup, L"Super Ultra Model Router.lnk"))
      && os::isFile(os::join(g_places.startup, L"Other.lnk")), "its own autostart goes, another's stays");
  check(os::isFile(os::join(g_places.data, L"settings.json")), "settings stay unless asked");
  r = setup::remove(g_places, true, 4000, [](int, const char*) {});
  check(r.ok && !os::isFolder(g_places.data), "asked for, they go too");

  os::removeTree(g_places.program);
  os::makeFolders(os::join(g_root, L"elsewhere"));
  process::run({process::tool(L"cmd"), L"/c", L"mklink", L"/J", g_places.program, os::join(g_root, L"elsewhere")},
      10000);
  r = install("2.0.0", package("2.0.0"));
  check(!r.ok && os::list(os::join(g_root, L"elsewhere")).empty(), "a link in place of the folder is not followed");
  RemoveDirectoryW(g_places.program.c_str());
}

}  // namespace

int main(int argc, char** argv) {
  if (os::fileName(os::programFile()) == setup::kProgram) return play(argc == 2);
  if (argc < 2) return puts("setup_test FOLDER"), 2;
  SetConsoleOutputCP(CP_UTF8);
  if (FAILED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED))) return puts("COM did not start"), 2;
  g_root = os::fullPath(os::join(os::wide(argv[1]), L"setup_test"));
  os::removeTree(g_root);
  g_places.program = os::join(g_root, L"programs\\Super Ultra Test");
  g_places.data = os::join(g_root, L"data");
  g_places.startMenu = os::join(g_root, L"menu");
  g_places.desktop = os::join(g_root, L"desktop");
  g_places.startup = os::join(g_root, L"startup");
  g_places.registry = L"Software\\SuperUltraSetupTest";
  g_places.name = "Super Ultra Test";
  for (const wstring& d : {g_places.data, g_places.startMenu, g_places.desktop, g_places.startup}) os::makeFolders(d);
  os::readFile(os::programFile(), g_program);
  installs();
  refusals();
  goesBack();
  interrupted();
  removes();
  RegDeleteTreeW(HKEY_CURRENT_USER, g_places.registry.c_str());
  os::removeTree(g_root);
  printf("setup_test: %d passed, %d failed\n", g_ok, g_bad);
  return g_bad;
}
