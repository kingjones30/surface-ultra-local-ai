// Super Ultra: one window that this program draws itself, the icon beside the clock, and Windows' own dialogs.
// What the app can do is in core/, what it shows is in app/, how it draws is in ui/. This file only connects them to
// the window: it turns Windows' messages into calls and makes the parts at the start.
#include <algorithm>
#include <utility>
#include <windows.h>
#include <windowsx.h>

#include <dwmapi.h>
#include <imm.h>
#include <shellapi.h>
#include <shlobj.h>

#include "access.h"
#include "app.h"
#include "contain.h"
#include "core.h"
#include "edition.h"
#include "edition_ui.h"
#include "flyout.h"
#include "hardening.h"
#include "icon.h"
#include "looks.h"
#include "readers.h"
#include "resource.h"
#include "shortcut.h"
#include "system.h"
#include "tray.h"
#include "trust.h"

using std::string;
using std::wstring;

namespace {

constexpr wchar_t kClass[] = L"SuperUltraNativeWindow";
constexpr wchar_t kAppId[] = L"com.kingjones.superultra.native";
const wstring kMutex = L"Local\\com.kingjones.superultra.native";
// Both with the name of an event setup/install.cpp waits for: the first picture is drawn. A trial shows its window to
// nobody, changes nothing and ends after that picture.
constexpr wchar_t kStarted[] = L"--started", kTrial[] = L"--trial";
bool started(const wchar_t* how) { return __argc == 3 && wcscmp(__wargv[1], how) == 0; }
constexpr UINT_PTR kEnd = 1, kFrame = 2, kTick = 3, kUpdates = 4, kDress = 5, kRenew = 6;  // timers
constexpr int kLeastWidth = 940, kLeastHeight = 620, kStartWidth = 1180, kStartHeight = 780, kTickMs = 500;
constexpr int kUpdatesMs = 15 * 60 * 1000;  // how often the core may look whether it is time to ask for updates

HWND g_window = nullptr;
HMONITOR g_monitor = nullptr;  // the one whose colours are in use
constexpr LRESULT kShown = 0x5355;  // the answer to a second start: the window is in front
UINT g_showMessage = 0, g_quitMessage = 0, g_taskbarMessage = 0;
bool g_ending = false, g_active = true, g_painted = false, g_mouseIn = false;
LONG g_panY = 0;
string g_texts;

// Made at the start and never destroyed: when the process ends, a background call may still use them.
core::Core* g_core = nullptr;
app::Store& g_store = *new app::Store;
ui::Ui& g_ui = *new ui::Ui;
app::App* g_app = nullptr;
Tray* g_tray = nullptr;
Flyout* g_flyout = nullptr;
ui::Access* g_access = nullptr;
looks::Looks g_looks;

bool visible() { return IsWindowVisible(g_window) && !IsIconic(g_window); }
void redraw() { InvalidateRect(g_window, nullptr, FALSE); }
float px(int v) { return v / g_ui.scale(); }
bool down(int key) { return GetKeyState(key) < 0; }

// The colour of the taskbar, more or less: Windows lets the desktop shine through.
Rgba taskbar() { return g_looks.lightTaskbar ? Rgba{.93f, .93f, .94f, 1} : Rgba{.11f, .11f, .12f, 1}; }

// The mark in the colours of the skin, as strong as it takes to be seen on the taskbar. Standard skins: its own.
MarkColours mark() {
  const unsigned* wing = g_app->colours().logo;
  if (!*wing) return {{kBlades[0].from, kBlades[0].to}, {kBlades[1].from, kBlades[1].to}};
  const auto seen = [](unsigned rgb, double least) {
    return ui::rgbOf(ui::standsOut(ui::colourOf(rgb), taskbar(), least));
  };
  return {{seen(wing[3], 4.5), seen(wing[2], 9)}, {seen(wing[4], 2.6), seen(wing[0], 4)}};
}

void renewSoon(bool anew) {
  constexpr UINT kAfterMs[] = {3500, 5500, 9000};
  static size_t next = 0;
  if (anew) next = 0;
  if (next < std::size(kAfterMs)) SetTimer(g_window, kRenew, kAfterMs[next++], nullptr);
}

// Our shortcuts, and with them the button on the taskbar, a moment after the last change of colour.
void dress() {
  os::work([ico = markFile(mark()), folder = g_core->places.data] {
    constexpr wchar_t kLink[] = L"Super Ultra Native.lnk";  // setup/install.cpp makes them
    const std::vector<wstring> ours{os::join(os::folder(FOLDERID_Programs), kLink),
        os::join(os::folder(FOLDERID_Desktop), kLink)};
    if (!dressShortcuts(ours, os::programFile(), folder, ico)) return;
    // The taskbar hears of it late: a button made one second later had the old icon, one after two to nine seconds the
    // new one. Nothing tells when, so it is made three times.
    sys::post([] { renewSoon(true); });
  });
}

// The icons in the colours of the skin. Beside the clock it is flat and quiet, as Windows' own signs there are: one
// blade white, or dark on a light taskbar, the other in the main colour while the engine runs.
void useIcons() {
  static HICON worn[2] = {};
  const Theme& c = g_app->colours();
  for (const int which : {ICON_SMALL, ICON_BIG}) {
    const int size = GetSystemMetricsForDpi(which == ICON_BIG ? SM_CXICON : SM_CXSMICON, GetDpiForWindow(g_window));
    const HICON before = std::exchange(worn[which], markIcon(size, mark()));
    SendMessageW(g_window, WM_SETICON, which, reinterpret_cast<LPARAM>(worn[which]));
    if (before) DestroyIcon(before);
  }
  SetTimer(g_window, kDress, 1500, nullptr);
  if (!g_tray) return;
  const unsigned plain = g_looks.lightTaskbar ? 0x1F1F23 : 0xFFFFFF, rest = g_looks.lightTaskbar ? 0x8A8A90 : 0x8E8E95;
  const bool runs = g_store.router.known && g_store.router.running;
  const unsigned lit = runs ? ui::rgbOf(ui::standsOut(c.accent, taskbar(), 3.5)) : rest;
  g_tray->wear(markIcon(GetSystemMetrics(SM_CXSMICON), {{plain, plain}, {lit, lit}}));
}

void useTheme() {
  g_app->dress();
  const BOOL dark = g_app->colours().dark;
  DwmSetWindowAttribute(g_window, DWMWA_USE_IMMERSIVE_DARK_MODE, &dark, sizeof dark);
  g_ui.dropText();
  useIcons();
}

// Windows' own settings, at the start and whenever they change.
void useLooks() {
  g_looks = looks::read();
  g_ui.calm = g_looks.calm;
  g_app->contrast = g_looks.contrast ? &g_looks.theme : nullptr;
  useTheme();
  redraw();
}

wstring colourFolder() {
  wchar_t system[MAX_PATH] = L"";
  GetSystemDirectoryW(system, MAX_PATH);
  return os::join(system, L"spool\\drivers\\color");
}

// Which colours the screen shows is known only after the graphics driver was asked. The first picture does not wait for
// that: it takes the answer of the last start.
void useLastColours() {
  const wstring name = os::wide(g_store.colours);
  if (name.empty() || name.find_first_of(L"\\/:") != wstring::npos) return;
  g_ui.useProfile(os::join(colourFolder(), name));
}

void askColours() {
  static int asked = 0;
  g_monitor = MonitorFromWindow(g_window, MONITOR_DEFAULTTONEAREST);
  os::work([now = ++asked, window = g_window] {
    sys::post([now, path = ui::Canvas::profileOf(window)] {
      if (now != asked) return;  // the window has moved on
      if (g_ui.useProfile(path)) redraw();
      const bool usual = !path.empty() && _wcsicmp(os::parent(path).c_str(), colourFolder().c_str()) == 0;
      const string name = usual ? os::utf8(os::fileName(path)) : string();
      if (name == g_store.colours) return;
      g_store.colours = name;
      g_store.saveState();
    });
  });
}

// Windows' text size and the user's own zoom. Never so large that a page has less than 640 by 440 to stand on.
void useZoom() {
  RECT r;
  GetClientRect(g_window, &r);
  const float dpi = GetDpiForWindow(g_window) / 96.f;
  const float most = std::max(1.f, std::min(r.right / dpi / 640, r.bottom / dpi / 440));
  g_ui.zoom = std::min(most, g_looks.text * static_cast<float>(g_store.zoom));
}

void paint() {
  static const wstring textFile = os::env(L"SUPER_ULTRA_TEXTS");  // tests read here what is on screen
  static const bool timing = !os::env(L"SUPER_ULTRA_FRAMES").empty();
  if (g_app->dress()) useTheme();
  useZoom();
  LARGE_INTEGER began, done, second;
  QueryPerformanceCounter(&began);
  PAINTSTRUCT p;
  BeginPaint(g_window, &p);
  g_texts.clear();
  g_app->frame(IsZoomed(g_window), g_active);
  EndPaint(g_window, &p);
  if (g_ui.watch) os::writeFile(textFile, g_texts);
  g_access->drawn();
  if (!g_painted) {
    sys::trace("first picture");
    if (started(kStarted) || started(kTrial)) {
      const os::Handle drawn(OpenEventW(EVENT_MODIFY_STATE, FALSE, (wstring(L"Local\\") + __wargv[2]).c_str()));
      if (drawn) SetEvent(drawn.get());
    }
  }
  g_painted = true;
  if (timing) {
    QueryPerformanceCounter(&done);
    QueryPerformanceFrequency(&second);
    char line[64];
    snprintf(line, sizeof line, "frame %.2f", (done.QuadPart - began.QuadPart) * 1000. / second.QuadPart);
    sys::trace(line);
  }
  const int next = g_ui.stale() ? 0 : g_ui.nextFrame();
  if (next == 0) {
    redraw();
  } else if (next > 0) {
    SetTimer(g_window, kFrame, std::max(next, 10), nullptr);
  } else {
    KillTimer(g_window, kFrame);
  }
}

void showWindow() {
  ShowWindow(g_window, IsIconic(g_window) ? SW_RESTORE : SW_SHOW);
  SetForegroundWindow(g_window);
  SetTimer(g_window, kTick, kTickMs, nullptr);
  g_store.refreshFiles();
  redraw();
}

void showPage(const string& page) {
  const size_t part = page.find(':');  // "settings:skins"
  if (!page.empty()) g_app->go(page.substr(0, part), part == page.npos ? "" : page.substr(part + 1));
  showWindow();
}

// The app ends: pages save, running downloads and programs stop, a waiting update installs.
void quit() {
  static bool asking = false;
  if (g_ending || asking) return;
  if (const string lost = g_app->leave(); !lost.empty()) {
    asking = true;
    showWindow();
    const bool go = sys::confirm(os::wide("Your last chat could not be saved: " + lost
        + "\n\nClose Super Ultra anyway? What is not saved is lost then."));
    asking = false;
    if (!go) return g_app->stay();
  }
  g_ending = true;
  ShowWindow(g_window, SW_HIDE);
  g_core->tracked.stopAll();
  SetTimer(g_window, kEnd, 5000, nullptr);  // whatever happens, it ends
  g_core->call("updates:install-on-quit", {}, [](const Json&, const string&) {
    if (g_window) DestroyWindow(g_window);
  });
}

void closeOrHide() {
  if (!g_ending && g_tray->there() && g_store.settings.keepInTray) {
    ShowWindow(g_window, SW_HIDE);
  } else {
    quit();
  }
}

// ---- input

// 1, 2 or 3 clicks in the same place.
int clicks(POINT p) {
  static ULONGLONG at = 0;
  static POINT before{};
  static int count = 0;
  const ULONGLONG now = GetTickCount64();
  const bool near_ = abs(p.x - before.x) <= GetSystemMetrics(SM_CXDOUBLECLK) &&
                     abs(p.y - before.y) <= GetSystemMetrics(SM_CYDOUBLECLK);
  count = near_ && now - at <= GetDoubleClickTime() ? count % 3 + 1 : 1;
  at = now;
  before = p;
  return count;
}

void wheel(WPARAM w, LPARAM l, bool sideways) {
  POINT p{GET_X_LPARAM(l), GET_Y_LPARAM(l)};
  ScreenToClient(g_window, &p);
  const int delta = GET_WHEEL_DELTA_WPARAM(w);
  UINT lines = 3;
  SystemParametersInfoW(sideways ? SPI_GETWHEELSCROLLCHARS : SPI_GETWHEELSCROLLLINES, 0, &lines, 0);
  const float step = lines == WHEEL_PAGESCROLL ? g_ui.height() * .9f : lines * 100 / 3.f;
  const float direction = sideways ? 1.f : -1.f;
  const bool coarse = delta % WHEEL_DELTA == 0;
  g_ui.wheel(px(p.x), px(p.y), direction * delta / WHEEL_DELTA * step, coarse, sideways || down(VK_SHIFT));
}

// The window has no title bar of its own: the page says which part of its top moves the window.
LRESULT hit(LPARAM l) {
  POINT p{GET_X_LPARAM(l), GET_Y_LPARAM(l)};
  ScreenToClient(g_window, &p);
  if (p.y >= 0 && p.y < lround(4 * g_ui.scale()) && !IsZoomed(g_window)) {
    RECT r;
    GetClientRect(g_window, &r);
    const int corner = lround(8 * g_ui.scale());
    return p.x < corner ? HTTOPLEFT : p.x >= r.right - corner ? HTTOPRIGHT : HTTOP;
  }
  return g_app && g_app->drag().has(px(p.x), px(p.y)) ? HTCAPTION : HTCLIENT;
}

void rightClick(POINT p) {
  const ui::Item* at = nullptr;
  for (const ui::Item& i : g_ui.seen) {
    if (i.rect.has(px(p.x), px(p.y)) && (!at || i.layer >= at->layer)) at = &i;
  }
  if (at && at->role == ui::Role::edit) {
    SetFocus(g_window);
    g_ui.focus(at->id);
    g_ui.context = at->id;
  }
  g_ui.again();
}

bool pan(LPARAM l) {
  const HGESTUREINFO handle = reinterpret_cast<HGESTUREINFO>(l);
  GESTUREINFO g{sizeof g};
  if (!GetGestureInfo(handle, &g) || g.dwID != GID_PAN) return false;
  POINT p{g.ptsLocation.x, g.ptsLocation.y};
  ScreenToClient(g_window, &p);
  if (!(g.dwFlags & GF_BEGIN)) g_ui.wheel(px(p.x), px(p.y), px(g_panY - p.y), false, false);
  g_panY = p.y;
  CloseGestureInfoHandle(handle);
  redraw();
  return true;
}

void placeInputMethod() {
  const HIMC context = ImmGetContext(g_window);
  if (!context) return;
  const RECT r = g_ui.caret();
  COMPOSITIONFORM text{CFS_POINT, {r.left, r.top}, {}};
  ImmSetCompositionWindow(context, &text);
  CANDIDATEFORM list{0, CFS_EXCLUDE, {r.left, r.bottom}, r};
  ImmSetCandidateWindow(context, &list);
  ImmReleaseContext(g_window, context);
}

void dropped(HDROP drop) {
  std::vector<wstring> files;
  const UINT count = DragQueryFileW(drop, 0xFFFFFFFF, nullptr, 0);
  for (UINT i = 0; i < count; i++) {
    wstring file(DragQueryFileW(drop, i, nullptr, 0), 0);
    DragQueryFileW(drop, i, file.data(), static_cast<UINT>(file.size()) + 1);
    files.push_back(file);
  }
  DragFinish(drop);
  g_app->dropped(files);
  redraw();
}

void timer(WPARAM id) {
  switch (id) {
    case kFrame:
      KillTimer(g_window, kFrame);
      redraw();
      break;
    case kTick:
      if (!visible()) KillTimer(g_window, kTick);
      g_store.tick(visible(), g_app->routerEvery());
      if (visible()) g_app->tick();
      if (sys::runPosted()) redraw();  // should a wake-up message ever have been lost
      break;
    case kDress:
      KillTimer(g_window, kDress);
      dress();
      break;
    case kRenew:
      KillTimer(g_window, kRenew);
      renewButton(g_window);
      renewSoon(false);
      break;
    case kUpdates:  // also while the window is hidden
      g_core->call("updates:tick", {});
      break;
    case kEnd:
      DestroyWindow(g_window);
      break;
  }
}

// ---- the window

// Keeps Windows' invisible resize borders at the sides and the bottom, and its shadow, but drops the title bar.
void dropTitleBar(HWND h, WPARAM w, LPARAM l) {
  RECT& r = reinterpret_cast<NCCALCSIZE_PARAMS*>(l)->rgrc[0];
  const LONG top = r.top;
  DefWindowProcW(h, WM_NCCALCSIZE, w, l);
  r.top = top;
  if (!IsZoomed(h)) return;
  const UINT dpi = GetDpiForWindow(h);
  r.top += GetSystemMetricsForDpi(SM_CYSIZEFRAME, dpi) + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
}

// Messages that need the finished app. False: Windows does what it always does with this message.
bool handle(HWND h, UINT m, WPARAM w, LPARAM l, LRESULT& result) {
  const POINT at{GET_X_LPARAM(l), GET_Y_LPARAM(l)};
  result = 0;
  switch (m) {
    case WM_GETOBJECT:
      result = g_access->answer(w, l);
      return result != 0;
    case WM_PAINT:
      paint();
      return true;
    case WM_SETTINGCHANGE:
    case WM_SYSCOLORCHANGE:
      useLooks();
      return false;
    case WM_SIZE:
      if (w == SIZE_MINIMIZED) return true;
      redraw();
      if (g_painted) UpdateWindow(h);
      return true;
    case WM_MOVE:
      if (g_painted && MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST) != g_monitor) askColours();
      return true;
    case WM_DISPLAYCHANGE:
      if (g_painted) askColours();
      return true;
    case WM_DPICHANGED: {
      const RECT& r = *reinterpret_cast<RECT*>(l);
      const UINT flags = SWP_NOZORDER | SWP_NOACTIVATE;
      SetWindowPos(h, nullptr, r.left, r.top, r.right - r.left, r.bottom - r.top, flags);
      return true;
    }
    case WM_NCACTIVATE:
      g_active = w != 0;
      redraw();
      return false;
    case WM_ACTIVATE:
      if (LOWORD(w)) g_store.refreshFiles();
      return false;

    case WM_MOUSEMOVE:
      if (!g_mouseIn) {
        TRACKMOUSEEVENT t{sizeof t, TME_LEAVE, h, 0};
        g_mouseIn = TrackMouseEvent(&t);
      }
      g_ui.mouse(px(at.x), px(at.y));
      return false;
    case WM_MOUSELEAVE:
      g_mouseIn = false;
      g_ui.leave();
      return false;
    case WM_LBUTTONDOWN:
      SetFocus(h);
      SetCapture(h);
      g_ui.press(px(at.x), px(at.y), clicks(at), down(VK_SHIFT));
      return false;
    case WM_LBUTTONUP:
      g_ui.release(px(at.x), px(at.y));
      if (GetCapture() == h) ReleaseCapture();
      return false;
    case WM_RBUTTONUP:
      rightClick(at);
      return false;
    case WM_MOUSEWHEEL:
      wheel(w, l, false);
      return false;
    case WM_MOUSEHWHEEL:
      wheel(w, l, true);
      return false;
    case WM_GESTURENOTIFY: {
      GESTURECONFIG c{GID_PAN, GC_PAN | GC_PAN_WITH_SINGLE_FINGER_VERTICALLY | GC_PAN_WITH_INERTIA,
                      GC_PAN_WITH_GUTTER};
      SetGestureConfig(h, 0, 1, &c, sizeof c);
      return false;
    }
    case WM_GESTURE:
      return pan(l);
    case WM_SETCURSOR:
      if (LOWORD(l) != HTCLIENT) return false;
      SetCursor(g_ui.cursor());
      result = TRUE;
      return true;

    case WM_KEYDOWN:
      if (g_ui.key({static_cast<int>(w), down(VK_CONTROL), down(VK_SHIFT), down(VK_MENU), (l & (1 << 30)) != 0}))
        redraw();
      return true;
    case WM_KEYUP:
      g_ui.keyUp(static_cast<int>(w));
      redraw();
      return true;
    case WM_KILLFOCUS:
      g_ui.keysLost();
      redraw();
      return false;
    case WM_CHAR:
      g_ui.typed(static_cast<wchar_t>(w));
      redraw();
      return true;
    case WM_IME_STARTCOMPOSITION:
      placeInputMethod();
      return false;
    case WM_DROPFILES:
      dropped(reinterpret_cast<HDROP>(w));
      return true;

    case Tray::kMessage:
      g_tray->message(w, l);
      return true;
    case WM_CLOSE:
      closeOrHide();
      return true;
    case WM_ENDSESSION:  // Windows shuts down or the user signs out: there is no time for more than saving
      if (!w) return true;
      g_ending = true;
      g_app->leave();
      DestroyWindow(h);
      return true;
    case WM_TIMER:
      timer(w);
      return true;
  }
  return false;
}

