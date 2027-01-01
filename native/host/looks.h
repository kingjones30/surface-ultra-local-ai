// What the user has set in Windows for every program: a contrast theme, no animations, larger text.
#pragma once
#include "assets.h"

namespace looks {

struct Looks {
  bool contrast = false, calm = false, lightTaskbar = false;
  float text = 1;        // Settings, Accessibility, Text size: 1 to 2.25
  Theme theme{};     // the colours of the contrast theme
};
Looks read();

}  // namespace looks
