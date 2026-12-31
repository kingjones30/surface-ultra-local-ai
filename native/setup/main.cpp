// The window of the installer and of the program that removes the app. It is the installer when it carries the app's
// files (resource 100, made by tools/pack.mjs), otherwise the remover.
//   /S        no window; the result is the exit code, and words in setup.log beside the settings
//   /reopen   start the app afterwards (updates from inside the app)
//   /data     when removing: the settings too
#include <windows.h>
#include <windowsx.h>

#include <dwmapi.h>
#include <objbase.h>

#include <algorithm>

#include "access.h"
#include "assets.h"
#include "flow.h"
#include "hardening.h"
#include "install.h"
#include "logic.h"
#include "os.h"
#include "version.h"

using std::string;
using std::wstring;
using ui::Flow;
using ui::Tone;

namespace {

constexpr int kWidth = 520, kHeight = 388;
constexpr UINT kNews = WM_APP + 1;
constexpr wchar_t kClass[] = L"SuperUltraSetup";

enum class Stage { ask, working, done, failed };

struct App {
  HWND window = nullptr;
  ui::Ui u;
  std::unique_ptr<ui::Access> access;
  setup::Places places = setup::places();
  std::string_view files;  // empty: this is the remover
  Stage stage = Stage::ask;
  int percent = 0;
  string what, error, before;
  bool data = false, light = false;

