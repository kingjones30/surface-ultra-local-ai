#include "canvas.h"
#include <icm.h>
#include <wincodec.h>
#include <algorithm>
#include <cmath>
#include "../host/resource.h"
namespace ui {
namespace {
constexpr wchar_t kBody[] = L"Segoe UI Variable", kMono[] = L"Cascadia Code";
// Colours are sRGB. A screen with its own colour profile shows them stronger than they are, so they are converted to
// that profile, as the browser does with the page's colours.
struct Screen {
  HTRANSFORM to = nullptr;
  std::wstring profile;
  std::unordered_map<uint64_t, D2D1_COLOR_F> known;
  bool use(const std::wstring& path) {  // true: another profile than before
    if (profile == path) return false;
    profile = path;
    const wchar_t* const p = profile.c_str();
    wchar_t dir[MAX_PATH] = L"";
    known.clear();
    if (to) DeleteColorTransform(to);
    to = nullptr;
    GetSystemDirectoryW(dir, MAX_PATH);
    std::wstring srgb = std::wstring(dir) + L"\\spool\\drivers\\color\\sRGB Color Space Profile.icm";
    if (! *p || !_wcsicmp(p, srgb.c_str())) return true;
    HPROFILE h[2];
    const wchar_t* names[] = {srgb.c_str(), p};
    for (int i = 0; i < 2; i++) {
      PROFILE f{PROFILE_FILENAME, const_cast<wchar_t*>(names[i]),
          static_cast<DWORD>((wcslen(names[i]) + 1) * sizeof(wchar_t))};
      h[i] = OpenColorProfileW(&f, PROFILE_READ, FILE_SHARE_READ, OPEN_EXISTING);
    }
    DWORD intent[] = {INTENT_RELATIVE_COLORIMETRIC, INTENT_RELATIVE_COLORIMETRIC};
    if (h[0] && h[1]) to = CreateMultiProfileTransform(h, 2, intent, 2, BEST_MODE, INDEX_DONT_CARE);
    for (auto x : h) if (x) CloseColorProfile(x);
    return true;
  }
  D2D1_COLOR_F map(Color c) {
    if (!to) return {c.r, c.g, c.b, c.a};
    auto q = [](float v) { return static_cast<WORD>(std::clamp(v, 0.f, 1.f) * 65535 + .5f); };
    COLOR a{}, b{};
    a.rgb = {q(c.r), q(c.g), q(c.b)};
    const uint64_t k = static_cast<uint64_t>(a.rgb.red) << 32 | static_cast<uint64_t>(a.rgb.green)
        << 16 | a.rgb.blue;
    auto[it, fresh] = known.try_emplace(k);
    if (fresh) it->second = TranslateColors(to, &a, 1, COLOR_RGB, &b, COLOR_RGB)
        ? D2D1_COLOR_F{b.rgb.red / 65535.f, b.rgb.green / 65535.f, b.rgb.blue / 65535.f, 1}
        : D2D1_COLOR_F{c.r, c.g, c.b, 1};
    auto r = it->second;
    r.a = c.a;
    return r;
  }
}

g_screen;
D2D1_COLOR_F d2(Color c) { return g_screen.map(c); }
D2D1_RECT_F d2(Rect r) { return {r.x, r.y, r.r(), r.b()}; }
uint64_t mix(uint64_t h, uint64_t v) { return (h ^ v) * 0x9E3779B97F4A7C15ull ^ (h >> 29); }
uint64_t bits(float f) {
  uint32_t u;
  memcpy(&u, &f, 4);
  return u;
}

int axes(const Type& t, DWRITE_FONT_AXIS_VALUE* out) {
  // The page's text font comes in fixed weights: the browser shows 500 as semibold and 750 as bold.
  out[0] = {DWRITE_FONT_AXIS_TAG_WEIGHT,
      static_cast<float>(t.face == Face::body ? (t.weight < 500 ? t.weight : t.weight < 650 ? 600 : 700)
          : t.weight)};
  if (t.face != Face::body) return 1;
  out[1] = {DWRITE_FONT_AXIS_TAG_OPTICAL_SIZE, 10.5f};  // the "Text" cut, which the page asks for by name
  return 2;
}

// SVG path data, as far as lucide and the logo use it: every command, absolute and relative.
struct PathReader {
  const char* p;
  ID2D1GeometrySink* sink;
  D2D1_POINT_2F at{}, start{}, handle{};
  bool open = false;
  char last = 0;
  void space() { while (*p == ' ' || *p == ',' || *p == '\n' || *p == '\t') p++; }
  bool number() {
    space();
    return *p == '-' || *p == '+' || *p == '.' || (*p >= '0' && *p <= '9');
  }
  float n() {
    space();
    char* e;
    bool dot = false;
    const char* q = p;
    if (*q == '-' || *q == '+') q++;
    while ((*q >= '0' && *q <= '9') || (*q == '.' && !dot)) {
      dot |= * q == '.';
      q++;
    }
    if (*q == 'e') {
      q++;
      if (*q == '-') q++;
      while (*q >= '0' && *q <= '9') q++;
    }
    std::string s(p, q);
    p = q;
    return strtof(s.c_str(), &e);
  }
  float flag() {
    space();
    return *p++ == '1' ? 1.f : 0.f;
  }
  void begin() {
    if (!open) {
      sink->BeginFigure(at, D2D1_FIGURE_BEGIN_FILLED);
      start = at;
      open = true;
    }
  }
  void close(D2D1_FIGURE_END e) {
    if (open) sink->EndFigure(e);
    open = false;
  }
  void run() {
    char c = 0;
    for (;;) {
      space();
      if (! *p) break;
      if (!number()) c = *p++;
      else if (c == 'M') c = 'L';
      else if (c == 'm') c = 'l';
      const bool rel = c >= 'a';
      const D2D1_POINT_2F o = rel ? at : D2D1_POINT_2F{0, 0};
      auto pt = [&] {
        float x = n(), y = n();
        return D2D1_POINT_2F{o.x + x, o.y + y};
      };
      const char u = rel ? static_cast<char>(c - 32) : c;
      switch (u) {
        case 'M':
          close(D2D1_FIGURE_END_OPEN);
          at = pt();
          break;
        case 'L':
          {
            begin();
            at = pt();
            sink->AddLine(at);
            break;
          }
        case 'H':
          begin();
          at.x = o.x + n();
          sink->AddLine(at);
          break;
        case 'V':
          begin();
          at.y = o.y + n();
          sink->AddLine(at);
          break;
        case 'C':
          {
            begin();
            auto a = pt(), b = pt(), e = pt();
            sink->AddBezier({a, b, e});
            handle = b;
            at = e;
            break;
          }
        case 'S':
          {
            begin();
            D2D1_POINT_2F a = last == 'C' || last == 'S'
                ? D2D1_POINT_2F{2 * at.x - handle.x, 2 * at.y - handle.y} : at;
            auto b = pt(), e = pt();
            sink->AddBezier({a, b, e});
            handle = b;
            at = e;
            break;
          }
        case 'Q':
          {
            begin();
            auto a = pt(), e = pt();
            sink->AddQuadraticBezier({a, e});
            handle = a;
            at = e;
            break;
          }
        case 'T':
          {
            begin();
            D2D1_POINT_2F a = last == 'Q' || last == 'T'
                ? D2D1_POINT_2F{2 * at.x - handle.x, 2 * at.y - handle.y} : at;
            auto e = pt();
            sink->AddQuadraticBezier({a, e});
            handle = a;
            at = e;
            break;
          }
        case 'A':
          {
            begin();
            float rx = n(), ry = n(), turn = n();
            bool large = flag() > 0, sweep = flag() > 0;
            auto e = pt();
            sink->AddArc({e, {rx, ry}, turn, sweep ? D2D1_SWEEP_DIRECTION_CLOCKWISE
                : D2D1_SWEEP_DIRECTION_COUNTER_CLOCKWISE, large ? D2D1_ARC_SIZE_LARGE : D2D1_ARC_SIZE_SMALL});
            at = e;
            break;
          }
        case 'Z':
          close(D2D1_FIGURE_END_CLOSED);
          at = start;
          break;
        default:
          return;
      }
      last = u;
    }
    close(D2D1_FIGURE_END_OPEN);
  }
};

}  // namespace

std::wstring wide(std::string_view s) {
  if (s.empty()) return {};
  int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
  std::wstring w(n, 0);
  MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), w.data(), n);
  return w;
}

