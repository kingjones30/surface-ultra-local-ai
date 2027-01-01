// Workspace step: register every downloaded local model in GitHub Copilot.
#include <vector>

#include "app.h"
#include "flow.h"

using std::string;

namespace app {
namespace {

namespace text = copy::copilot;
using ui::Flow;
using ui::Tone;

class CopilotPage : public Page {
 public:
  using Page::Page;
  float draw(float x, float y, float w) override;

 private:
  enum class Mark { waiting, running, ok, fail };
  struct Step { string key, label;
    Mark state = Mark::waiting;
  };
  void connect(bool closeFirst);
  void addNext();
  void mark(const string& key, Mark state);
  void closeCopilot();
  void openCopilot();
  void onConnected();
  void stepMark(Flow& f, Mark state);

  std::vector<Step> steps_;
  string busy_, msg_;
  bool copilotOpen_ = false, done_ = false, menuOpen_ = false;
};

void CopilotPage::mark(const string& key, Mark state) {
  for (auto& s : steps_) {
    if (s.key == key) s.state = state;
  }
  a.u.again();
}

void CopilotPage::connect(bool closeFirst) {
  if (!busy_.empty()) return;
  busy_ = "copilot";
  msg_.clear();
  copilotOpen_ = false;
  done_ = false;
  a.u.again();
  const std::vector<const Recipe*> recipes = a.s.downloaded();
  if (recipes.empty()) {
    steps_.clear();
    msg_ = text::needModel;
    busy_.clear();
    a.u.again();
    return;
  }
  steps_.clear();
  steps_.push_back({"closed", closeFirst ? text::stepClosing : text::stepClosed, Mark::running});
  for (const Recipe* r : recipes) steps_.push_back({r->id, text::stepAdd(r->title), Mark::waiting});
  auto afterClose = [this, closeFirst]() {
    a.s.core->call("copilot:status", {}, [this, closeFirst](const Json& v, const string& error) {
      if (error.empty() && !v["running"].boolean()) {
        mark("closed", Mark::ok);
        addNext();
        return;
      }
      mark("closed", Mark::fail);
      copilotOpen_ = true;
      msg_ = !error.empty() ? error : closeFirst ? text::couldNotClose : text::stillOpen;
      busy_.clear();
      a.u.again();
    });
  };
  if (closeFirst) {
    // Copilot can run with no window; the user already agreed to close it.
    a.s.core->call("copilot:close", {}, [this, afterClose](const Json&, const string&) { afterClose(); });
  } else {
    afterClose();
  }
}

void CopilotPage::addNext() {
  // What was deleted since this began is no longer a step.
  const Recipe* r = nullptr;
  for (auto step = steps_.begin(); step != steps_.end() && !r;) {
    if (step->state != Mark::waiting) {
      ++step;
      continue;
    }
    for (const Recipe* have : a.s.downloaded()) {
      if (have->id == step->key) r = have;
    }
    if (!r) step = steps_.erase(step);
  }
  if (!r) {
    onConnected();
    return;
  }
  mark(r->id, Mark::running);
  a.s.core->call("script:run", {"Add-Copilot-Provider.ps1", Json::array({"-Recipe", r->id})},
      [this, id = r->id, title = r->title](const Json& code, const string& error) {
    if (error.empty() && code.integer(1) == 0) {
      mark(id, Mark::ok);
      addNext();
      return;
    }
    mark(id, Mark::fail);
    msg_ = error.empty() ? text::failedOne(title) : error;
    busy_.clear();
    a.u.again();
  });
}

void CopilotPage::onConnected() {
  a.s.saveSettings({{"copilotConnected", true}}, [this](const Answer& r) {
    if (!r.ok) msg_ = r.detail;
    a.s.refreshSetup();
    a.u.again();
  });
  msg_ = text::done;
  done_ = true;
  busy_.clear();
  a.u.again();
}

void CopilotPage::closeCopilot() {
  if (!busy_.empty()) return;
  busy_ = "close";
  a.u.again();
  a.s.core->call("copilot:close", {}, [this](const Json&, const string&) {
    a.s.core->call("copilot:status", {}, [this](const Json& v, const string& error) {
      const bool running = !error.empty() || v["running"].boolean();
      copilotOpen_ = running;
      msg_ = error.empty() ? (running ? text::couldNotClose : text::closedNow) : error;
      busy_.clear();
      a.u.again();
    });
  });
}

void CopilotPage::openCopilot() {
  if (!busy_.empty()) return;
  busy_ = "open";
  a.u.again();
  a.s.core->call("copilot:open", {}, [this](const Json& v, const string& error) {
    if (!error.empty()) msg_ = error;
    else if (!v["ok"].boolean(true)) msg_ = v["error"].string();
    busy_.clear();
    a.u.again();
  });
}

void CopilotPage::stepMark(Flow& f, Mark state) {
  if (state == Mark::running) {
    f.spinner(15);
  } else if (state == Mark::ok) {
    f.icon(Icon::checkmark, Tone::ok, 15);
  } else if (state == Mark::fail) {
    f.icon(Icon::x, Tone::warn, 15);
  } else {
    f.icon(Icon::circle, Tone::muted, 15);
  }
}

float CopilotPage::draw(float x, float y, float w) {
  const bool working = busy_ == "copilot";
  a.header(y, x, w, text::eyebrow, text::title, text::desc);
  Flow f(a.u, x, y, w);
  ButtonStyle primary;
  primary.look = Look::primary;
  primary.icon = Icon::copilot;
  primary.iconSize = 18;
  primary.busy = primary.disabled = working;
  if (f.button(ui::hash("copilot-connect"), text::connect, primary)) connect(false);
  ButtonStyle more;
  more.icon = Icon::more;
  if (f.button(ui::hash("copilot-more"), text::more, more)) menuOpen_ = !menuOpen_;
  if (menuOpen_) {
    f.card(ui::hash("copilot-menu"), [&](Flow& c) {
      ButtonStyle item;
      if (c.button(ui::hash("copilot-close-for-me"), text::closeForMe, item)) {
        menuOpen_ = false;
        closeCopilot();
      }
      if (c.button(ui::hash("copilot-close-myself"), text::closeMyself, item)) {
        menuOpen_ = false;
        msg_ = text::closeHint;
      }
      if (c.button(ui::hash("copilot-open-menu"), text::open, item)) {
        menuOpen_ = false;
        openCopilot();
      }
    });
  }
  if (!steps_.empty()) {
    bool allOk = true, anyRunning = false;
    for (const Step& s : steps_) {
      allOk &= s.state == Mark::ok;
      anyRunning |= s.state == Mark::running;
    }
    f.card(ui::hash("copilot-progress"), [&](Flow& c) {
      c.heading(allOk ? text::progressDone : anyRunning ? text::progressWorking : text::progressStopped);
      for (const Step& s : steps_) {
        stepMark(c, s.state);
        c.words(s.label, {.tone = Tone::plain, .size = 13.5f});
      }
    });
  }
  if (!msg_.empty()) {
    f.card(ui::hash("copilot-msg"), [&](Flow& c) {
      c.text(msg_);
      if (copilotOpen_) {
        ButtonStyle closeConnect;
        closeConnect.look = Look::primary;
        closeConnect.disabled = working;
        if (c.button(ui::hash("copilot-close-connect"), text::closeAndConnect, closeConnect)) connect(true);
        ButtonStyle again;
        again.disabled = working;
        if (c.button(ui::hash("copilot-try-again"), text::tryAgain, again)) connect(false);
      }
      if (done_) {
        ButtonStyle open;
        open.look = Look::primary;
        open.icon = Icon::copilot;
        if (c.button(ui::hash("copilot-open-done"), text::open, open)) openCopilot();
      }
    });
  }
  f.gap(18);
  f.heading(text::pick, 15);
  f.grid(ui::hash("copilot-steps"), static_cast<int>(std::size(text::steps)), [&](int i, Flow& c) {
    const ui::Rect r = c.place(26, 26);
    ui::Text& n = a.u.text(std::to_string(i + 1), {13, 600, ui::Face::body, 20});
    a.u.fill(r, a.u.t->accentSofter, 13);
    a.u.draw(n, r.x + (r.w - n.w) / 2, r.y + 3, a.u.t->accent);
    c.text(text::steps[i], {.tone = Tone::soft, .below = 0});
  });
  return f.bottom();
}

}  // namespace

std::unique_ptr<Page> makeCopilot(App& a) { return std::make_unique<CopilotPage>(a); }

}  // namespace app
