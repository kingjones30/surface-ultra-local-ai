#include "looks.h"

#include <windows.h>

#include <algorithm>

#include "os.h"

namespace looks {

namespace {

Rgba colour(int which) {
  const COLORREF c = GetSysColor(which);
  return {GetRValue(c) / 255.f, GetGValue(c) / 255.f, GetBValue(c) / 255.f, 1};
}

// Only the few colours the theme has: everything on its background, everything readable in its text colour.
Theme contrastTheme() {
  const Rgba back = colour(COLOR_WINDOW), ink = colour(COLOR_WINDOWTEXT), link = colour(COLOR_HOTLIGHT);
  const Rgba picked = colour(COLOR_HIGHLIGHT), onPicked = colour(COLOR_HIGHLIGHTTEXT);
  Theme t{};
  t.bg = t.bgSubtle = t.surface = t.surface2 = t.surface3 = t.overlay = back;
  t.accentSoft = t.accentSofter = t.okSoft = t.warnSoft = t.dangerSoft = t.infoSoft = back;
  t.text = t.text2 = t.muted = t.subtle = t.border = t.borderStrong = t.n500 = t.n600 = ink;
  t.ok = t.warn = t.danger = ink;
  t.info = t.accentText = t.a3 = link;
  t.accent = t.accentHover = t.accentPress = t.borderFocus = picked;
  t.onAccent = onPicked;
  t.dark = back.r + back.g + back.b < 1.5f;
  t.contrast = true;
  t.off = colour(COLOR_GRAYTEXT);
  return t;
}

}  // namespace

Looks read() {
  Looks out;
  HIGHCONTRASTW contrast{sizeof contrast};
  if (SystemParametersInfoW(SPI_GETHIGHCONTRAST, sizeof contrast, &contrast, 0))
    out.contrast = contrast.dwFlags & HCF_HIGHCONTRASTON;
  BOOL moves = TRUE;
  if (SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, &moves, 0)) out.calm = !moves;
  DWORD percent = 100, size = sizeof percent;
  RegGetValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Accessibility", L"TextScaleFactor", RRF_RT_REG_DWORD, nullptr,
      &percent, &size);
  out.text = static_cast<float>(std::clamp<DWORD>(percent, 100, 225)) / 100;

  DWORD light = 0;
  size = sizeof light;
  RegGetValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize", L"SystemUsesLightTheme",
      RRF_RT_REG_DWORD, nullptr, &light, &size);
  out.lightTaskbar = light != 0;

  // The tests of the pages ask for these without changing the PC: "contrast calm large".
  const std::wstring asked = os::env(L"SUPER_ULTRA_LOOKS");
  if (asked.find(L"contrast") != std::wstring::npos) out.contrast = true;
  if (asked.find(L"calm") != std::wstring::npos) out.calm = true;
  if (asked.find(L"large") != std::wstring::npos) out.text = 1.5f;
  if (out.contrast) out.theme = contrastTheme();
  return out;
}

}  // namespace looks