std::string utf8(std::wstring_view s) {
  if (s.empty()) return {};
  int n = WideCharToMultiByte(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0, nullptr, nullptr);
  std::string u(n, 0);
  WideCharToMultiByte(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), u.data(), n, nullptr, nullptr);
  return u;
}

// ---- device
bool Canvas::create(HWND window, bool software) {
  window_ = window;
  software_ = asked_ = software;
  D2D1_FACTORY_OPTIONS o{};
  if (FAILED(D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, __uuidof(ID2D1Factory3), &o,
      reinterpret_cast<void**>(d2d_.GetAddressOf()))))
    return false;
  if (FAILED(DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED, __uuidof(IDWriteFactory6),
      reinterpret_cast<IUnknown**>(dw_.GetAddressOf()))))
    return false;
  dw_->GetSystemFontCollection(FALSE, DWRITE_FONT_FAMILY_MODEL_TYPOGRAPHIC, &system_);
  D2D1_STROKE_STYLE_PROPERTIES s = D2D1::StrokeStyleProperties(D2D1_CAP_STYLE_ROUND, D2D1_CAP_STYLE_ROUND,
      D2D1_CAP_STYLE_ROUND, D2D1_LINE_JOIN_ROUND);
  d2d_->CreateStrokeStyle(s, nullptr, 0, &round_);
  // Space Grotesk travels inside the program, as the same web font file the page uses.
  HRSRC res = FindResourceW(nullptr, MAKEINTRESOURCEW(IDR_FONT), RT_RCDATA);
  HGLOBAL mem = res ? LoadResource(nullptr, res) : nullptr;
  if (mem && SUCCEEDED(dw_->CreateInMemoryFontFileLoader(&loader_))
      && SUCCEEDED(dw_->RegisterFontFileLoader(loader_.Get()))) {
    ComPtr<IDWriteFontFileStream> raw;
    ComPtr<IDWriteFontFile> file;
    ComPtr<IDWriteFontSetBuilder1> set;
    ComPtr<IDWriteFontSet> fonts;
    if (SUCCEEDED(dw_->UnpackFontFile(DWRITE_CONTAINER_TYPE_WOFF2, LockResource(mem),
        SizeofResource(nullptr, res), &raw))) {
      UINT64 size = 0;
      const void* data = nullptr;
      void* context = nullptr;
      raw->GetFileSize(&size);
      raw->ReadFileFragment(&data, 0, size, &context);
      if (data
          && SUCCEEDED(loader_->CreateInMemoryFontFileReference(dw_.Get(), data, static_cast<UINT32>(size),
              raw.Get(), &file))
          && SUCCEEDED(dw_->CreateFontSetBuilder(&set)) && SUCCEEDED(set->AddFontFile(file.Get()))
          && SUCCEEDED(set->CreateFontSet(&fonts)))
        dw_->CreateFontCollectionFromFontSet(fonts.Get(), DWRITE_FONT_FAMILY_MODEL_TYPOGRAPHIC, &own_);
      ComPtr<IDWriteFontFamily2> f;
      ComPtr<IDWriteLocalizedStrings> names;
      wchar_t n[80] = L"";
      if (own_ && SUCCEEDED(own_->GetFontFamily(0, &f)) && SUCCEEDED(f->GetFamilyNames(&names)))
        names->GetString(0, n, 80);
      if (! *n) own_.Reset();
      ownName_ = n;
      if (context) raw->ReleaseFileFragment(context);
    }
  }
  return device();
}

