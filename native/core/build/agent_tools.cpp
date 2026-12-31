// The fixed tools a model gets: typed arguments, checked before use, run in this process.
#include "build/agent_tools.h"

#include <algorithm>
#include <cmath>
#include <string>
#include <vector>

#include "logic.h"
#include "programs.h"

#include "build/events.h"
#include "build/gates_common.h"
#include "build/gates_runner.h"
#include "build/journal.h"
#include "build/preset.h"
#include "build/recipe_files.h"
#include "build/router_tools.h"
#include "build/run.h"
#include "build/script_tools.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {
namespace deploy {

// The preset table below: key rows for the schema and the prompts.
struct PresetRule;
const PresetRule* presetRule(const std::string& key);

namespace {

const char* kRecipePattern = "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$";
const char* kSaveAsPattern = "^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$";
const char* kGateIds[] = {"files",  "router",     "load",        "chat",      "prompt-cache",
                          "speed",  "quality",    "long-answer", "copilot", nullptr};
const char* kSources[] = {"router", "services", "builder", nullptr};
const char* kPresetKeys[] = {"ctx-size",      "ubatch-size",  "batch-size",   "spec-draft-n-max", "spec-type",
                             "cache-type-k",  "cache-type-v", "flash-attn",   "fit",               "image-min-tokens",
                             nullptr};

Json stringProperty(const char* pattern = nullptr) {
  Json out = Json::object({{"type", "string"}});
  if (pattern) out.set("pattern", pattern);
  return out;
}

Json stringEnum(std::initializer_list<const char*> values) {
  Json items = Json::array();
  for (const char* value : values) items.push(Json(value));
  return Json::object({{"type", "string"}, {"enum", items}});
}

Json anyStringNumberBool() {
  Json items = Json::array();
  items.push(Json::object({{"type", "string"}}));
  items.push(Json::object({{"type", "number"}}));
  items.push(Json::object({{"type", "boolean"}}));
  return Json::object({{"anyOf", items}});
}

Json objectSchema(const vector<std::pair<string, Json>>& properties, const vector<string>& required) {
  Json props = Json::object();
  for (const auto& [name, schema] : properties) props.set(name, schema);
  Json names = Json::array();
  for (const string& name : required) names.push(name);
  return Json::object(
      {{"type", "object"}, {"properties", props}, {"required", names}, {"additionalProperties", false}});
}

const std::vector<ToolDef>& tools() {
  static const std::vector<ToolDef> list = {
      {"check_pc",
       "Check this PC: architecture, memory, free disk on the models drive, and the NVIDIA GPU. Use before a "
       "download.",
       objectSchema({}, {})},
      {"list_recipes",
       "List every catalog recipe and whether its files are already on disk.",
       objectSchema({}, {})},
      {"download_recipe",
       "Download one recipe's model files. The download resumes and the catalog SHA-256 is checked.",
       objectSchema({{"recipe", stringProperty(kRecipePattern)}}, {"recipe"})},
      {"start_router",
       "Write presets, including overrides, and start the local model router. A running router reloads the "
       "presets, so a recipe downloaded since it started is listed. Pass restart true to stop and start a router "
       "this repo started (it never stops another program's server).",
       objectSchema({{"restart", Json::object({{"type", "boolean"}})}}, {})},
      {"stop_router",
       "Stop the local model router using only the saved PID from this repo's scripts.",
       objectSchema({}, {})},
      {"load_model",
       "Load one recipe on the router and wait until it is loaded, failed, or the wait times out.",
       objectSchema({{"recipe", stringProperty(kRecipePattern)}}, {"recipe"})},
      {"get_preset",
       "Read one recipe's catalog preset and the saved overrides for that recipe.",
       objectSchema({{"recipe", stringProperty(kRecipePattern)}}, {"recipe"})},
      {"set_preset_value",
       "Change one allowed preset value for a recipe. The value is checked and journaled before it is saved.",
       objectSchema({{"recipe", stringProperty(kRecipePattern)},
                     {"key", stringEnum({"ctx-size", "ubatch-size", "batch-size", "spec-draft-n-max",
                                             "spec-type", "cache-type-k", "cache-type-v", "flash-attn",
                                             "fit", "image-min-tokens"})},
                     {"value", anyStringNumberBool()}},
                    {"recipe", "key", "value"})},
      {"run_gates",
       "Measure the gates for a recipe. Use after every change.",
       objectSchema({{"recipe", stringProperty(kRecipePattern)},
                     {"gates",
                      Json::object({{"type", "array"},
                                    {"items", Json::object({{"type", "string"},
                                                             {"enum", Json::array({Json("files"), Json("router"),
                                                                                    Json("load"), Json("chat"),
                                                                                    Json("prompt-cache"),
                                                                                    Json("speed"), Json("quality"),
                                                                                    Json("long-answer"),
                                                                                    Json("copilot")})}})},
                                    {"maxItems", 32}})}},
                    {"recipe"})},
      {"register_copilot",
       "Register one recipe in the GitHub Copilot app. The app must be closed; its database is backed up first.",
       objectSchema({{"recipe", stringProperty(kRecipePattern)}}, {"recipe"})},
      {"read_log",
       "Read up to 200 lines from the router log, the services log, or the builder log.",
       objectSchema({{"source",
                      Json::object({{"type", "string"},
                                    {"enum", Json::array({Json("router"), Json("services"), Json("builder")})}})},
                     {"lines",
                      Json::object(
                          {{"type", "integer"}, {"minimum", 1}, {"maximum", 200}})}},
                    {"source"})},
      {"rollback",
       "Undo the changes of this build back to an entry, newest first. The Copilot database is restored only when the "
       "app is closed.",
       objectSchema({{"toEntry", Json::object({{"type", "integer"}, {"minimum", 0}})}}, {})},
      {"check_recipe_files",
       "Ask Hugging Face whether each file of a recipe is still there and unchanged: ok, changed (re-uploaded), "
       "moved, gone, or unreadable, with the trusted replacement when there is one. Use when a download fails or "
       "the files gate fails. Changes nothing.",
       objectSchema({{"recipe", stringProperty(kRecipePattern)}}, {"recipe"})},
      {"use_recipe_file",
       "Pin a trusted publisher's re-uploaded or moved file (one that check_recipe_files marks canPin) for this PC. "
       "The new size and SHA-256 come from Hugging Face. Journaled. Call download_recipe next.",
       objectSchema({{"recipe", stringProperty(kRecipePattern)}, {"saveAs", stringProperty(kSaveAsPattern)}},
                    {"recipe", "saveAs"})},
  };
  return list;
}

string typeWord(const Json& value) {
  if (value.is(Json::Null)) return "null";
  if (value.is(Json::Bool)) return "boolean";
  if (value.is(Json::Number)) return "number";
  if (value.is(Json::String)) return "string";
  if (value.is(Json::Array)) return "array";
  if (value.is(Json::Object)) return "object";
  return "unknown";
}

bool hasKey(const Json& args, const string& key) {
  if (!args.is(Json::Object)) return false;
  for (const auto& [name, _] : args.members()) {
    (void)_;
    if (name == key) return true;
  }
  return false;
}

bool inList(const string& value, const char** list) {
  for (const char** item = list; *item; item++) {
    if (value == *item) return true;
  }
  return false;
}

string enumWords(const char** list) {
  string out;
  for (const char** item = list; *item; item++) {
    if (item != list) out += "|";
    out += "\"";
    out += *item;
    out += "\"";
  }
  return out;
}

// A missing argument reads as undefined, as the schema checker reports it.
string checkRequiredString(const string& name, const Json& args, const string& key, const char* pattern) {
  const Json& value = args[key];
  if (!hasKey(args, key) || value.is(Json::Null))
    return "Bad arguments for " + name + ": Invalid input: expected string, received undefined.";
  if (!value.is(Json::String))
    return "Bad arguments for " + name + ": Invalid input: expected string, received " + typeWord(value) + ".";
  if (!Pattern(pattern).is(value.string())) {
    return "Bad arguments for " + name + ": Invalid string: must match pattern \"" + pattern + "\".";
  }
  return {};
}

// An optional integer with the schema's range; missing reads as the default.
string checkOptionalInt(const string& name, const Json& args, const string& key, long long min, long long max,
                        long long& out, long long fallback) {
  out = fallback;
  if (!hasKey(args, key)) return {};
  const Json& value = args[key];
  if (!value.is(Json::Number))
    return "Bad arguments for " + name + ": Invalid input: expected number, received " + typeWord(value) + ".";
  const double number = value.number(0);
  if (number != std::floor(number) || !std::isfinite(number))
    return "Bad arguments for " + name + ": Invalid input: expected int, received number.";
  if (number < static_cast<double>(min))
    return "Bad arguments for " + name + ": Too small: expected number to be >=" + std::to_string(min) + ".";
  if (number > static_cast<double>(max))
    return "Bad arguments for " + name + ": Too big: expected number to be <=" + std::to_string(max) + ".";
  out = static_cast<long long>(number);
  return {};
}

}  // namespace

// The same range and enum rules the preset check enforces, so a value outside them is refused
// at the schema. Kept in step with validatePresetValue by the preset tests.
struct PresetRule {
  const char* key;
  bool isInt = false;
  long long min = 0, max = 0;
  vector<string> values;
};
const PresetRule kPresetRules[] = {
    {"ctx-size", true, 8192, 262144, {}},
    {"ubatch-size", false, 0, 0, {"256", "512", "1024", "2048"}},
    {"batch-size", false, 0, 0, {"512", "1024", "2048", "4096"}},
    {"spec-draft-n-max", true, 1, 16, {}},
    {"spec-type",
     false,
     0,
     0,
     {"none", "draft-mtp", "draft-dspark", "draft-dflash", "draft-dflash2", "ngram-simple",
      "ngram-simple,draft-mtp"}},
    {"cache-type-k", false, 0, 0, {"f16", "q8_0"}},
    {"cache-type-v", false, 0, 0, {"f16", "q8_0"}},
    {"flash-attn", false, 0, 0, {"on", "off"}},
    {"fit", false, 0, 0, {"on", "off"}},
    {"image-min-tokens", true, 256, 4096, {}},
};
const PresetRule* presetRule(const string& key) {
  for (const PresetRule& rule : kPresetRules) {
    if (key == rule.key) return &rule;
  }
  return nullptr;
}

vector<PresetRuleDesc> presetRules() {
  vector<PresetRuleDesc> out;
  for (const PresetRule& rule : kPresetRules) {
    PresetRuleDesc desc;
    desc.key = rule.key;
    desc.isInt = rule.isInt;
    desc.min = rule.min;
    desc.max = rule.max;
    desc.values = rule.values;
    out.push_back(desc);
  }
  return out;
}


string checkSetPresetValue(const Json& args) {
  const string name = "set_preset_value";
  const Json& key = args["key"];
  if (!hasKey(args, "key") || key.is(Json::Null))
    return "Bad arguments for " + name + ": Invalid input: expected string, received undefined.";
  if (!key.is(Json::String) || !inList(key.string(), kPresetKeys))
    return "Bad arguments for " + name + ": Invalid option: expected one of " + enumWords(kPresetKeys) + ".";
  const Json& value = args["value"];
  if (!hasKey(args, "value") || value.is(Json::Null))
    return "Bad arguments for " + name + ": Invalid input: expected string, received undefined.";
  if (!value.is(Json::String) && !value.is(Json::Number) && !value.is(Json::Bool))
    return "Bad arguments for " + name + ": Invalid input: expected string, received " + typeWord(value) + ".";
  // The same range and enum rules the preset check enforces.
  const PresetRule* rule = presetRule(key.string());
  if (!rule) return "Bad arguments for " + name + ": Invalid option: expected one of " + enumWords(kPresetKeys) + ".";
  if (rule->isInt) {
    if (!value.is(Json::Number) || value.number(0) != std::floor(value.number(0)) ||
        value.number(0) < static_cast<double>(rule->min) || value.number(0) > static_cast<double>(rule->max))
      return "Bad arguments for " + name + ": " + key.string() + " must be an integer from " +
             std::to_string(rule->min) + " to " + std::to_string(rule->max) + ".";
    return {};
  }
  const string text = value.is(Json::String) ? value.string() : value.dump();
  for (const string& allowed : rule->values) {
    if (text == allowed) return {};
  }
  string list;
  for (const string& allowed : rule->values) list += (list.empty() ? "" : ", ") + allowed;
  return "Bad arguments for " + name + ": " + key.string() + " must be one of: " + list + ".";
}

const std::vector<ToolDef>& agentToolList() { return tools(); }

std::string checkToolCall(const std::string& name, const Json& args) {
  const std::vector<ToolDef>& list = tools();
  bool known = false;
  for (const ToolDef& tool : list) {
    if (tool.name == name) {
      known = true;
      break;
    }
  }
  if (!known) {
    string names;
    for (const ToolDef& tool : list) names += (names.empty() ? "" : ", ") + tool.name;
    return "There is no tool named \"" + name + "\". The tools are: " + names + ".";
  }
  if (!args.is(Json::Object))
    return "Bad arguments for " + name + ": Invalid input: expected object, received " + typeWord(args) + ".";
  vector<string> keyList;
  if (name == "download_recipe" || name == "load_model" || name == "get_preset" ||
      name == "register_copilot" || name == "check_recipe_files")
    keyList = {"recipe"};
  if (name == "start_router") keyList = {"restart"};
  if (name == "set_preset_value") keyList = {"recipe", "key", "value"};
  if (name == "run_gates") keyList = {"recipe", "gates"};
  if (name == "read_log") keyList = {"source", "lines"};
  if (name == "rollback") keyList = {"toEntry"};
  if (name == "use_recipe_file") keyList = {"recipe", "saveAs"};
  for (const auto& [key, _] : args.members()) {
    (void)_;
    if (std::find(keyList.begin(), keyList.end(), key) == keyList.end())
      return "Bad arguments for " + name + ": Unrecognized key: \"" + key + "\".";
  }
  if (name == "set_preset_value") {
    if (const string refusal = checkRequiredString(name, args, "recipe", kRecipePattern); !refusal.empty())
      return refusal;
    return checkSetPresetValue(args);
  }
  if (name == "use_recipe_file") {
    if (const string refusal = checkRequiredString(name, args, "recipe", kRecipePattern); !refusal.empty())
      return refusal;
    return checkRequiredString(name, args, "saveAs", kSaveAsPattern);
  }
  if (name == "run_gates") {
    if (const string refusal = checkRequiredString(name, args, "recipe", kRecipePattern); !refusal.empty())
      return refusal;
    if (!hasKey(args, "gates")) return {};
    const Json& gates = args["gates"];
    if (!gates.is(Json::Array))
      return "Bad arguments for " + name + ": Invalid input: expected array, received " + typeWord(gates) + ".";
    if (gates.items().size() > 32)
      return "Bad arguments for " + name + ": Too big: expected array to have <=32 items.";
    for (const Json& gate : gates.items()) {
      if (!gate.is(Json::String) || !inList(gate.string(), kGateIds))
        return "Bad arguments for " + name + ": Invalid option: expected one of " + enumWords(kGateIds) + ".";
    }
    return {};
  }
  if (name == "read_log") {
    const Json& source = args["source"];
    if (!hasKey(args, "source") || source.is(Json::Null))
      return "Bad arguments for " + name + ": Invalid input: expected string, received undefined.";
    if (!source.is(Json::String) || !inList(source.string(), kSources))
      return "Bad arguments for " + name + ": Invalid option: expected one of " + enumWords(kSources) + ".";
    long long lines = 200;
    return checkOptionalInt(name, args, "lines", 1, 200, lines, 200);
  }
  if (name == "rollback") {
    long long toEntry = 0;
    return checkOptionalInt(name, args, "toEntry", 0, 9007199254740991ll, toEntry, 0);
  }
  if (name == "start_router") {
    if (!hasKey(args, "restart")) return {};
    const Json& restart = args["restart"];
    if (!restart.is(Json::Bool))
      return "Bad arguments for " + name + ": Invalid input: expected boolean, received " + typeWord(restart) + ".";
    return {};
  }
  if (name == "download_recipe" || name == "load_model" || name == "get_preset" ||
      name == "register_copilot" || name == "check_recipe_files")
    return checkRequiredString(name, args, "recipe", kRecipePattern);
  return {};
}


namespace {

void replaceAll(string& text, const string& what, const char* by) {
  if (what.size() < 3) return;
  for (size_t at = 0; (at = text.find(what, at)) != string::npos; at += strlen(by)) text.replace(at, what.size(), by);
}

}  // namespace

// Without the user's name and secrets: the values of variables that hold some, then everything that looks like one.
std::string redactToolOutput(const std::string& text) {
  string out = text;
  if (wchar_t* all = GetEnvironmentStringsW()) {
    for (const wchar_t* at = all; *at; at += wcslen(at) + 1) {
      const string entry = os::utf8(at);
      const size_t eq = entry.find('=', 1);  // one that begins with it is the folder of a drive
      if (eq != string::npos && entry.size() - eq > 12 && process::secretName(entry.substr(0, eq)))
        replaceAll(out, entry.substr(eq + 1), "[redacted]");
    }
    FreeEnvironmentStringsW(all);
  }
  const string home = os::utf8(os::env(L"USERPROFILE")), other = os::utf8(os::env(L"HOMEDRIVE") + os::env(L"HOMEPATH"));
  for (string folder : {home, other}) {
    replaceAll(out, folder, "%USERPROFILE%");
    std::replace(folder.begin(), folder.end(), '\\', '/');
    replaceAll(out, folder, "%USERPROFILE%");
  }
  return app::redact(out);
}

}  // namespace deploy
}  // namespace core
