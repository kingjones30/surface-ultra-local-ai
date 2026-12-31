#include "flyout.h"

#include <windowsx.h>

#include <dwmapi.h>

#include <algorithm>
#include <cmath>

#include "os.h"
#include "system.h"

namespace {
constexpr wchar_t kClass[] = L"SuperUltraGlimpse";
constexpr UINT_PTR kTick = 1, kFrame = 2;
bool down(int key) { return GetKeyState(key) < 0; }
}  // namespace

Flyout::Flyout(app::App& a, std::function<void(const std::string&)> open, std::function<void()> quit)
    : app_(a), glimpse_(a, ui_) {
  // Later, not now: the panel that asks is still being drawn.
  glimpse_.open = [this, open](const std::string& page) {
    sys::post([this, open, page] {
      close();
      open(page);
    });
  };
  glimpse_.quit = [this, quit] {
    sys::post([this, quit] {
      close();
      quit();
    });
  };
  glimpse_.changed = [this] { redraw(); };
}

void Flyout::redraw() {
  if (!there()) return;
  ui_.again();
  InvalidateRect(window_, nullptr, FALSE);
}

bool Flyout::make() {
  if (window_) return true;
  const HINSTANCE instance = GetModuleHandleW(nullptr);
  WNDCLASSEXW wc{sizeof wc};
  wc.style = CS_DROPSHADOW;
  wc.lpfnWndProc = proc;
  wc.hInstance = instance;
  wc.lpszClassName = kClass;
  wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  RegisterClassExW(&wc);
  window_ = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_TOPMOST, kClass, L"Super Ultra models", WS_POPUP, 0, 0, 100, 100, nullptr,
      nullptr, instance, this);
  if (!window_) return false;
  const DWM_WINDOW_CORNER_PREFERENCE round = DWMWCP_ROUND;
  DwmSetWindowAttribute(window_, DWMWA_WINDOW_CORNER_PREFERENCE, &round, sizeof round);
  if (!ui_.create(window_, true)) {  // drawn by the processor: it is small and still, and starts at once that way
    DestroyWindow(window_);
    window_ = nullptr;
    return false;
  }
  access_ = std::make_unique<ui::Access>(ui_, window_);
  return true;
}

// Above the icon, or on the other side of it when the taskbar is elsewhere; never over the edge of the screen.
void Flyout::place() {
  MONITORINFO monitor{sizeof monitor};
  const POINT middle{(icon_.left + icon_.right) / 2, (icon_.top + icon_.bottom) / 2};
  GetMonitorInfoW(MonitorFromPoint(middle, MONITOR_DEFAULTTONEAREST), &monitor);
  const RECT& work = monitor.rcWork;
  const float scale = static_cast<float>(GetDpiForWindow(window_)) / 96 * ui_.zoom;
  const auto pixels = [&](float v) { return static_cast<LONG>(std::ceil(v * scale)); };
  const LONG gap = pixels(10);
  const LONG wide = pixels(app::Glimpse::kWidth), tall = std::min(pixels(tall_), work.bottom - work.top - 2 * gap);
  const LONG x = std::clamp(middle.x - wide / 2, work.left + gap, std::max(work.left + gap, work.right - wide - gap));
  LONG y = icon_.top - tall - gap;                  // the taskbar at the bottom, or the hidden icons' own little window
  if (y < work.top + gap) y = icon_.bottom + gap;   // at the top
  y = std::clamp(y, work.top + gap, std::max(work.top + gap, work.bottom - tall - gap));
  SetWindowPos(window_, HWND_TOPMOST, x, y, wide, tall, SWP_NOACTIVATE);
}

