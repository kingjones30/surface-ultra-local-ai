// The two charts the pages share. One layout function each feeds both the measured height and the drawing.
#include "chart.h"

#include <cmath>

namespace app::chart {
namespace {

using ui::Color;
using ui::Face;
using ui::Id;
using ui::Rect;
using ui::Role;
using ui::Type;
using ui::Ui;

constexpr float kPlot = 150;      // the plotting area is always this tall
constexpr float kLineTop = 24;    // room for the highest value above the plot
constexpr float kBarsTop = 26;    // room for the values written above the bars
constexpr float kLabels = 30;     // room for the names under the plot
constexpr float kLegendRow = 22;  // one wrapped row of the legend
constexpr float kPadL = 36;       // room for the axis on the left
constexpr float kPadR = 8;

const Type kAxis{11, 400, Face::body, 16};
const Type kLegend{13, 400, Face::body, 20};

struct Placed {
  float x = 0;
  float y = 0;  // the top of its legend row, relative to the legend's top
  size_t at = 0;
};

bool drawn(const Line& line) {
  for (const Point& p : line.points) {
    if (p.has) return true;
  }
  return false;
}

// Where each legend entry goes, wrapping like words, measured from the chart's left edge. Height and drawing share
// this, so they cannot disagree.
std::vector<Placed> legendPlaces(Ui& u, float w, const std::vector<std::string>& names) {
  std::vector<Placed> out;
  float rx = 0, ry = 0;
  for (size_t i = 0; i < names.size(); i++) {
    const float need = 12 + 6 + u.measure(names[i], kLegend);
    if (rx > 0 && rx + 16 + need > w) {
      rx = 0;
      ry += kLegendRow;
    }
    out.push_back({rx > 0 ? rx + 16 : 0, ry, i});
    rx = rx > 0 ? rx + 16 + need : need;
  }
  return out;
}

float legendHeight(Ui& u, float w, const std::vector<std::string>& names) {
  if (names.empty()) return 0;
  return legendPlaces(u, w, names).back().y + kLegendRow;
}

// The names under the chart. One line alone needs none: the heading above says what it is.
std::vector<std::string> lineNames(const std::vector<Line>& lines) {
  std::vector<std::string> names;
  if (lines.size() < 2) return names;
  for (const Line& line : lines) {
    if (drawn(line)) names.push_back(line.name);
  }
  return names;
}

}  // namespace

std::string pretty(double value) {
  if (!std::isfinite(value)) return "";
  if (value == std::floor(value) && std::fabs(value) < 9e15) return std::to_string(static_cast<long long>(value));
  const long long tenth = std::llround(value * 10);
  const long long mag = tenth < 0 ? -tenth : tenth;
  return (tenth < 0 ? "-" : "") + std::to_string(mag / 10) + "." + std::to_string(mag % 10);
}

Color colorOf(const Ui& u, size_t index) {
  const Theme& c = *u.t;
  const Color usual[] = {c.accent, c.info, c.ok}, contrast[] = {c.accent, c.text, c.off};
  return (c.contrast ? contrast : usual)[index % 3];
}

std::string sayLine(const std::vector<Line>& lines, const std::string& unit, const std::string& over) {
  std::string out;
  for (const Line& line : lines) {
    double newest = 0, least = 0, most = 0;
    bool any = false;
    for (const Point& p : line.points) {
      if (!p.has) continue;
      newest = p.value;
      if (!any) least = most = p.value;
      least = std::min(least, p.value);
      most = std::max(most, p.value);
      any = true;
    }
    if (!any) continue;
    if (!out.empty()) out += "; ";
    out += line.name + ": newest " + pretty(newest) + " " + unit + ", " + pretty(least) + " to " + pretty(most) +
           " " + unit;
  }
  if (!out.empty() && !over.empty()) out += ". " + over;
  return out;
}

std::string sayBars(const std::vector<Bar>& bars, const std::string& unit, const std::string& measuredWord,
                    const std::string& documentedWord) {
  std::string out;
  for (const Bar& bar : bars) {
    if (!bar.hasMeasured && !bar.hasDocumented) continue;
    if (!out.empty()) out += "; ";
    out += bar.name + ": " + measuredWord + " " +
           (bar.hasMeasured ? pretty(bar.measured) + " " + unit : "no reading") + ", " + documentedWord + " " +
           (bar.hasDocumented ? pretty(bar.documented) + " " + unit : "no reading");
  }
  return out;
}

float lineHeight(Ui& u, float w, const std::vector<Line>& lines) {
  return kLineTop + kPlot + 6 + 8 + legendHeight(u, w, lineNames(lines));
}

float barsHeight(Ui& u, float w, const std::string& measuredWord, const std::string& documentedWord) {
  return kBarsTop + kPlot + 1 + kLabels + 8 + legendHeight(u, w, {measuredWord, documentedWord});
}

void drawLine(Ui& u, Id id, float x, float y, float w, const std::vector<Line>& lines, const std::string& say,
    const std::string& unit, double full) {
  const float h = lineHeight(u, w, lines);
  const Theme& c = *u.t;
  u.touch(id, {x, y, w, h}, Role::text, say, false, {}, false);
  const std::vector<std::string> names = lineNames(lines);
  double least = 0, most = 0;
  bool any = false;
  for (const Line& line : lines) {
    for (const Point& p : line.points) {
      if (!p.has) continue;
      if (!any) least = most = p.at;
      least = std::min(least, p.at);
      most = std::max(most, p.at);
      any = true;
    }
  }
  double top = full;
  for (const Line& line : lines) {
    for (const Point& p : line.points) {
      if (p.has) top = std::max(top, p.value);
    }
  }
  const double spanX = most > least ? most - least : 1;
  const double spanY = top > 0 ? top : 1;
  const float px = x + kPadL, pw = w - kPadL - kPadR, py = y + kLineTop;
  const auto xOf = [&](double at) { return px + static_cast<float>((at - least) / spanX) * pw; };
  const auto yOf = [&](double v) { return py + kPlot - static_cast<float>(v / spanY) * kPlot; };
  u.line(px, py + kPlot, x + w - kPadR, py + kPlot, c.border);
  u.line(px, py - 8, px, py + kPlot, c.border);
  u.label(pretty(top) + " " + unit, px + 6, py - 19, kAxis, c.muted);
  size_t atLine = 0;
  for (const Line& line : lines) {
    if (!drawn(line)) continue;
    const Color color = colorOf(u, atLine++);
    bool pen = false;
    float lx = 0, ly = 0;
    for (const Point& p : line.points) {
      if (!p.has) {
        pen = false;
        continue;
      }
      const float cx = xOf(p.at), cy = yOf(p.value);
      if (pen) u.line(lx, ly, cx, cy, color, 2.4f);
      if (line.points.size() <= 40 || &p == &line.points.back()) u.fill({cx - 3.5f, cy - 3.5f, 7, 7}, color, 3.5f);
      lx = cx;
      ly = cy;
      pen = true;
    }
  }
  const std::vector<Placed> at = legendPlaces(u, w, names);
  const float ly = y + kLineTop + kPlot + 6 + 8;
  for (const Placed& p : at) {
    u.fill({x + p.x, ly + p.y + 5, 12, 12}, colorOf(u, p.at), 3);
    u.label(names[p.at], x + p.x + 18, ly + p.y + 1, kLegend, c.muted);
  }
}

void drawLive(Ui& u, Id id, Rect r, const Line& line, const std::string& say, const std::string& unit, double window,
    double full) {
  const Theme& c = *u.t;
  u.touch(id, r, Role::text, say, false, {}, false);
  const float left = r.x, right = r.r() - 5, top = r.y + 5, base = r.b() - 1;  // 5: half the mark at the newest one
  u.fill({r.x, base, r.w, 1}, c.border);
  double most = full, now = 0;
  for (const Point& p : line.points) {
    now = std::max(now, p.at);
    if (p.has) most = std::max(most, p.value * (full > 0 ? 1 : 1.15));  // air above, when nothing says how high it goes
  }
  const auto place = [&](const Point& p) {
    return D2D1::Point2F(right - static_cast<float>((now - p.at) / window) * (right - left),
        base - static_cast<float>(most > 0 ? p.value / most : 0) * (base - top));
  };
  std::vector<D2D1_POINT_2F> run;
  const Point* last = nullptr;
  const Point* under = nullptr;
  const bool pointed = u.hot(id) && u.mx >= r.x && u.mx <= r.r();
  for (const Point& p : line.points) {
    if (!p.has) {   // nothing was read there: the line breaks
      u.curve(run, base, c.accent);
      run.clear();
      continue;
    }
    run.push_back(place(p));
    last = &p;
    if (pointed && (!under || std::fabs(place(p).x - u.mx) < std::fabs(place(*under).x - u.mx))) under = &p;
  }
  u.curve(run, base, c.accent);
  const auto mark = [&](const Point& p) {
    const D2D1_POINT_2F at = place(p);
    u.fill({at.x - 6, at.y - 6, 12, 12}, c.surface, 6);
    u.fill({at.x - 4, at.y - 4, 8, 8}, c.accent, 4);
  };
  if (!under) {
    if (last) mark(*last);
    return;
  }
  const float at = place(*under).x;
  u.fill({at, r.y, 1, r.h}, c.borderStrong);
  mark(*under);
  const std::string value = pretty(under->value) + " " + unit;
  const float wide = u.measure(value, kLegend) + 16;
  const float x = at + 10 + wide > r.r() ? at - 10 - wide : at + 10;
  u.fill({x, r.y, wide, 26}, c.surface2, 7);
  u.border({x, r.y, wide, 26}, c.borderStrong, 7);
  u.label(value, x + 8, r.y + 3, kLegend, c.text);
}

void drawBars(Ui& u, Id id, float x, float y, float w, const std::vector<Bar>& bars, const std::string& say,
              const std::string& measuredWord, const std::string& documentedWord) {
  const float h = barsHeight(u, w, measuredWord, documentedWord);
  const Theme& c = *u.t;
  u.touch(id, {x, y, w, h}, Role::text, say, false, {}, false);
  if (bars.empty()) return;
  double top = 0;
  for (const Bar& bar : bars) {
    if (bar.hasMeasured) top = std::max(top, bar.measured);
    if (bar.hasDocumented) top = std::max(top, bar.documented);
  }
  const double span = top > 0 ? top : 1;
  const float group = (w - 16) / static_cast<float>(bars.size());
  const float wide = std::max(4.f, std::min(28.f, (group - 12) / 2));
  const float base = y + kBarsTop + kPlot;
  for (size_t i = 0; i < bars.size(); i++) {
    const float gx = x + 8 + group * static_cast<float>(i);
    const Bar& bar = bars[i];
    if (bar.hasMeasured) {
      const float bh = static_cast<float>(bar.measured / span) * kPlot;
      u.fill({gx, base - bh, wide, std::max(bh, 0.f)}, c.accent, std::min(6.f, wide / 2));
      const std::string v = pretty(bar.measured);
      u.label(v, gx + (wide - u.measure(v, kAxis)) / 2, base - bh - 18, kAxis, c.text2);
    }
    if (bar.hasDocumented) {
      const float bx = gx + wide + 8, bh = static_cast<float>(bar.documented / span) * kPlot;
      u.fill({bx, base - bh, wide, std::max(bh, 0.f)}, colorOf(u, 1), std::min(6.f, wide / 2));
      const std::string v = pretty(bar.documented);
      u.label(v, bx + (wide - u.measure(v, kAxis)) / 2, base - bh - 18, kAxis, c.muted);
    }
    u.label(bar.name, gx, base + 9, kAxis, c.muted, group - 4);
  }
  u.line(x + 8, base, x + w - 8, base, c.border);
  const std::vector<std::string> names = {measuredWord, documentedWord};
  const std::vector<Placed> at = legendPlaces(u, w, names);
  const float ly = base + 1 + kLabels + 8;
  for (const Placed& p : at) {
    u.fill({x + p.x, ly + p.y + 5, 12, 12}, colorOf(u, p.at), 3);
    u.label(names[p.at], x + p.x + 18, ly + p.y + 1, kLegend, c.muted);
  }
}

}  // namespace app::chart
