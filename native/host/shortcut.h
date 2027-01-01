// The taskbar shows an app with the icon of its shortcut on the Start menu, not with that of its window. So a skin
// reaches the taskbar only through that shortcut.
#pragma once
#include <windows.h>

#include <string>
#include <vector>

// Gives the shortcuts to this program this icon (the content of an .ico file, which is kept in the folder). Shortcuts
// that are not there or belong to another program are left alone. true: one was changed.
bool dressShortcuts(const std::vector<std::wstring>& shortcuts, const std::wstring& program, const std::wstring& folder,
    const std::string& ico);
void renewButton(HWND window);  // the taskbar looks at the shortcut only when it makes the button of a window
