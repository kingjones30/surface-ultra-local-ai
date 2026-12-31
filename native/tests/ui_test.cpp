// The drawing kit in a window that is never shown: what a key does that holds a button down.
#include <windows.h>
#include <algorithm>
#include <cstdio>
#include <string>
#include <vector>
#include "../host/icon.h"
#include "skin.h"
#include "ui.h"

namespace {

int g_ok = 0, g_bad = 0;
void check(bool ok, const char* what) {
  ok ? g_ok++ : g_bad++;
  if (!ok) printf("FAIL %s\n", what);
}

// The words of every skin can be read, on every ground they stand on. "" when all is well.
std::string unreadable(const ui::Skin& s) {
  const Theme t = ui::themeOf(s);
  const Rgba grounds[] = {t.bg, t.bgSubtle, t.surface, t.surface2, t.surface3, t.overlay};
  const auto worst = [&](Rgba c) {
    double least = 21;
    for (const Rgba& g : grounds) least = std::min(least, ui::contrast(c, g));
    return least;
  };
  struct { const char* what; double is, least; } rules[] = {
      {"text", worst(t.text), 9}, {"text2", worst(t.text2), 6.5}, {"muted", worst(t.muted), 4.5},
      {"accentText", worst(t.accentText), 4.5}, {"ok", worst(t.ok), 4.5}, {"warn", worst(t.warn), 4.5},
      {"danger", worst(t.danger), 4.5}, {"info", worst(t.info), 4.5},
      {"onAccent", ui::contrast(t.onAccent, t.accent), 4.5}, {"on hover", ui::contrast(t.onAccent, t.accentHover), 4.5},
      {"on press", ui::contrast(t.onAccent, t.accentPress), 4.5}, {"accent", ui::contrast(t.accent, t.surface), 2.9},
      {"subtle", ui::contrast(t.subtle, t.surface2), 3.4}};
  for (const auto& r : rules) {
    if (r.is < r.least) return std::string(r.what) + " " + std::to_string(r.is) + " of " + std::to_string(r.least);
  }
  return {};
}

void skins() {
  for (const ui::Skin& s : ui::skins()) {
    if (ui::standard(s)) continue;
    const std::string wrong = unreadable(s);
    check(wrong.empty(), (std::string("the skin ") + s.name + " can be read: " + wrong).c_str());
    const Theme t = ui::themeOf(s);
    check(ui::rgbOf(t.bg) == s.ground, (std::string(s.name) + " keeps its background").c_str());
    check(ui::rgbOf(t.danger) != ui::rgbOf(t.accent), (std::string(s.name) + ": a warning is no button").c_str());
    check(t.logo[0] && t.logo[5], (std::string(s.name) + " has a logo").c_str());
  }
  // A user may pick anything: all corners, and 20,000 by chance (always the same ones).
  int bad = 0;
  std::string first;
  const auto attempt = [&](unsigned ground, unsigned main, unsigned second) {
    const std::string wrong = unreadable({"own", "", ground, main, second});
    if (!wrong.empty() && !bad++) first = ui::hexOf(ground) + " " + ui::hexOf(main) + ": " + wrong;
  };
  constexpr unsigned kEdge[] = {0x000000, 0xFFFFFF, 0x808080, 0xFF0000, 0x00FF00, 0x0000FF, 0xFFFF00, 0x00FFFF,
      0xFF00FF};
  for (const unsigned g : kEdge) for (const unsigned m : kEdge) attempt(g, m, 0);
  unsigned long long x = 88172645463325252ull;
  const auto chance = [&] {
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    return static_cast<unsigned>(x >> 20) & 0xFFFFFFu;
  };
  for (int k = 0; k < 20000; k++) {
    const unsigned g = chance(), m = chance();
    attempt(g, m, chance());
  }
  check(!bad, ("any colours can be read; not: " + first + ", and " + std::to_string(bad) + " in all").c_str());

  bool same = true;
  for (int k = 0; k < 5000; k++) {
    const unsigned c = chance();
    unsigned back = 0;
    same &= ui::rgbOf(ui::hsvOf(c)) == c && ui::readHex(ui::hexOf(c), back) && back == c;
  }
  check(same, "a colour goes to the picker and back unchanged");
  unsigned c = 5;
  check(ui::readHex(" e32 ", c) && c == 0xEE3322 && !ui::readHex("#12345", c) && !ui::readHex("#12345g", c)
      && !ui::readHex("", c) && c == 0xEE3322, "a colour as text is read, and nothing else");
}

const ui::Id kTalk = ui::hash("talk"), kOther = ui::hash("other"), kBox = ui::hash("box");

struct Page {
  ui::Ui u;
  ui::Field text;
  bool talks = true, blocked = false, covered = false;
  int clicks = 0;  // of the talk button

