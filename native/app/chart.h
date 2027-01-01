// One small chart file for the pages with numbers over time or side by side. Both charts are drawn with ui::Canvas,
// so the height they report and the height they draw share one layout. Colours come only from the theme in use, which
// already follows light, dark and Windows' contrast theme. A missing reading breaks the line; nothing is filled in.
#pragma once
#include <string>
#include <vector>

#include "ui.h"

namespace app::chart {

// One reading. has=false: nothing was recorded there, so the line breaks instead of joining across.
struct Point {
  double at = 0;
  double value = 0;
  bool has = false;
};
struct Line {
  std::string name;
  std::vector<Point> points;
};
struct Bar {
  std::string name;
  double measured = 0;
  bool hasMeasured = false;
  double documented = 0;
  bool hasDocumented = false;
};

// Whole numbers without a decimal point, others with one.
std::string pretty(double value);
// Says the chart in words: the newest value and the range of each line. Empty when no line has a point.
std::string sayLine(const std::vector<Line>& lines, const std::string& unit, const std::string& over);
std::string sayBars(const std::vector<Bar>& bars, const std::string& unit, const std::string& measuredWord,
                    const std::string& documentedWord);
// How tall the chart draws at this width. drawLine/drawBars use the same geometry, so both stay equal.
float lineHeight(ui::Ui& u, float w, const std::vector<Line>& lines);
float barsHeight(ui::Ui& u, float w, const std::string& measuredWord, const std::string& documentedWord);
// full: the value at the top of the chart; 0: the highest reading.
void drawLine(ui::Ui& u, ui::Id id, float x, float y, float w, const std::vector<Line>& lines,
    const std::string& say, const std::string& unit, double full = 0);
// Readings as they come: the newest at the right edge, window milliseconds from edge to edge, so a page that was just
// opened shows a short line and not a stretched one. Under the pointer it says the reading there.
void drawLive(ui::Ui& u, ui::Id id, ui::Rect r, const Line& line, const std::string& say, const std::string& unit,
    double window, double full = 0);
void drawBars(ui::Ui& u, ui::Id id, float x, float y, float w, const std::vector<Bar>& bars, const std::string& say,
              const std::string& measuredWord, const std::string& documentedWord);

}  // namespace app::chart
