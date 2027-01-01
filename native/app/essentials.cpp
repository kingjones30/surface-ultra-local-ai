// Setup step: the programs and the AI engine everything else runs on.
#include <map>
#include <optional>
#include <set>

#include "app.h"
#include "flow.h"

using std::string;

namespace app {
namespace {

namespace text = copy::essentials;
using ui::Flow;
using ui::Tone;

class EssentialsPage : public Page {
 public:
  using Page::Page;
  void open() override;
  void tick() override;
  float draw(float x, float y, float w) override;

 private:
  void refresh();
  void take(const Json& programs);
  void installOne(const string& id);
  void installEngine();
  void installAll();
  void nextAll();
  bool ready(const char* id) const;
  void wingetCell(Flow& c, const char* id, const char* label, const char* desc);
  void engineCell(Flow& c);

  std::map<string, std::optional<bool>> status_;  // not there: still asked; no value: winget did not say
  std::set<string> failed_;
  string busy_, problem_;
  size_t allAt_ = 0;
  bool engineWasInstalling_ = false, engineAll_ = false;
};

void EssentialsPage::open() {
  problem_.clear();
  a.s.care->refresh();
  refresh();
}

void EssentialsPage::take(const Json& programs) {
  for (const Json& p : programs.items()) {
    const Json& there = p["installed"];
    status_[p["id"].string()] = there.is(Json::Bool) ? std::optional<bool>(there.boolean()) : std::nullopt;
  }
}

void EssentialsPage::refresh() {
  a.s.core->call("winget:status", {}, [this](const Json& v, const string& error) {
    if (!error.empty()) {
      problem_ = error;
    } else {
      take(v);
    }
    a.s.refreshSetup();
    a.u.again();
  });
}

bool EssentialsPage::ready(const char* id) const {
  const auto it = status_.find(id);
  return it != status_.end() && it->second.value_or(false);
}

void EssentialsPage::installOne(const string& id) {
  if (!busy_.empty()) return;
  busy_ = id;
  failed_.erase(id);
  problem_.clear();
  a.u.again();
  a.s.core->call("winget:install", {id}, [this, id](const Json&, const string& error) {
    if (!error.empty()) {
      problem_ = error;
      failed_.insert(id);
      busy_.clear();
      a.u.again();
      return;
    }
    // The install runs its own window; what it did is read again.
    a.s.core->call("winget:status", {}, [this, id](const Json& v, const string& error2) {
      busy_.clear();
      if (!error2.empty()) {
        problem_ = error2;
      } else {
        take(v);
        if (ready(id.c_str())) failed_.erase(id);
        else if (status_[id]) failed_.insert(id);
      }
      a.s.refreshSetup();
      a.u.again();
    });
  });
}

void EssentialsPage::installEngine() {
  if (!busy_.empty()) return;
  busy_ = "engine";
  failed_.erase("engine");
  problem_.clear();
  a.s.care->refresh();
  a.s.care->download();
  a.u.again();
}

void EssentialsPage::installAll() {
  if (!busy_.empty()) return;
  busy_ = "all";
  allAt_ = 0;
  problem_.clear();
  nextAll();
  a.u.again();
}

void EssentialsPage::nextAll() {
  while (allAt_ < std::size(text::items)) {
    const string id = text::items[allAt_].id;
    if (!ready(id.c_str())) {
      failed_.erase(id);
      a.s.core->call("winget:install", {id}, [this](const Json&, const string& error) {
        if (!error.empty()) {
          problem_ = error;
          failed_.insert(text::items[allAt_].id);
        } else {
          failed_.erase(text::items[allAt_].id);
        }
        allAt_++;
        nextAll();
      });
      return;
    }
    allAt_++;
  }
  a.s.core->call("winget:status", {}, [this](const Json& v, const string& error) {
    if (!error.empty()) {
      problem_ = error;
    } else {
      take(v);
    }
    if (!a.s.care->present && a.s.enginePublished) {
      failed_.erase("engine");
      engineAll_ = true;
      a.s.care->download();
    } else {
      busy_.clear();
    }
    a.s.refreshSetup();
    a.u.again();
  });
}

void EssentialsPage::tick() {
  EngineCare& e = *a.s.care;
  if (engineWasInstalling_ && !e.installing) {
    if (e.present) failed_.erase("engine");
    else failed_.insert("engine");
    if (engineAll_) {
      engineAll_ = false;
      busy_.clear();
    } else if (busy_ == "engine") {
      busy_.clear();
    }
    a.s.refreshSetup();
    a.u.again();
  }
  engineWasInstalling_ = e.installing;
}

void EssentialsPage::wingetCell(Flow& c, const char* id, const char* label, const char* desc) {
  const bool installed = ready(id);
  const bool installing = busy_ == id || (busy_ == "all" && !installed);
  const bool known = status_.count(id) != 0;
  c.heading(label);
  c.text(desc);
  if (installing) {
    c.spinner();
    c.words(text::installing, {});
  } else if (!known) {
    c.chip(text::checking, Tone::muted);
  } else if (!status_[id]) {
    c.chip("Could not be checked", Tone::muted);
  } else if (installed) {
    c.chip(text::installed, Tone::ok, Icon::checkmark);
  } else {
    c.chip(failed_.count(id) ? text::failed : text::missing, Tone::warn);
  }
  if (installed || (!known && !installing && problem_.empty())) return;  // nothing to press, or not known yet
  string say = string(text::install) + " " + label;
  ButtonStyle b;
  b.look = Look::primary;
  b.busy = installing;
  b.disabled = !busy_.empty();
  b.say = say.c_str();
  if (c.button(ui::hash("essentials-install", id), text::install, b)) installOne(id);
}

void EssentialsPage::engineCell(Flow& c) {
  EngineCare& e = *a.s.care;
  const bool installing = e.installing;
  c.heading(text::engine::label);
  c.text(text::engine::desc);
  if (installing) {
    const string step = e.step.empty() ? text::engine::starting : e.step;
    const double value = e.percent < 0 ? 2 : e.percent;
    c.progress(value, text::engine::label, step);
  }
  if (installing) {
    c.spinner();
    c.words(text::engine::downloading, {});
  } else if (!e.known) {
    c.chip(text::checking, Tone::muted);
  } else if (e.present) {
    c.chip(text::installed, Tone::ok, Icon::checkmark);
  } else if (!a.s.enginePublished) {
    c.chip(text::engine::unpublished, Tone::muted);
  } else {
    c.chip(failed_.count("engine") ? text::failed : text::missing, Tone::warn);
  }
  if (!e.error.empty()) c.text(e.error, {.tone = Tone::warn, .size = 12.5f});
  if (e.present) return;
  string say = string(text::engine::download) + " " + text::engine::label;
  ButtonStyle b;
  b.look = Look::primary;
  b.busy = installing;
  b.disabled = !busy_.empty() || !a.s.enginePublished;
  b.say = say.c_str();
  if (c.button(ui::hash("essentials-engine"), text::engine::download, b)) installEngine();
}

float EssentialsPage::draw(float x, float y, float w) {
  a.header(y, x, w, text::eyebrow, text::title, text::desc);
  Flow f(a.u, x, y, w);
  f.grid(ui::hash("essentials-grid"), static_cast<int>(std::size(text::items)) + 1, [&](int i, Flow& c) {
    if (i < static_cast<int>(std::size(text::items))) {
      const auto& item = text::items[i];
      wingetCell(c, item.id, item.label, item.desc);
    } else {
      engineCell(c);
    }
  });
  const int total = static_cast<int>(std::size(text::items)) + 1;
  int installedCount = 0;
  for (const auto& item : text::items) installedCount += ready(item.id) ? 1 : 0;
  installedCount += a.s.care->present ? 1 : 0;
  const bool installingAll = busy_ == "all";
  if (installingAll || installedCount > 0) {
    const int pct = installingAll ? (installedCount * 100 + 50) / total : installedCount * 100 / total;
    const string words = installingAll ? text::progressBusy(std::to_string(installedCount), std::to_string(total))
        : text::progressIdle(std::to_string(installedCount), std::to_string(total));
    f.progress(pct, words, words);
  }
  if (!failed_.empty() && busy_.empty()) f.text(text::failedHint, {.tone = Tone::warn});
  if (!problem_.empty()) f.notice(Tone::warn, Icon::info, problem_);
  ButtonStyle all;
  all.busy = installingAll;
  all.disabled = !busy_.empty();
  ButtonStyle next;
  next.look = Look::primary;
  next.after = Icon::arrow;
  next.disabled = !busy_.empty();
  const int hit = f.foot({{ui::hash("essentials-all"), text::installAll, all},
      {ui::hash("essentials-next"), text::continue_, next}});
  if (hit == 0) installAll();
  else if (hit == 1) a.go("engine");
  return f.bottom();
}

}  // namespace

std::unique_ptr<Page> makeEssentials(App& a) { return std::make_unique<EssentialsPage>(a); }

}  // namespace app
