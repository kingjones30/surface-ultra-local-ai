#include "pattern.h"

#include <algorithm>
#include <stdexcept>

using std::string;
using std::string_view;

namespace {

using Set = std::bitset<256>;

constexpr size_t kMostSteps = 4000;             // of one pattern, with its repeats written out
constexpr size_t kLook = 100;                   // characters that looking ahead or behind may take
// Bits, 8 MB, for one search. What lies behind that in a text is not read.
constexpr size_t kMostMarks = size_t{1} << 26;

[[noreturn]] void bad(const char* why) { throw std::invalid_argument(why); }

bool isWord(char c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_';
}

Set range(int from, int to) {
  Set s;
  for (int c = from; c <= to; c++) s.set(static_cast<size_t>(c));
  return s;
}

Set one(char c) { return Set().set(static_cast<unsigned char>(c)); }

// \d, \w, \s and their opposites. False: the letter stands for something else.
bool classOf(char letter, Set& out) {
  switch (letter) {
    case 'd': case 'D': out = range('0', '9'); break;
    case 'w': case 'W': out = range('a', 'z') | range('A', 'Z') | range('0', '9') | one('_'); break;
    case 's': case 'S': out = range(9, 13) | one(' '); break;
    default: return false;
  }
  if (letter < 'a') out.flip();
  return true;
}

}  // namespace

// Reads a pattern once from left to right. Each part answers with its steps; jumps inside them count from their start.
struct Pattern::Reader {
  struct Part {
    std::vector<Step> steps;
    int least = 0, most = 0;  // how much text it takes; most < 0: no end
  };

  string_view text;
  size_t at = 0;
  bool anyCase = false;
  int depth = 0;
  Pattern& to;

  bool more() const { return at < text.size(); }
  bool next(char c) { return more() && text[at] == c && ++at; }
  bool next(string_view s) {
    if (!text.substr(at).starts_with(s)) return false;
    at += s.size();
    return true;
  }

  static void append(Part& to, const Part& more) {
    const int by = static_cast<int>(to.steps.size());
    for (Step s : more.steps) {
      if (s.op == Op::split || s.op == Op::jump || s.op == Op::look) s.a += by;
      if (s.op == Op::split) s.b += by;
      to.steps.push_back(s);
    }
    if (to.steps.size() > kMostSteps) bad("it is too long");
    to.least += more.least;
    to.most = to.most < 0 || more.most < 0 ? -1 : to.most + more.most;
  }

  Set eitherCase(Set set) const {
    for (size_t c = 'a'; anyCase && c <= 'z'; c++) {
      if (set[c] || set[c - 32]) set.set(c).set(c - 32);
    }
    return set;
  }

  Part takes(const Set& set) {
    const auto known = std::find(to.sets_.begin(), to.sets_.end(), set);
    const int which = static_cast<int>(known - to.sets_.begin());
    if (known == to.sets_.end()) to.sets_.push_back(set);
    return {{{Op::set, which}}, 1, 1};
  }

  char escaped() {
    if (!more()) bad("it ends with a backslash");
    const char c = text[at++];
    switch (c) {
      case 'n': return '\n';
      case 'r': return '\r';
      case 't': return '\t';
      case 'f': return '\f';
      case 'v': return '\v';
      case 'x': {
        int value = 0;
        for (int i = 0; i < 2; i++) {
          const char h = more() ? text[at++] : 'z';
          const size_t digit = string_view("0123456789abcdef").find(h >= 'A' && h <= 'F' ? static_cast<char>(h + 32)
              : h);
          if (digit == string_view::npos) bad("\\x needs two hexadecimal digits");
          value = value * 16 + static_cast<int>(digit);
        }
        return static_cast<char>(value);
      }
      default: break;
    }
    if (isWord(c)) bad("this letter means nothing after a backslash here");
    return c;
  }

  Part list() {  // after [
    const bool not_ = next('^');
    Set set;
    for (;;) {
      if (!more()) bad("[ has no ]");
      if (next(']')) break;
      Set several;
      if (text[at] == '\\' && at + 1 < text.size() && classOf(text[at + 1], several)) {
        at += 2;
        set |= several;
        continue;
      }
      const auto letter = [&] { return static_cast<unsigned char>(next('\\') ? next('b') ? '\b' : escaped()
          : text[at++]); };
      const unsigned char from = letter();
      unsigned char upTo = from;
      if (at + 1 < text.size() && text[at] == '-' && text[at + 1] != ']') {
        at++;
        upTo = letter();
      }
      if (upTo < from) bad("a range runs backwards");
      set |= range(from, upTo);
    }
    set = eitherCase(set);
    return takes(not_ ? ~set : set);
  }

