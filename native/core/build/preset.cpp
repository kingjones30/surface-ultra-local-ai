// Recipe presets: the values a build may tune, checked before they are stored.
#include "build/preset.h"

#include <string>
#include <vector>

#include "build/events.h"
#include "build/journal.h"
#include "core.h"
#include "logic.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {
namespace deploy {

// ---- preset

namespace {

struct PresetRule {
  bool isInt = false;
  long long min = 0, max = 0;
  vector<string> allowed;
};

bool presetRule(const string& key, PresetRule& rule) {
  if (key == "ctx-size") return (rule = {true, 8192, 262144, {}}, true);
  if (key == "ubatch-size") return (rule = {false, 0, 0, {"256", "512", "1024", "2048"}}, true);
  if (key == "batch-size") return (rule = {false, 0, 0, {"512", "1024", "2048", "4096"}}, true);
  if (key == "spec-draft-n-max") return (rule = {true, 1, 16, {}}, true);
  if (key == "spec-type") {
    return (rule = {false, 0, 0, {"none", "draft-mtp", "draft-dspark", "draft-dflash", "draft-dflash2",
                                  "ngram-simple", "ngram-simple,draft-mtp"}},
            true);
  }
  if (key == "cache-type-k" || key == "cache-type-v") return (rule = {false, 0, 0, {"f16", "q8_0"}}, true);
  if (key == "flash-attn" || key == "fit") return (rule = {false, 0, 0, {"on", "off"}}, true);
  if (key == "image-min-tokens") return (rule = {true, 256, 4096, {}}, true);
  return false;
}

string allowedKeys() {
  return "ctx-size, ubatch-size, batch-size, spec-draft-n-max, spec-type, cache-type-k, cache-type-v, "
         "flash-attn, fit, image-min-tokens";
}

bool specTypeNeedsDraft(const string& value) {
  size_t at = 0;
  while (at <= value.size()) {
    size_t end = value.find(',', at);
    if (end == string::npos) end = value.size();
    string part = app::trim(value.substr(at, end - at));
    if (part.rfind("draft", 0) == 0) return true;
    if (end == value.size()) break;
    at = end + 1;
  }
  return false;
}

long long catalogCtxSize(const Json& recipe) {
  const Json& raw = recipe["preset"]["ctx-size"];
  if (raw.is(Json::Number)) {
    const double n = raw.number();
    if (n == std::floor(n)) return static_cast<long long>(n);
  }
  if (raw.is(Json::String) && isDigits(app::trim(raw.string()))) {
    try {
      return std::stoll(app::trim(raw.string()));
    } catch (...) {
    }
  }
  return -1;
}

bool recipeHasDraft(const Json& recipe) {
  if (!recipe["files"].is(Json::Array)) return false;
  for (const Json& file : recipe["files"].items()) {
    if (file["role"].string() == "draft") return true;
  }
  return false;
}

string formatStored(const Json& value) { return value.is(Json::String) ? value.string() : value.dump(); }

}  // namespace

PresetProblem validatePresetValue(const Json& recipe, const string& key, const Json& value) {
  PresetRule rule;
  if (!presetRule(key, rule))
    return {false, {}, "Unknown preset key '" + key + "'. Allowed keys: " + allowedKeys() + "."};
  if (rule.isInt) {
    const long long n = intOr(value, -1);
    if (!value.is(Json::Number) || n < rule.min || n > rule.max ||
        static_cast<double>(n) != value.number())
      return {false, {}, key + " must be an integer from " + std::to_string(rule.min) + " to " +
                            std::to_string(rule.max) + "."};
  } else {
    if (!value.is(Json::String) && !value.is(Json::Number))
      return {false, {}, key + " must be one of the allowed values."};
    const string text = value.is(Json::String) ? value.string() : value.dump();
    bool found = false;
    for (const string& a : rule.allowed) {
      if (value.is(Json::Number) ? value.dump() == a : text == a) found = true;
    }
    if (!found) {
      string list;
      for (const string& a : rule.allowed) list += (list.empty() ? "" : ", ") + a;
      return {false, {}, key + " must be one of: " + list + "."};
    }
  }
  if (key == "ctx-size") {
    const long long cap = catalogCtxSize(recipe);
    if (cap >= 0 && value.number() > static_cast<double>(cap))
      return {false, {},
              "ctx-size " + std::to_string(static_cast<long long>(value.number())) + " exceeds the catalog ctx-size " +
                  std::to_string(cap) + " for recipe " + recipe["id"].string() + "."};
  }
  if (key == "spec-type" && value.is(Json::String) && specTypeNeedsDraft(value.string()) &&
      !recipeHasDraft(recipe))
    return {false, {},
            "spec-type '" + value.string() + "' needs a draft model, and recipe " + recipe["id"].string() +
                " has no draft file."};
  return {true, value, {}};
}

Json readOverrides(const wstring& file) {
  if (!os::isFile(file)) return Json::object();
  string raw;
  if (!os::readFile(file, raw, 1 << 20)) fail("config/overrides.json could not be read, so nothing was changed.");
  if (raw.substr(0, 3) == "\xEF\xBB\xBF") raw = raw.substr(3);
  if (app::trim(raw).empty()) return Json::object();
  Json value;
  if (!Json::parse(raw, value) || !value.is(Json::Object))
    fail("config/overrides.json is not valid JSON, so nothing was changed.");
  return value;
}

Json getPreset(const Core& core, const string& recipe) {
  const Json entry = core.recipe(recipe);
  if (!entry) fail("No recipe named '" + recipe + "' in the recipe list.");
  const Json all = readOverrides(os::join(core.places.repo, L"config\\overrides.json"));
  const Json& overrides = all[recipe];
  return Json::object({{"catalog", entry["preset"]},
                       {"overrides", overrides.is(Json::Object) ? overrides : Json::object()}});
}

vector<string> changedSettings(const Json& recipe, const Json& overrides) {
  vector<string> out;
  if (!overrides.is(Json::Object)) return out;
  for (const auto& [key, value] : overrides.members()) {
    const Json& own = recipe["preset"][key];
    if (value && own && value.dump() != own.dump() && validatePresetValue(recipe, key, own).ok) out.push_back(key);
  }
  return out;
}

string changedNote(const Core& core, const string& recipe) {
  Json preset;
  try {
    preset = getPreset(core, recipe);
  } catch (const std::exception&) {
    return {};  // the start of the router tells what is wrong with the file
  }
  string out;
  for (const string& key : changedSettings(core.recipe(recipe), preset["overrides"]))
    out += (out.empty() ? "" : ", ") + key + " " + formatStored(preset["overrides"][key]) + " (recipe: "
        + formatStored(preset["catalog"][key]) + ")";
  return out.empty() ? out : "Settings changed on this PC: " + out + ".";
}

Json setPresetValue(const Core& core, const string& recipe, const string& key, const Json& value) {
  const Json entry = core.recipe(recipe);
  if (!entry) fail("No recipe named '" + recipe + "' in the recipe list.");
  const PresetProblem checked = validatePresetValue(entry, key, value);
  if (!checked.ok) fail(checked.error);
  const wstring file = os::join(core.places.repo, L"config\\overrides.json");
  const Json current = readOverrides(file);
  if (current[recipe] && !current[recipe].is(Json::Object))
    fail("config/overrides.json entry for " + recipe + " must be an object, so nothing was changed.");
  Json next = current.is(Json::Object) ? current : Json::object();
  Json recipeValues = next[recipe].is(Json::Object) ? next[recipe] : Json::object();
  if (recipeValues[key].dump() == checked.value.dump())
    return Json::object({{"ok", true}, {"detail", key + " is already " + formatStored(checked.value) + " for "
        + recipe + "."}});
  const long long n =
      appendEntry(core, "set_preset_value",
                  Json::object({{"recipe", recipe}, {"key", key}, {"value", checked.value}}), {snapshot(file)});
  try {
    recipeValues.set(key, checked.value);
    next.set(recipe, recipeValues);
    if (!os::writeFile(file, next.dump(2) + "\n")) fail("config/overrides.json could not be written.");
    markResult(core, n, "ok");
  } catch (...) {
    markResult(core, n, "error");
    throw;
  }
  return Json::object(
      {{"ok", true}, {"detail", "Saved " + key + " = " + formatStored(checked.value) + " for " + recipe + "."}});
}

}  // namespace deploy
}  // namespace core