LRESULT CALLBACK windowProc(HWND h, UINT m, WPARAM w, LPARAM l) {
  if (m && m == g_showMessage) {
    showWindow();
    return kShown;
  }
  if (m && m == g_quitMessage) {  // the installer needs the app closed
    quit();
    return 0;
  }
  if (m && m == g_taskbarMessage) {  // Explorer restarted and forgot the icon
    if (g_tray) g_tray->add(h);
    return 0;
  }
  switch (m) {
    case sys::kPosted:
      sys::runPosted();
      if (g_ui.stale()) redraw();  // text that arrives is drawn now, not at the next timer
      return 0;
    case WM_NCCALCSIZE:
      if (!w) break;
      dropTitleBar(h, w, l);
      return 0;
    case WM_NCHITTEST: {
      const LRESULT r = DefWindowProcW(h, m, w, l);
      return r == HTCLIENT ? hit(l) : r;
    }
    case WM_GETMINMAXINFO: {
      const int dpi = static_cast<int>(GetDpiForWindow(h));
      reinterpret_cast<MINMAXINFO*>(l)->ptMinTrackSize = {MulDiv(kLeastWidth, dpi, 96), MulDiv(kLeastHeight, dpi, 96)};
      return 0;
    }
    case WM_ERASEBKGND:
      return 1;
    case WM_DESTROY:
      if (g_access) g_access->closing();
      if (g_tray) g_tray->remove();
      g_window = sys::window = nullptr;
      PostQuitMessage(0);
      return 0;
  }
  if (g_app) {
    LRESULT result = 0;
    if (handle(h, m, w, l, result)) return result;
    if (g_ui.stale()) redraw();
  }
  return DefWindowProcW(h, m, w, l);
}

