#include "ui.h"
#include <algorithm>
#include <cmath>
namespace ui {
namespace {
bool down(int vk) { return GetKeyState(vk) < 0; }
bool wordy(wchar_t c) { return iswalnum(c) || c == L'_'; }
}  // namespace

// ---- input
const Item* Ui::at(float x, float y) const {
  for (size_t i = seen.size(); i--;)
    if (seen[i].layer == top_ && !seen[i].disabled && seen[i].role != Role::text
        && seen[i].role != Role::heading && seen[i].role != Role::progress && seen[i].rect.has(x, y))
      return &seen[i];
  return nullptr;
}

void Ui::mouse(float x, float y) {
  mx = x;
  my = y;
  if (dragBar_) {
    auto& s = scrolls_[dragBar_];
    float room = s.view.h - std::max(28.f, s.view.h * s.view.h / std::max(1.f, s.content));
    if (room > 0)
      s.at = s.to = std::clamp(dragAt_ + (y - dragFrom_) * (s.content - s.view.h) / room, 0.f,
          std::max(0.f, s.content - s.view.h));
    s.stuck = s.content - s.view.h - s.at < 80;
    stale_ = true;
    return;
  }
  const Item* i = at(x, y);
  Id h = i ? i->id : kNone;
  if (h != hot_) {
    hot_ = h;
    hotSince_ = GetTickCount64();
    tipFor_ = kNone;
    stale_ = true;
  }
  if (held_) stale_ = true;  // marking text
  bool bar = false;
  for (auto id : scrollOrder_) if (scrolls_.at(id).view.has(x, y)) bar = true;
  if (bar != bar_) {
    bar_ = bar;
    stale_ = true;
  }
}

void Ui::press(float x, float y, int clicks, bool shift) {
  mouse(x, y);
  keyboard_ = false;
  stale_ = true;
  shift_ = shift;
  tipFor_ = kNone;
  hotSince_ = GetTickCount64() + 100000;
  if (popup_.owner && !(hot_ && at(x, y)->layer == top_)) {
    popup_ = {};
    return;
  }
  for (size_t n = scrollOrder_.size(); n--;) {  // the scroll bar
    auto& s = scrolls_[scrollOrder_[n]];
    if (!s.bar || s.sideways || s.content <= s.view.h + 1 || !Rect{s.view.r() - 10, s.view.y, 10, s.view.h}
    .has(x, y)) continue;
    float len = std::max(28.f, s.view.h * s.view.h / s.content), pos = s.view.y
        +(s.view.h - len) * s.at / (s.content - s.view.h);
    if (y < pos || y > pos + len) {
      s.at = s.to = std::clamp((y - s.view.y - len / 2) / (s.view.h - len) * (s.content - s.view.h), 0.f,
          s.content - s.view.h);
      s.stuck = s.content - s.view.h - s.at < 80;
    }
    dragBar_ = scrollOrder_[n];
    dragFrom_ = y;
    dragAt_ = s.at;
    return;
  }
  const Item* i = at(x, y);
  held_ = i ? i->id : kNone;
  focus_ = i && i->focusable ? i->id : kNone;
  pressed_ = true;
  clicks_ = clicks;
  blink_ = GetTickCount64();
  if (!i || i->id != marked_) marked_ = kNone;
}

void Ui::release(float x, float y) {
  mouse(x, y);
  if (held_ && held_ == hot_) clicked_ = held_;
  held_ = dragBar_ = kNone;
  stale_ = true;
}

Id Ui::scrollAt(float x, float y, bool sideways) const {
  for (size_t n = scrollOrder_.size(); n--;) {
    auto& s = scrolls_.at(scrollOrder_[n]);
    if (s.view.has(x, y) && s.sideways == sideways && s.content > (sideways ? s.view.w : s.view.h) + 1)
      return scrollOrder_[n];
  }
  return kNone;
}

void Ui::wheel(float x, float y, float delta, bool coarse, bool sideways) {
  if (Id id = scrollAt(x, y, sideways)) {
    auto& s = scrolls_[id];
    float most = std::max(0.f, s.content - (s.sideways ? s.view.w : s.view.h));
    s.to = std::clamp((coarse ? s.to : s.at) + delta, 0.f, most);
    if (!coarse) s.at = s.to;
    s.stuck = most - s.to < 80;
    stale_ = true;
  }
}

void Ui::moveFocus(int dir) {
  std::vector<const Item*> can;
  for (auto& i : seen) if (i.layer == top_ && i.focusable && !i.disabled) can.push_back(&i);
  if (can.empty()) return;
  int n = static_cast<int>(can.size()), at = -1;
  for (int k = 0; k < n; k++) if (can[k]->id == focus_) at = k;
  at = at < 0 ? (dir > 0 ? 0 : n - 1) : (at + dir + n) % n;
  focus_ = can[at]->id;
  keyboard_ = true;
  blink_ = GetTickCount64();
  reveal(*can[at]);
}

// Items outside keep their real place, so Tab can reach them.
void Ui::reveal(const Item& i) {
  if (auto it = scrolls_.find(i.scroll); it != scrolls_.end()) {
    auto& s = it->second;
    Rect r = i.rect;
    if (r.y < s.view.y + 8) s.to = s.at = std::max(0.f, s.at - (s.view.y + 24 - r.y));
    else if (r.b() > s.view.b() - 8) s.to = s.at = std::min(std::max(0.f, s.content - s.view.h), s.at + r.b()
        -s.view.b() + 24);
    s.stuck = false;
    again();
  }
}

void Ui::ask(Ask a) {
  if (a.what == Ask::click) clicked_ = a.id;
  if (a.what == Ask::click || a.what == Ask::focus) {
    for (auto& i : seen) if (i.id == a.id) {
      if (i.focusable) focus_ = a.id;
      reveal(i);
      break;
    }
    keyboard_ = true;
  } else { ask_ = std::move(a); }
  again();
}

void Ui::drawn(const Text& text, float x, float y) {
  if (!listening || text.text.empty()) return;
  const Rect r{x, y, text.w, text.h}, part = r.both(clipped());
  const bool shown = part.w > 0 && part.h > 0;
  std::string words = utf8(text.text);
  Item i{hash("words", words), shown ? part : r, scrollNow_, layer_, Role::text, std::move(words), {}, false,
      false};
  i.hidden = !shown;
  i.words = true;
  i.letters = text.layout;
  i.lettersX = x;
  i.lettersY = y;
  i.area = std::max(0, static_cast<int>(areas.size()) - 1);
  items.push_back(std::move(i));
}

bool Ui::key(Key k) {
  stale_ = true;
  if (popup_.owner) {
    int n = static_cast<int>(popup_.items.size());
    if (k.vk == VK_ESCAPE || k.vk == VK_TAB) popup_ = {};
    else if (k.vk == VK_DOWN) popup_.over = popup_.step(popup_.over + 1, 1);
    else if (k.vk == VK_UP) popup_.over = popup_.step(popup_.over - 1, -1);
    else if (k.vk == VK_HOME) popup_.over = popup_.step(0, 1);
    else if (k.vk == VK_END) popup_.over = popup_.step(n - 1, -1);
    else if (k.vk == VK_RETURN || k.vk == VK_SPACE) popup_.picked = popup_.over;
    else return false;
    return true;
  }
  if (k.vk == VK_TAB && !k.ctrl && !k.alt) {
    moveFocus(k.shift ? -1 : 1);
    return true;
  }
  if (k.vk == VK_F6) {  // to the next part of the window: page, sidebar, title bar
    int from = -1, first = -1, next = -1;
    for (const Item& i : seen) if (i.id == focus_ && i.id) from = i.area;
    for (const Item& i : seen) if (i.layer == top_ && i.focusable && !i.disabled) {
      if (first < 0 || i.area < first) first = i.area;
      if (i.area > from && (next < 0 || i.area < next)) next = i.area;
    }
    const int to = next >= 0 ? next : first;
    for (const Item& i : seen) if (i.layer == top_ && i.focusable && !i.disabled && i.area == to) {
      focus_ = i.id;
      keyboard_ = true;
      blink_ = GetTickCount64();
      reveal(i);
      break;
    }
    return true;
  }
  const Item* f = nullptr;
  for (auto& i : seen) if (i.id == focus_ && i.id) f = &i;
  if (holdKey_.id && k.vk == holdKey_.vk && !k.ctrl && !k.alt && (!f || f->id == holdKey_.id)) {
    for (const Item& i : seen)
      if (i.id == holdKey_.id && i.layer == top_ && !i.disabled && !k.repeated) keyHeld_ = i.id;
    return true;
  }
  if (f && f->role != Role::edit && (k.vk == VK_RETURN || k.vk == VK_SPACE) && !k.ctrl && !k.alt) {
    if (!f->disabled) clicked_ = focus_;
    return true;
  }
  keys_.push_back(k);
  return true;
}

void Ui::typed(wchar_t c) {
  if (c >= 32 && c != 127) {
    chars_ += c;
    stale_ = true;
  }
}

HCURSOR Ui::cursor() const {
  const Item* i = at(mx, my);
  return LoadCursorW(nullptr, !i || i->role == Role::note || i->role == Role::picture ? IDC_ARROW
      : i->role == Role::edit || i->role == Role::text ? IDC_IBEAM
      : i->focusable || i->role == Role::item ? IDC_HAND : IDC_IBEAM);
}

bool Ui::shortcut(int vk, bool ctrl, bool shift) {
  for (auto k = keys_.begin(); k != keys_.end(); ++k)
    if (k->vk == vk && k->ctrl == ctrl && k->shift == shift && !k->alt) {
      keys_.erase(k);
      stale_ = true;
      return true;
    }
  return false;
}

// ---- frame
void Ui::start(const Theme& theme) {
  if (t != &theme) {
    t = &theme;
    dropText();
  }
  stale_ = false;
  next_ = -1;
  rows = 0;
  layer_ = layerSeen_ = 0;
  holdKey_ = {};
  items.clear();
  areas.clear();
  scrollOrder_.clear();
  scrollStack_.clear();
  begin(t->bg);
}

void Ui::finish() {
  // Keys nobody took: the page scrolls.
  Id main = kNone;
  for (auto id : scrollOrder_)
    if (!scrolls_[id].sideways
        && (!main
            || scrolls_[id].view.w * scrolls_[id].view.h > scrolls_[main].view.w * scrolls_[main].view.h))
      main = id;
  if (Id over = scrollAt(mx, my, false)) main = over;
  if (main) for (auto& k : keys_) {
    auto& s = scrolls_[main];
    float most = std::max(0.f, s.content - s.view.h), d = k.vk == VK_DOWN ? 40.f : k.vk == VK_UP ? -40.f
        : k.vk == VK_NEXT ? s.view.h * .9f : k.vk == VK_PRIOR ? -s.view.h * .9f : k.vk == VK_END ? most
        : k.vk == VK_HOME ? -most : 0;
    if (d && !k.ctrl && !k.alt) {
      s.to = std::clamp(s.to + d, 0.f, most);
      s.stuck = most - s.to < 80;
      stale_ = true;
    }
  }
  if (popup_.owner) drawPopup();
  drawTip();
  bool acted = pressed_ || clicked_ || entered_ || !keys_.empty() || !chars_.empty() || context;
  top_ = layerSeen_;
  if (keyHeld_ != holdKey_.id) keyHeld_ = kNone;  // the page with that button has gone
  seen.swap(items);
  keys_.clear();
  chars_.clear();
  clicked_ = entered_ = context = kNone;
  pressed_ = false;
  if (focus_) {
    bool there = false;
    for (auto& i : seen) there |= i.id == focus_;
    if (!there && focus_ != kNone && !acted) focus_ = kNone;
  }
  ask_ = {};
  frames_++;
  end();
  if (acted) stale_ = true;  // what the click changed may be drawn above it
}

bool Ui::touch(Id id, Rect r, Role role, std::string_view name, bool disabled, std::string_view value,
    bool focusable) {
  Rect seenPart = r.both(clipped());
  const bool visible = seenPart.w > 0 && seenPart.h > 0;
  items.push_back({id, visible ? seenPart : r, scrollNow_, layer_, role, std::string(name),
      std::string(value), focusable, disabled});
  if (!visible) {
    items.back().rect = {r.x, r.y, r.w, r.h};
    items.back().hidden = true;
  }
  items.back().area = std::max(0, static_cast<int>(areas.size()) - 1);
  return clicked_ == id && !disabled && layer_ == top_;
}

void Ui::focusRing(Id id, Rect r, float radius) {
  if (keyboard_ && focus_ == id) border(r.inset(-3), t->borderFocus, radius + 3, 2);
}

// ---- buttons
float Ui::buttonWidth(std::string_view label, const ButtonStyle& s) {
  if (s.width) return s.width;
  float w = label.empty() ? 0 : measure(label, {s.big ? 15.f : s.sm ? 12.5f : 13.5f, 600});
  const float gap = s.sm ? 6.f : 7.f;
  if (s.icon != Icon::count || s.busy) w += (s.busy ? 14 : s.iconSize) + (label.empty() ? 0 : gap);
  if (s.after != Icon::count) w += 14 + gap;
  return w + 2 * (s.big ? 22 : s.sm ? 11 : 14) + 2;
}

bool Ui::button(Id id, float x, float y, std::string_view label, const ButtonStyle& s) {
  const Theme& c = *t;
  Rect r{x, y, buttonWidth(label, s), s.big ? 42.f : s.sm ? 30.f : 34.f};
  const float radius = s.big ? 11.f : s.sm ? 8.f : 9.f, a = s.disabled ? .5f : 1.f;
  const bool on = !s.disabled && hot(id);
  if (held(id)) r.y += 1;
  bool hit = touch(id, r, Role::button, s.say.empty() ? label : std::string_view(s.say), s.disabled);
  Color ink = c.text;
  const bool plain = s.disabled && c.contrast;
  if (plain) border(r, c.off, radius);
  else switch (s.look) {
    case Look::primary:
      if (!s.disabled) shadow(r, radius, 4, 14, fade(c.accent, c.dark ? .28f : .22f));
      fill(r, fade(on ? c.accentHover : c.accent, a), radius);
      fill({r.x + 4, r.y, r.w - 8, 1}, fade({1, 1, 1, 1}, (c.dark ? .16f : .25f) * a));
      ink = c.onAccent;
      break;
    case Look::secondary:
      fill(r, fade(on ? c.surface3 : c.surface2, a), radius);
      border(r, fade(c.borderStrong, a), radius);
      break;
    case Look::ghost:
      if (on) fill(r, c.surface2, radius);
      ink = on ? c.text : c.text2;
      break;
    case Look::danger:
      if (on) fill(r, c.dangerSoft, radius);
      border(r, fade(c.danger, .4f * a), radius);
      ink = c.danger;
      break;
  }
  ink = plain ? c.off : fade(ink, a);
  const float gap = s.sm ? 6.f : 7.f, mid = r.y + r.h / 2;
  const Type type{s.big ? 15.f : s.sm ? 12.5f : 13.5f, 600};
  ButtonStyle bare = s;
  bare.width = 0;
  const float w = buttonWidth(label, bare) - 2 * (s.big ? 22 : s.sm ? 11 : 14) - 2;
  float at = r.x + (r.w - w) / 2;
  if (s.busy) {
    spinner(at, mid - 7, 14, ink);
    at += 14 + gap;
  } else if (s.icon != Icon::count) {
    icon(s.icon, at, mid - s.iconSize / 2, s.iconSize, ink);
    at += s.iconSize + (label.empty() ? 0 : gap);
  }
  if (!label.empty()) at += this->label(label, at, mid - type.size * .75f, type, ink) + gap;
  if (s.after != Icon::count) icon(s.after, at, mid - 7, 14, ink);
  focusRing(id, r, radius);
  return hit;
}

bool Ui::iconButton(Id id, Rect r, Icon i, float size, std::string_view name, bool disabled, float radius) {
  bool hit = touch(id, r, Role::button, name, disabled), on = hot(id) && !disabled;
  if (on) fill(r, t->surface2, radius);
  icon(i, r.x + (r.w - size) / 2, r.y + (r.h - size) / 2, size,
      fade(on ? t->text : t->muted, disabled ? .5f : 1));
  focusRing(id, r, radius);
  tip(id, name);
  return hit;
}

bool Ui::toggle(Id id, float x, float y, bool on, std::string_view name, bool disabled) {
  Rect r{x, y, 36, 20};
  bool hit = touch(id, r, Role::toggle, name, disabled, on ? "on" : "off");
  float a = disabled ? .5f : 1;
  fill(r, fade(on ? t->accent : t->surface3, a), 10);
  if (!on) border(r, fade(t->borderStrong, a), 10);
  const Color knob = !t->contrast ? Color{1, 1, 1, 1} : on ? t->onAccent : t->text;
  fill({x + (on ? 18.f : 2.f), y + 2, 16, 16}, fade(knob, a), 8);
  focusRing(id, r, 10);
  return hit;
}

bool Ui::radio(Id id, float x, float y, bool on, std::string_view name, const Type& type) {
  Text& l = text(name, type);
  Rect r{x, y, 24 + l.w, 20.25f};
  bool hit = touch(id, r, Role::check, name, false, on ? "on" : "off");
  const float cx = x + 8, cy = y + 10.1f;
  fill({cx - 8, cy - 8, 16, 16}, t->surface, 8);
  ring(cx, cy, 7.25f, 1.5f, 1, on ? t->accent : hot(id) ? t->text2 : t->n600);
  if (on) fill({cx - 4, cy - 4, 8, 8}, t->accent, 4);
  draw(l, x + 24, y + 10.1f - l.h / 2, t->text2);
  focusRing(id, r.inset(-2), 6);
  return hit;
}

int Ui::tabs(Id id, float x, float y, float width, const std::vector<std::string>& list, int now) {
  float w = 6;
  for (auto& s : list) w += measure(s, {13, 500}) + 26;
  Rect box{x, y, std::max(width, w), 36};
  fill(box, t->surface, 10);
  border(box, t->border, 10);
  float at = x + 4;
  int picked = -1;
  for (int i = 0; i < static_cast<int>(list.size()); i++) {
    Rect r{at, y + 4, measure(list[i], {13, 500}) + 24, 28};
    Id one = hashOn(std::to_string(i), id);
    const bool on = i == now;
    if (touch(one, r, Role::tab, list[i], false, on ? "selected" : "")) picked = i;
    const Color ink = on ? chosen(r, 7) : hot(one) ? t->text : t->muted;
    label(list[i], r.x + 12, r.y + 4.25f, {13, 500}, ink);
    focusRing(one, r, 7);
    at = r.r() + 2;
  }
  return picked;
}

void Ui::spinner(float x, float y, float size, Color c) {
  // Without animations it still shows that something goes on, in eight steps a turn.
  const ULONGLONG now = GetTickCount64();
  const float turn = calm ? static_cast<float>(now / 500 % 8) * 45 : static_cast<float>(now % 1000) * .36f;
  icon(Icon::spinner, x, y, size, c, 1.75f, turn);
  after(calm ? 500 : 33);
}

Color Ui::chosen(Rect r, float radius) {
  fill(r, t->contrast ? t->accent : t->surface3, radius);
  return t->contrast ? t->onAccent : t->text;
}
void Ui::tint(Rect r, Color ground, Color edge, float radius) {
  fill(r, ground, radius);
  if (t->contrast) border(r, edge, radius);
}
void Ui::track(Rect r, float part) {
  tint(r, t->surface3, t->border, r.h / 2);
  if (part > 0) fill({r.x, r.y, std::max(r.h, r.w * std::min(part, 1.f)), r.h}, t->accent, r.h / 2);
}

// ---- scrolling
float Ui::scroll(Id id, Rect view, bool bar, bool stick) {
  auto& s = scrolls_[id];
  s.view = view.both(clipped());
  s.bar = bar;
  s.stick = stick;
  scrollOrder_.push_back(id);
  scrollStack_.push_back(scrollNow_);
  scrollNow_ = id;
  if (!calm && std::fabs(s.to - s.at) > .5f) {
    s.at += (s.to - s.at) * .32f;
    after(0);
  } else s.at = s.to;
  clip(view);
  return std::round(s.at * scale()) / scale();
}

void Ui::scrolled(float height) {
  auto& s = scrolls_[scrollNow_];
  unclip();
  s.content = height;
  float most = std::max(0.f, height - s.view.h), was = s.at;
  if (s.stick && s.stuck) s.at = s.to = most;
  if (s.to > most) s.to = most;
  if (s.at > most) s.at = most;
  if (s.at != was) again();
  if (s.bar && most > 1 && (bar_ || dragBar_ == scrollNow_) && s.view.has(mx, my) | (dragBar_ == scrollNow_)) {
    float len = std::max(28.f, s.view.h * s.view.h / height), y = s.view.y + (s.view.h - len) * s.at / most;
    bool over = mx > s.view.r() - 10;
    fill({s.view.r() - 7, y + 3, 4, len - 6}, over || dragBar_ == scrollNow_ || t->contrast ? t->n600 : t->surface3, 2);
  }
  scrollNow_ = scrollStack_.back();
  scrollStack_.pop_back();
}

float Ui::across(Id id, Rect view) {
  auto& s = scrolls_[id];
  s.view = view.both(clipped());
  s.sideways = true;
  scrollOrder_.push_back(id);
  clip(view);
  s.at += (s.to - s.at) * .32f;
  if (std::fabs(s.to - s.at) > .5f) after(0);
  else s.at = s.to;
  return std::round(s.at * scale()) / scale();
}

void Ui::crossed(float width) {
  auto& s = scrolls_[scrollOrder_.back()];
  unclip();
  s.content = width;
  float most = std::max(0.f, width - s.view.w);
  s.to = std::min(s.to, most);
  s.at = std::min(s.at, most);
  if (most > 1) {
    float len = std::max(28.f, s.view.w * s.view.w / width);
    fill({s.view.x + (s.view.w - len) * s.at / most + 3, s.view.b() - 7, len - 6, 4}, t->contrast ? t->n600
        : t->surface3, 2);
  }
}

// ---- text boxes
size_t Ui::step(IDWriteTextLayout* l, const std::wstring& s, size_t at, int dir, bool word) const {
  if (word) {
    if (dir < 0) {
      while (at && !wordy(s[at - 1])) at--;
      while (at && wordy(s[at - 1])) at--;
    } else {
      while (at < s.size() && wordy(s[at])) at++;
      while (at < s.size() && !wordy(s[at])) at++;
    }
    return at;
  }
  UINT32 n = 0;
  l->GetClusterMetrics(nullptr, 0, &n);
  std::vector<DWRITE_CLUSTER_METRICS> c(n);
  if (n) l->GetClusterMetrics(c.data(), n, &n);  // whole characters: an emoji is one step
  size_t p = 0;
  for (auto& m : c) {
    size_t e = p + m.length;
    if (dir > 0 && at < e) return e;
    if (dir < 0 && at <= e && at > p) return p;
    p = e;
  }
  return dir > 0 ? s.size() : 0;
}

void Ui::change(Field& f, std::wstring text, size_t caret, bool typing) {
  if (!f.secret && (!(typing && f.typing) || f.undo.empty())) {
    f.undo.push_back({f.text, f.caret});
    constexpr size_t kSteps = 200, kLetters = 4'000'000;  // of all steps together
    size_t letters = 0;
    for (const Field::Step& s : f.undo) letters += s.text.size();
    while (f.undo.size() > kSteps || (letters > kLetters && f.undo.size() > 1)) {
      letters -= f.undo.front().text.size();
      f.undo.erase(f.undo.begin());
    }
  }
  f.redo.clear();
  f.typing = typing;
  f.text = std::move(text);
  f.caret = f.anchor = caret;
}

void Ui::editKey(Field& f, const EditStyle& s, IDWriteTextLayout* l, bool& changed) {
  auto from = [&] { return std::min(f.caret, f.anchor); };
  auto to = [&] { return std::max(f.caret, f.anchor); };
  auto put = [&](std::wstring_view w, bool typing) {
    size_t a = from();
    std::wstring n = f.text.substr(0, a) + std::wstring(w) + f.text.substr(to());
    change(f, n, a + w.size(), typing);
    changed = true;
  };
  // Where the words in it begin and end is part of a secret.
  auto along = [&](int dir, bool word) {
    if (word && f.secret) return dir < 0 ? size_t{0} : f.text.size();
    return step(l, f.text, f.caret, dir, word);
  };
  auto pasteIn = [&] {
    std::wstring w = paste ? paste() : L"";
    std::wstring clean;
    for (wchar_t c : w) if (c != L'\r' && (c >= 32 || c == L'\t' || (c == L'\n' && s.many))) clean += c;
    else if (c == L'\n') clean += L' ';
    if (clean.empty()) { if (pasteOther) pasteOther(); } else put(clean, false);
  };
  auto cut = [&](bool remove) {
    if (from() == to() || f.secret) return;
    if (copy) copy(f.text.substr(from(), to() - from()));
    if (remove) put(L"", false);
  };
  auto vertical = [&](int dir) {
    DWRITE_HIT_TEST_METRICS m;
    float x, y;
    l->HitTestTextPosition(static_cast<UINT32>(f.caret), FALSE, &x, &y, &m);
    BOOL trail, in;
    float ny = y + m.height / 2 + dir * m.height;
    if (ny < 0) return size_t{0};
    DWRITE_TEXT_METRICS tm;
    l->GetMetrics(&tm);
    if (ny > tm.height) return f.text.size();
    l->HitTestPoint(x, ny, &trail, &in, &m);
    return size_t{m.textPosition}
    +(trail ? m.length : 0);
  };
  auto lineEnd = [&](int dir) {
    size_t p = f.caret;
    if (dir < 0) { while (p && f.text[p - 1] != L'\n') p--;
        } else while (p < f.text.size() && f.text[p] != L'\n') p++;
    return p;
  };
  if (context == focus_ && menu) switch (menu({"Cut", "Copy", "Paste", "Select all"})) {
    case 0:
      cut(true);
      break;
    case 1:
      cut(false);
      break;
    case 2:
      pasteIn();
      break;
    case 3:
      f.anchor = 0;
      f.caret = f.text.size();
      break;
    default:
      break;
  }
  for (auto k = keys_.begin(); k != keys_.end();) {
    bool used = true;
    auto go = [&](size_t p) {
      f.caret = std::min(p, f.text.size());
      if (!k->shift) f.anchor = f.caret;
      f.typing = false;
    };
    if (k->alt) {
      ++k;
      continue;
    }
    switch (k->vk) {
      case VK_LEFT:
        go(!k->shift && f.caret != f.anchor && !k->ctrl ? from() : along(-1, k->ctrl));
        break;
      case VK_RIGHT:
        go(!k->shift && f.caret != f.anchor && !k->ctrl ? to() : along(1, k->ctrl));
        break;
      case VK_UP:
        if (s.many) go(vertical(-1));
        else used = false;
        break;
      case VK_DOWN:
        if (s.many) go(vertical(1));
        else used = false;
        break;
      case VK_HOME:
        go(k->ctrl || !s.many ? 0 : lineEnd(-1));
        break;
      case VK_END:
        go(k->ctrl || !s.many ? f.text.size() : lineEnd(1));
        break;
      case VK_BACK:
        if (from() == to()) {
          if (!f.caret) break;
          const size_t p = along(-1, k->ctrl);
          // An emoji goes as a whole, a letter with marks one mark at a time, as everywhere in Windows.
          const std::wstring_view last = std::wstring_view(f.text).substr(p, f.caret - p);
          const bool whole = k->ctrl || std::any_of(last.begin(), last.end(), [](wchar_t c) {
            return IS_HIGH_SURROGATE(c) || IS_LOW_SURROGATE(c) || c == 0x200D || c == 0xFE0F;
          });
          f.anchor = whole ? p : f.caret - 1;
        }
        put(L"", true);
        break;
      case VK_DELETE:
        if (from() == to()) {
          if (f.caret >= f.text.size()) break;
          f.anchor = along(1, k->ctrl);
        } else if (k->shift) {
          cut(true);
          break;
        }
        put(L"", true);
        break;
      case VK_INSERT:
        if (k->shift) pasteIn();
        else if (k->ctrl) cut(false);
        else used = false;
        break;
      case VK_RETURN:
        if (s.many && k->shift) put(L"\n", true);
        else if (!k->ctrl) entered_ = focus_;
        else used = false;
        break;
      case 'A':
        if (k->ctrl) {
          f.anchor = 0;
          f.caret = f.text.size();
        } else used = false;
        break;
      case 'C':
        if (k->ctrl) cut(false);
        else used = false;
        break;
      case 'X':
        if (k->ctrl) cut(true);
        else used = false;
        break;
      case 'V':
        if (k->ctrl) pasteIn();
        else used = false;
        break;
      case 'Z':
      case 'Y':
        if (k->ctrl) {
          auto& a = k->vk == 'Z' && !k->shift ? f.undo : f.redo, &b = &a == &f.undo ? f.redo : f.undo;
          if (!a.empty()) {
            b.push_back({f.text, f.caret});
            f.text = a.back().text;
            f.caret = f.anchor = std::min(a.back().caret, f.text.size());
            a.pop_back();
            f.typing = false;
            changed = true;
          }
        } else used = false;
        break;
      default:
        used = false;
    }
    if (used) {
      k = keys_.erase(k);
      blink_ = GetTickCount64();
    } else++k;
  }
  if (!chars_.empty()) {
    put(chars_, true);
    chars_.clear();
    blink_ = GetTickCount64();
  }
}

float Ui::editHeight(Field& f, float width, const EditStyle& s, float least, float most) {
  return std::clamp(text(utf8(f.text) + (f.text.empty() || f.text.back() == L'\n' ? " " : ""), {s.size}, width
      -2 * s.padX).h
      +2 * s.padY, least, most);
}

bool Ui::edit(Id id, Rect r, Field& f, const EditStyle& s, std::string_view name) {
  const Theme& c = *t;
  bool changed = false;
  const auto shown = [&] {
    if (!f.secret) return utf8(f.text);
    std::string dots;
    for (size_t i = 0; i < f.text.size(); i++) dots += "\u2022";
    return dots;
  };
  touch(id, r, Role::edit, name, s.disabled, shown());
  const bool on = focused(id) && !s.disabled && layer_ == top_;
  if (ask_.id == id && !s.disabled) {  // a screen reader or a dictation program typed or marked
    if (ask_.what == Ask::set) {
      change(f, ask_.text, ask_.text.size(), false);
      changed = true;
    }
    if (ask_.what == Ask::select) {
      f.anchor = ask_.from;
      f.caret = ask_.to;
    }
    ask_ = {};
  }
  f.caret = std::min(f.caret, f.text.size());
  f.anchor = std::min(f.anchor, f.text.size());
  const size_t mine = items.size() - 1;
  items.back().caret = f.caret;
  items.back().anchor = f.anchor;
  items.back().value = shown();
  items.back().secret = f.secret;
  if (!s.plain) {
    if (on) fill(r.inset(-3), c.accentSofter, s.radius + 3);
    fill(r, c.surface, s.radius);
    border(r, s.invalid ? c.danger : on ? c.borderFocus : hot(id) ? c.n600 : c.borderStrong, s.radius);
  }
  Rect in{r.x + s.padX + s.left, r.y + s.padY, r.w - 2 * s.padX - s.left, r.h - 2 * s.padY};
  const Type type{s.size};
  const float wrap = s.many ? in.w : kAnyWidth;
  const float line = s.size * 1.5f;
  if (!s.many) {
    in.y = r.y + (r.h - line) / 2;
    in.h = line;
  }
  auto lay = [&]()->Text & { return text(shown(), type, wrap); };
  Text* l = &lay();
  auto hit = [&] {
    BOOL trail, inside;
    DWRITE_HIT_TEST_METRICS m;
    l->layout->HitTestPoint(mx - in.x + f.sx, my - in.y + f.sy, &trail, &inside, &m);
    return std::min(size_t{m.textPosition}
    +(trail ? m.length : 0), f.text.size());
  };
  if (l->layout && held_ == id) {  // mouse: place the caret, mark, a word, everything
    size_t p = hit();
    f.typing = false;
    if (pressed_ && clicks_ == 2 && !f.secret) {
      f.anchor = p;
      while (f.anchor && wordy(f.text[f.anchor - 1])) f.anchor--;
      f.caret = p;
      while (f.caret < f.text.size() && wordy(f.text[f.caret])) f.caret++;
    } else if (pressed_ && clicks_ >= 2) {
      f.anchor = 0;
      f.caret = f.text.size();
    } else if (pressed_) {
      f.caret = p;
      if (!shift_) f.anchor = p;
    } else if (clicks_ == 1) f.caret = p;
  }
  if (on && l->layout) {
    editKey(f, s, l->layout.Get(), changed);
    if (changed) l = &lay();
  }
  if (l->layout) {
    DWRITE_HIT_TEST_METRICS m;
    float cx = 0, cy = 0;
    l->layout->HitTestTextPosition(static_cast<UINT32>(f.caret), FALSE, &cx, &cy, &m);
    if (m.height <= 0) m.height = line;
    if (on) {
      if (s.many) {
        if (cy - f.sy < 0) f.sy = cy;
        if (cy + m.height - f.sy > in.h) f.sy = cy + m.height - in.h;
      } else {
        if (cx - f.sx < 0) f.sx = cx;
        if (cx + 1 - f.sx > in.w) f.sx = cx + 1 - in.w;
      }
    }
    f.sy = std::clamp(f.sy, 0.f, std::max(0.f, l->h - in.h));
    if (!s.many) f.sx = std::clamp(f.sx, 0.f, std::max(0.f, l->w + 2 - in.w));
    clip({in.x - 1, in.y, in.w + 2, in.h});
    if (on && f.caret != f.anchor) {
      DWRITE_HIT_TEST_METRICS sel[64];
      UINT32 n = 0;
      size_t a = std::min(f.caret, f.anchor), b = std::max(f.caret, f.anchor);
      if (SUCCEEDED(l->layout->HitTestTextRange(static_cast<UINT32>(a), static_cast<UINT32>(b - a), in.x
          -f.sx, in.y - f.sy, sel, 64, &n)))
        for (UINT32 i = 0; i < n; i++)
          fill({sel[i].left, sel[i].top, std::max(sel[i].width, 4.f), sel[i].height}, fade(c.accent, .35f));
    }
    if (Item* me = f.text.empty() ? nullptr : &items[mine]) {
      me->letters = l->layout;
      me->lettersX = in.x - f.sx;
      me->lettersY = in.y - f.sy;
    }
    if (f.text.empty()) label(s.hint, in.x, in.y, type, fade(c.text, .45f), in.w);
    else draw(*l, in.x - f.sx, in.y - f.sy, fade(c.text, s.disabled ? .5f : 1));
    if (on && f.caret == f.anchor) {
      ULONGLONG age = GetTickCount64() - blink_;
      if (age / 530 % 2 == 0)
        fill({in.x - f.sx + cx, in.y - f.sy + cy + line * .12f, 1, line * .76f}, c.text);
      after(static_cast<int>(530 - age % 530));
    }
    if (on) {
      float k = scale();
      caretPx_ = {static_cast<LONG>((in.x - f.sx + cx) * k), static_cast<LONG>((in.y - f.sy + cy) * k),
          static_cast<LONG>((in.x - f.sx + cx + 1) * k), static_cast<LONG>((in.y - f.sy + cy + line) * k)};
    }
    unclip();
  }
  return changed;
}

// ---- text to read, mark and copy
void Ui::copyable(Id id, Text& l, float x, float y, Color c) {
  touch(id, {x, y, std::max(l.w, 1.f), l.h}, Role::text, utf8(l.text), false, {}, false);
  items.back().letters = l.layout;
  items.back().lettersX = x;
  items.back().lettersY = y;
  Rect part = Rect{x, y, l.w, l.h}
  .both(clipped());
  const bool over = part.has(mx, my) && layer_ == top_;
  if (l.layout) {
    auto hit = [&] {
      BOOL trail, inside;
      DWRITE_HIT_TEST_METRICS m;
      l.layout->HitTestPoint(mx - x, my - y, &trail, &inside, &m);
      return std::min(size_t{m.textPosition}
      +(trail ? m.length : 0), l.text.size());
    };
    if (pressed_ && over && !held_) {
      marked_ = id;
      markA_ = markB_ = hit();
      if (clicks_ == 2) {
        while (markA_ && wordy(l.text[markA_ - 1])) markA_--;
        while (markB_ < l.text.size() && wordy(l.text[markB_])) markB_++;
      } else if (clicks_ >= 3) {
        markA_ = 0;
        markB_ = l.text.size();
      }
    } else if (marked_ == id && !pressed_ && down(VK_LBUTTON) && clicks_ == 1 && !dragBar_) {
      markB_ = hit();
      after(30);
    }
    if (marked_ == id) {
      size_t a = std::min(markA_, markB_), b = std::min(std::max(markA_, markB_), l.text.size());
      if (b > a) {
        DWRITE_HIT_TEST_METRICS sel[128];
        UINT32 n = 0;
        if (SUCCEEDED(l.layout->HitTestTextRange(static_cast<UINT32>(a), static_cast<UINT32>(b - a), x, y,
            sel, 128, &n)))
          for (UINT32 i = 0; i < n; i++)
            fill({sel[i].left, sel[i].top, std::max(sel[i].width, 4.f), sel[i].height}, fade(t->accent, .35f));
        if (!focus_ && shortcut('C', true) && copy) copy(l.text.substr(a, b - a));
      }
      if (!focus_ && shortcut('A', true)) {
        markA_ = 0;
        markB_ = l.text.size();
      }
    }
  }
  draw(l, x, y, c);
}

// ---- lists that open
int Ui::select(Id id, Rect r, const std::vector<std::string>& list, int now, std::string_view name,
    bool disabled, bool plain, Icon ic) {
  const Theme& c = *t;
  const std::string shown = now >= 0 && now < static_cast<int>(list.size()) ? list[now] : std::string();
  bool hit = touch(id, r, Role::list, name, disabled, shown);
  const bool open = popup_.owner == id;
  if (!plain && (open || focused(id))) fill(r.inset(-3), c.accentSofter, 12);
  fill(r, c.surface, 9);
  border(r, open || (focused(id) && !plain) ? c.borderFocus : hot(id) && !plain ? c.n600 : c.borderStrong, 9);
  float x = r.x + 16, a = disabled ? .5f : 1;
  if (ic != Icon::count) {
    icon(ic, r.x + 11, r.y + r.h / 2 - 7, 14, c.subtle);
    x = r.x + 41;
  }
  label(shown, x, r.y + r.h / 2 - 10.1f, {13.5f}, fade(plain ? c.text2 : c.text, a), r.r() - x - 28);
  icon(Icon::chevronDown, r.r() - 21, r.y + r.h / 2 - 8, 16, fade(c.text, a), 1.75f);
  if (plain) focusRing(id, r, 9);
  int picked = open ? popup_.picked : -1;
  if (picked >= 0) {
    popup_ = {};
    again();
    return picked;
  }
  if (hit || (focused(id) && (shortcut(VK_DOWN, false) || shortcut(VK_UP, false)))) {
    if (open) popup_ = {};
    else popup_ = {id, r, list, now, std::max(0, now), -1, 0};
    again();
  }
  return -1;
}

void Ui::drawPopup() {
  const Theme& c = *t;
  auto& p = popup_;
  layer(layerSeen_ + 1);
  const float row = 32;
  const int n = static_cast<int>(p.items.size());
  float w = p.at.w;
  for (auto& i : p.items) w = std::max(w, measure(i, {13.5f}) + 48);
  float full = n * row + 10, below = height() - p.at.b() - 12, above = p.at.y - 12,
      h = std::min(full, std::max(below, above));
  const bool under = full <= below || below >= above;
  Rect r{std::min(p.at.x, width() - w - 8), under ? p.at.b() + 4 : p.at.y - 4 - h, w, h};
  shadow(r, 12, 8, 24, {0, 0, 0, c.dark ? .5f : .16f});
  fill(r, c.overlay, 12);
  border(r, c.borderStrong, 12);
  const Id me = hash("popup", static_cast<long long>(p.owner));
  float top = scroll(me, r.inset(1, 5));
  for (int i = 0; i < n; i++) {
    Rect q{r.x + 5, r.y + 5 + i * row - top, r.w - 10, row};
    if (p.heading(i)) {
      label(p.items[i].substr(1), q.x + 11, q.y + 8, {12, 600}, c.subtle, q.w - 22);
      continue;
    }
    Id id = hash("popup", i);
    bool hit = touch(id, q, Role::item, p.items[i], false, i == p.now ? "selected" : "", false);
    if (hot(id)) p.over = i;
    if (i == p.over) fill(q, c.surface2, 7);
    label(p.items[i], q.x + 11, q.y + 6, {13.5f, i == p.now ? 600 : 400}, c.text, q.w - 34);
    if (i == p.now) icon(Icon::checkmark, q.r() - 22, q.y + 9, 14, c.accentText, 2.5f);
    if (hit) {
      p.picked = i;
      again();
    }
  }
  scrolled(n * row);
}

void Ui::tip(Id id, std::string_view s) {
  if (hot(id) && !held_) {
    tipFor_ = id;
    tipSay_ = s;
    for (auto& i : items) if (i.id == id) tipRect_ = i.rect;
  }
}

void Ui::drawTip() {
  if (!tipFor_ || tipFor_ != hot_ || popup_.owner) return;
  LONGLONG age = static_cast<LONGLONG>(GetTickCount64() - hotSince_);
  if (age < 0) return;
  if (age < 500) {
    after(static_cast<int>(505 - age));
    return;
  }
  Text& l = text(tipSay_, {12.5f, 500}, 340);
  Rect r{std::clamp(tipRect_.x + tipRect_.w / 2 - l.w / 2 - 9, 6.f, std::max(6.f, width() - l.w - 24)),
      tipRect_.y - l.h - 18, l.w + 18, l.h + 10};
  if (r.y < 4) r.y = tipRect_.b() + 8;
  shadow(r, 7, 4, 14, {0, 0, 0, t->dark ? .4f : .14f});
  fill(r, t->overlay, 7);
  border(r, t->borderStrong, 7);
  draw(l, r.x + 9, r.y + 5, t->text);
}

}  // namespace ui
