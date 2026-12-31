// The Copilot app's list of models, as Build Mode changes it: added through the shipped script with the app closed,
// noted in the journal, and put back by a rollback.
#pragma once
#include <string>

#include "core.h"

namespace core {
namespace deploy {

struct ListChange {
  bool ok = false;
  std::string detail;  // the words for the user
};
ListChange addToCopilot(Core& core, const std::string& recipe, const std::function<bool()>& stop = {});

// Undoes every journal entry above toEntry, never one at or below floor. Returns how many were undone.
long long undoTo(Core& core, long long toEntry, long long floor);

}  // namespace deploy
}  // namespace core