// ---- the start

// One window for one data folder, because two would overwrite each other's settings. A copy that is tried out with a
// folder of its own runs beside the installed one.
string folderMark(const wstring& data) {
  return trust::sha256(app::lower(os::utf8(data))).substr(0, 16);
}

bool bringForward() {
  for (HWND open = nullptr; (open = FindWindowExW(nullptr, open, kClass, nullptr)) != nullptr;) {
    DWORD process = 0;
    GetWindowThreadProcessId(open, &process);
    AllowSetForegroundWindow(process);
    DWORD_PTR answer = 0;  // only the window of the same folder knows this message
    const LRESULT sent = SendMessageTimeoutW(open, g_showMessage, 0, 0, SMTO_ABORTIFHUNG, 1000, &answer);
    if (sent && answer == kShown) return true;
  }
  return false;
}

// A second start brings the open window forward. True: there was one.
bool alreadyOpen(const string& mark) {
  // The handle stays open as long as the process runs. That is what holds the name.
  const HANDLE once = CreateMutexW(nullptr, TRUE, (kMutex + L"." + os::wide(mark)).c_str());
  if (once && GetLastError() != ERROR_ALREADY_EXISTS) return false;
  if (!once) return bringForward();
  // Nobody answers: that copy has just been started, or it is just ending, which the graphics driver can draw out.
  for (int k = 0; k < 100; k++) {
    if (bringForward()) return true;
    if (WaitForSingleObject(once, 100) != WAIT_TIMEOUT) return false;  // it has ended, and this is the app now
  }
  return true;
}

