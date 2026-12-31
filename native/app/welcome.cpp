// Get started: five setup paths, and the local-model path that downloads the best measured builder for this PC.
#include <algorithm>
#include <iterator>

#include "app.h"
#include "flow.h"
#include "system.h"

using std::string;

namespace app {
namespace {

namespace text = copy::welcome;
using ui::Flow;
using ui::Tone;

struct Bytes { double got = 0, total = 0; };
// What is on disk or arriving now, for the download bar. The same sum the Models page shows.
Bytes recipeBytes(const Recipe& r, const Store& s) {
  Bytes b;
  for (const auto& f : r.files) {
    b.total += f.size;
    const auto file = s.files.find(f.saveAs);
    const auto live = s.progress.find(r.id + ":" + f.saveAs);
    const double part = file == s.files.end() ? 0 : file->second.present ? f.size : file->second.partial;
    const double now = live == s.progress.end() || live->second.state.empty() ? 0 : live->second.received;
    b.got += file != s.files.end() && file->second.present ? f.size : std::max(part, now);
  }
  return b;
}

class WelcomePage : public Page {
 public:
  using Page::Page;
  void open() override;
  void tick() override;
  float draw(float x, float y, float w) override;

 private:
  enum class Path { none, copilot, local, guided, manual, existing };
  enum class Step { idle, engine, download, configure, hermes, done, failed };
  enum class Mark { waiting, running, ok, fail };
  static constexpr Step kOrder[] = {Step::engine, Step::download, Step::configure, Step::hermes, Step::done};

  void statusStrip(Flow& f);
  void choose(Flow& f);
  void option(Flow& f, Path id, const char* name, const char* title, const char* body, const char* const* firstMeta,
      const char* const* lastMeta, bool badge);
  void pathCopilot(Flow& f);
  void pathLocal(Flow& f);
  void pathGuided(Flow& f);
  void pathManual(Flow& f);
  void pathExisting(Flow& f);
  void refreshPick();
  bool running() const { return step_ != Step::idle && step_ != Step::done && step_ != Step::failed; }
  bool publishToHermes() const { return hermesWanted_ && hermesInstalled_; }
  void start();
  void fail(Step at, const string& message);
  void configure();
  void publishHermes();
  void finish();
  Mark rowState(Step row) const;
  void row(Flow& f, Step id, const string& waiting, const string& doneText);
  const char* stepText(int i) const;

