// AI engine: download it, update it, use one that is already there, or build it.
#include "app.h"
#include "flow.h"
#include "system.h"
using std::string;
namespace app {
namespace {
namespace text = copy::engine;
using ui::Flow;
using ui::Tone;
class EnginePage : public Page {
 public:
  using Page::Page;
  void open() override { a.s.care->refresh(); }
  float draw(float x, float y, float w) override;
 private:
  void status(Flow& f);
  void missing(Flow& f);
  void otherWays(Flow& f);
  void pickFolder();
  void build();
  bool advanced_ = false, building_ = false;
  string buildSaid_;
};

// A dialog has its own message loop, so it opens after this picture is finished.
void EnginePage::pickFolder() {
  sys::post([this] {
    const Json answer = sys::fileDialog(Json::object({{"title", text::folder},
        {"defaultPath", a.s.care->recommended}, {"directory", true}}),
        false);
    const Json& picked = answer["filePaths"];
    if (!answer["canceled"].boolean() && !picked.items().empty()) a.s.care->useFolder(picked[0].string());
  });
}

void EnginePage::build() {
  building_ = true;
  buildSaid_.clear();
  a.logsDrawer();
  a.s.core->call("script:run", {"Build-LlamaCpp.ps1", Json::array()},
      [this](const Json& code, const string& error) {
    building_ = false;
    buildSaid_ = !error.empty() ? error : code.integer(1) == 0 ? "The engine is built."
        : "The build did not finish. Logs says why.";
    a.s.care->refresh();
    a.u.again();
  });
}

void EnginePage::status(Flow& f) {
  EngineCare& e = *a.s.care;
  f.icon(Icon::checkmark, Tone::ok, 18);
  f.words(text::ready, {.tone = Tone::plain,.size = 15,.weight = 600});
  f.text(text::readyBody(e.dir) + (e.tag.empty() ? "" : " " + text::installedTag(e.tag)));
  if (e.newer) {
    f.gap(8);
    f.words(e.newerTag.empty() ? "A newer engine is ready" : "A newer engine is ready: " + e.newerTag,
        {.tone = Tone::plain,.size = 15,.weight = 600});
    f.chip(text::recommended, Tone::ok);
    f.text(text::updateBody);
    ButtonStyle b{.look = Look::primary,.big = true,.disabled = e.installing,.busy = e.installing,
        .icon = Icon::download,.iconSize = 18};
    if (f.button(hash("engine-update"), text::update, b)) e.update();
  }
  if (a.s.enginePublished && !e.byApp) f.text(text::notOurs);
}

void EnginePage::missing(Flow& f) {
  EngineCare& e = *a.s.care;
  f.words(text::missingTitle, {.tone = Tone::plain,.size = 15,.weight = 600});
  if (a.s.enginePublished) f.chip(text::recommended, Tone::ok);
  f.text(text::missingBody(e.dir.empty() ? os::utf8(a.s.settings.engineDir) : e.dir));
  if (!a.s.enginePublished) {
    f.text(text::unpublished, {.tone = Tone::warn});
    return;
  }
  ButtonStyle b{.look = Look::primary,.big = true,.disabled = e.installing,.busy = e.installing,
      .icon = Icon::download,.iconSize = 18};
  if (f.button(hash("engine-download"), text::download, b)) e.download();
}

void EnginePage::otherWays(Flow& f) {
  EngineCare& e = *a.s.care;
  f.grid(hash("engine-ways"), 2, [&](int i, Flow& c) {
    if (i == 0) {
      c.heading(text::haveTitle);
      c.text(text::haveBody);
      if (!e.recommended.empty()) c.text(text::recommendedFolder(e.recommended), {.size = 12.5f});
      if (c.button(hash("engine-pick"), text::choose,
          {.look = Look::primary,.disabled = e.installing,.icon = Icon::folder}))
        pickFolder();
      const bool elsewhere = !e.recommended.empty() && _stricmp(e.dir.c_str(), e.recommended.c_str()) != 0;
      if (elsewhere && c.button(hash("engine-recommended"), text::useRecommended, {.disabled = e.installing}))
        e.useRecommended();
    } else {
      c.heading(text::buildTitle);
      c.text(text::buildBody);
      if (!buildSaid_.empty()) c.text(buildSaid_, {.tone = Tone::plain});
      if (c.button(hash("engine-build"), text::build,
          {.disabled = e.installing || building_,.busy = building_,.icon = Icon::build}))
        build();
    }
  });
}

float EnginePage::draw(float x, float y, float w) {
  EngineCare& e = *a.s.care;
  a.header(y, x, w, text::eyebrow, text::title, text::desc);
  Flow f(a.u, x, y, w);
  f.card(hash("engine-card"), [&](Flow& c) {
    if (!e.known) {
      c.spinner();
      c.words("Looking for the engine…");
    } else if (e.present) { status(c); } else { missing(c); }
    if (e.installing) {
      c.gap(16);
      c.progress(e.percent, text::download, e.step);
    }
    if (!e.error.empty()) { c.text(e.error, {.tone = Tone::warn}); } else if (!e.said.empty()) {
      c.text(e.said, {.tone = Tone::ok,.weight = 600});
    }
  });
  if (f.button(hash("engine-advanced"), text::otherWays,
      {.look = Look::ghost,.icon = advanced_ ? Icon::chevronDown : Icon::chevron}))
    advanced_ = !advanced_;
  if (advanced_) otherWays(f);
  if (f.foot({{hash("engine-next"), text::continue_, {.look = Look::primary,.after = Icon::arrow}}}) == 0)
    a.go("models");
  return f.bottom();
}

}  // namespace

std::unique_ptr<Page> makeEngine(App& a) { return std::make_unique<EnginePage>(a); }
}  // namespace app
