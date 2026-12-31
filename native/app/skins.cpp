#include "skins.h"

#include <algorithm>
#include <cmath>

using std::string;

namespace app {
namespace {

using ui::Flow;
using ui::Tone;

constexpr const char* kParts[] = {"Background", "Main colour", "Second colour"};
constexpr unsigned kQuick[] = {0x000000, 0xE3202C, 0xFF6B35, 0xF2B84B, 0x22C55E, 0x0E9AA7, 0x2B8FF0, 0x7D6EF7, 0xEE3FD0,
    0xB9BFCB, 0xFFFFFF};

// The themes of the ready-made skins do not change while the app runs.
const Theme& themeOf(size_t i) {
  static const std::vector<Theme> all = [] {
    std::vector<Theme> out;
    for (const ui::Skin& s : ui::skins()) out.push_back(ui::themeOf(s));
    return out;
  }();
  return all[i];
}

string percent(float v) { return std::to_string(std::lround(v * 100)) + "%"; }

}  // namespace

void Skins::use(const string& id) {
  closed();
  a.s.useSkin(id);
  a.u.again();
}

void Skins::closed() {
  if (unsaved_) a.s.saveState();
  unsaved_ = false;
}

// The window in small: title bar with the logo, sidebar, a card with words and a button.
void Skins::tile(Flow& f, const ui::Skin& s, const Theme& t, bool own) {
  ui::Ui& u = a.u;
  const Id id = hash("skin", s.id);
  const bool on = a.s.skinId() == s.id;
  Rect r = f.place(f.w, 96 + 28);
  r.h = 96;
  const string name = s.name;
  if (u.touch(id, {r.x, r.y, r.w, r.h + 26}, Role::tab, name, false, on ? "selected" : "") && !on) use(s.id);

  u.fill(r, t.bg, 10);
  u.fill({r.x + 1, r.y + 1, 34, r.h - 2}, t.bgSubtle, 9);
  u.fill({r.x + 34, r.y + 1, 1, r.h - 2}, t.border);
  u.logo(r.x + 8, r.y + 8, 20, t.logo);
  for (int i = 0; i < 3; i++)
    u.fill({r.x + 9, r.y + 40 + i * 13.f, 18, 5}, i == 0 ? t.accent : t.surface3, 2.5f);
  const Rect card{r.x + 44, r.y + 12, r.w - 56, r.h - 24};
  u.fill(card, t.surface, 7);
  u.border(card, t.border, 7);
  const float room = card.w - 20;
  u.fill({card.x + 10, card.y + 11, room * .55f, 6}, t.text, 3);
  u.fill({card.x + 10, card.y + 23, room * .85f, 4}, t.muted, 2);
  u.fill({card.x + 10, card.y + 31, room * .7f, 4}, t.muted, 2);
  u.fill({card.x + 10, card.b() - 25, std::min(46.f, room * .5f), 15}, t.accent, 5);
  u.fill({card.x + 17, card.b() - 19, std::min(46.f, room * .5f) - 14, 3}, t.onAccent, 1.5f);
  u.fill({card.r() - 20, card.b() - 22, 10, 10}, t.a3, 5);
  u.border(r, on ? u.t->accentText : u.hot(id) ? u.t->borderStrong : u.t->border, 10, on ? 2.f : 1.f);
  u.focusRing(id, r, 10);

  const float line = r.b() + 6;
  float at = r.x + 2;
  if (on) {
    u.icon(Icon::checkmark, at, line + 3, 14, u.t->accentText, 2.25f);
    at += 19;
  } else if (own) {
    u.icon(Icon::wand, at, line + 3, 14, u.t->muted);
    at += 19;
  }
  u.label(name, at, line, {13, on ? 600 : 500}, on ? u.t->text : u.t->text2, r.r() - at);
}

void Skins::set(unsigned rgb, bool typed) {
  a.s.own[part_] = rgb;
  known_ = rgb;
  if (!typed) hex_.set(ui::hexOf(rgb));  // who types keeps what is typed
  wrong_ = false;
  unsaved_ = true;
  a.u.again();
}

// The arrow keys move what has the focus.
bool Skins::step(Id id, float& part, int less, int more) {
  if (!a.u.focused(id)) return false;
  const float was = part;
  if (a.u.shortcut(less, false)) part -= .02f;
  if (a.u.shortcut(more, false)) part += .02f;
  part = std::clamp(part, 0.f, 1.f);
  return part != was;
}

// Strength from left to right, brightness from bottom to top.
void Skins::square(Flow&, Rect r) {
  ui::Ui& u = a.u;
  const Id id = hash("skin-square");
  u.touch(id, r, Role::slider, string(kParts[part_]) + ": strength and brightness", false,
      "strength " + percent(now_.s) + ", brightness " + percent(now_.v));
  bool moved = step(id, now_.s, VK_LEFT, VK_RIGHT);
  moved |= step(id, now_.v, VK_DOWN, VK_UP);
  if (u.drags(id)) {
    const float s = std::clamp((u.mx - r.x) / r.w, 0.f, 1.f), v = std::clamp(1 - (u.my - r.y) / r.h, 0.f, 1.f);
    moved |= s != now_.s || v != now_.v;
    now_.s = s;
    now_.v = v;
  }
  if (moved) set(ui::rgbOf(now_));
  u.fill(r, ui::hex(ui::rgbOf(ui::Hsv{now_.h, 1, 1})), 9);
  u.sideways(r, {1, 1, 1, 1}, {1, 1, 1, 0}, 9);
  u.gradient(r, {0, 0, 0, 0}, {0, 0, 0, 1}, 9, false);
  u.border(r, u.t->border, 9);
  const float x = r.x + now_.s * r.w, y = r.y + (1 - now_.v) * r.h;
  u.ring(x, y, 9, 1, 1, {0, 0, 0, .55f});
  u.ring(x, y, 7.5f, 2, 1, {1, 1, 1, 1});
  u.focusRing(id, r, 9);
}

void Skins::hues(Rect r) {
  ui::Ui& u = a.u;
  const Id id = hash("skin-hue");
  const Rect reach = r.inset(0, -6);
  u.touch(id, reach, Role::slider, string(kParts[part_]) + ": hue", false, std::to_string(std::lround(now_.h * 360)) + " degrees");
  bool moved = step(id, now_.h, VK_LEFT, VK_RIGHT);
  if (u.drags(id)) {
    const float h = std::clamp((u.mx - r.x) / r.w, 0.f, 1.f);
    moved |= h != now_.h;
    now_.h = h;
  }
  if (moved) {
    // Grey and black have no hue: moving the hue of one gives it a colour, or nothing would be seen to happen.
    if (now_.s < .05f) now_.s = .8f;
    if (now_.v < .05f) now_.v = part_ == 0 ? .12f : .8f;
    set(ui::rgbOf(now_));
  }
  u.rainbow(r, r.h / 2);
  const float x = r.x + now_.h * r.w, y = r.y + r.h / 2;
  u.fill({x - 8, y - 8, 16, 16}, ui::hex(ui::rgbOf(ui::Hsv{now_.h, 1, 1})), 8);
  u.ring(x, y, 9, 1, 1, {0, 0, 0, .55f});
  u.ring(x, y, 7.5f, 2, 1, {1, 1, 1, 1});
  u.focusRing(id, reach, 9);
}

void Skins::editor(Flow& f) {
  ui::Ui& u = a.u;
  f.heading("Your own colours");
  f.text("Pick three colours and the app works out the rest. Words stay readable with any of them: a background that is "
         "neither dark nor light is moved to its nearer end.");
  const auto& own = a.s.own;
  // The three, each with its colour: the chosen one is what the picker changes.
  for (int i = 0; i < 3; i++) {
    const Id id = hash("skin-part", i);
    const float w = u.measure(kParts[i], {13, 600}) + 52;
    const Rect r = f.place(w, 38);
    const bool on = i == part_;
    if (u.touch(id, r, Role::tab, kParts[i], false, on ? "selected" : ui::hexOf(own[i]))) {
      closed();
      part_ = i;
      known_ = 0xFF000000u;
      u.again();
    }
    u.fill(r, on ? u.t->surface3 : u.hot(id) ? u.t->surface2 : u.t->surface, 10);
    u.border(r, on ? u.t->accentText : u.t->border, 10, on ? 1.5f : 1.f);
    u.fill({r.x + 10, r.y + 9, 20, 20}, ui::hex(own[i]), 10);
    u.border({r.x + 10, r.y + 9, 20, 20}, u.t->borderStrong, 10);
    u.label(kParts[i], r.x + 39, r.y + 9.5f, {13, 600}, on ? u.t->text : u.t->text2);
    u.focusRing(id, r, 10);
  }
  if (known_ != own[part_]) {
    now_ = ui::hsvOf(own[part_]);
    known_ = own[part_];
    hex_.set(ui::hexOf(known_));
    wrong_ = false;
  }
  f.gap(16);
  const float wide = std::min(420.f, f.w);
  square(f, f.place(wide, 170));
  f.gap(14);
  hues(f.place(wide, 14));
  f.gap(16);
  for (size_t i = 0; i < std::size(kQuick); i++) {
    const Id id = hash("skin-quick", static_cast<long long>(i));
    const Rect r = f.place(26, 26);
    if (u.touch(id, r, Role::button, "Take " + ui::hexOf(kQuick[i]))) {
      now_ = ui::hsvOf(kQuick[i]);
      set(kQuick[i]);
    }
    u.fill(r, ui::hex(kQuick[i]), 8);
    u.border(r, u.hot(id) ? u.t->text2 : u.t->borderStrong, 8, u.hot(id) ? 2.f : 1.f);
    u.focusRing(id, r, 8);
  }
  f.gap(12);
  const Id box = hash("skin-hex");
  f.field(box, "Colour as a number, such as #E3202C", hex_, {.invalid = wrong_}, 220);
  unsigned rgb = 0;
  wrong_ = !ui::readHex(hex_.get(), rgb) && !hex_.empty();
  if (!wrong_ && !hex_.empty() && rgb != own[part_]) {
    now_ = ui::hsvOf(rgb);
    set(rgb, true);
  }
  if (wrong_) f.text("That is not a colour. It takes six digits from 0 to 9 and A to F.", {.tone = Tone::warn});
}

void Skins::draw(Flow& f) {
  f.heading("Skins");
  f.text("The colours of the whole app, with its logo and its icon beside the clock.");
  if (a.contrast)
    f.notice(Tone::info, Icon::info, "A contrast theme is on in Windows. Its colours are used instead of a skin.");
  const auto list = ui::skins();
  const int count = static_cast<int>(list.size());
  const ui::Skin mine = a.s.ownSkin();
  const Theme own = ui::themeOf(mine);
  f.grid(hash("skins"), count + 1, [&](int i, Flow& c) {
    if (i == count) tile(c, mine, own, true);
    else tile(c, list[i], themeOf(i), false);
  }, {.least = 168, .gap = 14, .below = 10, .plain = true});

  if (a.s.skinId() == mine.id) {
    editor(f);
  } else if (f.button(hash("skin-own"), "Change these colours", {.icon = Icon::wand})) {
    a.s.ownFrom(a.s.skinId());
    use(mine.id);
  }
  if (unsaved_ && !a.u.drags(hash("skin-square")) && !a.u.drags(hash("skin-hue"))) closed();
}

}  // namespace app
