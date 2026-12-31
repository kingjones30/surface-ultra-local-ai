// Letters at places on a page, put together to the text a person reads there: words, lines, paragraphs.
#pragma once
#include <string>
#include <string_view>
#include <vector>

namespace pdf {

struct Point {
  double x = 0, y = 0;
};

struct Glyph {
  std::string text;     // empty: nobody knows what it says, but it stands there
  Point from, to;       // on the page: where it begins, and where the next one would
  Point along, up;      // the way the line runs, and the side of the line before; both of length 1
  double em = 0;        // its size along the line
  double height = 0;    // and across
};

class Lines {
 public:
  void add(Glyph g);   // in the order of the file, which is the order people wrote in
  std::string text();  // of everything added

 private:
  struct Line {
    std::string text;
    Glyph first;
    bool cut = false;  // its last word goes on in the next line, and the file says so
  };
  bool onLine(const Glyph& g) const;
  void close();
  double usualStep() const;
  bool startsParagraph(size_t at, double usualStep) const;

  std::vector<Glyph> line_;  // the line that is being filled
  Glyph base_;               // its largest letter, which says where the line stands
  bool right_ = false;       // it has letters that are read from the right
  std::vector<Line> lines_;
};

}  // namespace pdf
