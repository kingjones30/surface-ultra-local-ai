#include <algorithm>
#include <cmath>
#include "app.h"
#include "beta.h"
#include "edition_ui.h"
#include "flow.h"
#include "system.h"
using std::string;
namespace app {
namespace shell = copy::shell;
namespace {
constexpr float kTitle = 40, kSide = 252, kFolded = 64;
const PageInfo* info(std::string_view id) {
  for (auto& p : kPages) if (id == p.id) return &p;
  return nullptr;
}

const char* groupName(Group g) {
  return g == Group::setup ? "setup" : g == Group::build ? "build" : g == Group::system ? "system"
      : "workspace";
}

const char* groupLabel(Group g) {
  return g == Group::setup ? shell::groups::setup : g == Group::build ? shell::groups::build
      : g == Group::system ? shell::groups::system : shell::groups::workspace;
}

string progress(int n) { return std::to_string(n) + " of 5 done"; }
}  // namespace

App::App(ui::Ui& u, Store& s) : u(u), s(s) {
  // The first page: Home once the engine or a model is there, else the welcome page.
  if (!s.engineThere && !s.stepDone("models")) page_ = "welcome";
  if (auto* p = info(page_); p && p->group != Group::workspace) open_ = groupName(p->group);
  if (s.stepsDone() < 5) open_ = "setup";
  slide_ = s.collapsed || cramped() ? kFolded : kSide;
  if (page_ == "home" && !s.tourSeen) tour_ = 0;
  using namespace copy::palette;
  for (auto& p : kPages) if (edition().lists(p.id))
    commands_.push_back({p.id, p.title, p.group == Group::setup ? "Get started"
        : p.group == Group::workspace ? "Use" : p.group == Group::build ? "Build" : "Manage", true});
  commands_.insert(commands_.end(),
      {{"start-router", actions::startRouter, actionHints::startRouter},
          {"stop-router", actions::stopRouter, actionHints::stopRouter},
          {"start-services", actions::startServices, actionHints::startServices},
          {"open-copilot", actions::openCopilot, actionHints::openCopilot},
          {"doctor", actions::doctor, actionHints::doctor},
          {"new-chat", actions::newChat, actionHints::newChat},
          {"replay-tour", actions::replay, actionHints::replay}});
}

App::~App() = default;
Page* App::at(const string& id) {
  auto& page = pages_[id];
  if (!page) page = makePage(*this, id);
  return page.get();
}

void App::go(const string& to, const string& what) {
  Page* next = at(to);
  if (!next) return;
  const bool same = to == page_;
  if (!same) {
    if (Page* now = at(page_)) now->close();
    page_ = to;
    u.scrollTo(hash("main"), 0);
    shown_ = 0;
  }
  if (auto* p = info(to); p && p->group != Group::workspace) open_ = groupName(p->group);
  fly_.clear();
  over_.clear();
  if (!same) next->open();
  if (!what.empty()) next->show(what);
  s.refreshSetup();
  u.again();
}

void App::pushed(const string& channel, const Json& value) {
  s.pushed(channel, value);
  for (auto& [id, page] : pages_) { if (page) page->pushed(channel, value); }
}

void App::tick() {
  edition().tick();
  if (Page* p = at(page_)) p->tick();
}

string App::leave() {
  if (Page* p = at(page_)) p->close();
  string why;
  for (const auto& [id, page] : pages_) {
    if (const string wrong = page ? page->saveNow() : string(); !wrong.empty()) why = wrong;
  }
  return why;
}

void App::stay() {
  if (Page* p = at(page_)) p->open();
  u.again();
}

bool App::dropped(const std::vector<std::wstring>& files) {
  Page* p = at(page_);
  return p && over_.empty() && p->dropped(files);
}

bool App::pastePicture() {
  Page* p = at(page_);
  return p && over_.empty() && p->pastePicture();
}

// ---- parts that pages share
string upper(std::string_view s) {
  string o(s);
  for (char& c : o) if (c >= 'a' && c <= 'z') c -= 32;
  return o;
}

void App::header(float& y, float x, float w, const char* eyebrow, const char* title, const string& desc,
    float below) {
  u.label(upper(eyebrow), x, y, {11.5f, 600, Face::body, 18.4f, .92f}, u.t->subtle);
  y += 24.4f;
  auto& t = u.text(title, {26, 600, Face::display, 30.68f, -.5f}, w);
  u.draw(t, x, y, u.t->text);
  u.heading({x, y, t.w, t.h}, title, 1);
  y += t.h + 6;
  if (!desc.empty()) {
    // Lines of about the same length: no last line with one word on it.
    const Type type{14.5f, 400, Face::body, 23.2f};
    float room = std::min(w, 600.f);
    const float tall = u.text(desc, type, room).h;
    while (tall > type.line * 1.5f && room > 300 && u.text(desc, type, room - 20).h <= tall) room -= 20;
    y += paragraph(desc, x, y, room, type, u.t->muted) + 12;
  }
  y += below;
}

void App::card(Rect r, float radius, bool lift) {
  if (lift) u.shadow(r, radius, 6, 20, {0, 0, 0, u.t->dark ? .28f : .06f});
  else u.shadow(r, radius, 1, 2, {0, 0, 0, u.t->dark ? .35f : .06f});
  u.fill(r, u.t->surface, radius);
  u.border(r, lift ? u.t->borderStrong : u.t->border, radius);
}

float App::empty(float x, float y, float w, std::string_view title, std::string_view text) {
  auto& a = u.text(title, {16, 600, Face::body, 24, -.1f}, w - 26),
      &b = u.text(text, {14, 400, Face::body, 22.4f}, w - 26);
  float h = 41 + a.h + 6 + b.h + 12 + 41;
  u.border({x, y + 16, w, h}, u.t->borderStrong, 12);
  u.draw(a, x + (w - a.w) / 2, y + 57, u.t->text);
  u.draw(b, x + (w - b.w) / 2, y + 57 + a.h + 6, u.t->muted);
  return h + 32;
}

// ---- title bar
void App::titleBar(bool maximised, bool active) {
  const float w = u.width();
  auto& c = *u.t;
  u.fill({0, 0, w, kTitle}, c.bgSubtle);
  u.fill({0, kTitle - 1, w, 1}, c.border);
  logo(16, 9.5f, 20);
  const float name = u.label("Super Ultra", 45, 9.4f, {13.5f, 600, Face::display, 0, -.1f}, active ? c.text2 : c.muted);
  if (core::build().beta) {
    const ui::Type tiny{11, 600};
    const Rect pill{45 + name + 9, 10.5f, u.measure(beta::kPill, tiny) + 14, 18};
    u.fill(pill, c.accentSofter, 9);
    u.label(beta::kPill, pill.x + 7, pill.y + .8f, tiny, c.accentText);
  }
  float x = w - 6 - 124;
  const Icon icons[] = {Icon::minus, Icon::maximise, Icon::x};
  const char* names[] = {shell::minimise, maximised ? "Restore" : shell::maximise, shell::close};
  const char* does[] = {"min", "max", "close"};
  for (int i = 0; i < 3; i++) {
    Rect r{x + i * 42.f, 4.5f, 40, 30};
    Id id = hash("window", i);
    bool hit = u.touch(id, r, Role::button, names[i], false, {}, false), on = u.hot(id);
    if (on) u.fill(r, i == 2 ? ui::hex(0xD92636) : c.surface2, 7);
    float size = i == 1 ? 14.f : 16.f;
    u.icon(icons[i], r.x + (40 - size) / 2, r.y + (30 - size) / 2, size, on
        ? (i == 2 ? ui::hex(0xFFFFFF) : c.text) : c.muted);
    if (hit && window) window(does[i]);
  }
  string busy = s.busyText();
  float right = x - 12;
  if (!busy.empty()) {
    auto& t = u.text(busy, {12}, 240, 1);
    Rect r{right - t.w - 42, 7, t.w + 42, 25};
    u.fill(r, c.surface2, 12.5f);
    u.border(r, c.border, 12.5f);
    u.icon(Icon::retry, r.x + 11, r.y + 6, 13, c.muted, 1.75f,
        static_cast<float>(GetTickCount64() % 1000) * .36f);
    u.after(33);
    u.draw(t, r.x + 31, r.y + 3.5f, c.muted);
    right = r.x - 8;
  }
  drag_ = {0, 0, std::max(0.f, right), kTitle};
}

// ---- sidebar
bool App::nav(Rect r, const PageInfo& p, bool child, bool marks, bool folded) {
  auto& c = *u.t;
  const bool on = page_ == p.id;
  Id id = hash("nav", p.id);
  bool hit = u.touch(id, r, Role::tab, p.title, false, on ? "selected" : ""), hot = u.hot(id);
  if (on) {
    u.fill(r, c.surface2, 8);
    u.border(r, c.border, 8);
    if (!child) {
      float left = folded ? 10.f : 12.f;
      u.clip({r.x - left, r.y, 3, r.h});
      u.fill({r.x - left - 3, r.y + 8, 6, r.h - 16}, c.accent, 3);
      u.unclip();
    }
  } else if (hot) u.fill(r, c.surface, 8);
  Color ink = on || hot ? c.text : c.muted;
  float x = r.x + (folded ? (r.w - 17) / 2 : child && r.w > 210 ? 36.f : 10.f);
  u.icon(p.icon, x, r.y + (r.h - 17) / 2, 17, on ? c.accentText : ink);
  u.focusRing(id, r, 8);
  if (folded) {
    u.tip(id, p.title);
    return hit;
  }
  const float size = child ? 13.f : 13.5f;
  u.label(p.title, x + 27, r.y + r.h / 2 - size * .75f, {size, 500}, ink, r.r() - x - 27 - (marks ? 35 : 10));
  if (marks) {
    float cx = r.r() - 17.5f, cy = r.y + r.h / 2;
    if (s.stepDone(p.id)) {
      u.fill({cx - 7.5f, cy - 7.5f, 15, 15}, c.okSoft, 7.5f);
      u.icon(Icon::checkmark, cx - 5.5f, cy - 5.5f, 11, c.ok, 3);
    } else u.ring(cx, cy, 6.75f, 1.5f, 1, c.n600);
  }
  return hit;
}

void App::groupRow(float& y, float x, float w, Group g, bool folded) {
  auto& c = *u.t;
  const bool low = u.height() < 760, tiny = u.height() < 680;
  const int done = s.stepsDone();
  const bool setup = g == Group::setup, pending = setup && done < 5;
  const string name = groupName(g);
  bool open = !folded && open_ == name, has = false;
  int n = 0;
  for (auto& p : kPages) if (p.group == g && edition().lists(p.id)) {
    n++;
    has |= page_ == p.id;
  }
  const char* label = setup ? (pending ? shell::setupFinish : shell::setupComplete) : groupLabel(g);
  const float row = folded ? (u.height() < 680 ? 32.f : 36.f) : pending ? (low ? 34.f : 40.f) : low ? 29.f
      : 32.f, child = low ? 27.f : 30.f;
  const float items = open ? 1 + n * (child + 1) - 1 + 4 : 0;
  Rect box{x, y, w, row + items};
  if (pending && !folded) {
    y += tiny ? 0 : 2;
    box = {x, y, w, row + items + 8};
    u.fill(box, c.surface, 12);
    u.border(box, c.border, 12);
  }
  Rect r = pending && !folded ? Rect{x + 4, y + 4, w - 8, row}
  : Rect{x, y, w, row};
  Id id = hash("group", name);
  bool hit = u.touch(id, r, Role::list, label, false, open || (folded && fly_ == name) ? "open" : "closed"), hot = u.hot(id)
      || fly_ == name;
  if (hot) u.fill(r, pending && !folded ? c.surface2 : c.surface, 8);
  Color ink = hot || has || open ? c.text : c.muted;
  const float mid = r.y + row / 2;
  float ix = folded ? r.x + (r.w - (setup ? 22 : 17)) / 2 : r.x + 10;
  if (setup && pending) {
    u.ring(ix + 11, mid, 9.5f, 3, 1, c.surface3);
    u.ring(ix + 11, mid, 9.5f, 3, done / 5.f, c.accent);
    auto& t = u.text(std::to_string(done), {10.5f, 700});
    u.draw(t, ix + 11 - t.w / 2, mid - 7.9f, c.text2);
  } else if (setup) {
    u.fill({ix, mid - 11, 22, 22}, c.okSoft, 11);
    u.icon(Icon::checkmark, ix + 5.5f, mid - 5.5f, 11, c.ok, 3);
  } else u.icon(g == Group::build ? Icon::build : Icon::wrench, ix, mid - 8.5f, 17, has ? c.accentText : ink);
  u.focusRing(id, r, 8);
  if (folded) {
    if (has) {
      u.clip({r.x - 10, r.y, 3, r.h});
      u.fill({r.x - 13, r.y + 10, 6, r.h - 20}, c.accent, 3);
      u.unclip();
    }
    if (u.hot(id)) {
      if (fly_ != name) flyHeld_ = false;
      fly_ = name;
      flyLeft_ = 0;
      u.again();
    } else if (hit) {   // by keyboard or screen reader: it stays, and the focus goes in
      flyHeld_ = flyEntered_ = fly_ != name;
      fly_ = flyHeld_ ? name : "";
      u.again();
    }
    if (fly_ == name) flyY_ = r.y - 6;
    y += row;
    return;
  }
  float tx = ix + (setup ? 32 : 27);
  if (pending && !tiny) {
    u.label(label, tx, mid - 16.1f + 1, {13.5f, 500, Face::body, 16.2f}, ink);
    u.label(progress(done), tx, mid + 1.2f, {11.5f, 400, Face::body, 13.8f}, c.subtle);
  } else u.label(label, tx, mid - 10.1f, {13.5f, 500}, ink);
  u.icon(Icon::chevron, r.r() - 24, mid - 7, 14, c.subtle, 1.75f, open ? 90.f : 0);
  if (hit) { open_ = open ? "" : name; }
  if (open) {
    float cy = r.b() + 1;
    u.fill({r.x + 18, r.b() + 2, 1, items - 8}, c.border);
    for (auto& p : kPages) if (p.group == g && edition().lists(p.id)) {
      if (nav({r.x, cy, r.w, child}, p, true, setup && string(p.id) != "welcome", false)) go(p.id);
      cy += child + 1;
    }
  }
  y = box.b() + (pending ? (tiny ? 4 : 6) : 0);
}

void tileOf(ui::Ui& u, const Recipe* r, const string& title, float x, float y, float size) {
  unsigned from = kFamilyFrom, to = kFamilyTo;
  for (const auto& f : kFamilies) {
    if (!r || r->family != f.family) continue;
    from = f.from;
    to = f.to;
  }
  const float radius = size / 4, letters = size / 3;
  u.shadow({x, y, size, size}, radius, 2, 8, {0, 0, 0, .25f});
  u.gradient({x, y, size, size}, ui::hex(from), ui::hex(to), radius, true);
  ui::Text& t = u.text(r ? monogramOf(*r) : title.substr(0, 2), {letters, 700, Face::display, 0, letters / 50});
  u.draw(t, x + (size - t.w) / 2, y + (size - t.h) / 2, {1, 1, 1, 1});
}

void App::sidebar(Rect r) {
  auto& c = *u.t;
  const bool folded = slide_ < 150, low = u.height() < 760, tiny = u.height() < 680;
  u.fill(r, c.bgSubtle);
  u.fill({r.r() - 1, r.y, 1, r.h}, c.border);
  u.clip({r.x, r.y, r.w - 1, r.h});
  const float pad = folded ? 10.f : 12.f, w = r.w - 1 - 2 * pad;
  float y = r.y + (low && !folded ? 10 : 12);
  auto fold = [&](Rect at) {
    if (cramped()) return;
    if (u.iconButton(hash("fold"), at, folded ? Icon::foldRight : Icon::foldLeft, 16, folded ? shell::expand
        : shell::collapse, false, 8)) {
      s.collapsed = !s.collapsed;
      s.saveState();
      fly_.clear();
    }
  };
  Rect box{pad, y, folded ? 40 : w - 36, 34};
  Id find = hash("find");
  if (folded) box.x = r.x + (r.w - 1 - 40) / 2;
  if (u.touch(find, box, Role::button, shell::search)) palette();
  u.fill(box, c.surface, 9);
  u.border(box, u.hot(find) ? c.borderStrong : c.border, 9);
  u.focusRing(find, box, 9);
  Color ink = u.hot(find) ? c.text2 : c.muted;
  if (folded) {
    u.icon(Icon::search, box.x + 12.5f, y + 9.5f, 15, ink);
    u.tip(find, string(shell::search) + " (Ctrl K)");
    y += 40;
    fold({box.x, y, 40, 30});
    y += cramped() ? 4 : 38;
  } else {
    u.icon(Icon::search, box.x + 11, y + 9.5f, 15, ink);
    u.label(string(shell::searchShort) + "…", box.x + 35, y + 7.2f, {13}, ink);
    auto& k = u.text("Ctrl K", {10.5f, 400, Face::mono});
    Rect kb{box.r() - k.w - 25, y + 6, k.w + 14, 22};
    u.fill(kb, c.surface2, 5);
    u.border(kb, c.border, 5);
    u.draw(k, kb.x + 7, kb.y + 3, c.subtle);
    fold({pad + w - 30, y + 2, 30, 30});
    y += low ? 40 : 42;
  }
  const float foot = tiny ? (folded ? 54.f : 44.f) : folded ? 138.f : 106.4f;
  Rect body{r.x, y, r.w - 1, r.b() - foot - y};
  float off = u.scroll(hash("side"), body, false), top = y + 2 - off, at = top;
  const bool complete = s.stepsDone() == 5;
  const float row = folded ? (tiny ? 32.f : 36.f) : low ? 29.f : 32.f;
  if (!complete) {
    groupRow(at, pad, w, Group::setup, folded);
    at += 2;
  }
  if (!tiny) at += 4;
  for (auto& p : kPages) if (p.group == Group::workspace && edition().lists(p.id)) {
    if (nav({pad, at, w, row}, p, false, false, folded)) go(p.id);
    at += row + 1;
  }
  at += 1;
  const float sep = low ? 5.f : 8.f;
  at += sep;
  u.fill({pad + 6, at, w - 12, 1}, c.border);
  at += 1 + sep + 2;
  groupRow(at, pad, w, Group::build, folded);
  at += 2;
  groupRow(at, pad, w, Group::system, folded);
  at += 2;
  if (complete) groupRow(at, pad, w, Group::setup, folded);
  u.scrolled(at - top + 10);
  y = r.b() - foot;
  u.fill({r.x, y, r.w, 1}, c.border);
  y += 1 + (tiny ? 6 : 8);
  auto loaded = s.router.loaded();
  string names;
  for (auto& l : loaded) names += (names.empty() ? "" : ", ") + l;
  string state = !s.router.known ? shell::routerChecking : !s.router.running ? shell::routerStopped
      : names.empty() ? shell::routerIdle : "Running · " + names;
  const bool up = s.router.running;
  Rect pill = folded ? Rect{r.x + (r.w - 1 - 40) / 2, y, 40, 40}
  : Rect{pad, y, w, tiny ? 29.f : 47.4f};
  Id id = hash("router");
  if (u.touch(id, pill, Role::button, string(shell::router) + ": " + state)) go("home");
  u.fill(pill, c.surface, 9);
  u.border(pill, u.hot(id) ? c.borderStrong : c.border, 9);
  u.focusRing(id, pill, 9);
  float dx = folded ? pill.x + 20 : pill.x + 15, dy = pill.y + pill.h / 2;
  if (up) u.fill({dx - 7, dy - 7, 14, 14}, c.okSoft, 7);
  u.fill({dx - 4, dy - 4, 8, 8}, up ? c.ok : s.router.known ? c.n500 : c.n600, 4);
  if (folded) u.tip(id, string(shell::router) + ": " + state);
  else {
    if (!tiny) u.label(shell::router, pill.x + 29, pill.y + 9, {11, 600, Face::body, 13.75f, .22f}, c.subtle);
    u.label(state, pill.x + 29, tiny ? pill.y + 6 : pill.y + 23, {12.5f, 400, Face::body, 15.6f}, c.text2,
        pill.w - 40);
  }
  if (!tiny) {
    y = pill.b() + 8;
    float x = folded ? pill.x + 5 : pad;
    if (u.iconButton(hash("guide"), {x, y, 30, 30}, Icon::guide, 16, shell::guide)) guideDrawer();
    if (folded) y += 32;
    else x += 32;
    if (u.iconButton(hash("logs"), {x, y, 30, 30}, Icon::logs, 16, shell::logs)) logsDrawer();
  }
  u.unclip();
}

// ---- setup steps over a page
void App::stepper(float& y, float x, float w) {
  auto& c = *u.t;
  Rect box{x, y, w, 50};
  u.fill(box, c.surface, 12);
  u.border(box, c.border, 12);
  const bool words = u.width() > 980;
  const float dot = u.width() > 1120 ? 22.f : 20.f, gap = u.width() > 1120 ? 9.f : 6.f;
  float need[5], sum = 0;
  for (int i = 0; i < 5; i++) {
    need[i] = 20 + dot + (words ? gap + u.measure(kSetupLabels[i], {12.5f, 500}): 0);
    sum += need[i];
  }
  const float between = std::max(10.f, (w - 14 - sum) / 4);  // a line fills it
  float at = x + 7;
  int idx = -1;
  for (int i = 0; i < 5; i++) if (page_ == kSetupSteps[i]) idx = i;
  for (int i = 0; i < 5; i++) {
    const bool done = s.stepDone(kSetupSteps[i]), cur = i == idx && !done;
    if (i) {
      u.fill({at + 3, y + 24.5f, between - 6, 1}, s.stepDone(kSetupSteps[i - 1]) ? fade(c.ok, .5f) : c.borderStrong);
      at += between;
    }
    Rect r{at, y + 7, need[i], 36};
    Id id = hash("step", i);
    if (u.touch(id, r, Role::tab, kSetupLabels[i], false, done ? "done" : cur ? "current" : ""))
      go(kSetupSteps[i]);
    const bool hot = u.hot(id);
    if (hot || cur) u.fill(r, c.surface2, 8);
    u.focusRing(id, r, 8);
    float cx = r.x + 10 + dot / 2, cy = y + 25;
    if (cur) u.fill({cx - dot / 2 - 3, cy - dot / 2 - 3, dot + 6, dot + 6}, c.accentSofter, dot / 2 + 3);
    if (done) {
      u.fill({cx - dot / 2, cy - dot / 2, dot, dot}, c.okSoft, dot / 2);
      u.icon(Icon::checkmark, cx - 7, cy - 7, 14, c.ok, 2.5f);
    } else {
      u.ring(cx, cy, dot / 2 - .75f, 1.5f, 1, cur ? c.accent : c.n600);
      auto& t = u.text(std::to_string(i + 1), {11.5f, 600});
      u.draw(t, cx - t.w / 2, cy - t.h / 2, cur ? c.accentText : hot ? c.text : c.muted);
    }
    if (words)
      u.label(kSetupLabels[i], r.x + 10 + dot + gap, y + 15.6f, {12.5f, 500}, cur || hot ? c.text : c.muted,
          r.w - 20 - dot - gap + 1);
    at += r.w;
  }
  y += 78;
}

// ---- drawers, questions, the command palette
void App::drawer(string title, bool wide, std::function<float(Rect)> body, std::function<void()> closed) {
  closeOver();
  over_.push_back({std::move(title), wide, false, false, std::move(body), std::move(closed), 0,
      GetTickCount64()});
  u.focus(hash("close-over"));
}

void App::modal(string title, std::function<float(Rect)> body) {
  over_.push_back({std::move(title), false, true, false, std::move(body), {}, 0, GetTickCount64()});
  u.focus(hash("close-over"));
}

void App::closeOver() {
  if (over_.empty()) return;
  auto f = std::move(over_.back().closed);
  over_.pop_back();
  if (f) f();
  u.again();
}

void App::logsDrawer() {
  drawer(shell::logs, false, [this](Rect r) {
    string all;
    for (auto& l : s.logs) all += (all.empty() ? "" : "\n") + l;
    auto& t = u.text(all.empty() ? shell::logsEmpty : all, {12, 400, Face::mono, 19.2f}, r.w);
    u.copyable(hash("log-text"), t, r.x, r.y, u.t->text2);
    return t.h;
  });
}

void App::guideDrawer() {
  drawer(shell::guide, false, [this](Rect r) {
    namespace g = copy::guide;
    float y = r.y;
    auto head = [&](const char* s) {
      y += y > r.y ? 10 : 0;
      u.label(s, r.x, y, {12, 600, Face::body, 0, .6f}, u.t->subtle);
      y += 26;
    };
    int n = 1;
    auto pair = [&](const Pair& p, const string& join, float in) {
      std::wstring a = ui::wide(p.first);
      std::vector<ui::Span> sp{{0, static_cast<uint32_t>(a.size()), 700, false, false, false, false, true,
          u.t->text}};
      auto& t = u.text(string(p.first) + join + p.second, {13.5f, 400, Face::body, 21}, r.w - in, 0, sp);
      u.draw(t, r.x + in, y, u.t->muted);
      y += t.h;
    };
    head(g::short_);
    for (auto& p : g::steps) {
      u.label(std::to_string(n++) + ".", r.x + 16, y, {13.5f, 400, Face::body, 21}, u.t->muted);
      pair(p, " — ", 36);
      y += 8;
    }
    head(g::questions);
    for (auto& p : g::q) {
      pair(p, " ", 0);
      y += 12;
    }
    head(g::wrong);
    for (auto& p : g::fixes) {
      pair(p, " ", 0);
      y += 12;
    }
    return y - r.y;
  });
}

void App::palette() {
  if (!over_.empty() && over_.back().palette) return;
  find_.set("");
  picked_ = 0;
  Over o;
  o.title = copy::palette::title;
  o.palette = true;
  o.since = GetTickCount64();
  over_.push_back(std::move(o));
  u.focus(hash("palette-text"));
}

void App::command(const PaletteItem& p) {
  if (p.page) go(p.id);
  else if (p.id == "start-router") s.startRouter();
  else if (p.id == "stop-router") s.stopRouter();
  else if (p.id == "start-services") s.startServices();
  else if (p.id == "open-copilot") s.openCopilot();
  else if (p.id == "doctor") go("check");
  else if (p.id == "new-chat") go("home");
  else if (p.id == "replay-tour") startTour();
}

void App::paletteBody(Over &) {
  auto& c = *u.t;
  auto list = rankPalette(find_.get(), commands_);
  const float w = std::min(560.f, u.width() * .94f), row = 41, x = (u.width() - w) / 2, y = u.height() * .12f;
  const float lh = list.empty() ? 45 : std::min(348.f, list.size() * row);
  Rect r{x, y, w, 57 + 12 + lh};
  u.shadow(r, 16, 6, 20, {0, 0, 0, .3f});
  u.fill(r, c.overlay, 16);
  u.border(r, c.border, 16);
  u.touch(hash("palette-panel"), r, Role::text, "", false, {}, false);
  Id box = hash("palette-text");
  if (!u.focused(box)) u.focus(box);
  if (u.shortcut(VK_DOWN, false)) picked_++;
  if (u.shortcut(VK_UP, false)) picked_--;
  picked_ = std::clamp(picked_, 0, std::max(0, static_cast<int>(list.size()) - 1));
  EditStyle e;
  e.hint = copy::palette::placeholder;
  e.plain = true;
  e.size = 16;
  e.padX = 19;
  if (u.edit(box, {r.x, r.y, r.w, 56}, find_, e, copy::palette::placeholder)) picked_ = 0;
  u.fill({r.x + 1, r.y + 56, r.w - 2, 1}, c.border);
  int run = u.entered(box) && !list.empty() ? picked_ : -1;
  Rect view{r.x + 7, r.y + 63, r.w - 14, lh};
  if (list.empty()) {
    u.label(copy::palette::empty, view.x + 12, view.y + 11, {14}, c.muted);
    return;
  }
  static int before = -1;
  Id sc = hash("palette-list");
  float off = u.scroll(sc, view);
  if (before != picked_) {
    before = picked_;
    float t = picked_ * row;
    if (t < off) u.scrollTo(sc, t);
    else if (t + row > off + lh) u.scrollTo(sc, t + row - lh);
  }
  static float mx = 0, my = 0;
  const bool moved = mx != u.mx || my != u.my;
  mx = u.mx;
  my = u.my;
  for (int i = 0; i < static_cast<int>(list.size()); i++) {
    Rect q{view.x, view.y + i * row - off, view.w, row};
    Id id = hash("palette", i);
    if (u.touch(id, q, Role::item, list[i].title, false, list[i].hint, false)) run = i;
    if (moved && u.hot(id) && picked_ != i) {
      before = picked_ = i;
      u.again();
    }
    if (i == picked_) u.fill(q, c.surface2, 10);
    u.label(list[i].title, q.x + 12, q.y + 10, {14}, c.text);
    auto& h = u.text(list[i].hint, {12});
    u.draw(h, q.r() - 12 - h.w, q.y + 12, c.muted);
  }
  u.scrolled(list.size() * row);
  if (run >= 0) {
    auto p = list[run];
    closeOver();
    command(p);
  }
}

void App::tour() {
  // The first look around: a light on one sidebar row at a time, with a card beside it.
  namespace t = copy::tour;
  auto& c = *u.t;
  constexpr int count = static_cast<int>(std::size(t::steps));
  auto& step = t::steps[tour_];
  const PageInfo* page = nullptr;
  for (auto& p : kPages) if (string(p.title) == step.first) page = &p;
  if (page && page->group != Group::workspace && open_ != groupName(page->group)) {
    open_ = groupName(page->group);
    u.again();
  }
  Rect spot{};
  const Id row = page ? hash("nav", page->id) : 0;
  for (auto& i : u.items) if (i.id == row && i.rect.h > 0) spot = i.rect.inset(-4);
  u.layer(1);
  u.area(ui::Area::dialog, step.first, u.whole());
  u.touch(hash("tour-shade"), u.whole(), Role::text, "", false, {}, false);
  const Color shade = ui::hex(0x070914, .72f);
  const float w = std::min(380.f, u.width() * .92f);
  Rect r{(u.width() - w) / 2, u.height() * .18f, w, 0};
  if (spot.w > 0) {
    u.fill({0, 0, u.width(), spot.y}, shade);
    u.fill({0, spot.b(), u.width(), u.height() - spot.b()}, shade);
    u.fill({0, spot.y, spot.x, spot.h}, shade);
    u.fill({spot.r(), spot.y, u.width() - spot.r(), spot.h}, shade);
    u.border(spot.inset(-2), c.info, 14, 2);
    r.x = std::max(8.f, std::min(spot.x, u.width() - 400));
    r.y = std::min(spot.b() + 12, u.height() - 220);
  } else u.fill(u.whole(), shade);
  const float in = w - 38;
  auto& body = u.text(step.second, {14, 400, Face::body, 22.4f}, in);
  r.h = 17 + 24.4f + 28.5f + body.h + 12 + 16 + 34 + 16 + 17;
  u.shadow(r, 16, 24, 64, {0, 0, 0, c.dark ? .55f : .16f});
  u.fill(r, c.overlay, 16);
  u.border(r, c.border, 16);
  float y = r.y + 17;
  const float x = r.x + 19;
  u.label("STEP " + std::to_string(tour_ + 1) + " OF " + std::to_string(count), x, y,
      {11.5f, 600, Face::body, 18.4f, .92f}, c.subtle);
  y += 24.4f;
  u.label(step.first, x, y, {15, 600, Face::body, 0, -.1f}, c.text);
  y += 28.5f;
  u.draw(body, x, y, c.muted);
  y += body.h + 28;
  int to = tour_;
  float bx = x;
  if (tour_ > 0) {
    if (u.button(hash("tour-back"), bx, y, t::back)) to--;
    bx += u.buttonWidth(t::back, {}) + 8;
  }
  ButtonStyle b;
  b.look = Look::primary;
  const bool last = tour_ + 1 == count;
  const char* next = last ? t::done : t::next;
  if (u.button(hash("tour-next"), bx, y, next, b)) to = last ? -1 : to + 1;
  bx += u.buttonWidth(next, b) + 8;
  ButtonStyle g;
  g.look = Look::ghost;
  if (u.button(hash("tour-skip"), bx, y, t::skip, g) || u.shortcut(VK_ESCAPE, false)) to = -1;
  if (to != tour_) {
    tour_ = to;
    if (to < 0) {
      s.tourSeen = true;
      s.saveState();
    }
    u.again();
  }
}

// It stays until it is answered, and leaves everything under it usable.
void App::updateCard() {
  namespace t = copy::shell;
  AppUpdate& update = *s.update;
  if (!update.ready()) updateLater_ = false;
  if (!update.ready() || updateLater_ || tour_ >= 0) return;
  static float tall = 150;
  const float wide = 360;
  const Rect r{u.width() - wide - 20, u.height() - tall - 20, wide, tall};
  u.area(ui::Area::group, t::updateTitle, r);
  u.touch(hash("update-card"), r, Role::text, "", false, {}, false);  // clicks do not go through it
  u.shadow(r, 12, 12, 32, {0, 0, 0, u.t->dark ? .5f : .16f});
  u.fill(r, u.t->overlay, 12);
  u.border(r, u.t->borderStrong, 12);
  ui::Flow f(u, r.x + 18, r.y + 16, r.w - 36);
  f.heading(t::updateTitle, 14);
  f.text(update.readyNote() + (update.isSigned() ? "" : t::unsigned_), {.size = 13});
  if (!update.problem.empty()) f.text(update.problem, {.tone = ui::Tone::warn,.size = 13});
  const ButtonStyle now{.look = Look::primary,.sm = true,.disabled = update.restarting,
      .busy = update.restarting};
  const ButtonStyle later{.look = Look::ghost,.sm = true,.disabled = update.restarting};
  if (f.button(hash("update-now"), update.restarting ? t::restarting : t::restart, now)) update.restart();
  if (f.button(hash("update-later"), t::later, later)) updateLater_ = true;
  if (const float h = f.bottom() + 14 - r.y; std::fabs(h - tall) > .5f) {
    tall = h;
    u.again();
  }
}

void App::overlays() {
  auto& c = *u.t;
  if (!fly_.empty() && slide_ < 150) {  // a submenu beside the icon rail
    Group g = fly_ == "setup" ? Group::setup : fly_ == "build" ? Group::build : Group::system;
    int n = 0;
    for (auto& p : kPages) n += p.group == g && edition().lists(p.id);
    Rect r{kFolded - 1 + 8 - 10, std::min(flyY_, u.height() - 60 - n * 34), 220, 13 + 28.5f + n * 33.f};
    r.x = 61;
    u.shadow(r, 12, 12, 32, {0, 0, 0, c.dark ? .5f : .16f});
    u.fill(r, c.overlay, 12);
    u.border(r, c.borderStrong, 12);
    u.label(g == Group::setup ? string(shell::groups::setup) + " · " + progress(s.stepsDone())
        : groupLabel(g), r.x + 17, r.y + 13, {11, 600, Face::body, 0, .66f}, c.subtle);
    float y = r.y + 35.5f;
    const Id from = hash("group", fly_);
    bool inside = u.focused(from);
    for (auto& p : kPages) if (p.group == g && edition().lists(p.id)) {
      if (flyEntered_) u.focus(hash("nav", p.id), true);
      flyEntered_ = false;
      inside |= u.focused(hash("nav", p.id));
      if (nav({r.x + 7, y, r.w - 14, 32}, p, true, g == Group::setup && string(p.id) != "welcome", false))
        go(p.id);
      y += 33;
    }
    if (flyHeld_) {
      if (u.shortcut(VK_ESCAPE, false)) {
        u.focus(from, true);
        fly_.clear();
      } else if (!inside) fly_.clear();
      if (fly_.empty()) u.again();
    } else if (Rect{0, r.y - 8, r.r() + 8, r.h + 16}.has(u.mx, u.my)) flyLeft_ = 0;
    else {
      if (!flyLeft_) flyLeft_ = GetTickCount64();
      if (GetTickCount64() - flyLeft_ > 160) {
        fly_.clear();
        u.again();
      } else u.after(60);
    }
    if (u.shortcut(VK_ESCAPE, false)) fly_.clear();
  }
  for (size_t i = 0; i < over_.size(); i++) {
    u.layer(static_cast<int>(i) + 1);
    Over& o = over_[i];
    const bool last = i + 1 == over_.size();
    float in = u.calm ? 1 : std::min(1.f, (GetTickCount64() - o.since) / 160.f);
    if (in < 1) u.after(0);
    in = 1 - (1 - in) * (1 - in) * (1 - in);
    u.fill(u.whole(), o.palette ? ui::hex(0x070914, .55f * in) : c.dark ? ui::hex(0x050609, .55f * in)
        : ui::hex(0x10121B, .22f * in));
    bool shut = u.touch(hash("backdrop", static_cast<long long>(i)), u.whole(), Role::text, "", false, {},
        false);
    if (u.shortcut(VK_ESCAPE, false)) shut = true;
    u.area(ui::Area::dialog, o.title, u.whole());
    if (o.palette) {
      paletteBody(o);
      if (shut && last && over_.size() == i + 1) closeOver();
      return;
    }
    Rect r;
    if (o.modal) {
      float w = std::min(480.f, u.width() * .94f), h = 62 + 8 + o.height + 20;
      r = {(u.width() - w) / 2, (u.height() - h) / 2 + (1 - in) * 8, w, h};
    } else {
      float w = std::min(o.wide ? 560.f : 440.f, u.width() * .94f);
      r = {u.width() - 8 - w + (1 - in) * 40, 8, w, u.height() - 16};
    }
    u.shadow(r, 16, 24, 64, {0, 0, 0, c.dark ? .55f : .16f});
    u.fill(r, c.overlay, 16);
    u.border(r, c.border, 16);
    u.touch(hash("panel", static_cast<long long>(i)), r, Role::text, "", false, {}, false);
    const float bar = o.modal ? 62.f : 64.f;
    u.label(o.title, r.x + 22, r.y + (o.modal ? 19 : 20.8f), {16, 600, Face::body, 24, -.1f}, c.text, r.w
        -80);
    if (u.iconButton(hash("close-over"), {r.r() - 50, r.y + bar / 2 - 16, 32, 32}, Icon::x, 18, "Close "
        +o.title))
      shut = true;
    u.fill({r.x + 1, r.y + bar, r.w - 2, 1}, c.border);
    auto body = o.body;
    float h;
    if (o.modal) h = body({r.x + 20, r.y + 70, r.w - 40, 0});
    else {
      Rect v{r.x + 1, r.y + 65, r.w - 2, r.h - 66};
      const bool tall = o.height + 48 > v.h;
      float off = u.scroll(hash("drawer"), v);
      h = body({r.x + 22, v.y + 20 - off, r.w - (tall ? 54 : 44), 0});
      u.scrolled(h + 48);
    }
    if (i < over_.size()) {
      if (std::fabs(over_[i].height - h) > .5f) {
        over_[i].height = h;
        u.again();
      }
      if (shut && last && over_.size() == i + 1) closeOver();
    }
  }
}

// Larger or smaller, as in a browser: Ctrl with plus, minus and zero.
void App::zoomKeys() {
  static constexpr double kSteps[] = {.8, .9, 1, 1.1, 1.25, 1.5, 1.75, 2};
  double to = s.zoom;
  if (u.shortcut(VK_OEM_PLUS, true) || u.shortcut(VK_OEM_PLUS, true, true) || u.shortcut(VK_ADD, true)) {
    for (const double step : kSteps) {
      if (step > s.zoom + .01) {
        to = step;
        break;
      }
    }
  } else if (u.shortcut(VK_OEM_MINUS, true) || u.shortcut(VK_SUBTRACT, true)) {
    for (const double step : kSteps) { if (step < s.zoom - .01) to = step; }
  } else if (u.shortcut('0', true) || u.shortcut(VK_NUMPAD0, true)) { to = 1; }
  if (to == s.zoom) return;
  s.zoom = to;
  s.saveState();
  u.announce("Size " + std::to_string(std::lround(to * 100)) + "%");
  u.again();
}

bool App::dress() {
  const ui::Skin now = s.skin();
  const string mark = string(now.id) + ui::hexOf(now.ground) + ui::hexOf(now.main) + ui::hexOf(now.second);
  if (mark == dressed_) return false;
  dressed_ = mark;
  theme_ = ui::themeOf(now);
  u.dropText();
  return true;
}

// ---- one picture
void App::frame(bool maximised, bool active) {
  u.start(colours());
  auto& c = *u.t;
  const float want = s.collapsed || cramped() ? kFolded : kSide;
  if (u.calm || std::fabs(want - slide_) <= .5f) { slide_ = want; } else {
    slide_ += (want - slide_) * .3f;
    u.after(0);
  }
  zoomKeys();
  content_ = {slide_, kTitle, u.width() - slide_, u.height() - kTitle};
  if (!contrast)
    u.glow(u.width() * .7f, -260, 1200, 520, fade(c.accent, c.dark ? .10f : .07f), content_);
  if (u.shortcut('K', true)) palette();
  u.area(ui::Area::page, info(page_) ? info(page_)->title : page_, content_);
  if (Page* page = at(page_)) {
    const bool narrow = u.width() <= 980;
    const float padX = narrow ? 24.f : 40.f, padTop = narrow ? 24.f : 28.f, room = content_.w
        -(tall_ ? 8 : 0), w = std::min(1180.f, room) - 2 * padX, x = content_.x
        +(room - std::min(1180.f, room)) / 2 + padX;
    if (shown_ < 1) {
      shown_ = u.calm ? 1 : std::min(1.f, shown_ + .34f);
      u.after(0);
    }
    float off = u.scroll(hash("main"), content_), y = content_.y + padTop - off + (1 - shown_) * 6,
        top = content_.y - off;
    if (page_ == "models" && s.stepsDone() < 5) stepper(y, x, w);
    const float end = page->draw(x, y, w);
    const float all = end - top + page->below(narrow);
    u.scrolled(all);
    if (bool t = all > content_.h + .5f; t != tall_) {
      tall_ = t;
      u.again();
    }  // the scroll bar takes 8 pixels, as on the page
  }
  const Rect side{0, kTitle, slide_, u.height() - kTitle};
  u.area(ui::Area::navigation, "Sidebar", side);
  sidebar(side);
  u.area(ui::Area::group, "Title bar", {0, 0, u.width(), kTitle});
  titleBar(maximised, active);
  updateCard();
  overlays();
  if (tour_ >= 0) tour();
  u.finish();
}

}  // namespace app
