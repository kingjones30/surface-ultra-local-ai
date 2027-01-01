// Drawing: one window, Direct2D and DirectWrite. Sizes are CSS pixels (1/96 inch), the numbers of styles.css.
#pragma once
#include <algorithm>
#include <windows.h>
#include <d2d1_3.h>
#include <d3d11.h>
#include <dwrite_3.h>
#include <dxgi1_3.h>
#include <wrl/client.h>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>
#include "assets.h"
namespace ui {
using Microsoft::WRL::ComPtr;
using Id = uint64_t;
constexpr Id kNone = 0;
constexpr Id hashOn(std::string_view s, Id h) {
  for (char c : s) h = (h ^ static_cast<unsigned char>(c)) * 1099511628211ull;
  return h ? h : 1;
}

constexpr Id hash(std::string_view s) { return hashOn(s, 1469598103934665603ull); }
constexpr Id hash(std::string_view s, std::string_view t) { return hashOn(t, hash(s) * 31 + 7); }
constexpr Id hash(std::string_view s, long long n) {
  return (hash(s) ^ static_cast<Id>(n)) * 0x9E3779B97F4A7C15ull | 1;
}

struct Rect {
  float x = 0, y = 0, w = 0, h = 0;
  float r() const { return x + w; }
  float b() const { return y + h; }
  bool has(float px, float py) const { return px >= x && py >= y && px < r() && py < b(); }
  Rect inset(float d) const { return {x + d, y + d, w - 2 * d, h - 2 * d}; }
  Rect inset(float dx, float dy) const { return {x + dx, y + dy, w - 2 * dx, h - 2 * dy}; }
  Rect both(const Rect& o) const {
    float l = std::max(x, o.x), t = std::max(y, o.y), rr = std::min(r(), o.r()), bb = std::min(b(), o.b());
    return {l, t, std::max(0.f, rr - l), std::max(0.f, bb - t)};
  }
};

using Color = Rgba;
constexpr Color hex(unsigned v, float a = 1) {
  return {(v >> 16 & 255) / 255.f, (v >> 8 & 255) / 255.f, (v & 255) / 255.f, a};
}

constexpr Color fade(Color c, float a) {
  c.a *= a;
  return c;
}

enum class Face : uint8_t{body, display, mono};
struct Type {
  float size = 14;
  int weight = 400;
  Face face = Face::body;
  float line = 0;
  float spacing = 0;
  bool tabular = false;
};  // line 0: 1.5 times the size, as on the page

struct Span {
  uint32_t at = 0, len = 0;
  int weight = 0;
  bool italic = false, mono = false, underline = false, chip = false, coloured = false;
  Color color{};
};  // positions in UTF-16

std::wstring wide(std::string_view s);
std::string utf8(std::wstring_view s);
struct Text {  // one laid-out piece of text; belongs to the canvas, valid until the end of the frame
  ComPtr<IDWriteTextLayout4> layout;
  std::wstring text;
  std::vector<Span> spans;
  float w = 0, h = 0;
  int lines = 0;
  bool cut = false;
  uint64_t used = 0;
};

constexpr float kAnyWidth = 100000;
class Canvas {
 public:
  virtual ~Canvas() = default;
  bool create(HWND window, bool software);
  // The colour profile of the window's screen. Windows asks the graphics driver, which takes up to a second: not for
  // the window's thread.
  static std::wstring profileOf(HWND window);
  bool useProfile(const std::wstring& path);  // true: another one than before, so draw again
  bool software() const { return software_; }
  // slow the first time (it loads the graphics driver); fine on any thread
  static ComPtr<ID3D11Device> gpu();
  void use(ComPtr<ID3D11Device> gpu);  // draw with it from now on
  void sleep() { letGo(); }  // nothing is to be seen for a while: gives the memory back; the next picture makes it anew
  int devices() const { return devices_; }  // goes up when pictures made earlier can no longer be drawn
  void begin(Color clear);
  void end();
  float width() const { return w_; }
  float height() const { return h_; }
  float scale() const { return dpi_ / 96; }
  float zoom = 1;  // on top of the screen's own scale
  Rect whole() const { return {0, 0, w_, h_}; }
  void dropText() { texts_.clear(); }  // the theme changed
  void fill(Rect r, Color c, float radius = 0);
  void border(Rect r, Color c, float radius = 0, float width = 1);  // inside the rectangle, as a CSS border
  void gradient(Rect r, Color from, Color to, float radius, bool diagonal);
  void rainbow(Rect r, float radius);  // every hue from left to right
  void sideways(Rect r, Color from, Color to, float radius);
  void glow(float x, float y, float rx, float ry, Color c, Rect area);  // the page's soft light at the top
  // A round spot of light on the circle x, y, r: strongest at lx, ly, and gone at the distance far from there.
  void light(float x, float y, float r, float lx, float ly, float far_, Color c);
  void shadow(Rect r, float radius, float dy, float blur, Color c);
  void line(float x1, float y1, float x2, float y2, Color c, float width = 1);
  // A line through these places with a soft fill down to base.
  void curve(const std::vector<D2D1_POINT_2F>& at, float base, Color c, float width = 2);
  // part of a circle, from the top
  void ring(float x, float y, float radius, float width, float part, Color c);
  void icon(Icon i, float x, float y, float size, Color c, float stroke = 1.75f, float turn = 0);
  void logo(float x, float y, float size, const unsigned* colours = nullptr);  // six; null or 0: its own
  void image(ID2D1Bitmap1* b, Rect r, float radius = 0);
  ComPtr<ID2D1Bitmap1> bitmap(const void* data, size_t size);  // PNG, JPEG, WebP, GIF
  Text& text(std::string_view s, const Type& t, float width = kAnyWidth, int maxLines = 0,
      const std::vector<Span>& spans = {});
  Text& text(const std::wstring& s, const Type& t, float width = kAnyWidth, int maxLines = 0,
      const std::vector<Span>& spans = {});
  void draw(Text& t, float x, float y, Color c);
  // Draws one line and returns its width. A width limit ends it with "…".
  float label(std::string_view s, float x, float y, const Type& t, Color c, float width = kAnyWidth);
  float measure(std::string_view s, const Type& t) { return text(s, t).w; }
  std::function<void(const Text &, float x, float y)> watch;  // for tests: every text as it is drawn
  void clip(Rect r);
  void unclip();
  Rect clipped() const { return clips_.empty() ? whole() : clips_.back(); }
 protected:
  virtual void drawn(const Text &, float, float) {}  // every text, as it is drawn
 private:
  void letGo();
  bool device(ComPtr<ID3D11Device> ready = {});
  bool target();
  ID2D1SolidColorBrush* brush(Color c);
  IDWriteTextFormat3* format(const Type& t);
  ID2D1Geometry* shape(const char* path);
  HWND window_ = nullptr;
  bool software_ = true, asked_ = true;
  float w_ = 0, h_ = 0, dpi_ = 96;
  UINT pw_ = 0, ph_ = 0;
  int devices_ = 0;
  uint64_t frame_ = 0;
  ComPtr<ID2D1Factory3> d2d_;
  ComPtr<IDWriteFactory6> dw_;
  ComPtr<IDWriteFontCollection2> system_, own_;
  std::wstring ownName_;
  ComPtr<IDWriteInMemoryFontFileLoader> loader_;
  ComPtr<ID3D11Device> d3d_;
  ComPtr<IDXGISwapChain1> chain_;
  ComPtr<ID2D1DeviceContext2> dc_;
  ComPtr<ID2D1Bitmap1> back_;
  ComPtr<ID2D1SolidColorBrush> brush_;
  ComPtr<ID2D1StrokeStyle> round_;
  std::unordered_map<uint64_t, std::unique_ptr<Text>> texts_;
  std::unordered_map<uint64_t, ComPtr<IDWriteTextFormat3>> formats_;
  std::unordered_map<const char *, ComPtr<ID2D1PathGeometry>> shapes_;
  struct Realized { ComPtr<ID2D1GeometryRealization> g; };
  std::unordered_map<uint64_t, Realized> icons_;
  struct Metrics { float ascent = 0, height = 0; }
  metrics_[3];
  std::vector<Rect> clips_;
};

}  // namespace ui
