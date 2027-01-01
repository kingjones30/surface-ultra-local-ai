// Monitor: live readings from this PC, asked again every two seconds while the page is open and the window is visible.
// The history keeps five minutes of samples, and the line breaks where a reading missed.
#include <cmath>

#include "app.h"
#include "chart.h"
#include "doctor_rules.h"
#include "flow.h"

using std::string;
using std::vector;

namespace app {
namespace {

namespace text = copy::monitor;
using ui::Flow;
using ui::Tone;

constexpr double kWindowMs = 5 * 60 * 1000;
constexpr ULONGLONG kEveryMs = 2000;

struct Sample {
  double at = 0;  // milliseconds, from the core's answer
  double utilization = kNone, memoryUsedMiB = kNone, temperatureC = kNone, powerW = kNone;
};

string grouped(double value) {   // whole MiB numbers with thousands separators
  const string plain = chart::pretty(value);
  const size_t dot = plain.find('.');
  string digits = dot == string::npos ? plain : plain.substr(0, dot);
  const string tail = dot == string::npos ? "" : plain.substr(dot);
  const bool neg = !digits.empty() && digits[0] == '-';
  if (neg) digits.erase(0, 1);
  for (int i = static_cast<int>(digits.size()) - 3; i > 0; i -= 3) digits.insert(i, ",");
  return (neg ? "-" : "") + digits + tail;
}

class MonitorPage : public Page {
 public:
  using Page::Page;
  void open() override;
  void close() override;
  void tick() override;
  float draw(float x, float y, float w) override;

 private:
  void ask();
  void trim(double now);
  chart::Line series(const char* name, double Sample::* field) const;
  void big(Flow& c, const string& value, const string& unit);
  void missing(Flow& c, const string& reason);
  void spark(Flow& c, const char* id, const chart::Line& line, const string& unit, double full = 0);
  void routerCell(Flow& c);
  void servicesCell(Flow& c);
  void diskCell(Flow& c, const char* bytesKey, const char* reasonKey);
  string reason() const;

