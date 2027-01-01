// Text patterns: known answers, a comparison with the library's own patterns on thousands of random ones, and patterns
// that take other matchers for ever.
#include "pattern.h"

#include <array>
#include <random>
#include <regex>
#include <stdexcept>

#include "test.h"

using std::string;
using test::check;

namespace {

string found(const char* pattern, const string& text) {
  const auto m = Pattern(pattern).find(text);
  return m ? std::to_string(m->begin) + ":" + text.substr(m->begin, m->end - m->begin) : "nothing";
}

string wrong(const string& pattern) {
  try {
    Pattern made(pattern);
    return {};
  } catch (const std::invalid_argument& e) {
    return e.what();
  }
}

// A pattern that both sides understand the same way: what can take nothing is not repeated (see pattern.h).
struct Made {
  string text;
  bool empty = true;  // it can take nothing
};
Made anyPattern(std::mt19937& dice, int depth) {
  const auto roll = [&](int n) { return static_cast<int>(dice() % static_cast<unsigned>(n)); };
  Made out;
  for (int i = roll(3) + 1; i > 0; i--) {
    bool empty = false;
    switch (roll(depth > 0 ? 9 : 6)) {
      case 0: case 1: out.text += "a"; break;
      case 2: out.text += "b"; break;
      case 3: out.text += "[ab]"; break;
      case 4: out.text += "[^a]"; break;
      case 5: out.text += "\\b"; continue;
      case 6: {
        const Made one = anyPattern(dice, depth - 1), two = anyPattern(dice, depth - 1);
        out.text += "(?:" + one.text + "|" + two.text + ")";
        empty = one.empty || two.empty;
        break;
      }
      case 7: {
        const Made one = anyPattern(dice, depth - 1);
        out.text += "(" + one.text + ")";
        empty = one.empty;
        break;
      }
      default: out.text += (roll(2) ? "(?=" : "(?!") + anyPattern(dice, 0).text + ")"; continue;
    }
    if (!empty) {
      const int times = roll(11);
      out.text += std::array{"", "", "", "{2}", "{1,2}", "+", "+?", "?", "*", "*?", "??"}[static_cast<size_t>(times)];
      empty = times > 6;
    }
    out.empty = out.empty && empty;
  }
  return out;
}

}  // namespace

void patterns() {
  const std::pair<const char*, std::pair<const char*, const char*>> known[] = {
      {"\\b3901\\b", {"It is 3901.", "6:3901"}}, {"\\b3901\\b", {"13901", "nothing"}},
      {"(?i)\\bparis\\b", {"The capital is PARIS", "15:PARIS"}},
      {"(?<!\\d)(?:155|2:35)(?!\\d)", {"1155 or 2:351 or 155", "17:155"}},
      {"(?<=a)b", {"b ab", "3:b"}}, {"a.c", {"a\nc abc", "4:abc"}}, {"a|ab|abc", {"abc", "0:a"}},
      {"(?:a|ab)(?:c|bcd)$", {"abcd", "0:abcd"}}, {"a{2,3}?", {"aaaa", "0:aa"}}, {"a{2,}", {"a aaaa", "2:aaaa"}},
      {"x{,3}", {"x{,3}", "0:x{,3}"}}, {"[\\w.-]+", {"!? a-b.c", "3:a-b.c"}}, {"[^\\]\\s]+", {"] x]", "2:x"}},
      {"(?i)[^a]", {"Aab", "2:b"}}, {"<t>[\\s\\S]*?</t>", {"<t>1</t>2</t>", "0:<t>1</t>"}}, {"\\x41\\t", {"A\t", "0:A\t"}},
      {"", {"abc", "0:"}}, {"$", {"abc", "3:"}}, {"(a*)*b", {"aab", "0:aab"}}};
  for (const auto& [pattern, want] : known) test::same(found(pattern, want.first), want.second, string("pattern ") + pattern);
  for (const char* broken : {"(", ")", "(a", "[a", "*a", "a**", "\\", "\\q", "[b-a]", "a{3,2}", "(?<name>a)", "(?<=a*)b",
      "(?=a*)", "a{9999}", "(?:(?:a{500}){500}){500}", "\\x4"}) {
    check(!wrong(broken).empty(), string("refused: ") + broken);
  }
  check(!wrong(string(5000, '(')).empty() && !wrong(string(60, '(') + string(60, ')')).empty(), "groups have a depth");
  const auto m = Pattern("(\\w+)\\s+(x)?=\\s*([\\d.]+)").find("  speed = 12.5 t/s");
  check(m && m->groups.size() == 3 && m->groups[0] == "speed" && m->groups[1].empty() && m->groups[2] == "12.5",
      "what the groups took");
  test::same(Pattern("\\x1B\\[[0-9;]*m").replaceAll("\x1B[1;31mred\x1B[0m", ""), "red", "replacing with nothing");
  test::same(Pattern("a*").replaceAll("baac", "-"), "-b--c-", "replacing where nothing is, too");
  check(Pattern("\\d+").is("123") && !Pattern("\\d+").is("123 ") && Pattern("a|ab").is("ab"), "the whole text");

  // Each of these takes a matcher that only goes back and tries again longer than the age of the universe.
  const double began = os::nowMs();
  const string many(20000, 'a');
  for (const char* pattern : {"(a*)*b", "(a|a)*b", "(a|aa)+$b", "(?:a+)+b", "(?i)(?:a?){30}a{30}b"})
    check(!Pattern(pattern).in(many), string("no answer for ever: ") + pattern);
  check(Pattern("<think>[\\s\\S]*?</think>").in("<think>" + string(1000000, 'x') + "</think>"), "a long thought");
  check(os::nowMs() - began < 5000, "and quickly: " + std::to_string(static_cast<int>(os::nowMs() - began)) + " ms");

  std::mt19937 dice(20261230);
  int compared = 0;
  for (int i = 0; i < 20000; i++) {
    const string pattern = anyPattern(dice, 2).text;
    std::regex theirs;
    try {
      theirs = std::regex(pattern);
    } catch (const std::regex_error&) {
      continue;
    }
    if (!wrong(pattern).empty()) {  // looking ahead without an end is only refused here
      check(pattern.find("(?=") != string::npos || pattern.find("(?!") != string::npos, "taken: " + pattern);
      continue;
    }
    const Pattern ours(pattern);
    for (int k = 0; k < 4; k++) {
      string text;
      for (unsigned n = dice() % 9; n > 0; n--) text += "aabbc "[dice() % 6];
      std::smatch there;
      const bool is = std::regex_search(text, there, theirs);
      const auto here = ours.find(text);
      const string want = is ? std::to_string(there.position()) + "+" + std::to_string(there.length()) : "nothing";
      const string got = here ? std::to_string(here->begin) + "+" + std::to_string(here->end - here->begin) : "nothing";
      test::same(got, want, "the same as the library: " + pattern + " in '" + text + "'");
      compared++;
    }
  }
  printf("patterns: %d comparisons with the library\n", compared);
}
