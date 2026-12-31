// What this copy of the app has beyond the public one. The public app has nothing: core/edition_none.cpp and
// app/edition_none.cpp. An engine of its own lives in a folder beside core/ with an edition.cmake, which CMakeLists.txt
// takes when it is there. Nothing in core/, ui/, app/, host/ or setup/ names such a folder or what is in it, and
// tests/parity.mjs checks that.
#pragma once
#include <string>
#include <vector>

namespace core {

class Core;

// A script beyond the ones in scripts.cpp, with the only arguments it may get.
struct ScriptRule {
  const char* script;
  std::vector<const char*> switches, values;
  std::string (*problem)(const std::string& flag, const std::string& value) = nullptr;  // empty: allowed
  bool (*open)(Core& c) = nullptr;  // whether it may run here at all
  // Its jobs do not wait for each other: a long download must not stop a stop. Otherwise it runs once at a time.
  bool turnPerSwitch = false;
};

struct Edition {
  std::vector<ScriptRule> scripts;
  std::vector<const char*> switches;   // settings that are on until someone turns them off
  std::vector<const wchar_t*> config;  // files in config\ that come along from the Electron app
  void (*join)(Core& c) = nullptr;     // adds its calls
  void (*begin)(Core& c) = nullptr;    // once, when the window is up
  // Whether an engine of its own runs beside the router now. Both use one memory, so the guard then decides about the
  // models of both, in every mode.
  bool (*second)(Core& c) = nullptr;
};
const Edition& edition();

}  // namespace core
