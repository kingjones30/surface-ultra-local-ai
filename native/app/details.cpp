// One model's details, in a drawer over the Models page: its measured numbers, Deploy, its files, its own settings.
// Deploying and saving go through the backend, which checks every value again.
#include <algorithm>
#include <cmath>
#include "builders.h"
#include "details.h"
#include "system.h"
using std::string;
namespace app {
namespace text = copy::models;
namespace dep = copy::deploy;
namespace tn = copy::tune;
namespace {
const Type kFine{12.5f, 400, Face::body, 20}, kBody{13.5f, 400, Face::body, 21.6f},
    kHead{12, 600, Face::body, 18, .6f}, kLabel{14, 400, Face::body, 21};
string k(double ctx) { return number(std::floor(ctx / 1024 + .5)) + "K tokens"; }
string shown(const Json& v) {
  return v.is(Json::String) ? v.string() : v.is(Json::Number) ? number(v.number()) : string();
}

const Json& stored(const Json& v) {
  static const Json none;
  return v.is(Json::String) || v.is(Json::Number) ? v : none;
}

}  // namespace

void DetailsPanel::open(const Recipe& r) {
  if (id_ != r.id) {
    id_ = r.id;
    method_ = script;
    builder_ = copilotModel_ = "auto";
  }
  problem_.clear();
  toBuild_ = false;
  drafts_.clear();
  busy_.clear();
  fieldError_.clear();
  notice_.clear();
  custom_ = trying_ = false;
  tried_ = {};
  props_ = {};
  if (!thinkingOf(r.thinking).measured) {
    a.s.core->call("models:thinking-props", {r.id}, [this, me = r.id](const Json& v, const string&) {
      if (me != id_) return;
      props_ = v["props"];
      if (a.s.changed) a.s.changed();
    });
  }
  a.s.forgetFailedModels();
  a.s.readOverrides();
  a.s.askEngine();
  a.u.scrollTo(hash("drawer"), 0);
  a.drawer(r.title, true, [this](Rect at) {
    auto* now = a.s.recipe(id_);
    return now ? draw(*now, at) : 0;
  });
}

float DetailsPanel::draw(const Recipe& r, Rect at) {
  auto& u = a.u;
  auto& c = *u.t;
  auto& s = a.s;
  const float x = at.x, w = at.w;
  float y = at.y;
  const bool ready_ = s.isDone(r);
  a.tile(r, x, y, 52);
  float tx = x + 68;
  auto tag = [&](const string& t, bool eye, bool ok) {
    auto& l = u.text(t, {11, 600});
    Rect q{tx, y, l.w + 16, 20};
    u.fill(q, eye ? c.infoSoft : ok ? c.okSoft : c.surface2, 6);
    if (!eye && !ok) u.border(q, c.border, 6);
    u.draw(l, q.x + 8, q.y + 10 - l.h / 2, eye ? c.info : ok ? c.ok : c.muted);
    tx = q.r() + 5;
  };
  for (auto& t : tagsOf(r)) tag(t, t == "Vision", false);
  tag(ready_ ? text::downloaded : text::notDownloaded, false, ready_);
  y += std::max(52.f, 30 + a.paragraph(r.summary, x + 68, y + 30, w - 68, kBody, c.text2)) + 18;
  if (auto sp = speedOf(r); !sp.value.empty()) {
    Rect b{x, y, w, 104.75f};
    u.fill(b, c.bgSubtle, 12);
    u.border(b, c.border, 12);
    float mx = x + 19 + u.label(sp.value, x + 19, y + 19, {40, 600, Face::display, 40, -1}, c.text) + 8;
    u.label("tok/s", mx, y + 38, {13, 500}, c.text2);
    u.label(sp.label + " · " + text::measured, x + 19, y + 67, {12.5f}, c.subtle, w - 38);
    y += 116.75f;
  }
  double total = r.size();
  const std::pair<const char*, string> specs[] = {
      {text::specDownload, fmtGB(total)},
      {text::specMemory, number(r.memoryGB) + " GB"},
      {text::specContext, k(r.maxPrompt)},
      {text::specVision, r.vision ? text::yes : text::no}};
  const float cw = (w - 8) / 2;
  for (int i = 0; i < 4; i++) {
    Rect b{x + i % 2 * (cw + 8), y + i / 2 * 76.f, cw, 68};
    u.fill(b, c.bgSubtle, 9);
    u.border(b, c.border, 9);
    u.label(upper(specs[i].first), b.x + 15, b.y + 12.75f, {11, 600, Face::body, 0, .55f}, c.subtle, cw - 28);
    u.label(specs[i].second, b.x + 15, b.y + 32.3f, {15, 600}, c.text, cw - 28);
  }
  y += 144;
  auto head = [&](const char* t) {
    y += 22;
    u.label(upper(t), x, y, kHead, c.subtle);
    y += 26;
  };
  head(dep::title);
  y = deploy(r, x, y, w);
  head(text::inCopilot);
  u.icon(Icon::copilot, x, y + 5, 15, c.text2);
  {
    float nx = x + 23 + u.label(r.copilotName, x + 23, y + 1.8f, kBody, c.text2) + 8;
    auto& l = u.text(r.id, {12, 400, Face::mono, 19.2f});
    Rect q{nx, y, l.w + 16, 25.2f};
    u.fill(q, c.surface2, 6);
    u.border(q, c.border, 6);
    u.copyable(hash("copilot-id"), l, nx + 8, y + 3, c.muted);
  }
  y += 25.2f;
  head(text::files);
  {
    std::vector<float> hs;
    float sum = 2;
    std::vector<double> parts;
    for (auto& f : r.files) {
      auto it = s.files.find(f.saveAs);
      auto p = s.progress.find(r.id + ":" + f.saveAs);
      const bool there = it != s.files.end() && it->second.present;
      double got = there ? 0
          : std::max(it != s.files.end() ? it->second.partial : 0, p != s.progress.end()
              && !p->second.state.empty() ? p->second.received : 0);
      parts.push_back(there ? -1 : f.size > 0 ? std::min(1., got / f.size) : 0);
      hs.push_back(parts.back() > 0 ? 48.f : 39.75f);
      sum += hs.back();
    }
    sum -= 1;
    u.border({x, y, w, sum}, c.border, 9);
    float fy = y + 1;
    for (size_t i = 0; i < r.files.size(); i++) {
      auto& f = r.files[i];
      const bool there = parts[i] < 0;
      const float mid = fy + (hs[i] - 1) / 2;
      u.icon(there ? Icon::circleCheck : Icon::file, x + 13, mid - 7.5f, 15, c.subtle);
      auto& size = u.text(fmtGB(f.size), {12.5f, 400, Face::body, 0, 0, true});
      const float nw = w - 38 - 13 - size.w - 10;
      u.label(f.saveAs, x + 38, parts[i] > 0 ? fy + 10 : mid - 9, {12, 400, Face::mono, 18}, c.text2, nw);
      if (parts[i] > 0) {
        u.track({x + 38, fy + 33, nw, 4}, static_cast<float>(parts[i]));
      }
      u.draw(size, x + w - 13 - size.w, mid - size.h / 2, c.subtle);
      fy += hs[i];
      if (i + 1 < r.files.size()) u.fill({x + 1, fy - 1, w - 2, 1}, c.border);
    }
    y += sum;
  }
  head(text::recipe);
  {
    const string page = "docs/recipes/" + (r.family.empty() ? r.id : r.family) + ".md",
        url = s.repoUrl.empty() ? string() : s.repoUrl + "/blob/main/" + page;
    if (url.empty()) y += a.paragraph(page, x, y, w, kBody, c.muted) + 12;
    else {
      auto& l = u.text(page, {13.5f, 500, Face::body, 20.25f}, w - 24, 1);
      Rect q{x, y, l.w + 20, 20.25f};
      Id id = hash("recipe-page");
      if (u.touch(id, q, Role::link, page)) a.modal("Open this page in your browser?", [this, url](Rect m) {
        auto& v = a.u;
        float h = a.paragraph(url, m.x, m.y, m.w, {14, 400, Face::body, 22.4f}, v.t->muted) + 28;
        ButtonStyle p;
        p.look = Look::primary;
        float w1 = v.buttonWidth("Open", p);
        if (v.button(hash("open-yes"), m.x, m.y + h, "Open", p)) {
          a.s.core->call("link:open", {url});
          a.closeOver();
          return h + 50;
        }
        ButtonStyle g;
        g.look = Look::ghost;
        if (v.button(hash("open-no"), m.x + w1 + 8, m.y + h, text::cancel, g)) a.closeOver();
        return h + 50;
      });
      u.draw(l, x, y, c.accentText);
      u.icon(Icon::arrowUpRight, x + l.w + 6, y + 3, 14, c.accentText);
      if (u.hot(id)) u.fill({x, y + 18, l.w, 1}, c.accentText);
      u.focusRing(id, q, 4);
      y += 20.25f;
    }
  }
  if (ready_) y = tune(r, x, y, w);
  return y - at.y;
}

// ---- deploy
float DetailsPanel::deploy(const Recipe& r, float x, float y, float w) {
  auto& u = a.u;
  auto& c = *u.t;
  auto& s = a.s;
  static float height = 258;
  u.fill({x, y, w, height}, c.surface2, 9);
  u.border({x, y, w, height}, c.border, 9);
  const float ix = x + 15, iw = w - 30, top = y;
  y += 15;
  y += a.paragraph(dep::what, ix, y, iw, kFine, c.muted) + 26;
  float rx = ix;
  const Type rt{13.5f, 400, Face::body, 20.25f};
  auto pick = [&](auto m, const char* l) {
    const float rw = 24 + u.measure(l, rt);
    if (rx > ix && rx + rw > ix + iw) {
      rx = ix;
      y += 36;
    }
    if (u.radio(hash("deploy", l), rx, y, method_ == m, l, rt) && method_ != m) {
      method_ = m;
      problem_.clear();
      toBuild_ = false;
    }
    rx += rw + 16;
  };
  pick(script, dep::script);
  pick(local, dep::local);
  pick(copilot, dep::copilot);
  y += 46.25f;
  y += a.paragraph(method_ == script ? dep::scriptBody : method_ == local ? dep::localBody : dep::copilotBody,
      ix, y, iw, kFine, c.muted)
      + 10;
  const std::optional<Builder> best = s.bestBuilder(r.id);
  const Recipe* bestRecipe = best ? s.recipe(best->id) : nullptr;
  const auto choose = [&](const char* id, const char* name, const Picks& picks, string& now, const string& note,
      Color ink) {
    u.label(name, ix, y, {13, 500}, c.text2);
    y += 25.5f;
    picks.pick(u.select(hash(id), {ix, y, iw, 38}, picks.items, picks.at(now), name), now);
    y += 50;
    y += a.paragraph(note, ix, y, iw, {12.5f, 400, Face::body, 18.75f}, ink) + 10;
  };
  if (method_ == local) {
    // Tested ones that are on this PC first. Auto may name one that is not here yet.
    std::vector<const Recipe*> tested, other;
    for (const Builder& b : recommendBuilders(s.recipes, s.budget)) {
      if (const Recipe* m = s.recipe(b.id); m && m->id != r.id && s.isDone(*m)) tested.push_back(m);
    }
    for (const Recipe* m : s.downloaded()) {
      if (m->id != r.id && std::find(tested.begin(), tested.end(), m) == tested.end()) other.push_back(m);
    }
    Picks picks;
    picks.add(bestRecipe ? dep::autoBuilder(bestRecipe->title) : dep::autoBuilderNone, "auto");
    if (!tested.empty())
      picks.group(s.budget ? dep::tested(number(s.budget->budgetGB)) : dep::testedNoBudget);
    for (const Recipe* m : tested) picks.add(m->title, m->id);
    if (!other.empty()) picks.group(dep::otherDownloaded);
    for (const Recipe* m : other) picks.add(m->title, m->id);
    const string later = string(" ") + dep::builderDownloadsWhenNeeded;
    choose("deploy-builder", dep::localPick, picks, builder_,
        builder_ == "auto" && best ? dep::recommendedForThisPc(bestRecipe->title, best->score) + later
        : picks.items.size() > 1 || best ? dep::localNote + later : dep::noLocal, c.muted);
  } else if (method_ == copilot) {
    s.askCopilotModels();
    const auto& all = s.copilotModels;
    choose("deploy-copilot", dep::copilotPick, copilotPicks(s, dep::auto_), copilotModel_,
        all.state == all.reading ? dep::modelsReading : all.state != all.failed ? dep::modelsNote
        : all.why.empty() ? dep::modelsError : all.why, all.state == all.failed ? c.warn : c.muted);
  }
  if (!problem_.empty()) {
    y += a.paragraph(problem_, ix, y, iw, {14, 400, Face::body, 22.4f}, c.warn) + 8;
    if (toBuild_) {
      ButtonStyle b;
      b.sm = true;
      b.after = Icon::chevron;
      if (u.button(hash("deploy-build"), ix, y, dep::openBuild, b)) {
        a.go("build");
        return y;
      }
      y += 40;
    } else y += 2;
  }
  if (!starting_.empty()) y += a.paragraph(starting_, ix, y, iw, {14, 400, Face::body, 22.4f}, c.muted) + 10;
  y += 16;
  ButtonStyle b;
  b.look = Look::primary;
  b.icon = Icon::wand;
  b.busy = b.disabled = deploying_;
  if (u.button(hash("deploy-go"), ix, y, dep::deploy, b)) start(r);
  y += 34 + 16 + 15;
  if (std::fabs(y - top - height) > .5f) {
    height = y - top;
    u.again();
  }
  return y;
}

void DetailsPanel::start(const Recipe& r) {
  BuildAsk ask;
  ask.recipe = r.id;
  ask.with = method_ == script ? "script" : method_ == local ? "local" : "copilot";
  ask.model = copilotModel_;
  ask.builder = builder_;
  if (const auto best = a.s.bestBuilder(r.id); builder_ == "auto") ask.builder = best ? best->id : "";
  if (method_ == local && ask.builder.empty()) {
    problem_ = dep::autoBuilderNoneStart;
    toBuild_ = false;
    return;
  }
  problem_.clear();
  toBuild_ = false;
  deploying_ = true;
  // The engine is installed first when it is missing; say so, because that takes a few minutes.
  a.s.refreshSetup();
  starting_ = a.s.engineThere ? "" : dep::installingEngine;
  a.s.core->call("build:start", {ask.json()}, [this, me = r.id](const Json& v, const string& error) {
    deploying_ = false;
    starting_.clear();
    if (error.empty() && v["ok"].boolean()) {
      if (id_ == me && a.page() == "models") a.go("build");
      a.u.again();
      return;
    }
    const string why = error.empty() ? v["error"].string() : "";
    const bool running = has(lower(why), "already running");
    toBuild_ = running || v["needsSignIn"].boolean() || v["smartAppControl"].boolean();
    problem_ = v["needsSignIn"].boolean() ? dep::signIn : running ? dep::alreadyRunning : why.empty()
        ? dep::couldNotStart : why;
    a.u.again();
    if (a.s.changed) a.s.changed();
  });
}

// ---- settings of this model
void DetailsPanel::save(const Recipe& r, const string& key, Json value) {
  busy_ = key.empty() ? "all" : key;
  notice_.clear();
  fieldError_.clear();
  Json none;
  a.s.core->call("models:set-setting",
      {r.id, r.preset.is(Json::Object) ? r.preset : Json::object(), key.empty() ? none : Json(key),
          std::move(value), r.thinking},
      [this, key, me = r.id](const Json& v, const string& error) {
    a.s.readOverrides();
    if (id_ != me) return;
    busy_.clear();
    noticeOk_ = error.empty() && v["ok"].boolean();
    notice_ = error.empty() ? v["detail"].string() : "";
    if (notice_.empty()) notice_ = tn::saveFailed;
    if (noticeOk_) {
      if (key.empty()) drafts_.clear();
      else drafts_.erase(key);
      if (key == "reasoning-budget" || key.empty()) custom_ = false;
    }
    a.u.again();
    if (a.s.changed) a.s.changed();
  });
}

void DetailsPanel::saveDraft(const Recipe& r, const string& key) {
  const string raw = trim(drafts_[key].text.get());
  notice_.clear();
  if (raw.empty() && key != "reasoning-budget-message") {
    fieldError_ = key + " needs a value (or Reset to go back to recommended).";
    return;
  }
  auto v = checkSetting(key, key == "reasoning-budget-message" ? Json(raw) : jsNumber(raw));
  if (!v.ok) {
    fieldError_ = v.error;
    return;
  }
  if (key == "reasoning-budget" && !thinkingOf(r.thinking).zeroLimit && v.value.number() >= 0
      && v.value.number() < 32) {
    fieldError_ = tn::zeroLimitSmall;
    return;
  }
  save(r, key, v.value);
}

float DetailsPanel::tune(const Recipe& r, float x, float y, float w) {
  auto& u = a.u;
  auto& c = *u.t;
  auto& s = a.s;
  y += 22;
  u.label(upper(tn::title), x, y, kHead, c.subtle);
  auto& mine = s.overrides[r.id];
  auto note = [&](const string& t, Color ink) { y += a.paragraph(t, x, y, w, kFine, ink) + 12; };
  ButtonStyle mini;
  mini.sm = true;
  ButtonStyle reset = mini;
  reset.look = Look::ghost;
  reset.disabled = !busy_.empty();
  if (!s.overridesWhy.empty() || (mine && !mine.is(Json::Object))) {
    y += 26;
    note(!s.overridesWhy.empty() ? s.overridesWhy : "config/overrides.json entry for " + r.id
        + " must be an object, so nothing was changed.", c.muted);
    return y;
  }
  if (!mine.members().empty()) {
    const float bw = u.buttonWidth(tn::resetAll, reset);
    if (u.button(hash("tune-reset-all"), x + w - bw, y - 6, tn::resetAll, reset)) save(r, "", {});
  }
  y += 26;
  note(tn::desc, c.muted);
  const int build = engineBuild(s.engineVersion);
  if (build >= 0) note("Engine build " + std::to_string(build), c.muted);
  // A setting is written to this copy's own preset file. A router that another copy started reads another file.
  if (s.router.running && s.ownRouter && ! *s.ownRouter)
    note("The engine on port " + std::to_string(s.settings.port)
        + " was started by another copy of Super Ultra. Changes here are saved for this app and work once it starts the engine itself.",
        c.warn);
  const auto think = thinkingOf(r.thinking, props_);
  const bool shows = think.mode != Thinking::none;
  auto now = [&](const char* key)->const Json & { return stored(mine[key]); };
  auto either = [&](const char* key)->const Json & {
    auto& v = now(key);
    return v ? v : stored(r.preset[key]);
  };
  auto field = [&](const char* key, auto control) {
    auto& spec = *userSetting(key);
    u.label(spec.label, x, y, kLabel, c.text);
    if (now(key)) {
      const float bw = u.buttonWidth(tn::reset, reset);
      string say = string(tn::reset) + " " + spec.label;
      ButtonStyle b = reset;
      b.say = say.c_str();
      if (u.button(hash("tune-reset", key), x + w - bw, y - 6, tn::reset, b)) save(r, key, {});
    }
    y += 21 + (now(key) ? 6 : 0);
    if (build >= 0 && build < spec.minBuild)
      y += a.paragraph(string("This engine is too old for ") + spec.label
          + "; update the engine on the Engine page.", x, y, w, kFine, c.warn);
    else control();
    y += a.paragraph(recommendedLabel(r.preset, key) + " · " + spec.help, x, y, w, kFine, c.muted) + 12;
  };
  auto box = [&](const char* key, const string& value) {
    auto& d = drafts_[key];
    if (d.was != value || d.text.empty()) {
      if (d.text.get() == d.was) d.text.set(value);
      d.was = value;
    }
    Id id = hash("tune", key);
    u.edit(id, {x, y, w, 38.25f}, d.text, {}, userSetting(key)->label);
    y += 38.25f;
    ButtonStyle b = mini;
    b.busy = busy_ == key;
    b.disabled = !busy_.empty();
    string say = string(tn::save) + " " + userSetting(key)->label;
    b.say = say.c_str();
    if (u.button(hash("tune-save", key), x, y, tn::save, b) || (u.entered(id) && busy_.empty()))
      saveDraft(r, key);
    y += 30;
  };
  auto typed = [&](const char* key) {
    field(key, [&] { box(key, shown(either(key))); });
  };
  auto choose = [&](const char* key, const std::vector<string>& items, int at) {
    int p = u.select(hash("tune", key), {x, y, w, 38}, items, at, userSetting(key)->label, !busy_.empty());
    y += 38;
    return p;
  };
  if (think.mode == Thinking::always) {
    u.label("Thinking", x, y, kLabel, c.text);
    y += 21;
    const string from = think.measured ? tn::fromCatalog : tn::fromTemplate;
    y += a.paragraph(string(tn::alwaysOn) + " (" + from + ")", x, y, w, {14, 400, Face::body, 22.4f}, c.muted) + 24;
  }
  if (think.mode == Thinking::switchable) {
    field("reasoning", [&] {
      if (int p = choose("reasoning", {"On", "Off"}, either("reasoning").string() != "on"); p >= 0)
        save(r, "reasoning", p ? "off" : "on");
    });
    if (think.offByBudget) note(tn::budgetOff, c.muted);
  }
  if (shows && !think.efforts.empty()) field("reasoning-effort", [&] {
    auto items = think.efforts;
    const string is = shown(either("reasoning-effort"));
    auto it = std::find(items.begin(), items.end(), is);
    const bool none = is.empty();
    int at = it == items.end() ? -1 : static_cast<int>(it - items.begin());
    if (none) {
      items.insert(items.begin(), tn::choose);
      at = 0;
    }
    if (int p = choose("reasoning-effort", items, at); p >= 0 && !(none && !p))
      save(r, "reasoning-effort", items[p]);
  });
  if (shows) {
    // A stored 0 where the engine drops it is dead weight: show the recommendation until it is reset.
    const Json& raw = now("reasoning-budget");
    static const Json nothing;
    const Json& kept = !think.zeroLimit && raw.is(Json::Number) && raw.number() == 0 ? nothing : raw;
    field("reasoning-budget", [&] {
      std::vector<string> items{recommendedLabel(r.preset, "reasoning-budget"), tn::unlimited},
          ids{"recommended", "unlimited"};
      if (think.zeroLimit) {
        items.push_back(tn::endAtOnce);
        ids.push_back("at-once");
      }
      items.push_back(tn::custom);
      ids.push_back("custom");
      const string mode = custom_ ? "custom" : !kept ? "recommended" : kept.number() == -1 ? "unlimited"
          : kept.number() == 0 ? "at-once" : "custom";
      const string value = raw.number() > 0 ? shown(raw) : string();
      if (int p = choose("reasoning-budget", items,
          static_cast<int>(std::find(ids.begin(), ids.end(), mode) - ids.begin()));
          p >= 0) {
        if (ids[p] == "custom") {
          custom_ = true;
          drafts_["reasoning-budget"].text.set(value);
        } else {
          custom_ = false;
          save(r, "reasoning-budget", ids[p] == "unlimited" ? Json(-1) : ids[p] == "at-once" ? Json(0)
              : Json());
        }
      }
      if (mode == "custom") box("reasoning-budget", value);
    });
    const Json& limit = kept ? kept : stored(r.preset["reasoning-budget"]);
    if (limit && !(limit.is(Json::Number) && limit.number() == -1)) typed("reasoning-budget-message");
  }
  for (auto key : {"temp", "top-p", "top-k", "min-p", "repeat-penalty"}) typed(key);
  field("ctx-size", [&] {
    auto sizes = contextOptions(r, s.budget);
    if (sizes.empty()) {
      y += a.paragraph("No context size fits this PC.", x, y, w, {14, 400, Face::body, 22.4f}, c.muted) + 12;
      return;
    }
    std::vector<string> items;
    const int own = now("ctx-size").integer(), is = either("ctx-size").integer();
    if (own && std::find(sizes.begin(), sizes.end(), own) == sizes.end()) sizes.insert(sizes.begin(), own),
        items.push_back(k(own) + " (too big for this PC)");
    while (items.size() < sizes.size()) items.push_back(k(sizes[items.size()]));
    auto it = std::find(sizes.begin(), sizes.end(), is);
    if (int p = choose("ctx-size", items, it == sizes.end() ? -1 : static_cast<int>(it - sizes.begin()));
        p >= 0)
      save(r, "ctx-size", sizes[p]);
  });
  if (shows) note(string("Thinking options ") + (think.measured ? tn::fromCatalog : tn::fromTemplate) + ".", c.muted);
  if (!fieldError_.empty()) y += a.paragraph(fieldError_, x, y, w, kFine, c.warn) + 6;
  if (!busy_.empty()) y += a.paragraph("Saving…", x, y, w, kFine, c.muted) + 6;
  if (!notice_.empty())
    y += a.paragraph(notice_, x, y, w, {12.5f, noticeOk_ ? 600 : 400, Face::body, 18.75f}, noticeOk_ ? c.ok
        : c.warn)
    + 6;
  ButtonStyle b = mini;
  b.disabled = trying_;
  if (u.button(hash("tune-try"), x, y, trying_ ? tn::trying : tn::trySettings, b)) {
    trying_ = true;
    tried_ = {};
    s.core->call("models:try-settings", {r.id}, [this, me = r.id](const Json& v, const string& error) {
      if (id_ != me) return;
      trying_ = false;
      tried_ = error.empty() ? v : Json::object({{"ok", false}, {"error", error}});
      a.u.again();
      if (a.s.changed) a.s.changed();
    });
  }
  y += 30;
  if (tried_) {
    auto& t = tried_;
    string say;
    if (t["ok"].boolean()) say = "Answer: "
        + (t["answer"].string().empty() ? string(tn::noAnswer) : t["answer"].string()) + " · Thinking: "
        + number(t["thinkingChars"].number()) + " characters · "
        + (t["completionTokens"].is(Json::Number) ? number(t["completionTokens"].number()) : "—")
        + " completion tokens in " + number(t["seconds"].number()) + " s";
    else say = (t["status"].is(Json::Number) ? "Router error " + number(t["status"].number()) + ": "
        : string())
        + t["error"].string(tn::saveFailed);
    y += a.paragraph(say, x, y, w, kFine, t["ok"].boolean() ? c.muted : c.warn) + 12;
  }
  return y;
}

}  // namespace app
