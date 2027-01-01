#include <algorithm>
#include <cmath>
#include "app.h"
#include "details.h"
#include "system.h"
using std::string;
namespace app {
namespace {
class ModelsPage : public Page {
 public:
  using Page::Page;
  float draw(float x, float y, float w) override;
  void show(const std::string& id) override;
 private:
  DetailsPanel details_{a};
  Field query_;
  std::string filter_;
  int sort_ = 0;
  float card(const Recipe& r, Rect at, bool measure);
};

}  // namespace

std::unique_ptr<Page> makeModels(App& a) { return std::make_unique<ModelsPage>(a); }
void ModelsPage::show(const string& id) { if (const Recipe* r = a.s.recipe(id)) details_.open(*r); }
namespace text = copy::models;
namespace {
string n0(double v) { return number(std::floor(v + .5)); }
string day(const string& iso) {
  double ms = parseDate(iso);
  if (!known(ms)) return {};
  ULARGE_INTEGER v;
  v.QuadPart = static_cast<ULONGLONG>(ms) * 10000 + 116444736000000000ull;
  FILETIME f{v.LowPart, v.HighPart};
  SYSTEMTIME u, l;
  FileTimeToSystemTime(&f, &u);
  SystemTimeToTzSpecificLocalTime(nullptr, &u, &l);
  wchar_t d[80];
  GetDateFormatEx(nullptr, DATE_SHORTDATE, &l, nullptr, d, 80, nullptr);
  return os::utf8(d);
}

}  // namespace

float ModelsPage::card(const Recipe& r, Rect at, bool measure) {
  auto& u = a.u;
  auto& c = *u.t;
  auto& s = a.s;
  const float x = at.x + 19, w = at.w - 38;
  float y = at.y + 19;
  const bool done = s.isDone(r);
  auto fit = recipeFit(r, s.budget);
  auto sp = speedOf(r);
  auto* live = s.live(r);
  const string me = r.id;
  auto id = [&](const char* part) { return hash(part, me); };
  double got = 0, total = r.size();
  for (auto& f : r.files) {
    auto it = s.files.find(f.saveAs);
    auto p = s.progress.find(r.id + ":" + f.saveAs);
    got += it != s.files.end() && it->second.present ? f.size
        : std::max(it != s.files.end() ? it->second.partial : 0, p != s.progress.end()
            && !p->second.state.empty() ? p->second.received : 0);
  }
  const double pct = total > 0 ? std::min(100., got / total * 100) : 0;
  auto problem = s.problems.find(r.id);
  const bool bad = problem != s.problems.end() && !problem->second.empty();
  if (measure) return 38 + 45.5f + 12 + 39 + 12 + (s.budget && fit.status != Fit::unknown ? 22.4f + 12 : 0)
      +(sp.value.empty() ? (sp.label.empty() ? 0 : 18.75f + 12) : 26.5f + 12) + 55.25f + 12
      +(!done && pct > 0 ? 30 + 12 : 0)
      +(bad ? u.text(problem->second, {12.5f, 400, Face::body, 20}, w).h + 12 : 0) + 4 + 30;
  Id self = id("model");
  u.touch(self, at, Role::text, r.title, false, r.summary, false);
  const bool hot = at.both(u.clipped()).has(u.mx, u.my) && u.layerNow() == 0;
  if (hot) {
    at.y -= 2;
    y -= 2;
  }
  a.card(at, 16, hot);
  a.tile(r, x, y, 38);
  u.label(r.title, x + 50, y, {15, 600, Face::body, 19.5f, -.1f}, c.text, w - 50 - (done ? 28 : 0));
  if (done) { u.icon(Icon::circleCheck, x + w - 16, y, 16, c.ok); }
  float tx = x + 50;
  for (auto& t : tagsOf(r)) {
    const bool eye = t == "Vision";
    auto& l = u.text(t, {11, 600});
    Rect q{tx, y + 25.5f, l.w + 16 + (eye ? 15 : 0), 20};
    if (q.r() > x + w) break;
    u.fill(q, eye ? c.infoSoft : c.surface2, 6);
    if (!eye) u.border(q, c.border, 6);
    if (eye) u.icon(Icon::eye, q.x + 8, q.y + 4.5f, 11, c.info);
    u.draw(l, q.r() - 8 - l.w, q.y + 10 - l.h / 2, eye ? c.info : c.muted);
    tx = q.r() + 5;
  }
  y += 57.5f;
  a.paragraph(r.summary, x, y, w, {13, 400, Face::body, 19.5f}, c.muted, 2);
  y += 51;
  if (s.budget && fit.status != Fit::unknown) {
    string say = fit.status == Fit::full ? "Fits this PC · " + n0(fit.context / 1024.) + "K"
        : fit.status == Fit::reduced ? "Fits at " + n0(fit.context / 1024.) + "K" : text::fitTooBig;
    Color ink = fit.status == Fit::full ? c.ok : fit.status == Fit::reduced ? c.warn : c.danger,
        back = fit.status == Fit::full ? c.okSoft : fit.status == Fit::reduced ? c.warnSoft : c.dangerSoft;
    auto& l = u.text(say, {11.5f, 600, Face::body, 18.4f});
    Rect q{x, y, l.w + 33, 22.4f};
    u.fill(q, back, 11.2f);
    u.icon(fit.status == Fit::tooBig ? Icon::x : Icon::checkmark, x + 8, y + 5.2f, 12, ink, 2.5f);
    u.draw(l, x + 25, y + 2, ink);
    Id chip = id("fit");
    u.touch(chip, q, Role::note, say, false, {}, false);
    u.tip(chip, known(fit.needGB) ? "Needs about " + number(fit.needGB)
        +" GB of GPU memory here; this PC allows about " + number(s.budget->budgetGB) + " GB per model."
        : "This PC allows about " + number(s.budget->budgetGB) + " GB of GPU memory per model.");
    y += 34.4f;
  }
  if (!sp.value.empty()) {
    float mx = x + u.label(sp.value, x, y, {26, 600, Face::display, 26, -.6f}, c.text) + 6;
    mx += u.label("tok/s", mx, y + 7.1f, {13, 500}, c.text2) + 6;
    u.label(sp.label, mx, y + 7.6f, {12.5f}, c.subtle, x + w - mx);
    y += 38.5f;
  } else if (!sp.label.empty()) {
    u.label(sp.label, x, y, {12.5f}, c.subtle, w);
    y += 30.75f;
  }
  const bool runs = fit.status == Fit::full || fit.status == Fit::reduced;
  Rect sr{x, y, w, 55.25f};
  u.border(sr, c.border, 9);
  const float cw = (w - 2) / 3;
  double most = fit.status == Fit::reduced ? std::min(static_cast<double>(r.maxPrompt), fit.context - 8192.)
      : r.maxPrompt;
  const std::pair<const char*, string> cells[] = {
      {text::specDownload, fmtGB(total)},
      {text::specMemory, number(runs && known(fit.needGB) ? fit.needGB : r.memoryGB) + " GB"},
      {text::specContext, n0(most / 1024) + "K"}};
  for (int i = 0; i < 3; i++) {
    float cx = x + 1 + i * cw;
    if (i) u.fill({cx - 1, y + 1, 1, 53.25f}, c.border);
    u.label(upper(cells[i].first), cx + 10, y + 9, {10.5f, 600, Face::body, 0, .52f}, c.subtle, cw - 14);
    u.label(cells[i].second, cx + 10, y + 26.75f, {13, 600, Face::body, 0, 0, true}, c.text2, cw - 14);
  }
  y += 67.25f;
  if (!done && pct > 0) {
    u.track({x, y, w, 5}, static_cast<float>(pct) / 100);
    u.label(live
        ? (live->state == "verifying" ? "Checking the file…" : fmtSpeed(live->speed) + " · "
            +fmtEta(live->eta))
        : n0(pct) + "% downloaded", x, y + 10, {12.5f, 400, Face::body, 20}, c.muted, w);
    y += 42;
  }
  if (bad) y += a.paragraph(problem->second, x, y, w, {12.5f, 400, Face::body, 20}, c.warn) + 12;
  y = at.b() - 19 - 30;
  ButtonStyle b;
  b.sm = true;
  b.iconSize = 14;
  const string of = " " + r.title;
  if (done) {
    u.icon(Icon::checkmark, x + 4, y + 8, 14, c.ok, 2.5f);
    u.label(text::downloaded, x + 24, y + 5.6f, {12.5f, 600}, c.ok);
  } else if (live) {
    b.icon = Icon::pause;
    string say = text::pause + of;
    b.say = say.c_str();
    float bw = u.buttonWidth(text::pause, b);
    if (u.button(id("pause"), x, y, text::pause, b)) s.pause(r);
    ButtonStyle g;
    g.sm = true;
    g.look = Look::ghost;
    string no = text::cancel + of;
    g.say = no.c_str();
    if (u.button(id("cancel"), x + bw + 6, y, text::cancel, g)) s.cancel(r);
  } else {
    const char* l = pct > 0 ? text::resume : text::download;
    b.look = Look::primary;
    b.icon = Icon::download;
    string say = l + of;
    b.say = say.c_str();
    if (u.button(id("download"), x, y, l, b)) s.download(r);
  }
  ButtonStyle d;
  d.sm = true;
  d.look = Look::ghost;
  d.after = Icon::chevron;
  string say = text::details + of;
  d.say = say.c_str();
  float dw = u.buttonWidth(text::details, d);
  if (u.button(id("details"), x + w - dw, y, text::details, d)) a.go("models", r.id);
  if (done
      && u.iconButton(id("delete"), {x + w - dw - 36, y, 30, 30}, Icon::trash, 14, text::delete_ + of, false,
          8)) {
    // Deleting tens of gigabytes that take an hour to fetch again: ask first.
    a.modal("Delete " + r.title + "?", [this, me = r.id, size = fmtGB(total)](Rect q) {
      auto& v = a.u;
      float h = a.paragraph("This removes " + size + " from this PC. You can download it again later.", q.x,
          q.y, q.w, {14, 400, Face::body, 22.4f}, v.t->muted)
          +28;
      ButtonStyle x1;
      x1.look = Look::danger;
      float w1 = v.buttonWidth(text::delete_, x1);
      if (v.button(hash("delete-yes"), q.x, q.y + h, text::delete_, x1)) {
        if (auto* rr = a.s.recipe(me)) a.s.remove(*rr);
        a.closeOver();
        return h + 50;
      }
      ButtonStyle g;
      g.look = Look::ghost;
      if (v.button(hash("delete-no"), q.x + w1 + 8, q.y + h, text::cancel, g)) a.closeOver();
      return h + 50;
    });
  }
  return 0;
}

float ModelsPage::draw(float x, float y, float w) {
  auto& u = a.u;
  auto& c = *u.t;
  auto& s = a.s;
  if (s.recipes.empty()) {
    a.header(y, x, w, text::eyebrow, text::title, "", 12);
    return y + a.empty(x, y, w, text::emptyTitle, text::emptyBody);
  }
  a.header(y, x, w, text::eyebrow, text::title,
      "Every recipe was measured on this laptop. The router loads the one you ask for."
      +(known(s.freeBytes) ? " " + fmtGB(s.freeBytes) + " free." : string()), 8);
  if (!s.catalogDate.empty()) {
    u.label("Recipes updated " + day(s.catalogDate), x, y - 8, {12.5f, 400, Face::body, 20}, c.muted);
    y += 24;
  }
  auto isSmall = [&](const Recipe& r) {
    return !r.editionOf.empty() && s.budget && recipeFit(r, s.budget).status != Fit::tooBig;
  };
  int fits = 0, few = 0, done = 0;
  for (auto& r : s.recipes) {
    fits += fitsThisPc(r, s.recipes, s.budget);
    few += isSmall(r);
    done += s.isDone(r);
  }
  const string filter = !filter_.empty() && (s.budget || (filter_ != "fits" && filter_ != "small")) ? filter_
      : s.budget ? "fits" : "all";
  std::vector<std::pair<string, string>> tabs;
  if (s.budget)
    tabs = {{"fits", "Fits this PC " + std::to_string(fits)}, {"small", "Small " + std::to_string(few)}};
  tabs.insert(tabs.end(),
      {{"all", "All " + std::to_string(s.recipes.size())},
          {"downloaded", "Downloaded " + std::to_string(done)}, {"vision", text::vision},
          {"thinking", text::filterThinking}});
  // Search, filters and sorting: one row when they fit, else the filters get a row of their own.
  float sw = 8 + 2 * static_cast<float>(tabs.size() - 1);
  for (auto& t : tabs) sw += u.measure(t.second, {13, 500}) + 24;
  const float sortW = 180, room = w - sw - 10;
  const bool one = room - sortW - 10 >= 220;
  const float find = one ? std::min(340.f, room - sortW - 10) : w - sortW - 10;
  Rect box{x, y + 1, find, 34};
  Id q = hash("model-search");
  u.fill(box, c.surface, 9);
  if (u.focused(q)) u.fill(box.inset(-3), c.accentSofter, 12);
  u.fill(box, c.surface, 9);
  u.border(box, u.focused(q) ? c.borderFocus : c.borderStrong, 9);
  u.icon(Icon::search, x + 11, y + 10.5f, 15, c.subtle);
  EditStyle e;
  e.plain = true;
  e.hint = text::searchPlaceholder;
  e.padX = 0;
  u.edit(q, {x + 33, box.y, find - 33 - (query_.empty() ? 10 : 34), 34}, query_, e, text::searchPlaceholder);
  if (!query_.empty()) {
    Rect k{box.r() - 28, box.y + 8, 18, 18};
    Id id = hash("model-clear");
    if (u.touch(id, k, Role::button, text::clear)) {
      query_.set("");
      u.focus(q);
    }
    u.fill(k, c.surface3, 9);
    u.icon(Icon::x, k.x + 2.5f, k.y + 2.5f, 13, c.muted);
  }
  const float sx = one ? x + find + 10 : x, sy = one ? y : y + 46;
  Rect seg{sx, sy, sw, 36};
  u.fill(seg, c.surface, 10);
  u.border(seg, c.border, 10);
  float tx = sx + 4;
  for (auto& t : tabs) {
    Rect r{tx, sy + 4, u.measure(t.second, {13, 500}) + 24, 28};
    Id id = hash("filter", t.first);
    const bool on = filter == t.first;
    if (u.touch(id, r, Role::tab, t.second, false, on ? "selected" : "")) filter_ = t.first;
    const Color ink = on ? u.chosen(r, 7) : u.hot(id) ? c.text : c.muted;
    u.label(t.second, r.x + 12, r.y + 4.25f, {13, 500}, ink);
    u.focusRing(id, r, 7);
    tx = r.r() + 2;
  }
  if (int p = u.select(hash("sort"), {x + w - sortW, y + 1, sortW, 34},
      {text::sortSpeed, text::sortSize, text::sortName}, sort_, text::sortLabel, false, true, Icon::sliders);
      p >= 0)
    sort_ = p;
  y = sy + 53;
  const string find_ = lower(trim(query_.get()));
  std::vector<const Recipe*> list;
  for (auto& r : s.recipes) {
    if (!find_.empty() && !has(lower(r.title + " " + r.summary + " " + r.id), find_)) continue;
    if (filter == "fits" ? !fitsThisPc(r, s.recipes, s.budget) : filter == "small" ? !isSmall(r)
        : filter == "downloaded" ? !s.isDone(r) : filter == "vision" ? !r.vision : filter == "thinking"
        ? !isThinking(r) : false)
      continue;
    list.push_back(&r);
  }
  std::stable_sort(list.begin(), list.end(), [&](auto* p, auto* o) {
    return sort_ == 0 ? speedNumber(*p) > speedNumber(*o) : sort_ == 1 ? p->size() < o->size()
        : compareNames(p->title, o->title) < 0;
  });
  if (list.empty()) return y + a.empty(x, y, w, text::noMatchTitle, text::noMatchBody);
  const int cols = std::max(1, static_cast<int>((w + 14) / 314));
  const float cw = (w - 14 * (cols - 1)) / cols;
  Rect view = u.clipped();
  for (size_t i = 0; i < list.size(); i += cols) {
    float h = 0;
    const size_t last = std::min(list.size(), i + cols);
    for (size_t k = i; k < last; k++) h = std::max(h, card(*list[k], {0, 0, cw, 0}, true));
    // Rows out of sight are only measured, except the next ones, so Tab can reach them.
    if (y < view.b() + 400 && y + h > view.y - 400) for (size_t k = i; k < last; k++)
      card(*list[k], {x + (k - i) * (cw + 14), y, cw, h}, false);
    y += h + 14;
  }
  return y - 14;
}

}  // namespace app
