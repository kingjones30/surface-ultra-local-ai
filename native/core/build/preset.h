// Recipe presets: the values a build may tune, checked before they are stored.
#pragma once
#include <string>
#include <vector>

#include "core.h"

namespace core {
namespace deploy {

struct PresetProblem {
  bool ok = false;
  Json value;  // the value to store
  std::string error;
};
PresetProblem validatePresetValue(const Json& recipe, const std::string& key, const Json& value);
Json readOverrides(const std::wstring& file);  // throws os::Failure on a corrupt file
Json getPreset(const Core& core, const std::string& recipe);
// The settings that a build may put back: changed on this PC, and with a value of the recipe's own.
std::vector<std::string> changedSettings(const Json& recipe, const Json& overrides);
// "Settings changed on this PC: spec-type none (recipe: draft-mtp)."; empty when there are none.
std::string changedNote(const Core& core, const std::string& recipe);
Json setPresetValue(const Core& core, const std::string& recipe, const std::string& key, const Json& value);

}  // namespace deploy
}  // namespace core
