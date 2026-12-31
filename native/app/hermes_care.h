// The models of this PC in Hermes Agent: publishing them, taking them out again, and publishing by itself whenever the
// downloaded models change. Three places use it (Get started, Hermes, the background), so it lives here once.
#pragma once
#include <functional>
#include <optional>
#include <string>

#include "core.h"

namespace app {

class HermesCare {
 public:
  HermesCare(core::Core& core, std::function<void()> changed) : core_(core), changed_(std::move(changed)) {}

  // ---- kept in state.json
  bool keep = false;                     // the user wants it done by itself
  std::optional<std::string> published;  // the downloaded models at the last publishing; none: not published

  bool publishing = false, removing = false;
  bool busy() const { return publishing || removing; }

  using Done = std::function<void(const std::string& error)>;     // empty: it worked
  void publish(const std::string& defaultModel, Done done = {});  // empty: Hermes keeps its own default
  void remove(Done done);
  void downloaded(const std::vector<std::string>& ids);           // what is on disk now

 private:
  void run(const std::vector<std::string>& args, bool& flag, Done done);
  core::Core& core_;
  std::function<void()> changed_;
  std::string now_, failed_;  // what is on disk; the last list that could not be published by itself
};

}  // namespace app
