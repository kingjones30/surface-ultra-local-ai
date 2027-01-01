// Getting the AI engine: what is installed, the download with its progress, the update. Shown on three pages (Get
// started, Essentials, AI engine), so it lives here once.
#pragma once
#include <string>

#include "core.h"

namespace app {

class EngineCare {
 public:
  explicit EngineCare(core::Core& core, std::function<void()> changed) : core_(core), changed_(std::move(changed)) {}

  // ---- what the pages show
  bool known = false, present = false, byApp = true, installing = false;
  std::string dir, recommended, tag;  // tag: the installed release, when known
  bool newer = false;                 // the app ships with a newer one
  std::string newerTag, said, error;  // said: the last thing that went well
  std::string step;                   // of the running download: words, and how far it is; below 0: not known
  double percent = -1;

  // ---- what they do
  void refresh();
  void download();
  void update();
  void useRecommended();
  void useFolder(const std::string& folder);
  void progress(const Json& p);  // "engine:progress" from the core

 private:
  core::Core& core_;
  std::function<void()> changed_;
  void run(const char* call, core::Args args, std::function<void(const Json&)> done);
};

}  // namespace app
