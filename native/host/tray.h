// The icon beside the clock and its menu. The menu is built when it opens, from the state at that moment.
#pragma once
#include <windows.h>

#include <functional>

#include "store.h"

class Tray {
 public:
  static constexpr UINT kMessage = WM_APP + 2;

  Tray(app::Store& store, std::function<void()> open, std::function<void()> quit)
      : store_(store), open_(std::move(open)), quit_(std::move(quit)) {}

  void add(HWND window);
  void update();  // the engine started or stopped
  void remove();
  bool there() const { return there_; }
  void message(WPARAM w, LPARAM l);

 private:
  void send(DWORD what);
  void menu(int x, int y, double freeMiB);

  app::Store& store_;
  std::function<void()> open_, quit_;
  HWND window_ = nullptr;
  bool there_ = false;
};
