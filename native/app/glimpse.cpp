#include "glimpse.h"

#include <algorithm>

using std::string;

namespace app {
namespace {

using ui::Flow;
using ui::Tone;

string gigabytes(double gb) {
  char out[32];
  snprintf(out, sizeof out, gb >= 100 ? "%.0f GB" : "%.1f GB", gb);
  return out;
}
constexpr double kMiBinGB = 1048576 / 1e9;
constexpr float kEdge = 14, kRow = 40, kMostRows = 5.5f;  // half a row shows that there are more
constexpr float kHead = 30, kMemory = 26, kFoot = 26, kSmall = 24;

}  // namespace

// What belongs to this panel alone may end with it: an answer that comes later finds nobody (Glimpse is kept by the
// host for as long as the program runs, so `this` stays good).
Glimpse::Glimpse(App& a, ui::Ui& u) : a(a), u(u) {}

void Glimpse::ask() {
  if (!asking_) {
    asking_ = true;
    a.s.core->call("routing:live", {}, [this](const Json& v, const string& error) {
      asking_ = false;
      now_ = error.empty() ? v["now"] : Json();
      if (changed) changed();
    });
  }
  if (!gauging_) {
    gauging_ = true;
    a.s.core->call("dashboard:memory", {}, [this](const Json& v, const string&) {
      gauging_ = false;
      freeMiB_ = v["gpuFreeMiB"].number(kNone);
      totalMiB_ = v["gpuTotalMiB"].number(kNone);
      if (changed) changed();
    });
  }
}

void Glimpse::opened() {
  saidText_.clear();
  a.s.core->call("routing:get", {}, [this](const Json& v, const string& error) {
    if (error.empty()) several_ = v["ready"]["mode"].string() != "one";
    if (changed) changed();
  });
  tick();
}

void Glimpse::tick() {
  a.s.tick(true, 1000);
  edition().refresh();
  ask();
}

std::vector<Glimpse::Line> Glimpse::lines() const {
  std::vector<Line> out;
  const auto guarded = [&](const string& id) -> const Json* {
    for (const Json& m : now_["models"].items()) if (m["id"].string() == id) return &m;
    return nullptr;
  };
  for (const Recipe* r : a.s.downloaded()) {
    const string mode = a.s.mode(r->id);
    Line l{r->id, r->title, {}, r};
    const EngineModel* e = a.s.router.running ? a.s.router.find(r->id) : nullptr;
    l.there = e && e->state == "loaded";
    l.loading = (e && e->state == "loading") || waiting_ == r->id;
    l.always = mode == "always";
    l.iced = mode == "iced";
    if (const Json* g = guarded(r->id); g && l.there) {
      l.busy = (*g)["busy"].boolean();
      if ((*g)["gb"].number() > 0) l.detail = gigabytes((*g)["gb"].number());
    }
    if (l.detail.empty() && r->memoryGB > 0) l.detail = gigabytes(r->memoryGB);
    out.push_back(std::move(l));
  }
  // What the router has loaded without a recipe here, such as a model of the user's own list.
  for (const EngineModel& e : a.s.router.models) {
    const bool listed = std::any_of(out.begin(), out.end(), [&](const Line& l) { return l.id == e.id; });
    if (listed || (e.state != "loaded" && e.state != "loading")) continue;
    Line l{e.id, e.id};
    l.there = e.state == "loaded";
    l.loading = !l.there || waiting_ == e.id;
    out.push_back(std::move(l));
  }
  for (const OtherModel& m : edition().models()) {
    Line l{m.id, m.title, edition().engineName()};
    l.beside = true;
    l.there = m.loaded;
    l.loading = waiting_ == m.id;
    l.refused = m.refused;
    if (const Json* g = guarded(m.id); g && l.there) l.busy = (*g)["busy"].boolean();
    out.push_back(std::move(l));
  }
  return out;
}

void Glimpse::said(const string& id, const string& text, bool ok) {
  if (waiting_ == id) waiting_.clear();
  saidText_ = ok ? string() : text;
  saidOk_ = ok;
  if (!ok) u.announce(text);
  tick();
  if (changed) changed();
}

void Glimpse::use(const Line& l) {
  if (!waiting_.empty()) return;
  waiting_ = l.id;
  saidText_.clear();
  u.announce("Loading " + l.title);
  if (l.beside) {
    return edition().load(l.id, [this, id = l.id](const string& no) { said(id, no, no.empty()); });
  }
  const auto load = [this, id = l.id] { a.s.load(id, [this, id](const Answer& r) { said(id, r.detail, r.ok); }); };
  if (a.s.router.running) return load();
  a.s.startRouter([this, load, id = l.id](const Answer& r) {
    if (!r.ok) return said(id, r.detail, false);
    a.s.router.running = true;
    load();
  }, false);
}

void Glimpse::unload(const Line& l) {
  if (!waiting_.empty()) return;
  waiting_ = l.id;
  a.s.unload(l.id, [this, id = l.id](const Answer& r) { said(id, r.detail, r.ok); });
}

// One after the other: each leaves before the next is asked to, and the new one comes last.
void Glimpse::swap(const Line& l, const std::vector<Line>& all) {
  for (const Line& other : all) {
    if (!other.there || other.beside || other.always || other.busy || other.id == l.id) continue;
    waiting_ = l.id;
    a.s.unload(other.id, [this, l, all, gone = other.id](const Answer& r) {
      waiting_.clear();
      if (!r.ok) return said(l.id, r.detail, false);
      std::vector<Line> left = all;
      std::erase_if(left, [&](const Line& x) { return x.id == gone; });
      swap(l, left);
    });
    return;
  }
  use(l);
}

void Glimpse::keep(const Line& l, const string& mode) {
  u.announce(l.title + (mode == "iced" ? " is on ice" : mode == "always" ? " stays loaded" : " loads when it is needed"));
  a.s.setMode(l.id, mode, [this, id = l.id](const Answer& r) { said(id, r.detail, r.ok); });
}

bool Glimpse::action(Flow& f, const Line& l, int place, Icon icon, const string& says, bool on) {
  const Rect r{f.x + f.w - kSmall * static_cast<float>(place + 1) + 4, f.y + (kRow - kSmall) / 2, kSmall, kSmall};
  const Id id = hash(std::to_string(static_cast<int>(icon)) + l.id);
  const bool hit = u.touch(id, r, Role::button, says, !waiting_.empty());
  const bool over = u.hot(id) && waiting_.empty();
  if (over) u.fill(r, u.t->surface3, 5);
  u.icon(icon, r.x + 5, r.y + 5, 14, over ? u.t->text : on ? u.t->accentText : u.t->muted);
  u.focusRing(id, r, 5);
  u.tip(id, says);
  return hit;
}

// One model: a plain sign for what it is, its name, and how large it is. No colours but where something runs.
bool Glimpse::row(Flow& f, const Line& l, int buttons, bool usable) {
  const Theme& c = *u.t;
  const Id id = hash("row " + l.id);
  const float tail = kSmall * static_cast<float>(buttons) + (buttons ? 2 : 0);
  const Rect whole{f.x - 6, f.y, f.w + 12, kRow}, r{whole.x, whole.y, whole.w - tail - 2, kRow};
  const string state = l.loading ? "Loading" : !l.refused.empty() ? l.refused : l.busy ? "Answering" : "";
  const string size = l.refused.empty() ? l.detail : "";
  const string detail = state + (state.empty() || size.empty() ? "" : " · ") + size + (l.always ? " · always on" : "");
  bool hit = false;
  if (usable) {
    hit = u.touch(id, r, Role::button, "Load " + l.title, !waiting_.empty(), detail);
    if (u.hot(id) && waiting_.empty()) u.fill(whole, c.surface2, 6);
    u.focusRing(id, r.inset(1), 6);
  }
  const Rect sign{f.x, f.y + 8, 24, 24};
  const Icon what = l.beside ? Icon::rocket : l.recipe && l.recipe->vision ? Icon::eye : Icon::chat;
  u.fill(sign, l.there ? c.accentSoft : c.surface2, 6);
  if (l.loading) u.spinner(sign.x + 5, sign.y + 5, 14, c.accentText);
  else u.icon(what, sign.x + 5, sign.y + 5, 14, l.there ? c.accentText : c.muted);
  const float x = sign.r() + 10, room = r.r() - x;
  u.label(l.title, x, r.y + 4.5f, {12.5f, 600}, l.iced || !l.refused.empty() ? c.muted : c.text, room);
  u.label(detail, x, r.y + 21, {11}, l.busy ? c.ok : c.muted, room);
  return hit;
}

void Glimpse::heading(Flow& f, std::string_view what) {
  f.gap(8);
  u.fill({0, f.y, u.width(), 1}, u.t->border);
  f.gap(9);
  u.label(what, f.x, f.y, {11.5f, 600}, u.t->muted);
  f.gap(19);
}

void Glimpse::head(Flow& f) {
  const Theme& c = *u.t;
  const bool on = a.s.router.running, known = a.s.router.known;
  u.logo(f.x - 2, f.y + 3, 20, c.logo);
  const float after = f.x + 24 + u.label("Super Ultra", f.x + 24, f.y + 4, {13, 600, Face::display}, c.text) + 10;
  const bool turning = a.s.busy("start") || a.s.busy("stop");
  u.fill({after, f.y + 10, 6, 6}, !known ? c.muted : on ? c.ok : c.warn, 3);
  const string state = a.s.busy("start") ? "Starting" : a.s.busy("stop") ? "Stopping" : !known ? "Looking"
      : on ? "Port " + std::to_string(a.s.settings.port) : "Stopped";
  u.label(state, after + 11, f.y + 5, {11.5f}, c.muted);
  const float right = f.x + f.w + 4;
  if (u.iconButton(hash("turn"), {right - 26, f.y, 26, 26}, Icon::power, 15, on ? "Stop the engine" : "Start the engine",
      !known || turning, 5)) {
    if (on) a.s.stopRouter({}, false);
    else a.s.startRouter([this](const Answer& r) { said({}, r.detail, r.ok); }, false);
  }
  if (u.iconButton(hash("settings"), {right - 54, f.y, 26, 26}, Icon::settings, 15, "Settings", false, 5)) open("settings");
  f.gap(kHead);
}

void Glimpse::memory(Flow& f) {
  if (!known(freeMiB_) || !known(totalMiB_) || totalMiB_ <= 0) return;
  const Theme& c = *u.t;
  const double free = freeMiB_ * kMiBinGB, total = totalMiB_ * kMiBinGB, used = total - free;
  const string words = gigabytes(free) + " of " + gigabytes(total) + " free";
  u.label("Graphics memory", f.x, f.y, {11}, c.muted);
  u.label(words, f.x + f.w - u.measure(words, {11}), f.y, {11}, c.muted);
  const Rect bar{f.x, f.y + 19, f.w, 3};
  u.touch(hash("memory"), bar, Role::progress, "Graphics memory in use: " + words, false,
      std::to_string(std::lround(used / total * 100)), false);
  u.track(bar, static_cast<float>(used / total));
  f.gap(kMemory);
}

void Glimpse::running(Flow& f, const std::vector<Line>& all) {
  heading(f, "Running");
  bool any = false;
  for (const Line& l : all) {
    if (!l.there && !l.loading) continue;
    any = true;
    const bool ours = l.recipe && l.there && !l.loading;
    row(f, l, l.beside || l.loading ? 1 : ours ? 4 : 1, false);
    if (l.there && !l.loading) {
      int place = 0;
      if (!l.beside && action(f, l, place++, Icon::eject, "Unload " + l.title)) unload(l);
      if (ours && action(f, l, place++, Icon::snow, "Put " + l.title + " on ice")) keep(l, "iced");
      if (ours && action(f, l, place++, Icon::pin, l.always ? "Do not keep " + l.title + " loaded"
          : "Keep " + l.title + " always on", l.always)) keep(l, l.always ? "swap" : "always");
      if ((ours || l.beside) && action(f, l, place++, Icon::chat, "Chat with " + l.title)) open("chat:" + l.id);
    }
    f.gap(kRow);
  }
  if (any) return;
  f.text(a.s.router.running ? "Nothing is loaded. The next question loads the model it needs."
      : "The engine is stopped. Loading a model starts it.", {.size = 12, .below = 4});
}

void Glimpse::others(Flow& f, const std::vector<Line>& all) {
  std::vector<const Line*> list;
  for (const Line& l : all) if (!l.there && !l.loading && !l.iced) list.push_back(&l);
  for (const Line& l : all) if (!l.there && !l.loading && l.iced) list.push_back(&l);
  if (all.empty()) {
    heading(f, "Models");
    f.text("No model is on this PC yet.", {.size = 12, .below = 8});
    if (f.button(hash("get"), "Choose a model", {.look = Look::primary, .sm = true})) open("models");
    return;
  }
  if (list.empty()) return;
  heading(f, "On this PC");
  const float tall = kRow * static_cast<float>(list.size()), shown = std::min(tall, kRow * kMostRows);
  const Rect view{f.x - 8, f.y, f.w + 16, shown};
  const float off = u.scroll(hash("list"), view, tall > shown);
  Flow in(u, f.x, f.y - off, f.w - 4);
  for (const Line* l : list) {
    const bool usable = l->refused.empty() && !l->iced;
    if (row(in, *l, l->iced || l->beside ? 1 : several_ ? 3 : 2, usable)) use(*l);
    if (l->iced) {
      if (action(in, *l, 0, Icon::snow, "Take " + l->title + " off the ice", true)) keep(*l, "swap");
    } else if (l->beside) {
      if (usable && action(in, *l, 0, Icon::swap, "Swap to " + l->title)) use(*l);
    } else {
      if (action(in, *l, 0, Icon::snow, "Put " + l->title + " on ice")) keep(*l, "iced");
      if (action(in, *l, 1, Icon::swap, "Swap to " + l->title)) swap(*l, all);
      if (several_ && action(in, *l, 2, Icon::play, "Load " + l->title + " beside what runs")) use(*l);
    }
    in.gap(kRow);
  }
  u.scrolled(tall);
  f.gap(shown);
}

void Glimpse::foot(Flow& f) {
  if (!saidText_.empty()) {
    f.gap(8);
    f.notice(Tone::warn, Icon::info, saidText_);
  }
  f.gap(8);
  u.fill({0, f.y, u.width(), 1}, u.t->border);
  f.gap(7);
  const Id id = hash("open");
  const char* label = "Open Super Ultra";
  const Rect r{f.x - 6, f.y, u.measure(label, {12, 500}) + 12, kFoot};
  if (u.touch(id, r, Role::button, label)) open("");
  if (u.hot(id)) u.fill(r, u.t->surface2, 5);
  u.label(label, f.x, f.y + 5, {12, 500}, u.hot(id) ? u.t->text : u.t->text2);
  u.focusRing(id, r, 5);
  float x = f.x + f.w + 4 - kFoot;
  const auto foot = [&](const char* what, Icon icon, const char* says) {
    const bool hit = u.iconButton(hash(what), {x, f.y, kFoot, kFoot}, icon, 14, says, false, 5);
    x -= kFoot + 2;
    return hit;
  };
  if (foot("quit", Icon::x, "Quit Super Ultra")) quit();
  if (foot("skins", Icon::wand, "Skins")) open("settings:skins");
  if (foot("monitor", Icon::activity, "Monitor")) open("monitor");
  if (foot("chat", Icon::chat, "Chat")) open("chat");
  f.gap(kFoot);
}

float Glimpse::draw() {
  a.dress();
  u.start(a.colours());
  u.fill(u.whole(), u.t->surface);
  u.border(u.whole(), u.t->borderStrong, 0);
  u.area(ui::Area::dialog, "Super Ultra models", u.whole());
  Flow f(u, kEdge, 10, kWidth - 2 * kEdge);
  head(f);
  memory(f);
  const std::vector<Line> all = lines();
  running(f, all);
  others(f, all);
  foot(f);
  const float bottom = f.bottom() + 7;
  u.finish();
  return bottom;
}

}  // namespace app
