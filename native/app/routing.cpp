// The Router page: how many models stay ready on this PC, and what may be answered by a model outside it. The core
// checks and saves both (core/routing.cpp); what decides about a question is the Auto model's own server.
#include <algorithm>
#include <map>
#include <sstream>

#include "app.h"
#include "edition_ui.h"
#include "flow.h"
#include "routing_rules.h"

using std::string;

namespace app {
namespace {

namespace text = copy::routing;
namespace rules = routing_rules;
using ui::CardStyle;
using ui::Flow;
using ui::Tone;

constexpr const char* kModes[] = {"one", "auto", "pick"};

string usd(double n) {
  char out[40];
  snprintf(out, sizeof out, n > 0 && n < .1 ? "$%.4f" : "$%.2f", n);
  return out;
}
string gb(double n) {
  char out[32];
  snprintf(out, sizeof out, "%.1f", n);
  return out;
}
// A price or a limit as it was typed: nothing for an empty box and for what is no number.
Json typed(const Field& f) {
  const string s = trim(f.get());
  const Json n = jsNumber(s);
  return s.empty() || !known(n.number(kNone)) ? Json() : Json(std::max(0., n.number()));
}
string shown(const Json& n) { return n ? number(n.number()) : string(); }

const char* kindName(std::string_view kind) {
  if (kind == "reasoning") return text::kindNames::reasoning;
  if (kind == "coding") return text::kindNames::coding;
  if (kind == "long") return text::kindNames::long_;
  return kind == "vision" ? text::kindNames::vision : text::kindNames::general;
}

class RoutingPage : public Page {
 public:
  using Page::Page;
  void open() override { load(); }
  void tick() override;
  float draw(float x, float y, float w) override;

 private:
  // One set of settings: what is saved, what is on the page, and what became of the last Save.
  struct Draft {
    Json saved, now;
    bool dirty = false, saving = false, known = false, ok = false;
    string said;
  };
  struct Price {
    Field in, out;
  };
  // What is typed about one provider and not yet part of the settings.
  struct Box {
    Field key, find, name;
    std::map<string, Price> prices;
    string busy, said;  // busy: key, delete or list
    bool ok = false, listed = false;
    std::vector<Json> list;
  };

  void load();
  void take(const Json& v);
  void changed(Draft& d);
  void save(Draft& d, const char* call);
  void fillReady();
  void fillOutside();
  void setReady(const char* key, Json v);
  void setOutside(const char* key, Json v);
  void setRule(const char* key, Json v);
  void setProvider(const string& id, Json v);

  void savedRow(Flow& f, const char* id, Draft& d, const char* call);
  void readyCard(Flow& f);
  void leaveFree(Flow& f);
  void cautions(Flow& f);
  void loadedNow(Flow& f);
  void room(Flow& f, const Json& now);
  void outsideCard(Flow& f);
  void addProvider(Flow& f);
  void provider(Flow& f, const string& id, const Json& p);
  void providerHead(Flow& f, const string& id, const Json& p, const string& problem);
  void keyBox(Flow& f, const string& id, const Json& p, bool usable);
  void allowed(Flow& f, const string& id, const Json& p);
  void models(Flow& f, const string& id, const Json& p, bool usable);
  void found(Flow& f, const string& id, const Json& p, Box& box);
  void addModel(const string& id, const Json& model);
  void ask(const string& id, const char* what, const char* call, core::Args args, const char* done);
  void rulesCard(Flow& f);
  void kinds(Flow& f);
  void limits(Flow& f);
  void ruleSwitch(Flow& f, const char* key, const char* name, const char* note);
  void tryIt(Flow& f);
  void explain();
  void latest(Flow& f);

