#include "lines.h"

#include <algorithm>
#include <cmath>
#include <utility>

#include "names.h"

namespace pdf {

using std::string;
using std::string_view;

namespace {

// A gap wider than this part of the letters' size stands for a space. Letters are moved together or apart by less than
// a tenth; the narrowest spaces between words are about a fifth.
constexpr double kSpace = 0.16;

double dot(Point a, Point b) { return a.x * b.x + a.y * b.y; }
Point minus(Point a, Point b) { return {a.x - b.x, a.y - b.y}; }
// From the end of one letter to the start of the next, in units of their size.
double gapBetween(const Glyph& a, const Glyph& b) {
  return dot(minus(b.from, a.to), b.along) / ((a.em + b.em) / 2);
}
// The same where the next one may stand on either side.
double gapAnyWay(const Glyph& a, const Glyph& b) { return std::max(gapBetween(a, b), gapBetween(b, a)); }

char32_t letterFrom(string_view text, size_t& at) {
  const auto first = static_cast<unsigned char>(text[at]);
  const size_t size = first < 0x80 ? 1 : first < 0xE0 ? 2 : first < 0xF0 ? 3 : 4;
  char32_t c = size == 1 ? first : first & (0x7F >> size);
  for (size_t k = 1; k < size && at + k < text.size(); k++) c = c << 6 | (text[at + k] & 0x3F);
  at = std::min(at + size, text.size());
  return c;
}
char32_t firstLetter(string_view text) {
  size_t at = 0;
  return text.empty() ? 0 : letterFrom(text, at);
}
char32_t lastLetter(string_view text) {
  size_t at = text.size();
  while (at > 0 && (text[--at] & 0xC0) == 0x80) {}
  return firstLetter(text.substr(at));
}

bool in(char32_t c, char32_t from, char32_t to) { return c >= from && c <= to; }
bool fromRight(char32_t c) { return in(c, 0x590, 0x8FF) || in(c, 0xFB1D, 0xFDFF) || in(c, 0xFE70, 0xFEFE); }
bool withoutSpaces(char32_t c) { return in(c, 0x2E80, 0xD7FF) || in(c, 0xF900, 0xFAFF) || in(c, 0xFF00, 0xFFEF); }
bool isMark(char32_t c) {  // drawn on the letter before it
  return in(c, 0x300, 0x36F) || in(c, 0x591, 0x5C7) || in(c, 0x610, 0x61A) || in(c, 0x64B, 0x65F) || c == 0x670;
}
bool isLower(char32_t c) {
  return in(c, 'a', 'z') || (in(c, 0xDF, 0xFF) && c != 0xF7) || (in(c, 0x100, 0x17F) && (c & 1)) || in(c, 0x3AC, 0x3CE)
      || in(c, 0x430, 0x45F);
}
bool isLetter(char32_t c) { return in(c, 'A', 'Z') || isLower(c) || (c >= 0xC0 && c < 0x2000 && c != 0xD7); }
bool isDigit(char32_t c) { return in(c, '0', '9') || in(c, 0x660, 0x669) || in(c, 0x6F0, 0x6F9); }

// Some fonts draw a letter and its accent one over the other; together they are one letter.
string withAccent(char32_t letter, char32_t accent) {
  constexpr struct {
    char32_t drawn, joining;
    const char* name;
  } accents[] = {{0x60, 0x300, "grave"}, {0xB4, 0x301, "acute"}, {0x2C6, 0x302, "circumflex"}, {0x2DC, 0x303, "tilde"},
      {0xA8, 0x308, "dieresis"}, {0x2DA, 0x30A, "ring"}, {0x2C7, 0x30C, "caron"}, {0xAF, 0x304, "macron"},
      {0x2D8, 0x306, "breve"}, {0x2DB, 0x328, "ogonek"}, {0xB8, 0x327, "cedilla"}, {0x2D9, 0x307, "dotaccent"},
      {0x2DD, 0x30B, "hungarumlaut"}};
  if (letter == 0x131) letter = 'i';
  string out;
  if (!in(letter, 'A', 'Z') && !in(letter, 'a', 'z')) return out;
  for (const auto& a : accents) {
    if (a.drawn == accent || a.joining == accent) append(out, letterNamed(static_cast<char>(letter) + string(a.name)));
  }
  return out;
}

// How far apart the letters of a line stand that is set wide on purpose; 0: it isn't.
double letterSpacing(const std::vector<Glyph>& line) {
  std::vector<double> gaps;
  for (size_t k = 1; k < line.size(); k++) {
    if (isLetter(lastLetter(line[k - 1].text)) && isLetter(firstLetter(line[k].text))) {
      gaps.push_back(gapBetween(line[k - 1], line[k]));
    }
  }
  if (gaps.size() < 6) return 0;
  std::nth_element(gaps.begin(), gaps.begin() + static_cast<ptrdiff_t>(gaps.size() / 2), gaps.end());
  const double usual = gaps[gaps.size() / 2];
  const auto same = std::count_if(gaps.begin(), gaps.end(), [&](double g) { return std::abs(g - usual) < 0.06; });
  return usual > 0.1 && usual < 0.8 && same * 10 >= static_cast<ptrdiff_t>(gaps.size()) * 7 ? usual : 0;
}

// From the order on the page to the order of reading, for a line with Hebrew or Arabic letters.
void turnAround(std::vector<string>& cells) {
  enum class Way { none, right, left };
  std::vector<Way> ways;
  ptrdiff_t lean = 0;
  for (const string& cell : cells) {
    const char32_t c = firstLetter(cell);
    const bool other = isLetter(c) || isDigit(c) || withoutSpaces(c);
    ways.push_back(fromRight(c) && !isDigit(c) ? Way::left : other ? Way::right : Way::none);
    if (!isDigit(c)) lean += ways.back() == Way::left ? 1 : ways.back() == Way::right ? -1 : 0;
  }
  const Way whole = lean > 0 ? Way::left : Way::right;
  for (size_t k = 0; k < ways.size(); k++) {  // what stands between two parts of one way goes with them
    if (ways[k] != Way::none) continue;
    size_t end = k;
    while (end < ways.size() && ways[end] == Way::none) end++;
    const Way before = k ? ways[k - 1] : whole, after = end < ways.size() ? ways[end] : whole;
    std::fill(ways.begin() + static_cast<ptrdiff_t>(k), ways.begin() + static_cast<ptrdiff_t>(end),
        before == after ? before : whole);
  }
  const auto turn = [&](size_t from, size_t end) {
    std::reverse(cells.begin() + static_cast<ptrdiff_t>(from), cells.begin() + static_cast<ptrdiff_t>(end));
  };
  if (whole == Way::left) turn(0, cells.size());
  if (whole == Way::left) std::reverse(ways.begin(), ways.end());
  for (size_t k = 0; k < ways.size();) {
    size_t end = k;
    while (end < ways.size() && ways[end] == ways[k]) end++;
    if (ways[k] != whole) turn(k, end);
    k = end;
  }
}

// Some programs write a line with Hebrew or Arabic letters the way it is read, others the way it stands on the page.
bool writtenAsRead(const std::vector<Glyph>& line) {
  ptrdiff_t lean = 0;
  for (size_t k = 1; k < line.size(); k++) {
    if (!fromRight(firstLetter(line[k].text)) || !fromRight(firstLetter(line[k - 1].text))) continue;
    lean += dot(minus(line[k].from, line[k - 1].from), line[k].along) < 0 ? 1 : -1;
  }
  return lean > 0;
}

}  // namespace

bool Lines::onLine(const Glyph& g) const {
  if (dot(g.along, base_.along) < 0.97) return false;
  const double across = std::abs(dot(minus(g.from, base_.from), base_.up));
  if (across > 0.5 * std::max(g.height, base_.height)) return false;
  const Glyph& last = line_.back();
  if (right_ || fromRight(firstLetter(g.text))) return true;
  return dot(minus(g.from, last.to), g.along) > -std::max(g.em, last.em);
}

void Lines::add(Glyph g) {
  if (g.text.empty()) {
    const bool beside = !line_.empty() && onLine(g) && gapBetween(line_.back(), g) < kSpace;
    if (beside && dot(minus(g.to, line_.back().to), g.along) > 0) line_.back().to = g.to;
    return;
  }
  if (!line_.empty() && !onLine(g)) close();
  if (!line_.empty()) {
    Glyph& last = line_.back();
    const char32_t now = firstLetter(g.text), before = lastLetter(last.text);
    if (isMark(now)) {
      const string one = last.text.size() <= 2 ? withAccent(before, now) : string();
      if (one.empty()) {
        last.text += g.text;
      } else {
        last.text = one;
      }
      return;
    }
    if (gapBetween(last, g) < -0.25) {
      string one = withAccent(now, before);
      if (one.empty()) one = withAccent(before, now);
      if (!one.empty()) {
        if (dot(minus(g.to, last.to), g.along) > 0) last.to = g.to;
        last.text = one;
        return;
      }
    }
  }
  if (line_.empty() || g.height > base_.height * 1.1) base_ = g;
  right_ = right_ || fromRight(firstLetter(g.text));
  line_.push_back(std::move(g));
}

void Lines::close() {
  std::vector<Glyph> line = std::move(line_);
  line_.clear();
  const bool right = std::exchange(right_, false);
  if (line.empty()) return;
  const bool turned = right && !writtenAsRead(line);
  if (turned) {
    const Point along = line.front().along;
    std::stable_sort(line.begin(), line.end(), [along](const Glyph& a, const Glyph& b) {
      return dot(a.from, along) < dot(b.from, along);
    });
  }
  const double spacing = letterSpacing(line);
  std::vector<string> cells;
  for (size_t k = 0; k < line.size(); k++) {
    if (k > 0) {
      const bool dense = withoutSpaces(lastLetter(line[k - 1].text)) && withoutSpaces(firstLetter(line[k].text));
      const double gap = right && !turned ? gapAnyWay(line[k - 1], line[k]) : gapBetween(line[k - 1], line[k]);
      if (gap > spacing + (dense ? 0.6 : kSpace)) cells.emplace_back(" ");
    }
    cells.push_back(line[k].text);
  }
  if (turned) turnAround(cells);
  Line done;
  done.first = base_;
  done.first.from = line.front().from;
  for (const string& cell : cells) {
    for (size_t at = 0; at < cell.size();) {
      const char32_t c = letterFrom(cell, at);
      if (c != ' ') done.cut = c == 0xAD;  // a hyphen that is only there because the line ends
      if (c == 0xAD || (c == ' ' && (done.text.empty() || done.text.back() == ' '))) continue;
      append(done.text, c);
    }
  }
  if (!done.text.empty() && done.text.back() == ' ') done.text.pop_back();
  if (!done.text.empty()) lines_.push_back(std::move(done));
}

double Lines::usualStep() const {
  std::vector<double> steps;
  for (size_t k = 1; k < lines_.size(); k++) {
    const Glyph &a = lines_[k - 1].first, &b = lines_[k].first;
    const double step = dot(minus(a.from, b.from), a.up);
    if (step > 0 && step < 4 * b.height) steps.push_back(step);
  }
  if (steps.empty()) return 0;
  std::nth_element(steps.begin(), steps.begin() + static_cast<ptrdiff_t>(steps.size() / 2), steps.end());
  return steps[steps.size() / 2];
}

bool Lines::startsParagraph(size_t at, double usualStep) const {
  const Glyph &last = lines_[at - 1].first, &now = lines_[at].first;
  if (dot(last.along, now.along) < 0.97) return true;
  const double step = dot(minus(last.from, now.from), last.up);
  if (step <= 0 || step > 6 * now.height) {  // another column or place: the sentence may go on there
    return string_view(".!?:;").find(lines_[at - 1].text.back()) != string_view::npos;
  }
  if (step > 1.4 * usualStep && step > 1.3 * now.height) return true;
  const auto inset = [&](const Glyph& g) { return dot(minus(g.from, last.from), last.along) / now.em; };
  return inset(now) > 0.8 && inset(now) < 5 && at + 1 < lines_.size() && std::abs(inset(lines_[at + 1].first)) < 0.3;
}

string Lines::text() {
  close();
  const double step = usualStep();
  string out;
  for (size_t k = 0; k < lines_.size(); k++) {
    const string& now = lines_[k].text;
    if (k > 0 && isLower(firstLetter(now))) {
      const string& last = lines_[k - 1].text;
      const string_view before = string_view(last).substr(0, last.size() - 1);
      const bool hyphen = !before.empty() && last.back() == '-' && isLetter(lastLetter(before));
      if (lines_[k - 1].cut || hyphen) {
        // "state-of-" keeps its hyphen, "impor-" loses it.
        const size_t word = last.rfind(' ') == string::npos ? 0 : last.rfind(' ') + 1;
        if (hyphen && last.find('-', word) == last.size() - 1) out.pop_back();
        out += now;
        continue;
      }
    }
    if (k > 0) out += startsParagraph(k, step) ? "\n\n" : "\n";
    out += now;
  }
  return out;
}

}  // namespace pdf
