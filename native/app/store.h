// What the pages show: settings, catalog, files, the router, the AI services and the setup steps. It reads and does
// nothing itself: it asks the core (core/core.h) and keeps the answers. All members belong to the window's thread.
#pragma once
#include <windows.h>

#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <vector>

#include "app_update.h"
#include "core.h"
#include "engine.h"
#include "engine_care.h"
#include "hermes_care.h"
#include "logic.h"
#include "skin.h"

namespace app {

struct FileState {
  bool present = false;
  double partial = 0;  // bytes of an unfinished download
};
struct Progress {
  std::string state;
  double received = 0, speed = 0, eta = kNone;
};
struct Router {
  bool known = false, running = false;
  std::vector<EngineModel> models;
  std::vector<std::string> loaded() const;
  const EngineModel* find(const std::string& id) const;
};
struct Services {
  bool known = false, running = false, npuReady = false;
  std::string npuError, error;
  std::vector<std::string> loaded;
  bool operator==(const Services&) const = default;
};
struct Settings {
  std::wstring modelsDir, engineDir;
  int port = 9930;
  bool light = false, keepInTray = true, copilotConnected = false;
  std::map<std::string, std::string> modes;  // always, iced; a model without an entry is in swap mode
  std::string channel = "stable", lastCheck;
  bool operator==(const Settings&) const = default;
};
struct SignIn {  // how the start at the last Windows sign-in went
  bool known = false, ok = false;
  std::string at, detail;
};
struct Answer {
  bool ok = false;
  std::string detail;
};
using Done = std::function<void(const Answer&)>;

class Store {
 public:
  core::Core* core = nullptr;
  std::function<void()> changed;  // something on screen may be different
  std::function<void()> openLogs;

  // ---- what is known
  Settings settings;
  std::vector<Recipe> recipes;
  std::string catalogDate;  // set for the live catalog only
  std::map<std::string, FileState> files;
  bool filesKnown = false;
  double freeBytes = kNone;
  std::optional<Budget> budget;
  bool budgetKnown = false;  // the answer is in, also when there is no budget
  struct {
    enum {unknown, reading, ready, failed} state = unknown;
    std::vector<std::string> ids;
    std::string why;
  } copilotModels;  // the ones Copilot's program names; read when something shows them
  Router router;
  std::optional<bool> ownRouter;  // the running one was started by this copy of the app
  Services services;
  std::string engineVersion;
  Json overrides;  // the user's own model settings, by recipe id
  std::string overridesWhy;
  std::optional<bool> startup;
  SignIn signIn;
  std::string repoUrl;  // from brand.json
  bool enginePublished = false;
  std::deque<std::string> logs;
  std::map<std::string, Progress> progress;     // by "recipe:file"
  std::map<std::string, std::string> problems;  // by recipe id

  // ---- kept in state.json
  bool pcChecked = false, essentials = false, tourSeen = false, engineThere = false, collapsed = false;
  std::string colours;    // the file name of the screen's colour profile at the last start
  std::string buildWith;  // who repairs a failed build: copilot, local (a model on this PC) or script (nobody)
  std::optional<bool> copilotLive;
  double zoom = 1;  // Ctrl with plus and minus
  unsigned own[3] = {0x0B0C0F, 0x7D6EF7, 0xD77AB8};  // the user's own skin: background, main and second colour

  std::unique_ptr<EngineCare> care;    // getting and updating the engine
  std::unique_ptr<AppUpdate> update;   // and the app itself
  std::unique_ptr<HermesCare> hermes;  // this PC's models in Hermes Agent

  void open();                               // before the first picture: small files only
  void begin();                              // the slow questions, after it
  void tick(bool visible, int routerEvery);  // a few times a second
  void pushed(const std::string& channel, const Json& payload);
  void saveState();
  void refreshFiles();
  void refreshSetup();
  void readOverrides();
  void askCopilotModels();  // once; a failed answer is asked for again when its page opens
  void forgetFailedModels() {
    if (copilotModels.state == copilotModels.failed) copilotModels.state = copilotModels.unknown;
  }
  void askEngine();  // its version and who started the running router; once per change
  void log(std::string_view line);

  // ---- skins (ui/skin.h)
  std::string skinId() const;
  ui::Skin ownSkin() const { return {"own", "My own", own[0], own[1], own[2]}; }
  ui::Skin skin() const;
  void useSkin(const std::string& id);
  void ownFrom(const std::string& id);  // the user's own starts with the colours of this one

  // ---- questions about it
  bool isDone(const Recipe& r) const;
  std::vector<const Recipe*> downloaded() const;
  const Recipe* recipe(const std::string& id) const;
  std::optional<Builder> bestBuilder(const std::string& notThis) const;  // a model cannot repair itself
  const Progress* live(const Recipe& r) const;  // its download, when one runs
  std::string mode(const std::string& id) const;
  bool stepDone(std::string_view page) const;
  int stepsDone() const;
  bool busy(const char* label) const { return running_.count(label) != 0; }
  std::string busyText() const;
  int servicesPort() const { return servicesPort_; }
  std::shared_ptr<Engine> engine();  // shared, so a page may use it on another thread

  // ---- actions; only one of each at a time
  void startRouter(Done done = {}, bool showLogs = true);
  void stopRouter(Done done = {}, bool showLogs = true);
  void load(const std::string& id, Done done = {});
  void unload(const std::string& id, Done done = {});
  void setMode(const std::string& id, const std::string& mode, Done done = {});
  void saveSettings(const std::vector<Json::Member>& change, Done done);  // the core checks and writes them
  void download(const Recipe& r);
  void pause(const Recipe& r);
  void cancel(const Recipe& r);
  void remove(const Recipe& r);
  void openCopilot();
  void startWithWindows(bool on);
  void startServices();

 private:
  void note() {
    if (changed) changed();
  }
  bool begin(const char* label);
  void end(const char* label);
  void readSettings();
  void readCatalog();
  void askRouter();
  void askServices();
  void askStartup();
  void askWinget();
  void askCopilot();
  void turnRouter(const char* call, const char* label, Done done, bool showLogs);
  void changeModel(const char* call, core::Args args, Done done);

  std::shared_ptr<Engine> engine_;
  std::set<std::string> running_;
  std::vector<std::string> order_;  // the running actions, newest last
  Json state_;
  std::string skin_;  // empty: Dark or Light, as settings.json says
  std::string asked_;  // what askEngine asked about last
  int servicesPort_ = 9940;
  ULONGLONG routerAt_ = 0, servicesAt_ = 0, startupAt_ = 0, copilotAt_ = 0, wingetAt_ = 0;
  bool routerBusy_ = false, servicesBusy_ = false, wingetBusy_ = false, filesBusy_ = false, filesAgain_ = false;
};

}  // namespace app
