// The Copilot Center's rules: closing the Copilot app around a change, the provider list, and the tools-file
// merge. No processes or windows here, so every rule has its own test.
#pragma once
#include <functional>
#include <map>
#include <string>
#include <vector>

#include "json.h"
#include "os.h"

namespace copilot_center_rules {

// What the page shows when the app could not be closed: the manual path still works.
inline const char kOpenRefusal[] = "The GitHub Copilot app is running. Close it first, then try again.";

struct Guard {
  std::function<bool()> running;  // the copilot:status answer
  std::function<bool()> close;    // the copilot:close answer
  std::function<bool()> open;     // the copilot:open answer
};

// Runs work with the GitHub Copilot app closed, then opens it again. Throws os::Failure(kOpenRefusal) when the
// app cannot be closed. reopened is false when it was open and did not open again. A failed work still reopens.
template <typename Work>
auto withCopilotClosed(const Guard& guard, Work work, bool& reopened, bool* open = nullptr) -> decltype(work()) {
  bool wasOpen = false;
  try {
    wasOpen = guard.running();
  } catch (...) {
    wasOpen = false;
  }
  if (open) *open = wasOpen;
  if (wasOpen) {
    try {
      guard.close();
    } catch (...) {
    }
    bool still = true;
    try {
      still = guard.running();
    } catch (...) {
      still = true;
    }
    if (still) throw os::Failure(kOpenRefusal);
  }
  try {
    auto result = work();
    reopened = !wasOpen;
    if (wasOpen) {
      try {
        reopened = guard.open();
      } catch (...) {
        reopened = false;
      }
    }
    return result;
  } catch (...) {
    if (wasOpen) {
      try {
        guard.open();
      } catch (...) {
      }
    }
    throw;
  }
}

// ---- the provider list (read only, from the Copilot app's own database) ----

struct ProviderModel {
  std::string modelId, displayName;
  bool vision = false, hasMaxPrompt = false;
  double maxPrompt = 0;
};

struct Provider {
  std::string id, name, baseUrl;  // baseUrl: empty when the app lists none
  std::vector<ProviderModel> models;
};

struct ParsedProviders {
  bool ok = false;
  std::string error;
  std::vector<Provider> providers;
};

// Parses what the provider script prints: a JSON list. Empty text is an empty list. Never throws.
ParsedProviders parseProviderList(const std::string& raw);
// Lowercase, without trailing slashes, so http://127.0.0.1:9930/v1/ matches the router.
std::string normalizeUrl(std::string_view url);

struct DecoratedProvider {
  Provider base;
  bool pointsAtRouter = false, recipeDownloaded = false, knownRecipe = false;
};

std::vector<DecoratedProvider> decorateProviders(const std::vector<Provider>& providers, const std::string& routerV1,
                                                 const std::vector<std::string>& downloadedIds,
                                                 const std::vector<std::string>& knownIds);

// The provider id of copilot-center:remove: one safe token, never starting with a dash.
bool validProviderId(std::string_view id);

// ---- the tools file (Copilot's mcp-config.json) ----

struct McpMerge {
  bool ok = false;
  std::string error, next;
  bool changed = false;
  std::vector<std::string> added, keptUser;
};

// Merges the recommended servers into the file's text (null: the file is missing). Known servers keep the user's
// own entry; unknown user entries are kept. The answer is whole or the file is not touched.
McpMerge mergeMcpConfig(const Json& existing, const Json& recommended);
// The server names of a tools file, or nothing when it cannot be read.
std::vector<std::string> serverNames(const Json& parsed);
// YYYYMMDD-HHMMSS in local time, for the one backup.
std::string backupStamp();
struct ReadMcp {
  bool missing = false;
  std::string text, error;
};
ReadMcp readMcpText(const std::wstring& file);
struct AppliedMcp {
  bool ok = false;
  std::string error;
  bool changed = false;
  std::wstring backup;  // empty: nothing was backed up
  std::vector<std::string> added, keptUser;
};
// Merges the recommended servers into the file. A dated backup is written only when the file changes.
AppliedMcp applyMcpMerge(const std::wstring& file, const Json& recommended);

// ---- local installs (uv) ----

// The tools the page may install, with their `uv` arguments.
const std::map<std::string, std::vector<std::wstring>>& installTools();
bool installArgs(const std::string& tool, std::vector<std::wstring>& out);

}  // namespace copilot_center_rules

// The real one, through the core's copilot:* calls (copilot_center.cpp).
namespace core {
class Core;
copilot_center_rules::Guard copilotGuard(Core& c);
std::wstring copilotDatabase();  // where the GitHub Copilot app keeps its list
}  // namespace core
