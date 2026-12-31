#include "build_run.h"

#include <algorithm>
#include <cmath>

using std::string;
using std::vector;

namespace app {

namespace text = copy::build;
namespace dep = core::deploy;
using ui::Flow;
using ui::Rect;
using ui::TextStyle;
using ui::Tone;

namespace {

constexpr TextStyle kSmall{.size = 12.5f, .below = 6};

string count(double n) { return std::to_string(std::llround(n)); }
string of(double n, double all) { return count(n) + " / " + count(all); }

string duration(double ms) {
  if (ms < 1000) return count(ms) + " ms";
  return ms < 60000 ? count(ms / 1000) + " s" : count(ms / 60000) + " min";
}

struct Bar {
  string text;
  double percent = 0;  // below 0: going on, but nobody knows how far it is
  bool bad = false;
};

double share(double part, double all) { return all > 0 ? std::clamp(part / all * 100, 0., 100.) : 0; }

void draw(Flow& f, const char* name, const Bar& bar) {
  const Theme& c = *f.u.t;
  f.gap(0);
  const float left = f.u.label(name, f.x, f.y, {13, 500, Face::body, 20}, c.text2);
  ui::Text& t = f.u.text(bar.text, {13, 400, Face::body, 20, 0, true}, f.x + f.w - left - 16, 1);
  f.u.draw(t, f.x + f.w - t.w, f.y, bar.bad ? c.warn : c.muted);
  f.y += 25;
  f.progress(bar.percent, string(name) + ": " + bar.text);
}

bool running(const dep::TimelineState& now, const char* kind, std::initializer_list<const char*> titles = {}) {
  return std::any_of(now.entries.begin(), now.entries.end(), [&](const Json& e) {
    if (e["kind"].string() != kind || e["status"].string() != "running") return false;
    return titles.size() == 0 || std::find(titles.begin(), titles.end(), e["title"].string()) != titles.end();
  });
}

Bar overall(const dep::TimelineState& now) {
  const dep::StagesResult stages = dep::buildStages(now);
  Bar out{of(static_cast<double>(stages.done), static_cast<double>(stages.total)),
      share(static_cast<double>(stages.done), static_cast<double>(stages.total))};
  for (const dep::BuildStage& stage : stages.stages) {
    if (stage.status != "running") continue;
    out.text += " · " + stage.title;
    break;
  }
  return out;
}

Bar download(const dep::TimelineState& now) {
  const Json& d = now.download;
  const double done = d["done"].number(0), total = d["total"].number(0), rate = d["rate"].number(0);
  const string& state = d["state"].string();
  if (state == "error") return {text::downloadFailed, 0, true};
  if (total > 0) return {fmtGB(done) + " / " + fmtGB(total) + (rate > 0 ? " · " + fmtSpeed(rate) : ""),
      share(done, total)};
  if (now.filesPresent) return {text::alreadyOnPc, 100};
  if (state == "done") return {text::downloadDone, 100};
  const string& label = d["label"].string();
  return {label.empty() || label == now.report["recipe"].string() ? text::waiting : label,
      running(now, "step", {"Download the recipe", "Download the builder model"}) ? -1. : 0.};
}

// While it measures, the bar counts the checks that are through; after it, the ones that passed.
Bar checks(const dep::TimelineState& now) {
  const dep::GatesSummary g = dep::gatesSummary(now);
  const auto total = static_cast<double>(g.total), pass = static_cast<double>(g.pass),
      done = static_cast<double>(g.done);
  const bool live = !now.gateProgress.empty();
  if (g.running && !live) return {of(pass, total) + " · " + text::measuring, -1};
  if (g.running) {
    string say = of(done, total);
    for (const string& more : {g.currentLabel, g.currentDetail})
      if (!more.empty()) say += " · " + more;
    return {say, share(done, total)};
  }
  if (live ? g.done == 0 : now.report["gates"].items().empty()) return {of(pass, total), share(pass, total)};
  if (g.fail == 0) return {text::gatesPassed(count(pass), count(total)), share(pass, total)};
  string say = text::gatesPassed(count(pass), count(total)) + " · ";
  say += g.fail == 1 ? g.firstFail + " failed" : std::to_string(g.fail) + " failed, first " + g.firstFail;
  if (g.skip > 0) say += " · " + std::to_string(g.skip) + " skipped";
  return {say, share(pass, total), true};
}

Bar repair(const dep::TimelineState& now) {
  const Json& p = now.agentProgress;
  int last = 0;
  for (const Json& e : now.entries)
    if (e["kind"].string() == "agent") last = e["attempt"].integer(last);
  if (now.done["pass"].boolean() && !p && !last) return {text::notNeededPassed, 100};
  if (const double total = p["total"].number(0); total > 0) {
    string say = text::attemptOf(count(p["done"].number(0)), count(total)) + " · "
        + text::timeOf(duration(p["rate"].number(0)), duration(p["budgetMs"].number(0)));
    if (p["label"].string() == "Switching models") say += string(" · ") + text::switchingModels;
    return {say, share(p["done"].number(0), total)};
  }
  if (last) return {"Attempt " + std::to_string(last), running(now, "agent") ? -1. : 0.};
  const vector<Json>& gates = now.report["gates"].items();
  const bool failed = !now.done && std::any_of(gates.begin(), gates.end(),
      [](const Json& g) { return g["status"].string() == "fail"; });
  return {failed ? text::measuring : text::notNeeded};
}

struct Verdict {
  Tone tone;
  const char* word;
};

Verdict verdict(const string& status) {
  if (status == "pass") return {Tone::ok, text::pass};
  if (status == "warn") return {Tone::warn, text::warn};
  if (status == "fail") return {Tone::danger, text::fail};
  return {Tone::muted, text::skip};
}

}  // namespace

void BuildRun::set(const Json& snapshot) {
  if (snapshot["seq"].number(0) < snapshot_["seq"].number(0)) return;
  snapshot_ = snapshot;
  timeline_ = dep::reduceBuildEvents(snapshot["events"].items());
  phase_ = dep::presentPhase(snapshot["running"].boolean(), snapshot["started"].boolean(), snapshot["dryRun"].boolean(),
      snapshot["stopped"].boolean(), timeline_.done);
}

string BuildRun::why() const {
  for (const string& s : {timeline_.done["summary"].string(), snapshot_["error"].string()})
    if (!s.empty()) return s;
  return text::notFinished;
}

string BuildRun::log() const {
  string all;
  for (const Json& line : snapshot_["log"].items()) all += line.string() + "\n";
  return all.empty() ? text::logEmpty : all;
}

void drawBuildBars(Flow& f, const dep::TimelineState& now) {
  draw(f, text::overall, overall(now));
  draw(f, dep::downloadIsBuilder(now) ? text::downloadBuilderBar : text::downloadBar, download(now));
  draw(f, text::gatesBar, checks(now));
  draw(f, text::attemptsBar, repair(now));
}

void drawChecks(Flow& f, const Json& report) {
  const vector<Json>& gates = report["gates"].items();
  if (gates.empty()) return f.text(report ? text::noGates : text::noMeasurements);
  const auto gate = [&](int i) -> const Json& { return gates[static_cast<size_t>(i)]; };
  f.grid(hash("build-checks", static_cast<long long>(hash(report["startedAt"].string()))),
      static_cast<int>(gates.size()),
      [&](int i, Flow& c) {
        const Json& g = gate(i);
        const auto [tone, word] = verdict(g["status"].string());
        c.title(dep::gateLabel(g["id"].string()), 14);
        c.right(c.u.measure(word, {12, 600}));
        c.words(word, {.tone = tone, .size = 12, .weight = 600});
        c.gap(6);
        for (const dep::MeasureRow& row : dep::measureRows(g["measured"], g["threshold"]))
          c.text(row.label + ": " + row.measured + (row.wanted.empty() ? "" : " (" + row.wanted + ")"),
              {.tone = Tone::soft, .size = 12.5f, .below = 4});
        if (!g["detail"].string().empty()) c.text(g["detail"].string(), {.size = 13, .below = 6});
        if (g["durationMs"].number(0) > 0) c.text(duration(g["durationMs"].number(0)),
            {.tone = Tone::subtle, .size = 12});
      }, {.least = 210, .gap = 12, .pad = 14, .edge = [&](int i) { return verdict(gate(i)["status"].string()).tone; }});
}

void drawSteps(Flow& f, const dep::TimelineState& now) {
  if (now.entries.empty()) return f.text(text::waiting);
  const Theme& c = *f.u.t;
  f.gap(12);
  constexpr float kMark = 26, kIn = kMark + 12;
  for (size_t i = 0; i < now.entries.size(); i++) {
    const Json& e = now.entries[i];
    const string& status = e["status"].string();
    const bool going = status == "running", ok = status == "ok", last = i + 1 == now.entries.size();
    const Rect mark{f.x, f.y, kMark, kMark};
    f.u.tint(mark, going ? c.surface2 : ok ? c.okSoft : c.dangerSoft, c.border, kMark / 2);
    f.u.touch(hash("build-step", static_cast<long long>(i)), mark, ui::Role::text, going ? "Running" : ok ? "Done"
        : "Failed",
        false, {}, false);
    if (going) f.u.border(mark, c.accent, kMark / 2);
    if (going) f.u.spinner(f.x + 5.5f, f.y + 5.5f, 15, c.accentText);
    else f.u.icon(ok ? Icon::checkmark : Icon::x, f.x + 5.5f, f.y + 5.5f, 15, ok ? c.ok : c.danger, 2.5f);
    Flow at(f.u, f.x + kIn, f.y + 2, f.w - kIn);
    at.text(e["title"].string(), {.tone = Tone::plain, .size = 14, .weight = 600, .below = 2});
    if (e["toolCalls"].is(Json::Number)) {
      const int calls = e["toolCalls"].integer(0);
      at.text(calls == 1 ? string(text::toolCall) : text::toolCalls(std::to_string(calls)), {.size = 13, .below = 2});
    }
    if (!e["detail"].string().empty()) at.text(e["detail"].string(), {.size = 13, .below = 2});
    const float end = std::max(at.bottom() + 12, f.y + kMark + 12);
    if (!last) f.u.fill({f.x + kMark / 2 - 1, f.y + kMark, 2, end - f.y - kMark}, c.border);
    f.y = end;
  }
}

void drawMark(Flow& f, Icon icon, Tone tone) {
  const Theme& c = *f.u.t;
  const Rect r = f.place(56, 56);
  f.u.tint(r, ground(c, tone), ink(c, tone), 28);
  f.u.icon(icon, r.x + 14, r.y + 14, 28, ink(c, tone), 2.5f);
  f.gap(12);
}

void drawReport(Flow& f, const Json& report) {
  const bool pass = report["pass"].boolean();
  f.chip(pass ? text::passed : text::failed, pass ? Tone::ok : Tone::danger, pass ? Icon::checkmark : Icon::x);
  f.words(when(report["startedAt"].string()) + " – " + when(report["finishedAt"].string()), kSmall);
  f.gap(16);
  drawChecks(f, report);
}

}  // namespace app
