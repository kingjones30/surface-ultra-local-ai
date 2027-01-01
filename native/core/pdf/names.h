#pragma once
#include <string>
#include <string_view>

namespace pdf {

void append(std::string& out, char32_t letter);  // as UTF-8; nothing for what is no letter
std::string utf16(std::string_view bytes);       // high byte first, to UTF-8

char32_t letterNamed(std::string_view glyph);  // one letter with exactly this name; 0: unknown
std::string lettersNamed(std::string_view glyph);  // also "uni20AC", "f_f_i", "one.oldstyle"; empty: unknown

enum class Encoding { standard, windows, mac, symbol };
char32_t letterAt(Encoding encoding, int code);  // 0: none
std::string documentText(std::string_view bytes);  // a text the file holds beside its pages: UTF-16 or its own encoding

// The width of an ASCII code in one of the fonts every reader knows, in thousandths; -1: not such a font.
double knownWidth(std::string_view font, int code);

}  // namespace pdf
