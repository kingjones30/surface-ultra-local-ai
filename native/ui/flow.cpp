#include "flow.h"

#include <algorithm>
#include <cmath>

namespace ui {

Color ink(const Theme& t, Tone tone) {
  switch (tone) {
    case Tone::plain: return t.text;
    case Tone::soft: return t.text2;
    case Tone::muted: return t.muted;
    case Tone::subtle: return t.subtle;
    case Tone::ok: return t.ok;
    case Tone::warn: return t.warn;
    case Tone::danger: return t.danger;
    case Tone::info: return t.info;
    case Tone::accent: return t.accentText;
  }
  return t.text;
}
Color ground(const Theme& t, Tone tone) {
  switch (tone) {
    case Tone::ok: return t.okSoft;
    case Tone::warn: return t.warnSoft;
    case Tone::danger: return t.dangerSoft;
    case Tone::info: return t.infoSoft;
    case Tone::accent: return t.accentSoft;
    default: return t.surface2;
  }
}

static Type typeOf(const TextStyle& s) { return {s.size, s.weight, s.mono ? Face::mono : Face::body, s.size * 1.6f}; }

// ---- one below the other

float Flow::bottom() {
  endRow(0);
  return y;
}
void Flow::endRow(float below) {
  if (!row_) return;
  u.remember(u.memory(rowId_), rowH_);
  if (middle) u.remember(u.memory(hash("flow-wide", rowId_)), rowX_ - 8);
  y += rowH_ + below;
  tail_ = below;
  row_ = false;
  rowX_ = rowH_ = 0;
}
void Flow::gap(float h) {
  endRow(0);
  y += h;
  tail_ += h;
}
void Flow::heading(std::string_view s, float size, float below, Icon mark) {
  endRow();
  const float in = mark == Icon::count ? 0 : size + 10;
  Text& t = u.text(s, {size, 600, Face::body, size * 1.5f, -.1f}, w - in);
  if (in > 0) u.icon(mark, x, y + size * .2f, size * 1.1f, u.t->text, 2);
  u.draw(t, x + in, y, u.t->text);
  u.heading({x + in, y, t.w, t.h}, s);
  y += t.h + below;
  tail_ = below;
}
void Flow::caps(std::string_view s, float above) {
  endRow();
  y += above;
  std::string big(s);
  for (char& c : big) {
    if (c >= 'a' && c <= 'z') c -= 32;
  }
  u.label(big, x, y, {12, 600, Face::body, 18, .6f}, u.t->subtle, w);
  u.heading({x, y, w, 18}, s);
  y += 26;
}
void Flow::text(std::string_view s, const TextStyle& style) {
  endRow();
  Text& t = u.text(s, typeOf(style), middle ? std::min(w, 620.f) : w, style.lines);
  const float at = middle ? x + (w - t.w) / 2 : x;
  if (style.copyable) {
    u.copyable(hash("copy", static_cast<long long>(hash(s))), t, at, y, ink(*u.t, style.tone));
  } else {
    u.draw(t, at, y, ink(*u.t, style.tone));
  }
  y += t.h + style.below;
  tail_ = style.below;
}
void Flow::line(float around) {
  endRow(0);
  u.fill({x, y + around, w, 1}, u.t->border);
  y += 2 * around + 1;
}
void Flow::entry(Id id, Icon mark, Tone tone, std::string_view title, std::string_view detail,
                 const std::function<void(Rect)>& right, float rightWidth) {
  endRow();
  const Theme& c = *u.t;
  const float left = mark == Icon::count ? 16.f : 58.f, room = w - left - 16 - (right ? rightWidth + 14 : 0);
  Text& a = u.text(title, {14, 600, Face::body, 21}, room);
  Text* b = detail.empty() ? nullptr : &u.text(detail, {13, 400, Face::body, 20}, room);
  const float inner = a.h + (b ? 2 + b->h : 0), h = std::max(std::max(28.f, inner), right ? 34.f : 0.f) + 28;
  const Rect box{x, y, w, h};
  u.shadow(box, 12, 1, 2, {0, 0, 0, c.dark ? .35f : .06f});
  u.fill(box, c.surface, 12);
  u.border(box, c.border, 12);
  if (mark != Icon::count) {
    u.tint({x + 16, y + h / 2 - 14, 28, 28}, ground(c, tone), ink(c, tone), 14);
    u.icon(mark, x + 22, y + h / 2 - 8, 16, ink(c, tone), 2.25f);
  }
  const float top = y + (h - inner) / 2;
  u.draw(a, x + left, top, c.text);
  if (b) u.draw(*b, x + left, top + a.h + 2, c.muted);
  u.touch(id, box, Role::text, std::string(title) + ": " + std::string(detail), false, {}, false);
  if (right) right({x + w - 16 - rightWidth, y + h / 2 - 17, rightWidth, 34});
  y += h + 8;
  tail_ = 8;
}
void Flow::progress(double percent, std::string_view name, std::string_view detail) {
  endRow();
  const Theme& c = *u.t;
  const float part = static_cast<float>(std::clamp(percent, 0., 100.) / 100);
  if (!detail.empty()) {
    u.label(detail, x, y, {12.5f, 400, Face::body, 20}, c.muted, percent < 0 ? w : w - 50);
    if (percent >= 0) {
      Text& t = u.text(std::to_string(static_cast<int>(percent)) + "%", {12.5f, 600, Face::body, 20, 0, true});
      u.draw(t, x + w - t.w, y, c.text2);
    }
    y += 26;
  }
  const Rect bar{x, y, w, 6};
  u.track(bar, percent >= 0 ? part : 0);
  if (percent < 0) {  // a light that moves along, until the size is known
    const float at = u.calm ? (w - 120) / 2 : static_cast<float>(GetTickCount64() % 1600) / 1600 * (w + 120) - 120;
    u.clip(bar);
    u.fill({x + at, y, 120, 6}, c.accent, 3);
    u.unclip();
    if (!u.calm) u.after(30);
  }
  u.touch(hash("progress", name), bar, Role::progress, name, false,
          percent < 0 ? std::string() : std::to_string(static_cast<int>(percent)) + "%", false);
  y += 6 + 16;
  tail_ = 16;
}
void Flow::notice(Tone tone, Icon i, std::string_view s) {
  endRow();
  Text& t = u.text(s, {13.5f, 500, Face::body, 21}, w - 28 - 26);
  const Rect box{x, y, w, t.h + 24};
  u.tint(box, ground(*u.t, tone), ink(*u.t, tone), 9);
  u.icon(i, x + 14, y + 12 + 2.5f, 16, ink(*u.t, tone), 2);
  u.draw(t, x + 14 + 26, y + 12, ink(*u.t, tone));
  y += box.h + 12;
  tail_ = 12;
}
void Flow::empty(std::string_view title, std::string_view s, const std::function<void(Flow&)>& action) {
  endRow();
  Text& a = u.text(title, {16, 600, Face::body, 24, -.1f}, w - 26);
  Text& b = u.text(s, {14, 400, Face::body, 22.4f}, std::min(w - 26, 560.f));
  const float h = 40 + a.h + 6 + b.h + (action ? 12 + 34 : 0) + 40;
  u.border({x, y, w, h}, u.t->borderStrong, 12);
  u.draw(a, x + (w - a.w) / 2, y + 40, u.t->text);
  u.heading({x + (w - a.w) / 2, y + 40, a.w, a.h}, title);
  u.draw(b, x + (w - b.w) / 2, y + 40 + a.h + 6, u.t->muted);
  if (action) {
    float& width = u.memory(hash("empty-action", title));
    Flow f(u, x + (w - width) / 2, y + 40 + a.h + 6 + b.h + 12, w);
    action(f);
    u.remember(width, f.rowX_ > 0 ? f.rowX_ - 8 : 0);
  }
  y += h + 16;
  tail_ = 16;
}

// ---- beside each other

Rect Flow::place(float width, float height) {
  if (row_ && rowX_ + width > w + .5f) endRow(8);
  if (!row_) rowId_ = hash("flow-row", u.rows++);
  row_ = true;
  // Everything in a row stands on its middle. How tall the row gets is known from the last picture.
  const float at = rowX_, tall = std::max(u.memory(rowId_), std::max(rowH_, height));
  rowX_ += width + 8;
  rowH_ = std::max(rowH_, height);
  // How wide it gets too, when it stands in the middle.
  const float in = middle ? std::max(0.f, w - std::max(u.memory(hash("flow-wide", rowId_)), rowX_ - 8)) / 2 : 0;
  return {x + in + at, y + (tall - height) / 2, width, height};
}
void Flow::right(float width) {
  if (!row_) return;
  rowX_ = std::max(rowX_, w - width);
}
bool Flow::button(Id id, std::string_view label, const ButtonStyle& s) {
  const Rect r = place(u.buttonWidth(label, s), s.big ? 42.f : s.sm ? 30.f : 34.f);
  return u.button(id, r.x, r.y, label, s);
}
void Flow::chip(std::string_view s, Tone tone, Icon i) {
  const Theme& c = *u.t;
  Text& t = u.text(s, {12, 500, Face::body, 18}, w - 22 - (i == Icon::count ? 0 : 18), 1);
  const float in = i == Icon::count ? 0.f : 18.f;
  const Rect r = place(t.w + in + 22, 26);
  u.tint(r, ground(c, tone), ink(c, tone), 13);
  if (tone == Tone::plain || tone == Tone::muted || tone == Tone::soft) u.border(r, c.border, 13);
  const Color k = tone == Tone::plain ? c.text2 : ink(c, tone);
  if (i != Icon::count) u.icon(i, r.x + 10, r.y + 7, 12, k, 2);
  u.draw(t, r.x + 11 + in, r.y + 4, k);
}
void Flow::words(std::string_view s, const TextStyle& style) {
  Text& t = u.text(s, typeOf(style), w, style.lines);
  const Rect r = place(t.w, t.h);
  u.draw(t, r.x, r.y, ink(*u.t, style.tone));
}
// Where the letters of its first line stand, from the top.
static float baseline(const Text& t) {
  DWRITE_LINE_METRICS line{};
  UINT32 n = 0;
  if (t.layout) t.layout->GetLineMetrics(&line, 1, &n);  // too small for all lines: the first one is there anyway
  return line.baseline;
}
void Flow::figure(std::string_view value, std::string_view unit, float size) {
  Text& a = u.text(value, {size, 600, Face::display, size * 1.25f, -.02f * size, true}, w);
  Text& b = u.text(unit, {std::max(13.f, size * .4f), 500, Face::body}, w);
  const float between = unit.empty() ? 0.f : 6.f;
  const Rect r = place(a.w + between + (unit.empty() ? 0 : b.w), a.h);
  u.draw(a, r.x, r.y, u.t->text);
  if (!unit.empty()) u.draw(b, r.x + a.w + between, r.y + baseline(a) - baseline(b), u.t->muted);
}
void Flow::amount(std::string_view s, float size) {
  const size_t space = s.rfind(' ');
  if (space == s.npos) return figure(s, {}, size);
  figure(s.substr(0, space), s.substr(space + 1), size);
}
void Flow::title(std::string_view s, float size) {
  Text& t = u.text(s, {size, 600, Face::body, size * 1.5f, -.1f}, w);
  const Rect r = place(t.w, t.h);
  u.draw(t, r.x, r.y, u.t->text);
  u.heading(r, s);
}
void Flow::icon(Icon i, Tone tone, float size) {
  const Rect r = place(size, std::max(size, size < 18 ? 20.25f : 22.5f));  // as high as the words beside it
  u.icon(i, r.x, r.y + (r.h - size) / 2, size, ink(*u.t, tone), 2);
}
void Flow::spinner(float size) {
  const Rect r = place(size, std::max(size, 20.25f));
  u.spinner(r.x, r.y + (r.h - size) / 2, size, u.t->muted);
}
int Flow::tabs(Id id, const std::vector<std::string>& list, int now) {
  float width = 8;
  for (const std::string& s : list) width += u.measure(s, {13, 500}) + 26;
  const Rect r = place(width, 36);
  return u.tabs(id, r.x, r.y, 0, list, now);
}

int Flow::select(Id id, float width, const std::vector<std::string>& items, int now, std::string_view name,
    bool disabled) {
  return u.select(id, place(std::min(width, w), 34), items, now, name, disabled);
}
bool Flow::edit(Id id, float width, Field& f, const EditStyle& s, std::string_view name) {
  return u.edit(id, place(std::min(width, w), 34), f, s, name);
}
bool Flow::check(Id id, bool on, std::string_view label, bool disabled) {
  const Theme& c = *u.t;
  Text& t = u.text(label, {13.5f, 500, Face::body, 21}, w - 26);
  const Rect r = place(26 + t.w, std::max(24.f, t.h));
  const bool hit = u.touch(id, r, Role::check, label, disabled, on ? "on" : "off");
  const float a = disabled ? .5f : 1.f;
  const Rect box{r.x, r.y + r.h / 2 - 9, 18, 18};
  u.fill(box, fade(on ? c.accent : c.surface, a), 5);
  if (!on) u.border(box, fade(u.hot(id) ? c.n500 : c.borderStrong, a), 5, 1.5f);
  if (on) u.icon(Icon::checkmark, box.x + 3, box.y + 3, 12, c.onAccent, 3);
  u.draw(t, r.x + 26, r.y + (r.h - t.h) / 2, fade(c.text2, a));
  u.focusRing(id, box, 5);
  return hit;
}

// ---- forms

static constexpr Type kName{13.5f, 500, Face::body, 20.25f};

bool Flow::field(Id id, const char* name, Field& f, const EditStyle& s, float most) {
  endRow();
  u.label(name, x, y, kName, u.t->text2, w);
  y += 27.25f;
  const float width = std::min(w, most), height = s.many ? u.editHeight(f, width, s, 80, 320) : 38.25f;
  const bool changed = u.edit(id, {x, y, width, height}, f, s, name);
  y += height + 16;
  tail_ = 16;
  return changed;
}
int Flow::choice(Id id, const char* name, const std::vector<std::string>& items, int now, bool disabled, float most) {
  endRow();
  u.label(name, x, y, kName, u.t->text2, w);
  y += 27.25f;
  const int picked = u.select(id, {x, y, std::min(w, most), 38}, items, now, name, disabled);
  y += 54;
  tail_ = 16;
  return picked;
}
int Flow::segmented(Id id, const char* name, const std::vector<std::string>& items, int now) {
  endRow();
  u.label(name, x, y, kName, u.t->text2, w);
  y += 27.25f;
  const int picked = u.tabs(id, x, y, 0, items, now);
  y += 52;
  tail_ = 16;
  return picked;
}
bool Flow::toggle(Id id, const char* name, std::string_view note, bool on, bool disabled) {
  endRow();
  Text& a = u.text(name, kName, w - 52);
  u.draw(a, x, y, u.t->text2);
  const bool hit = u.toggle(id, x + w - 36, y + a.h / 2 - 10, on, name, disabled);
  y += a.h + 4;
  if (!note.empty()) {
    Text& b = u.text(note, {12.5f, 400, Face::body, 20}, w - 52);
    u.draw(b, x, y, u.t->muted);
    y += b.h;
  }
  y += 14;
  tail_ = 14;
  return hit;
}

// ---- boxes

static void box(Ui& u, Rect r, float radius, Tone tone) {
  const Theme& c = *u.t;
  if (tone != Tone::plain) {
    u.tint(r, ground(c, tone), ink(c, tone), radius);
    return;
  }
  u.shadow(r, radius, 1, 2, {0, 0, 0, c.dark ? .35f : .06f});
  u.fill(r, c.surface, radius);
  u.border(r, c.border, radius);
}

void Flow::card(Id id, const std::function<void(Flow&)>& body, const CardStyle& style) {
  endRow();
  float& height = u.memory(id);
  if (!style.plain && height > 0) box(u, {x, y, w, height}, style.radius, style.tone);
  const float pad = style.plain ? 0 : style.pad;
  Flow f(u, x + pad, y + pad, w - 2 * pad);
  body(f);
  // Without the distance to a next thing, which is not there.
  const float end = std::max(f.bottom() - f.tail_, y + pad);
  u.remember(height, end + pad - y);
  y += height + style.below;
  tail_ = style.below;
}
void Flow::grid(Id id, int count, const std::function<void(int, Flow&)>& cell, const GridStyle& style) {
  endRow();
  if (count <= 0) return;
  const int fit = std::max(1, static_cast<int>((w + style.gap) / (std::min(style.least, w) + style.gap)));
  int columns = style.columns
      ? std::min(style.columns, std::max(1, static_cast<int>((w + style.gap) / (150 + style.gap)))) : fit;
  // A handful of boxes fills the width: four are two rows of two, and the last two of five share a row.
  const bool few = !style.columns && !style.plain && count <= 6;
  if (few && count > columns && columns > 2 && count % columns && count % (columns - 1) == 0) columns--;
  if (few) columns = std::min(columns, count);
  if (style.plain && !style.columns) columns = std::min(columns, std::max(count, 2));
  const float pad = style.plain ? 0 : style.pad;
  for (int from = 0; from < count; from += columns) {
    const int to = std::min(from + columns, count);
    const int across = few ? to - from : columns;
    const float width = (w - (across - 1) * style.gap) / across;
    float tall = 0;
    for (int i = from; i < to; i++) tall = std::max(tall, u.memory(hashOn("cell", id + i)));
    for (int i = from; i < to; i++) {
      const float left = x + (i - from) * (width + style.gap);
      if (!style.plain && tall > 0) box(u, {left, y, width, tall}, 12, Tone::plain);
      if (style.edge && tall > 0) {
        if (const Tone tone = style.edge(i); tone != Tone::muted) u.border({left, y, width, tall},
            fade(ink(*u.t, tone), .45f), 12);
      }
      Flow f(u, left + pad, y + pad, width - 2 * pad);
      cell(i, f);
      const float end = f.bottom() - f.tail_;
      u.remember(u.memory(hashOn("cell", id + i)), end + pad - y);
    }
    y += tall + style.gap;
  }
  y += style.below - style.gap;
  tail_ = style.below;
}
int Flow::foot(const std::vector<FootButton>& buttons) {
  endRow(0);
  y += 24;
  float all = -8;
  for (const FootButton& b : buttons) all += u.buttonWidth(b.label, b.style) + 8;
  float at = x + std::max(0.f, w - all);
  int hit = -1;
  for (size_t i = 0; i < buttons.size(); i++) {
    const FootButton& b = buttons[i];
    if (u.button(b.id, at, y, b.label, b.style)) hit = static_cast<int>(i);
    at += u.buttonWidth(b.label, b.style) + 8;
  }
  y += 34;
  return hit;
}

}  // namespace ui
