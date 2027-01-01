#include "system.h"
#include "os.h"
#include <shellapi.h>
#include <shlobj.h>
#include <shobjidl.h>
#include <wincodec.h>
#include <wrl/client.h>
#include <algorithm>
#include <deque>
#include <memory>
#include <mutex>
using Microsoft::WRL::ComPtr;
using std::string;
using std::wstring;
namespace sys {
HWND window = nullptr;
// Windows drops messages when ten thousand are waiting, so the work waits here, and a message only says that there is
// some.
namespace {
std::mutex g_lock;
std::deque<Task> g_waiting;
}  // namespace

void post(Task t) {
  std::lock_guard lock(g_lock);
  g_waiting.push_back(std::move(t));
  if (g_waiting.size() == 1 && window) PostMessageW(window, kPosted, 0, 0);
}

bool runPosted() {
  size_t left;
  {
    std::lock_guard lock(g_lock);
    left = g_waiting.size();
  }
  bool any = false;
  for (; left > 0; left--) {
    Task next;
    {
      std::lock_guard lock(g_lock);
      if (g_waiting.empty()) break;
      next = std::move(g_waiting.front());
      g_waiting.pop_front();
      // It may open a dialog, which has a loop of its own: the rest must go on there.
      if (!g_waiting.empty() && window) PostMessageW(window, kPosted, 0, 0);
    }
    next();
    any = true;
  }
  return any;
}

bool runPosted(int ms, const std::function<bool()>& enough) {
  for (const ULONGLONG until = GetTickCount64() + ms; !enough();) {
    if (runPosted()) continue;
    if (GetTickCount64() >= until) return false;
    Sleep(1);
  }
  return true;
}

static wstring g_trace;
static const ULONGLONG g_start = GetTickCount64();
void setTrace(const wstring& file) { if (!os::env(L"SUPER_ULTRA_TRACE").empty()) g_trace = file; }
void trace(const char* what) {
  if (g_trace.empty()) return;
  // Since the process started, so the loader's time counts too.
  FILETIME made, x, y, z, now;
  GetProcessTimes(GetCurrentProcess(), &made, &x, &y, &z);
  GetSystemTimePreciseAsFileTime(&now);
  auto t = [](FILETIME f) { return static_cast<long long>(f.dwHighDateTime) << 32 | f.dwLowDateTime; };
  HANDLE f = CreateFileW(g_trace.c_str(), FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr,
      OPEN_ALWAYS, 0, nullptr);
  if (f == INVALID_HANDLE_VALUE) return;
  string line = std::to_string((t(now) - t(made)) / 10000) + " ms " + what + "\r\n";
  DWORD n;
  WriteFile(f, line.data(), static_cast<DWORD>(line.size()), &n, nullptr);
  CloseHandle(f);
}

void copyText(const wstring& t) {
  if (!OpenClipboard(window)) return;
  EmptyClipboard();
  const size_t bytes = (t.size() + 1) * sizeof(wchar_t);
  const HGLOBAL h = GlobalAlloc(GMEM_MOVEABLE, bytes);
  void* to = h ? GlobalLock(h) : nullptr;
  if (to) {
    memcpy(to, t.c_str(), bytes);
    GlobalUnlock(h);
  }
  if (h && (!to || !SetClipboardData(CF_UNICODETEXT, h))) GlobalFree(h);
  CloseClipboard();
}

wstring pasteText() {
  wstring s;
  if (!OpenClipboard(window)) return s;
  HANDLE h = GetClipboardData(CF_UNICODETEXT);
  if (auto* p = h ? static_cast<const wchar_t*>(GlobalLock(h)) : nullptr) {
    size_t most = GlobalSize(h) / sizeof(wchar_t);
    s.assign(p, wcsnlen(p, most));
    GlobalUnlock(h);
  }
  CloseClipboard();
  s.erase(std::remove(s.begin(), s.end(), L'\r'), s.end());
  return s;
}

bool pasteImage(string& png) {
  png.clear();
  if (!OpenClipboard(window)) return false;
  UINT own = RegisterClipboardFormatW(L"PNG");
  if (HANDLE h = GetClipboardData(own)) if (auto* p = static_cast<const char*>(GlobalLock(h))) {
    png.assign(p, GlobalSize(h));
    GlobalUnlock(h);
  }
  if (png.empty()) if (auto bmp = static_cast<HBITMAP>(GetClipboardData(CF_BITMAP))) {
    ComPtr<IWICImagingFactory> wic;
    ComPtr<IWICBitmap> b;
    ComPtr<IStream> s;
    ComPtr<IWICBitmapEncoder> e;
    ComPtr<IWICBitmapFrameEncode> f;
    HGLOBAL mem = nullptr;
    STATSTG st{};
    if (SUCCEEDED(CoCreateInstance(CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER,
        IID_PPV_ARGS(&wic)))
        && SUCCEEDED(wic->CreateBitmapFromHBITMAP(bmp, nullptr, WICBitmapIgnoreAlpha, &b))
        && SUCCEEDED(CreateStreamOnHGlobal(nullptr, TRUE, &s))
        && SUCCEEDED(wic->CreateEncoder(GUID_ContainerFormatPng, nullptr, &e))
        && SUCCEEDED(e->Initialize(s.Get(), WICBitmapEncoderNoCache))
        && SUCCEEDED(e->CreateNewFrame(&f, nullptr)) && SUCCEEDED(f->Initialize(nullptr))
        && SUCCEEDED(f->WriteSource(b.Get(), nullptr)) && SUCCEEDED(f->Commit()) && SUCCEEDED(e->Commit())
        && SUCCEEDED(s->Stat(&st, STATFLAG_NONAME)) && SUCCEEDED(GetHGlobalFromStream(s.Get(), &mem)))
      if (auto* p = static_cast<const char*>(GlobalLock(mem))) {
        png.assign(p, static_cast<size_t>(st.cbSize.QuadPart));
        GlobalUnlock(mem);
      }
  }
  CloseClipboard();
  return !png.empty();
}

Json fileDialog(const Json& a, bool save) {
  Json paths = Json::array();
  ComPtr<IFileDialog> d;
  if (SUCCEEDED(CoCreateInstance(save ? CLSID_FileSaveDialog : CLSID_FileOpenDialog, nullptr,
      CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&d)))) {
    DWORD o = 0;
    d->GetOptions(&o);
    o |= FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR;
    if (a["directory"].boolean()) o |= FOS_PICKFOLDERS;
    if (a["multi"].boolean()) o |= FOS_ALLOWMULTISELECT;
    d->SetOptions(o);
    if (auto t = os::wide(a["title"].string()); !t.empty()) d->SetTitle(t.c_str());
    std::vector<std::pair<wstring, wstring>> names;
    std::vector<COMDLG_FILTERSPEC> specs;
    for (auto& f : a["filters"].items()) {
      wstring p;
      for (auto& e : f["extensions"].items()) p += (p.empty() ? L"*." : L";*.") + os::wide(e.string());
      if (!p.empty()) names.emplace_back(os::wide(f["name"].string()), p);
    }
    for (auto& n : names) specs.push_back({n.first.c_str(), n.second.c_str()});
    if (!specs.empty()) {
      d->SetFileTypes(static_cast<UINT>(specs.size()), specs.data());
      if (save) d->SetDefaultExtension(names[0].second.substr(2, names[0].second.find(L';') - 2).c_str());
    }
    if (auto p = os::wide(a["defaultPath"].string()); !p.empty()) {
      wstring dir = p, name;
      if (!os::isFolder(p)) {
        auto cut = p.find_last_of(L"\\/");
        name = cut == wstring::npos ? p : p.substr(cut + 1);
        dir = cut == wstring::npos ? L"" : p.substr(0, cut);
      }
      ComPtr<IShellItem> item;
      if (!dir.empty() && SUCCEEDED(SHCreateItemFromParsingName(dir.c_str(), nullptr, IID_PPV_ARGS(&item))))
        d->SetFolder(item.Get());
      if (!name.empty()) d->SetFileName(name.c_str());
    }
    if (d->Show(window) == S_OK) {
      auto add = [&](IShellItem* i) {
        PWSTR p = nullptr;
        if (SUCCEEDED(i->GetDisplayName(SIGDN_FILESYSPATH, &p))) paths.push(os::utf8(p));
        CoTaskMemFree(p);
      };
      ComPtr<IFileOpenDialog> od;
      if (!save && SUCCEEDED(d.As(&od))) {
        ComPtr<IShellItemArray> all;
        DWORD n = 0;
        if (SUCCEEDED(od->GetResults(&all))) {
          all->GetCount(&n);
          for (DWORD i = 0; i < n; i++) {
            ComPtr<IShellItem> it;
            if (SUCCEEDED(all->GetItemAt(i, &it))) add(it.Get());
          }
        }
      } else {
        ComPtr<IShellItem> it;
        if (SUCCEEDED(d->GetResult(&it))) add(it.Get());
      }
    }
  }
  bool none = paths.items().empty();
  return Json::object({{"canceled", none}, {"filePaths", std::move(paths)}});
}

// The app's link policy has already said yes. This is the second lock: no files, no programs.
bool confirm(const wstring& text) {
  return MessageBoxW(window, text.c_str(), kTitle, MB_OKCANCEL | MB_ICONQUESTION) == IDOK;
}

}  // namespace sys