  void draw() {
    u.start(kDark);
    if (talks) {
      ui::ButtonStyle s;
      s.disabled = blocked;
      if (u.button(kTalk, 10, 10, "Talk", s)) clicks++;
      u.holdBy(VK_SPACE, kTalk);
    }
    u.button(kOther, 10, 60, "Other");
    u.edit(kBox, {10, 110, 200, 40}, text, {}, "Box");
    if (covered) {
      u.layer(1);
      u.touch(ui::hash("panel"), u.whole(), ui::Role::text, "Panel", false, {}, false);
      u.layer(0);
    }
    u.finish();
  }
  bool space(bool repeated = false) {
    u.key({VK_SPACE, false, false, false, repeated});
    draw();
    return u.held(kTalk);
  }
  void up() {
    u.keyUp(VK_SPACE);
    draw();
  }
};

void holding(HWND window) {
  Page p;
  if (!p.u.create(window, true)) {
    check(false, "a picture without a graphics chip");
    return;
  }
  p.draw();
  check(p.space(), "the key holds the button");
  check(p.space(true) && !p.clicks, "for as long as it is down, and it is no click");
  p.up();
  check(!p.u.held(kTalk), "and lets go");
  check(!p.space(true), "a key that was down before the page came does nothing");
  p.up();

  p.space();
  p.u.keyUp(VK_RETURN);
  check(p.u.held(kTalk), "another key's end changes nothing");
  p.u.keysLost();
  check(!p.u.held(kTalk), "another window ends it");
  check(!p.space(true), "and coming back with the key still down does not start it again");
  p.up();

  p.u.focus(kTalk);
  check(p.space() && !p.clicks, "with the focus on the button it holds too");
  p.up();
  p.u.focus(kOther);
  check(!p.space() && !p.clicks, "with the focus on another button the key belongs to that one");
  p.up();
  p.u.focus(kBox);
  p.draw();
  p.u.typed(L' ');
  check(!p.space() && p.text.text == L" ", "in an edit box it is a blank");
  p.up();
  p.u.focus(ui::kNone);

  p.blocked = true;
  p.draw();
  check(!p.space(), "a button that is off cannot be held");
  p.up();
  p.blocked = false;
  p.covered = true;
  p.draw();
  check(!p.space(), "nor one under a panel");
  p.up();
  p.covered = false;
  p.draw();
  p.space();
  p.talks = false;
  p.draw();
  check(!p.u.held(kTalk), "leaving the page lets go");
}

// A provider's key while it is typed: nobody but the page gets to read it.
void secrets(HWND window) {
  ui::Ui u;
  if (!u.create(window, true)) return check(false, "a picture without a graphics chip");
  const std::wstring key = L"one two-3";
  std::wstring copied;
  bool drawn = false;
  u.copy = [&](const std::wstring& s) { copied = s; };
  u.watch = [&](const ui::Text& t, float, float) { drawn |= t.text.find(L"two") != t.text.npos; };
  ui::Field f;
  f.secret = true;
  const auto draw = [&] {
    u.start(kDark);
    u.edit(kBox, {10, 10, 300, 40}, f, {}, "Key");
    u.finish();
  };
  u.focus(kBox);
  draw();
  for (const wchar_t c : key) {
    u.typed(c);
    draw();
  }
  check(f.text == key, "the page has the key");
  check(!drawn, "the screen shows dots");
  bool told = false, marked = false;
  for (const ui::Item& i : u.items) {
    if (i.id != kBox) continue;
    marked = i.secret;
    told = i.value.find("two") != i.value.npos;
  }
  check(marked && !told, "a screen reader learns that it is a secret, and not the secret");
  u.key({'A', true, false, false, false});
  draw();
  u.key({'C', true, false, false, false});
  draw();
  u.key({'X', true, false, false, false});
  draw();
  check(copied.empty() && f.text == key, "it is neither copied nor cut");
  check(f.undo.empty(), "and not kept for undo");
}

// A line that measure() says fits is shown whole, also with a gap between its letters.
void fits(HWND window) {
  ui::Ui u;
  if (!u.create(window, true)) return check(false, "a picture without a graphics chip");
  const ui::Type spaced{10.5f, 600, ui::Face::body, 0, .52f};
  u.start(kDark);
  for (const char* s : {"MAX PROMPT", "MEMORY", "DOWNLOAD"}) {
    const float w = u.measure(s, spaced);
    check(!u.text(s, spaced, w + .1f, 1).cut, "what fits is not cut off");
    check(u.text(s, spaced, w - 2, 1).cut, "what does not fit is");
  }
  u.finish();
}

}  // namespace

