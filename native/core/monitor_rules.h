// Readers for nvidia-smi's CSV, the router's /models and the AI services' /health. A reading that is missing stays
// empty; nothing here fills in a number.
#pragma once
#include <string>
#include <vector>

#include "json.h"

namespace core {
namespace monitor_rules {

// One CSV line, honouring quotes. The pieces stay trimmed.
std::vector<std::string> splitCsv(const std::string& line);
// An nvidia-smi number with an optional unit suffix, or Null.
Json parseMetric(const std::string& raw);
// First data row wins. `fields` is the --query-gpu list, in order.
Json parseNvidiaSmiCsv(const std::string& text, const std::vector<std::string>& fields);
// llama.cpp uses 0-1. A number already above 1 and at most 100 is a percent.
Json progressPercent(const Json& value);
Json loadProgress(const Json& status);  // {percent, stage}
Json parseRouterModels(const Json& body, bool healthOk);
Json parseServicesHealth(const Json& body);  // {npuReady, npuError, loaded}
// Working set of a pid plus the processes it started. Null when that pid is not there.
// Rows are {pid, parent, bytes}. Null when root is not in the table.
Json sumProcessTree(const Json& rows, double root);

}  // namespace monitor_rules
}  // namespace core
