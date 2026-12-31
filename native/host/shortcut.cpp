#include "shortcut.h"

#include <windows.h>

#include <shlobj.h>
#include <wrl/client.h>

#include <cstdint>
#include <cstdio>

#include "os.h"

using Microsoft::WRL::ComPtr;
using std::string;
using std::wstring;

namespace {
// Windows remembers the picture of a file by its name, so another picture gets another name.
wstring nameOf(const string& ico) {
  uint64_t h = 14695981039346656037ull;
  for (const char c : ico) h = (h ^ static_cast<unsigned char>(c)) * 1099511628211ull;
  wchar_t name[32];
  swprintf_s(name, L"icon-%016llx.ico", h);
  return name;
}
bool isOurs(const wstring& name) { return name.starts_with(L"icon-") && name.ends_with(L".ico"); }

bool dress(const wstring& shortcut, const wstring& program, const wstring& icon) {
  ComPtr<IShellLinkW> s;
  ComPtr<IPersistFile> f;
  wchar_t target[4096] = L"", now[4096] = L"";
  int index = 0;
  if (!os::isFile(shortcut)
      || FAILED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&s)))
      || FAILED(s.As(&f)) || FAILED(f->Load(shortcut.c_str(), STGM_READWRITE))
      || FAILED(s->GetPath(target, ARRAYSIZE(target), nullptr, SLGP_RAWPATH)) || !os::sameText(target, program))
    return false;
  s->GetIconLocation(now, ARRAYSIZE(now), &index);
  if (os::sameText(now, icon)) return false;
  if (FAILED(s->SetIconLocation(icon.c_str(), 0)) || FAILED(f->Save(shortcut.c_str(), TRUE))) return false;
  SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSH, shortcut.c_str(), nullptr);
  return true;
}
}  // namespace

bool dressShortcuts(const std::vector<wstring>& shortcuts, const wstring& program, const wstring& folder,
    const string& ico) {
  const wstring icon = os::join(folder, nameOf(ico));
  if (!os::isFile(icon) && !os::writeFile(icon, ico)) return false;
  bool changed = false;
  for (const wstring& s : shortcuts) changed |= dress(s, program, icon);
  for (const os::Entry& e : os::list(folder)) {
    if (isOurs(e.name) && !os::sameText(os::join(folder, e.name), icon)) os::removeFile(os::join(folder, e.name));
  }
  return changed;
}

void renewButton(HWND window) {
  ComPtr<ITaskbarList> bar;
  if (!IsWindowVisible(window) || FAILED(CoCreateInstance(CLSID_TaskbarList, nullptr, CLSCTX_INPROC_SERVER,
      IID_PPV_ARGS(&bar))) || FAILED(bar->HrInit())) return;
  bar->DeleteTab(window);
  bar->AddTab(window);
  if (GetForegroundWindow() == window) bar->ActivateTab(window);
}
