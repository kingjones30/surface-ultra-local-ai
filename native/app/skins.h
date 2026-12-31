// The skins in Settings: a small picture of each, and the colours of the user's own.
#pragma once
#include "app.h"
#include "flow.h"
#include "skin.h"

namespace app {

class Skins {
 public:
  explicit Skins(App& a) : a(a) {}
  void draw(ui::Flow& f);
  void closed();  // the page goes away: what is being picked is kept

 private:
  void tile(ui::Flow& f, const ui::Skin& s, const Theme& t, bool own);
  void use(const std::string& id);
  void editor(ui::Flow& f);
  void square(ui::Flow& f, Rect r);
  void hues(Rect r);
  void set(unsigned rgb, bool typed = false);  // the colour that is being edited
  bool step(Id id, float& part, int less, int more);

  App& a;
  int part_ = 1;           // which of the three: background, main, second
  ui::Hsv now_{};          // kept apart from the colour: black has no hue, and the handle must not jump
  unsigned known_ = 0xFF000000u;  // the colour now_ and the box were made from
  Field hex_;
  bool unsaved_ = false, wrong_ = false;
};

}  // namespace app