  bool installer() const { return !files.empty(); }
};
App* g = nullptr;

std::string_view payload() {
  const HRSRC r = FindResourceW(nullptr, MAKEINTRESOURCEW(100), RT_RCDATA);
  const HGLOBAL data = r ? LoadResource(nullptr, r) : nullptr;
  return data ? std::string_view{static_cast<const char *>(LockResource(data)), SizeofResource(nullptr, r)}
  : std::string_view{};
}

void note(const string& line) {
  const wstring dir = os::join(g->places.data, L"logs"), file = os::join(dir, L"setup.log");
  if (!os::isFolder(g->places.data)) return;  // removed a moment ago
  os::makeFolders(dir);
  string before;
  os::readFile(file, before, 1 << 20);
  if (before.size() > 100000) before.erase(0, before.size() - 50000);
  os::writeFile(file, before + os::isoTime(os::nowMs()) + "  " + SU_VERSION + "  " + line + "\n");
}

setup::Outcome act(bool reopen, bool forwards, const setup::Tell& tell) {
  const setup::Outcome r = g->installer()
      ? setup::install(g->places, g->files, SU_VERSION, {.reopen = reopen,.forwards = forwards}, tell)
                                          : setup::remove(g->places, g->data, 30000, tell);
  note(r.ok ? g->installer() ? "installed" : "removed" : r.error);
  return r;
}

// ---- the window

struct News {
  int percent;
  string what, error;
  bool end;
};
void tell(int percent, const string& what, const string& error, bool end) {
  auto news = std::make_unique<News>(News{percent, what, error, end});
  if (PostMessageW(g->window, kNews, 0, reinterpret_cast<LPARAM>(news.get()))) news.release();
}

void begin() {
  g->stage = Stage::working;
  g->percent = 0;
  g->error.clear();
  os::work([] {
    const setup::Outcome r = act(false, false, [](int percent, const char* what) { tell(percent, what, {}, false); });
    tell(100, {}, r.error, true);
  });
}
void openApp() {
  const wstring program = os::join(g->places.program, setup::kProgram);
  wstring line = L"\"" + program + L"\"";
  STARTUPINFOW s{sizeof s};
  PROCESS_INFORMATION made{};
  if (!CreateProcessW(program.c_str(), line.data(), nullptr, nullptr, FALSE, 0, nullptr, g->places.program.c_str(), &s,
      &made))
    return;
  AllowSetForegroundWindow(made.dwProcessId);
  CloseHandle(made.hThread);
  CloseHandle(made.hProcess);
}

void ask(Flow& f) {
  if (!g->installer()) {
    f.heading("Remove Super Ultra?", 22, 8);
    f.text("This removes the program from this PC. Your models, chats, documents and the AI engine stay where they are.",
        {.size = 14});
    f.gap(4);
    if (f.check(ui::hash("data"), g->data, "Delete my settings too")) g->data = !g->data;
    return;
  }
  const bool again = !g->before.empty();
  f.heading(again ? "Update Super Ultra" : "Install Super Ultra", 22, 8);
  f.text("Fast, private AI that runs on your own PC.", {.size = 14});
  if (again)
    f.text("Installed: " + g->before + ". This installer: " + SU_VERSION + ". Your settings, chats and models stay.",
        {.size = 14});
  else f.text("Installs version " SU_VERSION " for your Windows account. It needs no administrator rights.",
      {.size = 14});
}

void draw() {
  ui::Ui& u = g->u;
  u.start(g->light ? kLight : kDark);
  u.glow(u.width() * .7f, -140, 700, 360, ui::hex(g->light ? 0x6352E8 : 0x7D6EF7, g->light ? .10f : .14f), u.whole());
  u.area(ui::Area::page, "Super Ultra Setup", u.whole());
  u.logo(36, 34, 44);
  Flow f(u, 36, 98, u.width() - 72);
  const bool installer = g->installer();
  int pressed = -1;
  const auto buttons = [&](const char* main, bool danger, const char* other) {
    std::vector<ui::FootButton> list;
    if (other) list.push_back({ui::hash("other"), other, {}});
    list.push_back({ui::hash("main"), main, {.look = danger ? ui::Look::danger : ui::Look::primary}});
    f.y = u.height() - 34 - 28 - 24;
    const int hit = f.foot(list);
    if (hit >= 0) pressed = hit == static_cast<int>(list.size()) - 1 ? 0 : 1;
  };
  switch (g->stage) {
    case Stage::ask:
      ask(f);
      buttons(installer ? g->before.empty() ? "Install" : "Update" : "Remove", !installer, "Cancel");
      if (pressed == 0) begin();
      if (pressed == 1) PostMessageW(g->window, WM_CLOSE, 0, 0);
      break;
    case Stage::working:
      f.heading(installer ? "Installing Super Ultra" : "Removing Super Ultra", 22, 18);
      f.progress(g->percent, "Progress", g->what);
      break;
    case Stage::done:
      f.heading(installer ? "Super Ultra is ready" : "Super Ultra is removed", 22, 8);
      if (installer)
        f.text("You find it on the Start menu and the desktop as \"" + g->places.name
            + "\". From now on it updates itself.", {.size = 14});
      else f.text(g->data ? "Its settings are deleted too."
          : "Its settings are still there, in case you install it again.", {.size = 14});
      buttons(installer ? "Open Super Ultra" : "Close", false, installer ? "Close" : nullptr);
      if (pressed == 0 && installer) openApp();
      if (pressed >= 0) PostMessageW(g->window, WM_CLOSE, 0, 0);
      break;
    case Stage::failed:
      f.heading(installer ? "Super Ultra was not installed" : "Super Ultra was not removed", 22, 8);
      f.text(g->error, {.tone = Tone::soft, .size = 14, .copyable = true});
      buttons("Try again", false, "Close");
      if (pressed == 0) begin();
      if (pressed == 1) PostMessageW(g->window, WM_CLOSE, 0, 0);
      break;
  }
  u.finish();
}

LRESULT CALLBACK windowProc(HWND h, UINT m, WPARAM w, LPARAM l) {
  if (!g || !g->access) return DefWindowProcW(h, m, w, l);
  ui::Ui& u = g->u;
  const float x = GET_X_LPARAM(l) / u.scale(), y = GET_Y_LPARAM(l) / u.scale();
  LRESULT result = 0;
  bool done = true;
  switch (m) {
    case WM_GETOBJECT:
      result = g->access->answer(w, l);
      done = result != 0;
      break;
    case WM_PAINT: {
      PAINTSTRUCT p;
      BeginPaint(h, &p);
      draw();
      EndPaint(h, &p);
      g->access->drawn();
      if (u.nextFrame() > 0) SetTimer(h, 1, u.nextFrame(), nullptr);
      break;
    }
    case WM_TIMER:
      KillTimer(h, 1);
      u.again();
      break;
    case WM_ERASEBKGND: return 1;
    case WM_DPICHANGED: {
      const RECT& r = *reinterpret_cast<RECT*>(l);
      SetWindowPos(h, nullptr, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER | SWP_NOACTIVATE);
      u.again();
      break;
    }
    case WM_MOUSEMOVE: u.mouse(x, y); break;
    case WM_LBUTTONDOWN:
      SetCapture(h);
      u.press(x, y, 1, false);
      break;
    case WM_LBUTTONUP:
      u.release(x, y);
      ReleaseCapture();
      break;
    case WM_KEYDOWN:
      if (w == VK_ESCAPE && g->stage != Stage::working) PostMessageW(h, WM_CLOSE, 0, 0);
      u.key({static_cast<int>(w), GetKeyState(VK_CONTROL) < 0, GetKeyState(VK_SHIFT) < 0, GetKeyState(VK_MENU) < 0});
      break;
    case WM_SETCURSOR:
      if (LOWORD(l) != HTCLIENT) return DefWindowProcW(h, m, w, l);
      SetCursor(u.cursor());
      return TRUE;
    case kNews: {
      const std::unique_ptr<News> news(reinterpret_cast<News*>(l));
      g->percent = news->percent;
      if (!news->what.empty()) g->what = news->what;
      if (news->end) {
        g->error = news->error;
        g->stage = news->error.empty() ? Stage::done : Stage::failed;
        u.announce(news->error.empty() ? "Done" : news->error);
      }
      u.again();
      break;
    }
    case WM_CLOSE:
      if (g->stage != Stage::working) DestroyWindow(h);  // half an installation is worse than waiting a moment
      return 0;
    case WM_DESTROY:
      g->access->closing();
      PostQuitMessage(0);
      return 0;
    default: done = false;
  }
  if (u.stale()) InvalidateRect(h, nullptr, FALSE);
  return done ? result : DefWindowProcW(h, m, w, l);
}

int show(HINSTANCE instance) {
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  if (FAILED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE))) return 1;
  DWORD light = 0, size = sizeof light;
  RegGetValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
      L"AppsUseLightTheme", RRF_RT_REG_DWORD, nullptr, &light, &size);
  g->light = light != 0;
  g->before = setup::installed(g->places);

  WNDCLASSEXW wc{sizeof wc};
  wc.lpfnWndProc = windowProc;
  wc.hInstance = instance;
  wc.lpszClassName = kClass;
  wc.hIcon = LoadIconW(instance, MAKEINTRESOURCEW(1));
  RegisterClassExW(&wc);
  const DWORD style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX;
  const HWND h = CreateWindowExW(0, kClass, g->installer() ? L"Super Ultra Setup" : L"Remove Super Ultra", style,
      CW_USEDEFAULT, CW_USEDEFAULT, 100, 100, nullptr, nullptr, instance, nullptr);
  if (!h) return 1;
  g->window = h;
  const UINT dpi = GetDpiForWindow(h);
  RECT r{0, 0, MulDiv(kWidth, dpi, 96), MulDiv(kHeight, dpi, 96)};
  AdjustWindowRectExForDpi(&r, style, FALSE, 0, dpi);
  MONITORINFO monitor{sizeof monitor};
  GetMonitorInfoW(MonitorFromWindow(h, MONITOR_DEFAULTTOPRIMARY), &monitor);
  const RECT& a = monitor.rcWork;
  const int width = r.right - r.left, height = r.bottom - r.top;
  SetWindowPos(h, nullptr, (a.left + a.right - width) / 2, (a.top + a.bottom - height) / 2, width, height,
      SWP_NOZORDER);
  const BOOL dark = !g->light;
  DwmSetWindowAttribute(h, DWMWA_USE_IMMERSIVE_DARK_MODE, &dark, sizeof dark);
  if (!g->u.create(h, true)) return 1;
  g->access = std::make_unique<ui::Access>(g->u, h);
  ShowWindow(h, SW_SHOW);
  MSG msg;
  while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }
  return g->stage == Stage::failed ? 1 : 0;
}

