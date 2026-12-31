#include "build.h"

#include <algorithm>

using std::string;

namespace app {

namespace text = copy::build;
using ui::CardStyle;
using ui::Flow;
using ui::Rect;
using ui::Tone;

namespace {

bool whole(const Field& f) {
  const string s = trim(f.get());
  return !s.empty() && s.size() < 7 && std::all_of(s.begin(), s.end(), [](char c) { return c >= '0' && c <= '9'; });
}

// What went wrong with a call: it could not be made, or it says so itself.
string problem(const Json& v, const string& error, const char* otherwise) {
  return !error.empty() ? error : v["ok"].boolean() ? "" : v["error"].string(otherwise);
}

}  // namespace

void BuildPage::ask() {
  a.s.core->call("build:snapshot", {}, [this](const Json& v, const string& error) {
    if (error.empty()) run_.set(v);
    a.u.again();
  });
}

void BuildPage::askReports() {
  a.s.core->call("build:reports", {}, [this](const Json& v, const string& error) {
    reportsKnown_ = true;
    reportsWhy_ = error;
    reports_.clear();
    for (const Json& r : v.items())
      reports_.push_back({r["file"].string(), r["recipe"].string(), r["finishedAt"].string(), r["pass"].boolean()});
    a.u.again();
  });
}

void BuildPage::open() {
  if (with().empty()) a.s.buildWith = "copilot";
  a.s.forgetFailedModels();
  ask();
  askReports();
  signin_.open();
}

void BuildPage::pushed(const string& channel, const Json& value) {
  if (channel != "build-stream") return;
  ask();
  if (value["kind"].string() == "exit") askReports();
}

void BuildPage::tick() {
  if (!a.s.recipe(recipe_)) recipe_ = a.s.recipes.empty() ? "" : a.s.recipes[0].id;
  if (needsSignIn_ && signin_.signedIn()) {
    needsSignIn_ = false;
    formWhy_.clear();
  }
}

void BuildPage::launch(bool dryRun, bool tuneSpeed) {
  const bool local = with() == "local", script = with() == "script";
  BuildAsk q;
  q.recipe = recipe_;
  q.with = with();
  q.model = model_;
  q.builder = builder_;
  if (const auto best = a.s.bestBuilder(recipe_); builder_ == "auto") q.builder = best ? best->id : "";
  q.mode = mode_;
  q.attempts = trim(attempts_.get());
  q.minutes = trim(minutes_.get());
  q.dryRun = dryRun;
  q.tuneSpeed = tuneSpeed;
  formWhy_ = !a.s.recipe(recipe_) ? text::pickRecipe
      : local && q.builder.empty() ? (a.s.budgetKnown ? text::autoBuilderNoneStart : text::autoBuilderReading)
      : local && q.builder == recipe_ ? text::builderIsTarget
      : !whole(minutes_) || (!script && !whole(attempts_)) ? text::wholeNumbers : "";
  if (!formWhy_.empty()) return;
  blocked_ = slowKept_ = false;
  openWhy_.clear();
  starting_ = true;
  a.s.core->call("build:start", {q.json()}, [this](const Json& v, const string& error) {
    starting_ = false;
    formWhy_ = problem(v, error, text::couldNotStart);
    blocked_ = v["smartAppControl"].boolean();
    needsSignIn_ = v["needsSignIn"].boolean();
    if (blocked_) formWhy_.clear();  // the box below says it, with what to do
    if (formWhy_.empty() && !blocked_) a.u.scrollTo(hash("main"), 0);
    ask();
  });
}

void BuildPage::again(const std::function<void()>& then) {
  a.s.core->call("build:reset", {}, [this, then](const Json& v, const string& error) {
    formWhy_ = problem(v, error, text::couldNotReset);
    if (formWhy_.empty() && then) then();
    ask();
  });
}

string BuildPage::titleOf(const string& id) const {
  const Recipe* r = a.s.recipe(id);
  return r ? r->title : id;
}

void BuildPage::openReport(const Report& item) {
  a.s.core->call("build:report", {item.file}, [this, title = titleOf(item.recipe)](const Json& v, const string& error) {
    reportsWhy_ = !error.empty() ? error : v ? "" : text::reportMissing;
    a.u.again();
    if (!reportsWhy_.empty()) return;
    report_ = v;
    a.drawer(title, true, [this](Rect at) {
      Flow f(a.u, at.x, at.y, at.w);
      drawReport(f, report_);
      return f.bottom() - at.y;
    });
  });
}

void BuildPage::openLog() {
  a.drawer(text::logTitle, false, [this](Rect at) {
    ui::Text& t = a.u.text(run_.log(), {12, 400, Face::mono, 19.2f}, at.w);
    a.u.copyable(hash("build-log"), t, at.x, at.y, a.u.t->text2);
    return t.h;
  });
}

// ---- the build

void BuildPage::live(Flow& f) {
  const bool stopping = run_.phase() == "stopping";
  f.card(hash("build-live"), [&](Flow& c) {
    const ButtonStyle stop{.look = Look::danger, .disabled = stopping, .icon = Icon::x}, log{.icon = Icon::logs};
    c.title(stopping ? text::stopping : text::working);
    c.right(a.u.buttonWidth(text::stop, stop) + 8 + a.u.buttonWidth(text::progressLog, log));
    if (c.button(hash("build-stop"), text::stop, stop))
      a.s.core->call("build:stop", {}, [this](const Json&, const string&) { ask(); });
    if (c.button(hash("build-log-open"), text::progressLog, log)) openLog();
    c.text(run_.by() + " does the setup. Each measurement is checked here.");
    drawBuildBars(c, run_.timeline());
    if (run_.timeline().report) drawChecks(c, run_.timeline().report);
    drawSteps(c, run_.timeline());
  });
}

void BuildPage::passed(Flow& f) {
  f.card(hash("build-result"), [&](Flow& c) {
    drawMark(c, Icon::checkmark, Tone::ok);
    c.heading(text::met);
    c.text(run_.timeline().done["summary"].string());
    if (c.button(hash("build-open"), text::open, {.look = Look::primary, .icon = Icon::copilot})) {
      a.s.core->call("copilot:open", {}, [this](const Json& v, const string& error) {
        openWhy_ = problem(v, error, text::couldNotOpen);
        a.u.again();
      });
    }
    if (c.button(hash("build-again"), text::back)) again({});
    if (!openWhy_.empty()) c.text(openWhy_, {.tone = Tone::warn});
  });
  for (const Json& check : run_.timeline().report["gates"].items()) {
    if (check["status"].string() == "warn") return slow(f, check);
  }
}

void BuildPage::slow(Flow& f, const Json& check) {
  namespace t = text::slow;
  f.card(hash("build-slow"), [&](Flow& c) {
    c.heading(t::title);
    c.text(check["detail"].string());
    if (slowKept_) return c.text(t::kept);
    c.text(t::body);
    if (c.button(hash("build-slow-keep"), t::keep, {.look = Look::primary, .icon = Icon::checkmark})) slowKept_ = true;
    if (with() == "script") return c.text(t::scriptNote, {.size = 12.5f});
    if (c.button(hash("build-slow-tune"), with() == "local" ? t::tuneLocal : t::tune, {.icon = Icon::wand}))
      again([this] { launch(false, true); });
    c.text(t::tuneNote, {.size = 12.5f});
  });
}

void BuildPage::ended(Flow& f) {
  const bool dry = run_.phase() == "dry-run", failed = run_.phase() == "failed";
  if (failed && run_.blocked()) f.card(hash("build-blocked"), [&](Flow& c) { blocked(c); });
  f.card(hash("build-result"), [&](Flow& c) {
    if (!dry) drawMark(c, failed ? Icon::x : Icon::circle, failed ? Tone::danger : Tone::muted);
    c.heading(failed ? text::missed : dry ? text::dryTitle : text::stopped);
    c.text(failed ? run_.why() : dry ? text::dryBody : "You stopped the build. A download goes on where it was when you start again.");
    if (!dry) {
      c.heading(text::undone, 14, 4);
      const std::vector<Json>& all = run_.timeline().rollbacks;
      if (all.empty()) c.text(text::noRollback);
      for (const Json& one : all) {
        const int n = one["reverted"].integer(0);
        c.text(n == 0 ? string(text::nothingUndone) : n == 1 ? string(text::undoneOne)
            : text::undoneMany(std::to_string(n)));
      }
    }
    if (c.button(hash("build-again"), dry ? text::back : text::tryAgain,
        {.icon = dry ? Icon::back : Icon::retry})) again({});
  });
}

void BuildPage::steps(Flow& f) {
  if (run_.timeline().entries.empty()) return;
  f.card(hash("build-steps"), [&](Flow& c) {
    const ButtonStyle log{.icon = Icon::logs};
    c.title(text::happened);
    c.right(a.u.buttonWidth(text::progressLog, log));
    if (c.button(hash("build-log-open"), text::progressLog, log)) openLog();
    drawSteps(c, run_.timeline());
  });
}

void BuildPage::result(Flow& f) {
  if (run_.phase() == "idle") return;
  run_.phase() == "success" ? passed(f) : ended(f);
  if (run_.timeline().report) {
    f.card(hash("build-measured"), [&](Flow& c) {
      c.heading(text::measurements, 15, 12);
      drawChecks(c, run_.timeline().report);
    });
  }
  steps(f);
}

void BuildPage::reports(Flow& f) {
  f.card(hash("build-reports"), [&](Flow& c) {
    c.heading(text::reports, 15, 10);
    if (!reportsKnown_) return c.text(text::reportsReading);
    if (!reportsWhy_.empty()) c.text(reportsWhy_, {.tone = Tone::warn});
    if (reports_.empty() && reportsWhy_.empty()) c.text(text::reportsEmpty);
    const Theme& t = *a.u.t;
    for (const Report& r : reports_) {
      const string title = titleOf(r.recipe), at = when(r.finishedAt);
      const char* word = r.pass ? text::passed : text::failed;
      const Id id = hash("build-report", r.file);
      const Rect row = c.place(c.w, 44);
      const bool open = a.u.touch(id, row, ui::Role::button, title + ", " + word + ", " + at);
      a.u.fill(row, a.u.hot(id) ? t.surface2 : t.surface, 9);
      a.u.border(row, t.border, 9);
      ui::Text& day = a.u.text(at, {12.5f, 400, Face::body, 20, 0, true});
      const float left = row.r() - 40 - day.w;
      a.u.draw(day, left, row.y + 12, t.muted);
      a.u.icon(Icon::chevron, row.r() - 28, row.y + 14, 16, t.subtle);
      const float mark = left - 16 - a.u.measure(word, {12.5f, 600});
      a.u.label(word, mark, row.y + 12, {12.5f, 600, Face::body, 20}, r.pass ? t.ok : t.danger);
      a.u.label(title, row.x + 14, row.y + 12, {13.5f, 500, Face::body, 20}, t.text, mark - row.x - 30);
      a.u.focusRing(id, row, 9);
      c.gap(6);
      if (open) openReport(r);
    }
  });
}

float BuildPage::draw(float x, float y, float w) {
  a.header(y, x, w, text::eyebrow, text::title, text::desc);
  Flow f(a.u, x, y, w);
  if (run_.live()) {
    live(f);
  } else {
    result(f);
    setup(f);
    if (with() == "copilot") signin_.draw(f, needsSignIn_);
  }
  reports(f);
  return f.bottom();
}

std::unique_ptr<Page> makeBuild(App& a) { return std::make_unique<BuildPage>(a); }

}  // namespace app
