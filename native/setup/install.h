// Puts the app on a PC, brings it up to date and removes it again, for one Windows account and without administrator
// rights. No window here: setup/main.cpp shows what happens, tests/setup_test.cpp tries every way it can go wrong.
//
// The new version is unpacked beside the old one and has to pass its own check (SuperUltra.exe --check) before anything
// changes. Then two folders change their names. If the new version does not come up, they change back.
#pragma once
#include <functional>
#include <string>
#include <string_view>

namespace setup {

constexpr wchar_t kProgram[] = L"SuperUltra.exe", kRemover[] = L"Uninstall.exe";
constexpr wchar_t kWindowClass[] = L"SuperUltraNativeWindow";     // of the app
constexpr wchar_t kQuitMessage[] = L"SuperUltraNativeQuit";      // asks the app to end
// The app is started with this and the name of an event, and sets that event with its first picture. The name is a new
// one each time: another copy that happens to start in the same moment must not speak for this one.
constexpr wchar_t kStartedOption[] = L"--started", kTrialOption[] = L"--trial";

struct Places {
  std::wstring program;               // the folder of the app; nothing else is ever put there
  std::wstring data;                  // settings, logs, the working copy of the scripts
  std::wstring startMenu, desktop, startup;  // folders for shortcuts
  std::wstring registry;              // the entry in Windows' list of installed apps, below HKEY_CURRENT_USER
  std::string name = "Super Ultra Native";
};
Places places();

using Tell = std::function<void(int percent, const char* what)>;

struct Wish {
  bool reopen = false;     // start the app afterwards and see that it comes up
  bool forwards = false;   // refuse to replace a newer version (updates)
  int patience = 30000;    // how long the open app may take to end, and the new one to come up
};
struct Outcome {
  bool ok = false;
  std::string error;  // for the user; empty when ok
};
Outcome install(const Places& p, std::string_view zip, const std::string& version, const Wish& wish, const Tell& tell);
Outcome remove(const Places& p, bool data, int patience, const Tell& tell);

std::string installed(const Places& p);  // the version that is there; empty: none

}  // namespace setup
