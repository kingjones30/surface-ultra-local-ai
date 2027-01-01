// Uses the app's window the way a screen reader does (Windows UI Automation) and checks what is there. What this
// program can find and press, a blind user can too.
//   drive PID SCRIPT.txt          one command per line; # starts a comment; stops at the first that fails
//
//   wait NAME [seconds]           until something with this name is there ("Name" as a whole; ~part for a part of it)
//   gone NAME [seconds]           until nothing has it any more
//   click NAME                    presses it: a button, a link, a tab, a switch, an entry of an open list
//   open NAME                     presses it unless it is open already
//   point NAME                    the same with the mouse
//   set NAME = TEXT               types into a box
//   value NAME = TEXT             the box, list, switch or bar shows this
//   pick NAME = TEXT              opens a list and picks an entry
//   focus NAME | focused NAME
//   key NAME                      tab, enter, escape, space, up, down, home, end, f6, plus, minus, 0, k; ctrl+NAME
//   tray                          clicks the icon beside the clock; what follows is about the panel that opens
//   window                        back to the window
//   size WIDTH HEIGHT             of the window, in CSS pixels
//   shot FILE.png | tree | sleep MS
//   letters NAME                  each word of a text can be pointed at and has its own place (Narrator, Magnifier)
//   audit                         everything that can be used has a name, is on the window, and Tab reaches it;
//                                 nothing lies half on top of something else
#include <windows.h>

#include <algorithm>

#include <objidl.h>
#include <shellapi.h>

namespace Gdiplus {  // its header counts on names that windows.h no longer makes
using std::max;
using std::min;
}
#include <gdiplus.h>
#include <uiautomation.h>
#include <wrl/client.h>

#include <cstdio>
#include <fstream>
#include <functional>
#include <set>
#include <string>
#include <vector>

using Microsoft::WRL::ComPtr;
using std::string;
using std::wstring;

namespace {

HWND g_window = nullptr;
ComPtr<IUIAutomation> g_uia;
ComPtr<IUIAutomationCacheRequest> g_cache;

string utf8(const wchar_t* s) {
  if (!s) return {};
  string o(WideCharToMultiByte(CP_UTF8, 0, s, -1, nullptr, 0, nullptr, nullptr), 0);
  WideCharToMultiByte(CP_UTF8, 0, s, -1, o.data(), static_cast<int>(o.size()), nullptr, nullptr);
  o.resize(o.size() - 1);
  return o;
}
wstring wide(const string& s) {
  wstring o(MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0), 0);
  MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), o.data(), static_cast<int>(o.size()));
  return o;
}

struct Thing {
  ComPtr<IUIAutomationElement> e;
  string name, value;
  int type = 0;
  bool usable = false, enabled = false, off = false;
  RECT at{};
};

string text(IUIAutomationElement* e, PROPERTYID id) {
  VARIANT v;
  VariantInit(&v);
  string out;
  if (SUCCEEDED(e->GetCachedPropertyValue(id, &v)) && v.vt == VT_BSTR) out = utf8(v.bstrVal);
  VariantClear(&v);
  return out;
}

std::vector<Thing> things() {
  std::vector<Thing> out;
  ComPtr<IUIAutomationElement> root;
  ComPtr<IUIAutomationCondition> all;
  ComPtr<IUIAutomationElementArray> list;
  g_uia->get_RawViewCondition(&all);
  if (FAILED(g_uia->ElementFromHandle(g_window, &root)) || !root) return out;
  if (FAILED(root->FindAllBuildCache(TreeScope_Descendants, all.Get(), g_cache.Get(), &list)) || !list) return out;
  int count = 0;
  list->get_Length(&count);
  for (int i = 0; i < count; i++) {
    Thing t;
    list->GetElement(i, &t.e);
    BOOL b = FALSE;
    CONTROLTYPEID type = 0;
    t.name = text(t.e.Get(), UIA_NamePropertyId);
    t.value = text(t.e.Get(), UIA_ValueValuePropertyId);
    t.e->get_CachedControlType(&type);
    t.type = type;
    t.e->get_CachedIsKeyboardFocusable(&b);
    t.usable = b;
    t.e->get_CachedIsEnabled(&b);
    t.enabled = b;
    t.e->get_CachedIsOffscreen(&b);
    t.off = b;
    t.e->get_CachedBoundingRectangle(&t.at);
    VARIANT v;
    VariantInit(&v);
    if (SUCCEEDED(t.e->GetCachedPropertyValue(UIA_ToggleToggleStatePropertyId, &v)) && v.vt == VT_I4 && t.value.empty()
        && (type == UIA_CheckBoxControlTypeId || type == UIA_ButtonControlTypeId)) {
      BOOL can = FALSE;
      ComPtr<IUIAutomationTogglePattern> p;
      t.e->GetCurrentPatternAs(UIA_TogglePatternId, IID_PPV_ARGS(&p));
      can = p != nullptr;
      if (can) t.value = v.lVal == ToggleState_On ? "on" : "off";
    }
    VariantClear(&v);
    // Windows adds its own title bar buttons for every window; they are not the app's.
    if (text(t.e.Get(), UIA_FrameworkIdPropertyId) == "Super Ultra") out.push_back(std::move(t));
  }
  return out;
}