std::wstring Canvas::profileOf(HWND window) {
  wchar_t path[MAX_PATH] = L"";
  DWORD size = MAX_PATH;
  const HDC dc = GetDC(window);
  if (!GetICMProfileW(dc, &size, path)) *path = 0;
  ReleaseDC(window, dc);
  return path;
}

bool Canvas::useProfile(const std::wstring& path) {
  const bool other = g_screen.use(path);
  if (other) texts_.clear();  // coloured words keep their colour in the text
  return other;
}

ComPtr<ID3D11Device> Canvas::gpu() {
  ComPtr<ID3D11Device> d;
  D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr,
      D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_SINGLETHREADED, nullptr, 0, D3D11_SDK_VERSION,
      &d, nullptr, nullptr);
  return d;
}

void Canvas::use(ComPtr<ID3D11Device> g) {
  if (g && software_) {
    asked_ = false;
    if (!device(std::move(g))) {
      asked_ = true;
      device();
    }
  }
}

void Canvas::letGo() {
  devices_++;
  texts_.clear();
  icons_.clear();
  brush_.Reset();
  back_.Reset();
  if (dc_) dc_->SetTarget(nullptr);
  dc_.Reset();
  chain_.Reset();
  if (d3d_) {
    ComPtr<ID3D11DeviceContext> c;
    d3d_->GetImmediateContext(&c);
    c->ClearState();
    c->Flush();
  }
  d3d_.Reset();  // a window takes a new swap chain only once the old one is really gone
}

bool Canvas::device(ComPtr<ID3D11Device> ready) {
  letGo();
  auto make = [&](D3D_DRIVER_TYPE t) {
    return D3D11CreateDevice(nullptr, t, nullptr,
        D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_SINGLETHREADED, nullptr, 0, D3D11_SDK_VERSION,
        &d3d_, nullptr, nullptr);
  };
  software_ = asked_;
  if (!software_ && ready) d3d_ = std::move(ready);
  else if (software_ || FAILED(make(D3D_DRIVER_TYPE_HARDWARE))) {
    software_ = true;
    if (FAILED(make(D3D_DRIVER_TYPE_WARP))) return false;
  }
  ComPtr<IDXGIDevice1> dxgi;
  ComPtr<ID2D1Device2> dev;
  ComPtr<IDXGIAdapter> adapter;
  ComPtr<IDXGIFactory2> factory;
  if (FAILED(d3d_.As(&dxgi)) || FAILED(d2d_->CreateDevice(dxgi.Get(), &dev))
      || FAILED(dev->CreateDeviceContext(D2D1_DEVICE_CONTEXT_OPTIONS_NONE, &dc_))
      || FAILED(dxgi->GetAdapter(&adapter)) || FAILED(adapter->GetParent(IID_PPV_ARGS(&factory))))
    return false;
  dxgi->SetMaximumFrameLatency(1);
  DXGI_SWAP_CHAIN_DESC1 d{};
  d.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
  d.SampleDesc.Count = 1;
  d.BufferUsage = DXGI_USAGE_RENDER_TARGET_OUTPUT;
  d.BufferCount = 2;
  d.SwapEffect = DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL;
  d.Scaling = DXGI_SCALING_NONE;
  if (FAILED(factory->CreateSwapChainForHwnd(d3d_.Get(), window_, &d, nullptr, nullptr, &chain_)))
    return false;
  factory->MakeWindowAssociation(window_, DXGI_MWA_NO_ALT_ENTER | DXGI_MWA_NO_WINDOW_CHANGES);
  dc_->SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);
  dc_->CreateSolidColorBrush(D2D1::ColorF(0), &brush_);
  pw_ = ph_ = 0;
  return target();
}