  Part group() {  // after (
    if (++depth > 50) bad("it has too many groups inside each other");
    const bool ahead = next("?=") , notAhead = !ahead && next("?!");
    const bool behind = !ahead && !notAhead && next("?<="), notBehind = !ahead && !notAhead && !behind && next("?<!");
    const bool plain = !ahead && !notAhead && !behind && !notBehind && next("?:");
    const bool looks = ahead || notAhead || behind || notBehind;
    if (!looks && !plain && more() && text[at] == '?') bad("this kind of group is not known");
    const int number = looks || plain ? 0 : to.groups_++;
    Part inside = choice();
    if (!next(')')) bad("( has no )");
    depth--;
    if (plain) return inside;
    Part out;
    if (!looks) {
      append(out, {{{Op::open, number}}});
      append(out, inside);
      append(out, {{{Op::close, number}}});
      return out;
    }
    if (inside.most < 0 || inside.most > static_cast<int>(kLook)) bad("looking around needs a length with an end");
    int back = 0;
    if (behind || notBehind) {
      if (inside.least != inside.most) bad("looking behind needs a fixed length");
      back = inside.least;
    }
    out.steps.push_back({Op::look, static_cast<int>(inside.steps.size()) + 2, back, notAhead || notBehind});
    inside.steps.push_back({Op::done});
    append(out, inside);
    out.least = out.most = 0;
    return out;
  }

  Part atom() {
    const char c = text[at++];
    switch (c) {
      case '(': return group();
      case '[': return list();
      case '.': return takes(~(one('\n') | one('\r')));
      case '^': return {{{Op::begin}}};
      case '$': return {{{Op::end}}};
      case '*': case '+': case '?': bad("a repeat has nothing before it");
      case '\\': {
        if (next('b')) return {{{Op::word}}};
        if (next('B')) return {{{Op::notWord}}};
        Set set;
        if (more() && classOf(text[at], set)) {
          at++;
          return takes(set);
        }
        return takes(eitherCase(one(escaped())));
      }
      default: return takes(eitherCase(one(c)));
    }
  }

  int count() {
    int value = -1;
    while (more() && text[at] >= '0' && text[at] <= '9') {
      value = std::max(value, 0) * 10 + (text[at++] - '0');
      if (value > 1000) bad("it repeats too often");
    }
    return value;
  }

  // {2}, {2,} or {2,5}. Anything else is a plain brace.
  bool counts(int& least, int& most) {
    const size_t start = at;
    if (next('{')) {
      least = most = count();
      if (least >= 0 && next(',')) most = count();
      if (least >= 0 && next('}')) return true;
    }
    at = start;
    return false;
  }

  Part repeated(const Part& what) {
    int least = 0, most = -1;
    if (next('*')) {
    } else if (next('+')) {
      least = 1;
    } else if (next('?')) {
      most = 1;
    } else if (!counts(least, most)) {
      return what;
    }
    if (most >= 0 && most < least) bad("a repeat runs backwards");
    const bool few = next('?');  // as few as possible first
    const auto split = [few](int go, int leave) { return few ? Step{Op::split, leave, go}
        : Step{Op::split, go, leave}; };
    const int size = static_cast<int>(what.steps.size());
    Part out;
    for (int i = 0; i < least; i++) append(out, what);
    if (most < 0) {
      Part loop{{split(1, size + 2)}};
      append(loop, what);
      loop.steps.push_back({Op::jump, 0});
      loop.least = loop.most = 0;
      append(out, loop);
      if (what.most) out.most = -1;
    }
    for (int i = least; i < most; i++) {
      // Each one that is left out leaves out all that would follow.
      Part maybe{{split(1, (most - i) * (size + 1))}};
      append(maybe, what);
      maybe.least = 0;
      append(out, maybe);
    }
    return out;
  }

  Part sequence() {
    Part out;
    while (more() && text[at] != '|' && text[at] != ')') append(out, repeated(atom()));
    return out;
  }

  Part choice() {
    std::vector<Part> all{sequence()};
    while (next('|')) all.push_back(sequence());
    Part out = std::move(all.back());
    all.pop_back();
    for (; !all.empty(); all.pop_back()) {
      const Part& first = all.back();
      const int a = static_cast<int>(first.steps.size()), b = static_cast<int>(out.steps.size());
      Part both{{{Op::split, 1, a + 2}}};
      append(both, first);
      both.steps.push_back({Op::jump, a + b + 2});
      append(both, out);
      both.least = std::min(first.least, out.least);
      both.most = first.most < 0 || out.most < 0 ? -1 : std::max(first.most, out.most);
      out = std::move(both);
    }
    return out;
  }
};

