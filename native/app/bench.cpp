// Bench Lab: time the loaded model on this PC and keep every run. The core runs the benchmark and saves the runs;
// this page lists them, draws the speeds, and exports them through a file dialog.
#include <algorithm>
#include <cmath>

#include "app.h"
#include "bench_rules.h"
#include "chart.h"
#include "flow.h"
#include "system.h"

using std::string;
using std::vector;

namespace app {
namespace {

namespace text = copy::bench;
using ui::Flow;
using ui::Tone;

struct Kind {
  const char* id;
  const char* label;
};
const Kind kKinds[] = {{"prose", text::prose}, {"codeEdit", text::codeEdit}, {"longPrompt", text::longPrompt}};

string num(const Json& value) {   // a measured number, or — when there is none
  return value.is(Json::Number) ? number(value.number(0)) : "—";
}

class BenchPage : public Page {
 public:
  using Page::Page;
  void open() override;
  void pushed(const string& channel, const Json& value) override;
  void tick() override;
  float draw(float x, float y, float w) override;

 private:
  void refresh();
  void rebuildOptions();
  void rebuildCharts();
  void run();
  void stop();
  void exportRun(const string& format, const string& runId);
  string titleOf(const string& id) const;
  int kindIndex() const;
  void table(Flow& f);

  Json runs_ = Json::array(), expected_ = Json::object(), standardErrors_ = Json::array();
  vector<string> options_;
  size_t recipesSeen_ = 0, runsSeen_ = 0;
  string recipe_, kind_ = "prose";
  bool running_ = false;
  vector<string> log_;
  string logText_, note_;
  bool noteOk_ = false;
  vector<chart::Line> historyLines_;
  vector<chart::Bar> compareBars_;
  bool historyAny_ = false, compareAny_ = false;
};

void BenchPage::open() {
  note_.clear();
  rebuildOptions();
  if (recipe_.empty() && !options_.empty()) {   // the loaded model first
    recipe_ = options_[0];
    for (const string& id : a.s.router.loaded()) {
      if (std::find(options_.begin(), options_.end(), id) != options_.end()) {
        recipe_ = id;
        break;
      }
    }
  }
  refresh();
  a.s.core->call("bench:status", {}, [this](const Json& v, const string& error) {
    if (!error.empty()) return;
    running_ = v["running"].boolean();
    log_.clear();
    logText_.clear();
    for (const Json& line : v["log"].items()) {
      if (line.is(Json::String)) {
        log_.push_back(line.string());
        logText_ += (logText_.empty() ? "" : "\n") + line.string();
      }
    }
    while (log_.size() > 200) log_.erase(log_.begin());
    if (!v["recipe"].string().empty()) {
      recipe_ = v["recipe"].string();
      rebuildOptions();
      rebuildCharts();
    }
    a.u.again();
  });
}

void BenchPage::pushed(const string& channel, const Json& value) {
  if (channel == "bench:log") {
    const string line = value["line"].string();
    if (!line.empty()) {
      log_.push_back(line);
      if (log_.size() > 200) log_.erase(log_.begin());
      logText_.clear();
      for (const string& row : log_) logText_ += (logText_.empty() ? "" : "\n") + row;
      a.u.again();
    }
  } else if (channel == "bench:done") {
    running_ = false;
    refresh();
    a.u.again();
  }
}

void BenchPage::tick() {
  if (recipesSeen_ != a.s.recipes.size() || runsSeen_ != runs_.items().size()) rebuildOptions();
  if (recipe_.empty() && !options_.empty()) {
    recipe_ = options_[0];
    rebuildCharts();
  }
}

void BenchPage::refresh() {
  a.s.core->call("bench:list", {}, [this](const Json& v, const string& error) {
    if (error.empty() && v.is(Json::Array)) {
      runs_ = v;
      rebuildOptions();
      rebuildCharts();
    }
    a.u.again();
  });
  a.s.core->call("bench:standards", {}, [this](const Json& v, const string& error) {
    if (!error.empty()) return;
    expected_ = v["expected"];
    standardErrors_ = Json::array();
    for (const Json& row : v["errors"].items()) {
      if (!row["id"].string().empty() || !row["error"].string().empty()) standardErrors_.push(row);
    }
    rebuildCharts();
    a.u.again();
  });
}

string BenchPage::titleOf(const string& id) const {
  for (const Recipe& r : a.s.recipes) {
    if (r.id == id) return r.title;
  }
  return id;
}

void BenchPage::rebuildOptions() {
  recipesSeen_ = a.s.recipes.size();
  runsSeen_ = runs_.items().size();
  options_.clear();
  for (const Recipe& r : a.s.recipes) options_.push_back(r.id);
  for (const Json& run : runs_.items()) {
    const string id = run["recipe"].string();
    if (!id.empty() && std::find(options_.begin(), options_.end(), id) == options_.end()) options_.push_back(id);
  }
}

int BenchPage::kindIndex() const {
  for (int i = 0; i < 3; i++) {
    if (kind_ == kKinds[i].id) return i;
  }
  return 0;
}

void BenchPage::rebuildCharts() {
  historyLines_.clear();
  historyAny_ = false;
  for (const Kind& kind : kKinds) {
    chart::Line line;
    line.name = kind.label;
    for (const Json& point : core::bench_rules::historyPoints(runs_, recipe_, kind.id).items()) {
      line.points.push_back({point["at"].number(0), point["value"].number(0), true});
      historyAny_ = true;
    }
    historyLines_.push_back(std::move(line));
  }
  compareBars_.clear();
  compareAny_ = false;
  for (const Json& row : core::bench_rules::compareKind(runs_, expected_, kind_).items()) {
    chart::Bar bar;
    bar.name = row["recipe"].string();
    bar.hasMeasured = row["measured"].is(Json::Number);
    bar.measured = row["measured"].number(0);
    bar.hasDocumented = row["documented"].is(Json::Number);
    bar.documented = row["documented"].number(0);
    if (!bar.hasMeasured && !bar.hasDocumented) continue;
    compareAny_ = true;
    compareBars_.push_back(std::move(bar));
  }
}

void BenchPage::run() {
  note_.clear();
  noteOk_ = false;
  log_.clear();
  logText_.clear();
  if (recipe_.empty()) return;
  a.s.core->call("bench:start", {Json(recipe_)}, [this](const Json& v, const string& error) {
    if (!error.empty()) {
      note_ = error;
    } else if (!v["ok"].boolean()) {
      note_ = v["error"].string().empty() ? "The benchmark did not start." : v["error"].string();
    } else {
      running_ = true;
    }
    a.u.again();
  });
}

void BenchPage::stop() { a.s.core->call("bench:stop", {}, [this](const Json&, const string&) { a.u.again(); }); }

void BenchPage::exportRun(const string& format, const string& runId) {
  // A dialog has its own message loop, so it opens after this picture is finished.
  sys::post([this, format, runId] {
    string recipe;
    for (const Json& run : runs_.items()) {
      if (run["id"].string() == runId) recipe = run["recipe"].string();
    }
    const string ext = format == "md" ? "md" : "csv";
    const string title = format == "md" ? text::exportMd : text::exportCsv;
    Json filter = Json::object({{"name", format == "md" ? "Markdown" : "CSV"},
                                {"extensions", Json::array({ext})}});
    Json answer = sys::fileDialog(
        Json::object({{"title", title},
                      {"defaultPath", runId.empty() ? "benchmarks." + ext : recipe + "." + ext},
                      {"filters", Json::array({filter})}}),
        true);
    const Json& paths = answer["filePaths"];
    if (answer["canceled"].boolean() || paths.items().empty() || paths.items()[0].string().empty()) return;
    const string path = paths.items()[0].string();
    a.s.core->call("bench:export", {Json(format), Json(runId), Json(path)},
                   [this](const Json& v, const string& error) {
                     if (!error.empty()) {
                       note_ = error;
                       noteOk_ = false;
                     } else if (v["canceled"].boolean()) {
                       return;
                     } else if (v["ok"].boolean()) {
                       note_ = text::saved;
                       noteOk_ = true;
                     } else {
                       note_ = v["error"].string().empty() ? "Could not export." : v["error"].string();
                       noteOk_ = false;
                     }
                     a.u.again();
                   });
  });
}

float BenchPage::draw(float x, float y, float w) {
  a.header(y, x, w, text::eyebrow, text::title, text::desc);
  Flow f(a.u, x, y, w);
  if (!note_.empty()) f.text(note_, {.tone = noteOk_ ? Tone::ok : Tone::warn});
  f.card(hash("bench-model"), [&](Flow& c) {
    c.text(text::modelNote);
    vector<string> titles;
    for (const string& id : options_) titles.push_back(titleOf(id));
    int now = 0;
    for (size_t i = 0; i < options_.size(); i++) {
      if (options_[i] == recipe_) now = static_cast<int>(i);
    }
    if (!options_.empty()) {
      const int picked = c.choice(hash("bench-model"), text::model, titles, now, running_);
      if (picked >= 0 && options_[static_cast<size_t>(picked)] != recipe_) {
        recipe_ = options_[static_cast<size_t>(picked)];
        rebuildCharts();
      }
    }
    ButtonStyle go;
    go.look = Look::primary;
    go.disabled = recipe_.empty() || running_;
    go.busy = running_;
    if (c.button(hash("bench-run"), text::run, go)) run();
    if (running_ && c.button(hash("bench-stop"), text::stop)) stop();
    if (running_) c.text(text::running);
  });
  f.card(hash("bench-log"), [&](Flow& c) {
    c.heading(text::log);
    c.text(log_.empty() ? text::logEmpty : logText_, {.tone = Tone::muted, .mono = true});
  });
  f.card(hash("bench-history"), [&](Flow& c) {
    c.heading(text::history);
    if (!historyAny_) {
      c.text(text::empty, {.tone = Tone::muted});
    } else {
      const float h = chart::lineHeight(a.u, c.w, historyLines_);
      const ui::Rect r = c.place(c.w, h);
      chart::drawLine(a.u, hash("bench-history"), r.x, r.y, r.w, historyLines_,
                      chart::sayLine(historyLines_, text::gen, ""), text::gen);
    }
  });
  f.card(hash("bench-compare"), [&](Flow& c) {
    c.heading(text::compare);
    vector<string> labels = {kKinds[0].label, kKinds[1].label, kKinds[2].label};
    const int picked = c.select(hash("bench-kind"), 220, labels, kindIndex(), text::compare);
    if (picked >= 0 && string(kKinds[picked].id) != kind_) {
      kind_ = kKinds[picked].id;
      rebuildCharts();
    }
    if (!compareAny_) {
      c.text(text::empty, {.tone = Tone::muted});
    } else {
      const float h = chart::barsHeight(a.u, c.w, text::thisPc, text::documented);
      const ui::Rect r = c.place(c.w, h);
      chart::drawBars(a.u, hash("bench-compare"), r.x, r.y, r.w, compareBars_,
                      chart::sayBars(compareBars_, text::gen, text::thisPc, text::documented), text::thisPc,
                      text::documented);
    }
    bool bare = false;
    for (const chart::Bar& bar : compareBars_) {
      if (!bar.hasDocumented) bare = true;
    }
    if (bare && !runs_.items().empty()) c.text(text::noDocumented, {.tone = Tone::muted, .size = 12.5f});
    if (!standardErrors_.items().empty()) c.text(text::standardsIssue, {.tone = Tone::warn});
  });
  f.card(hash("bench-table"), [&](Flow& c) {
    if (c.button(hash("bench-csv"), text::exportCsv, {.disabled = runs_.items().empty()})) exportRun("csv", "");
    if (c.button(hash("bench-md"), text::exportMd, {.disabled = runs_.items().empty()})) exportRun("md", "");
    if (runs_.items().empty()) c.text(text::empty, {.tone = Tone::muted});
    else table(c);
  });
  return f.bottom();
}

// One run is one row. What stands in it is put together once, so what is measured is also what is drawn.
struct Words {
  string s;
  ui::Color ink;
};

vector<vector<Words>> cellsOf(const Json& run, const Theme& t) {
  vector<vector<Words>> cells = {{{when(run["at"].string()), t.text}}, {{run["recipe"].string(), t.text}}};
  if (const string error = run["error"].string(); !error.empty()) cells[1].push_back({error, t.warn});
  for (const Kind& kind : kKinds) {
    const Json& part = run["kinds"][kind.id];
    if (const string error = part["error"].string(); !error.empty()) {
      cells.push_back({{error, t.warn}});
      continue;
    }
    cells.push_back({{num(part["genTokS"]), t.text}});
    if (part["promptTokS"].is(Json::Number))
      cells.back().push_back({string(text::prompt) + " " + num(part["promptTokS"]), t.muted});
    if (part["draftAccept"].is(Json::Number)) {
      const string percent = std::to_string(std::lround(part["draftAccept"].number() * 100)) + "%";
      cells.back().push_back({string(text::draft) + " " + percent, t.muted});
    }
  }
  for (const auto& [value, note] : {std::pair{"engineBuild", "engineNote"}, std::pair{"driver", "driverNote"}}) {
    const string known = run[value].string(), why = run[note].string();
    cells.push_back({{!known.empty() ? known : !why.empty() ? why : "—", known.empty() ? t.muted : t.text}});
  }
  return cells;
}

// Every run, the newest first. A narrow window moves the table sideways instead of squeezing it.
void BenchPage::table(Flow& f) {
  constexpr float kBetween = 16, kAround = 12, kLine = 4;
  const ui::Type type{13, 400, ui::Face::body, 20}, caps{12, 600, ui::Face::body, 18, .5f};
  const char* heads[] = {text::when, text::model, text::prose, text::codeEdit, text::longPrompt, text::engine,
      text::driver};
  const float least[] = {150, 160, 130, 130, 130, 140, 140};
  const string names[] = {text::exportOneCsv, text::exportOneMd};
  const char* formats[] = {"csv", "md"};
  ButtonStyle slim;
  slim.sm = true;
  const float buttons = a.u.buttonWidth(names[0], slim) + 8 + a.u.buttonWidth(names[1], slim);
  float wide = buttons;
  for (const float v : least) wide += v + kBetween;
  const float more = std::max(0.f, f.w - wide) / static_cast<float>(std::size(least));   // shared by all columns
  wide = std::max(wide, f.w);

  struct Row {
    const Json* run;
    vector<vector<Words>> cells;
    float height;
  };
  const Theme& t = *a.u.t;
  vector<Row> rows;
  float all = caps.line + kAround;
  for (size_t i = runs_.items().size(); i-- > 0;) {
    Row row{&runs_.items()[i], cellsOf(runs_.items()[i], t), 30};
    for (size_t k = 0; k < row.cells.size(); k++) {
      float h = -kLine;
      for (const Words& words : row.cells[k]) h += a.u.text(words.s, type, least[k] + more).h + kLine;
      row.height = std::max(row.height, h);
    }
    all += row.height + 2 * kAround;
    rows.push_back(std::move(row));
  }

  f.gap(14);
  const ui::Rect box = f.place(f.w, all);
  const float left = box.x - a.u.across(hash("bench-rows"), box);
  float x = left, y = box.y;
  for (size_t k = 0; k < std::size(heads); k++) {
    a.u.label(upper(heads[k]), x, y, caps, t.muted);
    x += least[k] + more + kBetween;
  }
  y += caps.line + kAround;
  for (const Row& row : rows) {
    a.u.fill({left, y, wide, 1}, t.border);
    x = left;
    for (size_t k = 0; k < row.cells.size(); k++) {
      float at = y + kAround;
      for (const Words& words : row.cells[k]) {
        ui::Text& shown = a.u.text(words.s, type, least[k] + more);
        a.u.draw(shown, x, at, words.ink);
        at += shown.h + kLine;
      }
      x += least[k] + more + kBetween;
    }
    for (int k = 0; k < 2; k++) {
      const string id = (*row.run)["id"].string();
      slim.say = names[k] + " " + (*row.run)["recipe"].string();
      if (a.u.button(hash(formats[k], id), x, y + kAround, names[k], slim)) exportRun(formats[k], id);
      x += a.u.buttonWidth(names[k], slim) + 8;
    }
    y += row.height + 2 * kAround;
  }
  a.u.crossed(wide);
}

}  // namespace

std::unique_ptr<Page> makeBench(App& a) { return std::make_unique<BenchPage>(a); }

}  // namespace app
