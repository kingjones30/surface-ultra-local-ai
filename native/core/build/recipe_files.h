// One recipe's files against Hugging Face: which need downloading, and pinning a trusted
// publisher's re-uploaded or moved file for this PC. Nothing here runs without a network answer.
#pragma once
#include <string>

#include "core.h"

namespace core {
namespace deploy {

// Asks Hugging Face whether each file of one recipe is still there and unchanged. Changes nothing.
std::string checkRecipeFilesText(Core& core, const std::string& recipe);
// Pins a trusted publisher's re-uploaded or moved file for this PC. Journaled.
std::string useRecipeFileText(Core& core, const std::string& recipe, const std::string& saveAs);

}  // namespace deploy
}  // namespace core