bool match(const Thing& t, const string& name) {
  return name[0] == '~' ? t.name.find(name.substr(1)) != string::npos : t.name == name;
}
// What can be used comes before plain text with the same name.
bool find(const string& name, Thing& out, int type = 0) {
  bool found = false;
  for (Thing& t : things()) {
    if (type && t.type != type) continue;
    if (!match(t, name) || (found && !(t.usable && !out.usable))) continue;
    out = std::move(t);
    found = true;
  }
  return found;
}
bool within(double seconds, const std::function<bool()>& ok) {
  const ULONGLONG until = GetTickCount64() + static_cast<ULONGLONG>(seconds * 1000);
  do {
    if (ok()) return true;
    Sleep(80);
  } while (GetTickCount64() < until);
  return false;
}

bool click(const Thing& t) {
  ComPtr<IUIAutomationInvokePattern> invoke;
  ComPtr<IUIAutomationTogglePattern> toggle;
  ComPtr<IUIAutomationExpandCollapsePattern> expand;
  t.e->GetCurrentPatternAs(UIA_InvokePatternId, IID_PPV_ARGS(&invoke));
  if (invoke) return SUCCEEDED(invoke->Invoke());
  t.e->GetCurrentPatternAs(UIA_TogglePatternId, IID_PPV_ARGS(&toggle));
  if (toggle) return SUCCEEDED(toggle->Toggle());
  t.e->GetCurrentPatternAs(UIA_ExpandCollapsePatternId, IID_PPV_ARGS(&expand));
  if (!expand) return false;
  ExpandCollapseState now = ExpandCollapseState_Collapsed;
  expand->get_CurrentExpandCollapseState(&now);
  return SUCCEEDED(now == ExpandCollapseState_Collapsed ? expand->Expand() : expand->Collapse());
}
bool point(const Thing& t) {
  POINT p{(t.at.left + t.at.right) / 2, (t.at.top + t.at.bottom) / 2};
  ScreenToClient(g_window, &p);
  const LPARAM l = MAKELPARAM(p.x, p.y);
  PostMessageW(g_window, WM_MOUSEMOVE, 0, l);
  PostMessageW(g_window, WM_LBUTTONDOWN, MK_LBUTTON, l);
  return PostMessageW(g_window, WM_LBUTTONUP, 0, l);
}

bool picture(const wstring& file) {
  RECT r;
  GetWindowRect(g_window, &r);
  const HDC screen = GetDC(nullptr), dc = CreateCompatibleDC(screen);
  const HBITMAP bitmap = CreateCompatibleBitmap(screen, r.right - r.left, r.bottom - r.top);
  SelectObject(dc, bitmap);
  const bool ok = PrintWindow(g_window, dc, 2 /* PW_RENDERFULLCONTENT */);
  const CLSID png{0x557CF406, 0x1A04, 0x11D3, {0x9A, 0x73, 0x00, 0x00, 0xF8, 0x1E, 0xF3, 0x2E}};
  const bool saved = Gdiplus::Bitmap(bitmap, nullptr).Save(file.c_str(), &png) == Gdiplus::Ok;
  DeleteDC(dc);
  DeleteObject(bitmap);
  ReleaseDC(nullptr, screen);
  return ok && saved;
}

const char* typeName(int type) {
  switch (type) {
    case UIA_ButtonControlTypeId: return "button";
    case UIA_HyperlinkControlTypeId: return "link";
    case UIA_TabItemControlTypeId: return "tab";
    case UIA_CheckBoxControlTypeId: return "check";
    case UIA_EditControlTypeId: return "edit";
    case UIA_ComboBoxControlTypeId: return "list";
    case UIA_ListItemControlTypeId: return "item";
    case UIA_ImageControlTypeId: return "picture";
    case UIA_ProgressBarControlTypeId: return "progress";
    case UIA_TextControlTypeId: return "text";
    case UIA_GroupControlTypeId: return "AREA";
    case UIA_WindowControlTypeId: return "DIALOG";
  }
  return "other";
}
void tree() {
  for (const Thing& t : things()) {
    const string help = text(t.e.Get(), UIA_HelpTextPropertyId);
    printf("%-8s %s%s%s%s%s%s\n", typeName(t.type), t.name.c_str(), help.empty() ? "" : (" [" + help + "]").c_str(),
        t.value.empty() ? "" : " = ", t.value.substr(0, 200).c_str(), t.enabled ? "" : " (disabled)", t.off
        ? " (scrolled away)" : "");
  }
}