core::Core::Places places() {
  const wstring install = os::parent(os::programFile());
  wstring data = os::env(L"SUPER_ULTRA_NATIVE_DATA"), local = data.empty() ? L"" : os::join(data, L"local");
  if (data.empty()) data = os::join(os::folder(FOLDERID_RoamingAppData), L"Super Ultra Native");
  if (local.empty()) local = os::join(os::folder(FOLDERID_LocalAppData), L"Super Ultra");
  wstring before = os::env(L"SUPER_ULTRA_BEFORE");
  if (before.empty() && os::env(L"SUPER_ULTRA_NATIVE_DATA").empty())
    before = os::join(os::folder(FOLDERID_RoamingAppData), L"super-ultra");
  return {install, data, os::join(data, L"repo"), local, before};
}

bool makeWindow(HINSTANCE instance) {
  WNDCLASSEXW wc{sizeof wc};
  wc.lpfnWndProc = windowProc;
  wc.hInstance = instance;
  wc.lpszClassName = kClass;
  wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  wc.hIcon = LoadIconW(instance, MAKEINTRESOURCEW(IDI_APP));
  RegisterClassExW(&wc);

  // On the screen where the mouse is, in the middle, and never larger than that screen.
  POINT mouse;
  GetCursorPos(&mouse);
  MONITORINFO monitor{sizeof monitor};
  GetMonitorInfoW(MonitorFromPoint(mouse, MONITOR_DEFAULTTOPRIMARY), &monitor);
  const RECT& a = monitor.rcWork;
  g_window = CreateWindowExW(0, kClass, sys::kTitle, WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN, a.left, a.top, 100, 100,
                             nullptr, nullptr, instance, nullptr);
  if (!g_window) return false;
  sys::window = g_window;
  const int dpi = static_cast<int>(GetDpiForWindow(g_window));
  const int edge = GetSystemMetricsForDpi(SM_CXSIZEFRAME, dpi) + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
  const int width = std::min(MulDiv(kStartWidth, dpi, 96) + 2 * edge, static_cast<int>(a.right - a.left));
  const int height = std::min(MulDiv(kStartHeight, dpi, 96) + edge, static_cast<int>(a.bottom - a.top));
  const int x = a.left + (a.right - a.left - width) / 2, y = a.top + (a.bottom - a.top - height) / 2;
  SetWindowPos(g_window, nullptr, x, y, width, height, SWP_FRAMECHANGED | SWP_NOZORDER | SWP_NOACTIVATE);
  const DWM_WINDOW_CORNER_PREFERENCE round = DWMWCP_ROUND;
  DwmSetWindowAttribute(g_window, DWMWA_WINDOW_CORNER_PREFERENCE, &round, sizeof round);
  DragAcceptFiles(g_window, TRUE);
  return true;
}

