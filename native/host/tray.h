// The icon beside the clock and its menu. The menu is built when it opens, from the state at that moment.
#pragma once
#include <windows.h>

#include <functional>

#include "store.h"

class Tray {
 public:
  static constexpr UINT kMessage = WM_APP + 2;

  // panel: a click on the icon, with the place of it on the screen
  Tray(app::Store& store, std::function<void()> open, std::function<void(const RECT&)> panel,
       std::function<void()> quit)
      : store_(store), open_(std::move(open)), panel_(std::move(panel)), quit_(std::move(quit)) {}

  void add(HWND window);
  void update();  // the engine started or stopped
  void wear(HICON icon);  // of a skin, from now on; it belongs to this
  void remove();
  bool there() const { return there_; }
  void message(WPARAM w, LPARAM l);

 private:
  void send(DWORD what);
  void menu(int x, int y, double freeMiB);

  app::Store& store_;
  RECT place() const;

  std::function<void()> open_;
  std::function<void(const RECT&)> panel_;
  std::function<void()> quit_;
  HICON icon_ = nullptr;
  HWND window_ = nullptr;
  bool there_ = false;
};
