// Hermes Agent: this PC's models in its list, and what it lists now. The work is done by hermes_care.cpp.
#include <algorithm>
#include <string>
#include <vector>

#include "app.h"
#include "flow.h"

using std::string;
using std::vector;

namespace app {
namespace {

namespace text = copy::hermes;
using ui::Flow;
using ui::Tone;

constexpr int kMinContext = 64000;              // Hermes refuses a session below this, like the script
constexpr char kOurs[] = "custom:super-ultra";  // how Hermes names this app's provider

string listedText(size_t n) {
  return std::to_string(n) + (n == 1 ? " model listed" : " models listed");
}
string willListText(size_t n) {
  return "Hermes will list " + std::to_string(n) + (n == 1 ? " downloaded model:" : " downloaded models:");
}
string publishedText(size_t n) {
  return "Hermes now lists " + std::to_string(n) + (n == 1 ? " Super Ultra model." : " Super Ultra models.");
}

struct Usable {
  string id, title;
  int context = 0;
};
struct LeftOut {
  string title, reason;  // too-big or too-short, in the page's words
};

// The downloaded models Hermes can serve on this PC: the router serves them at their fitted context, and Hermes
// needs at least 64K. The script applies the same rule, so this is the preview of what Publish writes.
void hermesPlan(const Store& s, vector<Usable>& usable, vector<LeftOut>& leftOut) {
  for (const Recipe& r : s.recipes) {
    if (!s.isDone(r)) continue;
    const Fit fit = recipeFit(r, s.budget);
    if (fit.status == Fit::tooBig) {
      leftOut.push_back({r.title, text::tooBig});
      continue;
    }
    if (fit.context < kMinContext) {
      leftOut.push_back({r.title, text::tooShort(std::to_string(fit.context / 1024))});
      continue;
    }
    usable.push_back({r.id, r.title, fit.context});
  }
}

// The default model the list starts on: Hermes' current Super Ultra model when it is usable; when Hermes uses
// another provider, its choice is left alone; else the best measured builder for this PC, else the first usable.
string suggestedDefault(const Json& status, const vector<Usable>& usable, const string& best) {
  if (!status) return {};
  const auto has = [&](const string& id) {
    for (const Usable& m : usable)
      if (m.id == id) return true;
    return false;
  };
  const Json& ours = status["hermesDefault"];
  const string provider = ours["provider"].string(), model = ours["model"].string();
  if (provider == kOurs && !model.empty() && has(model)) return model;
  if (!provider.empty()) return {};
  if (!best.empty() && has(best)) return best;
  return usable.empty() ? string() : usable[0].id;
}

string defaultText(const Json& status) {
  const Json& ours = status["hermesDefault"];
  const string provider = ours["provider"].string(), model = ours["model"].string();
  if (model.empty()) return text::defaultNone;
  if (provider == kOurs) return text::defaultOurs(model);
  return text::defaultOther(model, provider.empty() ? "?" : provider);
}

class HermesPage : public Page {
 public:
  using Page::Page;
  void open() override;
  float draw(float x, float y, float w) override;

 private:
  void refresh(bool published = false);
  string chosen(const vector<Usable>& usable) const;  // the default model the list shows, and Publish sets
  void readRouter();
  void publish(const string& defaultModel);
  void remove();
  void openHermes();
  void startRouter();
  void statusCard(Flow& f);
  void publishCard(Flow& f, const vector<Usable>& usable, const vector<LeftOut>& leftOut);

