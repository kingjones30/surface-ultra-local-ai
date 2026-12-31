// Text patterns, as in JavaScript: classes, groups, choices, repeats, ^ $ \b, looking ahead and behind, and (?i) at the
// start. The time a search takes grows with the length of the text and never faster, whatever the pattern and the text
// are; nothing here calls itself while it searches, so a long text cannot use up the stack either. One
// thing differs from JavaScript: a repeat whose inside took nothing is over, instead of trying a longer inside first.
#pragma once
#include <bitset>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

class Pattern {
 public:
  explicit Pattern(std::string_view pattern);  // throws std::invalid_argument, which says what is wrong

  struct Match {
    size_t begin = 0, end = 0;
    std::vector<std::string> groups;  // what (…) took, from 0 on; empty when it took no part
  };
  std::optional<Match> find(std::string_view text, size_t from = 0) const;
  std::optional<Match> whole(std::string_view text) const;  // all of the text and not only a part
  bool in(std::string_view text) const { return find(text).has_value(); }
  bool is(std::string_view text) const { return whole(text).has_value(); }
  std::string replaceAll(std::string_view text, std::string_view with) const;

 private:
  enum class Op : unsigned char { set, split, jump, open, close, begin, end, word, notWord, look, done };
  struct Step {
    Op op = Op::done;
    int a = 0, b = 0;      // set: which one; split: first choice, second choice; look: end of its steps, how far back
    bool not_ = false;     // look: must not be there
  };
  struct Reader;
  struct Walk;
  std::optional<Match> run(std::string_view text, size_t from, bool whole) const;

  std::vector<Step> steps_;
  std::vector<std::bitset<256>> sets_;
  int groups_ = 0;
};
