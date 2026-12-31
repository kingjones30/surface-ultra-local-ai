// Turns measured facts into the Doctor's list. Its explanations use only these facts.
#pragma once
#include <string>
#include <vector>

#include "json.h"

namespace core {
namespace doctor_rules {

std::string formatBytes(double bytes);
// recipes: [{id, title, files: [{saveAs, size}]}], seen: {saveAs: {exists, size, part}}.
Json summarizeRecipes(const Json& recipes, const Json& seen);
Json providerGaps(const Json& recipes, const Json& rows, const std::string& wanted);
Json judgeHashFile(const Json& file, const Json& actual);  // {saveAs, ok, detail}
Json reduceDoctor(const Json& facts);                      // [items]
std::string reportMarkdown(const Json& report);

}  // namespace doctor_rules
}  // namespace core
