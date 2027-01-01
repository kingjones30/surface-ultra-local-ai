// The window's content: the shell (title bar, sidebar, drawers, command palette) and one page at a time (page.h).
#pragma once
#include <functional>
#include <map>
#include <memory>
#include <string>
#include <vector>
#include "page.h"
#include "store.h"
#include "ui.h"
namespace app {
using ui::Id;
using ui::Rect;
using ui::Type;
using ui::Face;
using ui::Look;
using ui::Role;
using ui::ButtonStyle;
using ui::EditStyle;
using ui::Field;
using ui::Color;
using ui::fade;
using ui::hash;
using ui::hashOn;
std::string upper(std::string_view s);  // headings that the page shows in capitals
std::string when(const std::string& iso);  // a date and time as Windows writes them here
std::string clock(const std::string& iso);  // only the time
std::string thousands(double v);            // 12,345
// The letters of a model's family on their colours; without a recipe those of its title on the skin's own.
void tileOf(ui::Ui& u, const Recipe* r, const std::string& title, float x, float y, float size);
struct Talk;
class App {
 public:
  const Theme* contrast = nullptr;  // the colours of a Windows contrast theme, when one is on
  App(ui::Ui& u, Store& s);
  ~App();
  ui::Ui& u;
  Store& s;
  // The colours in use: Windows' contrast theme, or the skin. True: another skin than at the last picture.
  const Theme& colours() const { return contrast ? *contrast : theme_; }
  bool dress();
  // ---- to the host
  std::function<void(const char *)> window;  // "min", "max", "close"
  // ---- from the host
  void frame(bool maximised, bool active);
  Rect content() const { return content_; }  // where a page goes, in CSS pixels
  Rect drag() const { return drag_; }  // the empty part of the title bar
  const std::string& page() const { return page_; }
  void go(const std::string& page, const std::string& what = {});  // what: for Page::show
  void pushed(const std::string& channel, const Json& value);  // news from the core
  void tick();  // twice a second while the window is visible
  int routerEvery() const { return page_ == "chat" ? 1000 : 5000; }
  std::string leave();  // the window closes: stop and save; returns why something could not be saved
  void stay();          // and then it stays open after all
  bool dropped(const std::vector<std::wstring>& files);
  bool pastePicture();
  // ---- for the pages
  void header(float& y, float x, float w, const char* eyebrow, const char* title, const std::string& desc,
      float below = 20);
  void card(Rect r, float radius = 12, bool lift = false);
  void tile(const Recipe& r, float x, float y, float size) { tileOf(u, &r, r.title, x, y, size); }
  float paragraph(std::string_view text, float x, float y, float w, const Type& type, Color c, int lines = 0) {
    auto& t = u.text(text, type, w, lines);
    u.draw(t, x, y, c);
    return t.h;
  }
  float empty(float x, float y, float w, std::string_view title, std::string_view text);
  void drawer(std::string title, bool wide, std::function<float(Rect)> body,
      std::function<void()> closed = {});  // body draws from the top and returns its height
  void modal(std::string title, std::function<float(Rect)> body);
  void closeOver();
  void startTour() {
    go("home");
    tour_ = 0;
    u.again();
  }
  void logsDrawer();
  void guideDrawer();
  void palette();
  void logo(float x, float y, float size) { u.logo(x, y, size, u.t->logo); }
 private:
  Theme theme_ = kDark;
  std::string dressed_;
  std::string page_ = "home", open_;
  Rect content_{}, drag_{};
  std::map<std::string, std::unique_ptr<Page>> pages_;
  Page* at(const std::string& id);  // made when first asked for
  struct Over {
    std::string title;
    bool wide = false, modal = false, palette = false;
    std::function<float(Rect)> body;
    std::function<void()> closed;
    float height = 0;
    ULONGLONG since = 0;
  };
  std::vector<Over> over_;
  Field find_;
  int picked_ = 0;
  std::string fly_;
  float flyY_ = 0;
  ULONGLONG flyLeft_ = 0;
  bool flyHeld_ = false, flyEntered_ = false;  // opened without the mouse; the focus still has to go in
  float slide_ = 252;
  std::vector<PaletteItem> commands_;
  void titleBar(bool maximised, bool active);
  void sidebar(Rect r);
  void overlays();
  void stepper(float& y, float x, float w);
  void command(const PaletteItem& p);
  void paletteBody(Over& o);
  bool cramped() const { return u.width() > 0 && u.width() < 860; }  // no room for the names in the sidebar
  void zoomKeys();
  bool nav(Rect r, const PageInfo& p, bool child, bool marks, bool folded);
  void groupRow(float& y, float x, float w, Group g, bool folded);
  int tour_ = -1;
  void tour();
  float shown_ = 0;
  bool tall_ = false;
  bool updateLater_ = false;
  void updateCard();  // "Update ready", in the lower right corner
};

}  // namespace app
