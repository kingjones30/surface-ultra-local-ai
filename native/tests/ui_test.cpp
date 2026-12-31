// The drawing kit in a window that is never shown: what a key does that holds a button down.
#include <windows.h>
#include <cstdio>
#include "ui.h"

namespace {

int g_ok = 0, g_bad = 0;
void check(bool ok, const char* what) {
  ok ? g_ok++ : g_bad++;
  if (!ok) printf("FAIL %s\n", what);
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

int main() {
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
