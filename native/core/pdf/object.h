// The values a PDF file is made of, and the reader that turns bytes into them. The file itself, the drawing of a page
// and a font's list of letters are all written in this one notation.
#pragma once
#include <cstdint>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace pdf {

// Thrown when a file asks for more than any real document does.
struct TooMuch {};

// What reading one document may cost, whatever the file says. It ends loops that no other check sees, such as a drawing
// that draws a drawing a thousand times that does the same.
struct Budget {
  uint64_t work = 1'000'000'000;      // bytes looked at
  uint64_t values = 5'000'000;        // values kept
  uint64_t unpacked = 384ull << 20;   // bytes out of compressed parts
  uint64_t letters = 20'000'000;      // letters on all pages
  static void take(uint64_t& left, uint64_t n) {
    if (n > left) throw TooMuch();
    left -= n;
  }
};

struct Object {
  enum class Kind : uint8_t { null, boolean, number, name, text, list, dict, link, stream };
  Kind kind = Kind::null;
  double number = 0;         // a boolean's: 0 or 1
  std::string text;          // a name without its slash, or a string's bytes
  std::vector<Object> list;
  std::vector<std::pair<std::string, Object>> dict;  // sorted; a stream has one too
  std::string_view raw;      // a stream's bytes as they are in the file
  int id = 0, gen = 0;       // where a link leads; a stream's own number

  bool is(Kind k) const { return kind == k; }
  bool named(std::string_view name) const { return kind == Kind::name && text == name; }
  const Object& operator[](std::string_view key) const;  // null: there is no such entry
  double num(double otherwise = 0) const { return kind == Kind::number ? number : otherwise; }
  int whole(int otherwise = 0) const;  // otherwise: also for what is no size of anything
};
extern const Object kNull;

class Reader {
 public:
  enum class Token { value, word, end };
  Reader(std::string_view bytes, Budget& budget, size_t from = 0) : at(from), bytes_(bytes), budget_(budget) {}
  Token next(Object& out) { return next(out, 0); }  // a word stands in out.text
  bool word(std::string_view expected);             // the next token is this word
  void skipSpace();

  size_t at;

 private:
  Token next(Object& out, int depth);
  void list(Object& out, int depth);
  void dict(Object& out, int depth);
  void name(std::string& out);
  void text(std::string& out);
  void hex(std::string& out);
  bool number(double& out);
  bool link(Object& out);

  std::string_view bytes_;
  Budget& budget_;
};

bool isSpace(char c);
bool isDelimiter(char c);
int hexDigit(char c);  // -1: none

}  // namespace pdf
