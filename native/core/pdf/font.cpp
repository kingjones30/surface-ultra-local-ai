#include "font.h"

#include <windows.h>

#include <algorithm>
#include <cmath>

#include "names.h"

namespace pdf {

using Kind = Object::Kind;
using std::string;
using std::string_view;

namespace {

constexpr size_t kLongest = 128;  // bytes of what one letter can stand for; a ligature needs about eight

uint32_t codeOf(string_view bytes) {
  uint32_t code = 0;
  for (const char c : bytes.substr(0, 4)) code = code << 8 | static_cast<unsigned char>(c);
  return code;
}

// A map says what a letter looks like more often than what it means. This is what can be searched for.
string readable(string_view letters) {
  constexpr const char* ligatures[] = {"ff", "fi", "fl", "ffi", "ffl", "st", "st"};
  string out;
  for (size_t k = 0; k < letters.size();) {
    const auto first = static_cast<unsigned char>(letters[k]);
    const size_t size = first < 0x80 ? 1 : first < 0xE0 ? 2 : first < 0xF0 ? 3 : 4;
    char32_t c = size == 1 ? first : first & (0x7F >> size);
    for (size_t i = 1; i < size && k + i < letters.size(); i++) c = c << 6 | (letters[k + i] & 0x3F);
    if (c >= 0xFB00 && c <= 0xFB06) {
      out += ligatures[c - 0xFB00];
    } else if (c == 0x20 || c == 0x09 || c == 0x0A || c == 0x0D || c == 0xA0 || (c >= 0x2000 && c <= 0x200A)
        || c == 0x202F || c == 0x205F || c == 0x3000) {
      out += ' ';
    } else if (c == 0xF0B7) {
      append(out, 0x2022);  // the bullet of the symbol font
    } else if (c > 0x20 && !(c >= 0x7F && c < 0xA0) && !(c >= 0xE000 && c < 0xF900) && c != 0x200B && c != 0xFEFF) {
      append(out, c);
    }
    k += size;
  }
  return out;
}

// The parts of a TrueType file, every number checked against its end.
class Sfnt {
 public:
  explicit Sfnt(string_view bytes) : bytes_(bytes) {}
  uint32_t number(size_t at, int size) const {
    if (at > bytes_.size() || bytes_.size() - at < static_cast<size_t>(size)) return 0;
    return codeOf(bytes_.substr(at, size));
  }
  size_t table(string_view name) const {
    const uint32_t count = std::min(number(4, 2), 200u);
    for (uint32_t k = 0; k < count; k++) {
      if (bytes_.substr(std::min(bytes_.size(), size_t{12} + k * 16), 4) == name) return number(20 + k * 16, 4);
    }
    return 0;
  }
  // Every drawing's letter, from the font's own list of letters.
  std::unordered_map<uint32_t, char32_t> letters(Budget& budget) const {
    std::unordered_map<uint32_t, char32_t> out;
    const size_t map = table("cmap");
    const uint32_t count = map ? std::min(number(map + 2, 2), 50u) : 0;
    for (uint32_t k = 0; k < count; k++) {
      const uint32_t platform = number(map + 4 + k * 8, 2), encoding = number(map + 6 + k * 8, 2);
      if (platform != 0 && !(platform == 3 && (encoding == 1 || encoding == 10))) continue;
      const size_t at = map + number(map + 8 + k * 8, 4);
      const uint32_t format = number(at, 2);
      if (format == 4) segments(at, budget, out);
      if (format == 12) groups(at, budget, out);
    }
    return out;
  }