  Json state_, told_;
  Draft ready_, outside_;
  string error_;
  Field leave_, wish_, never_, question_, newName_, newBase_;
  std::map<string, Field> limit_;
  std::map<string, Box> boxes_;
  int ticks_ = 0, pick_ = 0;
  bool asking_ = false, live_ = false;
};

// ---- what it knows

void RoutingPage::load() {
  a.s.core->call("routing:get", {}, [this](const Json& v, const string& error) {
    error_ = error;
    if (error.empty()) take(v);
    a.u.again();
  });
}

// What the user has typed and not saved stays.
void RoutingPage::take(const Json& v) {
  state_ = v;
  ready_.saved = v["ready"];
  outside_.saved = v["outside"];
  if (!ready_.known || !ready_.dirty) {
    ready_.now = ready_.saved;
    fillReady();
  }
  if (!outside_.known || !outside_.dirty) {
    outside_.now = outside_.saved;
    fillOutside();
  }
  ready_.known = outside_.known = true;
  changed(ready_);
  changed(outside_);
}
void RoutingPage::fillReady() { leave_.set(shown(ready_.now["leaveGB"])); }
void RoutingPage::fillOutside() {
  const Json& r = outside_.now["rules"];
  wish_.set(r["wish"].string());
  string lines;
  for (const Json& n : r["never"].items()) lines += (lines.empty() ? "" : "\n") + n.string();
  never_.set(lines);
  for (const char* key : {"dayUSD", "monthUSD", "dayRequests", "maxReply"}) limit_[key].set(shown(r[key]));
  for (const auto& [id, p] : outside_.now["providers"].members()) {
    Box& box = boxes_[id];
    box.key.secret = true;
    box.prices.clear();
    for (const Json& m : p["models"].items()) {
      Price& price = box.prices[m["id"].string()];
      price.in.set(shown(m["in"]));
      price.out.set(shown(m["out"]));
    }
  }
}

void RoutingPage::tick() {
  if (!state_ || ++ticks_ % 10 || live_) return;
  live_ = true;
  a.s.core->call("routing:live", {}, [this](const Json& v, const string& error) {
    live_ = false;
    if (!error.empty()) return;
    bool other = false;
    for (const auto& [key, value] : v.members()) {
      other = other || state_[key].dump() != value.dump();
      state_.set(key, value);
    }
    if (other) a.u.again();
  });
}

void RoutingPage::changed(Draft& d) {
  d.dirty = d.now.dump() != d.saved.dump();
  a.u.again();
}
void RoutingPage::setReady(const char* key, Json v) {
  ready_.now.set(key, std::move(v));
  changed(ready_);
}
void RoutingPage::setOutside(const char* key, Json v) {
  outside_.now.set(key, std::move(v));
  changed(outside_);
}
void RoutingPage::setRule(const char* key, Json v) {
  Json r = outside_.now["rules"];
  setOutside("rules", r.set(key, std::move(v)));
}
void RoutingPage::setProvider(const string& id, Json v) {
  Json all = outside_.now["providers"];
  setOutside("providers", all.set(id, std::move(v)));
}

void RoutingPage::save(Draft& d, const char* call) {
  d.saving = true;
  d.said.clear();
  a.s.core->call(call, {d.now}, [this, &d](const Json& v, const string& error) {
    d.saving = false;
    d.ok = error.empty() && v["ok"].boolean();
    d.said = d.ok ? text::saved : !error.empty() ? error : v["error"].string();
    // The saved form can differ (spaces cut, empty lines gone), so it is taken from the file.
    if (d.ok) d.known = false;
    load();
    a.u.again();
  });
}
void RoutingPage::savedRow(Flow& f, const char* id, Draft& d, const char* call) {
  f.gap(4);
  const ButtonStyle style{.look = Look::primary, .disabled = !d.dirty || d.saving, .busy = d.saving};
  if (f.button(hash("routing-save", id), d.saving ? text::saving : text::save, style)) save(d, call);
  if (d.dirty && !d.saving && f.button(hash("routing-undo", id), text::undo, {.look = Look::ghost})) {
    d.now = d.saved;
    if (&d == &ready_) fillReady();
    else fillOutside();
    changed(d);
  }
  const bool unsaved = d.dirty && !d.saving && (d.said.empty() || d.ok);
  if (unsaved) f.words(text::unsaved, {.size = 12.5f});
  else if (!d.said.empty()) f.words(d.said, {.tone = d.ok ? Tone::ok : Tone::warn, .size = 12.5f});
}

// ---- models kept ready

void RoutingPage::readyCard(Flow& f) {
  f.heading(text::ready, 17, 4, Icon::boxes);
  f.text(text::readyLead, {.below = 16});
  const string mode = ready_.now["mode"].string();
  const int at = mode == "auto" ? 1 : mode == "pick" ? 2 : 0;
  const int picked = f.segmented(hash("routing-mode"), text::readyMode,
      {text::modeOne, text::modeAuto, text::modePick}, at);
  if (picked >= 0 && picked != at) setReady("mode", kModes[picked]);
  f.text(at == 1 ? text::modeNote::auto_ : at == 2 ? text::modeNote::pick : text::modeNote::one, {.below = 16});
  if (at) leaveFree(f);
  if (at == 1 && f.toggle(hash("routing-preload"), text::preload, {}, ready_.now["preload"].boolean()))
    setReady("preload", !ready_.now["preload"].boolean());
  if (at == 2 && f.button(hash("routing-dashboard"), text::openDashboard, {.icon = Icon::gauge})) a.go("dashboard");
  cautions(f);
  loadedNow(f);
  savedRow(f, "ready", ready_, "routing:save-ready");
}

void RoutingPage::leaveFree(Flow& f) {
  const bool own = static_cast<bool>(ready_.now["leaveGB"]), automatic = ready_.now["mode"].string() == "auto";
  const int cells = 1 + (automatic ? 1 : 0) + (own ? 1 : 0);
  f.grid(hash("routing-leave"), cells, [&](int i, Flow& c) {
    if (automatic && i-- == 0) {
      const int most = ready_.now["most"].integer(3);
      const int n = c.choice(hash("routing-most"), text::most, {"2", "3", "4", "5", "6", "7", "8"}, most - 2);
      if (n >= 0 && n + 2 != most) setReady("most", n + 2);
      return;
    }
    const double advised = state_["advisedGB"].number();
    if (i == 0) {
      const int n = c.choice(hash("routing-leave-free"), text::leave,
          {text::leaveAdvised(number(advised)), text::leaveOwn}, own);
      c.gap(-10);
      c.text(text::leaveNote, {.size = 12.5f});
      if (n < 0 || (n == 1) == own) return;
      setReady("leaveGB", n == 1 ? Json(advised) : Json());
      fillReady();
      return;
    }
    if (c.field(hash("routing-leave-gb"), "GB", leave_, {.invalid = !rules::checkReady(ready_.now)}, 160))
      setReady("leaveGB", typed(leave_) ? typed(leave_) : Json(0));
  }, {.least = 230, .gap = 16, .plain = true});
}

// What the user should know before saving. The guard itself is in scripts/auto_memory.py.
void RoutingPage::cautions(Flow& f) {
  const Json &now = state_["now"], &v = ready_.now;
  const string mode = v["mode"].string();
  if ((mode != "one" || now["second"]) && now["low"].boolean()) f.notice(Tone::danger, Icon::info, text::cautionLow);
  if (mode == "one") return;
  const double ram = state_["ramGB"].number(), advised = state_["advisedGB"].number();
  const int most = v["most"].integer();
  std::vector<string> say = {text::cautionKeeps};
  if (ram <= 40) say.push_back(text::cautionSmall(number(ram)));
  else if (mode == "auto" && most * 16 > ram) say.push_back(text::cautionMany(std::to_string(most), number(ram)));
  if (v["leaveGB"] && v["leaveGB"].number() < advised) say.push_back(text::cautionLeave(number(advised)));
  if (mode == "pick") say.push_back(text::cautionPick);
  f.card(hash("routing-caution"), [&](Flow& c) {
    c.icon(Icon::info, Tone::warn, 16);
    c.words(text::caution, {.tone = Tone::warn, .weight = 600});
    c.gap(4);
    for (const string& s : say) c.text(s, {.tone = Tone::plain, .size = 13, .below = 6});
  }, {.pad = 14, .radius = 9, .tone = Tone::warn});
}

// The memory models can have, as one bar: each loaded model, what is free, and the part that stays free.
void RoutingPage::room(Flow& f, const Json& now) {
  const Theme& c = *a.u.t;
  const std::vector<Json>& list = now["models"].items();
  double all = std::max(0., now["freeGB"].number());
  for (const Json& m : list) all += m["gb"].number();
  if (all <= 0) return;
  const Rect bar = f.place(f.w, 14);
  a.u.fill(bar, c.surface3, 7);
  const Color shades[] = {c.accent, c.info, c.ok, c.warn};
  float x = bar.x;
  a.u.clip(bar);
  for (size_t i = 0; i < list.size(); i++) {
    const float w = static_cast<float>(list[i]["gb"].number() / all) * bar.w;
    a.u.fill({x, bar.y, std::max(w - 2, 2.f), bar.h}, shades[i % std::size(shades)], 3);
    x += w;
  }
  if (const double keep = now["leaveGB"].number(); keep > 0 && keep < all) {
    const float edge = bar.r() - static_cast<float>(keep / all) * bar.w;
    a.u.fill({edge, bar.y, 2, bar.h}, c.text2);
  }
  a.u.unclip();
  f.gap(12);
}

void RoutingPage::loadedNow(Flow& f) {
  const Json& now = state_["now"];
  if (!now) {
    if (ready_.now["mode"].string() != "one") f.text(text::notRunning);
    return;
  }
  f.line(8);
  f.gap(8);
  f.heading(text::loadedNow, 14, 10);
  room(f, now);
  const std::vector<Json>& list = now["models"].items();
  if (list.empty()) f.text(text::noneLoaded);
  const Theme& c = *a.u.t;
  const Color shades[] = {c.accent, c.info, c.ok, c.warn};
  for (size_t i = 0; i < list.size(); i++) {
    const Json& m = list[i];
    f.gap(0);
    const Rect dot = f.place(10, 26);
    a.u.fill({dot.x, dot.y + 8, 10, 10}, shades[i % std::size(shades)], 3);
    f.words(m["id"].string(), {.tone = Tone::plain, .weight = 500});
    f.words(gb(m["gb"].number()) + " GB");
    if (!m["engine"].string().empty()) f.chip(m["engine"].string(), Tone::accent);
    f.chip(m["busy"].boolean() ? text::busy : text::waiting, m["busy"].boolean() ? Tone::ok : Tone::muted);
    if (m["pinned"].boolean()) f.chip(text::pinned);
    f.gap(6);
  }
  f.gap(8);
  if (now["second"]) f.text(edition().beside(now["second"].string()), {.size = 12.5f, .below = 6});
  if (now["freeGB"]) {
    string s = gb(now["freeGB"].number()) + " GB of memory free now";
    const bool kept = now["leaveGB"] && (state_["ready"]["mode"].string() != "one" || now["second"]);
    if (kept) s += " · " + text::freeLeave(number(now["leaveGB"].number()));
    f.text(s, {.size = 12.5f, .below = 6});
  }
  string lately;
  for (size_t i = 0; i < std::min<size_t>(now["events"].items().size(), 2); i++) {
    const Json& e = now["events"][i];
    lately += (i ? " · " : "") + e["model"].string() + " " + e["what"].string() + " (" + e["why"].string() + ")";
  }
  if (!lately.empty()) f.text(string(text::lately) + ": " + lately, {.size = 12.5f});
}

// ---- outside models

void RoutingPage::outsideCard(Flow& f) {
  f.heading(text::outside, 17, 4, Icon::route);
  f.text(text::outsideLead, {.below = 16});
  const bool on = outside_.now["on"].boolean();
  if (f.toggle(hash("routing-outside"), text::outsideSwitch, {}, on)) setOutside("on", !on);
  if (state_["outsideBroken"].boolean()) f.notice(Tone::danger, Icon::info, text::outsideBroken);
  f.card(hash("routing-leaves"), [&](Flow& c) {
    c.icon(Icon::info, Tone::danger, 16);
    c.words(text::outsideWarnTitle, {.tone = Tone::danger, .weight = 600});
    c.gap(4);
    c.text(text::outsideWarn, {.tone = Tone::plain, .size = 13});
  }, {.pad = 14, .radius = 9, .tone = Tone::danger});
  if (on && !state_["autoOn"].boolean()) {
    f.notice(Tone::warn, Icon::info, text::autoOff);
    if (f.button(hash("routing-copilot"), text::openCopilot, {.sm = true, .icon = Icon::puzzle})) a.go("copilot-center");
  }
  // A copy: a provider can be taken away while the list is drawn.
  const Json providers = outside_.now["providers"];
  f.gap(8);
  for (const auto& [id, p] : providers.members()) provider(f, id, p);
  addProvider(f);
  savedRow(f, "outside", outside_, "routing:save-outside");
}

void RoutingPage::addProvider(Flow& f) {
  const Json& have = outside_.now["providers"];
  std::vector<string> names = {text::pickProvider};
  std::vector<const rules::KnownProvider*> open;
  for (const rules::KnownProvider& k : rules::kProviders) {
    if (have[k.id]) continue;
    open.push_back(&k);
    names.push_back(k.title);
  }
  names.push_back(text::otherProvider);
  const int last = static_cast<int>(names.size()) - 1;
  pick_ = std::min(pick_, last);
  if (const int n = f.choice(hash("routing-add"), text::addProvider, names, pick_, false, 320); n >= 0) pick_ = n;
  const bool other = pick_ == last;
  if (other) {
    f.field(hash("routing-new-name"), text::otherName, newName_, {}, 320);
    f.gap(-10);
    f.text(text::otherNameNote, {.size = 12.5f});
    f.field(hash("routing-new-base"), text::address, newBase_, {}, 480);
    f.gap(-10);
    f.text(text::addressNote, {.size = 12.5f});
  }
  const string name = trim(newName_.get()), typedBase = trim(newBase_.get());
  const bool fine = other ? rules::validProvider(name) && !have[name] && !rules::knownProvider(name)
          && !typedBase.empty() : pick_ > 0;
  if (!f.button(hash("routing-add-now"), text::add, {.disabled = !fine})) return;
  const string id = other ? name : open[static_cast<size_t>(pick_ - 1)]->id;
  const string base = other ? typedBase : open[static_cast<size_t>(pick_ - 1)]->base;
  boxes_[id] = {};
  boxes_[id].key.secret = true;
  setProvider(id, Json::object(
      {{"base", base}, {"allowPlain", false}, {"onThisPC", false}, {"models", Json::array()}}));
  pick_ = 0;
  newName_.set({});
  newBase_.set({});
}

void RoutingPage::provider(Flow& f, const string& id, const Json& p) {
  const string base = p["base"].string();
  const rules::KnownProvider* known = rules::knownProvider(id);
  const string problem = rules::addressProblem(base, p["allowPlain"].boolean());
  f.card(hash("routing-provider", id), [&](Flow& c) {
    providerHead(c, id, p, problem);
    if (!known) allowed(c, id, p);
    if (!known || known->key) keyBox(c, id, p, problem.empty());
    else c.text(text::keyNotNeeded, {.size = 12.5f});
    if (const Box& box = boxes_[id]; !box.said.empty())
      c.text(box.said, {.tone = box.ok ? Tone::ok : Tone::warn, .size = 12.5f});
    models(c, id, outside_.now["providers"][id], problem.empty());
  }, {.pad = 18, .radius = 10});
}

void RoutingPage::providerHead(Flow& f, const string& id, const Json& p, const string& problem) {
  const rules::KnownProvider* known = rules::knownProvider(id);
  const string base = p["base"].string(), title = known ? known->title : id;
  const Json& keyFor = state_["keys"][id];
  f.title(title);
  if (!known || known->key) {
    const bool here = keyFor && keyFor.string() == rules::originOf(base);
    f.chip(here ? text::keySaved : keyFor ? text::keyOther : text::keyNone, here ? Tone::ok : Tone::warn);
  }
  const ButtonStyle style{.look = Look::ghost, .sm = true, .icon = Icon::trash,
      .say = string(text::removeProvider) + " " + title};
  f.right(a.u.buttonWidth(text::removeProvider, style));
  if (f.button(hash("routing-remove", id), text::removeProvider, style)) {
    Json rest = Json::object();
    for (const auto& [name, value] : outside_.now["providers"].members()) {
      if (name != id) rest.set(name, value);
    }
    setOutside("providers", std::move(rest));
  }
  f.text(base, {.size = 12.5f, .below = 8, .mono = true});
  if (!problem.empty()) f.text(problem, {.tone = Tone::warn, .size = 12.5f});
}

// Two things only the user can know about an address of their own.
void RoutingPage::allowed(Flow& f, const string& id, const Json& p) {
  const string base = p["base"].string(), host = rules::hostOf(base);
  const auto question = [&](const char* key, const char* name, const char* note) {
    if (!f.toggle(hash(key, id), name, note, p[key].boolean())) return;
    Json next = p;
    setProvider(id, next.set(key, !p[key].boolean()));
  };
  if (base.starts_with("http:") && rules::isHome(host)) question("allowPlain", text::allowPlain, text::allowPlainNote);
  if (rules::isLocal(host)) question("onThisPC", text::onThisPC, text::onThisPCNote);
}

// The answer of a call about one provider goes under its key box.
void RoutingPage::ask(const string& id, const char* what, const char* call, core::Args args, const char* done) {
  Box& box = boxes_[id];
  if (!box.busy.empty()) return;
  box.busy = what;
  box.said.clear();
  a.s.core->call(call, std::move(args), [this, id, done](const Json& v, const string& error) {
    Box& b = boxes_[id];
    b.busy.clear();
    b.ok = error.empty() && v["ok"].boolean();
    b.said = b.ok ? done : !error.empty() ? error : v["error"].string();
    if (b.ok && v["models"]) {
      b.list = v["models"].items();
      b.listed = true;
    }
    if (b.ok) load();
    a.u.again();
  });
}

void RoutingPage::keyBox(Flow& f, const string& id, const Json& p, bool usable) {
  const rules::KnownProvider* known = rules::knownProvider(id);
  Box& box = boxes_[id];
  const bool have = static_cast<bool>(state_["keys"][id]), empty = box.key.empty();
  const string title = known ? known->title : id, base = p["base"].string();
  const Id field = hash("routing-key", id);
  const ButtonStyle style{.disabled = empty || !usable || !box.busy.empty(), .busy = box.busy == "key",
      .say = string(have ? text::keyReplace : text::keySave) + ": " + title};
  const ButtonStyle bin{.look = Look::danger, .disabled = !box.busy.empty(), .busy = box.busy == "delete",
      .say = string(text::keyDelete) + ": " + title};
  const char* label = have ? text::keyReplace : text::keySave;
  const float buttons = a.u.buttonWidth(label, style) + 8 + (have ? a.u.buttonWidth(text::keyDelete, bin) + 8 : 0);
  f.edit(field, std::max(200.f, std::min(f.w - buttons, 460.f)), box.key, {.hint = text::keyPaste},
      title + ": " + text::key);
  const bool go = f.button(hash("routing-key-save", id), label, style) || (a.u.entered(field) && !style.disabled);
  // Taken out of the box first, so it is in one place less while it is saved.
  if (go) ask(id, "key", "routing:key-set", {id, base, p["allowPlain"], box.key.take()}, text::keyDone);
  if (have && f.button(hash("routing-key-delete", id), text::keyDelete, bin))
    ask(id, "delete", "routing:key-delete", {id}, text::keyGone);
  string note = text::keyNote;
  if (known && *known->keyPage) note += " " + text::keyWhere(known->keyPage) + ".";
  f.text(note, {.size = 12.5f});
}

void RoutingPage::addModel(const string& id, const Json& model) {
  Json p = outside_.now["providers"][id];
  std::vector<Json> list = p["models"].items();
  const string& name = model["id"].string();
  if (std::any_of(list.begin(), list.end(), [&](const Json& m) { return m["id"].string() == name; })) return;
  Price& price = boxes_[id].prices[name];
  price.in.set(shown(model["in"]));
  price.out.set(shown(model["out"]));
  list.push_back(Json::object({{"id", name},
                               {"context", model["context"].number()},
                               {"vision", model["vision"].boolean()},
                               {"in", model["in"]},
                               {"out", model["out"]}}));
  setProvider(id, p.set("models", Json::array(std::move(list))));
}

void RoutingPage::models(Flow& f, const string& id, const Json& p, bool usable) {
  Box& box = boxes_[id];
  const std::vector<Json> list = p["models"].items();
  const bool free = p["onThisPC"].boolean() || (id == "ollama" && rules::isLocal(rules::hostOf(p["base"].string())));
  const auto keep = [&](std::vector<Json> next) {
    Json changed = p;
    setProvider(id, changed.set("models", Json::array(std::move(next))));
  };
  f.gap(4);
  f.heading(text::models, 13.5f, 6);
  if (list.empty()) f.text(text::modelsNone, {.size = 12.5f});
  const ButtonStyle plain{.look = Look::ghost, .sm = true};
  // The heads of the two columns of prices.
  if (!list.empty() && !free) {
    const float at = f.x + f.w - a.u.buttonWidth(text::remove, plain) - 2 * 98;
    a.u.label(text::priceIn, at, f.y, {12, 500, Face::body, 16}, a.u.t->muted, 90);
    a.u.label(text::priceOut, at + 98, f.y, {12, 500, Face::body, 16}, a.u.t->muted, 90);
    f.gap(20);
  }
  for (size_t i = 0; i < list.size(); i++) {
    const string name = list[i]["id"].string();
    const Id key = hash("routing-model", id + "/" + name);
    Price& price = box.prices[name];
    f.gap(0);
    f.words(name, {.tone = Tone::plain, .weight = 500});
    if (!free && (!list[i]["in"] || !list[i]["out"])) f.chip(text::priceMissing, Tone::warn);
    const ButtonStyle bin{.look = Look::ghost, .sm = true, .say = string(text::remove) + " " + name};
    const float gone = a.u.buttonWidth(text::remove, bin);
    f.right((free ? 0 : 2 * 98) + gone);
    // What costs nothing has no price.
    const bool in = !free && f.edit(hashOn("in", key), 90, price.in, {}, name + ": " + text::priceIn);
    const bool out = !free && f.edit(hashOn("out", key), 90, price.out, {}, name + ": " + text::priceOut);
    if (in || out) {
      std::vector<Json> next = list;
      next[i].set("in", typed(price.in)).set("out", typed(price.out));
      keep(std::move(next));
    }
    if (f.button(hashOn("bin", key), text::remove, bin)) {
      std::vector<Json> next = list;
      next.erase(next.begin() + static_cast<ptrdiff_t>(i));
      keep(std::move(next));
    }
  }
  if (!list.empty() && !free) f.text(text::priceNote, {.size = 12.5f});
  const ButtonStyle get{.disabled = !usable || !box.busy.empty(), .busy = box.busy == "list",
      .say = string(text::getList) + ": " + id};
  if (f.button(hash("routing-list", id), box.busy == "list" ? text::gettingList : text::getList, get))
    ask(id, "list", "routing:models", {id, p["base"], p["allowPlain"]}, "");
  const Id by = hash("routing-by-name", id);
  f.edit(by, 240, box.name, {.hint = text::byName}, id + ": " + text::byName);
  const string name = trim(box.name.get());
  const ButtonStyle add{.disabled = name.empty(), .say = string(text::add) + " " + name};
  if (f.button(hash("routing-by-name-add", id), text::add, add) || (a.u.entered(by) && !name.empty())) {
    const auto at = std::find_if(box.list.begin(), box.list.end(),
        [&](const Json& m) { return m["id"].string() == name; });
    addModel(id, at != box.list.end() ? *at : Json::object({{"id", name}}));
    box.name.set({});
  }
  if (box.listed) found(f, id, p, box);
}

// The provider's own list: a click allows a model.
void RoutingPage::found(Flow& f, const string& id, const Json& p, Box& box) {
  const string query = lower(trim(box.find.get()));
  std::vector<const Json*> shownNow;
  size_t fits = 0;
  for (const Json& m : box.list) {
    const string& name = m["id"].string();
    const auto& have = p["models"].items();
    if (lower(name).find(query) == string::npos) continue;
    if (std::any_of(have.begin(), have.end(), [&](const Json& h) { return h["id"].string() == name; })) continue;
    if (++fits <= 100) shownNow.push_back(&m);
  }
  f.gap(6);
  f.edit(hash("routing-find", id), 240, box.find, {.hint = text::find}, id + ": " + text::find);
  f.words(text::found(std::to_string(shownNow.size()), std::to_string(box.list.size())), {.size = 12.5f});
  f.gap(4);
  constexpr float kRow = 32;
  const float height = std::min(228.f, static_cast<float>(shownNow.size()) * kRow + 12);
  if (shownNow.empty()) return;
  const Theme& c = *a.u.t;
  const Rect frame{f.x, f.y, f.w, height}, view = frame.inset(6);
  a.u.fill(frame, c.surface2, 9);
  a.u.border(frame, c.border, 9);
  const float off = a.u.scroll(hash("routing-found", id), view);
  float y = view.y - off;
  Json picked;
  for (const Json* m : shownNow) {
    const string& name = (*m)["id"].string();
    const Id row = hash("routing-pick", id + "/" + name);
    const Rect r{view.x, y, view.w, kRow};
    y += kRow;
    if (r.b() < view.y - kRow || r.y > view.b() + kRow) continue;
    const bool priced = (*m)["in"] && (*m)["out"];
    const string price = priced ? "$" + shown((*m)["in"]) + " / $" + shown((*m)["out"]) : string();
    if (a.u.touch(row, r, Role::button, string(text::add) + " " + name, false, price)) picked = *m;
    if (a.u.hot(row)) a.u.fill(r, c.surface3, 6);
    ui::Text& right = a.u.text(price, {12.5f, 400, Face::body, 20});
    a.u.label(name, r.x + 10, r.y + 6, {13, 400, Face::body, 20}, c.text, r.w - 36 - right.w);
    a.u.draw(right, r.r() - 14 - right.w, r.y + 6, c.muted);
    a.u.focusRing(row, r, 6);
  }
  a.u.scrolled(static_cast<float>(shownNow.size()) * kRow);
  f.y += height;
  f.gap(16);
  if (picked) addModel(id, picked);
}

// ---- the rules

void RoutingPage::ruleSwitch(Flow& f, const char* key, const char* name, const char* note) {
  const bool on = outside_.now["rules"][key].boolean();
  if (f.toggle(hash("routing-rule", key), name, note, on)) setRule(key, !on);
}

void RoutingPage::rulesCard(Flow& f) {
  f.heading(text::rules, 17, 4, Icon::shield);
  f.text(text::rulesLead, {.below = 16});
  const auto note = [&](const char* s) {
    f.gap(-10);
    f.text(s, {.size = 12.5f, .below = 16});
  };
  if (f.field(hash("routing-wish"), text::wish, wish_, {.hint = text::wishExample, .many = true}))
    setRule("wish", trim(wish_.get()));
  note(text::wishNote);
  kinds(f);
  ruleSwitch(f, "whenLocalCannot", text::whenLocalCannot, text::whenLocalCannotNote);
  if (f.field(hash("routing-never"), text::never, never_, {.many = true})) {
    Json lines = Json::array();
    std::istringstream all(never_.get());
    for (string line; std::getline(all, line);) {
      if (string s = trim(line); !s.empty()) lines.push(std::move(s));
    }
    setRule("never", std::move(lines));
  }
  note(text::neverNote);
  ruleSwitch(f, "checkSecrets", text::secrets, text::secretsNote);
  ruleSwitch(f, "images", text::images, "");
  ruleSwitch(f, "noTraining", text::training, text::trainingNote);
  limits(f);
  savedRow(f, "rules", outside_, "routing:save-outside");
  f.line(18);
  tryIt(f);
}

void RoutingPage::kinds(Flow& f) {
  f.text(text::kinds, {.tone = Tone::soft, .weight = 500, .below = 6});
  const std::vector<Json>& now = outside_.now["rules"]["kinds"].items();
  Json next;
  for (const char* kind : rules::kTaskKinds) {
    const auto is = [&](const Json& k) { return k.string() == kind; };
    const bool on = std::any_of(now.begin(), now.end(), is);
    if (f.check(hash("routing-kind", kind), on, kindName(kind))) {
      next = Json::array();
      for (const Json& k : now) {
        if (!is(k)) next.push(k);
      }
      if (!on) next.push(kind);
    }
    f.place(6, 1);
  }
  f.text(text::kindsNote, {.size = 12.5f, .below = 18});
  if (next) setRule("kinds", std::move(next));
}

void RoutingPage::limits(Flow& f) {
  static constexpr std::pair<const char*, const char*> kLimits[] = {
      {"dayUSD", text::day}, {"monthUSD", text::month}, {"dayRequests", text::requests}, {"maxReply", text::maxReply}};
  f.gap(4);
  f.heading(text::limits, 14, 10);
  f.grid(hash("routing-limits"), 4, [&](int i, Flow& c) {
    const auto& [key, name] = kLimits[i];
    Field& box = limit_[key];
    if (c.field(hash("routing-limit", key), name, box, {.invalid = !typed(box)}))
      setRule(key, typed(box) ? typed(box) : Json(0));
  }, {.least = 170, .gap = 16, .below = 4, .plain = true});
  f.text(text::limitsNote, {.size = 12.5f, .below = 8});
  const Json &spent = state_["spent"], &r = state_["outside"]["rules"];
  if (spent["problem"].boolean()) {
    f.text(text::spentProblem, {.tone = Tone::warn, .size = 12.5f});
    return;
  }
  const auto of = [](double n, double most) { return usd(n) + " of " + usd(most); };
  f.text(of(spent["dayUSD"].number(), r["dayUSD"].number()) + " used today · "
          + of(spent["monthUSD"].number(), r["monthUSD"].number()) + " this month · "
          + text::sentToday(shown(spent["dayRequests"]), shown(r["dayRequests"])),
      {.tone = Tone::soft, .size = 12.5f, .weight = 500});
}

void RoutingPage::explain() {
  asking_ = true;
  told_ = {};
  a.s.core->call("routing:explain", {question_.get()}, [this](const Json& v, const string& error) {
    asking_ = false;
    told_ = error.empty() ? v : Json::object({{"ok", false}, {"error", error}});
    a.u.again();
  });
}
void RoutingPage::tryIt(Flow& f) {
  f.heading(text::tryIt, 14, 4);
  f.text(text::tryLead, {.size = 12.5f, .below = 10});
  f.field(hash("routing-question"), text::tryPlaceholder, question_, {.many = true});
  const bool ready = !trim(question_.get()).empty() && !outside_.dirty && !asking_;
  if (f.button(hash("routing-try"), text::tryButton, {.disabled = !ready, .busy = asking_})) explain();
  if (outside_.dirty) f.words(text::tryUnsaved, {.size = 12.5f});
  if (!told_) return;
  f.gap(12);
  if (!told_["ok"].boolean() || told_["model"].string().empty()) {
    f.notice(Tone::warn, Icon::info, told_["error"].string("That did not work."));
    return;
  }
  const bool out = told_["where"].string() == "outside";
  const string model = told_["model"].string();
  string why = told_["why"].string();
  if (out && told_["mostUSD"]) why += " · at most " + usd(told_["mostUSD"].number());
  if (!told_["stays"].string().empty()) why += " · " + text::stayed(told_["stays"].string());
  f.entry(hash("routing-told"), out ? Icon::route : Icon::shield, out ? Tone::warn : Tone::ok,
      out ? text::tryOut(model) : text::tryHere(model), why);
}

void RoutingPage::latest(Flow& f) {
  f.heading(text::latest, 17, 10, Icon::activity);
  const std::vector<Json>& rows = state_["decisions"].items();
  if (rows.empty()) f.text(text::latestNone);
  for (size_t i = 0; i < rows.size(); i++) {
    const Json& row = rows[i];
    if (i) f.line(8);
    const bool out = row["outside"].boolean();
    f.words(row["model"].string(), {.tone = Tone::plain, .weight = 500});
    f.chip(out ? text::out : text::here, out ? Tone::warn : Tone::ok);
    string more = clock(row["at"].string()) + " · " + row["reason"].string();
    if (row["usd"]) more += " · " + usd(row["usd"].number());
    if (row["cached"].number() > 0 && row["tokens"])
      more += " · " + thousands(row["cached"].number()) + " of " + thousands(row["tokens"].number()) + " tokens reused";
    if (!row["stays"].string().empty()) more += " · " + text::stayed(row["stays"].string());
    f.gap(2);
    f.text(more, {.size = 12.5f, .below = 4});
  }
}

float RoutingPage::draw(float x, float y, float w) {
  a.header(y, x, w, text::eyebrow, text::title, text::desc);
  Flow f(a.u, x, y, w);
  if (!error_.empty()) f.notice(Tone::warn, Icon::info, error_);
  if (!state_) {
    if (error_.empty()) f.progress(-1, text::title);
    return f.bottom();
  }
  f.card(hash("routing-ready"), [&](Flow& c) { readyCard(c); });
  f.card(hash("routing-outside-card"), [&](Flow& c) { outsideCard(c); });
  f.card(hash("routing-rules"), [&](Flow& c) { rulesCard(c); });
  f.card(hash("routing-latest"), [&](Flow& c) { latest(c); }, {.below = 0});
  return f.bottom();
}

}  // namespace

std::unique_ptr<Page> makeRouting(App& a) { return std::make_unique<RoutingPage>(a); }

}  // namespace app
