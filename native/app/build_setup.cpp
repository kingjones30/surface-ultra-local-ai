// Build with Copilot: the form.
#include <algorithm>

#include "build.h"

using std::string;

namespace app {

namespace text = copy::build;
using ui::Flow;
using ui::Rect;
using ui::TextStyle;
using ui::Tone;

namespace {

constexpr TextStyle kNote{.size = 12.5f, .below = 16};

// Three words that a list of settings knows by name.
void pick(Flow& f, const char* id, const char* name, const char* const (&words)[3], const char* const (&names)[3],
    string& now) {
  const auto at = std::find(std::begin(names), std::end(names), now) - std::begin(names);
  const int picked = f.segmented(hash(id), name, {words[0], words[1], words[2]}, static_cast<int>(at % 3));
  if (picked >= 0) now = names[picked];
}

}  // namespace

void BuildPage::blocked(Flow& f) {
  f.heading(text::sacTitle, 15, 6, Icon::shield);
  f.text(text::sacBody);
  int n = 0;
  for (const char* step : text::sacSteps) f.text(std::to_string(++n) + ". " + step, {.tone = Tone::soft, .below = 4});
  f.gap(8);
  f.text(text::sacNote, kNote);
  if (f.button(hash("build-blocked-open"), text::sacOpen, {.look = Look::primary, .icon = Icon::shield})) {
    a.s.core->call("engine:open-smart-app-control", {}, [this](const Json& v, const string& error) {
      blockedWhy_ = error.empty() && v["ok"].boolean() ? "" : text::sacOpenFailed;
      a.u.again();
    });
  }
  if (f.button(hash("build-blocked-check"), checking_ ? text::sacChecking : text::sacCheck,
          {.disabled = checking_, .busy = checking_, .icon = Icon::retry})) {
    checking_ = true;
    a.s.core->call("engine:smart-app-control", {}, [this](const Json& v, const string& error) {
      checking_ = false;
      clear_ = error.empty() && !v["blocked"].boolean();
      blockedWhy_ = clear_ ? text::sacClear : error.empty() ? text::sacStillOn : error;
      a.u.again();
    });
  }
  if (!blockedWhy_.empty()) f.text(blockedWhy_, {.tone = clear_ ? Tone::ok : Tone::warn});
}

void BuildPage::recipe(Flow& f, const Recipe& r) {
  f.card(hash("build-recipe-card"), [&](Flow& c) {
    const Rect mark = c.place(38, 38);
    a.tile(r, mark.x, mark.y, 38);
    c.title(r.title);
    c.text(r.summary);
    if (!r.highlight.empty()) c.chip(r.highlight, Tone::accent, Icon::gauge);
    c.chip(text::toDownload(fmtGB(r.size())), Tone::plain, Icon::disk);
    c.chip(text::memory(number(r.memoryGB)), Tone::plain, Icon::memory);
  }, {.pad = 16});
}

void BuildPage::copilotModel(Flow& f) {
  const auto& all = a.s.copilotModels;
  a.s.askCopilotModels();
  const Picks picks = copilotPicks(a.s, text::modelAuto);
  picks.pick(f.choice(hash("build-model"), text::model, picks.items, picks.at(model_)), model_);
  f.gap(-8);
  if (all.state == all.failed) f.text(all.why.empty() ? text::modelsError : all.why,
      {.tone = Tone::warn, .size = 12.5f});
  else f.text(all.state == all.ready ? text::modelNote : text::modelsReading, kNote);
}

void BuildPage::localModel(Flow& f) {
  const std::vector<Builder> tested = recommendBuilders(a.s.recipes, a.s.budget);
  const auto best = a.s.bestBuilder(recipe_);
  const Recipe* automatic = best ? a.s.recipe(best->id) : nullptr;
  Picks picks;
  picks.add(automatic ? text::autoBuilder(automatic->title)
      : a.s.budgetKnown ? string(text::autoBuilderNone) : text::autoBuilderReading, "auto");
  if (automatic)
    picks.group(a.s.budget ? text::recommendedForPc(number(a.s.budget->budgetGB)) : text::recommendedUnknownPc);
  const auto offer = [&](const Recipe& r, const string& name) {
    if (r.id != recipe_ && std::find(picks.ids.begin(), picks.ids.end(), r.id) == picks.ids.end()) picks.add(name,
        r.id);
  };
  for (const Builder& b : tested)
    if (const Recipe* r = a.s.recipe(b.id)) offer(*r, r->title);
  if (automatic) picks.group(text::notMeasuredYet);
  for (const Recipe* r : a.s.downloaded()) offer(*r, r->title);
  for (const Recipe& r : a.s.recipes) offer(r, r.title + " (" + text::notDownloaded + ")");

  picks.pick(f.choice(hash("build-builder"), text::builderModel, picks.items, picks.at(builder_)), builder_);
  f.gap(-8);
  const string later = string(" ") + text::builderDownloadsWhenNeeded;
  f.text(builder_ == "auto" && automatic ? text::recommendedForThisPc(automatic->title, best->score) + later
      : automatic ? text::localNote + later : string(text::noVerifiedBuilder), kNote);
  const Recipe* chosen = builder_ == "auto" ? automatic : a.s.recipe(builder_);
  if (chosen && !a.s.isDone(*chosen)) f.text(text::suggestedDownload(chosen->title, fmtGB(chosen->size())), kNote);

  pick(f, "build-mode", text::builderMode, {text::autoMode, text::agentMode, text::guidedMode},
      {"auto", "agent", "guided"}, mode_);
  f.gap(-8);
  f.text(mode_ == "agent" ? text::agentModeBody : mode_ == "guided" ? text::guidedModeBody : text::autoModeBody, kNote);
}

void BuildPage::setup(Flow& f) {
  f.card(hash("build-setup"), [&](Flow& c) {
    c.heading(text::setup, 15, 10);
    if (a.s.recipes.empty()) return c.text(text::noRecipes);
    Picks picks;
    for (const Recipe& r : a.s.recipes) picks.add(r.title, r.id);
    picks.pick(c.choice(hash("build-recipe"), text::recipe, picks.items, picks.at(recipe_)), recipe_);
    recipe(c, *a.s.recipe(recipe_));

    const string was = with();
    pick(c, "build-with", text::buildWith, {text::copilotOption, text::localOption, text::scriptOption},
        {"copilot", "local", "script"}, a.s.buildWith);
    if (was != with()) {
      formWhy_.clear();
      a.s.saveState();
    }
    c.gap(-8);
    c.text(with() == "local" ? text::localOptionBody : with() == "script" ? text::scriptOptionBody
        : text::copilotOptionBody, kNote);
    if (with() == "copilot") copilotModel(c);
    if (with() == "local") localModel(c);

    const bool script = with() == "script";
    c.grid(hash("build-limits"), script ? 1 : 2, [&](int i, Flow& g) {
      if (i == 0) g.field(hash("build-minutes"), text::budget, minutes_);
      else g.field(hash("build-attempts"), text::attempts, attempts_);
    }, {.columns = 2, .plain = true});
    if (!formWhy_.empty()) c.notice(Tone::warn, Icon::info, formWhy_);
    if (blocked_) c.card(hash("build-blocked"), [&](Flow& g) { blocked(g); });
    if (starting_ && !a.s.engineThere) c.text(text::installingEngine);
    if (c.button(hash("build-start"), text::start,
            {.look = Look::primary, .disabled = starting_, .busy = starting_, .icon = Icon::wand}))
      launch(false);
    if (c.button(hash("build-dry"), text::dry, {.disabled = starting_})) launch(true);
    c.text(text::dryNote, {.size = 12.5f});
  });
}

}  // namespace app
