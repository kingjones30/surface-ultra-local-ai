// Skins: the colours of the whole window from three, the background and two that stand out. Every other colour is
// worked out from them so that words can always be read, whatever the three are; tests/ui_test.cpp tries thousands.
#pragma once
#include <span>
#include <string>
#include <string_view>

#include "assets.h"

namespace ui {

struct Skin {
  const char* id;
  const char* name;
  unsigned ground, main, second;  // 0xRRGGBB. ground 0 with a standard id: the colours of app/src/theme/tokens.css
};
std::span<const Skin> skins();
const Skin* skin(std::string_view id);  // null: there is none with this id
bool standard(const Skin& s);           // Dark or Light, which take no colours from here
Theme themeOf(const Skin& s);

double contrast(Rgba a, Rgba b);  // 1 to 21, as WCAG 2 measures it; both without transparency
Rgba standsOut(Rgba c, Rgba ground, double least);  // c, moved towards white or black until it does by this much
unsigned rgbOf(Rgba c);
Rgba colourOf(unsigned rgb);

struct Hsv { float h = 0, s = 0, v = 0; };  // each 0 to 1
Hsv hsvOf(unsigned rgb);
unsigned rgbOf(Hsv c);
std::string hexOf(unsigned rgb);                 // "#E3202C"
bool readHex(std::string_view text, unsigned& rgb);  // with or without #, three or six digits

}  // namespace ui