void Flyout::toggle(const RECT& icon) {
  // The click on the icon took the focus away and closed the panel already: it was meant to close it.
  if (there() || GetTickCount64() - closedAt_ < 250) return close();
  if (!make()) return;
  icon_ = icon;
  // There first, so that it has the scale of that screen.
  SetWindowPos(window_, nullptr, icon.left, icon.top, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
  ui_.calm = app_.u.calm;
  ui_.zoom = std::min(app_.u.zoom, 1.5f);
  tall_ = std::max(tall_, 420.f);
  // Twice before it is seen: how tall things are is known from the picture before.
  for (int k = 0; k < 2; k++) {
    place();
    tall_ = glimpse_.draw();
  }
  place();
  ShowWindow(window_, SW_SHOW);
  SetForegroundWindow(window_);
  SetTimer(window_, kTick, 500, nullptr);
  glimpse_.tick();
  redraw();
}

void Flyout::close() {
  if (!there()) return;
  closedAt_ = GetTickCount64();
  KillTimer(window_, kTick);
  KillTimer(window_, kFrame);
  ShowWindow(window_, SW_HIDE);
  mouseIn_ = false;
  ui_.leave();
  ui_.focus(ui::kNone);
  ui_.sleep();
}

void Flyout::paint() {
  PAINTSTRUCT p;
  BeginPaint(window_, &p);
  const float tall = glimpse_.draw();
  EndPaint(window_, &p);
  access_->drawn();
  if (std::fabs(tall - tall_) > .5f) {
    tall_ = tall;
    place();
    ui_.again();
  }
  const int next = ui_.stale() ? 10 : ui_.nextFrame();
  if (next >= 0) SetTimer(window_, kFrame, std::max(next, 10), nullptr);
  else KillTimer(window_, kFrame);
}

bool Flyout::handle(UINT m, WPARAM w, LPARAM l, LRESULT& result) {
  const POINT at{GET_X_LPARAM(l), GET_Y_LPARAM(l)};
  result = 0;
  switch (m) {
    case WM_GETOBJECT:
      result = access_ ? access_->answer(w, l) : 0;
      return result != 0;
    case WM_ERASEBKGND:
      result = 1;
      return true;
    case WM_PAINT:
      if (!there()) return false;
      paint();
      return true;
    case WM_ACTIVATE:
      // The tests of the pages use several windows at the same time, which take the focus from each other.
      if (static const bool stays = !os::env(L"SUPER_ULTRA_TEXTS").empty(); LOWORD(w) == WA_INACTIVE && !stays) close();
      return true;
    case WM_TIMER:
      if (w == kTick) glimpse_.tick();
      if (w == kFrame) {
        KillTimer(window_, kFrame);
        InvalidateRect(window_, nullptr, FALSE);
      }
      return true;
    case WM_CLOSE:
      close();
      return true;
    case WM_MOUSEMOVE:
      if (!mouseIn_) {
        TRACKMOUSEEVENT t{sizeof t, TME_LEAVE, window_, 0};
        mouseIn_ = TrackMouseEvent(&t);
      }
      ui_.mouse(px(at.x), px(at.y));
      return true;
    case WM_MOUSELEAVE:
      mouseIn_ = false;
      ui_.leave();
      return true;
    case WM_LBUTTONDOWN:
      SetCapture(window_);
      ui_.press(px(at.x), px(at.y), 1, down(VK_SHIFT));
      return true;
    case WM_LBUTTONUP:
      ui_.release(px(at.x), px(at.y));
      if (GetCapture() == window_) ReleaseCapture();
      return true;
    case WM_MOUSEWHEEL: {
      POINT p = at;
      ScreenToClient(window_, &p);
      const int delta = GET_WHEEL_DELTA_WPARAM(w);
      UINT lines = 3;
      SystemParametersInfoW(SPI_GETWHEELSCROLLLINES, 0, &lines, 0);
      const float step = lines == WHEEL_PAGESCROLL ? ui_.height() * .6f : static_cast<float>(lines) * 100 / 3.f;
      ui_.wheel(px(p.x), px(p.y), -static_cast<float>(delta) / WHEEL_DELTA * step, delta % WHEEL_DELTA == 0, false);
      return true;
    }
    case WM_SETCURSOR:
      if (LOWORD(l) != HTCLIENT) return false;
      SetCursor(ui_.cursor());
      result = TRUE;
      return true;
    case WM_KEYDOWN: {
      const bool again = (l & (1 << 30)) != 0;
      if (w == VK_ESCAPE) close();
      else if (ui_.key({static_cast<int>(w), down(VK_CONTROL), down(VK_SHIFT), down(VK_MENU), again})) redraw();
      return true;
    }
    case WM_KEYUP:
      ui_.keyUp(static_cast<int>(w));
      redraw();
      return true;
  }
  return false;
}

LRESULT CALLBACK Flyout::proc(HWND h, UINT m, WPARAM w, LPARAM l) {
  if (m == WM_NCCREATE) {
    const auto* made = reinterpret_cast<const CREATESTRUCTW*>(l);
    SetWindowLongPtrW(h, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(made->lpCreateParams));
    return DefWindowProcW(h, m, w, l);
  }
  Flyout* f = reinterpret_cast<Flyout*>(GetWindowLongPtrW(h, GWLP_USERDATA));
  if (f && f->window_) {
    LRESULT result = 0;
    const bool mine = f->handle(m, w, l, result);
    if (f->there() && f->ui_.stale()) InvalidateRect(h, nullptr, FALSE);
    if (mine) return result;
  }
  return DefWindowProcW(h, m, w, l);
}