bool Canvas::target() {
  RECT r;
  GetClientRect(window_, &r);
  UINT w = std::max(1L, r.right), h = std::max(1L, r.bottom);
  float dpi = static_cast<float>(GetDpiForWindow(window_)) * zoom;
  if (w == pw_ && h == ph_ && dpi == dpi_ && back_) return true;
  dc_->SetTarget(nullptr);
  back_.Reset();
  if (FAILED(chain_->ResizeBuffers(0, w, h, DXGI_FORMAT_UNKNOWN, 0))) return false;
  ComPtr<IDXGISurface> s;
  if (FAILED(chain_->GetBuffer(0, IID_PPV_ARGS(&s)))) return false;
  if (dpi != dpi_) icons_.clear();
  dpi_ = dpi;
  pw_ = w;
  ph_ = h;
  w_ = w * 96 / dpi;
  h_ = h * 96 / dpi;
  if (FAILED(dc_->CreateBitmapFromDxgiSurface(s.Get(),
      D2D1::BitmapProperties1(D2D1_BITMAP_OPTIONS_TARGET | D2D1_BITMAP_OPTIONS_CANNOT_DRAW,
          D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM, D2D1_ALPHA_MODE_IGNORE), dpi, dpi),
      &back_)))
    return false;
  dc_->SetTarget(back_.Get());
  dc_->SetDpi(dpi, dpi);
  return true;
}

void Canvas::begin(Color clear) {
  if (!dc_ || !target()) {
    device();
    target();
  }
  frame_++;
  clips_.clear();
  dc_->BeginDraw();
  dc_->SetTransform(D2D1::Matrix3x2F::Identity());
  dc_->Clear(d2(clear));
}

void Canvas::end() {
  while (!clips_.empty()) unclip();
  HRESULT hr = dc_->EndDraw();
  if (SUCCEEDED(hr)) hr = chain_->Present(1, 0);
  if (hr == D2DERR_RECREATE_TARGET || hr == DXGI_ERROR_DEVICE_REMOVED || hr == DXGI_ERROR_DEVICE_RESET) {
    device();
    InvalidateRect(window_, nullptr, FALSE);
    return;
  }
  if (frame_ % 120 == 0) std::erase_if(texts_, [&](auto& t) { return t.second->used + 120 < frame_; });
}

// ---- shapes
ID2D1SolidColorBrush* Canvas::brush(Color c) {
  brush_->SetColor(d2(c));
  return brush_.Get();
}

void Canvas::fill(Rect r, Color c, float radius) {
  if (c.a <= 0 || r.w <= 0 || r.h <= 0) return;
  if (radius > 0) dc_->FillRoundedRectangle({d2(r), radius, radius}, brush(c));
  else dc_->FillRectangle(d2(r), brush(c));
}

void Canvas::border(Rect r, Color c, float radius, float width) {
  Rect i = r.inset(width / 2);
  if (i.w <= 0 || i.h <= 0) return;
  if (radius > 0) dc_->DrawRoundedRectangle({d2(i), radius - width / 2, radius - width / 2}, brush(c), width);
  else dc_->DrawRectangle(d2(i), brush(c), width);
}

void Canvas::gradient(Rect r, Color from, Color to, float radius, bool diagonal) {
  D2D1_GRADIENT_STOP s[] = {{0, d2(from)}, {1, d2(to)}};
  ComPtr<ID2D1GradientStopCollection> g;
  ComPtr<ID2D1LinearGradientBrush> b;
  dc_->CreateGradientStopCollection(s, 2, &g);
  float cx = r.x + r.w / 2, cy = r.y + r.h / 2, a = 140 * 3.14159265f / 180, dx = std::sin(a),
      dy = -std::cos(a), half = (std::fabs(r.w * dx) + std::fabs(r.h * dy)) / 2;
  dc_->CreateLinearGradientBrush({diagonal ? D2D1::Point2F(cx - dx * half, cy - dy * half)
      : D2D1::Point2F(cx, r.y), diagonal ? D2D1::Point2F(cx + dx * half, cy + dy * half)
      : D2D1::Point2F(cx, r.b())},
      g.Get(), &b);
  if (b) dc_->FillRoundedRectangle({d2(r), radius, radius}, b.Get());
}

