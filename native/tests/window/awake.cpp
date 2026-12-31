// Keeps the graphics driver awake while something is measured: awake.exe [seconds]. When the graphics chip has nothing
// to do, the driver puts it to sleep, and for up to 1.4 seconds every program that wants to show a window has to wait.
// That says nothing about the program. A tiny task every 50 ms prevents it.
#include <d3d11.h>
#include <windows.h>
#include <wrl/client.h>

#include <cstdio>
#include <cstdlib>

int main(int argc, char** argv) {
  using Microsoft::WRL::ComPtr;
  const double seconds = argc > 1 ? atof(argv[1]) : 60;
  ComPtr<ID3D11Device> device;
  ComPtr<ID3D11DeviceContext> context;
  if (FAILED(D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, 0, nullptr, 0, D3D11_SDK_VERSION, &device,
          nullptr, &context))) {
    return puts("there is no graphics chip to keep awake"), 1;
  }
  const CD3D11_TEXTURE2D_DESC size(DXGI_FORMAT_R8G8B8A8_UNORM, 128, 128, 1, 1, D3D11_BIND_RENDER_TARGET);
  ComPtr<ID3D11Texture2D> picture;
  ComPtr<ID3D11RenderTargetView> view;
  if (FAILED(device->CreateTexture2D(&size, nullptr, &picture))
      || FAILED(device->CreateRenderTargetView(picture.Get(), nullptr, &view))) {
    return 1;
  }
  puts("awake");
  fflush(stdout);
  const ULONGLONG end = GetTickCount64() + static_cast<ULONGLONG>(seconds * 1000);
  while (GetTickCount64() < end) {
    const float colour[] = {0, 0, 0, 1};
    context->ClearRenderTargetView(view.Get(), colour);
    context->Flush();
    Sleep(50);
  }
  return 0;
}
