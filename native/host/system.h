// What needs the window: its thread, the clipboard, dialogs, links. Everything else of Windows is in core/os.h.
#pragma once
#include <windows.h>
#include <shtypes.h>
#include <functional>
#include <string>
#include <string_view>
#include <vector>
#include "json.h"

namespace sys {
constexpr wchar_t kTitle[] = L"Super Ultra";
extern HWND window;                     // the app's only window
using Task = std::function<void()>;
void post(Task t);                      // runs on the window's thread
bool runPosted();                       // the window's side of post(); false: nothing was waiting
bool runPosted(int ms, const std::function<bool()>& enough);  // waits for answers, but no longer than this
constexpr UINT kPosted = WM_APP + 5;
void trace(const char* what);                                     // start-up times, only with SUPER_ULTRA_TRACE
void setTrace(const std::wstring& file);
void copyText(const std::wstring& text);
std::wstring pasteText();
bool pasteImage(std::string& png);                                // a picture on the clipboard, as PNG
// {title, defaultPath, directory, multi, filters:[{name, extensions}]} -> {canceled, filePaths}
Json fileDialog(const Json& a, bool save);
bool confirm(const std::wstring& text);
}  // namespace sys
