#include "skin.h"

#include <algorithm>
#include <cmath>
#include <cstdio>

namespace ui {
namespace {

constexpr Skin kSkins[] = {
    {"dark", "Dark", 0, 0x7D6EF7, 0xD77AB8},
    {"light", "Light", 0, 0x6352E8, 0xB0457F},
    {"black-red", "Black and red", 0x070607, 0xE3202C, 0x55555F},
    {"black-gold", "Black and gold", 0x080705, 0xD4A73A, 0x7A6A4A},
    {"terminal", "Terminal", 0x030704, 0x22C55E, 0x5B7F68},
    {"ocean", "Ocean", 0x07121F, 0x2B8FF0, 0x22D3EE},
    {"midnight", "Midnight", 0x0A0F26, 0x6C8CFF, 0xB08CFA},
    {"forest", "Forest", 0x0A130E, 0x4CAF6A, 0xC5D65B},
    {"sunset", "Sunset", 0x170C10, 0xFF6B35, 0xE0407B},
    {"neon", "Neon", 0x0A0614, 0xEE3FD0, 0x22D3EE},
    {"cherry", "Cherry", 0x180910, 0xE8447E, 0xF5A3BC},
    {"graphite", "Graphite", 0x131314, 0xB9BFCB, 0x737A88},
    {"red-white", "Red and white", 0xF8F5F5, 0xC8102E, 0x2B2B30},
    {"arctic", "Arctic", 0xE8F1F8, 0x0F6CBD, 0x0E9AA7},
    {"rose", "Rose", 0xFBEDF2, 0xC2255C, 0xE8749A},
    {"sand", "Sand", 0xF6EFE2, 0x9A5B13, 0xC98B3B},
    {"mint", "Mint", 0xE9F5EF, 0x0B7A5E, 0x3FB68B},
};

constexpr Rgba kWhite{1, 1, 1, 1}, kBlack{0, 0, 0, 1};

constexpr Rgba of(unsigned v, float a = 1) {
  return {(v >> 16 & 255) / 255.f, (v >> 8 & 255) / 255.f, (v & 255) / 255.f, a};
}
Rgba mix(Rgba a, Rgba b, float part) {
  return {a.r + (b.r - a.r) * part, a.g + (b.g - a.g) * part, a.b + (b.b - a.b) * part, 1};
}
Rgba glass(Rgba c, float a) { return {c.r, c.g, c.b, a}; }

double linear(double v) { return v <= .04045 ? v / 12.92 : std::pow((v + .055) / 1.055, 2.4); }
double light(Rgba c) { return .2126 * linear(c.r) + .7152 * linear(c.g) + .0722 * linear(c.b); }

// c, moved towards the ink no further than needed to stand out from the ground by this much.
Rgba readable(Rgba c, Rgba ground, Rgba ink, double least) {
  for (float part = 0; part < 1; part += .04f) {
    const Rgba now = mix(c, ink, part);
    if (contrast(now, ground) >= least) return now;
  }
  return ink;
}

// How far apart two colours stand on the wheel, 0 to .5; grey has no place on it.
float apart(Rgba a, Rgba b) {
  const Hsv x = hsvOf(rgbOf(a)), y = hsvOf(rgbOf(b));
  if (x.s < .25f || y.s < .25f) return .5f;
  const float d = std::fabs(x.h - y.h);
  return std::min(d, 1 - d);
}

}  // namespace

Rgba standsOut(Rgba c, Rgba ground, double least) {
  return readable(c, ground, contrast(kWhite, ground) >= contrast(kBlack, ground) ? kWhite : kBlack, least);
}

std::span<const Skin> skins() { return kSkins; }
const Skin* skin(std::string_view id) {
  for (const Skin& s : kSkins) if (id == s.id) return &s;
  return nullptr;
}
bool standard(const Skin& s) { return std::string_view(s.id) == "dark" || std::string_view(s.id) == "light"; }

double contrast(Rgba a, Rgba b) {
  const double x = light(a), y = light(b);
  return (std::max(x, y) + .05) / (std::min(x, y) + .05);
}

Theme themeOf(const Skin& s) {
  if (standard(s)) return std::string_view(s.id) == "light" ? kLight : kDark;
  const Rgba main = of(s.main), second = of(s.second);
  Rgba ground = of(s.ground);
  const bool dark = contrast(kWhite, ground) >= contrast(kBlack, ground);
  // In the middle between black and white nothing can be read well. Such a ground moves to its nearer end.
  for (int k = 0; k < 60 && contrast(dark ? kWhite : kBlack, ground) < (dark ? 16 : 15.5); k++)
    ground = mix(ground, dark ? kBlack : kWhite, .06f);

  Theme t = dark ? kDark : kLight;  // what is not set here: nothing, but a role added later has a colour
  t.bg = ground;
  const Rgba lift = mix(kWhite, main, .30f);  // what a dark surface is raised with: a breath of the main colour
  const Rgba shade = mix(kBlack, main, .30f);
  if (dark) {
    t.bgSubtle = mix(ground, lift, .014f);
    t.surface = mix(ground, lift, .042f);
    t.surface2 = mix(ground, lift, .068f);
    t.surface3 = mix(ground, lift, .112f);
    t.overlay = mix(ground, lift, .052f);
  } else {
    t.bgSubtle = mix(ground, kWhite, .45f);
    t.surface = mix(ground, kWhite, .82f);
    t.surface2 = mix(ground, kWhite, .28f);
    t.surface3 = mix(ground, shade, .055f);
    t.overlay = mix(ground, kWhite, .88f);
  }
  const Rgba ink = dark ? mix(kWhite, main, .03f) : mix(kBlack, main, .10f);
  const Rgba edge = dark ? lift : shade;
  t.border = glass(edge, dark ? .09f : .11f);
  t.borderStrong = glass(edge, dark ? .16f : .19f);
  t.text = mix(t.surface3, ink, .95f);
  t.text2 = readable(mix(t.surface3, ink, .76f), t.surface3, ink, 7);
  t.muted = readable(mix(t.surface3, ink, .52f), t.surface3, ink, 4.6);
  t.subtle = readable(mix(t.surface3, ink, .36f), t.surface2, ink, 3.6);
  t.n500 = t.subtle;
  t.n600 = readable(mix(t.surface3, ink, .22f), t.surface, ink, 2.2);

  t.accent = readable(main, t.surface2, ink, 3);
  const bool whiteOn = contrast(kWhite, t.accent) >= 4.5;
  t.onAccent = whiteOn ? kWhite : mix(kBlack, t.accent, .06f);
  if (!whiteOn && contrast(t.onAccent, t.accent) < 4.5) t.onAccent = kBlack;
  const Rgba away = whiteOn ? kBlack : kWhite;  // hover and press never take words closer to their ground
  t.accentHover = mix(t.accent, away, .10f);
  t.accentPress = mix(t.accent, away, .20f);
  t.accentSoft = glass(t.accent, dark ? .16f : .11f);
  t.accentSofter = glass(t.accent, dark ? .09f : .06f);
  t.accentText = readable(t.accent, mix(t.surface3, t.accent, .16f), ink, 4.6);
  t.borderFocus = glass(t.accentText, .85f);
  t.a3 = second;

  // What says "good", "careful" and "wrong" keeps its usual colour, unless the skin's own is the same one.
  Rgba ok = of(dark ? 0x3CCF8E : 0x0F8A57), warn = of(dark ? 0xF2B84B : 0x9A6200),
      danger = of(dark ? 0xF0616D : 0xC4323F),
      info = of(dark ? 0x5EA8F6 : 0x1F6FC4);
  if (apart(t.accent, danger) < .07f) danger = of(dark ? 0xFF9152 : 0xB04A00);
  if (apart(t.accent, warn) < .05f) warn = of(dark ? 0xF5E06A : 0x7A6A00);
  const Rgba under = t.surface3;
  t.ok = readable(ok, under, ink, 4.6);
  t.warn = readable(warn, under, ink, 4.6);
  t.danger = readable(danger, under, ink, 4.6);
  t.info = readable(info, under, ink, 4.6);
  const float soft = dark ? .13f : .10f;
  t.okSoft = glass(t.ok, soft);
  t.warnSoft = glass(t.warn, soft);
  t.dangerSoft = glass(t.danger, soft);
  t.infoSoft = glass(t.info, soft);

  // The logo: its left wing and its base in the main colour, its right wing in the second one.
  const Rgba logo[] = {mix(main, kWhite, .16f), mix(main, kBlack, .42f), mix(second, kWhite, .24f),
      mix(second, kBlack, .40f), mix(main, kBlack, .34f), mix(main, second, .12f)};
  for (int i = 0; i < 6; i++) t.logo[i] = rgbOf(logo[i]) | 0xFF000000u;
  return t;
}

Rgba colourOf(unsigned rgb) { return of(rgb); }
unsigned rgbOf(Rgba c) {
  const auto part = [](float v) { return static_cast<unsigned>(std::lround(std::clamp(v, 0.f, 1.f) * 255)); };
  return part(c.r) << 16 | part(c.g) << 8 | part(c.b);
}

Hsv hsvOf(unsigned rgb) {
  const Rgba c = of(rgb);
  const float most = std::max({c.r, c.g, c.b}), least = std::min({c.r, c.g, c.b}), d = most - least;
  Hsv out{0, most > 0 ? d / most : 0, most};
  if (d <= 0) return out;
  out.h = most == c.r ? (c.g - c.b) / d : most == c.g ? 2 + (c.b - c.r) / d : 4 + (c.r - c.g) / d;
  out.h = out.h < 0 ? out.h / 6 + 1 : out.h / 6;
  return out;
}

unsigned rgbOf(Hsv c) {
  const auto part = [&](float n) {
    const float k = std::fmod(n + c.h * 6, 6.f);
    return c.v - c.v * c.s * std::max(0.f, std::min({k, 4 - k, 1.f}));
  };
  return rgbOf(Rgba{part(5), part(3), part(1), 1});
}

std::string hexOf(unsigned rgb) {
  char out[8];
  snprintf(out, sizeof out, "#%06X", rgb & 0xFFFFFFu);
  return out;
}

bool readHex(std::string_view text, unsigned& rgb) {
  while (!text.empty() && text.front() == ' ') text.remove_prefix(1);
  while (!text.empty() && text.back() == ' ') text.remove_suffix(1);
  if (!text.empty() && text.front() == '#') text.remove_prefix(1);
  if (text.size() != 3 && text.size() != 6) return false;
  unsigned v = 0;
  for (const char c : text) {
    const char low = c >= 'A' && c <= 'F' ? static_cast<char>(c + 32) : c;
    const int digit = low >= '0' && low <= '9' ? low - '0' : low >= 'a' && low <= 'f' ? low - 'a' + 10 : -1;
    if (digit < 0) return false;
    v = v << 4 | static_cast<unsigned>(digit);
    if (text.size() == 3) v = v << 4 | static_cast<unsigned>(digit);
  }
  rgb = v;
  return true;
}

}  // namespace ui
