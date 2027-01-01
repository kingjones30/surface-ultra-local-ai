#include "icon.h"

#include <algorithm>
#include <cstdint>
#include <vector>

#include "assets.h"

namespace {

// Is this point in the blade? Both blades are convex: a point inside lies on the same side of every edge.
bool inside(const Blade& m, float x, float y) {
  bool left = false, right = false;
  for (int i = 0; i < 4; i++) {
    const float *a = m.points[i], *b = m.points[(i + 1) % 4];
    const float side = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
    (side < 0 ? left : right) = true;
  }
  return left != right;
}

// size by size pixels from the top left, each 0xAARRGGBB.
std::vector<uint32_t> draw(int size, const MarkColours& colours) {
  constexpr int kFine = 6;  // steps per pixel, each way
  const float unit = 512 / static_cast<float>(size);  // of the drawing, for one pixel
  const auto step = [&](int pixel, int k) {
    return (static_cast<float>(pixel) + (static_cast<float>(k) + .5f) / kFine) * unit;
  };
  // red, green, blue
  const auto part = [](unsigned rgb, int i) { return static_cast<float>(rgb >> (16 - 8 * i) & 255); };
  std::vector<uint32_t> pixels(static_cast<size_t>(size) * size);
  for (int y = 0; y < size; y++) {
    for (int x = 0; x < size; x++) {
      float sum[3] = {};
      int hits = 0;
      for (int k = 0; k < kFine * kFine; k++) {
        const float px = step(x, k % kFine), py = step(y, k / kFine);
        for (const Blade& m : kBlades) {
          if (!inside(m, px, py)) continue;
          const auto [low, high] = std::minmax({m.points[0][0], m.points[1][0], m.points[2][0], m.points[3][0]});
          const float along = (px - low) / (high - low);
          const unsigned* c = &m == kBlades ? colours.upper : colours.lower;
          for (int i = 0; i < 3; i++) sum[i] += part(c[0], i) + (part(c[1], i) - part(c[0], i)) * along;
          hits++;
          break;
        }
      }
      if (!hits) continue;
      uint32_t pixel = static_cast<uint32_t>(hits * 255 / (kFine * kFine));
      for (const float v : sum)
        pixel = pixel << 8 | static_cast<uint32_t>(std::min(v / static_cast<float>(hits), 255.f));
      pixels[static_cast<size_t>(y) * size + x] = pixel;
    }
  }

  return pixels;
}

}  // namespace

HICON markIcon(int size, const MarkColours& colours) {
  if (size < 8 || size > 256) return nullptr;
  const std::vector<uint32_t> pixels = draw(size, colours);
  BITMAPINFO info{};
  info.bmiHeader = {sizeof info.bmiHeader, size, -size, 1, 32, BI_RGB};
  void* bits = nullptr;
  ICONINFO icon{TRUE};
  icon.hbmColor = CreateDIBSection(nullptr, &info, DIB_RGB_COLORS, &bits, nullptr, 0);
  icon.hbmMask = CreateBitmap(size, size, 1, 1, nullptr);
  HICON made = nullptr;
  if (icon.hbmColor && icon.hbmMask && bits) {
    std::copy(pixels.begin(), pixels.end(), static_cast<uint32_t*>(bits));
    made = CreateIconIndirect(&icon);
  }
  if (icon.hbmColor) DeleteObject(icon.hbmColor);
  if (icon.hbmMask) DeleteObject(icon.hbmMask);
  return made;
}

std::string markFile(const MarkColours& colours) {
  constexpr int kSizes[] = {16, 20, 24, 32, 40, 48, 64, 96, 128};
  std::string head, pictures;
  const auto put = [](std::string& to, const auto& value) {
    to.append(reinterpret_cast<const char*>(&value), sizeof value);
  };
  const auto number = [&](std::string& to, uint16_t v) { put(to, v); };
  number(head, 0);
  number(head, 1);
  number(head, static_cast<uint16_t>(std::size(kSizes)));
  for (const int size : kSizes) {
    const std::vector<uint32_t> pixels = draw(size, colours);
    std::string one;
    put(one, BITMAPINFOHEADER{sizeof(BITMAPINFOHEADER), size, 2 * size, 1, 32, BI_RGB});  // twice as tall: with a mask
    for (int y = size - 1; y >= 0; y--) {
      for (int x = 0; x < size; x++) put(one, pixels[static_cast<size_t>(y) * size + x]);
    }
    one.append(static_cast<size_t>((size + 31) / 32 * 4) * size, '\0');  // the mask: the pixels say it better
    head += {static_cast<char>(size), static_cast<char>(size), 0, 0};
    number(head, 1);
    number(head, 32);
    put(head, static_cast<uint32_t>(one.size()));
    put(head, static_cast<uint32_t>(6 + 16 * std::size(kSizes) + pictures.size()));
    pictures += one;
  }
  return head + pictures;
}
