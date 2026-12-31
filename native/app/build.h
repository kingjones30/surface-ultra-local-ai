// Build with Copilot: a build from the form (build_setup.cpp) to its result (build.cpp). The core does the work and
// keeps it; this shows what it knows.
#pragma once
#include <map>

#include "build_run.h"
#include "build_signin.h"
#include "builders.h"
#include "page.h"

namespace app {

class BuildPage : public Page {
 public:
  explicit BuildPage(App& a) : Page(a), signin_(a) {
    attempts_.set("5");
    minutes_.set("90");
  }
  void open() override;
  void pushed(const std::string& channel, const Json& value) override;
  void tick() override;
  float draw(float x, float y, float w) override;

 private:
  struct Report {
    std::string file, recipe, finishedAt;
    bool pass = false;
  };
  const std::string& with() const { return a.s.buildWith; }  // copilot, local or script
  void ask();
  void askReports();
  void launch(bool dryRun, bool tuneSpeed = false);
  void again(const std::function<void()>& then);  // the finished build is forgotten first
  void openReport(const Report& report);
  void openLog();
  std::string titleOf(const std::string& id) const;
  void live(ui::Flow& f);
  void result(ui::Flow& f);
  void passed(ui::Flow& f);
  void slow(ui::Flow& f, const Json& check);
  void ended(ui::Flow& f);
  void steps(ui::Flow& f);
  void reports(ui::Flow& f);
  void setup(ui::Flow& f);
  void recipe(ui::Flow& f, const Recipe& r);
  void copilotModel(ui::Flow& f);
  void localModel(ui::Flow& f);
  void blocked(ui::Flow& f);  // Windows does not let the engine start: what to do

  BuildRun run_;
  SignInCard signin_;
  std::vector<Report> reports_;
  bool reportsKnown_ = false;
  std::string reportsWhy_, openWhy_, formWhy_;
  Json report_;
  std::string recipe_, model_ = "auto", builder_ = "auto", mode_ = "auto";
  Field attempts_, minutes_;
  bool starting_ = false, needsSignIn_ = false, slowKept_ = false;
  bool blocked_ = false, checking_ = false, clear_ = false;
  std::string blockedWhy_;
};

}  // namespace app
