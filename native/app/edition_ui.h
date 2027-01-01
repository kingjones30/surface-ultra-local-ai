// What this copy of the app draws beyond the public one; the other half of core/edition.h. The public app has this
// class as it is: no page more, no engine more (edition_none.cpp).
#pragma once
#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

#include "json.h"

class Engine;
namespace ui {
class Flow;
}

namespace app {

class App;
class Page;

// A model of an engine that runs beside the standard one. Chat lists it in a group of its own.
struct OtherModel {
  std::string id, title;
  bool loaded = false;
  std::string refused;  // why it cannot be used now
  std::string note;     // what happens when a message is sent: "It starts first."
};

class Edition {
 public:
  virtual ~Edition() = default;
  virtual void begin(App&) {}                                                   // once, when the window is up
  virtual void tick() {}                                                        // twice a second while it is visible
  virtual bool lists(std::string_view) const { return true; }                   // whether the sidebar has this page
  virtual std::unique_ptr<Page> page(App& a, std::string_view id);              // null: it has none with this id

  // ---- the engine beside the standard one
  virtual const char* engineName() const { return ""; }
  virtual bool owns(std::string_view) const { return false; }  // a model id; also of one it does not list
  virtual const std::vector<OtherModel>& models() const {
    static const std::vector<OtherModel> none;
    return none;
  }
  virtual std::shared_ptr<Engine> engine() { return nullptr; }
  virtual void refresh() {}  // something outside the pages shows its models: ask for them, no more often than useful
  virtual void load(const std::string&, std::function<void(const std::string& problem)>) {}  // "" when it worked
  virtual std::string beside(const std::string&) const { return {}; }  // on the Router page, while it runs: its name

  // ---- a tab in Settings
  virtual const char* settingsTab() const { return nullptr; }
  virtual void settings(App&, ui::Flow&) {}
  virtual const char* updatesNote() const { return ""; }                         // where a private copy gets new versions
};
Edition& edition();

}  // namespace app
