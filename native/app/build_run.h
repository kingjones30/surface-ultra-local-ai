// One build as the page shows it: what the core knows about it, drawn as bars, checks, steps and reports.
#pragma once
#include <string>
#include <vector>

#include "app.h"
#include "deploy.h"
#include "flow.h"

namespace app {

class BuildRun {
 public:
  void set(const Json& snapshot);  // what build:snapshot answers; one that is older than the last is left out
  // running, stopping, stopped, success, failed, dry-run or idle
  const std::string& phase() const { return phase_; }
  bool live() const { return phase_ == "running" || phase_ == "stopping"; }
  std::string by() const { return snapshot_["by"].string("Super Ultra"); }
  bool blocked() const { return snapshot_["smartAppControl"].boolean(); }
  std::string why() const;  // why it did not pass
  std::string log() const;
  const core::deploy::TimelineState& timeline() const { return timeline_; }

 private:
  Json snapshot_;
  std::string phase_ = "idle";
  core::deploy::TimelineState timeline_;
};

void drawBuildBars(ui::Flow& f, const core::deploy::TimelineState& timeline);
void drawChecks(ui::Flow& f, const Json& report);
void drawSteps(ui::Flow& f, const core::deploy::TimelineState& timeline);  // steps and attempts, oldest first
void drawReport(ui::Flow& f, const Json& report);
// A big round mark for how it went.
void drawMark(ui::Flow& f, Icon icon, ui::Tone tone);

}  // namespace app
