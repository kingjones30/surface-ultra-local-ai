// The line of numbers under the conversation: how fast the last reply was written, how many tokens it took,
// how much of the prompt the router reused, how many drafts held. Long lines wrap into more rows instead of
// into each other, so the line stays readable in a narrow window too.
#include "chat.h"
#include <algorithm>

namespace app {
namespace {
namespace text = copy::chat;

constexpr float kCellGap = 18;
constexpr float kRowGap = 6;

struct Cell {
  const char* label;
  std::string value;
  bool cache = false;
};
}  // namespace

Timings ChatPage::hudTimings() const {
  if (talk_)
    return live_;
  Timings tm;
  for (const Message& m : now_.messages) {
    if (!m.user)
      tm = m.timings;
  }
  return tm;
}

namespace {
std::vector<Cell> hudCells(const Hud& h) {
  std::vector<Cell> cells;
  if (h.empty) return cells;  // nothing was measured yet
  cells.push_back({text::hudGen, h.generation});
  cells.push_back({text::hudPrompt, h.prompt});
  cells.push_back({text::hudTokens, h.tokens});
  if (!h.cache.empty())
    cells.push_back({text::hudCache, h.cache, true});
  if (!h.drafts.empty())
    cells.push_back({text::hudDraft, h.drafts});
  return cells;
}

}  // namespace

float ChatPage::numbers(float x, float y, float w, bool draw) {
  auto& c = *u.t;
  float atX = 0, atY = 0, rowH = 0;
  for (const Cell& cell : hudCells(hudText(hudTimings()))) {
    const bool quiet = cell.value.empty();
    ui::Text& label = quiet ? u.text(cell.label, {12}, w) : u.text(cell.label, {13});
    ui::Text* value = quiet ? nullptr : &u.text(cell.value, {13, 700});
    const float wide = label.w + (value ? 3.6f + value->w : 0);
    if (atX > 0 && atX + wide > w) {
      atX = 0;
      atY += rowH + kRowGap;
      rowH = 0;
    }
    rowH = std::max({rowH, label.h, value ? value->h : 0});
    if (draw) {
      u.draw(label, x + atX, y + atY, c.muted);
      if (value)
        u.draw(*value, x + atX + label.w + 3.6f, y + atY, c.text);
      if (cell.cache) {
        const Id id = hash("hud-cache");
        const std::string say = std::string(text::hudCache) + " " + cell.value;
        u.touch(id, {x + atX, y + atY, wide, label.h}, Role::note, say, false, {}, false);
        u.tip(id, text::hudCacheHint);
      }
    }
    atX += wide + kCellGap;
  }
  return atY + rowH;
}

}  // namespace app