// The icon for small places, at every size Windows asks for: two blades in their colours, nothing around them.
void icons() {
  for (const int size : {16, 20, 24, 32, 40, 48, 64, 256}) {
    const HICON icon = markIcon(size, {{0xFFFFFF, 0xFFFFFF}, {0xE3202C, 0xE3202C}});
    ICONINFO info{};
    check(icon && GetIconInfo(icon, &info), "an icon is made");
    std::vector<unsigned> pixels(static_cast<size_t>(size) * size);
    BITMAPINFO want{};
    want.bmiHeader = {sizeof want.bmiHeader, size, -size, 1, 32, BI_RGB};
    const HDC screen = GetDC(nullptr);
    const UINT rows = static_cast<UINT>(size);
    const int lines = GetDIBits(screen, info.hbmColor, 0, rows, pixels.data(), &want, DIB_RGB_COLORS);
    ReleaseDC(nullptr, screen);
    check(lines == size, "its picture has the size that was asked for");
    const auto at = [&](float x, float y) {  // in the 512 by 512 of host/mark.svg
      const float scale = static_cast<float>(size) / 512;
      return pixels[static_cast<size_t>(y * scale) * size + static_cast<size_t>(x * scale)];
    };
    const std::string name = " at " + std::to_string(size);
    check(at(290, 170) == 0xFFFFFFFF, ("the upper blade is white" + name).c_str());
    check(at(222, 342) == 0xFFE3202C, ("the lower blade is red" + name).c_str());
    check(at(2, 2) >> 24 == 0 && at(510, 2) >> 24 == 0 && at(2, 510) >> 24 == 0 && at(510, 510) >> 24 == 0,
        ("nothing in the corners" + name).c_str());
    DeleteObject(info.hbmColor);
    DeleteObject(info.hbmMask);
    DestroyIcon(icon);
  }
  check(!markIcon(0, {}) && !markIcon(4096, {}), "no icon of a size nobody asks for");
}

int main() {
  skins();
  icons();
  if (FAILED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED))) return 1;
  const HWND window = CreateWindowExW(0, L"STATIC", L"ui_test", WS_OVERLAPPEDWINDOW, 0, 0, 640, 480, nullptr, nullptr,
      GetModuleHandleW(nullptr), nullptr);
  holding(window);
  secrets(window);
  fits(window);
  DestroyWindow(window);
  printf("ui: %d passed, %d failed\n", g_ok, g_bad);
  return g_bad != 0;
}
