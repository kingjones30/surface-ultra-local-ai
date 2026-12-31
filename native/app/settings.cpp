// Settings: folders, port, theme and tray; updates; and the tab of an edition, when it has one (edition_ui.h).
// What is typed is checked by the core when it is saved ("settings:save").
#include "app.h"
#include "beta.h"
#include "edition_ui.h"
#include "flow.h"
#include "system.h"

using std::string;

namespace app {
namespace {

namespace text = copy::settings;
using ui::Flow;
using ui::Tone;

// A box that shows what is saved, until something else is typed into it.
struct SavedField {
  Field field;
  string saved;
  bool known = false;

  void follow(const string& now) {
    if (known && saved == now) return;
    if (!known || field.get() == saved) field.set(now);
    saved = now;
    known = true;
  }
};

class SettingsPage : public Page {
 public:
  using Page::Page;
  void open() override;
  void show(const string& tab) override;
  float draw(float x, float y, float w) override;

 private:
  enum Tab { general, updates, more };

  void drawGeneral(Flow& f);
  void report();
  void drawUpdates(Flow& f);
  void drawChannel(Flow& f);
  void drawUpdateState(Flow& f);
  void drawTourCard(Flow& f);
  void drawSaid(Flow& f);
  void chooseModelsFolder();
  void saveTyped();
  void save(std::vector<Json::Member> change);