 private:
  void segments(size_t at, Budget& budget, std::unordered_map<uint32_t, char32_t>& out) const {
    const size_t count = number(at + 6, 2) / 2, ends = at + 14, starts = ends + 2 + count * 2;
    for (size_t s = 0; s < count; s++) {
      const uint32_t from = number(starts + s * 2, 2), to = number(ends + s * 2, 2);
      const uint32_t shift = number(starts + count * 2 + s * 2, 2);
      const size_t place = starts + count * 4 + s * 2;
      const uint32_t offset = number(place, 2);
      if (from > to) continue;
      Budget::take(budget.work, uint64_t{10} * (to - from + 1));
      for (uint32_t c = from; c <= to && c != 0xFFFF; c++) {
        uint32_t drawing = offset ? number(place + offset + (c - from) * 2, 2) : c;
        if (drawing || !offset) drawing = (drawing + shift) & 0xFFFF;
        if (drawing) out.try_emplace(drawing, c);
      }
    }
  }
  void groups(size_t at, Budget& budget, std::unordered_map<uint32_t, char32_t>& out) const {
    const uint32_t count = std::min(number(at + 12, 4), 100'000u);
    for (uint32_t g = 0; g < count; g++) {
      const uint32_t from = number(at + 16 + g * 12, 4), to = number(at + 20 + g * 12, 4);
      const uint32_t drawing = number(at + 24 + g * 12, 4);
      if (from > to || to > 0x10FFFF || drawing > 0xFFFF) continue;
      Budget::take(budget.work, uint64_t{10} * (to - from + 1));
      for (uint32_t c = from; c <= to && drawing + (c - from) <= 0xFFFF; c++) {
        if (drawing + (c - from)) out.try_emplace(drawing + (c - from), c);
      }
    }
  }
  string_view bytes_;
};

}  // namespace

Font::Font(File& file, const Object& dict) {
  const Object& map = file.at(dict, "ToUnicode");
  if (map.is(Kind::stream)) readMap(file, file.unpack(map));
  if (dict["Subtype"].named("Type0")) {
    wide_ = true;
    if (map.is(Kind::name) && map.text.starts_with("Identity")) codes_ = Codes::utf16;
    readWide(file, dict);
  } else {
    readSimple(file, dict);
  }
}

// ---- fonts with one byte per letter

void Font::readSimple(File& file, const Object& dict) {
  const string& kind = dict["Subtype"].text;
  const string& name = file.at(dict, "BaseFont").text;
  const Object& descriptor = file.at(dict, "FontDescriptor");
  const Object& encoding = file.at(dict, "Encoding");
  std::array<string, 256> names;
  Encoding base = kind == "TrueType" ? Encoding::windows : Encoding::standard;
  if (name.find("Symbol") != string::npos && descriptor.is(Kind::null)) base = Encoding::symbol;
  const Object& based = encoding.is(Kind::name) ? encoding : file.at(encoding, "BaseEncoding");
  if (based.named("WinAnsiEncoding")) base = Encoding::windows;
  if (based.named("MacRomanEncoding")) base = Encoding::mac;
  if (based.named("StandardEncoding")) base = Encoding::standard;
  const bool own = based.is(Kind::null) && readOwnNames(file, descriptor, names);
  int code = 0;
  for (const Object& item : file.at(encoding, "Differences").list) {
    if (item.is(Kind::number)) code = item.whole();
    if (item.is(Kind::name) && code >= 0 && code < 256) names[code++] = item.text;
  }

  const Object& widths = file.at(dict, "Widths");
  const int first = file.at(dict, "FirstChar").whole();
  const double usual = file.at(descriptor, "MissingWidth").num();
  const bool drawn = kind == "Type3";  // its letters are small drawings with a measure of their own
  const Object& matrix = file.at(dict, "FontMatrix");
  const double unit = drawn && matrix.list.size() == 6 ? std::abs(matrix.list[0].num()) : 0.001;
  double sum = 0;
  int counted = 0;
  for (int c = 0; c < 256; c++) {
    Letter& letter = letters_[c];
    letter.blank = c == 32;
    const auto said = says_.find(static_cast<uint32_t>(c));
    if (said != says_.end()) letter.text = said->second;
    if (letter.text.empty()) {
      string text = lettersNamed(names[c]);
      // TeX names the letters of its drawn fonts by their number.
      if (text.empty() && drawn && c > 32 && c < 127 && names[c] == "a" + std::to_string(c)) text = static_cast<char>(c);
      if (text.empty() && names[c].empty() && !own) append(text, letterAt(base, c));
      letter.text = readable(text);
    }
    const auto place = static_cast<size_t>(static_cast<int64_t>(c) - first);
    double width = place < widths.list.size() ? file.follow(widths.list[place]).num(usual) : usual;
    if (widths.list.empty()) {
      const double known = knownWidth(name, c);
      width = known >= 0 ? known : usual > 0 ? usual : 500;
    }
    letter.width = std::isfinite(width) ? width * unit : 0;
    if (letter.width > 0) {
      sum += letter.width;
      counted++;
    }
  }
  if (drawn && counted) em_ = 2 * sum / counted;  // a letter is about half as wide as high
}

// The names inside a Type 1 font program, where the file gives none: TeX's fonts for formulas.
bool Font::readOwnNames(File& file, const Object& descriptor, std::array<string, 256>& names) {
  const Object& program = file.at(descriptor, "FontFile");
  if (!program.is(Kind::stream)) return false;
  const string bytes = file.unpack(program);
  Reader in(string_view(bytes).substr(0, bytes.find("eexec")), file.budget);  // what follows is encrypted
  bool any = false;
  for (Object token, code, name;;) {
    const Reader::Token kind = in.next(token);
    if (kind == Reader::Token::end) return any;
    if (kind != Reader::Token::word || token.text != "dup") continue;
    if (in.next(code) != Reader::Token::value || in.next(name) != Reader::Token::value) continue;
    if (!name.is(Kind::name) || !code.is(Kind::number) || code.whole(-1) < 0 || code.whole() > 255) continue;
    names[code.whole()] = name.text;
    any = true;
  }
}

// ---- the font's own list of letters, and lists of codes; both are written the same way

void Font::readMap(File& file, string_view bytes) {
  Reader in(bytes, file.budget);
  std::vector<Object> values;
  const auto count = [&](const Object& from, const Object& to) {
    const uint32_t a = codeOf(from.text), b = codeOf(to.text);
    if (b < a || b - a > 0xFFFF) return 0u;
    Budget::take(file.budget.values, b - a + 1);
    return b - a + 1;
  };
  for (Object token;;) {
    const Reader::Token kind = in.next(token);
    if (kind == Reader::Token::end) return;
    if (kind == Reader::Token::value) {
      Budget::take(file.budget.values, 1);
      values.push_back(std::move(token));
      continue;
    }
    const string& word = token.text;
    if (word == "endcodespacerange") {
      for (size_t k = 0; k + 1 < values.size() && ranges_.size() < 200; k += 2) {
        const string &from = values[k].text, &to = values[k + 1].text;
        if (from.size() == to.size() && !from.empty() && from.size() <= 4) {
          ranges_.push_back({codeOf(from), codeOf(to), from.size()});
        }
      }
    } else if (word == "endbfchar") {
      for (size_t k = 0; k + 1 < values.size(); k += 2) {
        says_[codeOf(values[k].text)] = readable(utf16(string_view(values[k + 1].text).substr(0, kLongest)));
      }
    } else if (word == "endbfrange") {
      for (size_t k = 0; k + 2 < values.size(); k += 3) {
        const uint32_t from = codeOf(values[k].text), n = count(values[k], values[k + 1]);
        const Object& to = values[k + 2];
        string text = to.text.substr(0, kLongest);
        for (uint32_t i = 0; i < n; i++) {
          if (to.is(Kind::list)) {
            if (i >= to.list.size()) break;
            says_[from + i] = readable(utf16(string_view(to.list[i].text).substr(0, kLongest)));
            continue;
          }
          says_[from + i] = readable(utf16(text));
          for (size_t b = text.size(); b-- > 0 && ++text[b] == 0;) {}  // the next letter
        }
      }
    } else if (word == "endcidchar") {
      for (size_t k = 0; k + 1 < values.size(); k += 2) number_[codeOf(values[k].text)] = values[k + 1].whole();
    } else if (word == "endcidrange") {
      for (size_t k = 0; k + 2 < values.size(); k += 3) {
        const uint32_t from = codeOf(values[k].text), n = count(values[k], values[k + 1]);
        for (uint32_t i = 0; i < n; i++) number_[from + i] = static_cast<uint32_t>(values[k + 2].whole()) + i;
      }
    }
    values.clear();
  }
}

// ---- fonts with many letters

void Font::readWide(File& file, const Object& dict) {
  const Object& encoding = file.at(dict, "Encoding");
  const Object& list = file.at(dict, "DescendantFonts");
  const Object& font = list.list.empty() ? list : file.follow(list.list[0]);
  if (encoding.is(Kind::stream)) {
    ranges_.clear();  // its own list of codes, not the one of the letters
    readMap(file, file.unpack(encoding));
    downward_ = file.at(encoding, "WMode").whole() == 1;
  }
  if (encoding.is(Kind::name)) {
    const string& name = encoding.text;
    downward_ = name.ends_with("-V") || name == "V";
    const auto has = [&](string_view part) { return name.find(part) != string::npos; };
    if (has("UCS2") || has("UTF16")) codes_ = Codes::utf16;
    if (has("RKSJ")) page_ = 932;
    if (has("GBK") || has("GB-EUC") || has("GBpc")) page_ = 936;
    if (has("KSC")) page_ = 949;
    if (has("B5")) page_ = 950;
    if (page_) codes_ = Codes::page;
    if (codes_ != Codes::numbers || name.starts_with("Identity")) ranges_.clear();
  }
  usualWidth_ = file.at(font, "DW").num(1000) / 1000;
  readWidths(file, file.at(font, "W"));
  if (says_.empty() && codes_ == Codes::numbers) readLettersOf(file, font);
}

void Font::readWidths(File& file, const Object& list) {
  const std::vector<Object>& w = list.list;
  const auto put = [&](int number, double width) {
    if (number < 0 || number > 0xFFFF || !std::isfinite(width)) return;
    if (static_cast<size_t>(number) >= widths_.size()) widths_.resize(static_cast<size_t>(number) + 1, -1.0f);
    widths_[number] = static_cast<float>(width / 1000);
  };
  for (size_t k = 0; k + 1 < w.size();) {
    const int from = file.follow(w[k]).whole(-1);
    const Object& second = file.follow(w[k + 1]);
    if (second.is(Kind::list)) {
      Budget::take(file.budget.work, second.list.size());
      for (size_t i = 0; i < second.list.size() && i <= 0xFFFF; i++) {
        put(from + static_cast<int>(i), file.follow(second.list[i]).num());
      }
      k += 2;
      continue;
    }
    if (k + 2 >= w.size()) return;
    const int to = std::min(second.whole(-1), 0xFFFF);
    const double width = file.follow(w[k + 2]).num();
    if (from >= 0 && to >= from) Budget::take(file.budget.work, static_cast<uint64_t>(to) - from + 1);
    for (int n = std::max(from, 0); n <= to; n++) put(n, width);
    k += 3;
  }
}

// Without a list of letters the font program itself knows which drawing is which letter.
void Font::readLettersOf(File& file, const Object& font) {
  const Object& program = file.at(file.at(font, "FontDescriptor"), "FontFile2");
  if (!program.is(Kind::stream)) return;
  const string bytes = file.unpack(program);
  drawn_ = Sfnt(bytes).letters(file.budget);
  const Object& turned = file.at(font, "CIDToGIDMap");
  if (!turned.is(Kind::stream)) return;
  const string list = file.unpack(turned);
  std::unordered_map<uint32_t, char32_t> byNumber;
  for (size_t k = 0; k + 1 < list.size() && k < 0x20000; k += 2) {
    const auto letter = drawn_.find(codeOf(string_view(list).substr(k, 2)));
    if (letter != drawn_.end()) byNumber[static_cast<uint32_t>(k / 2)] = letter->second;
  }
  drawn_ = std::move(byNumber);
}

string Font::wideText(uint32_t code, size_t size) const {
  if (const auto said = says_.find(code); said != says_.end() && !said->second.empty()) return said->second;
  string bytes;
  for (size_t k = size; k-- > 0;) bytes += static_cast<char>(code >> (8 * k));
  if (codes_ == Codes::utf16) return readable(utf16(bytes));
  string out;
  if (codes_ == Codes::page) {
    wchar_t wide[4] = {};
    const int n = MultiByteToWideChar(page_, MB_ERR_INVALID_CHARS, bytes.data(), static_cast<int>(size), wide, 4);
    for (int k = 0; k < n; k++) append(out, wide[k]);
    return readable(out);
  }
  const auto number = number_.find(code);
  const auto letter = drawn_.find(number == number_.end() ? code : number->second);
  if (letter != drawn_.end()) append(out, letter->second);
  return readable(out);
}

Letter Font::take(string_view& bytes) const {
  if (!wide_) {
    const Letter& letter = letters_[static_cast<unsigned char>(bytes[0])];
    bytes.remove_prefix(1);
    return letter;
  }
  size_t size = std::min<size_t>(2, bytes.size());
  const auto first = static_cast<unsigned char>(bytes[0]);
  if (codes_ == Codes::page && !IsDBCSLeadByteEx(page_, first)) size = 1;
  if (codes_ == Codes::utf16 && first >= 0xD8 && first < 0xDC && bytes.size() >= 4) size = 4;
  const auto fits = [&](const Range& r) {
    if (r.size > bytes.size()) return false;
    const uint32_t code = codeOf(bytes.substr(0, r.size));
    for (size_t b = 0; b < r.size; b++) {  // a range is one of every byte, not of the whole number
      const uint32_t at = code >> (8 * b) & 255;
      if (at < (r.from >> (8 * b) & 255) || at > (r.to >> (8 * b) & 255)) return false;
    }
    return true;
  };
  if (const auto range = std::find_if(ranges_.begin(), ranges_.end(), fits); range != ranges_.end()) size = range->size;
  const uint32_t code = codeOf(bytes.substr(0, size));
  bytes.remove_prefix(size);
  const auto known = number_.find(code);
  const uint32_t number = known == number_.end() ? code : known->second;
  Letter out;
  out.text = wideText(code, size);
  const double width = number < widths_.size() && widths_[number] >= 0 ? widths_[number] : usualWidth_;
  out.width = codes_ == Codes::page && size == 1 ? usualWidth_ / 2 : width;
  out.blank = size == 1 && code == 32;
  return out;
}

}  // namespace pdf
