// One page of the app. The shell makes it when it is first opened and keeps it, so what was typed stays.
// All members run on the window's thread. A page asks the core (a.s.core->call) and draws what it knows; it never
// reads files, starts programs or waits.
#pragma once
#include <memory>
#include <string>
#include <vector>

#include "json.h"

namespace app {

class App;

class Page {
 public:
  explicit Page(App& a) : a(a) {}
  virtual ~Page() = default;
  Page(const Page&) = delete;
  Page& operator=(const Page&) = delete;

  // Draws from y down, w wide, and returns the bottom edge. Called for every picture, so it must be quick.
  virtual float draw(float x, float y, float w) = 0;
  // The room under it. A page that is as tall as the window has its own.
  virtual float below(bool narrow) const { return narrow ? 48.f : 64.f; }
  virtual void open() {}   // it comes on screen
  virtual void close() {}   // it leaves the screen, or the app ends: stop, and save what is not saved
  // The app ends, after close(): wait here for what must not be lost. Returns why something could not be saved.
  virtual std::string saveNow() { return {}; }
  virtual void tick() {}   // twice a second while it is on screen
  // News from the core for this page, also while it is not on screen ("bench:log", ...).
  virtual void pushed([[maybe_unused]] const std::string& channel, [[maybe_unused]] const Json& value) {}
  // Files dropped on the window, a picture pasted. True: the page took them.
  virtual bool dropped([[maybe_unused]] const std::vector<std::wstring>& files) { return false; }
  virtual bool pastePicture() { return false; }
  // Something for one page from elsewhere in the app: a tab of Settings, a model to show.
  virtual void show([[maybe_unused]] const std::string& what) {}

 protected:
  App& a;
};

// The page with this id (kPages), or null: there is none. Each page's file defines its own maker.
std::unique_ptr<Page> makePage(App& a, const std::string& id);

}  // namespace app