Pattern::Pattern(string_view pattern) {
  Reader reader{pattern, 0, false, 0, *this};
  reader.anyCase = reader.next("(?i)");
  Reader::Part all = reader.choice();
  if (reader.more()) bad(") has no (");
  steps_ = std::move(all.steps);
  steps_.push_back({Op::done});
}

// One search. It tries the choices in their order and goes back to the last one that is still open. Where it has been
// with the same step at the same place before, it failed, so it is never there twice.
struct Pattern::Walk {
  struct Open {
    int step;            // below 0: put this group's edge back
    unsigned int value;  // where in the text
  };
  static constexpr unsigned int kNone = ~0u;

  const Pattern& p;
  string_view text;
  size_t base, room;  // the part of the text it can come to
  std::vector<bool> been = std::vector<bool>(p.steps_.size() * (room + 1));
  std::vector<unsigned int> edges = std::vector<unsigned int>(static_cast<size_t>(p.groups_) * 2, kNone);
  std::vector<Open> open;
  size_t end = 0;

  bool from(size_t start, size_t first, bool whole) {
    open.push_back({static_cast<int>(first), static_cast<unsigned int>(start)});
    while (!open.empty()) {
      const Open last = open.back();
      open.pop_back();
      if (last.step < 0) edges[static_cast<size_t>(-1 - last.step)] = last.value;
      else if (follow(static_cast<size_t>(last.step), last.value, whole)) return true;
    }
    return false;
  }

  bool follow(size_t step, size_t at, bool whole) {
    for (;;) {
      const size_t mark = step * (room + 1) + (at - base);
      if (been[mark]) return false;
      been[mark] = true;
      const Step& s = p.steps_[step++];
      const auto target = [](int to) { return static_cast<size_t>(to); };
      switch (s.op) {
        case Op::set:
          if (at == text.size() || !p.sets_[target(s.a)][static_cast<unsigned char>(text[at])]) return false;
          at++;
          break;
        case Op::split:
          open.push_back({s.b, static_cast<unsigned int>(at)});
          step = target(s.a);
          break;
        case Op::jump: step = target(s.a); break;
        case Op::open:
        case Op::close: {
          const int edge = s.a * 2 + (s.op == Op::close);
          open.push_back({-1 - edge, edges[target(edge)]});
          edges[target(edge)] = static_cast<unsigned int>(at);
          break;
        }
        case Op::begin:
          if (at) return false;
          break;
        case Op::end:
          if (at != text.size()) return false;
          break;
        case Op::word:
        case Op::notWord: {
          const bool edge = (at && isWord(text[at - 1])) != (at < text.size() && isWord(text[at]));
          if (edge != (s.op == Op::word)) return false;
          break;
        }
        case Op::look: {
          const size_t back = target(s.b);
          const bool there = back <= at && Walk{p, text, at - back, kLook}.from(at - back, step, false);
          if (there == s.not_) return false;
          step = target(s.a);
          break;
        }
        case Op::done:
          if (whole && at != text.size()) return false;
          end = at;
          return true;
      }
    }
  }
};

std::optional<Pattern::Match> Pattern::run(string_view text, size_t from, bool whole) const {
  text = text.substr(0, kMostMarks / steps_.size());
  if (from > text.size()) return {};
  Walk walk{*this, text, from, text.size() - from};
  for (size_t begin = from; begin <= text.size(); begin++) {
    if (walk.from(begin, 0, whole)) {
      Match m{begin, walk.end};
      for (size_t i = 0; i < walk.edges.size(); i += 2) {
        const size_t a = walk.edges[i], b = walk.edges[i + 1];
        m.groups.emplace_back(b == Walk::kNone || b < a ? string_view() : text.substr(a, b - a));
      }
      return m;
    }
    if (whole) break;
  }
  return {};
}

std::optional<Pattern::Match> Pattern::find(string_view text, size_t from) const { return run(text, from, false); }
std::optional<Pattern::Match> Pattern::whole(string_view text) const { return run(text, 0, true); }

string Pattern::replaceAll(string_view text, string_view with) const {
  string out;
  size_t at = 0;
  while (const auto m = find(text, at)) {
    out.append(text.substr(at, m->begin - at)).append(with);
    at = m->end;
    if (m->end > m->begin) continue;
    if (at == text.size()) return out;
    out += text[at++];
  }
  return out.append(text.substr(std::min(at, text.size())));
}