  Path path_ = Path::none;
  bool pathView_ = false;
  Step step_ = Step::idle, failedAt_ = Step::idle;
  string problem_, hermesNote_, hermesError_, hermesDefault_;
  bool hermesWanted_ = true, hermesReading_ = false, hermesKnown_ = false, hermesInstalled_ = false;
  string pickId_, pickScore_;
  double pickBytes_ = 0;
  bool pickKnown_ = false, budgetSettled_ = false;
  size_t pickFingerprint_ = 0;
  ULONGLONG openAt_ = 0;
  int copied_ = -1;
  ULONGLONG copiedAt_ = 0;
};

void WelcomePage::open() {
  openAt_ = GetTickCount64();
  a.s.care->refresh();
  if (hermesReading_) return;
  hermesReading_ = true;
  hermesError_.clear();
  a.s.core->call("hermes:status", {}, [this](const Json& v, const string& error) {
    hermesReading_ = false;
    hermesError_ = error;
    hermesKnown_ = error.empty();
    hermesInstalled_ = error.empty() && v["installed"].boolean();
    hermesDefault_ = error.empty() ? v["hermesDefault"]["model"].string() : string();
    a.u.again();
  });
}

void WelcomePage::refreshPick() {
  const Store& s = a.s;
  size_t fingerprint = s.recipes.size() + s.downloaded().size() * 1315423911u;
  if (s.catalogDate.size() > 0) fingerprint ^= std::hash<string>{}(s.catalogDate);
  if (s.budget) fingerprint ^= std::hash<double>{}(s.budget->budgetGB) + 1;
  if (fingerprint == pickFingerprint_) return;
  pickFingerprint_ = fingerprint;
  pickKnown_ = false;
  pickId_.clear();
  if (!s.budget) return;
  const std::vector<Builder> advice = recommendBuilders(s.recipes, s.budget);
  if (advice.empty()) return;
  pickKnown_ = true;
  pickId_ = advice.front().id;
  pickScore_ = advice.front().score;
  if (const Recipe* r = s.recipe(pickId_)) pickBytes_ = r->size();
}

void WelcomePage::tick() {
  refreshPick();
  if (!a.s.budget && GetTickCount64() - openAt_ > 3000) budgetSettled_ = true;
  if (a.s.budget) budgetSettled_ = true;
  if (copied_ >= 0 && GetTickCount64() - copiedAt_ > 1800) {
    copied_ = -1;
    a.u.again();
  }
  if (step_ == Step::engine && !a.s.care->installing) {
    if (a.s.care->present) {
      step_ = Step::download;
      const Recipe* r = a.s.recipe(pickId_);
      if (r && !a.s.isDone(*r)) a.s.download(*r);
      else configure();
    } else {
      fail(Step::engine, text::localPath::engineFailed);
    }
  } else if (step_ == Step::download) {
    const Recipe* r = a.s.recipe(pickId_);
    if (r && a.s.isDone(*r)) {
      configure();
    } else if (r) {
      const auto problem = a.s.problems.find(r->id);
      if (problem != a.s.problems.end() && !problem->second.empty()) fail(Step::download, problem->second);
    }
  }
}

void WelcomePage::start() {
  if (running() || !pickKnown_) return;
  const Recipe* r = a.s.recipe(pickId_);
  if (!r) return;
  problem_.clear();
  hermesNote_.clear();
  failedAt_ = Step::idle;
  if (!a.s.care->present) {
    step_ = Step::engine;
    a.s.care->refresh();
    a.s.care->download();
  } else if (!a.s.isDone(*r)) {
    step_ = Step::download;
    a.s.download(*r);
  } else {
    configure();
  }
  a.u.again();
}

void WelcomePage::fail(Step at, const string& message) {
  failedAt_ = at;
  problem_ = message;
  step_ = Step::failed;
  a.u.again();
}

void WelcomePage::configure() {
  step_ = Step::configure;
  a.s.buildWith = "local";
  a.s.saveState();
  if (publishToHermes()) {
    step_ = Step::hermes;
    publishHermes();
  } else {
    finish();
  }
}

void WelcomePage::publishHermes() {
  a.s.hermes->publish(hermesDefault_.empty() ? pickId_ : string(), [this](const string& error) {
    if (!error.empty()) hermesNote_ = text::localPath::hermesFailed;
    finish();
  });
}

void WelcomePage::finish() {
  step_ = Step::done;
  a.s.refreshSetup();
  a.u.again();
}

WelcomePage::Mark WelcomePage::rowState(Step row) const {
  auto before = [](Step row, Step at) {
    int r = -1, b = -1;
    for (size_t i = 0; i < std::size(kOrder); i++) {
      if (kOrder[i] == row) r = static_cast<int>(i);
      if (kOrder[i] == at) b = static_cast<int>(i);
    }
    return r >= 0 && b >= 0 && r < b;
  };
  if (step_ == Step::failed) return row == failedAt_ ? Mark::fail : before(row, failedAt_) ? Mark::ok : Mark::waiting;
  if (step_ == Step::done) return Mark::ok;
  if (step_ == Step::idle) return Mark::waiting;
  if (row == step_) return Mark::running;
  return before(row, step_) ? Mark::ok : Mark::waiting;
}

void WelcomePage::row(Flow& f, Step id, const string& waiting, const string& doneText) {
  const Mark state = rowState(id);
  const bool ok = state == Mark::ok;
  if (state == Mark::running) f.spinner();
  else f.icon(state == Mark::ok ? Icon::circleCheck : state == Mark::fail ? Icon::x : Icon::circle, ok ? Tone::ok
      : state == Mark::fail ? Tone::warn : Tone::muted, 15);
  f.words(ok ? doneText : waiting, {.tone = Tone::plain, .size = 13.5f});
}

const char* WelcomePage::stepText(int i) const {
  switch (i) {
    case 0: return text::guidedPath::steps::check;
    case 1: return text::guidedPath::steps::essentials;
    case 2: return text::guidedPath::steps::engine;
    case 3: return text::guidedPath::steps::models;
    default: return text::guidedPath::steps::copilot;
  }
}

void WelcomePage::statusStrip(Flow& f) {
  int done = 0;
  for (const char* id : kSetupSteps) done += a.s.stepDone(id) ? 1 : 0;
  f.card(ui::hash("welcome-status"), [&](Flow& c) {
    for (int i = 0; i < 5; i++) {
      const bool ok = a.s.stepDone(kSetupSteps[i]);
      c.chip(kSetupLabels[i], ok ? Tone::ok : Tone::plain, ok ? Icon::circleCheck : Icon::circle);
    }
    c.words(std::to_string(done) + "/5", {.tone = Tone::muted, .size = 13.5f});
  });
}

void WelcomePage::option(Flow& f, Path id, const char* name, const char* title, const char* body,
    const char* const* firstMeta, const char* const* lastMeta, bool badge) {
  const bool on = path_ == id;
  f.card(ui::hash("welcome-opt", name), [&](Flow& c) {
    c.words(title, {.tone = Tone::plain, .size = 15, .weight = 600});
    if (badge)
      c.chip(id == Path::copilot ? text::recommended : text::noSignIn, id == Path::copilot ? Tone::ok : Tone::info);
    c.text(body);
    string metaLine;
    for (auto m = firstMeta; m != lastMeta; m++) metaLine += (metaLine.empty() ? "" : " · ") + string(*m);
    if (!metaLine.empty()) c.text(metaLine, {.size = 12.5f});
    string say = string(on ? "Chosen: " : "Choose ") + title;
    ButtonStyle b;
    b.say = say.c_str();
    if (on) {
      b.disabled = true;
      b.icon = Icon::checkmark;
    }
    if (c.button(ui::hash("welcome-pick", name), on ? say : "Choose", b)) path_ = id;
  });
}

void WelcomePage::choose(Flow& f) {
  f.heading(text::choose, 17);
  option(f, Path::copilot, "copilot", text::options::copilot::title, text::options::copilot::body,
      std::begin(text::options::copilot::meta), std::end(text::options::copilot::meta), true);
  option(f, Path::local, "local", text::options::local::title, text::options::local::body,
      std::begin(text::options::local::meta), std::end(text::options::local::meta), true);
  option(f, Path::guided, "guided", text::options::guided::title, text::options::guided::body,
      std::begin(text::options::guided::meta), std::end(text::options::guided::meta), false);
  option(f, Path::manual, "manual", text::options::manual::title, text::options::manual::body,
      std::begin(text::options::manual::meta), std::end(text::options::manual::meta), false);
  option(f, Path::existing, "existing", text::options::existing::title, text::options::existing::body,
      std::begin(text::options::existing::meta), std::end(text::options::existing::meta), false);
  ButtonStyle explore;
  explore.look = Look::ghost;
  if (f.button(ui::hash("welcome-explore"), text::explore, explore)) a.go("home");
  ButtonStyle guide;
  guide.look = Look::ghost;
  guide.icon = Icon::guide;
  ButtonStyle next;
  next.look = Look::primary;
  next.after = Icon::arrow;
  next.disabled = path_ == Path::none;
  const int hit = f.foot({{ui::hash("welcome-guide"), text::guide, guide},
      {ui::hash("welcome-continue"), text::continue_, next}});
  if (hit == 0) a.guideDrawer();
  else if (hit == 1) pathView_ = true;
}

void WelcomePage::pathCopilot(Flow& f) {
  namespace t = text::copilotPath;
  f.words(t::title, {.tone = Tone::plain, .size = 15, .weight = 600});
  f.text(t::lead);
  f.grid(ui::hash("welcome-copilot-facts"), 2, [&](int i, Flow& c) {
    if (i == 0) {
      c.heading(t::can);
      for (const char* item : t::canItems) {
        c.icon(Icon::checkmark, Tone::ok, 14);
        c.words(item, {});
      }
    } else {
      c.heading(t::cannot);
      for (const char* item : t::cannotItems) {
        c.icon(Icon::lock, Tone::muted, 14);
        c.words(item, {});
      }
    }
  });
  f.heading(t::needs);
  const bool cli = a.s.stepDone("essentials"), engine = a.s.stepDone("engine");
  f.entry(ui::hash("welcome-need-cli"), cli ? Icon::circleCheck : Icon::circle, cli ? Tone::ok : Tone::muted, cli
      ? t::needCli : t::needCliMissing, "");
  f.entry(ui::hash("welcome-need-engine"), engine ? Icon::circleCheck : Icon::circle, engine ? Tone::ok : Tone::muted,
      engine ? t::needEngine : t::needEngineMissing, "");
  ButtonStyle first;
  if (!cli && f.button(ui::hash("welcome-open-essentials"), t::installFirst, first)) a.go("essentials");
  if (!engine && f.button(ui::hash("welcome-open-engine"), t::engineFirst, first)) a.go("engine");
  ButtonStyle start;
  start.look = Look::primary;
  start.icon = Icon::wand;
  if (f.button(ui::hash("welcome-start-build"), t::start, start)) a.go("build");
}

void WelcomePage::pathLocal(Flow& f) {
  namespace t = text::localPath;
  f.words(t::title, {.tone = Tone::plain, .size = 15, .weight = 600});
  f.text(t::lead);
  const Recipe* recipe = pickKnown_ ? a.s.recipe(pickId_) : nullptr;
  f.card(ui::hash("welcome-pick-card"), [&](Flow& c) {
    c.heading(t::pickTitle);
    if (!a.s.budget && !budgetSettled_) {
      c.spinner();
      c.words(t::reading, {});
    } else if (!recipe) {
      c.text(t::noneFits);
    } else {
      c.words(recipe->title, {.tone = Tone::plain, .size = 15, .weight = 600});
      c.text(t::pickMeta(fmtGB(pickBytes_), pickScore_));
    }
  });
  f.grid(ui::hash("welcome-local-facts"), 2, [&](int i, Flow& c) {
    if (i == 0) {
      c.heading(t::does);
      for (const char* item : t::doesItems) {
        c.icon(Icon::checkmark, Tone::ok, 14);
        c.words(item, {});
      }
    } else {
      c.heading(t::same);
      for (const char* item : t::sameItems) {
        c.icon(Icon::lock, Tone::muted, 14);
        c.words(item, {});
      }
    }
  });
  f.heading(t::hermesQ);
  const std::vector<string> hermesTabs = {t::hermesYes, t::hermesNo};
  if (int picked = f.tabs(ui::hash("welcome-hermes"), hermesTabs, hermesWanted_ ? 0 : 1); picked >= 0)
    hermesWanted_ = picked == 0;
  string hermesLine;
  if (hermesReading_ && !hermesKnown_) hermesLine = t::hermesReading;
  else if (hermesKnown_ && !hermesInstalled_) hermesLine = t::hermesMissing;
  else if (hermesKnown_ && !hermesDefault_.empty()) hermesLine = t::hermesKeeps(hermesDefault_);
  else if (hermesKnown_ && recipe) hermesLine = t::hermesStarts(recipe->title);
  if (!hermesLine.empty()) f.text(hermesLine, {.size = 12.5f});
  if (!hermesError_.empty()) f.notice(Tone::warn, Icon::info, hermesError_);
  if (recipe && step_ != Step::idle) {
    f.card(ui::hash("welcome-steps"), [&](Flow& c) {
      row(c, Step::engine, t::stepEngine, t::stepEngineDone);
      const Bytes b = recipeBytes(*recipe, a.s);
      const double pct = b.total > 0 ? b.got / b.total * 100 : 0;
      if (step_ == Step::download && b.total > 0)
        c.progress(pct, t::stepDownload(recipe->title), fmtGB(b.got) + " / " + fmtGB(b.total));
      row(c, Step::download, t::stepDownload(recipe->title), t::stepDownloaded(recipe->title));
      row(c, Step::configure, t::stepConfigure, t::stepConfigure);
      if (publishToHermes()) row(c, Step::hermes, t::stepHermes, t::stepHermes);
    });
  }
  if (!problem_.empty()) f.notice(Tone::warn, Icon::info, problem_);
  if (!hermesNote_.empty()) f.notice(Tone::warn, Icon::info, hermesNote_);
  if (step_ == Step::done) f.notice(Tone::ok, Icon::circleCheck, t::done);
  ButtonStyle primary;
  primary.look = Look::primary;
  primary.icon = Icon::download;
  primary.busy = primary.disabled = running() || !recipe;
  if (step_ == Step::done) {
    if (publishToHermes() && hermesNote_.empty() && f.button(ui::hash("welcome-open-hermes"), t::openHermes, primary)) {
      a.s.core->call("hermes:open", {}, [this](const Json&, const string& error) {
        if (!error.empty()) hermesNote_ = error;
        a.u.again();
      });
    }
    ButtonStyle build;
    build.look = Look::primary;
    build.icon = Icon::wand;
    if (f.button(ui::hash("welcome-open-build"), t::openBuild, build)) a.go("build");
  } else if (f.button(ui::hash("welcome-start"), running() ? t::working : step_ == Step::failed ? t::tryAgain
      : t::start, primary)) {
    start();
  }
}

void WelcomePage::pathGuided(Flow& f) {
  namespace t = text::guidedPath;
  f.words(t::title, {.tone = Tone::plain, .size = 15, .weight = 600});
  f.text(t::lead);
  int next = -1;
  for (int i = 0; i < 5; i++) {
    if (!a.s.stepDone(kSetupSteps[i])) {
      next = i;
      break;
    }
  }
  f.card(ui::hash("welcome-guided"), [&](Flow& c) {
    for (int i = 0; i < 5; i++) {
      const bool done = a.s.stepDone(kSetupSteps[i]);
      const bool isNext = i == next;
      c.entry(ui::hash("welcome-step", kSetupSteps[i]), done ? Icon::checkmark : Icon::circle, done ? Tone::ok
          : Tone::muted, string(kSetupLabels[i]) + (isNext ? string(" ") + t::next : ""), stepText(i));
      ButtonStyle b;
      if (isNext) b.look = Look::primary;
      string say = string(done ? t::redo : t::open) + " " + kSetupLabels[i];
      b.say = say.c_str();
      if (c.button(ui::hash("welcome-open", kSetupSteps[i]), done ? t::redo : t::open, b)) a.go(kSetupSteps[i]);
    }
  });
  if (next < 0) {
    f.notice(Tone::ok, Icon::circleCheck, t::allDone);
    ButtonStyle home;
    home.look = Look::primary;
    if (f.button(ui::hash("welcome-guided-home"), t::openCopilot, home)) a.go("home");
  }
}

void WelcomePage::pathManual(Flow& f) {
  namespace t = text::manualPath;
  f.words(t::title, {.tone = Tone::plain, .size = 15, .weight = 600});
  f.text(t::lead);
  int index = 0;
  for (const auto& step : t::steps) {
    const int at = index++;
    f.card(ui::hashOn("welcome-cmd", at), [&](Flow& c) {
      c.words(step.title, {.tone = Tone::plain, .size = 15, .weight = 600});
      c.text(step.cmd, {.mono = true, .copyable = true});
      c.text(step.note, {.size = 12.5f});
      const bool copied = copied_ == at;
      ButtonStyle b;
      b.sm = true;
      b.icon = copied ? Icon::checkmark : Icon::copy;
      string say = string(t::copy) + ": " + step.cmd;
      b.say = say.c_str();
      if (c.button(ui::hashOn("welcome-copy", at), copied ? t::copied : t::copy, b)) {
        sys::copyText(os::wide(step.cmd));
        copied_ = at;
        copiedAt_ = GetTickCount64();
      }
    });
  }
}

void WelcomePage::pathExisting(Flow& f) {
  namespace t = text::existingPath;
  f.words(t::title, {.tone = Tone::plain, .size = 15, .weight = 600});
  f.text(t::lead);
  f.text(t::then, {.tone = Tone::muted});
  ButtonStyle connect;
  connect.icon = Icon::copilot;
  if (f.button(ui::hash("welcome-existing-connect"), t::connect, connect)) a.go("copilot");
  ButtonStyle open;
  open.look = Look::primary;
  open.icon = Icon::library;
  if (f.button(ui::hash("welcome-existing-open"), t::open, open)) a.go("library");
}

float WelcomePage::draw(float x, float y, float w) {
  refreshPick();
  a.header(y, x, w, text::eyebrow, text::title, text::intro);
  Flow f(a.u, x, y, w);
  statusStrip(f);
  if (!pathView_ || path_ == Path::none) {
    choose(f);
    return f.bottom();
  }
  ButtonStyle back;
  back.look = Look::ghost;
  back.icon = Icon::back;
  if (f.button(ui::hash("welcome-back"), text::back, back)) pathView_ = false;
  switch (path_) {
    case Path::copilot: pathCopilot(f); break;
    case Path::local: pathLocal(f); break;
    case Path::guided: pathGuided(f); break;
    case Path::manual: pathManual(f); break;
    default: pathExisting(f); break;
  }
  return f.bottom();
}

}  // namespace

std::unique_ptr<Page> makeWelcome(App& a) { return std::make_unique<WelcomePage>(a); }

}  // namespace app
