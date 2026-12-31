// Starting the router once, and restarting only what this repo started.
#include "build/router_tools.h"

#include <string>
#include <vector>

#include <cmath>

#include "core.h"
#include "loopback.h"
#include "logic.h"

#include "build/events.h"
#include "build/gates_common.h"
#include "build/journal.h"
#include "build/models.h"
#include "build/preset.h"
#include "build/script_tools.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {
namespace deploy {

// ---- router tools

bool routerRestartPlan(bool running, bool overridesChanged, bool owned, bool requested) {
  return running && owned && (overridesChanged || requested);
}

vector<string> commandLineArgs(const string& commandLine) {
  vector<string> out;
  string cur;
  bool quoted = false;
  for (size_t i = 0; i < commandLine.size(); i++) {
    const char c = commandLine[i];
    if (quoted) {
      if (c == '"') quoted = false;
      else cur += c;
    } else if (c == '"') quoted = true;
    else if (c == ' ' || c == '\t') {
      if (!cur.empty()) {
        out.push_back(cur);
        cur.clear();
      }
    } else cur += c;
  }
  if (!cur.empty()) out.push_back(cur);
  return out;
}

namespace {

wstring lowerWide(wstring s) {
  for (wchar_t& c : s) {
    if (c >= L'A' && c <= L'Z') c = static_cast<wchar_t>(c + (L'a' - L'A'));
  }
  return s;
}

wstring canonicalPath(const wstring& file) {
  DWORD size = GetLongPathNameW(file.c_str(), nullptr, 0);
  if (size == 0) return lowerWide(file);
  wstring out(size, L'\0');
  DWORD got = GetLongPathNameW(file.c_str(), out.data(), size);
  if (got == 0 || got >= size) return lowerWide(file);
  out.resize(got);
  return lowerWide(out);
}

bool isAbsoluteArg(const string& arg) {
  if (arg.size() >= 3 && ((arg[0] >= 'a' && arg[0] <= 'z') || (arg[0] >= 'A' && arg[0] <= 'Z')) && arg[1] == ':' &&
      (arg[2] == '\\' || arg[2] == '/'))
    return true;
  return arg.size() >= 2 && arg[0] == '\\' && arg[1] == '\\';
}

}  // namespace

// True only when the --models-preset argument itself is this preset file. A relative argument
// does not count: it depends on the router's working folder.
bool commandOwnsPreset(const string& commandLine, const wstring& preset) {
  const wstring want = canonicalPath(preset);
  const vector<string> args = commandLineArgs(commandLine);
  for (size_t i = 0; i < args.size(); i++) {
    if (app::lower(args[i]) != "--models-preset" || i + 1 >= args.size()) continue;
    if (!isAbsoluteArg(args[i + 1])) continue;
    if (canonicalPath(os::wide(args[i + 1])) == want) return true;
  }
  return false;
}

namespace {

wstring configDir(const Core& core) { return os::join(core.places.repo, L"config"); }
wstring pidPath(const Core& core) { return os::join(configDir(core), L"router.pid"); }
wstring iniPath(const Core& core) { return os::join(configDir(core), L"local-models.ini"); }

// The pid file holds one number, as the start script writes it.
long long readPidFile(const wstring& path) {
  string text;
  if (!os::readFile(path, text, 1 << 20)) return 0;
  const string digits = app::trim(text);
  if (digits.empty() || !isDigits(digits)) return 0;
  try {
    return std::stoll(digits);
  } catch (...) {
    return 0;
  }
}

// One process's name and command line from Windows itself, as the scripts read it.
struct WinProcess {
  string name, commandLine;
  bool found = false;
};
WinProcess queryWinProcess(long long pid) {
  if (pid <= 0) return {};
  const string command = "$p = Get-CimInstance Win32_Process -Filter \"ProcessId=" + std::to_string(pid) +
                         "\" -ErrorAction SilentlyContinue; if (-not $p) { exit 2 }; "
                         "@{ name = [string]$p.Name; commandLine = [string]$p.CommandLine } | ConvertTo-Json "
                         "-Compress";
  string out;
  const process::Result r = process::run({process::tool(L"powershell"), L"-NoProfile", L"-Command", os::wide(command)},
                                         20000, {.text = [&](std::string_view line) { out += string(line) + "\n"; }});
  if (!r.started || r.code != 0 || r.timedOut) return {};
  Json parsed;
  if (!Json::parse(app::trim(out), parsed)) return {};
  if (!parsed["name"].is(Json::String)) return {};
  WinProcess info;
  info.name = parsed["name"].string();
  info.commandLine = parsed["commandLine"].is(Json::String) ? parsed["commandLine"].string() : string();
  info.found = true;
  return info;
}

// missing, other, dead, or owned: the pid file against the running task.
string savedOwnership(const Core& core) {
  string text;
  if (!os::readFile(pidPath(core), text, 1 << 20)) return "missing";
  const long long pid = readPidFile(pidPath(core));
  if (pid <= 0) return "other";
  const WinProcess info = queryWinProcess(pid);
  if (!info.found) return "dead";
  if (app::lower(info.name) == "llama-server.exe" && commandOwnsPreset(info.commandLine, iniPath(core))) return "owned";
  return "other";
}

// The ini sections the presets writer reads: comments and blank lines are not values.
std::map<string, std::map<string, string>> parseIni(const string& text) {
  std::map<string, std::map<string, string>> sections;
  string current;
  for (const string& rawLine : splitTextLines(text)) {
    const string line = app::trim(rawLine);
    if (line.empty() || line[0] == '#' || line[0] == ';') continue;
    if (line.size() >= 2 && line.front() == '[' && line.back() == ']') {
      current = line.substr(1, line.size() - 2);
      sections[current];
      continue;
    }
    const size_t eq = line.find('=');
    if (eq == string::npos || current.empty()) continue;
    sections[current][app::trim(line.substr(0, eq))] = app::trim(line.substr(eq + 1));
  }
  return sections;
}

bool sameIniValue(const string& ini, const Json& value) {
  const string text = app::trim(ini);
  if (value.is(Json::Number)) {
    try {
      const double n = std::stod(text);
      return std::isfinite(n) && n == value.number(0);
    } catch (...) {
      return false;
    }
  }
  if (value.is(Json::Bool)) return app::lower(text) == (value.boolean() ? "true" : "false");
  return value.is(Json::String) && text == value.string();
}

// Entries the presets writer emits for one recipe: the catalog preset first, then overrides
// replacing the same key or appending new ones. A null override means no override.
std::map<string, Json> effectivePresetEntries(const Json& catalogPreset, const Json& overrides,
                                              const Json& thinking) {
  std::map<string, Json> entries;
  if (catalogPreset.is(Json::Object)) {
    for (const auto& [name, value] : catalogPreset.members()) {
      const Json& ov = overrides[name];
      entries[name] = ov.is(Json::Null) ? value : ov;
    }
  }
  if (overrides.is(Json::Object)) {
    for (const auto& [name, value] : overrides.members()) {
      if (entries.count(name) || value.is(Json::Null)) continue;
      entries[name] = value;
    }
  }
  // A recipe whose thinking block says zeroLimit false never gets reasoning-budget 0.
  const bool dropZero =
      thinking.is(Json::Object) && thinking["zeroLimit"].is(Json::Bool) && !thinking["zeroLimit"].boolean();
  if (dropZero) entries.erase("reasoning-budget");
  if (entries.count("reasoning") && entries["reasoning"].is(Json::String) && entries["reasoning"].string() == "off") {
    entries.erase("reasoning-effort");
    if (thinking.is(Json::Object) && thinking["off"].is(Json::String) && thinking["off"].string() == "budget") {
      std::map<string, Json> kept;
      for (const auto& [name, value] : entries) {
        if (name == "reasoning" || name == "reasoning-budget" || name == "reasoning-effort") continue;
        kept[name] = value;
      }
      kept["reasoning"] = Json("on");
      kept["reasoning-budget"] = Json(0.0);
      entries = kept;
      if (dropZero) entries.erase("reasoning-budget");
    }
  } else {
    entries.erase("reasoning-effort");
  }
  return entries;
}

// True when the saved overrides are not already reflected in the router's ini.
bool overridesDiffer(const Core& core) {
  const wstring overridesPath = os::join(configDir(core), L"overrides.json");
  if (!os::isFile(overridesPath)) return false;
  Json overrides;
  try {
    overrides = readOverrides(overridesPath);
  } catch (...) {
    return true;
  }
  if (!overrides.is(Json::Object) || overrides.members().empty()) return false;
  string ini;
  if (!os::readFile(iniPath(core), ini, 20 << 20)) return true;
  const auto sections = parseIni(ini);
  for (const auto& [recipeId, values] : overrides.members()) {
    if (!values.is(Json::Object)) return true;
    const Json recipe = core.recipe(recipeId);
    if (!recipe || !recipe["id"].is(Json::String)) return true;
    const auto expected = effectivePresetEntries(recipe["preset"], values, recipe["thinking"]);
    const auto section = sections.find(recipeId);
    const std::map<string, string> empty;
    const auto& have = section == sections.end() ? empty : section->second;
    for (const auto& [key, raw] : values.members()) {
      (void)raw;
      const auto want = expected.find(key);
      // The writer leaves an effort next to thinking off out: not a difference.
      if (want == expected.end()) continue;
      if (want->second.is(Json::Null)) continue;
      const auto got = have.find(key);
      if (got == have.end() || !sameIniValue(got->second, want->second)) return true;
    }
    // The writer never emits an effort next to thinking off, so one in the file is stale.
    if (!expected.count("reasoning-effort") && have.count("reasoning-effort")) return true;
  }
  return false;
}

}  // namespace

RouterStart startRouterTool(Core& core, bool restart, const std::function<bool()>& stop) {
  const Json health = core.localJson("/health");
  const bool running = health.is(Json::Object) && health["status"].string() == "ok";
  const bool changed = running && overridesDiffer(core);
  const string ownership = running ? savedOwnership(core) : "missing";
  const bool owned = ownership == "owned";
  restart = routerRestartPlan(running, changed, owned, restart);
  vector<Undo> undo = {snapshot(iniPath(core))};
  if (!running || restart) undo.push_back(snapshot(pidPath(core)));
  const long long entry =
      appendEntry(core, "start_router", restart ? Json::object({{"restart", true}}) : Json::object(), undo);
  vector<string> notes;
  if (running && !restart && ownership != "owned") {
    notes.push_back(restart || changed
                        ? "The running router was not started by this repo, so it was not restarted. Tell the user "
                          "to close the program that started it, then run the build again."
                        : "The router on this port was not started by this repo, so it was left running.");
  }
  const auto runScript = [&](const char* name) {
    string output;
    const int code = core.script(name, {}, [&](std::string_view line) { output += string(line) + "\n"; }, stop);
    ScriptResult result;
    result.code = code;
    result.hasCode = code >= 0;
    result.out = output;
    return result;
  };
  try {
    if (restart) {
      const ScriptResult stopped = runScript("Stop-Local-Models.ps1");
      notes.push_back(scriptDetail(stopped, "Stop-Local-Models.ps1 finished."));
      if (stopped.code != 0 || stopped.timedOut) {
        markResult(core, entry, "error");
        string detail;
        for (const string& note : notes)
          if (!note.empty()) detail += (detail.empty() ? "" : "\n") + note;
        return {false, detail.empty() ? "Stop-Local-Models.ps1 failed." : detail};
      }
    }
    const ScriptResult result = runScript("Start-Local-Models.ps1");
    const bool ok = result.code == 0 && !result.timedOut;
    if (restart && ok)
      notes.insert(notes.begin(), changed ? "Restarted the router this repo started so the override changes are loaded."
                                         : "Restarted the router this repo started.");
    notes.push_back(scriptDetail(result, ok ? "Start-Local-Models.ps1 finished." : "Start-Local-Models.ps1 failed."));
    markResult(core, entry, ok ? "ok" : "error");
    string detail;
    for (const string& note : notes)
      if (!note.empty()) detail += (detail.empty() ? "" : "\n") + note;
    return {ok, detail};
  } catch (...) {
    markResult(core, entry, "error");
    throw;
  }
}

RouterStop stopRouterTool(Core& core, const std::function<bool()>& stop) {
  const string ownership = os::isFile(pidPath(core)) ? savedOwnership(core) : "missing";
  const bool journalIt = ownership == "owned" || ownership == "dead";
  const long long entry =
      journalIt ? appendEntry(core, "stop_router", Json::object(), {snapshot(pidPath(core))}) : 0;
  try {
    string output;
    const int code =
        core.script("Stop-Local-Models.ps1", {}, [&](std::string_view line) { output += string(line) + "\n"; }, stop);
    ScriptResult result;
    result.code = code;
    result.hasCode = code >= 0;
    result.out = output;
    const bool ok = code == 0 && !result.timedOut;
    if (journalIt) markResult(core, entry, ok ? "ok" : "error");
    const string detail =
        scriptDetail(result, ok ? "Stop-Local-Models.ps1 finished." : "Stop-Local-Models.ps1 failed.");
    return {ok, detail};
  } catch (...) {
    if (journalIt) markResult(core, entry, "error");
    throw;
  }
}

ModelLoad loadModelTool(Core& core, const std::string& recipe, const std::function<bool()>& stop) {
  if (!core.recipe(recipe)["id"].is(Json::String)) return {false, {}, 0, "Unknown recipe '" + recipe + "'."};
  GateCtx ctx;
  ctx.core = &core;
  ctx.stop = stop;
  const Loading ran = loadModel(ctx, recipe, 300);
  return {ran.state == "loaded", ran.state, std::round(ran.seconds * 10) / 10, ran.why};
}

}  // namespace deploy
}  // namespace core