  Json sample_;
  vector<Sample> history_;
  bool asking_ = false, open_ = false;
  ULONGLONG lastAsk_ = 0;
  string problem_;
};

void MonitorPage::open() {
  open_ = true;
  if (!history_.empty()) trim(history_.back().at);
  lastAsk_ = 0;
}

void MonitorPage::close() { open_ = false; }

void MonitorPage::trim(double now) {
  vector<Sample> kept;
  for (const Sample& s : history_) {
    if (std::isfinite(s.at) && s.at <= now && now - s.at <= kWindowMs) kept.push_back(s);
  }
  history_.swap(kept);
}

void MonitorPage::ask() {
  asking_ = true;
  a.s.core->call("monitor:sample", {}, [this](const Json& v, const string& error) {
    asking_ = false;  // cleared on failure too, or nothing would ever ask again
    problem_ = error;
    if (error.empty()) {
      sample_ = v;
      const double at = v["at"].number(0);
      if (at > 0) {
        const Json& gpu = v["gpu"];
        history_.push_back({at, gpu["utilization"].number(kNone), gpu["memoryUsedMiB"].number(kNone),
                            gpu["temperatureC"].number(kNone), gpu["powerW"].number(kNone)});
        trim(at);
      }
    }
    a.u.again();
  });
}

void MonitorPage::tick() {
  if (!open_ || asking_) return;  // one question at a time; the next starts after the last came back
  const ULONGLONG now = GetTickCount64();
  if (lastAsk_ != 0 && now - lastAsk_ < kEveryMs) return;
  lastAsk_ = now;
  ask();
}

chart::Line MonitorPage::series(const char* name, double Sample::* field) const {
  chart::Line line;
  line.name = name;
  for (const Sample& s : history_) {
    const double value = s.*field;
    line.points.push_back({s.at, value, std::isfinite(value)});
  }
  return line;
}

void MonitorPage::big(Flow& c, const string& value, const string& unit) {
  c.figure(value, unit);
  c.gap(0);
}

void MonitorPage::missing(Flow& c, const string& reason) {
  c.figure("—");
  if (!reason.empty()) c.text(reason);
}

void MonitorPage::spark(Flow& c, const char* id, const chart::Line& line, const string& unit, double full) {
  double highest = kNone;
  for (const chart::Point& p : line.points) {
    if (p.has && !(p.value <= highest)) highest = p.value;
  }
  const ui::Rect r = c.place(c.w, full == 100 ? 110.f : 64.f);
  chart::drawLive(a.u, hash(id), r, line, chart::sayLine({line}, unit, text::window), unit, kWindowMs, full);
  if (!std::isfinite(highest)) return c.words(text::noReadings, {.size = 12.5f});
  const string high = "Highest " + (unit == "MiB" ? grouped(highest) : chart::pretty(highest)) + " " + unit;
  c.words(text::window, {.size = 12.5f});
  c.right(a.u.measure(high, {12.5f, 400, ui::Face::body, 19}));
  c.words(high, {.size = 12.5f});
}

void MonitorPage::routerCell(Flow& c) {
  c.heading(text::router);
  const Json& router = sample_["router"];
  if (!router["reachable"].boolean()) {
    const string why = router["error"].string();
    c.text(why.empty() ? text::stopped : why);
    return;
  }
  c.words(text::running, {.tone = Tone::ok, .weight = 600});
  const Json& loaded = router["loaded"];
  const Json& loading = router["loading"];
  string line = text::idle;
  if (!loaded.items().empty()) {
    const string id = loaded.items()[0]["id"].string();
    line = loaded.items()[0]["state"].string() == "sleeping" ? text::asleep(id) : text::loaded(id);
  } else if (loading) {
    const string id = loading["id"].string(), stage = loading["stage"].string();
    line = stage.empty() ? text::loading(id) : text::loadingStage(id, stage);
  }
  c.text(line, {.tone = Tone::plain, .weight = 600});
  if (loading) {
    if (std::isfinite(loading["percent"].number(kNone))) {
      c.progress(loading["percent"].number(0), line, "");
    } else {
      c.text("The router has not reported a load percent yet.");
    }
  }
  if (std::isfinite(router["memoryBytes"].number(kNone))) {
    c.text(core::doctor_rules::formatBytes(router["memoryBytes"].number(0)));
  } else {
    const string why = router["memoryReason"].string();
    c.text(why.empty() ? "Process memory is unavailable." : why);
  }
}

void MonitorPage::servicesCell(Flow& c) {
  c.heading(text::services);
  const Json& services = sample_["services"];
  if (!services["running"].boolean()) {
    const string why = services["error"].string();
    c.text(why.empty() ? text::stopped : why);
    return;
  }
  c.words(text::running, {.tone = Tone::ok, .weight = 600});
  if (services["npuReady"].is(Json::Bool)) {
    if (services["npuReady"].boolean()) {
      c.text(text::npuReady, {.tone = Tone::plain, .weight = 600});
    } else {
      const string why = services["npuError"].string();
      c.text(string(text::npuNotReady) + (why.empty() ? "" : " " + why), {.tone = Tone::plain, .weight = 600});
    }
  } else {
    c.text(text::npuUnknown, {.tone = Tone::plain, .weight = 600});
  }
  const Json& loaded = services["loaded"];
  if (loaded.items().empty()) {
    c.text(text::noneLoaded);
  } else {
    for (const Json& name : loaded.items()) c.text(name.string());
  }
}

void MonitorPage::diskCell(Flow& c, const char* bytesKey, const char* reasonKey) {
  const Json& disk = sample_["disk"];
  const double bytes = disk[bytesKey].number(kNone);
  if (!std::isfinite(bytes)) {
    const string why = disk[reasonKey].string();
    missing(c, why.empty() ? reason() : why);
  } else {
    c.amount(core::doctor_rules::formatBytes(bytes));
    c.gap(0);
  }
}

string MonitorPage::reason() const { return problem_.empty() ? string(text::waiting) : problem_; }

float MonitorPage::draw(float x, float y, float w) {
  a.header(y, x, w, text::eyebrow, text::title, text::desc);
  Flow f(a.u, x, y, w);
  if (!problem_.empty()) f.notice(Tone::warn, Icon::info, problem_);
  const bool loading = !sample_ && problem_.empty();
  const Json& gpu = sample_ ? sample_["gpu"] : Json();
  const auto missingReason = [&](const char* fallback, const char* key) {
    if (!sample_) return string(reason());
    const string specific = gpu["notes"][key].string();
    if (!specific.empty()) return specific;
    const string unavailable = gpu["unavailable"].string();
    return unavailable.empty() ? string(fallback) : unavailable;
  };
  const auto number = [&](const char* key) {
    if (!sample_) return string();
    return chart::pretty(gpu[key].number(kNone));
  };
  f.card(hash("mon-util"), [&](Flow& c) {
    c.heading(text::utilization);
    const string util = number("utilization");
    if (loading) {
      c.spinner();
      c.text(text::waiting);
    } else if (util.empty()) {
      missing(c, missingReason("", "utilization"));
    } else {
      big(c, util, "%");
      if (!gpu["name"].string().empty()) c.text(gpu["name"].string(), {.tone = Tone::plain, .weight = 600});
    }
    if (!loading) spark(c, "mon-util", series(text::utilization, &Sample::utilization), "%", 100);
  });
  const auto memory = [&](Flow& c) {
    c.heading(text::memory);
    const double used = gpu ? gpu["memoryUsedMiB"].number(kNone) : kNone;
    const double total = gpu ? gpu["memoryTotalMiB"].number(kNone) : kNone;
    if (loading) {
      c.spinner();
      c.text(text::waiting);
    } else if (!std::isfinite(used) && !std::isfinite(total)) {
      missing(c, missingReason("", "memory"));
    } else {
      const string all = std::isfinite(total) ? grouped(total) : "—";
      c.figure(std::isfinite(used) ? grouped(used) : "—", string(text::memoryOf) + " " + all + " MiB");
      c.gap(0);
      const string memNote = gpu["notes"]["memory"].string();
      if ((!std::isfinite(used) || !std::isfinite(total)) && !memNote.empty()) c.text(memNote);
    }
    if (!loading) {
      spark(c, "mon-mem", series(text::memory, &Sample::memoryUsedMiB), "MiB",
          gpu["memoryTotalMiB"].number(0));
    }
  };
  const auto temperature = [&](Flow& c) {
    c.heading(text::temperature);
    const string temp = number("temperatureC");
    if (loading) {
      c.spinner();
      c.text(text::waiting);
    } else if (temp.empty()) {
      missing(c, missingReason("", "temperature"));
    } else {
      big(c, temp, "°C");
    }
    if (!loading) spark(c, "mon-temp", series(text::temperature, &Sample::temperatureC), "°C");
  };
  const auto power = [&](Flow& c) {
    c.heading(text::power);
    const string power = number("powerW");
    if (loading) {
      c.spinner();
      c.text(text::waiting);
    } else if (power.empty()) {
      missing(c, missingReason("", "power"));
    } else {
      big(c, power, "W");
    }
    if (!loading) spark(c, "mon-power", series(text::power, &Sample::powerW), "W");
  };
  const auto router = [&](Flow& c) {
    if (loading || !sample_) {
      c.heading(text::router);
      if (loading) {
        c.spinner();
        c.text(text::waiting);
      } else {
        missing(c, reason());
      }
    } else {
      routerCell(c);
    }
  };
  const auto services = [&](Flow& c) {
    if (loading || !sample_) {
      c.heading(text::services);
      if (loading) {
        c.spinner();
        c.text(text::waiting);
      } else {
        missing(c, reason());
      }
    } else {
      servicesCell(c);
    }
  };
  const auto space = [&](Flow& c) {
    c.heading(text::free);
    if (loading || !sample_) {
      if (loading) {
        c.spinner();
        c.text(text::waiting);
      } else {
        missing(c, reason());
      }
    } else {
      diskCell(c, "freeBytes", "freeReason");
    }
  };
  f.grid(hash("mon-gpu"), 3, [&](int i, Flow& c) { i == 0 ? memory(c) : i == 1 ? temperature(c) : power(c); });
  f.grid(hash("mon-rest"), 3, [&](int i, Flow& c) { i == 0 ? router(c) : i == 1 ? services(c) : space(c); });
  f.card(hash("mon-folder"), [&](Flow& c) {
    c.heading(text::folder);
    if (loading || !sample_) {
      if (loading) {
        c.spinner();
        c.text(text::waiting);
      } else {
        missing(c, reason());
      }
    } else {
      diskCell(c, "folderBytes", "folderReason");
    }
  });
  return f.bottom();
}

}  // namespace

std::unique_ptr<Page> makeMonitor(App& a) { return std::make_unique<MonitorPage>(a); }

}  // namespace app