void Canvas::sideways(Rect r, Color from, Color to, float radius) {
  D2D1_GRADIENT_STOP s[] = {{0, d2(from)}, {1, d2(to)}};
  ComPtr<ID2D1GradientStopCollection> g;
  ComPtr<ID2D1LinearGradientBrush> b;
  dc_->CreateGradientStopCollection(s, 2, &g);
  dc_->CreateLinearGradientBrush({{r.x, r.y}, {r.r(), r.y}}, g.Get(), &b);
  if (b) dc_->FillRoundedRectangle({d2(r), radius, radius}, b.Get());
}

void Canvas::rainbow(Rect r, float radius) {
  constexpr unsigned kHues[] = {0xFF0000, 0xFFFF00, 0x00FF00, 0x00FFFF, 0x0000FF, 0xFF00FF, 0xFF0000};
  D2D1_GRADIENT_STOP s[7];
  for (int i = 0; i < 7; i++) s[i] = {static_cast<float>(i) / 6, d2(hex(kHues[i]))};
  ComPtr<ID2D1GradientStopCollection> g;
  ComPtr<ID2D1LinearGradientBrush> b;
  dc_->CreateGradientStopCollection(s, 7, &g);
  dc_->CreateLinearGradientBrush({{r.x, r.y}, {r.r(), r.y}}, g.Get(), &b);
  if (b) dc_->FillRoundedRectangle({d2(r), radius, radius}, b.Get());
}

void Canvas::glow(float x, float y, float rx, float ry, Color c, Rect area) {
  D2D1_GRADIENT_STOP s[] = {{0, d2(c)}, {.7f, {c.r, c.g, c.b, 0}}};
  ComPtr<ID2D1GradientStopCollection> g;
  ComPtr<ID2D1RadialGradientBrush> b;
  dc_->CreateGradientStopCollection(s, 2, &g);
  dc_->CreateRadialGradientBrush(D2D1::RadialGradientBrushProperties({x, y}, {0, 0}, rx, ry), g.Get(), &b);
  if (b) dc_->FillRectangle(d2(area), b.Get());
}

void Canvas::light(float x, float y, float r, float lx, float ly, float far_, Color c) {
  const D2D1_GRADIENT_STOP stops[] = {{0, d2(c)}, {1, {c.r, c.g, c.b, 0}}};
  ComPtr<ID2D1GradientStopCollection> way;
  ComPtr<ID2D1RadialGradientBrush> b;
  dc_->CreateGradientStopCollection(stops, 2, &way);
  dc_->CreateRadialGradientBrush(D2D1::RadialGradientBrushProperties({lx, ly}, {0, 0}, far_, far_), way.Get(),
      &b);
  if (b) dc_->FillEllipse({{x, y}, r, r}, b.Get());
}

void Canvas::shadow(Rect r, float radius, float dy, float blur, Color c) {
  // A blurred box as a stack of rounded frames: close to the page's shadow, and cheap without a GPU.
  int n = std::clamp(static_cast<int>(blur / 2), 2, 10);
  r.y += dy;
  for (int i = 0; i < n; i++) {
    float d = blur / 2 * (1 - 2.f * (i + .5f) / n);
    fill(r.inset(-d), fade(c, 1.f / n), std::max(0.f, radius + d));
  }
}

void Canvas::line(float x1, float y1, float x2, float y2, Color c, float width) {
  if (x1 == x2) fill({x1, y1, width, y2 - y1}, c);
  else if (y1 == y2) fill({x1, y1, x2 - x1, width}, c);
  else dc_->DrawLine({x1, y1}, {x2, y2}, brush(c), width, round_.Get());
}

void Canvas::curve(const std::vector<D2D1_POINT_2F>& at, float base, Color c, float width) {
  if (at.size() < 2) return;
  float high = base;
  for (const auto& p : at) high = std::min(high, p.y);
  // Twice the same way: closed over the base for the fill, open for the line.
  for (const bool filled : {true, false}) {
    ComPtr<ID2D1PathGeometry1> way;
    ComPtr<ID2D1GeometrySink> to;
    if (FAILED(d2d_->CreatePathGeometry(&way)) || FAILED(way->Open(&to))) return;
    to->BeginFigure(filled ? D2D1::Point2F(at[0].x, base) : at[0],
        filled ? D2D1_FIGURE_BEGIN_FILLED : D2D1_FIGURE_BEGIN_HOLLOW);
    to->AddLines(at.data(), static_cast<UINT32>(at.size()));
    if (filled) to->AddLine({at.back().x, base});
    to->EndFigure(filled ? D2D1_FIGURE_END_CLOSED : D2D1_FIGURE_END_OPEN);
    if (FAILED(to->Close())) return;
    if (!filled) {
      dc_->DrawGeometry(way.Get(), brush(c), width, round_.Get());
      continue;
    }
    const D2D1_GRADIENT_STOP stops[] = {{0, {c.r, c.g, c.b, c.a * .22f}}, {1, {c.r, c.g, c.b, c.a * .02f}}};
    ComPtr<ID2D1GradientStopCollection> mix;
    ComPtr<ID2D1LinearGradientBrush> b;
    dc_->CreateGradientStopCollection(stops, 2, &mix);
    dc_->CreateLinearGradientBrush({D2D1::Point2F(0, high), D2D1::Point2F(0, base)}, mix.Get(), &b);
    if (b) dc_->FillGeometry(way.Get(), b.Get());
  }
}