int contextMenu(const std::vector<string>& items) {
  const HMENU menu = CreatePopupMenu();
  UINT id = 0;
  for (const string& i : items) AppendMenuW(menu, MF_STRING, ++id, os::wide(i).c_str());
  POINT p;
  GetCursorPos(&p);
  const int picked = TrackPopupMenuEx(menu, TPM_RETURNCMD | TPM_NONOTIFY, p.x, p.y, g_window, nullptr);
  DestroyMenu(menu);
  return picked - 1;
}

void connectDrawing() {
  g_ui.copy = sys::copyText;
  g_ui.paste = sys::pasteText;
  g_ui.pasteOther = [] { return g_app->pastePicture(); };
  g_ui.menu = contextMenu;
  if (os::env(L"SUPER_ULTRA_TEXTS").empty()) return;
  g_ui.watch = [](const ui::Text& t, float x, float y) {
    if (!t.layout) return;
    const Json line = Json::object({{"x", x}, {"y", y + t.h / 2}, {"w", t.w}, {"h", t.h}, {"t", os::utf8(t.text)}});
    g_texts += line.dump() + "\n";
  };
}

void connectCore() {
  g_core->post = sys::post;
  g_core->pushed = [](const string& channel, const Json& value) {
    if (channel == "quit") {
      quit();
    } else if (g_app) {
      g_app->pushed(channel, value);
    }
  };
  g_store.core = g_core;
  g_store.openLogs = [] { g_app->logsDrawer(); };
  g_store.changed = [] {
    static int before = -1;
    g_ui.again();
    if (g_window && visible()) redraw();
    if (g_flyout) g_flyout->redraw();
    // How many models are loaded counts too: the words at the icon name them.
    const app::Router& r = g_store.router;
    const int now = r.known ? r.running + 2 * static_cast<int>(r.loaded().size()) : -1;
    if (now != before) useIcons();
    before = now;
  };
}

