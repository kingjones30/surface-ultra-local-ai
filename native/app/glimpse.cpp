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
constexpr float kRow = 50, kMostRows = 5.5f;             // half a row shows that there are more
constexpr float kHead = 52, kMemory = 42, kFoot = 30;

}  // namespace

// What belongs to this panel alone may end with it: an answer that comes later finds nobody (Glimpse is kept by the
// host for as long as the program runs, so `this` stays good).
Glimpse::Glimpse(App& a, ui::Ui& u) : a(a), u(u) {}

void Glimpse::ask() {
  if (!asking_) {
    asking_ = true;
    a.s.core->call("routing:get", {}, [this](const Json& v, const string& error) {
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
    if (mode == "iced") continue;
    Line l{r->id, r->title, {}, r};
    const EngineModel* e = a.s.router.running ? a.s.router.find(r->id) : nullptr;
    l.there = e && e->state == "loaded";
    l.loading = (e && e->state == "loading") || waiting_ == r->id;
    l.always = mode == "always";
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

// One model: its letters, its name and what is said about it. tail: the room at the right that belongs to a button.
bool Glimpse::row(Flow& f, const Line& l, bool usable, float tail) {
  const Theme& c = *u.t;
  const Rect r{f.x - 8, f.y, f.w + 16, kRow};
  const Id id = hash("row " + l.id);
  const string state = l.loading ? "Loading…" : !l.refused.empty() ? l.refused : l.busy ? "Answering" : l.there ? "Ready" : "";
  const string detail = state + (state.empty() || l.detail.empty() ? "" : " · ") + (l.refused.empty() ? l.detail : "")
      + (l.always ? " · always on" : "");
  bool hit = false;
  if (usable) {
    hit = u.touch(id, r, Role::button, "Switch to " + l.title, !waiting_.empty(), detail);
    if (u.hot(id) && waiting_.empty()) u.fill(r, c.surface2, 10);
    u.focusRing(id, r.inset(1), 10);
  }
  tileOf(u, l.recipe, l.title, r.x + 8, r.y + 9, 32);
  const float x = r.x + 52, room = r.r() - 8 - tail - x;
  u.label(l.title, x, r.y + 6, {13.5f, 600}, l.refused.empty() ? c.text : c.muted, room);
  u.label(detail, x, r.y + 25.5f, {12}, l.busy ? c.ok : c.muted, room);
  if (l.loading) u.spinner(r.r() - 26, r.y + 17, 16, c.accentText);
  else if (usable && u.hot(id)) u.icon(Icon::arrow, r.r() - 26, r.y + 17, 16, c.accentText);
  f.gap(kRow);
  return hit;
}

void Glimpse::head(Flow& f) {
  const Theme& c = *u.t;
  const bool on = a.s.router.running, known = a.s.router.known;
  u.logo(f.x, f.y + 5, 28, c.logo);
  u.label("Super Ultra", f.x + 40, f.y, {15, 600, Face::display}, c.text);
  const char* turning = a.s.busy("start") ? "Starting…" : a.s.busy("stop") ? "Stopping…" : nullptr;
  u.fill({f.x + 41, f.y + 26.5f, 7, 7}, !known ? c.muted : on ? c.ok : c.warn, 3.5f);
  u.label(turning ? string(turning) : !known ? "Looking…" : on ? "Running on port " + std::to_string(a.s.settings.port) : "Stopped",
      f.x + 54, f.y + 20.5f, {12}, c.muted);
  const ButtonStyle style{.look = on ? Look::secondary : Look::primary, .sm = true, .disabled = !known,
      .busy = turning != nullptr,
      .say = on ? "Stop the engine" : "Start the engine"};
  const char* label = on ? "Stop" : "Start";
  if (u.button(hash("turn"), f.x + f.w - u.buttonWidth(label, style), f.y + 4, label, style) && !turning) {
    if (on) a.s.stopRouter({}, false);
    else a.s.startRouter([this](const Answer& r) { said({}, r.detail, r.ok); }, false);
  }
  f.gap(kHead);
}

void Glimpse::memory(Flow& f) {
  if (!known(freeMiB_) || !known(totalMiB_) || totalMiB_ <= 0) return;
  const Theme& c = *u.t;
  const double free = freeMiB_ * kMiBinGB, total = totalMiB_ * kMiBinGB, used = total - free;
  u.label("Graphics memory", f.x, f.y, {12, 500}, c.text2);
  const string words = gigabytes(free) + " of " + gigabytes(total) + " free";
  u.label(words, f.x + f.w - u.measure(words, {12}), f.y, {12}, c.muted);
  const Rect bar{f.x, f.y + 22, f.w, 6};
  u.touch(hash("memory"), bar, Role::progress, "Graphics memory in use: " + words, false,
      std::to_string(std::lround(used / total * 100)), false);
  u.track(bar, static_cast<float>(used / total));
  f.gap(kMemory);
}

void Glimpse::running(Flow& f, const std::vector<Line>& all) {
  f.caps("Running now", 6);
  bool any = false;
  for (const Line& l : all) {
    if (!l.there && !l.loading) continue;
    any = true;
    const float y = f.y;
    const bool canLeave = !l.beside && l.there && !l.loading;
    row(f, l, false, 34);
    if (canLeave && u.iconButton(hash("unload " + l.id), {f.x + f.w - 28, y + 10, 30, 30}, Icon::x, 16, "Unload " + l.title,
        !waiting_.empty()))
      unload(l);
  }
  if (!any) {
    f.text(a.s.router.running ? "No model is loaded. Pick one, or the next question loads the one it needs."
        : "Nothing runs. Picking a model starts the engine too.", {.size = 13, .below = 10});
  }
}

void Glimpse::others(Flow& f, const std::vector<Line>& all) {
  std::vector<const Line*> list;
  for (const Line& l : all) if (!l.there && !l.loading) list.push_back(&l);
  if (all.empty()) {
    f.gap(8);
    f.text("No model is on this PC yet.", {.size = 13, .below = 10});
    if (f.button(hash("get"), "Choose a model", {.look = Look::primary, .sm = true})) open("models");
    return;
  }
  if (list.empty()) return;
  const bool one = std::none_of(all.begin(), all.end(), [](const Line& l) { return l.there; });
  f.caps(one ? "Load a model" : "Switch to", 10);
  const float tall = kRow * static_cast<float>(list.size()), shown = std::min(tall, kRow * kMostRows);
  const Rect view{f.x - 10, f.y, f.w + 20, shown};
  const float off = u.scroll(hash("list"), view, tall > shown);
  Flow in(u, f.x, f.y - off, f.w);
  for (const Line* l : list) {
    if (row(in, *l, l->refused.empty(), 34)) use(*l);
  }
  u.scrolled(tall);
  f.gap(shown + 4);
}

void Glimpse::foot(Flow& f) {
  if (!saidText_.empty()) {
    f.gap(8);
    f.notice(Tone::warn, Icon::info, saidText_);
  }
  f.gap(8);
  u.fill({f.x - 16, f.y, f.w + 32, 1}, u.t->border);
  f.gap(12);
  const float y = f.y;
  if (u.button(hash("open"), f.x, y, "Open Super Ultra", {.look = Look::primary, .sm = true})) open("");
  const float next = f.x + u.buttonWidth("Open Super Ultra", {.sm = true}) + 8;
  if (u.button(hash("chat"), next, y, "Chat", {.sm = true, .icon = Icon::chat, .iconSize = 14})) open("chat");
  const float right = f.x + f.w;
  if (u.iconButton(hash("quit"), {right - 28, y, 30, 30}, Icon::x, 16, "Quit Super Ultra")) quit();
  if (u.iconButton(hash("skins"), {right - 62, y, 30, 30}, Icon::wand, 16, "Skins")) open("settings:skins");
  if (u.iconButton(hash("monitor"), {right - 96, y, 30, 30}, Icon::activity, 16, "Monitor")) open("monitor");
  f.gap(kFoot);
}

float Glimpse::draw() {
  a.dress();
  u.start(a.colours());
  u.border(u.whole(), u.t->borderStrong, 0);
  u.area(ui::Area::dialog, "Super Ultra models", u.whole());
  if (!a.contrast) u.glow(kWidth * .75f, -120, 420, 260, ui::fade(u.t->accent, u.t->dark ? .16f : .10f), u.whole());
  Flow f(u, 16, 16, kWidth - 32);
  head(f);
  memory(f);
  const std::vector<Line> all = lines();
  running(f, all);
  others(f, all);
  foot(f);
  const float bottom = f.bottom() + 16;
  u.finish();
  return bottom;
}

}  // namespace app
