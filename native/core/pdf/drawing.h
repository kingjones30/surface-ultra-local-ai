// Follows the drawing of a page and notes every letter it draws.
#pragma once
#include <memory>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

#include "file.h"
#include "font.h"
#include "lines.h"

namespace pdf {

// What the pages of a file share: fonts and drawings are read once.
struct Shared {
  std::unordered_map<const Object*, std::unique_ptr<Font>> fonts;
  std::unordered_map<const Object*, std::shared_ptr<const std::string>> drawings;
  size_t kept = 0;  // bytes in drawings
};

class Page {
 public:
  Page(File& file, Shared& shared) : file_(file), shared_(shared) {}
  std::string text(const Object& page, const Object& resources);

 private:
  struct Matrix {
    double a = 1, b = 0, c = 0, d = 1, e = 0, f = 0;
    Matrix then(const Matrix& m) const;
    Point point(double x, double y) const { return {a * x + c * y + e, b * x + d * y + f}; }
    Point way(double x, double y) const { return {a * x + c * y, b * x + d * y}; }
  };
  struct State {
    Matrix page;  // from the drawing to the page
    const Font* font = nullptr;
    double size = 0, letterGap = 0, wordGap = 0, stretch = 1, leading = 0, rise = 0;
  };
  using Step = void (*)(Page&);
  static const std::unordered_map<std::string_view, Step>& steps();

  void draw(std::string_view bytes, const Object& resources);
  void drawForm(const Object& form, const Matrix& place);
  void drawNotes(const Object& page);
  void skipPicture(Reader& in, std::string_view bytes);

  double number(size_t fromEnd) const;  // a value of this step, counted from the last one
  const Object& last() const { return values_.empty() ? kNull : values_.back(); }
  Matrix matrix() const { return {number(5), number(4), number(3), number(2), number(1), number(0)}; }
  void setFont(const Object& font, double size);
  void nextLine(double x, double y);
  void move(double by);  // along the line, in units of the text
  void show(std::string_view bytes);
  void showSpread(const Object& list);
  void put(Glyph g);
  void beginMarked();
  void endMarked();

  File& file_;
  Shared& shared_;
  Lines lines_;
  State now_;
  std::vector<State> saved_;
  size_t floor_ = 0;  // a drawing inside a drawing can't bring back what was saved outside
  Matrix text_, line_;
  std::vector<Object> values_;
  const Object* resources_ = &kNull;
  std::vector<const Object*> open_;  // drawings that are being drawn, one in the other
  std::vector<bool> marks_;          // parts of the text with a mark; true: one that says its letters itself
  bool replacing_ = false;
  std::string replacement_;
  Glyph replaced_;  // where the letters stand that the replacement is for
};

}  // namespace pdf