void connectWindow() {
  g_app->window = [](const char* what) {
    // Later, not now: the page that asks is still being drawn.
    sys::post([w = string(what)] {
      if (w == "min") ShowWindow(g_window, SW_MINIMIZE);
      if (w == "max") ShowWindow(g_window, IsZoomed(g_window) ? SW_RESTORE : SW_MAXIMIZE);
      if (w == "close") PostMessageW(g_window, WM_CLOSE, 0, 0);
    });
  };
}

// The first picture is drawn by the processor, which starts in a third of the time. The GPU takes over a moment later:
// it scrolls with a fraction of the work.
void useGpuSoon() {
  if (!os::env(L"SUPER_ULTRA_RENDER").empty()) return;
  os::work([] {
    Sleep(700);
    auto gpu = ui::Canvas::gpu();
    sys::post([gpu] {
      g_ui.use(gpu);
      redraw();
      UpdateWindow(g_window);
      sys::trace(g_ui.software() ? "staying with software drawing" : "the GPU draws");
    });
  });
}

// "--check": the installer asks this of a new version before it replaces the old one. Words go to its output.
int selfCheck() {
  string wrong;
  for (const string& rule : hardening::missing()) wrong += "Not in force: " + rule + ". ";
  const wstring repo = os::join(os::parent(os::programFile()), L"repo");
  for (const auto& [file, hash] : core::build().files) {
    if (!trust::sameHash(trust::sha256File(os::join(repo, os::wide(file))), hash)) wrong += file + " is damaged. ";
    if (wrong.size() > 500) break;
  }
  DWORD written = 0;
  WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), wrong.data(), static_cast<DWORD>(wrong.size()), &written, nullptr);
  return wrong.empty() ? 0 : 1;
}

