// The small panel beside the clock: which models are ready, how much memory is free, and another model with one click.
// It has a drawing of its own (host/flyout.cpp) and reads the same store as the window.
#pragma once
#include <functional>
#include <string>

#include "app.h"
#include "edition_ui.h"
#include "flow.h"

namespace app {

class Glimpse {
 public:
  static constexpr float kWidth = 312;

  Glimpse(App& a, ui::Ui& u);
  void opened();  // it is about to be seen
  float draw();   // one picture; returns the height it would like to have
  void tick();    // twice a second while it is open

  std::function<void(const std::string& page)> open;  // the window, at this page; "" leaves it where it is
  std::function<void()> quit;
  std::function<void()> changed;  // draw again

 private:
  struct Line {  // one model
    std::string id, title, detail;
    const Recipe* recipe = nullptr;
    bool beside = false;  // of the engine beside the standard one, which decides by itself what leaves
    bool there = false, loading = false, busy = false, always = false, iced = false;
    std::string refused;
  };
  std::vector<Line> lines() const;
  void ask();
  void use(const Line& l);                                 // load it; what else stays is for the settings to say
  void swap(const Line& l, const std::vector<Line>& all);  // in the place of what runs, but for what is always on
  void unload(const Line& l);
  void keep(const Line& l, const std::string& mode);       // "always", "swap" (when needed) or "iced"
  void said(const std::string& id, const std::string& text, bool ok);

  void head(ui::Flow& f);
  void memory(ui::Flow& f);
  void running(ui::Flow& f, const std::vector<Line>& all);
  void others(ui::Flow& f, const std::vector<Line>& all);
  void heading(ui::Flow& f, std::string_view what);
  void foot(ui::Flow& f);
  // A row and the small buttons at its right end, drawn from the right. true: the row itself was pressed.
  bool row(ui::Flow& f, const Line& l, int buttons, bool usable);
  bool action(ui::Flow& f, const Line& l, int place, Icon icon, const std::string& says, bool on = false);
  Id hash(std::string_view what) const { return ui::hash("glimpse", what); }

  App& a;
  ui::Ui& u;
  Json now_;                         // what the router's guard says is loaded: size, busy
  double freeMiB_ = kNone, totalMiB_ = kNone;
  bool asking_ = false, gauging_ = false, several_ = false;  // several_: more than one model may stay loaded
  std::string waiting_, saidText_;  // waiting_: the model that is being loaded or unloaded
  bool saidOk_ = true;
};

}  // namespace app