void Canvas::ring(float x, float y, float radius, float width, float part, Color c) {
  if (part <= 0) return;
  if (part >= 1) {
    dc_->DrawEllipse({{x, y}, radius, radius}, brush(c), width);
    return;
  }
  ComPtr<ID2D1PathGeometry> g;
  ComPtr<ID2D1GeometrySink> s;
  d2d_->CreatePathGeometry(&g);
  g->Open(&s);
  float a = part * 6.2831853f;
  s->BeginFigure({x, y - radius}, D2D1_FIGURE_BEGIN_HOLLOW);
  s->AddArc({{x + radius * std::sin(a), y - radius * std::cos(a)}, {radius, radius}, 0,
      D2D1_SWEEP_DIRECTION_CLOCKWISE, part > .5f ? D2D1_ARC_SIZE_LARGE : D2D1_ARC_SIZE_SMALL});
  s->EndFigure(D2D1_FIGURE_END_OPEN);
  s->Close();
  dc_->DrawGeometry(g.Get(), brush(c), width);
}

ID2D1Geometry* Canvas::shape(const char* path) {
  auto& g = shapes_[path];
  if (!g) {
    ComPtr<ID2D1GeometrySink> s;
    d2d_->CreatePathGeometry(&g);
    g->Open(&s);
    PathReader{path, s.Get()}
    .run();
    s->Close();
  }
  return g.Get();
}

void Canvas::icon(Icon i, float x, float y, float size, Color c, float stroke, float turn) {
  auto& r = icons_[mix(mix(static_cast<uint64_t>(i) + 1, bits(size)), bits(stroke))];
  const float s = size / 24;
  if (!r.g)
    dc_->CreateStrokedGeometryRealization(shape(kIconPaths[static_cast<int>(i)]), .1f / (s * scale()),
        stroke, round_.Get(), &r.g);
  D2D1_MATRIX_3X2_F was;
  dc_->GetTransform(&was);
  dc_->SetTransform(D2D1::Matrix3x2F::Rotation(turn, {12, 12}) * D2D1::Matrix3x2F::Scale(s,
      s) * D2D1::Matrix3x2F::Translation(x, y) **D2D1::Matrix3x2F::ReinterpretBaseType(&was));
  if (r.g) dc_->DrawGeometryRealization(r.g.Get(), brush(c));
  dc_->SetTransform(was);
}

void Canvas::logo(float x, float y, float size, const unsigned* colours) {
  if (colours && !*colours) colours = nullptr;
  D2D1_MATRIX_3X2_F was;
  dc_->GetTransform(&was);
  dc_->SetTransform(D2D1::Matrix3x2F::Scale(size / 512, size / 512) * D2D1::Matrix3x2F::Translation(x,
      y) **D2D1::Matrix3x2F::ReinterpretBaseType(&was));
  for (int i = 0; i < 3; i++) {
    const LogoPart& p = kLogo[i];
    auto* g = shape(p.path);
    D2D1_RECT_F b;
    g->GetBounds(nullptr, &b);
    D2D1_GRADIENT_STOP s[] = {{0, d2(hex(colours ? colours[2 * i] : p.from))},
        {1, d2(hex(colours ? colours[2 * i + 1] : p.to))}};
    ComPtr<ID2D1GradientStopCollection> stops;
    ComPtr<ID2D1LinearGradientBrush> br;
    dc_->CreateGradientStopCollection(s, 2, &stops);
    dc_->CreateLinearGradientBrush({{b.left, b.top}, p.vertical ? D2D1::Point2F(b.left, b.bottom)
        : D2D1::Point2F(b.right, b.top)},
        stops.Get(), &br);
    if (br) dc_->FillGeometry(g, br.Get());
  }
  dc_->SetTransform(was);
}

ComPtr<ID2D1Bitmap1> Canvas::bitmap(const void* data, size_t size) {
  ComPtr<ID2D1Bitmap1> b;
  ComPtr<IWICImagingFactory> f;
  ComPtr<IWICStream> s;
  ComPtr<IWICBitmapDecoder> d;
  ComPtr<IWICBitmapFrameDecode> frame;
  ComPtr<IWICFormatConverter> c;
  if (FAILED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&f)))
      || FAILED(f->CreateStream(&s))
      || FAILED(s->InitializeFromMemory(static_cast<BYTE*>(const_cast<void*>(data)),
          static_cast<DWORD>(size))))
    return b;
  if (FAILED(f->CreateDecoderFromStream(s.Get(), nullptr, WICDecodeMetadataCacheOnDemand, &d))
      || FAILED(d->GetFrame(0, &frame)))
    return b;
  // Only ever shown small: decode to at most 1200 pixels, so a huge photo does not stay in memory.
  UINT w = 0, h = 0;
  frame->GetSize(&w, &h);
  ComPtr<IWICBitmapSource> src = frame;
  if (!w || !h) return b;
  if (UINT m = std::max(w, h); m > 1200) {
    ComPtr<IWICBitmapScaler> z;
    if (SUCCEEDED(f->CreateBitmapScaler(&z))
        && SUCCEEDED(z->Initialize(frame.Get(), std::max(1u, w * 1200 / m), std::max(1u, h * 1200 / m),
            WICBitmapInterpolationModeFant)))
      src = z;
  }
  if (SUCCEEDED(f->CreateFormatConverter(&c))
      && SUCCEEDED(c->Initialize(src.Get(), GUID_WICPixelFormat32bppPBGRA, WICBitmapDitherTypeNone, nullptr,
          0, WICBitmapPaletteTypeCustom)))
    dc_->CreateBitmapFromWicBitmap(c.Get(), nullptr, &b);
  return b;
}

