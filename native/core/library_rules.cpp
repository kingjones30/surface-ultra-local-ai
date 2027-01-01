// The library's rules, without any I/O.
#include "library_rules.h"

#include <algorithm>
#include <cmath>

#include "logic.h"

using std::map;
using std::optional;
using std::string;
using std::vector;

namespace core::library {

const char* kCustomSummary = "A model you added from your own files.";

string jsString(const Json& v) {
  if (v.is(Json::Null)) return "null";
  if (v.is(Json::Bool)) return v.boolean() ? "true" : "false";
  if (v.is(Json::Number)) return app::number(v.number());
  if (v.is(Json::String)) return v.string();
  if (v.is(Json::Array)) return "[object Object]";
  return "[object Object]";
}

namespace {

// Splits "a\b\c" into pieces.
vector<string> splitBack(const string& s) {
  vector<string> out;
  size_t from = 0;
  for (;;) {
    const size_t at = s.find('\\', from);
    out.push_back(s.substr(from, at == string::npos ? at : at - from));
    if (at == string::npos) return out;
    from = at + 1;
  }
}

bool hasLower(const map<string, bool>& taken, const string& name) {
  return taken.count(app::lower(name)) != 0;
}

Json null() { return Json(); }

}  // namespace

string normalizePath(const string& value) {
  string s = app::trim(value);
  for (char& c : s)
    if (c == '/') c = '\\';
  while (s.size() > 1 && s.back() == '\\') s.pop_back();
  return app::lower(s);
}

bool samePath(const string& a, const string& b) { return normalizePath(a) == normalizePath(b); }

string baseName(const string& value) {
  const size_t at = value.find_last_of("/\\");
  return at == string::npos ? value : value.substr(at + 1);
}

bool isAbsolutePath(const string& value) {
  if (value.size() > 2 && ((value[0] >= 'A' && value[0] <= 'Z') || (value[0] >= 'a' && value[0] <= 'z')) &&
      value[1] == ':' && (value[2] == '\\' || value[2] == '/'))
    return true;
  if (value.starts_with("\\\\") || value.starts_with("//")) return true;
  return value.starts_with("/");
}

optional<string> collapseDrivePath(const string& value) {
  string s = app::trim(value);
  for (char& c : s)
    if (c == '/') c = '\\';
  const bool drive = (s[0] >= 'A' && s[0] <= 'Z') || (s[0] >= 'a' && s[0] <= 'z');
  if (s.size() < 2 || s[1] != ':' || !drive) return std::nullopt;
  vector<string> stack;
  for (const string& part : splitBack(s.substr(2))) {
    if (part.empty() || part == ".") continue;
    if (part == "..") {
      if (stack.empty()) return std::nullopt;
      stack.pop_back();
      continue;
    }
    stack.push_back(part);
  }
  string out = s.substr(0, 1) + ":\\";
  for (size_t i = 0; i < stack.size(); i++) out += (i ? "\\" : "") + stack[i];
  return out;
}

bool recipePathForbidden(const string& absolutePath) {
  if (!paths::rejected(absolutePath).empty()) return true;
  const std::optional<string> collapsed = collapseDrivePath(absolutePath);
  if (!collapsed) return true;
  const string lower = app::lower(*collapsed);
  return lower == "c:\\windows" || lower.starts_with("c:\\windows\\");
}

string slugId(const string& title) {
  string slug;
  for (unsigned char c : app::lower(title)) {
    slug += (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ? static_cast<char>(c) : '-';
  }
  size_t from = 0;
  while (from < slug.size() && slug[from] == '-') from++;
  size_t to = slug.size();
  while (to > from && slug[to - 1] == '-') to--;
  string out;
  for (size_t i = from; i < to; i++)
    if (slug[i] != '-' || out.empty() || out.back() != '-') out += slug[i];
  if (out.size() > 64) out.resize(64);
  return out.empty() ? "custom-model" : out;
}

namespace {

struct PresetRule {
  const char* key;
  bool integer = false;
  long min = 0, max = 0;
  vector<string> strings;
  vector<double> numbers;
};

const vector<PresetRule>& presetRules() {
  static const vector<PresetRule> rules = {
      {"ctx-size", true, 8192, 262144, {}, {}},
      {"ubatch-size", false, 0, 0, {}, {256, 512, 1024, 2048}},
      {"batch-size", false, 0, 0, {}, {512, 1024, 2048, 4096}},
      {"spec-draft-n-max", true, 1, 16, {}, {}},
      {"spec-type", false, 0, 0,
       {"none", "draft-mtp", "draft-dspark", "draft-dflash", "draft-dflash2", "ngram-simple",
        "ngram-simple,draft-mtp"},
       {}},
      {"cache-type-k", false, 0, 0, {"f16", "q8_0"}, {}},
      {"cache-type-v", false, 0, 0, {"f16", "q8_0"}, {}},
      {"flash-attn", false, 0, 0, {"on", "off"}, {}},
      {"fit", false, 0, 0, {"on", "off"}, {}},
  };
  return rules;
}

string joinNames(const vector<string>& names) {
  string out;
  for (size_t i = 0; i < names.size(); i++) out += (i ? ", " : "") + names[i];
  return out;
}

}  // namespace

vector<string> presetKeys() {
  vector<string> out;
  for (const PresetRule& r : presetRules()) out.push_back(r.key);
  return out;
}

Json defaultPreset() {
  return Json::object({{"ctx-size", 8192},
                       {"ubatch-size", 2048},
                       {"batch-size", 2048},
                       {"spec-draft-n-max", 1},
                       {"spec-type", "none"},
                       {"cache-type-k", "f16"},
                       {"cache-type-v", "f16"},
                       {"flash-attn", "on"},
                       {"fit", "off"}});
}

CheckedValue checkPresetValue(const string& key, const Json& value) {
  const auto& rules = presetRules();
  const auto at = std::find_if(rules.begin(), rules.end(), [&](const PresetRule& r) { return r.key == key; });
  if (at == rules.end()) {
    return {false, Json(), "Unknown setting '" + key + "'. Allowed settings: " + joinNames(presetKeys()) + "."};
  }
  if (at->integer) {
    const double n = value.number(std::numeric_limits<double>::quiet_NaN());
    if (!value.is(Json::Number) || n != std::floor(n) || n < at->min || n > at->max) {
      return {false, Json(), key + " must be a whole number from " + std::to_string(at->min) + " to " +
                                 std::to_string(at->max) + "."};
    }
    return {true, Json(n), {}};
  }
  if (value.is(Json::String)) {
    if (std::find(at->strings.begin(), at->strings.end(), value.string()) != at->strings.end()) {
      return {true, Json(value.string()), {}};
    }
  } else if (value.is(Json::Number)) {
    for (const double n : at->numbers)
      if (value.number() == n) return {true, Json(n), {}};
  }
  vector<string> allowed = at->strings;
  for (const double n : at->numbers) allowed.push_back(app::number(n));
  return {false, Json(), key + " must be one of: " + joinNames(allowed) + "."};
}

bool specTypeNeedsDraft(const string& value) {
  size_t from = 0;
  for (;;) {
    const size_t at = value.find(',', from);
    string part = app::trim(value.substr(from, at == string::npos ? at : at - from));
    if (part.starts_with("draft")) return true;
    if (at == string::npos) return false;
    from = at + 1;
  }
}

namespace {

bool validId(const string& id) {
  if (id.size() < 1 || id.size() > 64) return false;
  if (!((id[0] >= 'a' && id[0] <= 'z') || (id[0] >= '0' && id[0] <= '9'))) return false;
  for (const char c : id) {
    if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-') continue;
    return false;
  }
  return true;
}

bool validRole(const string& role) { return role == "model" || role == "mmproj" || role == "draft"; }

}  // namespace

ValidatedRecipe validateCustomRecipe(const Json& input, const vector<string>& catalogIds) {
  ValidatedRecipe out;
  const string id = input["id"].is(Json::String) ? app::trim(input["id"].string()) : "";
  const string title = input["title"].is(Json::String) ? app::trim(input["title"].string()) : "";
  if (!validId(id)) out.errors.push_back("The name id must start with a letter or number and use only "
                                           "lowercase letters, numbers, dots, underscores, and hyphens.");
  if (std::find(catalogIds.begin(), catalogIds.end(), id) != catalogIds.end()) {
    out.errors.push_back("A built-in recipe already uses '" + id + "'.");
  }
  if (title.empty()) out.errors.push_back("Give the model a name.");
  if (title.size() > 80) out.errors.push_back("The name must be 80 characters or fewer.");

  const Json& files = input["files"];
  const vector<Json> list = files.is(Json::Array) ? files.items() : vector<Json>();
  map<string, int> counts = {{"model", 0}, {"mmproj", 0}, {"draft", 0}};
  for (const Json& file : list) {
    const string role = file["role"].is(Json::String) ? file["role"].string() : jsString(file["role"]);
    if (!validRole(file["role"].is(Json::String) ? file["role"].string() : "")) {
      out.errors.push_back("Unknown file role '" + role + "'.");
      continue;
    }
    counts[file["role"].string()]++;
    const string absolutePath =
        file["absolutePath"].is(Json::String) ? app::trim(file["absolutePath"].string()) : "";
    if (absolutePath.empty() || !isAbsolutePath(absolutePath)) {
      out.errors.push_back("Choose a full path for the " + file["role"].string() + " file.");
    } else if (!app::lower(absolutePath).ends_with(".gguf")) {
      out.errors.push_back("The " + file["role"].string() + " file must be a .gguf file.");
    } else if (recipePathForbidden(absolutePath)) {
      out.errors.push_back("The " + file["role"].string() + " file path is not allowed.");
    }
    out.files.push_back({file["role"].string(), absolutePath});
  }
  if (counts["model"] != 1) out.errors.push_back("Choose one model file.");
  if (counts["mmproj"] > 1) out.errors.push_back("Choose at most one projector file.");
  if (counts["draft"] > 1) out.errors.push_back("Choose at most one draft file.");

  Json preset = Json::object();
  if (input["preset"].is(Json::Object)) {
    for (const auto& [key, value] : input["preset"].members()) {
      const CheckedValue checked = checkPresetValue(key, value);
      if (!checked.ok)
        out.errors.push_back(checked.error);
      else
        preset.set(key, checked.value);
    }
  }
  for (const string& key : presetKeys()) {
    if (!preset[key]) out.errors.push_back("Missing setting " + key + ".");
  }
  const bool wantsDraft =
      preset["spec-type"].is(Json::String) && specTypeNeedsDraft(preset["spec-type"].string());
  if (wantsDraft && counts["draft"] != 1) {
    out.errors.push_back("Drafting '" + preset["spec-type"].string() + "' needs a draft file.");
  }
  if (!out.errors.empty()) return out;
  out.ok = true;
  out.id = id;
  out.title = title;
  out.preset = preset;
  return out;
}

string saveAsFor(const string& id, const string& absolutePath, const map<string, bool>& taken) {
  const string base = baseName(absolutePath);
  if (!hasLower(taken, base)) return base;
  string name = id + "--" + base;
  long n = 2;
  while (hasLower(taken, name)) {
    name = id + "--" + std::to_string(n) + "--" + base;
    n++;
  }
  return name;
}

Json assembleCustomRecipe(const string& id, const string& title, const Json& preset,
                          const vector<Json>& files) {
  double ctx = preset["ctx-size"].number(std::numeric_limits<double>::quiet_NaN());
  if (!std::isfinite(ctx)) ctx = 8192;
  bool vision = false;
  Json stored = Json::array();
  for (const Json& file : files) {
    if (file["role"].string() == "mmproj") vision = true;
    stored.push(Json::object({{"role", file["role"]},
                             {"absolutePath", file["absolutePath"]},
                             {"saveAs", file["saveAs"]},
                             {"size", file["size"]},
                             {"sha256", app::lower(file["sha256"].string())},
                             {"repo", ""},
                             {"path", ""}}));
  }
  return Json::object({{"id", id},
                       {"title", title},
                       {"summary", kCustomSummary},
                       {"memoryGB", 0},
                       {"custom", true},
                       {"files", stored},
                       {"preset", preset},
                       {"copilot", Json::object({{"name", title},
                                                 {"vision", vision},
                                                 {"maxPromptTokens", ctx}})}});
}

CustomDocument parseCustomDocument(const Json& raw) {
  if (!raw || (raw.is(Json::String) && raw.string().empty())) return {{}, {}};
  if (!raw.is(Json::Object)) return {{}, "config/custom-recipes.json must be a JSON object."};
  if (!raw["recipes"]) return {{}, {}};
  if (!raw["recipes"].is(Json::Array)) return {{}, "config/custom-recipes.json recipes must be a list."};
  CustomDocument out;
  for (const Json& entry : raw["recipes"].items()) {
    if (!entry.is(Json::Object)) continue;
    if (!entry["id"].is(Json::String) || !entry["title"].is(Json::String)) continue;
    if (!entry["files"].is(Json::Array)) continue;
    out.recipes.push_back(entry);
  }
  return out;
}

vector<Json> upsertCustomRecipe(const vector<Json>& recipes, const Json& next) {
  vector<Json> out;
  for (const Json& recipe : recipes) {
    if (recipe["id"].string() != next["id"].string()) out.push_back(recipe);
  }
  out.push_back(next);
  return out;
}

vector<Json> removeCustomRecipe(const vector<Json>& recipes, const string& id) {
  vector<Json> out;
  for (const Json& recipe : recipes) {
    if (recipe["id"].string() != id) out.push_back(recipe);
  }
  return out;
}

vector<KnownFile> knownFiles(const Json& catalogRecipes, const vector<Json>& custom,
                             const string& modelsDir) {
  vector<KnownFile> out;
  if (catalogRecipes.is(Json::Array)) {
    for (const Json& recipe : catalogRecipes.items()) {
      if (!recipe["files"].is(Json::Array)) continue;
      for (const Json& file : recipe["files"].items()) {
        const string saveAs = file["saveAs"].string();
        if (saveAs.empty() || !paths::safeSaveAs(saveAs)) continue;
        const string absolutePath = os::utf8(os::join(os::wide(modelsDir), os::wide(saveAs)));
        out.push_back({recipe["id"].string(), recipe["title"].string(file["id"].string().c_str()),
                       file["role"].string("model"), absolutePath, saveAs, file["sha256"].string(),
                       file["repo"].string(), false, file["size"].number()});
      }
    }
  }
  for (const Json& recipe : custom) {
    if (!recipe["files"].is(Json::Array)) continue;
    for (const Json& file : recipe["files"].items()) {
      out.push_back({recipe["id"].string(), recipe["title"].string(), file["role"].string(),
                     file["absolutePath"].string(), file["saveAs"].string(), file["sha256"].string(), "",
                     true, file["size"].number()});
    }
  }
  return out;
}

namespace {

vector<StoppedRecipe> uniqueRecipes(const vector<KnownFile>& files) {
  vector<StoppedRecipe> out;
  for (const KnownFile& file : files) {
    if (std::none_of(out.begin(), out.end(), [&](const StoppedRecipe& r) { return r.id == file.recipeId; })) {
      out.push_back({file.recipeId, file.recipeTitle});
    }
  }
  return out;
}

}  // namespace

DeletePlan planFileDelete(const string& targetPath, const vector<KnownFile>& known, bool partExists) {
  vector<KnownFile> hits;
  for (const KnownFile& file : known) {
    if (samePath(file.absolutePath, targetPath)) hits.push_back(file);
  }
  if (hits.empty()) return {false, "That file is not in the library.", {}, {}, {}};
  DeletePlan plan{true, {}, {{hits[0].absolutePath, "file"}}, {}, uniqueRecipes(hits)};
  if (partExists) plan.remove.push_back({hits[0].absolutePath + ".part", "part"});
  return plan;
}

DeletePlan planRecipeDelete(const string& recipeId, const vector<KnownFile>& known,
                            const vector<string>& partPaths) {
  vector<KnownFile> mine;
  for (const KnownFile& file : known) {
    if (file.recipeId == recipeId) mine.push_back(file);
  }
  if (mine.empty()) return {false, "That custom recipe is not in the library.", {}, {}, {}};
  DeletePlan plan{true, {}, {}, {}, uniqueRecipes(mine)};
  for (const KnownFile& file : mine) {
    vector<string> others;
    for (const KnownFile& item : known) {
      if (item.recipeId == recipeId || !samePath(item.absolutePath, file.absolutePath)) continue;
    others.push_back(item.recipeTitle);
    }
    if (!others.empty()) {
      string names;
      for (size_t i = 0; i < others.size(); i++) names += (i ? ", " : "") + others[i];
      plan.keep.push_back({file.absolutePath, "Still used by " + names + "."});
      continue;
    }
    plan.remove.push_back({file.absolutePath, "file"});
    for (const string& part : partPaths) {
      if (samePath(part, file.absolutePath + ".part")) plan.remove.push_back({part, "part"});
    }
  }
  return plan;
}

namespace {

struct Expected {
  bool none = true, conflict = false;
  double size = 0;
  string sha256;
};

Expected expectedOf(const vector<KnownFile>& matches) {
  vector<KnownFile> withHash;
  for (const KnownFile& file : matches) {
    if (!file.sha256.empty() && file.size > 0) withHash.push_back(file);
  }
  if (withHash.empty()) return {};
  Expected out{false, false, withHash[0].size, app::lower(withHash[0].sha256)};
  for (const KnownFile& file : withHash) {
    if (file.size != out.size || app::lower(file.sha256) != out.sha256) {
      out.conflict = true;
      return out;
    }
  }
  return out;
}

}  // namespace

Json describeLibrary(const std::string& modelsDir, bool folderMissing, const vector<DirEntry>& entries,
                     const vector<OutsideFile>& outside, const vector<KnownFile>& known,
                     const map<string, VerifyRecord>& verified, const Json& freeBytes) {
  Json files = Json::array();
  map<string, bool> seen;  // by normalized path, entries first
  auto add = [&](const string& absolutePath, double size, bool inModelsFolder) {
    const string key = normalizePath(absolutePath);
    if (seen.count(key)) return;
    seen[key] = true;
    vector<KnownFile> matches;
    for (const KnownFile& file : known) {
      if (samePath(file.absolutePath, absolutePath)) matches.push_back(file);
    }
    const auto at = verified.find(key);
    Json recipes = Json::array();
    for (const KnownFile& file : matches) {
      recipes.push(Json::object({{"id", file.recipeId}, {"title", file.recipeTitle}, {"role", file.role}}));
    }
    string repairId;
    for (const KnownFile& file : matches) {
      if (!file.custom && !file.repo.empty()) {
        repairId = file.recipeId;
        break;
      }
    }
    const Expected expected = expectedOf(matches);
    Json expectedJson;
    if (!expected.none) {
      expectedJson = expected.conflict ? Json::object({{"conflict", true}})
                                       : Json::object({{"size", expected.size}, {"sha256", expected.sha256}});
    }
    files.push(Json::object({{"name", baseName(absolutePath)},
                             {"absolutePath", absolutePath},
                             {"size", size},
                             {"inModelsFolder", inModelsFolder},
                             {"recipes", recipes},
                             {"lastVerifiedAt", at == verified.end() ? null() : Json(at->second.at)},
                             {"lastVerifiedOk", at == verified.end() ? null() : Json(at->second.ok)},
                             {"repairRecipeId", repairId.empty() ? null() : Json(repairId)},
                             {"expected", expectedJson}}));
  };
  for (const DirEntry& entry : entries) add(entry.absolutePath, entry.size, true);
  for (const OutsideFile& file : outside) add(file.absolutePath, file.size, false);
  // A partial download sits beside the real name. Offer repair when a catalog recipe owns that name.
  for (Json& row : files.items()) {
    if (row["repairRecipeId"] || !app::lower(row["name"].string()).ends_with(".part")) continue;
    const string stem = row["name"].string().substr(0, row["name"].string().size() - 5);
    for (const KnownFile& file : known) {
      if (!file.custom && !file.repo.empty() && app::lower(file.saveAs) == app::lower(stem)) {
        row.set("repairRecipeId", file.recipeId);
        break;
      }
    }
  }
  vector<Json> rows = files.items();
  std::sort(rows.begin(), rows.end(),
            [](const Json& a, const Json& b) {
              return app::compareNames(a["name"].string(), b["name"].string()) < 0;
            });
  double total = 0;
  for (const DirEntry& entry : entries) total += entry.size;
  double outsideBytes = 0;
  for (const Json& row : rows) {
    if (!row["inModelsFolder"].boolean()) outsideBytes += row["size"].number();
  }
  return Json::object({{"modelsDir", modelsDir},
                       {"folderMissing", folderMissing},
                       {"files", Json::array(rows)},
                       {"totalBytes", total},
                       {"outsideBytes", outsideBytes},
                       {"freeBytes", freeBytes}});
}

Json chatRecipes(const vector<Json>& recipes, const vector<OutsideFile>& present) {
  Json out = Json::array();
  for (const Json& recipe : recipes) {
    if (!recipe["files"].is(Json::Array)) continue;
    bool ready = true;
    for (const Json& file : recipe["files"].items()) {
      bool found = false;
      for (const OutsideFile& item : present) {
        const bool same = samePath(item.absolutePath, file["absolutePath"].string());
        if (same && item.size == file["size"].number()) {
          found = true;
          break;
        }
      }
      if (!found) {
        ready = false;
        break;
      }
    }
    if (!ready) continue;
    Json stored = Json::array();
    for (const Json& file : recipe["files"].items()) {
      stored.push(Json::object({{"role", file["role"]},
                               {"repo", file["repo"]},
                               {"path", file["absolutePath"]},
                               {"saveAs", file["saveAs"]},
                               {"size", file["size"]},
                               {"sha256", file["sha256"]}}));
    }
    out.push(Json::object({{"id", recipe["id"]},
                           {"title", recipe["title"]},
                           {"summary", recipe["summary"]},
                           {"memoryGB", recipe["memoryGB"]},
                           {"files", stored},
                           {"copilot", recipe["copilot"]}}));
  }
  return out;
}

PreparedImport prepareImport(const Json& input, const vector<string>& catalogIds,
                             const map<string, bool>& taken, const vector<MeasuredFile>& measured) {
  const ValidatedRecipe checked = validateCustomRecipe(input, catalogIds);
  if (!checked.ok) return {false, Json(), checked.errors};
  map<string, bool> used = taken;
  vector<Json> files;
  for (const CustomFile& file : checked.files) {
    const MeasuredFile* found = nullptr;
    for (const MeasuredFile& item : measured) {
      if (item.role == file.role && samePath(item.absolutePath, file.absolutePath)) {
        found = &item;
        break;
      }
    }
    if (!found) return {false, Json(), {"A chosen file could not be measured."}};
    const string saveAs = saveAsFor(checked.id, file.absolutePath, used);
    used[app::lower(saveAs)] = true;
    files.push_back(Json::object({{"role", file.role},
                                  {"absolutePath", file.absolutePath},
                                  {"saveAs", saveAs},
                                  {"size", found->size},
                                  {"sha256", found->sha256}}));
  }
  return {true, assembleCustomRecipe(checked.id, checked.title, checked.preset, files), {}};
}

string formatBytes(const Json& n) {
  const double v = n.number(std::numeric_limits<double>::quiet_NaN());
  if (!n.is(Json::Number) || !std::isfinite(v) || v < 0) return "\xE2\x80\x94";
  char b[64];
  if (v < 1000) {
    snprintf(b, sizeof b, "%d B", static_cast<int>(std::llround(v)));
    return b;
  }
  if (v < 1e6) {
    snprintf(b, sizeof b, "%.1f KB", v / 1e3);
    return b;
  }
  if (v < 1e9) {
    snprintf(b, sizeof b, "%.1f MB", v / 1e6);
    return b;
  }
  snprintf(b, sizeof b, "%.1f GB", v / 1e9);
  return b;
}

}  // namespace core::library
