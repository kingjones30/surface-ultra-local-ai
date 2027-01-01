// Widgets, drawn and asked in one go: `if (ui.button(...)) act();`. Nothing is kept between frames except what is hot,
// focused or scrolled. A frame is drawn only when something happened (ui.after() asks for a later one).
#pragma once
#include "canvas.h"
#include <algorithm>
#include <functional>
namespace ui {
// note: words with an explanation that comes up when the pointer rests on them.
enum class Role : uint8_t{button, link, tab, toggle, edit, list, item, text, check, heading, progress, note,
                           picture, slider};
enum class Look : uint8_t{primary, secondary, ghost, danger};
struct Item {  // one thing on screen that can be pointed at or focused; also what a screen reader is told
  Id id;
  Rect rect;
  Id scroll;
  int layer;
  Role role;
  std::string name, value;
  bool focusable, disabled;
  bool hidden = false;  // scrolled out of view
  bool words = false;  // plain text, noted only while a screen reader listens
  bool secret = false;  // an edit box for a password or a key
  int area = 0, level = 0;  // level: of a heading
  size_t caret = 0, anchor = 0;  // of an edit box
  ComPtr<IDWriteTextLayout4> letters;  // of text and edit boxes: where each letter stands, from
  float lettersX = 0, lettersY = 0;    // here on
};

// A part of the window, so that a screen reader can jump between them.
struct Area {
  enum Kind{group, navigation, page, dialog}
  kind = group;
  std::string name;
  Rect rect;
};

// Something an assistive program wants done; it happens with the next picture.
struct Ask {
  enum What{nothing, click, focus, set, select}
  what = nothing;
  Id id = kNone;
  std::wstring text;
  size_t from = 0, to = 0;
};

// The text of an input box, with its caret, selection and undo steps.
struct Field {
  std::wstring text;
  size_t caret = 0, anchor = 0;
  float sx = 0, sy = 0;
  std::string get() const { return utf8(text); }
  void set(std::string_view s) {
    text = wide(s);
    caret = anchor = text.size();
    undo.clear();
    redo.clear();
    sx = sy = 0;
  }
  bool empty() const { return text.empty(); }
  struct Step {
    std::wstring text;
    size_t caret;
  };
  std::vector<Step> undo, redo;
  bool typing = false;
  bool secret = false;  // a password or a key: shown as dots, also to a screen reader; never copied or kept for undo
  std::string take() {  // the text, which is gone from here afterwards
    std::string s = get();
    SecureZeroMemory(text.data(), text.size() * sizeof(wchar_t));
    set({});
    return s;
  }
};

struct EditStyle {
  const char* hint = "";
  bool many = false, disabled = false, plain = false, invalid = false;
  float size = 13.5f, padX = 11, padY = 8, radius = 9, left = 0;
};

struct ButtonStyle {
  Look look = Look::secondary;
  bool sm = false, big = false, disabled = false, busy = false;
  Icon icon = Icon::count, after = Icon::count;
  float iconSize = 16;
  std::string say = {};
  float width = 0;
};  // say: its name for a screen reader, when the label alone is not enough

struct Key {
  int vk;
  bool ctrl, shift, alt;
  bool repeated = false;  // it was down already
};

class Ui : public Canvas {
 public:
  const Theme* t = &kDark;
  bool calm = false;  // the user wants no animations
  // ---- from the window
  void mouse(float x, float y);
  void leave() { mouse(-1, -1); }
  void press(float x, float y, int clicks, bool shift);
  void release(float x, float y);
  void wheel(float x, float y, float delta, bool coarse, bool sideways);
  bool key(Key k);  // false: nobody wanted it
  void typed(wchar_t c);
  bool stale() const { return stale_; }
  HCURSOR cursor() const;
  RECT caret() const { return caretPx_; }  // where an input method shows its window
  // ---- one frame
  void start(const Theme& theme);
  void finish();
  int nextFrame() const { return next_; }  // milliseconds, or -1
  void after(int ms) { if (next_ < 0 || ms < next_) next_ = ms; }
  void again() { stale_ = true; }
  // ---- what the pages use
  void layer(int n) {
    layer_ = n;
    if (n > layerSeen_) layerSeen_ = n;
  }
  int layerNow() const { return layer_; }
  bool touch(Id id, Rect r, Role role, std::string_view name, bool disabled = false,
      std::string_view value = {}, bool focusable = true);  // true when clicked or pressed with the keyboard
  bool hot(Id id) const { return hot_ == id && id; }
  bool held(Id id) const { return id && ((held_ == id && hot_ == id) || keyHeld_ == id); }
  bool drags(Id id) const { return id && held_ == id; }  // pressed there, wherever the pointer is now
  // While this key is down, it holds that button, unless an edit box or another control has the focus. Asked for anew
  // with each picture.
  void holdBy(int vk, Id id) { holdKey_ = {vk, id}; }
  void keyUp(int vk) {
    if (!keyHeld_ || vk != holdKey_.vk) return;
    keyHeld_ = kNone;
    again();
  }
  void keysLost() {  // another window has the keyboard now, and gets the end of the key press
    if (keyHeld_) again();
    keyHeld_ = kNone;
  }
  bool focused(Id id) const { return focus_ == id && id; }
  void focus(Id id, bool ring = false) {  // ring: shown around it, as after the Tab key
    focus_ = id;
    keyboard_ = ring;
    blink_ = GetTickCount64();
    again();
  }
  void focusRing(Id id, Rect r, float radius);
  float buttonWidth(std::string_view label, const ButtonStyle& s);
  bool button(Id id, float x, float y, std::string_view label, const ButtonStyle& s = {});
  bool iconButton(Id id, Rect r, Icon i, float size, std::string_view name, bool disabled = false,
      float radius = 7);
  bool toggle(Id id, float x, float y, bool on, std::string_view name, bool disabled = false);
  // true when the text changed
  bool edit(Id id, Rect r, Field& f, const EditStyle& s, std::string_view name);
  // Enter in a one-line box, or Enter without Shift in a big one
  bool entered(Id id) const { return entered_ == id; }
  float editHeight(Field& f, float width, const EditStyle& s, float least, float most);
  bool radio(Id id, float x, float y, bool on, std::string_view name, const Type& type);
  // width 0: as wide as needed; the picked index, or -1
  int tabs(Id id, float x, float y, float width, const std::vector<std::string>& list, int now);
  // a line in a select's list that cannot be picked
  static std::string heading(std::string_view s) { return '\x01' + std::string(s); }
  int select(Id id, Rect r, const std::vector<std::string>& items, int now, std::string_view name,
      bool disabled = false, bool plain = false, Icon icon = Icon::count);  // the picked index, or -1
  void copyable(Id id, Text& text, float x, float y, Color c);  // text that can be marked and copied
  // returns the offset to draw at; end with scrolled()
  float scroll(Id id, Rect view, bool bar = true, bool stick = false);
  void scrolled(float height);
  float across(Id id, Rect view);  // the same sideways, with a thin bar under it; end with crossed()
  void crossed(float width);
  void scrollTo(Id id, float y) { scrolls_[id].to = scrolls_[id].at = y; }
  bool atEnd(Id id) { return scrolls_[id].stuck; }
  void stickTo(Id id) { scrolls_[id].stuck = true; }
  void settle(Id id, float view, float height) {
    auto& s = scrolls_[id];
    if (s.stuck) s.at = s.to = std::max(0.f, height - view);
  }  // before scroll(), when the height is known: the end is in view in this frame already
  void tip(Id id, std::string_view text);
  void heading(Rect r, std::string_view s, int level = 2) {
    touch(hash("heading", s), r, Role::heading, s, false, {}, false);
    items.back().level = level;
  }
  // everything after it belongs to it
  void area(Area::Kind kind, std::string_view name, Rect r) { areas.push_back({kind, std::string(name), r}); }
  // a screen reader says it at once
  void announce(std::string_view s) { if (listening) said.emplace_back(s); }
  // A number a widget needs from the last picture, such as how tall it was. 0 at first.
  float& memory(Id id) { return memory_[id]; }
  int rows = 0;  // rows of things beside each other so far in this picture (flow.h)
  void remember(float& was, float now) {
    if (was - now > .5f || now - was > .5f) {
      was = now;
      again();
    }
  }
  void spinner(float x, float y, float size, Color c);
  // Grounds that say something by their colour alone. A contrast theme has no such colours: there an edge or the
  // theme's own colour for what is chosen says it.
  Color chosen(Rect r, float radius);     // under the chosen one of several; answers with the colour for its words
  void tint(Rect r, Color ground, Color edge, float radius);
  void track(Rect r, float part);         // how far something is, 0 to 1
  bool shortcut(int vk, bool ctrl, bool shift = false);  // takes the key when no widget did
  bool popupOpen() const { return popup_.owner != kNone; }
  std::vector<Item> items, seen;  // being drawn, and the finished last frame
  // ---- for assistive programs (access.h)
  bool listening = false;
  std::vector<Area> areas;
  std::vector<std::string> said;
  uint64_t frames() const { return frames_; }
  int topLayer() const { return top_; }
  Id focusNow() const { return focus_; }
  bool popupOf(Id id) const { return popup_.owner == id && id; }
  void closePopup() {
    popup_ = {};
    again();
  }
  void ask(Ask a);
  void reveal(const Item& i);  // scrolls until it is in view
  float mx = -1, my = -1;
  std::function<void(const std::wstring &)> copy;
  std::function<std::wstring()> paste;
  // a small Windows menu at the pointer; returns the index or -1
  std::function<int(const std::vector<std::string>&)> menu;
  std::function<bool()> pasteOther;  // Ctrl+V with something that is not text
  Id context = kNone;  // right-clicked this frame
 protected:
  void drawn(const Text& t, float x, float y) override;
 private:
  uint64_t frames_ = 1;
  Ask ask_;
  struct Scroll {
    Rect view;
    float at = 0, to = 0, content = 0;
    bool bar = true, sideways = false, stick = false, stuck = true;
    ULONGLONG moved = 0;
  };
  struct Popup {
    Id owner = kNone;
    Rect at;
    std::vector<std::string> items;
    int now = 0, over = 0, picked = -1;
    float at0 = 0;
    bool heading(int i) const { return !items[i].empty() && items[i][0] == '\x01'; }
    int step(int to, int dir) const {
      const int n = static_cast<int>(items.size());
      for (int i = to; i >= 0 && i < n; i += dir) if (!heading(i)) return i;
      return over;
    }
  }
  popup_;
  void drawPopup();
  void drawTip();
  void editKey(Field& f, const EditStyle& s, IDWriteTextLayout* l, bool& changed);
  size_t step(IDWriteTextLayout* l, const std::wstring& t, size_t at, int dir, bool word) const;
  const Item* at(float x, float y) const;
  Id scrollAt(float x, float y, bool sideways) const;
  void moveFocus(int dir);
  void change(Field& f, std::wstring text, size_t caret, bool typing);
  Id hot_ = kNone, held_ = kNone, focus_ = kNone, clicked_ = kNone, entered_ = kNone, scrollNow_ = kNone,
      dragBar_ = kNone, marked_ = kNone, tipFor_ = kNone, keyHeld_ = kNone;
  struct {
    int vk = 0;
    Id id = kNone;
  } holdKey_;
  float dragFrom_ = 0, dragAt_ = 0;
  int layer_ = 0, layerSeen_ = 0, top_ = 0, next_ = -1, clicks_ = 0;
  bool stale_ = false, keyboard_ = false, pressed_ = false, shift_ = false, bar_ = false;
  ULONGLONG blink_ = 0, hotSince_ = 0;
  RECT caretPx_{};
  std::vector<Key> keys_;
  std::wstring chars_;
  std::unordered_map<Id, Scroll> scrolls_;
  std::unordered_map<Id, float> memory_;
  std::vector<Id> scrollOrder_, scrollStack_;
  size_t markA_ = 0, markB_ = 0;
  std::wstring tipText_;
  Rect tipRect_{};
  std::string tipSay_;
};

}  // namespace ui
