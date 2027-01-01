// Tells screen readers and other assistive programs what is on the window and lets them use it (Windows UI Automation).
// It invents nothing: the tree is what the last picture registered (Ui::seen), in the order it was drawn. The window
// has areas (Ui::area: sidebar, page, a dialog), and an area has the controls and texts drawn in it.
//
// Windows calls the providers on the window's thread, so they read the Ui directly.
#pragma once
#include <windows.h>

#include <memory>

#include "ui.h"

namespace ui {

class Access {
 public:
  Access(Ui& ui, HWND window);
  ~Access();
  LRESULT answer(WPARAM w, LPARAM l);  // to WM_GETOBJECT
  void drawn();                        // after each picture: says what changed
  void closing();                      // the window goes away

  struct State;  // shared with the providers, which a screen reader may hold longer than the window lives

 private:
  std::shared_ptr<State> state_;
};

}  // namespace ui
