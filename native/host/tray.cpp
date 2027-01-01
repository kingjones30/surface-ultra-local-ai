#include "tray.h"

#include <utility>

#include <shellapi.h>
#include <windowsx.h>

#include "os.h"
#include "resource.h"

using std::string;
using std::wstring;

namespace {

// & marks the letter to press in Windows menus, so a real one is written twice.
wstring menuText(std::string_view text) {
  wstring w = os::wide(text);
  for (size_t i = 0; (i = w.find(L'&', i)) != w.npos; i += 2) w.insert(i, 1, L'&');
  return w;
}

class Menu {
 public:
  Menu() : root_(CreatePopupMenu()) {}
  ~Menu() { DestroyMenu(root_); }
  Menu(const Menu&) = delete;
  Menu& operator=(const Menu&) = delete;

  HMENU root() const { return root_; }
  void item(HMENU to, std::string_view label, std::function<void()> action, bool ticked = false) {
    actions_.push_back(std::move(action));
    AppendMenuW(to, MF_STRING | (ticked ? MF_CHECKED : 0u), actions_.size(), menuText(label).c_str());
  }
  void note(std::string_view label) { AppendMenuW(root_, MF_STRING | MF_GRAYED, 0, menuText(label).c_str()); }
  void line() { AppendMenuW(root_, MF_SEPARATOR, 0, nullptr); }
  HMENU sub(std::string_view label) {  // belongs to the root, which destroys it
    HMENU m = CreatePopupMenu();
    AppendMenuW(root_, MF_POPUP, reinterpret_cast<UINT_PTR>(m), menuText(label).c_str());
    return m;
  }
  void run(HWND window, int x, int y) {
    SetForegroundWindow(window);  // without it the menu stays open when the user clicks elsewhere
    const UINT id = TrackPopupMenuEx(root_, TPM_RETURNCMD | TPM_RIGHTBUTTON, x, y, window, nullptr);
    PostMessageW(window, WM_NULL, 0, 0);
    if (id && id <= actions_.size()) actions_[id - 1]();
  }

 private:
  HMENU root_;
  std::vector<std::function<void()>> actions_;
};

}  // namespace

void Tray::add(HWND window) {
  window_ = window;
  send(NIM_ADD);
}
void Tray::update() {
  if (there_) send(NIM_MODIFY);
}
void Tray::remove() {
  if (there_) send(NIM_DELETE);
  there_ = false;
}

void Tray::wear(HICON icon) {
  const HICON before = std::exchange(icon_, icon);
  update();
  if (before) DestroyIcon(before);
}

// Where the icon is. Behind the arrow for hidden icons Windows does not always say; then where the mouse is.
RECT Tray::place() const {
  NOTIFYICONIDENTIFIER id{sizeof id, window_, 1};
  RECT r{};
  if (SUCCEEDED(Shell_NotifyIconGetRect(&id, &r))) return r;
  POINT p{};
  GetCursorPos(&p);
  return {p.x - 8, p.y - 8, p.x + 8, p.y + 8};
}

void Tray::send(DWORD what) {
  NOTIFYICONDATAW n{sizeof n};
  n.hWnd = window_;
  n.uID = 1;
  n.uFlags = NIF_ICON | NIF_TIP | NIF_MESSAGE | NIF_SHOWTIP;
  n.uCallbackMessage = kMessage;
  n.hIcon = icon_ ? icon_
      : static_cast<HICON>(LoadImageW(GetModuleHandleW(nullptr), MAKEINTRESOURCEW(IDI_APP), IMAGE_ICON,
            GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_SHARED));
  const app::Router& r = store_.router;
  wstring tip = L"Super Ultra";
  if (r.known && r.running) tip += L": engine running on port " + std::to_wstring(store_.settings.port);
  if (r.known && !r.running) tip += L": engine stopped";
  if (r.known && r.running) {
    for (const string& id : r.loaded()) {
      const app::Recipe* recipe = store_.recipe(id);
      tip += L"\n" + os::wide(recipe ? recipe->title : id);
    }
  }
  wcsncpy_s(n.szTip, tip.c_str(), _TRUNCATE);
  const bool ok = Shell_NotifyIconW(what, &n);
  if (what != NIM_ADD) return;
  there_ = ok;
  n.uVersion = NOTIFYICON_VERSION_4;
  Shell_NotifyIconW(NIM_SETVERSION, &n);
}

void Tray::message(WPARAM w, LPARAM l) {
  switch (LOWORD(l)) {
    case NIN_SELECT:
    case NIN_KEYSELECT:
      panel_(place());
      break;
    case WM_LBUTTONDBLCLK:
      open_();
      break;
    case WM_CONTEXTMENU: {
      // Ask first, so the menu never shows an old state.
      const int x = GET_X_LPARAM(w), y = GET_Y_LPARAM(w);
      os::work([this, x, y, engine = store_.engine()] {
        EngineState state;
        const bool ok = engine && engine->state(state);
        double free = app::kNone;
        try {
          free = store_.core->ask("dashboard:memory")["gpuFreeMiB"].number(app::kNone);
        } catch (const std::exception&) {  // the menu says that it is not available
        }
        store_.core->post([this, x, y, state, ok, free] {
          app::Router& r = store_.router;
          r.known = true;
          r.running = ok && state.running;
          r.models = state.models;
          update();
          menu(x, y, free);
        });
      });
      break;
    }
  }
}

void Tray::menu(int x, int y, double freeMiB) {
  app::Store& s = store_;
  Menu m;
  const bool on = s.router.running;
  m.note(on ? "Engine running on port " + std::to_string(s.settings.port) : "Engine stopped");
  if (on) {
    m.item(m.root(), "Stop engine", [&s] { s.stopRouter(); });
  } else {
    m.item(m.root(), "Start engine", [&s] { s.startRouter(); });
  }
  char memory[48] = "Free GPU memory: not available";
  if (app::known(freeMiB)) snprintf(memory, sizeof memory, "Free GPU memory: %.1f GB", freeMiB * 1048576 / 1e9);
  m.note(memory);
  m.line();

  const auto models = s.downloaded();
  for (const app::Recipe* r : models) {
    const string id = r->id, mode = s.mode(id);
    const EngineModel* e = s.router.find(id);
    const bool loaded = e && e->state == "loaded";
    const char* state = loaded ? "loaded" : mode == "iced" ? "iced" : mode == "always" ? "always on" : "on demand";
    const HMENU sub = m.sub(r->title + " — " + state);
    if (loaded && mode != "iced") m.item(sub, "Unload", [&s, id] { s.unload(id); });
    if (!loaded && mode != "iced") m.item(sub, "Load now", [&s, id] { s.load(id); });
    const auto set = [&](const char* label, const char* to, bool ticked) {
      m.item(sub, label, [&s, id, to = string(to)] { s.setMode(id, to); }, ticked);
    };
    set("Always on", mode == "always" ? "swap" : "always", mode == "always");
    set("On demand", "swap", mode == "swap");
    if (mode == "iced") set("Thaw", "swap", false);
    if (mode != "iced") set("Ice", "iced", false);
  }
  if (!models.empty()) m.line();
  m.item(m.root(), "Open Super Ultra", open_);
  m.item(m.root(), "Quit", quit_);
  m.run(window_, x, y);
}