// The window asks Windows whether Ctrl is down, so for that moment both threads share one state of the keys.
bool press(int vk, bool ctrl) {
  const DWORD theirs = GetWindowThreadProcessId(g_window, nullptr), mine = GetCurrentThreadId();
  BYTE before[256], now[256];
  if (ctrl) {
    if (!AttachThreadInput(mine, theirs, TRUE) || !GetKeyboardState(before)) return false;
    memcpy(now, before, sizeof now);
    now[VK_CONTROL] = 0x80;
    SetKeyboardState(now);
  }
  const bool sent = SendMessageW(g_window, WM_KEYDOWN, vk, 0) == 0;
  if (ctrl) {
    SetKeyboardState(before);
    AttachThreadInput(mine, theirs, FALSE);
  }
  return sent;
}

// Every word of a text has a place of its own inside the box, and pointing at its middle finds that word again.
bool letters(const Thing& t) {
  ComPtr<IUIAutomationTextPattern> p;
  ComPtr<IUIAutomationTextRange> word;
  t.e->GetCurrentPatternAs(UIA_TextPatternId, IID_PPV_ARGS(&p));
  if (!p || FAILED(p->get_DocumentRange(&word))) return false;
  word->ExpandToEnclosingUnit(TextUnit_Word);
  int words = 0;
  for (int moved = 1; moved > 0; word->Move(TextUnit_Word, 1, &moved)) {
    SAFEARRAY* boxes = nullptr;
    RECT* r = nullptr;
    int count = 0;
    if (FAILED(word->GetBoundingRectangles(&boxes)) || !boxes) return false;
    g_uia->SafeArrayToRectNativeArray(boxes, &r, &count);
    SafeArrayDestroy(boxes);
    if (!r || count < 1) return printf("  a word without a place\n"), false;
    const RECT at = r[0];
    CoTaskMemFree(r);
    RECT both;
    if (!IntersectRect(&both, &at, &t.at) || EqualRect(&both, &t.at))
      return printf("  a word is not in its box\n"), false;
    ComPtr<IUIAutomationTextRange> found;
    BOOL same = FALSE;
    const POINT middle{(at.left * 2 + at.right) / 3, (at.top + at.bottom) / 2};
    if (FAILED(p->RangeFromPoint(middle, &found)) || !found) return false;
    found->ExpandToEnclosingUnit(TextUnit_Word);
    found->Compare(word.Get(), &same);
    if (!same) return printf("  pointing at word %d finds another one\n", words + 1), false;
    words++;
  }
  printf("  %d words\n", words);
  return words > 0;
}

// Inside each other is fine (a button in a row of a list); half on top of each other never is.
bool collide(const RECT& a, const RECT& b) {
  constexpr LONG kTouch = 6;  // the lines of a text are a little taller than its letters
  RECT both;
  if (!IntersectRect(&both, &a, &b)) return false;
  if (both.right - both.left <= kTouch || both.bottom - both.top <= kTouch) return false;
  return !EqualRect(&both, &a) && !EqualRect(&both, &b);
}

