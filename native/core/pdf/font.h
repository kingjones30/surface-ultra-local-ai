// A font as far as reading needs it: which letters a code stands for, and how much room they take.
#pragma once
#include <array>
#include <cstdint>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

#include "file.h"

namespace pdf {

struct Letter {
  std::string text;    // empty: nothing readable, but it takes its room
  double width = 0;    // in units of the text size
  bool blank = false;  // the code 32 alone: the space between words is added
};

class Font {
 public:
  Font(File& file, const Object& dict);
  Letter take(std::string_view& bytes) const;  // the next code's; bytes must not be empty
  double em() const { return em_; }            // the height of its letters in units of the text size
  bool downward() const { return downward_; }

 private:
  struct Range {
    uint32_t from = 0, to = 0;
    size_t size = 0;
  };
  // How the codes of a font with many letters are meant: numbers of letters, or text in a known encoding.
  enum class Codes { numbers, utf16, page };

  void readSimple(File& file, const Object& dict);
  void readWide(File& file, const Object& dict);
  void readWidths(File& file, const Object& list);
  void readLettersOf(File& file, const Object& descendant);
  void readMap(File& file, std::string_view bytes);
  bool readOwnNames(File& file, const Object& descriptor, std::array<std::string, 256>& names);
  std::string wideText(uint32_t code, size_t size) const;

  bool wide_ = false, downward_ = false;
  double em_ = 1;
  std::array<Letter, 256> letters_;                 // a font with one byte per letter
  std::unordered_map<uint32_t, std::string> says_;  // the font's own list: code to letters
  std::vector<Range> ranges_;                       // wide: how many bytes a code has; none: two
  Codes codes_ = Codes::numbers;
  unsigned page_ = 0;                               // Windows' number of the encoding
  std::unordered_map<uint32_t, uint32_t> number_;   // code to number, where they differ
  std::unordered_map<uint32_t, char32_t> drawn_;    // number to letter, from the font program
  std::vector<float> widths_;                       // by number, below 0: the usual one
  double usualWidth_ = 1;
};

}  // namespace pdf
