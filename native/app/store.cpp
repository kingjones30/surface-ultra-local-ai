#include "store.h"

#include <algorithm>
#include <cmath>

#include "assets.h"
#include "system.h"

using std::string;
using std::vector;

namespace app {

namespace {

constexpr ULONGLONG kServicesEvery = 8000, kStartupEvery = 8000, kCopilotEvery = 20000, kWingetEvery = 60000;

bool same(const Router& a, const Router& b) {
  const auto alike = [](const EngineModel& x, const EngineModel& y) {
    return x.id == y.id && x.state == y.state && x.images == y.images && x.error == y.error;
  };
  return a.known == b.known && a.running == b.running &&
         std::equal(a.models.begin(), a.models.end(), b.models.begin(), b.models.end(), alike);
}

bool due(ULONGLONG& last, ULONGLONG every) {
  const ULONGLONG now = GetTickCount64();
  if (last && now - last < every) return false;
  last = now;
  return true;
}

// What went wrong with a call that answers {ok, error}; empty: nothing.
string problemOf(const Json& v, const string& error, const char* otherwise = "") {
  if (!error.empty()) return error;
  return v["ok"].boolean(true) ? string() : v["error"].string(otherwise);
}

}  // namespace

vector<string> Router::loaded() const {
  vector<string> out;
  for (const EngineModel& m : models) {
    if (m.state == "loaded") out.push_back(m.id);
  }
  return out;
}
const EngineModel* Router::find(const string& id) const {
  const auto at = std::find_if(models.begin(), models.end(), [&](const EngineModel& m) { return m.id == id; });
  return at == models.end() ? nullptr : &*at;
}

// ---- reading

void Store::open() {
  care = std::make_unique<EngineCare>(*core, [this] {
    if (care->known && care->present != engineThere) {
      engineThere = care->present;
      saveState();
    }
    note();
  });
  update = std::make_unique<AppUpdate>(*core, [this] { note(); });
  hermes = std::make_unique<HermesCare>(*core, [this] {
    saveState();
    note();
  });
  string raw;
  if (os::readFile(os::join(core->places.data, L"state.json"), raw, 1 << 20)) Json::parse(raw, state_);
  zoom = std::clamp(state_["zoom"].number(1), .5, 2.);
  collapsed = state_["collapsed"].boolean();
  pcChecked = state_["pcChecked"].boolean();
  essentials = state_["essentials"].boolean();
  tourSeen = state_["tourSeen"].boolean();
  engineThere = state_["engineThere"].boolean();
  colours = state_["colours"].string();
  buildWith = state_["buildWith"].string();
  skin_ = state_["skin"].string();
  for (int i = 0; i < 3; i++) ui::readHex(state_["ownSkin"][i].string(), own[i]);
  if (state_["copilotLive"].is(Json::Bool)) copilotLive = state_["copilotLive"].boolean();
  hermes->keep = state_["hermesKeep"].boolean();
  if (state_["hermesFor"].is(Json::String)) hermes->published = state_["hermesFor"].string();
  // The last reading of the graphics card, until the new one is in.
  if (const double mib = state_["gpuMiB"].number(); mib > 0) budget = gpuBudget(mib, state_["memoryGB"].number());

  repoUrl = core::build().repoUrl;
  if (!externalOpenAllowed(repoUrl + "/")) repoUrl.clear();
  enginePublished = !core::build().engineUrl.empty();
  servicesPort_ = core->services().port;
  overrides = Json::object();
  readCatalog();
  readSettings();  // asks for the files too
}

void Store::begin() {
  core->call("dashboard:memory", {}, [this](const Json& v, const string& error) {
    budgetKnown = true;
    if (!error.empty()) return note();
    const double mib = v["gpuTotalMiB"].number(0), gb = v["memoryGB"].number();
    budget = mib > 0 ? gpuBudget(mib, gb) : std::nullopt;
    state_.set("gpuMiB", mib).set("memoryGB", gb);
    saveState();
    note();
  });
  care->refresh();
  refreshSetup();
}

void Store::askCopilotModels() {
  auto& all = copilotModels;
  if (all.state != all.unknown) return;
  all.state = all.reading;
  core->call("build:models", {}, [this, &all](const Json& v, const string& error) {
    all.ids.clear();
    for (const Json& id : v["models"].items()) all.ids.push_back(id.string());
    all.state = all.ids.empty() ? all.failed : all.ready;
    all.why = error.empty() ? v["error"].string() : error;
    note();
  });
}

std::optional<Builder> Store::bestBuilder(const string& notThis) const {
  for (const Builder& b : recommendBuilders(recipes, budget)) {
    if (b.id != notThis && recipe(b.id)) return b;
  }
  return std::nullopt;
}

void Store::saveState() {
  state_.set("zoom", zoom)
      .set("collapsed", collapsed)
      .set("pcChecked", pcChecked)
      .set("essentials", essentials)
      .set("tourSeen", tourSeen)
      .set("engineThere", engineThere)
      .set("colours", colours)
      .set("buildWith", buildWith)
      .set("skin", skin_)
      .set("ownSkin", Json::array({ui::hexOf(own[0]), ui::hexOf(own[1]), ui::hexOf(own[2])}))
      .set("copilotLive", copilotLive ? Json(*copilotLive) : Json())
      .set("hermesKeep", hermes->keep)
      .set("hermesFor", hermes->published ? Json(*hermes->published) : Json());
  os::writeFile(os::join(core->places.data, L"state.json"), state_.dump(2) + "\n");
}

string Store::skinId() const {
  if (skin_ == "own" || (ui::skin(skin_) && !ui::standard(*ui::skin(skin_)))) return skin_;
  return settings.light ? "light" : "dark";
}
ui::Skin Store::skin() const {
  const ui::Skin* s = ui::skin(skinId());
  return s ? *s : ownSkin();
}
// settings.json knows only dark and light: it is told which of the two this skin comes closest to.
void Store::useSkin(const string& id) {
  skin_ = id;
  const ui::Skin* s = ui::skin(id);
  const bool light = !ui::themeOf(s ? *s : ownSkin()).dark;
  saveState();
  if (light == settings.light) return;
  settings.light = light;
  saveSettings({{"theme", light ? "light" : "dark"}}, {});
}
void Store::ownFrom(const string& id) {
  const ui::Skin* s = ui::skin(id);
  if (!s) return;
  own[0] = ui::standard(*s) ? ui::rgbOf(ui::themeOf(*s).bg) : s->ground;
  own[1] = s->main;
  own[2] = s->second;
}

void Store::readSettings() {
  const core::Settings c = core->settings();
  Settings s;
  s.modelsDir = os::wide(c.modelsDir);
  s.engineDir = os::wide(c.engineDir);
  s.port = c.routerPort;
  s.light = c.theme == "light";
  s.keepInTray = c.keepInTray;
  s.copilotConnected = c.copilotConnected;
  s.channel = c.updateChannel;
  s.lastCheck = c.lastUpdateCheckAt;
  for (const auto& [id, mode] : c.modelModes) {
    if (mode != "swap") s.modes[id] = mode;
  }
  if (s == settings) return;
  const bool moved = s.port != settings.port || s.modelsDir != settings.modelsDir || s.engineDir != settings.engineDir;
  settings = s;
  if (moved) {
    engine_.reset();
    router = {};
    ownRouter.reset();
    asked_.clear();
    routerAt_ = 0;
    refreshFiles();
    care->refresh();
  }
  note();
}

void Store::readCatalog() {
  vector<Recipe> all;
  recipes.clear();
  if (app::readCatalog(core->catalog(), all)) recipes = std::move(all);
  const Json meta = core->ask("catalog:meta");
  catalogDate = meta["source"].string() == "live" ? meta["updatedAt"].string() : string();
}

void Store::refreshFiles() {
  if (filesBusy_) {
    filesAgain_ = true;  // something changed after the running question looked
    return;
  }
  filesBusy_ = true;
  core->call("models:state", {}, [this](const Json& v, const string& error) {
    filesBusy_ = false;
    if (std::exchange(filesAgain_, false)) refreshFiles();
    if (!error.empty()) return log(error);
    files.clear();
    for (const auto& [name, f] : v["files"].members()) files[name] = {f["present"].boolean(), f["partBytes"].number()};
    freeBytes = v["freeBytes"].number(kNone);
    filesKnown = true;
    note();
    vector<string> there;
    for (const Recipe* r : downloaded()) there.push_back(r->id);
    hermes->downloaded(there);
  });
}

void Store::refreshSetup() {
  care->refresh();
  askWinget();
  askCopilot();
}

void Store::askWinget() {
  if (wingetBusy_ || !due(wingetAt_, kWingetEvery)) return;
  wingetBusy_ = true;
  core->call("winget:status", {}, [this](const Json& v, const string&) {
    wingetBusy_ = false;
    bool all = !v.items().empty();
    for (const Json& p : v.items()) {
      if (!p["installed"].is(Json::Bool)) return;  // winget did not say, so what is known stays
      all &= p["installed"].boolean();
    }
    if (all == essentials) return;
    essentials = all;
    saveState();
    note();
  });
}

void Store::askCopilot() {
  if (!due(copilotAt_, kCopilotEvery)) return;
  core->call("copilot-center:providers", {}, [this](const Json& v, const string& error) {
    if (!error.empty() || !v["ok"].boolean()) return;
    const vector<Json>& list = v["providers"].items();
    const bool linked = std::any_of(list.begin(), list.end(), [](const Json& p) {
      return p["pointsAtRouter"].boolean() && !p["models"].items().empty();
    });
    if (copilotLive == linked) return;
    copilotLive = linked;
    saveState();
    note();
  });
}

void Store::askStartup() {
  if (!due(startupAt_, kStartupEvery)) return;
  core->call("startup:status", {}, [this](const Json& v, const string&) {
    const std::optional<bool> now = v.is(Json::Bool) ? std::optional<bool>(v.boolean()) : std::nullopt;
    if (now == startup) return;
    startup = now;
    note();
  });
  core->call("startup:last", {}, [this](const Json& v, const string&) {
    const string at = v["at"].string();
    if (at == signIn.at) return;
    signIn = at.empty() ? SignIn{} : SignIn{true, v["ok"].boolean(), at, redact(v["detail"].string())};
    note();
  });
}

std::shared_ptr<Engine> Store::engine() {
  if (engine_) return engine_;
  string error;
  const auto say = [this](std::string_view line) {
    core->post([this, s = string(line)] { log(s); });
  };
  engine_ = Engine::open({}, Json::object({{"port", settings.port}}), say, error);
  if (!engine_) log(error);
  return engine_;
}

void Store::askRouter() {
  routerBusy_ = true;
  routerAt_ = GetTickCount64();
  os::work([this, e = engine()] {
    EngineState s;
    Router r;
    r.known = true;
    if (e && e->state(s)) {
      r.running = s.running;
      r.models = std::move(s.models);
    }
    core->post([this, e, r = std::move(r)] {
      routerBusy_ = false;
      if (e != engine_ || same(r, router)) return;  // another engine since: its answer comes next
      if (!router.known) sys::trace("live router status");
      router = r;
      note();
    });
  });
}

void Store::askServices() {
  servicesBusy_ = true;
  servicesAt_ = GetTickCount64();
  core->call("services:health", {}, [this](const Json& v, const string& error) {
    servicesBusy_ = false;
    Services s;
    s.known = true;
    s.running = v["running"].boolean();
    s.npuReady = v["npuReady"].boolean();
    s.npuError = redact(v["npuError"].string());
    s.error = error.empty() ? v["error"].string() : error;
    s.loaded = servicesLoaded(v["raw"]);
    if (s == services) return;
    services = s;
    note();
  });
}

void Store::tick(bool visible, int routerEvery) {
  if (!visible) return;
  const ULONGLONG now = GetTickCount64();
  if (!routerBusy_ && now - routerAt_ >= static_cast<ULONGLONG>(routerEvery)) askRouter();
  if (!servicesBusy_ && now - servicesAt_ >= kServicesEvery) askServices();
  askStartup();
}

// The version costs a program start and the owner a look at Windows' list of ports, so both are asked once per change.
void Store::askEngine() {
  const string key = os::utf8(settings.engineDir) + "|" + care->tag + (router.running ? "|on" : "|off");
  if (key == asked_) return;
  asked_ = key;
  const auto still = [this, key] { return asked_ == key; };
  core->call("engine:version", {}, [this, still](const Json& v, const string&) {
    if (!still()) return;
    engineVersion = v.string();
    note();
  });
  core->call("router:own", {}, [this, still](const Json& v, const string&) {
    if (!still()) return;
    ownRouter = v.is(Json::Bool) ? std::optional<bool>(v.boolean()) : std::nullopt;
    note();
  });
}

void Store::readOverrides() {
  core->call("models:overrides", {}, [this](const Json& v, const string& error) {
    overrides = error.empty() ? v : Json::object();
    overridesWhy = error;
    note();
  });
}

void Store::pushed(const string& channel, const Json& p) {
  if (channel == "settings") {
    readSettings();
  } else if (channel == "update-status") {
    update->pushed(p);
    note();
  } else if (channel == "log") {
    log(p.string());
  } else if (channel == "engine:progress") {
    care->progress(p);
  } else if (channel == "catalog-updated") {
    readCatalog();
    refreshFiles();
  } else if (channel == "download-progress") {
    Progress& g = progress[p["recipeId"].string() + ":" + p["saveAs"].string()];
    const string before = g.state;
    g = {p["state"].string(), p["received"].number(), p["bytesPerSec"].number(), p["etaSec"].number(kNone)};
    if (g.state == "done" && before != "done") refreshFiles();
    note();
  }
}

// ---- questions about it

const Recipe* Store::recipe(const string& id) const {
  const auto at = std::find_if(recipes.begin(), recipes.end(), [&](const Recipe& r) { return r.id == id; });
  return at == recipes.end() ? nullptr : &*at;
}
bool Store::isDone(const Recipe& r) const {
  return !r.files.empty() && std::all_of(r.files.begin(), r.files.end(), [this](const FileSpec& f) {
    const auto at = files.find(f.saveAs);
    return at != files.end() && at->second.present;
  });
}
vector<const Recipe*> Store::downloaded() const {
  vector<const Recipe*> out;
  for (const Recipe& r : recipes) {
    if (isDone(r)) out.push_back(&r);
  }
  return out;
}
const Progress* Store::live(const Recipe& r) const {
  for (const FileSpec& f : r.files) {
    const auto at = progress.find(r.id + ":" + f.saveAs);
    if (at != progress.end() && (at->second.state == "downloading" || at->second.state == "verifying"))
      return &at->second;
  }
  return nullptr;
}
string Store::mode(const string& id) const {
  const auto at = settings.modes.find(id);
  return at == settings.modes.end() ? "swap" : at->second;
}
bool Store::stepDone(std::string_view page) const {
  if (page == "check") return pcChecked;
  if (page == "essentials") return essentials;
  if (page == "engine") return engineThere;
  if (page == "models") return !downloaded().empty();
  if (page == "copilot") return copilotLive.value_or(settings.copilotConnected);
  return false;
}
int Store::stepsDone() const {
  return static_cast<int>(std::count_if(std::begin(kSetupSteps), std::end(kSetupSteps), [this](const char* s) {
    return stepDone(s);
  }));
}

void Store::log(std::string_view line) {
  string s = redact(line);
  while (!s.empty() && (s.back() == '\n' || s.back() == '\r')) s.pop_back();
  logs.push_back(std::move(s));
  if (logs.size() > 400) logs.pop_front();
  note();
}

string Store::busyText() const {
  if (order_.empty()) return {};
  namespace text = copy::shell::busy;
  const string& now = order_.back();
  if (now == "start") return text::start;
  if (now == "stop") return text::stop;
  if (now == "open") return text::open;
  if (now == "services") return text::servicesStart;
  return copy::shell::busyOther;
}
bool Store::begin(const char* label) {
  if (!running_.insert(label).second) return false;
  order_.push_back(label);
  note();
  return true;
}
void Store::end(const char* label) {
  running_.erase(label);
  std::erase(order_, label);
  routerAt_ = 0;
  note();
}

// ---- actions

void Store::startRouter(Done done, bool showLogs) { turnRouter("router:start", "start", std::move(done), showLogs); }
void Store::stopRouter(Done done, bool showLogs) { turnRouter("router:stop", "stop", std::move(done), showLogs); }
void Store::turnRouter(const char* call, const char* label, Done done, bool showLogs) {
  if (!begin(label)) return;
  if (openLogs && showLogs) openLogs();
  core->call(call, {}, [this, label, done = std::move(done)](const Json& v, const string& error) {
    const string problem = problemOf(v, error);
    if (!problem.empty()) log(problem);
    end(label);
    if (done) done({problem.empty(), problem});
  });
}

void Store::startWithWindows(bool on) {
  if (!begin("startup")) return;
  core->call("startup:set", {on}, [this, on](const Json& v, const string& error) {
    if (error.empty()) startup = v.boolean();
    if (!error.empty() || startup != on)
      log("Start with Windows was not turned " + string(on ? "on" : "off") + (error.empty() ? "." : ": " + error));
    end("startup");
  });
}

// The core knows the rules: iced models stay parked, always-on models stay loaded, one place for the rest.
void Store::load(const string& id, Done done) { changeModel("dashboard:load", {id}, std::move(done)); }
void Store::unload(const string& id, Done done) { changeModel("dashboard:unload", {id}, std::move(done)); }
void Store::setMode(const string& id, const string& mode, Done done) {
  changeModel("dashboard:set-mode", {id, mode}, std::move(done));
}
void Store::changeModel(const char* call, core::Args args, Done done) {
  core->call(call, std::move(args), [this, done = std::move(done)](const Json& v, const string& error) {
    const Answer said{error.empty() && v["ok"].boolean(), error.empty() ? v["detail"].string() : error};
    routerAt_ = 0;
    log(said.detail);
    if (done) done(said);
    note();
  });
}

void Store::saveSettings(const vector<Json::Member>& change, Done done) {
  Json all = core->settings().json();
  for (const auto& [name, value] : change) all.set(name, value);
  core->call("settings:save", {all}, [this, done = std::move(done)](const Json& v, const string& error) {
    const string problem = problemOf(v, error, "Settings were not valid.");
    readSettings();
    if (done) done({problem.empty(), problem});
    note();
  });
}

void Store::download(const Recipe& r) {
  problems.erase(r.id);
  double missing = 0;
  for (const FileSpec& f : r.files) {
    const FileState& s = files[f.saveAs];
    if (!s.present) missing += f.size - s.partial;
  }
  if (known(freeBytes) && freeBytes < missing) {
    problems[r.id] = copy::models::space;
    note();
    return;
  }
  core->call("models:download", {r.id}, [this, id = r.id](const Json& v, const string& error) {
    const string problem = !error.empty() ? error : v["ok"].boolean() ? string() : v["error"].string();
    if (!problem.empty() && problem != "paused" && problem != "cancelled") problems[id] = problem;  // those were asked for
    refreshFiles();
  });
}
void Store::pause(const Recipe& r) {
  for (const FileSpec& f : r.files) core->call("models:pause", {r.id, f.saveAs});
}
void Store::cancel(const Recipe& r) {
  for (const FileSpec& f : r.files) core->call("models:cancel", {r.id, f.saveAs});
}
void Store::remove(const Recipe& r) {
  core->call("models:delete", {r.id}, [this, id = r.id](const Json& v, const string& error) {
    if (const string problem = problemOf(v, error); !problem.empty()) log(problem);
    std::erase_if(progress, [&](const auto& p) { return p.first.starts_with(id + ":"); });
    refreshFiles();
  });
}

void Store::openCopilot() {
  if (!begin("open")) return;
  core->call("copilot:open", {}, [this](const Json& v, const string& error) {
    if (const string problem = problemOf(v, error, "GitHub Copilot did not open."); !problem.empty()) log(problem);
    end("open");
  });
}
void Store::startServices() {
  if (!begin("services")) return;
  if (openLogs) openLogs();
  core->call("script:run", {"Start-AI-Services.ps1", Json::array()}, [this](const Json&, const string& error) {
    if (!error.empty()) log(error);
    servicesAt_ = 0;
    end("services");
  });
}

}  // namespace app
