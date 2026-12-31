// Build launch rules and the wire shapes the page draws: calls, arguments, JSONL events, report lists.
#pragma once
#include <string>
#include <vector>

#include "json.h"

namespace core {
namespace deploy {

// ---- launch rules: pure checks on the call arguments

// Whole numbers only, as the page sends them (a JSON number or a digit string).
bool wholeNumber(const Json& value, long long& out);
// One token, as Copilot lists it; empty when it is not one.
std::string validModelId(const Json& value);
// A catalog id from the known list; empty when it is not one.
std::string validRecipeId(const Json& value, const std::vector<std::string>& known);
// A report file name only; empty for paths. Rejects what is not one file name.
std::string safeReportName(const Json& value);

// Small checks shared by the other build files.
bool isDigits(const std::string& s);
long long intOr(const Json& value, long long fallback);
bool optNumber(const Json& value, double& out);
std::string normUrl(const std::string& url);
// One line, at most max characters, for a detail the page shows.
std::string clip(const std::string& text, size_t max = 180);

// ---- build events: the wire shapes the builder prints

// Gate ids are short lowercase words; anything else is not a gate event.
bool validGateId(const std::string& id);
// A gate's detail is cut so a bad line cannot flood the page.
inline constexpr size_t kGateDetailCap = 600;
// Null when the value is not that event; unknown event types are ignored the same way.
Json parseGateResult(const Json& value);
Json parseGateReport(const Json& value);
Json parseBuildProgress(const Json& value);
Json parseGateProgress(const Json& value);  // top-level wire fields, wrapped into {gate}
Json parseBuildEvent(const Json& value);
bool parseBuildEventLine(const std::string& line, Json& out);  // false: blank, noise, unknown
// Null when the file name or the report is not one the page lists.
Json summarizeReport(const std::string& file, const std::string& text);
std::vector<Json> sortReports(std::vector<Json> items);  // newest finishedAt first

}  // namespace deploy
}  // namespace core