  Json status_;  // null until the first answer
  bool reading_ = false, failed_ = false;
  bool routerKnown_ = false, routerRunning_ = false;
  string picked_;           // empty: leave Hermes' own choice as it is
  bool hasPicked_ = false;  // until then the suggestion stands
  bool busyRouter_ = false, msgOk_ = false;
  string msg_;
};

void HermesPage::open() {
  refresh();
  readRouter();
}

// `published`: Hermes took the models just now, and its fresh list says how many.
void HermesPage::refresh(bool published) {
  if (reading_) return;
  reading_ = true;
  a.s.core->call("hermes:status", {}, [this, published](const Json& v, const string& error) {
    reading_ = false;
    failed_ = !error.empty();
    status_ = failed_ ? Json() : v;
    if (published && !failed_) {
      const size_t n = status_["provider"]["models"].items().size();
      msgOk_ = n > 0;
      msg_ = n > 0 ? publishedText(n) : text::publishFailed;
    }
    a.u.again();
  });
}

void HermesPage::readRouter() {
  a.s.core->call("router:status", {}, [this](const Json& v, const string& error) {
    if (error.empty()) {
      routerKnown_ = true;
      routerRunning_ = v["running"].boolean();
    }
    a.u.again();
  });
}

string HermesPage::chosen(const vector<Usable>& usable) const {
  if (hasPicked_) return picked_;
  const vector<Builder> best = recommendBuilders(a.s.recipes, a.s.budget);
  return suggestedDefault(status_, usable, best.empty() ? string() : best[0].id);
}

void HermesPage::publish(const string& defaultModel) {
  msg_.clear();
  a.s.hermes->publish(defaultModel, [this](const string& error) {
    hasPicked_ = false;
    msgOk_ = error.empty();
    msg_ = error;
    refresh(error.empty());
  });
}

void HermesPage::remove() {
  msg_.clear();
  a.s.hermes->remove([this](const string& error) {
    hasPicked_ = false;
    msgOk_ = error.empty();
    msg_ = error.empty() ? text::removed : text::removeFailed;
    refresh();
  });
}

void HermesPage::openHermes() {
  a.s.core->call("hermes:open", {}, [this](const Json& v, const string& error) {
    if (!error.empty()) {
      msgOk_ = false;
      msg_ = error;
    } else if (!v["ok"].boolean(true)) {
      msgOk_ = false;
      msg_ = v["error"].string();
    } else {
      msg_.clear();
    }
    a.u.again();
  });
}

void HermesPage::startRouter() {
  if (busyRouter_) return;
  busyRouter_ = true;
  a.s.startRouter([this](const Answer&) {
    busyRouter_ = false;
    readRouter();
    a.u.again();
  });
}

void HermesPage::statusCard(Flow& f) {
  const Json& provider = status_["provider"];
  const bool listed = provider && !provider["models"].items().empty();
  const bool matches = status_["matchesRouter"].boolean();
  const string listedNow =
      !provider ? text::notListed : matches ? listedText(provider["models"].items().size()) : text::otherPort;
  f.card(hash("hermes-status"), [&](Flow& c) {
    c.heading(text::statusTitle);
    const bool ours = status_["hermesDefault"]["provider"].string() == kOurs
        && !status_["hermesDefault"]["model"].string().empty();
    c.entry(hash("hermes-row-app"), Icon::circleCheck, Tone::ok, text::rowHermes, text::installed);
    c.entry(hash("hermes-row-listed"), listed && matches ? Icon::circleCheck : Icon::circle,
            listed && matches ? Tone::ok : Tone::muted, text::rowListed, listedNow);
    c.entry(hash("hermes-row-default"), ours ? Icon::circleCheck : Icon::circle, ours ? Tone::ok : Tone::muted,
            text::rowDefault, defaultText(status_));
    string routerText = !routerKnown_ ? "…" : routerRunning_ ? text::routerRunning : text::routerStopped;
    c.entry(hash("hermes-row-router"), routerRunning_ ? Icon::circleCheck : Icon::circle,
            routerRunning_ ? Tone::ok : Tone::muted, text::rowRouter, routerText);
    if (routerKnown_ && !routerRunning_) {
      ButtonStyle start;
      start.look = Look::primary;
      start.busy = start.disabled = busyRouter_;
      string say = string(text::startRouter);
      start.say = say.c_str();
      if (c.button(hash("hermes-start-router"), text::startRouter, start)) startRouter();
    }
    if (!status_["error"].string().empty()) c.text(status_["error"].string(), {.tone = Tone::warn});
  });
}

void HermesPage::publishCard(Flow& f, const vector<Usable>& usable, const vector<LeftOut>& leftOut) {
  const Json& provider = status_["provider"];
  HermesCare& care = *a.s.hermes;
  f.card(hash("hermes-publish"), [&](Flow& c) {
    c.heading(text::publishTitle);
    if (!usable.empty()) {
      c.text(willListText(usable.size()));
      for (const Usable& m : usable) c.chip(m.title);
    } else {
      c.text(text::noneUsable);
    }
    if (!leftOut.empty()) {
      string line = string(text::leftOut) + " ";
      for (size_t i = 0; i < leftOut.size(); i++) {
        if (i) line += "; ";
        line += leftOut[i].title + ": " + leftOut[i].reason;
      }
      c.text(line, {.size = 12.5f});
    }
    vector<string> items;
    const string current = status_["hermesDefault"]["model"].string();
    items.push_back(current.empty() ? text::keepDefaultNone : text::keepDefault);
    for (const Usable& m : usable) items.push_back(m.title);
    const string chosen = this->chosen(usable);
    int now = 0;
    for (size_t i = 0; i < usable.size(); i++) {
      if (usable[i].id == chosen) now = static_cast<int>(i) + 1;
    }
    const int picked = c.choice(hash("hermes-default"), text::defaultLabel, items, now,
                                care.busy() || usable.empty());
    if (picked >= 0) {
      hasPicked_ = true;
      picked_ = picked == 0 ? string() : usable[static_cast<size_t>(picked) - 1].id;
    }
    c.text(text::defaultNote, {.size = 12.5f});
    if (c.toggle(hash("hermes-keep"), text::keepUpdated, "", care.keep)) {
      care.keep = !care.keep;
      a.s.saveState();
      a.s.refreshFiles();  // what changed while it was off is published now
    }
    {
      ButtonStyle go;
      go.look = Look::primary;
      go.busy = care.publishing;
      go.icon = Icon::hermes;
      go.iconSize = 15;
      go.disabled = care.busy() || usable.empty();
      string say = string(text::publish) + " " + std::to_string(usable.size());
      go.say = say.c_str();
      if (c.button(hash("hermes-publish"), care.publishing ? text::publishing : text::publish, go)) publish(chosen);
      ButtonStyle open;
      open.disabled = care.busy();
      open.icon = Icon::external;
      open.iconSize = 15;
      if (c.button(hash("hermes-open"), text::open, open)) openHermes();
      if (provider) {
        ButtonStyle unlist;
        unlist.busy = care.removing;
        unlist.disabled = care.busy();
        string sayRemove = string(text::remove);
        unlist.say = sayRemove.c_str();
        if (c.button(hash("hermes-remove"), care.removing ? text::removing : text::remove, unlist)) remove();
      }
    }
    if (!msg_.empty()) {
      if (msgOk_) {
        c.chip(msg_, Tone::ok, Icon::circleCheck);
      } else {
        c.text(msg_, {.tone = Tone::warn});
      }
    }
  });
}

float HermesPage::draw(float x, float y, float w) {
  a.header(y, x, w, text::eyebrow, text::title, text::desc);
  Flow f(a.u, x, y, w);
  if (!status_ && reading_) {
    f.card(hash("hermes-reading"), [&](Flow& c) {
      c.spinner();
      c.words(text::reading);
    });
    return f.bottom();
  }
  if (failed_ || (!status_ && !reading_)) {
    f.card(hash("hermes-failed"), [&](Flow& c) {
      c.notice(Tone::warn, Icon::info, text::readFailed);
      if (c.button(hash("hermes-refresh"), text::refresh)) refresh();
    });
    return f.bottom();
  }
  if (!status_["installed"].boolean()) {
    f.card(hash("hermes-missing"), [&](Flow& c) {
      c.heading(text::notInstalled);
      c.text(text::notInstalledBody);
      ButtonStyle again;
      again.busy = again.disabled = reading_;
      if (c.button(hash("hermes-refresh"), text::refresh, again)) refresh();
    });
    return f.bottom();
  }
  vector<Usable> usable;
  vector<LeftOut> leftOut;
  hermesPlan(a.s, usable, leftOut);
  statusCard(f);
  publishCard(f, usable, leftOut);
  f.card(hash("hermes-how"), [&](Flow& c) {
    c.heading(text::howTitle);
    for (size_t i = 0; i < std::size(text::how); i++)
      c.text(std::to_string(i + 1) + ". " + text::how[i]);
  });
  return f.bottom();
}

}  // namespace

std::unique_ptr<Page> makeHermes(App& a) { return std::make_unique<HermesPage>(a); }

}  // namespace app
