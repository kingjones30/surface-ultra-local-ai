// Puts things into a column from top to bottom, so a page says what is on it and not where. Sizes and distances are the
// ones of app/src/styles.css, which the other edition of the app uses.
//
//   Flow f(u, x, y, w);
//   f.heading("Engine");
//   f.text("Version 3 is ready.");
//   if (f.button(hash("update"), "Update")) update();   // buttons, chips and words stand beside each other and wrap
//   f.card(hash("more"), [&](Flow& c) { c.text("In a box."); });
//   return f.bottom();
//
// Everything is drawn at once and nothing is kept, except how tall a box was in the last picture: a box is drawn before
// its content. When that changes, the picture is drawn again right away.
#pragma once
#include "ui.h"
namespace ui {
enum class Tone : uint8_t{plain, soft, muted, subtle, ok, warn, danger, info, accent};
Color ink(const Theme& t, Tone tone);
Color ground(const Theme& t, Tone tone);  // the light background that goes with it
struct TextStyle {
  Tone tone = Tone::muted;
  float size = 13.5f;
  int weight = 400;
  float below = 12;
  bool mono = false, copyable = false;  // copyable: can be marked with the mouse
  int lines = 0;  // 0: as many as needed
};

struct CardStyle {
  float pad = 20, radius = 12, below = 16;
  bool plain = false;  // no box, only the room
  Tone tone = Tone::plain;  // other than plain: a tinted box without a shadow, for notes and warnings
};

struct GridStyle {
  float least = 290, gap = 14, pad = 20, below = 16;  // least: columns are never narrower
  int columns = 0;  // 0: as many as fit
  bool plain = false;  // cells without boxes
  std::function<Tone(int)> edge;  // the colour around a cell
};

struct FootButton {
  Id id;
  const char* label;
  ButtonStyle style;
};

class Flow {
 public:
  Flow(Ui& u, float x, float y, float w) : u(u), x(x), y(y), w(w) {}
  Ui& u;
  float x, y, w;  // the column: y is where the next thing goes
  bool middle = false;  // text and rows stand in the middle of the column
  float bottom();
  // ---- one below the other
  void gap(float h);
  // screen readers jump from one to the next
  void heading(std::string_view s, float size = 15, float below = 6, Icon mark = Icon::count);
  void caps(std::string_view s, float above = 22);  // a small heading in capitals
  void text(std::string_view s, const TextStyle& style = {});
  void line(float around = 12);
  // One line: a round mark, a title, words under it. right draws at the right side and gets the room that is left.
  void entry(Id id, Icon mark, Tone tone, std::string_view title, std::string_view detail,
      const std::function<void(Rect)>& right = {}, float rightWidth = 0);
  // below 0: not known yet
  void progress(double percent, std::string_view name, std::string_view detail = {});
  void notice(Tone tone, Icon icon, std::string_view s);
  void empty(std::string_view title, std::string_view s, const std::function<void(Flow &)>& action = {});
  // ---- beside each other, wrapping to the next line; anything from the first group ends the row
  Rect place(float width, float height);
  bool button(Id id, std::string_view label, const ButtonStyle& s = {});
  void chip(std::string_view s, Tone tone = Tone::plain, Icon icon = Icon::count);
  void words(std::string_view s, const TextStyle& style = {});
  // A large number and its unit, on one line of writing.
  void figure(std::string_view value, std::string_view unit = {}, float size = 38);
  void amount(std::string_view s, float size = 38);  // the same for "24.5 GB": what follows the space is the unit
  void title(std::string_view s, float size = 15);  // a heading with something beside it
  void icon(Icon i, Tone tone, float size = 16);
  void spinner(float size = 14);
  int tabs(Id id, const std::vector<std::string>& list, int now);
  int select(Id id, float width, const std::vector<std::string>& items, int now, std::string_view name,
      bool disabled = false);
  bool edit(Id id, float width, Field& f, const EditStyle& s, std::string_view name);
  bool check(Id id, bool on, std::string_view label, bool disabled = false);
  void right(float width);  // moves the next thing to the right edge, when it is that wide
  // ---- a name above a box, as in a form
  bool field(Id id, const char* name, Field& f, const EditStyle& s = {}, float most = 100000);
  int choice(Id id, const char* name, const std::vector<std::string>& items, int now, bool disabled = false,
      float most = 100000);
  // two or three, side by side
  int segmented(Id id, const char* name, const std::vector<std::string>& items, int now);
  // the switch at the right
  bool toggle(Id id, const char* name, std::string_view note, bool on, bool disabled = false);
  // ---- boxes
  void card(Id id, const std::function<void(Flow &)>& body, const CardStyle& style = {});
  // count cells side by side, all of a row equally tall.
  void grid(Id id, int count, const std::function<void(int, Flow &)>& cell, const GridStyle& style = {});
  int foot(const std::vector<FootButton>& buttons);  // at the right end of a page; the pressed one, or -1
 private:
  float rowX_ = 0, rowH_ = 0, tail_ = 0;  // tail_: the distance after the last thing
  Id rowId_ = kNone;
  bool row_ = false;
  void endRow(float below = 12);
};

}  // namespace ui