  int tab_ = general;
  SavedField models_, engine_, port_;
  string said_;
  bool failed_ = false;
};

void SettingsPage::open() {
  tab_ = general;
  said_.clear();
  models_.known = engine_.known = port_.known = false;
  a.s.update->refresh();
}

void SettingsPage::show(const string& tab) { tab_ = tab == "updates" ? updates : general; }

void SettingsPage::save(std::vector<Json::Member> change) {
  said_.clear();
  a.s.saveSettings(std::move(change), [this](const Answer& r) {
    failed_ = !r.ok;
    said_ = r.ok ? text::saved : r.detail;
    a.u.again();
  });
}

void SettingsPage::saveTyped() {
  const string port = trim(port_.field.get());
  save({{"modelsDir", trim(models_.field.get())},
        {"engineDir", trim(engine_.field.get())},
        {"routerPort", port.empty() ? Json(9930) : jsNumber(port)}});
}

void SettingsPage::chooseModelsFolder() {
  sys::post([this] {  // a dialog has its own message loop, so not in the middle of a picture
    const Json asked = Json::object({{"title", text::modelsFolder}, {"defaultPath", models_.field.get()},
        {"directory", true}});
    const Json picked = sys::fileDialog(asked, false);
    const auto& paths = picked["filePaths"].items();
    if (picked["canceled"].boolean() || paths.empty() || paths[0].string().empty()) return;
    models_.field.set(paths[0].string());
    a.u.again();
    if (a.s.changed) a.s.changed();
  });
}

void SettingsPage::drawSaid(Flow& f) {
  if (!said_.empty()) f.text(said_, {.tone = failed_ ? Tone::warn : Tone::muted});
}

void SettingsPage::drawGeneral(Flow& f) {
  const Id models = hash("models-dir"), port = hash("router-port"), engine = hash("engine-dir");
  // The button stands beside the box, on its middle: the box is 38 high and 16 above what comes next.
  const float room = f.w - a.u.buttonWidth(text::choose, {}) - 8;
  bool entered = f.field(models, text::modelsFolder, models_.field, {}, room);
  if (a.u.button(hash("models-choose"), f.x + room + 8, f.y - 16 - 36.1f, text::choose)) chooseModelsFolder();
  entered |= f.field(port, text::routerPort, port_.field, {}, 220);
  entered |= f.field(engine, text::engineFolder, engine_.field);

  const int now = a.s.settings.light;
  const int theme = f.segmented(hash("theme"), text::theme, {text::dark, text::light}, now);
  if (theme >= 0 && theme != now) {
    a.s.settings.light = theme == 1;
    save({{"theme", theme == 1 ? "light" : "dark"}});
  }
  if (f.toggle(hash("keep-tray"), text::keepInTray, text::keepInTrayNote, a.s.settings.keepInTray)) {
    a.s.settings.keepInTray = !a.s.settings.keepInTray;
    save({{"keepInTray", a.s.settings.keepInTray}});
  }
  if (f.button(hash("settings-save"), text::save, {.look = Look::primary}) || entered) saveTyped();
  drawSaid(f);
  f.text(text::privacy, {.tone = Tone::subtle, .size = 12.5f, .below = 0});
}

void SettingsPage::drawChannel(Flow& f) {
  const bool nightly = a.s.settings.channel == "nightly";
  const int picked = f.choice(hash("channel"), text::channel, {text::stable, text::nightly}, nightly,
      a.s.update->checking, 320);
  if (picked < 0 || picked == static_cast<int>(nightly)) return;
  a.s.settings.channel = picked ? "nightly" : "stable";
  a.s.update->setChannel(a.s.settings.channel);
}

void SettingsPage::drawUpdateState(Flow& f) {
  const AppUpdate& update = *a.s.update;
  if (update.coming()) f.progress(update.percent(), update.comingText());
  if (update.ready()) f.notice(Tone::ok, Icon::checkmark, update.readyText());
  for (const string& why : {update.error(), update.problem}) {
    if (!why.empty()) f.notice(Tone::warn, Icon::info, why);
  }
}

// Opens GitHub's form for a new issue in the browser. Nothing but the version is filled in, and nothing is sent.
void SettingsPage::report() {
  a.s.core->call("link:open",
      {core::build().repoUrl + "/issues/new?title=Native%20beta%20" + core::build().version + "%3A%20"});
}

void SettingsPage::drawUpdates(Flow& f) {
  f.heading(text::updates);
  f.text(string(text::current) + ": " + core::build().version, {.copyable = true});
  if (core::build().beta) f.notice(Tone::accent, Icon::info, string(beta::kTitle) + ". " + beta::kNote);
  if (core::build().privateEdition) {
    f.text(edition().updatesNote(), {.tone = Tone::plain, .below = 0});
    return;
  }
  AppUpdate& update = *a.s.update;
  if (core::build().beta) {
    f.text(beta::kUpdates);
  } else {
    f.text(text::auto_);
    drawChannel(f);
  }
  const string last = a.s.settings.lastCheck;
  f.text(string(text::lastChecked) + ": " + (last.empty() ? text::never : when(last)));
  if (const string who = update.signedText(); !who.empty())
    f.text(who, {.tone = update.isSigned() ? Tone::muted : Tone::warn});
  drawUpdateState(f);
  const ButtonStyle check{.look = Look::primary, .disabled = update.checking, .busy = update.checking};
  const ButtonStyle restart{.disabled = update.restarting, .busy = update.restarting};
  if (f.button(hash("check-updates"), text::check, check)) update.check();
  if (update.ready() && f.button(hash("restart-update"), text::restart, restart)) update.restart();
  if (core::build().beta && f.button(hash("report-problem"), beta::kReport)) report();
}

void SettingsPage::drawTourCard(Flow& f) {
  f.heading(copy::tour::replay);
  f.text(copy::tour::replayNote);
  if (f.button(hash("replay-tour"), copy::tour::replay)) a.startTour();
}

float SettingsPage::draw(float x, float y, float w) {
  models_.follow(os::utf8(a.s.settings.modelsDir));
  engine_.follow(os::utf8(a.s.settings.engineDir));
  port_.follow(std::to_string(a.s.settings.port));
  a.header(y, x, w, text::eyebrow, text::title, "", 14);

  const char* extra = edition().settingsTab();
  if (!extra && tab_ == more) tab_ = general;
  std::vector<string> tabs = {text::general, text::updates};
  if (extra) tabs.push_back(extra);

  Flow f(a.u, x, y, w);
  if (const int picked = f.tabs(hash("settings-tabs"), tabs, tab_); picked >= 0 && picked != tab_) {
    tab_ = picked;
    said_.clear();
  }
  f.card(hash("settings-card"), [&](Flow& c) {
    if (tab_ == general) drawGeneral(c);
    if (tab_ == updates) drawUpdates(c);
    if (tab_ == more) edition().settings(a, c);
  });
  Flow tour(a.u, x, f.bottom(), w);
  tour.card(hash("tour-card"), [&](Flow& c) { drawTourCard(c); }, {.below = 0});
  return tour.bottom();
}

}  // namespace

std::unique_ptr<Page> makeSettings(App& a) { return std::make_unique<SettingsPage>(a); }

}  // namespace app
