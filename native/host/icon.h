// The mark (host/mark.svg) as a Windows icon in colours of our choice: for the window and beside the clock.
#pragma once
#include <windows.h>

struct MarkColours {
  unsigned upper[2], lower[2];  // 0xRRGGBB of each blade, from its left end to its right one
};
HICON markIcon(int size, const MarkColours& colours);  // the caller destroys it. null: it did not work
