// The fourteen tool executors: what each model tool does when it runs.
#include "build/agent_tools.h"

#include <algorithm>
#include <cmath>
#include <string>
#include <vector>

#include "logic.h"

#include "build/copilot_list.h"
#include "build/events.h"
#include "build/gates_common.h"
#include "build/gates_runner.h"
#include "build/journal.h"
#include "build/models.h"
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

namespace {

bool hasKey(const Json& args, const string& key) {
  if (!args.is(Json::Object)) return false;
  for (const auto& [name, _] : args.members()) {
    (void)_;
    if (name == key) return true;
  }
  return false;
}

// The last lines of a log file, without loading a hostile file whole.
string tailLogLines(const string& text, long long lines) {
  string normalized;
  normalized.reserve(text.size());
  for (size_t i = 0; i < text.size(); i++) {
    if (text[i] == '\r') {
      normalized += '\n';
      if (i + 1 < text.size() && text[i + 1] == '\n') i++;
    } else
      normalized += text[i];
  }
  vector<string> parts;
  string cur;
  for (char c : normalized) {
    if (c == '\n') {
      parts.push_back(cur);
      cur.clear();
    } else
      cur += c;
  }
  parts.push_back(cur);
  if (!parts.empty() && parts.back().empty()) parts.pop_back();
  const size_t keep = static_cast<size_t>(lines) < parts.size() ? static_cast<size_t>(lines) : parts.size();
  string out;
  for (size_t i = parts.size() - keep; i < parts.size(); i++) {
    if (i > parts.size() - keep) out += '\n';
    out += parts[i];
  }
  return out;
}

// A log is a plain file with one name: not a folder, not a link, no second hard link.
string readLogFile(Core& core, const string& source, long long lines) {
  if (source != "router" && source != "services" && source != "builder")
    fail("source must be 'router', 'services', or 'builder'.");
  if (lines < 1 || lines > 200) fail("lines must be an integer from 1 to 200.");
  wstring file;
  if (source == "router")
    file = os::join(core.places.repo, L"logs\\local-models.log");
  else if (source == "services")
    file = os::join(core.services().dir, L"logs\\ai-services.log");
  else
    file = os::join(stateDir(core), L"builder.log");
  const string missing = "Log file not found (" + source + ").";
  os::Handle handle(CreateFileW(file.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr,
                                OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
  if (!handle) return missing;
  BY_HANDLE_FILE_INFORMATION info = {};
  if (!GetFileInformationByHandle(handle.get(), &info)) return missing;
  if ((info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) || info.nNumberOfLinks != 1) return missing;
  const os::FileInfo entry = os::info(file);
  if (!entry.there || entry.folder || entry.link) return missing;
  const unsigned long long size =
      (static_cast<unsigned long long>(info.nFileSizeHigh) << 32) | info.nFileSizeLow;
  const unsigned long long start = size > 1000000 ? size - 1000000 : 0;
  const DWORD length = static_cast<DWORD>(size - start);
  string text(length, '\0');
  DWORD got = 0;
  LARGE_INTEGER at;
  at.QuadPart = static_cast<LONGLONG>(start);
  if (length > 0 && (!SetFilePointerEx(handle.get(), at, nullptr, FILE_BEGIN) ||
                     !ReadFile(handle.get(), text.data(), length, &got, nullptr) || got != length))
    return missing;
  return tailLogLines(text, lines);
}

string listRecipesText(Core& core) {
  const Json catalog = core.catalog();
  Json out = Json::array();
  if (catalog["recipes"].is(Json::Array)) {
    for (const Json& recipe : catalog["recipes"].items()) {
      const string id = recipe["id"].string();
      out.push(Json::object({{"id", id},
                             {"title", recipe["title"].string()},
                             {"memoryGB", recipe["memoryGB"].number(0)},
                             {"filesPresent", filesPresentLive(core, id)}}));
    }
  }
  return out.dump();
}

string downloadRecipeText(Core& core, const string& recipe, const std::function<bool()>& stop) {
  const string why = downloadModel(core, recipe, stop);
  return Json::object({{"ok", why.empty()}, {"detail", why.empty() ? "Download finished." : why}}).dump();
}

string startRouterText(Core& core, bool restart, const std::function<bool()>& stop) {
  const RouterStart started = startRouterTool(core, restart, stop);
  return Json::object(
             {{"ok", started.ok}, {"base", core.router()}, {"detail", started.detail}})
      .dump();
}

string stopRouterText(Core& core, const std::function<bool()>& stop) {
  const RouterStop stopped = stopRouterTool(core, stop);
  return Json::object({{"ok", stopped.ok}, {"detail", stopped.detail}}).dump();
}

string loadModelText(Core& core, const string& recipe, const std::function<bool()>& stop) {
  const ModelLoad loaded = loadModelTool(core, recipe, stop);
  return Json::object({{"ok", loaded.ok},
                       {"state", loaded.state.empty() ? Json() : Json(loaded.state)},
                       {"seconds", loaded.seconds},
                       {"detail", loaded.detail}})
      .dump();
}

string getPresetText(Core& core, const string& recipe) { return getPreset(core, recipe).dump(); }

string setPresetText(Core& core, const string& recipe, const string& key, const Json& value) {
  const Json saved = setPresetValue(core, recipe, key, value);
  return saved.dump();
}

string runGatesText(Core& core, const string& recipe, const Json& gates, const ToolUse& use) {
  const Json entry = core.recipe(recipe);
  if (!entry || !entry["id"].is(Json::String)) fail("Unknown recipe '" + recipe + "'.");
  GateCtx ctx;
  ctx.core = &core;
  ctx.recipe = entry;
  ctx.standard = loadStandard(core, recipe);
  ctx.strictSpeed = use.strictSpeed;
  ctx.stop = use.stopped;
  vector<string> ids;
  if (gates.is(Json::Array)) {
    for (const Json& gate : gates.items()) ids.push_back(gate.string());
  }
  if (ids.empty()) ids = gatesBeforeCopilot(ctx.standard);
  return runGateSet(ctx, ids).dump();
}

string registerCopilotText(Core& core, const string& recipe, const std::function<bool()>& stop) {
  const ListChange change = addToCopilot(core, recipe, stop);
  return Json::object({{"ok", change.ok}, {"detail", change.detail}}).dump();
}

string rollbackText(Core& core, long long toEntry, long long floor) {
  const auto up = [&core] { return static_cast<bool>(core.localJson("/health")); };
  const bool served = up();
  const long long reverted = undoTo(core, toEntry, floor);
  const vector<Json> entries = readJournal(core);
  string detail;
  bool ok = true;
  if (!entries.empty()) {
    detail = entries.back()["args"]["note"].string();
    ok = entries.back()["args"]["ok"].boolean(true);
  }
  // An undo stops the router of this build. The checks need it again, and so does a model that it serves.
  if (served && !up()) {
    const RouterStart again = startRouterTool(core, false);
    detail += again.ok ? " The router runs again." : " The router did not start again: " + again.detail;
    ok = ok && again.ok;
  }
  return Json::object({{"ok", ok}, {"reverted", reverted}, {"detail", detail}}).dump();
}

}  // namespace

ToolOutcome runToolCall(Core& core, const string& name, const Json& args, const ToolUse& use) {
  // The broker checks every call before it runs: unknown tool, unknown argument, wrong type, too long.
  if (const string refused = checkToolCall(name, args); !refused.empty()) return {false, refused};
  if (name == "check_pc") return {true, checkPcLive(core).dump()};
  if (name == "list_recipes") return {true, listRecipesText(core)};
  if (name == "download_recipe") return {true, downloadRecipeText(core, args["recipe"].string(), use.stopped)};
  if (name == "start_router") return {true, startRouterText(core, args["restart"].boolean(false), use.stopped)};
  if (name == "stop_router" && use.onRouter)
    return {true, Json::object({{"ok", false}, {"detail",
        "The router serves the model that is calling. Call start_router with restart true instead."}}).dump()};
  if (name == "stop_router") return {true, stopRouterText(core, use.stopped)};
  if (name == "load_model") return {true, loadModelText(core, args["recipe"].string(), use.stopped)};
  if (name == "get_preset") return {true, getPresetText(core, args["recipe"].string())};
  if (name == "set_preset_value")
    return {true, setPresetText(core, args["recipe"].string(), args["key"].string(), args["value"])};
  if (name == "run_gates") return {true, runGatesText(core, args["recipe"].string(), args["gates"], use)};
  if (name == "register_copilot" && !use.registerCopilot)
    return {true, Json::object({{"ok", false}, {"detail", "This build leaves GitHub Copilot as it is."}}).dump()};
  if (name == "register_copilot") return {true, registerCopilotText(core, args["recipe"].string(), use.stopped)};
  if (name == "read_log") {
    long long lines = 200;
    if (hasKey(args, "lines")) lines = static_cast<long long>(args["lines"].number(200));
    return {true, Json::object({{"text", readLogFile(core, args["source"].string(), lines)}}).dump()};
  }
  if (name == "rollback") {
    long long toEntry = 0;
    if (hasKey(args, "toEntry")) toEntry = static_cast<long long>(args["toEntry"].number(0));
    return {true, rollbackText(core, toEntry, use.floor)};
  }
  if (name == "check_recipe_files") return {true, checkRecipeFilesText(core, args["recipe"].string())};
  if (name == "use_recipe_file")
    return {true, useRecipeFileText(core, args["recipe"].string(), args["saveAs"].string())};
  fail("There is no tool named \"" + name + "\".");
  return {false, {}};
}

}  // namespace deploy
}  // namespace core
