// The Dashboard: the engine, the GPU memory, the AI services and every downloaded model. Everything on it is one answer
// of the core, asked for every five seconds while the page is on screen.
#include <algorithm>
#include <cmath>

#include "app.h"
#include "flow.h"

using std::string;

namespace app {

namespace {

namespace text = copy::dashboard;
using ui::Flow;
using ui::Tone;

constexpr ULONGLONG kEvery = 5000;

string words(const Json& v) { return v.is(Json::Number) ? number(v.number()) : string(); }
string gb(const Json& v) { return v.is(Json::Number) ? number(v.number()) + " GB" : "—"; }

string stateOf(const Json& model) {
  if (model["mode"].string() == "iced") return text::stateIced;
  if (model["loaded"].boolean()) return text::stateLoaded;
  return model["mode"].string() == "always" ? text::stateAlways : text::stateOnDemand;
}

class DashboardPage : public Page {
 public:
  using Page::Page;
  void open() override;
  void tick() override;
  float draw(float x, float y, float w) override;

 private:
  void read();
  Done act(const string& label);  // marks a button as busy; what it returns ends that and shows what came of it
  void engineCard(Flow& f);
  void memoryCell(Flow& f);
  void servicesCell(Flow& f);
  void modelCard(Flow& f, const Json& model, bool ownNote);
  void waiting(Flow& f);  // instead of a reading that is not there