bool audit() {
  bool ok = true;
  const auto bad = [&](const string& why) {
    printf("  audit: %s\n", why.c_str());
    ok = false;
  };
  RECT w;
  GetWindowRect(g_window, &w);
  int controls = 0;
  std::set<string> want;
  const std::vector<Thing> all = things();
  for (size_t i = 0; i < all.size(); i++) {
    for (size_t k = i + 1; k < all.size(); k++) {
      const Thing &a = all[i], &b = all[k];
      if (a.off || b.off || !(a.usable || a.type == UIA_TextControlTypeId)
          || !(b.usable || b.type == UIA_TextControlTypeId))
        continue;
      if (collide(a.at, b.at)) bad("\"" + a.name + "\" lies on \"" + b.name + "\"");
    }
  }
  for (const Thing& t : all) {
    if (!t.usable) continue;
    controls++;
    if (t.name.empty())
      bad(string("a ") + typeName(t.type) + " without a name at " + std::to_string(t.at.left - w.left) + ","
          + std::to_string(t.at.top - w.top));
    if (!t.off && (t.at.right <= t.at.left || t.at.left < w.left - 1 || t.at.right > w.right + 1))
      bad(t.name + " is outside the window");
    if (t.enabled) want.insert(t.name);
  }
  // Tab goes all the way round. A long list shows more of itself on the way, so this ends when nothing new has come
  // for as many steps as there were controls.
  std::set<string> got;
  size_t known = 0;
  for (int i = 0, idle = 0; i < 1000 && idle < controls + 2; i++) {
    idle = got.size() == known ? idle + 1 : 0;
    known = got.size();
    PostMessageW(g_window, WM_KEYDOWN, VK_TAB, 0);
    PostMessageW(g_window, WM_NULL, 0, 0);
    SendMessageW(g_window, WM_NULL, 0, 0);
    ComPtr<IUIAutomationElement> e;
    BSTR name = nullptr;
    if (SUCCEEDED(g_uia->GetFocusedElement(&e)) && e) e->get_CurrentName(&name);
    if (GetForegroundWindow() != g_window) {  // then Windows does not report it; the app itself knows
      for (const Thing& t : things()) {
        BOOL has = FALSE;
        if (t.usable && SUCCEEDED(t.e->get_CurrentHasKeyboardFocus(&has)) && has) got.insert(t.name);
      }
    } else if (name) {
      got.insert(utf8(name));
    }
    SysFreeString(name);
  }
  for (const string& name : want) {
    if (!got.count(name)) bad("Tab does not reach: " + name);
  }
  printf("  audit: %d controls\n", controls);
  return ok;
}

BOOL CALLBACK pickWindow(HWND h, LPARAM process);

bool run(const string& line) {
  const size_t gap = line.find(' ');
  const string what = line.substr(0, gap);
  string rest = gap == string::npos ? "" : line.substr(gap + 1), name = rest, to;
  if (const size_t eq = rest.find(" = "); eq != string::npos) {
    name = rest.substr(0, eq);
    to = rest.substr(eq + 3);
  }
  if (rest.ends_with(" =")) name = rest.substr(0, rest.size() - 2);
  double seconds = 5;
  if (what == "wait" || what == "gone") {
    const size_t last = name.rfind(' ');
    char* end = nullptr;
    const double n = last == string::npos ? 0 : strtod(name.c_str() + last + 1, &end);
    if (n > 0 && end && !*end) {
      seconds = n;
      name.resize(last);
    }
  }
  Thing t;
  const auto there = [&] { return find(name, t); };
  const auto ready = [&] { return find(name, t) && t.enabled; };
  if (what == "wait") return within(seconds, there);
  if (what == "gone") return within(seconds, [&] { return !there(); });
  if (what == "click") return within(5, [&] { return ready() && click(t); });  // it may just have been drawn anew
  if (what == "open") return within(5, ready) && (t.value == "open" || click(t));
  if (what == "point") return within(5, ready) && point(t);
  if (what == "focus") return within(5, ready) && SUCCEEDED(t.e->SetFocus());
  if (what == "focused") {
    return within(5, [&] {
      BOOL has = FALSE;
      return there() && SUCCEEDED(t.e->get_CurrentHasKeyboardFocus(&has)) && has;
    });
  }
  if (what == "set") {
    ComPtr<IUIAutomationValuePattern> p;
    if (!within(5, ready) || FAILED(t.e->GetCurrentPatternAs(UIA_ValuePatternId, IID_PPV_ARGS(&p))) || !p) return false;
    const BSTR v = SysAllocString(wide(to).c_str());
    const bool ok = SUCCEEDED(p->SetValue(v));
    SysFreeString(v);
    // A box for a key answers with one dot for each letter.
    string dots;
    for (size_t i = 0; i < wide(to).size(); i++) dots += "\u2022";
    return ok && within(3, [&] { return there() && (t.value == to || t.value == dots); });
  }
  if (what == "value") {
    if (within(5, [&] { return there() && (to[0] == '~' ? t.value.find(to.substr(1)) != string::npos : t.value == to);
        }))
      return true;
    printf("  it shows: %s\n", t.value.c_str());
    return false;
  }
  if (what == "pick") {
    if (!within(5, ready) || !click(t)) return false;
    const string list = name;
    name = to;
    return within(3, [&] { return find(to, t, UIA_ListItemControlTypeId); }) && click(t) && within(3, [&] {
      return find(list, t) && (to[0] == '~' ? t.value.find(to.substr(1)) != string::npos : t.value == to);
    });
  }
  if (what == "letters") return within(5, there) && letters(t);
  if (what == "key") {
    const std::vector<std::pair<string, int>> keys = {
        {"tab", VK_TAB},   {"enter", VK_RETURN}, {"escape", VK_ESCAPE}, {"space", VK_SPACE}, {"up", VK_UP},
        {"down", VK_DOWN}, {"home", VK_HOME},    {"end", VK_END}, {"pagedown", VK_NEXT}, {"f6", VK_F6},       {"plus", VK_OEM_PLUS},
        {"minus", VK_OEM_MINUS}, {"0", '0'},     {"k", 'K'},
        {"z", 'Z'}, {"backspace", VK_BACK}, {"left", VK_LEFT}, {"right", VK_RIGHT}};
    const bool ctrl = rest.starts_with("ctrl+");
    for (const auto& [n, vk] : keys) {
      if (n == rest.substr(ctrl ? 5 : 0)) return press(vk, ctrl);
    }
    return false;
  }
  if (what == "size") {
    int w = 0, h = 0;
    if (sscanf_s(rest.c_str(), "%d %d", &w, &h) != 2) return false;
    const int dpi = static_cast<int>(GetDpiForWindow(g_window));
    return SetWindowPos(g_window, nullptr, 0, 0, MulDiv(w, dpi, 96), MulDiv(h, dpi, 96),
        SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
  }
  if (what == "tray") {
    static const HWND main = g_window;
    PostMessageW(main, WM_APP + 2, 0, MAKELPARAM(NIN_SELECT, 1));  // as Windows tells the app (host/tray.h)
    DWORD process = 0;
    GetWindowThreadProcessId(main, &process);
    return within(5, [&] {
      for (HWND h = nullptr; (h = FindWindowExW(nullptr, h, L"SuperUltraGlimpse", nullptr)) != nullptr;) {
        DWORD id = 0;
        GetWindowThreadProcessId(h, &id);
        if (id == process && IsWindowVisible(h)) return g_window = h, true;
      }
      return false;
    });
  }
  if (what == "window") {
    DWORD process = 0;
    GetWindowThreadProcessId(g_window, &process);
    return EnumWindows(pickWindow, process), true;
  }
  if (what == "shot") return Sleep(250), picture(wide(rest));
  if (what == "tree") return tree(), true;
  if (what == "audit") return audit();
  if (what == "sleep") return Sleep(atoi(rest.c_str())), true;
  printf("  there is no command %s\n", what.c_str());
  return false;
}

BOOL CALLBACK pickWindow(HWND h, LPARAM process) {
  DWORD id = 0;
  GetWindowThreadProcessId(h, &id);
  wchar_t name[64] = L"";
  GetClassNameW(h, name, 64);
  if (id != static_cast<DWORD>(process) || !IsWindowVisible(h)
      || (wcscmp(name, L"SuperUltraNativeWindow") && wcscmp(name, L"SuperUltraSetup")))
    return TRUE;
  g_window = h;
  return FALSE;
}

}  // namespace

