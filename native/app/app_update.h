// The app's own updates: what is known about them, and what one can do. Shown in Settings and, when one is ready, in a
// small card over every page.
#pragma once
#include <functional>
#include <string>

#include "core.h"

namespace app {

class AppUpdate {
 public:
  AppUpdate(core::Core& core, std::function<void()> changed) : core_(core), changed_(std::move(changed)) {}

  // ---- what is shown
  bool checking = false, restarting = false;
  std::string problem;                       // of the last thing that was asked for
  bool ready() const { return is("downloaded"); }
  bool coming() const { return is("available") || is("downloading"); }
  double percent() const { return state_["percent"].number(-1); }
  std::string error() const { return state_["error"].string(); }
  std::string comingText() const;            // "Downloading version 2.1.0: 40%"
  std::string readyText() const;             // for Settings
  std::string readyNote() const;             // for the card
  std::string signedText() const;            // who signs updates; empty: not known yet
  bool isSigned() const { return state_["signed"].boolean(); }

  // ---- what is done
  void refresh();
  void check();
  void setChannel(const std::string& channel);
  void restart();                            // installs it; when that works, the app closes and comes back
  void pushed(const Json& state) { state_ = state; }  // "update-status" from the core

 private:
  bool is(const char* status) const { return state_["status"].string() == status; }
  void run(const char* call, core::Args args, bool& busy, std::function<void(const Json&)> done);

  core::Core& core_;
  std::function<void()> changed_;
  Json state_;
};

}  // namespace app