  Json board_;  // the last answer
  string error_, busy_, note_;
  bool reading_ = false, again_ = false;
  ULONGLONG at_ = 0;
};

void DashboardPage::open() {
  if (busy_.empty()) note_.clear();
  a.s.care->refresh();
  a.s.askEngine();
  read();
}

void DashboardPage::tick() {
  if (GetTickCount64() - at_ >= kEvery) read();
}

void DashboardPage::read() {
  if (reading_) {
    again_ = true;
    return;
  }
  reading_ = true;
  at_ = GetTickCount64();
  a.s.core->call("dashboard:snapshot", {}, [this](const Json& v, const string& error) {
    reading_ = false;
    error_ = error;
    if (error.empty()) board_ = v;
    if (std::exchange(again_, false)) read();
    a.u.again();
  });
}

Done DashboardPage::act(const string& label) {
  busy_ = label;
  note_.clear();
  a.u.again();
  return [this](const Answer& said) {
    busy_.clear();
    note_ = said.detail;
    read();
    a.u.again();
  };
}

void DashboardPage::waiting(Flow& f) {
  if (!error_.empty()) {
    f.text(error_, {.tone = Tone::warn});
    return;
  }
  f.spinner();
  f.words(text::waiting);
}

void DashboardPage::engineCard(Flow& f) {
  EngineCare& care = *a.s.care;
  f.caps(text::engine, 0);
  if (!board_) return waiting(f);
  const Json& engine = board_["engine"];
  const bool on = engine["running"].boolean(), foreign = on && a.s.ownRouter && !*a.s.ownRouter;
  f.words(string(on ? text::running : text::stopped) + " · " + text::port(words(engine["port"])),
          {.tone = on ? Tone::ok : Tone::plain, .weight = 600});
  const string version = engine["version"].string();
  f.text(version.empty() ? string(text::versionUnknown) : text::version(version));
  if (!engine["error"].string().empty()) f.text(engine["error"].string());
  if (foreign)
    f.text("Another copy of Super Ultra started this engine, so only that copy can stop it.", {.tone = Tone::warn});
  if (care.newer) {
    f.text("A newer engine is ready" + (care.newerTag.empty() ? string() : ": " + care.newerTag) +
               ". Updating stops the engine for a few seconds; loaded models load again on their next request.",
           {.tone = Tone::warn});
  }
  if (care.installing) f.progress(care.percent, text::updateEngine, care.step);
  if (!care.error.empty()) f.text(care.error, {.tone = Tone::warn});
  else if (!care.said.empty()) f.text(care.said, {.tone = Tone::ok});

  const bool free = busy_.empty() && !care.installing;
  if (care.newer &&
      f.button(hash("dash-update"), text::updateEngine,
               {.look = Look::primary, .disabled = !free, .busy = care.installing})) {
    care.update();
  }
  const bool turning = a.s.busy("start") || a.s.busy("stop");
  const ButtonStyle style{.look = on ? Look::secondary : Look::primary,.disabled = !free || foreign || turning,
      .busy = busy_ == "engine"};
  if (!f.button(hash("dash-engine"), on ? text::stopEngine : text::startEngine, style)) return;
  const auto done = [on, d = act("engine")](const Answer& r) {
    d({r.ok, !r.ok ? r.detail : on ? "The engine is stopped." : "The engine is started."});
  };
  if (on) a.s.stopRouter(done, false);
  else a.s.startRouter(done, false);
}

void DashboardPage::memoryCell(Flow& f) {
  f.caps(text::gpu, 0);
  if (!board_) return waiting(f);
  const Json& gpu = board_["gpu"];
  if (const string why = gpu["unavailable"].string(); !why.empty()) return f.text(why);
  const double free = gpu["freeMiB"].number(kNone);
  const string freeGB = gb(known(free) ? Json(std::round(free * 1048576 / 1e8) / 10) : Json());
  f.amount(freeGB);
  f.gap(4);
  f.text(text::free(freeGB));
  if (gpu["memoryUsedMiB"].is(Json::Number) && gpu["memoryTotalMiB"].is(Json::Number)) {
    f.text(text::used(thousands(gpu["memoryUsedMiB"].number()) + " MiB", thousands(gpu["memoryTotalMiB"].number())
        + " MiB"));
  } else { f.text(gpu["notes"]["memory"].string(text::gpuUnavailable)); }
  const Json& budget = board_["budget"]["budgetGB"];
  f.text(budget.is(Json::Number) ? text::budget(words(budget)) : string(text::budgetUnknown));
}

void DashboardPage::servicesCell(Flow& f) {
  f.caps("AI services (port " + std::to_string(a.s.servicesPort()) + ")", 0);
  if (!board_) return waiting(f);
  const Json& services = board_["services"];
  if (!services["running"].boolean()) {
    const string why = services["error"].string();
    return f.text(why.empty() ? text::servicesStopped : why, {.tone = Tone::plain});
  }
  f.words(text::servicesRunning, {.tone = Tone::ok, .weight = 600});
  const Json& ready = services["npuReady"];
  const string why = services["npuError"].string();
  f.text(!ready.is(Json::Bool) ? string(text::npuUnknown)
         : ready.boolean()     ? string(text::npuReady)
                               : string(text::npuNotReady) + (why.empty() ? "" : " " + why),
         {.tone = Tone::plain});
  const auto& loaded = services["loaded"].items();
  if (loaded.empty()) f.text(text::noneLoaded);
  for (const Json& name : loaded) f.text(name.string(), {.tone = Tone::soft, .below = 4});
}

void DashboardPage::modelCard(Flow& f, const Json& model, bool ownNote) {
  const string id = model["id"].string(), title = model["title"].string(), mode = model["mode"].string();
  f.words(title, {.tone = Tone::plain, .size = 14, .weight = 700});
  f.chip(stateOf(model), model["loaded"].boolean() ? Tone::ok : Tone::plain);
  const Json& need = model["needGB"];
  string memory = need.is(Json::Number) ? "Needs about " + gb(need) : "Memory needed: not known";
  memory += " · " + text::catalog(words(model["catalogGB"]));
  if (model["measuredGB"].is(Json::Number)) memory += " · " + text::measured(words(model["measuredGB"]));
  f.text(memory);
  if (const string s = model["measuredNote"].string(); !s.empty()) f.text(s, {.size = 12.5f});
  f.text(string(text::health) + ": " + model["health"].string());
  if (const string s = model["lastError"].string(); !s.empty()) {
    f.text(string(text::lastError) + ": " + redact(s), {.tone = Tone::warn});
  }
  const Json& counted = model["analytics"];
  const string requests = words(counted["requests"]), speed = words(counted["tokensPerSec"]),
      used = counted["lastUsedAt"].string();
  f.text(string(text::analytics) + ": " + (requests.empty() ? "Requests: not available" : "Requests: " + requests)
      + " · " + (speed.empty() ? "Speed: not available" : speed + " tokens/s") + " · "
      + (used.empty() ? "Last used: not available" : "Last used " + when(used)));
  if (const string s = model["analyticsNote"].string(); ownNote && !s.empty()) f.text(s, {.size = 12.5f});

  const auto button = [&](const char* label, const char* part) {
    ButtonStyle b{.sm = true, .disabled = !busy_.empty(), .busy = busy_ == id + part};
    b.say = string(label) + " " + title;
    return f.button(hash(string("dash-") + part, id), label, b);
  };
  if (mode != "iced") {
    if (model["loaded"].boolean()) {
      if (button(text::unload, "unload")) a.s.unload(id, act(id + "unload"));
    } else if (button(text::loadNow, "load")) {
      a.s.load(id, act(id + "load"));
    }
  }
  if (mode != "always" && button(text::alwaysOn, "always")) a.s.setMode(id, "always", act(id + "always"));
  if (mode == "always" && button(text::onDemand, "swap")) a.s.setMode(id, "swap", act(id + "swap"));
  if (mode == "iced") {
    if (button(text::thaw, "thaw")) a.s.setMode(id, "swap", act(id + "thaw"));
  } else if (button(text::ice, "ice")) {
    a.s.setMode(id, "iced", act(id + "ice"));
  }
}

float DashboardPage::draw(float x, float y, float w) {
  a.header(y, x, w, text::eyebrow, text::title, text::desc);
  Flow f(a.u, x, y, w);
  if (board_ && !error_.empty()) f.notice(Tone::warn, Icon::info, error_);
  if (!note_.empty()) f.notice(Tone::plain, Icon::info, note_);
  f.card(hash("dash-engine-card"), [&](Flow& c) { engineCard(c); });
  f.grid(hash("dash-readings"), 2, [&](int i, Flow& c) { i == 0 ? memoryCell(c) : servicesCell(c); });

  f.heading(text::models);
  if (!board_) {
    waiting(f);
    return f.bottom();
  }
  const auto& models = board_["models"].items();
  if (models.empty()) {
    f.text(text::noModels);
    return f.bottom();
  }
  string names;
  for (const Json& id : board_["together"]["ids"].items()) names += (names.empty() ? "" : ", ") + id.string();
  const Json& total = board_["together"]["totalGB"];
  f.text(names.empty() ? string(text::togetherNone)
                       : "This PC can keep these loaded together: " + names +
                             (total.is(Json::Number) ? " (about " + gb(total) + ")" : "") + ".");
  // One reason usually holds for all of them, and then it is said once.
  const string why = models[0]["analyticsNote"].string();
  const bool shared = models.size() > 1 && !why.empty() && std::all_of(models.begin(), models.end(), [&](const Json& m)
  {
    return m["analyticsNote"].string() == why;
  });
  if (shared) f.text(why);
  for (const Json& model : models) {
    f.card(hash("dash-model", model["id"].string()), [&](Flow& c) { modelCard(c, model, !shared); });
  }
  return f.bottom();
}

}  // namespace

std::unique_ptr<Page> makeDashboard(App& a) { return std::make_unique<DashboardPage>(a); }

}  // namespace app
