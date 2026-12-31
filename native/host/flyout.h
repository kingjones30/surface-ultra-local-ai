// The window of the panel beside the clock (app/glimpse.h). It opens at the icon, and any click elsewhere closes it.
#pragma once
#include <windows.h>

#include <functional>
#include <memory>
#include <string>

#include "access.h"
#include "glimpse.h"

class Flyout {
 public:
  Flyout(app::App& a, std::function<void(const std::string&)> open, std::function<void()> quit);
  void toggle(const RECT& icon);  // where the icon is, in pixels of the screen
  void close();
  bool there() const { return window_ && IsWindowVisible(window_); }
  void redraw();

 private:
  static LRESULT CALLBACK proc(HWND h, UINT m, WPARAM w, LPARAM l);
  bool make();
  void paint();
  void place();
  bool handle(UINT m, WPARAM w, LPARAM l, LRESULT& result);
  float px(int v) const { return static_cast<float>(v) / ui_.scale(); }

  ui::Ui ui_;
  app::App& app_;
  app::Glimpse glimpse_;
  std::unique_ptr<ui::Access> access_;
  HWND window_ = nullptr;
  RECT icon_{};
  float tall_ = 0;
  ULONGLONG closedAt_ = 0;
  bool mouseIn_ = false;
};
