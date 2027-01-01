// The library's rules, without any I/O: checking an imported recipe, what a delete takes with it, and the snapshot.
#pragma once
#include <map>
#include <optional>
#include <string>
#include <vector>

#include "json.h"
#include "os.h"
#include "paths.h"

namespace core::library {

// As JavaScript prints it in an error sentence: numbers, true/false/null, [object Object] for objects.
std::string jsString(const Json& v);

// ---- paths
std::string normalizePath(const std::string& value);  // trimmed, slashes to \, no trailing \, lowercase
bool samePath(const std::string& a, const std::string& b);
std::string baseName(const std::string& value);
bool isAbsolutePath(const std::string& value);
std::optional<std::string> collapseDrivePath(const std::string& value);  // . and .. resolved; null past the root
bool recipePathForbidden(const std::string& absolutePath);
std::string slugId(const std::string& title);

// ---- presets, the same keys and ranges as the builder contract
std::vector<std::string> presetKeys();
Json defaultPreset();
struct CheckedValue {
  bool ok = false;
  Json value;
  std::string error;
};
CheckedValue checkPresetValue(const std::string& key, const Json& value);
bool specTypeNeedsDraft(const std::string& value);

// ---- custom recipes
struct CustomFile {
  std::string role, absolutePath;
};
struct ValidatedRecipe {
  bool ok = false;
  Json preset;  // object of stored string|number values
  std::string id, title;
  std::vector<CustomFile> files;
  std::vector<std::string> errors;
};
ValidatedRecipe validateCustomRecipe(const Json& input, const std::vector<std::string>& catalogIds);
std::string saveAsFor(const std::string& id, const std::string& absolutePath, const std::map<std::string, bool>& taken);
// The recipe as it is stored in config/custom-recipes.json.
Json assembleCustomRecipe(const std::string& id, const std::string& title, const Json& preset,
                          const std::vector<Json>& files);  // each: role, absolutePath, saveAs, size, sha256
struct CustomDocument {
  std::vector<Json> recipes;
  std::string error;  // empty: none
};
CustomDocument parseCustomDocument(const Json& raw);
std::vector<Json> upsertCustomRecipe(const std::vector<Json>& recipes, const Json& next);
std::vector<Json> removeCustomRecipe(const std::vector<Json>& recipes, const std::string& id);
extern const char* kCustomSummary;

// ---- one recipe file known to the app: a catalog file in the models folder, or an imported one
struct KnownFile {
  std::string recipeId, recipeTitle, role, absolutePath, saveAs, sha256, repo;
  bool custom = false;
  double size = 0;
};
std::vector<KnownFile> knownFiles(const Json& catalogRecipes, const std::vector<Json>& custom,
                                  const std::string& modelsDir);

// ---- delete plans
struct DeletePath {
  std::string absolutePath, kind;  // kind: file or part
};
struct KeptPath {
  std::string absolutePath, reason;
};
struct StoppedRecipe {
  std::string id, title;
};
struct DeletePlan {
  bool ok = false;
  std::string error;
  std::vector<DeletePath> remove;
  std::vector<KeptPath> keep;
  std::vector<StoppedRecipe> recipesStopped;
};
DeletePlan planFileDelete(const std::string& targetPath, const std::vector<KnownFile>& known, bool partExists);
DeletePlan planRecipeDelete(const std::string& recipeId, const std::vector<KnownFile>& known,
                            const std::vector<std::string>& partPaths);

// ---- the snapshot for the Library page
struct DirEntry {
  std::string name, absolutePath;
  double size = 0;
};
struct OutsideFile {
  std::string absolutePath;
  double size = 0;
};
struct VerifyRecord {
  std::string at, sha256;
  bool ok = false;
  double size = 0;
};
Json describeLibrary(const std::string& modelsDir, bool folderMissing,
                     const std::vector<DirEntry>& entries,
                     const std::vector<OutsideFile>& outside, const std::vector<KnownFile>& known,
                     const std::map<std::string, VerifyRecord>& verified,
                     const Json& freeBytes);  // Null when unknown
// Ready custom recipes for Chat: every file exists with its stored size.
Json chatRecipes(const std::vector<Json>& recipes, const std::vector<OutsideFile>& present);

// ---- import
struct MeasuredFile {
  std::string role, absolutePath, sha256;
  double size = 0;
};
struct PreparedImport {
  bool ok = false;
  Json recipe;
  std::vector<std::string> errors;
};
// `takenLower` maps lowercased save-as names; it is not changed.
PreparedImport prepareImport(const Json& input, const std::vector<std::string>& catalogIds,
                             const std::map<std::string, bool>& takenLower,
                             const std::vector<MeasuredFile>& measured);

std::string formatBytes(const Json& n);  // Null, not a number, or negative renders as an em dash

}  // namespace core::library