int main(int argc, char** argv) {
  if (argc != 3) return puts("drive PID SCRIPT.txt"), 2;
  SetConsoleOutputCP(CP_UTF8);
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) return 1;
  ULONG_PTR token;
  Gdiplus::GdiplusStartupInput input;
  Gdiplus::GdiplusStartup(&token, &input, nullptr);
  if (FAILED(CoCreateInstance(__uuidof(CUIAutomation), nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&g_uia)))) return 1;
  g_uia->CreateCacheRequest(&g_cache);
  for (const PROPERTYID id : {UIA_NamePropertyId, UIA_ValueValuePropertyId, UIA_ControlTypePropertyId,
      UIA_IsKeyboardFocusablePropertyId, UIA_IsEnabledPropertyId, UIA_IsOffscreenPropertyId,
      UIA_BoundingRectanglePropertyId, UIA_ToggleToggleStatePropertyId, UIA_FrameworkIdPropertyId,
      UIA_HelpTextPropertyId}) {
    g_cache->AddProperty(id);
  }
  if (!within(30, [&] { return EnumWindows(pickWindow, atoi(argv[1])), g_window != nullptr; }))
    return puts("FAIL there is no window"), 1;
  std::ifstream script(argv[2]);
  string line;
  int count = 0;
  while (std::getline(script, line)) {
    while (!line.empty() && (line.back() == '\r' || line.back() == ' ')) line.pop_back();
    if (line.empty() || line[0] == '#') continue;
    count++;
    if (run(line)) continue;
    printf("FAIL %s\n", line.c_str());
    tree();
    tree();
    return 1;
  }
  if (!count) return printf("FAIL there is nothing to do in %s\n", argv[2]), 1;
  printf("window: %d steps passed\n", count);
  return 0;
}
