// Starting the router once, and restarting only what this repo started.
#pragma once
#include <functional>
#include <string>
#include <vector>

#include "core.h"

namespace core {
namespace deploy {

bool routerRestartPlan(bool running, bool overridesChanged, bool owned, bool requested);
bool commandOwnsPreset(const std::string& commandLine, const std::wstring& preset);
std::vector<std::string> commandLineArgs(const std::string& commandLine);

// Writes the presets and starts the router, restarting only what this repo started.
struct RouterStart {
  bool ok = false;
  std::string detail;
};
RouterStart startRouterTool(Core& core, bool restart, const std::function<bool()>& stop = {});
// Stops the router through this repo's script.
struct RouterStop {
  bool ok = false;
  std::string detail;
};
RouterStop stopRouterTool(Core& core, const std::function<bool()>& stop = {});
// Loads one recipe's model into the router, waiting for loaded.
struct ModelLoad {
  bool ok = false;
  std::string state;  // loaded, failed, or the last state seen
  double seconds = 0;
  std::string detail;
};
ModelLoad loadModelTool(Core& core, const std::string& recipe, const std::function<bool()>& stop);

}  // namespace deploy
}  // namespace core
