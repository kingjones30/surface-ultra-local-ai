// What Bench-Model.ps1 prints, the speeds a recipe promises (standards/recipes) and the saved runs, without any I/O.
#pragma once
#include <string>

#include "json.h"

namespace core {
namespace bench_rules {

// The benchmark kinds, oldest code first.
bool isKindName(const std::string& name);

// Integers from PowerShell N0, including 1,234 grouping. A single comma or dot is a decimal.
Json parsePrintedNumber(const std::string& raw, bool integer = false);
Json parseBenchOutput(const std::string& text);   // {kinds, error}
Json parseExpectedTokS(const Json& json);         // {ok, expected?, error?}
std::string runId(const std::string& at, const std::string& recipe);
Json kindGen(const Json& run, const std::string& kind);

// Runs must be oldest first. The last run for each recipe is the one compared.
Json latestByRecipe(const Json& runs);
Json historyPoints(const Json& runs, const std::string& recipe, const std::string& kind);
Json compareKind(const Json& runs, const Json& expected, const std::string& kind);

bool isBenchRun(const Json& value);
// Fails when the run is missing its fields or would land outside the folder.
std::string saveRun(const std::wstring& dir, const Json& run);
Json listRuns(const std::wstring& dir);  // oldest first; unreadable files are skipped
std::string runsToCsv(const Json& runs);
std::string runsToMarkdown(const Json& runs, const Json& documented);

}  // namespace bench_rules
}  // namespace core