// Windows cannot delete a program while it runs, so the remover works from a copy in the folder for temporary files.
bool moveAside(const std::vector<wstring>& arguments) {
  if (!os::sameText(os::parent(os::programFile()), g->places.program)) return false;
  wchar_t temp[MAX_PATH + 1];
  if (!GetTempPath2W(ARRAYSIZE(temp), temp)) return false;
  const wstring copy = os::join(temp, L"SuperUltra-Uninstall-" + os::wide(os::newId()) + L".exe");
  if (!CopyFileW(os::programFile().c_str(), copy.c_str(), TRUE)) return false;
  wstring line = L"\"" + copy + L"\"";
  for (const wstring& a : arguments) line += L" " + a;
  STARTUPINFOW s{sizeof s};
  PROCESS_INFORMATION made{};
  if (!CreateProcessW(copy.c_str(), line.data(), nullptr, nullptr, FALSE, 0, nullptr, temp, &s, &made)) return false;
  AllowSetForegroundWindow(made.dwProcessId);
  CloseHandle(made.hThread);
  CloseHandle(made.hProcess);
  return true;
}

}  // namespace

int WINAPI wWinMain(_In_ HINSTANCE instance, _In_opt_ HINSTANCE, _In_ PWSTR, _In_ int) {
  hardening::begin();
  std::vector<wstring> known;  // only what is documented above; everything else is ignored
  for (int i = 1; i < __argc; i++) {
    for (const wchar_t* a : {L"/S", L"/reopen", L"/data"}) {
      if (_wcsicmp(__wargv[i], a) == 0) known.push_back(a);
    }
  }
  const auto has = [&](const wchar_t* a) { return std::find(known.begin(), known.end(), a) != known.end(); };
  App app;
  g = &app;
  g->files = payload();
  g->data = has(L"/data");
  int code = 0;
  if (g->installer() || !moveAside(known)) {
    code = has(L"/S") ? act(has(L"/reopen"), true, [](int, const char*) {}).ok ? 0 : 1 : show(instance);
  }
  ExitProcess(code);  // a background thread may still be ending
}