void Canvas::image(ID2D1Bitmap1* b, Rect r, float radius) {
  if (!b) return;
  ComPtr<ID2D1BitmapBrush1> br;
  D2D1_SIZE_F s = b->GetSize();
  dc_->CreateBitmapBrush(b,
      D2D1::BitmapBrushProperties1(D2D1_EXTEND_MODE_CLAMP, D2D1_EXTEND_MODE_CLAMP,
          D2D1_INTERPOLATION_MODE_LINEAR),
      D2D1::BrushProperties(1,
          D2D1::Matrix3x2F::Scale(r.w / s.width, r.h / s.height) * D2D1::Matrix3x2F::Translation(r.x, r.y)),
      &br);
  if (br) dc_->FillRoundedRectangle({d2(r), radius, radius}, br.Get());
}

void Canvas::clip(Rect r) {
  r = r.both(clipped());
  clips_.push_back(r);
  dc_->PushAxisAlignedClip(d2(r), D2D1_ANTIALIAS_MODE_ALIASED);
}

void Canvas::unclip() {
  clips_.pop_back();
  dc_->PopAxisAlignedClip();
}

// ---- text
IDWriteTextFormat3* Canvas::format(const Type& t) {
  auto& f = formats_[mix(mix(static_cast<uint64_t>(t.face) + 1, static_cast<uint64_t>(t.weight)),
      bits(t.size))];
  if (!f) {
    DWRITE_FONT_AXIS_VALUE a[2];
    int n = axes(t, a);
    const bool own = t.face == Face::display && own_;
    dw_->CreateTextFormat(own ? ownName_.c_str() : t.face == Face::mono ? kMono : kBody, own ? own_.Get()
        : system_.Get(), a, n, t.size, L"en-us", &f);
  }
  return f.Get();
}