// "--start router" and "--start services": what the shortcuts in Windows' startup folder ask for. No window.
int startAtSignIn(const core::Core::Places& where, const string& what) {
  if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) return 1;
  core::Core c(where);
  core::addAll(c);
  try {
    return c.ask("startup:run", {what}).integer();
  } catch (const std::exception&) {
    return 1;
  }
}

int fatal(const wchar_t* why) {
  if (!started(kTrial)) MessageBoxW(g_window, why, sys::kTitle, MB_ICONERROR);
  return 1;
}

// The window is there for Windows and for the graphics driver, and nobody sees it.
int trial() {
  const BOOL cloaked = TRUE;
  if (FAILED(DwmSetWindowAttribute(g_window, DWMWA_CLOAK, &cloaked, sizeof cloaked))) return 1;
  SetWindowLongPtrW(g_window, GWL_EXSTYLE, WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE);  // not on the taskbar either
  ShowWindow(g_window, SW_SHOWNOACTIVATE);
  if (os::env(L"SUPER_ULTRA_RENDER").empty()) g_ui.use(ui::Canvas::gpu());
  redraw();
  UpdateWindow(g_window);
  ExitProcess(g_painted ? 0 : 1);
}

}  // namespace

int WINAPI wWinMain(_In_ HINSTANCE instance, _In_opt_ HINSTANCE, _In_ PWSTR, _In_ int) {
  hardening::begin();
  int code = 0;
  if (reader(code) || contain::bridge(code)) return code;  // this process only reads one file, or carries bytes

  if (__argc == 2 && wcscmp(__wargv[1], L"--check") == 0) return selfCheck();
  const core::Core::Places where = places();
  if (__argc == 3 && wcscmp(__wargv[1], L"--start") == 0) return startAtSignIn(where, os::utf8(__wargv[2]));
  const string mark = folderMark(where.data);
  g_showMessage = RegisterWindowMessageW((L"SuperUltraNativeShow." + os::wide(mark)).c_str());
  g_quitMessage = RegisterWindowMessageW(L"SuperUltraNativeQuit");
  g_taskbarMessage = RegisterWindowMessageW(L"TaskbarCreated");
  if (!started(kTrial) && alreadyOpen(mark)) return 0;
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  if (FAILED(OleInitialize(nullptr))) return 1;
  SetCurrentProcessExplicitAppUserModelID(kAppId);

  g_core = new core::Core(where);
  core::addAll(*g_core);
  os::makeFolders(os::join(g_core->places.data, L"logs"));
  sys::setTrace(os::join(g_core->places.data, L"logs\\start.log"));
  connectCore();
  g_core->adopt();

  if (!makeWindow(instance)) return 1;
  sys::trace("window made");
  if (!g_ui.create(g_window, os::env(L"SUPER_ULTRA_RENDER") != L"gpu")) {
    return fatal(L"Super Ultra could not start Direct2D, which is part of Windows.");
  }
  sys::trace("drawing ready");
  connectDrawing();
  g_access = new ui::Access(g_ui, g_window);
  g_store.open();
  useLastColours();
  // The files are looked at in the background. That takes milliseconds, except on a disk that has to wake up first.
  sys::runPosted(60, [] { return g_store.filesKnown; });
  sys::trace("settings, catalog and files read");
  g_app = new app::App(g_ui, g_store);
  connectWindow();

  useLooks();
  if (started(kTrial)) return trial();
  ShowWindow(g_window, SW_SHOW);
  UpdateWindow(g_window);
  sys::trace("window shown");
  g_flyout = new Flyout(*g_app, showPage, quit);
  g_tray = new Tray(g_store, showWindow, [](const RECT& icon) { g_flyout->toggle(icon); }, quit);
  g_tray->add(g_window);
  useIcons();
  g_store.begin();
  g_store.tick(true, 0);
  app::edition().begin(*g_app);
  SetTimer(g_window, kTick, kTickMs, nullptr);
  askColours();
  useGpuSoon();
  // Not before the window is there: neither may keep the user waiting.
  os::work([] {
    g_core->prepareRepo();
    g_core->push("catalog-updated", true);
    g_core->call("startup:renew", {});
    if (core::edition().begin) core::edition().begin(*g_core);
    if (os::env(L"SUPER_ULTRA_OFFLINE").empty()) g_core->call("updates:tick", {});
  });
  if (os::env(L"SUPER_ULTRA_OFFLINE").empty()) SetTimer(g_window, kUpdates, kUpdatesMs, nullptr);

  MSG msg;
  while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }
  ExitProcess(0);  // background work may still be waiting for an answer
}