Text& Canvas::text(std::string_view s, const Type& t, float width, int maxLines,
    const std::vector<Span>& spans) {
  // The common case, a line already known, costs one hash and no conversion.
  uint64_t k = mix(mix(mix(mix(mix(hash(s), bits(t.size)), static_cast<uint64_t>(t.weight) * 8 + t.tabular * 4
      +static_cast<uint64_t>(t.face)),
      bits(t.line)),
      bits(t.spacing)),
      mix(bits(width), static_cast<uint64_t>(maxLines) + 1));
  for (auto& p : spans)
    k = mix(mix(mix(k, (static_cast<uint64_t>(p.at) << 32) | p.len), static_cast<uint64_t>(p.weight) * 32
        +p.italic * 16 + p.mono * 8 + p.underline * 4 + p.chip * 2 + p.coloured),
        bits(p.color.r) ^ (bits(p.color.g) << 20) ^ (bits(p.color.b) << 40) ^ bits(p.color.a));
  auto& slot = texts_[k];
  if (slot) {
    slot->used = frame_;
    return *slot;
  }
  slot = std::make_unique<Text>();
  Text& x = *slot;
  x.text = wide(s);
  x.spans = spans;
  x.used = frame_;
  ComPtr<IDWriteTextLayout> plain;
  const float line = t.line > 0 ? t.line : t.size * 1.5f;
  auto* f = format(t);
  const auto len = static_cast<UINT32>(x.text.size());
  // The gap behind the last letter is not seen, so it does not count: not in measure(), and not for cutting off.
  const float gap = t.spacing > 0 ? t.spacing : 0, room = maxLines == 1 ? width + gap : width;
  if (!f || FAILED(dw_->CreateTextLayout(x.text.c_str(), len, f, room, 100000, &plain))
      || FAILED(plain.As(&x.layout)))
    return x;
  auto& m = metrics_[static_cast<int>(t.face)];
  if (!m.height) {
    ComPtr<IDWriteTextLayout> probe;
    DWRITE_LINE_METRICS lm{};
    UINT32 n = 0;
    dw_->CreateTextLayout(L"x", 1, f, 1000, 1000, &probe);
    probe->GetLineMetrics(&lm, 1, &n);
    m = {lm.baseline / t.size, lm.height / t.size};
  }
  auto* l = x.layout.Get();
  l->SetLineSpacing(DWRITE_LINE_SPACING_METHOD_UNIFORM, line, (line - m.height * t.size) / 2
      +m.ascent * t.size);
  if (t.tabular) {
    static ComPtr<IDWriteTypography> figures;
    if (!figures && SUCCEEDED(dw_->CreateTypography(&figures)))
      figures->AddFontFeature({DWRITE_FONT_FEATURE_TAG_TABULAR_FIGURES, 1});
    l->SetTypography(figures.Get(), {0, len});
  }
  if (t.spacing) l->SetCharacterSpacing(0, t.spacing, 0, {0, len});
  for (auto& p : spans) {
    DWRITE_TEXT_RANGE r{p.at, p.len};
    Type st = t;
    if (p.weight) st.weight = p.weight;
    if (p.mono) {
      st.face = Face::mono;
      st.size = t.size * .93f;
    }
    if (p.mono) {
      l->SetFontCollection(system_.Get(), r);
      l->SetFontFamilyName(kMono, r);
      l->SetFontSize(st.size, r);
    }
    if (p.weight || p.mono) {
      DWRITE_FONT_AXIS_VALUE a[2];
      int n = axes(st, a);
      l->SetFontAxisValues(a, n, r);
    }
    if (p.italic) { l->SetFontStyle(DWRITE_FONT_STYLE_ITALIC, r); }
    if (p.underline) l->SetUnderline(TRUE, r);
    if (p.coloured) {
      ComPtr<ID2D1SolidColorBrush> b;
      dc_->CreateSolidColorBrush(d2(p.color), &b);
      l->SetDrawingEffect(b.Get(), r);
    }
  }
  if (width >= kAnyWidth) l->SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP);
  else if (maxLines == 1) {
    l->SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP);
    ComPtr<IDWriteInlineObject> dots;
    dw_->CreateEllipsisTrimmingSign(f, &dots);
    DWRITE_TRIMMING tr{DWRITE_TRIMMING_GRANULARITY_CHARACTER, 0, 0};
    l->SetTrimming(&tr, dots.Get());
  } else l->SetWordWrapping(DWRITE_WORD_WRAPPING_EMERGENCY_BREAK);
  DWRITE_TEXT_METRICS tm{};
  l->GetMetrics(&tm);
  if (maxLines > 1 && static_cast<int>(tm.lineCount) > maxLines) {
    // Cut after the last line that fits, as -webkit-line-clamp does: shorten the text until "…" fits on that line too.
    std::vector<DWRITE_LINE_METRICS> lines(tm.lineCount);
    UINT32 n = 0;
    l->GetLineMetrics(lines.data(), tm.lineCount, &n);
    size_t keep = 0;
    for (int i = 0; i < maxLines; i++) keep += lines[i].length;
    std::wstring w = x.text.substr(0, keep);
    for (;;) {
      while (!w.empty() && iswspace(w.back())) w.pop_back();
      Text& c = text(utf8(w) + "\u2026", t, width, 0, spans);
      if (c.lines <= maxLines || w.empty()) {
        Text copy = c;
        copy.cut = true;
        copy.used = frame_;
        auto& again = texts_[k];
        *again = copy;
        return *again;
      }
      w.pop_back();
      if (!w.empty() && w.back() >= 0xD800 && w.back() < 0xDC00) w.pop_back();
    }
  }
  x.w = std::min(width, tm.widthIncludingTrailingWhitespace - gap);
  x.lines = static_cast<int>(tm.lineCount);
  x.h = tm.lineCount * line;
  DWRITE_LINE_METRICS first{};
  UINT32 lines = 0;
  l->GetLineMetrics(&first, 1, &lines);  // the width is no sign: it is that of the shortened line
  x.cut = maxLines == 1 && first.isTrimmed;
  return x;
}

Text& Canvas::text(const std::wstring& s, const Type& t, float width, int maxLines,
    const std::vector<Span>& spans) {
  return text(utf8(s), t, width, maxLines, spans);
}

void Canvas::draw(Text& t, float x, float y, Color c) {
  if (!t.layout) return;
  if (watch) watch(t, x, y);
  drawn(t, x, y);
  for (auto& p : t.spans) if (p.chip) {  // the box behind `code` words
    DWRITE_HIT_TEST_METRICS m[16];
    UINT32 n = 0;
    if (SUCCEEDED(t.layout->HitTestTextRange(p.at, p.len, x, y, m, 16, &n))) for (UINT32 i = 0; i < n; i++)
      fill({m[i].left - 4, m[i].top + 1, m[i].width + 8, m[i].height - 2}, fade(c, .07f), 5);
  }
  dc_->DrawTextLayout({x, y}, t.layout.Get(), brush(c), D2D1_DRAW_TEXT_OPTIONS_ENABLE_COLOR_FONT);
}

float Canvas::label(std::string_view s, float x, float y, const Type& t, Color c, float width) {
  Text& l = text(s, t, width, width < kAnyWidth ? 1 : 0);
  draw(l, x, y, c);
  return l.w;
}

}  // namespace ui
