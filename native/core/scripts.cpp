// The app's PowerShell scripts. They write next to themselves (settings, logs, process ids), so they run from a working
// copy in the user's data folder. What may run is decided by the program: the SHA-256 of every file is compiled in, and
// a file that is different is replaced by the installed one before it is used.
#include <algorithm>

#include "core.h"
#include "edition.h"
#include "logic.h"
#include "trust.h"

using std::string;
using std::wstring;

namespace core {

namespace {

const std::vector<ScriptRule>& allowed() {
  static const std::vector<ScriptRule> list = {
      {"Start-Local-Models.ps1", {"-PresetsOnly"}, {}},
      {"Stop-Local-Models.ps1", {}, {}},
      {"Build-LlamaCpp.ps1", {}, {}},
      {"Install-Startup.ps1", {"-Remove"}, {}},  // done by "startup:set" instead
      {"Start-At-SignIn.ps1", {}, {}},
      {"Add-Copilot-Provider.ps1", {"-Remove"}, {"-Recipe"}},
      {"Add-Hermes-Provider.ps1", {"-Remove"}, {"-Default"}},
      {"Setup-NPU.ps1", {"-AllModels"}, {"-TensorRtZip"}},
      {"Start-AI-Services.ps1", {}, {}},
      {"Stop-AI-Services.ps1", {}, {}},
      {"Bench-Model.ps1", {}, {"-Model", "-Port"}},
  };
  return list;
}

bool plainId(const string& s) {
  return !s.empty() && std::all_of(s.begin(), s.end(), [](unsigned char c) { return isalnum(c) || strchr("_.-", c); });
}

string valueProblem(const string& flag, const string& value) {
  const bool control = value.find_first_of(string("\0\r\n", 3)) != string::npos;
  if (app::trim(value).empty() || value.size() > 1024 || control || value[0] == '-')
    return "A script argument was not valid.";
  if ((flag == "-Recipe" || flag == "-Default" || flag == "-Model") && !plainId(value))
    return "That recipe id is not valid.";
  if (flag == "-Port" && (value.size() > 5 || value.find_first_not_of("0123456789") != string::npos))
    return "That port is not valid.";
  if (flag == "-TensorRtZip") {
    const bool zip = app::lower(value).ends_with(".zip") && value.find("..") == string::npos;
    if (!zip || !paths::rejected(value).empty() || paths::inside(os::systemRoot(), os::wide(value)))
      return "That zip path is not allowed.";
  }
  return {};
}

}  // namespace

string Core::checkScript(const string& name, const std::vector<string>& args) {
  const ScriptRule* spec = nullptr;
  for (const auto* list : {&allowed(), &edition().scripts}) {
    for (const ScriptRule& rule : *list) {
      if (rule.script == name) spec = &rule;
    }
  }
  if (!spec || (spec->open && !spec->open(*this))) return "That script is not available.";
  const auto in = [](const std::vector<const char*>& names, const string& s) {
    return std::any_of(names.begin(), names.end(), [&](const char* n) { return s == n; });
  };
  for (size_t i = 0; i < args.size(); i++) {
    if (in(spec->switches, args[i])) continue;
    if (!in(spec->values, args[i])) return "That script argument is not allowed.";
    if (i + 1 >= args.size()) return "A script argument was not valid.";
    if (string problem = valueProblem(args[i], args[i + 1]); !problem.empty()) return problem;
    if (string problem = spec->problem ? spec->problem(args[i], args[i + 1]) : string(); !problem.empty())
      return problem;
    i++;
  }
  return {};
}

std::map<wstring, wstring> Core::scriptVariables() const {
  const Settings s = settings();
  const Services v = services();
  return {{L"SURFACE_ULTRA_REPO", places.repo},
          {L"SURFACE_ULTRA_MODELSDIR", os::wide(s.modelsDir)},
          {L"SURFACE_ULTRA_LLAMASERVER", os::wide(s.engineDir) + L"\\llama-server.exe"},
          {L"SURFACE_ULTRA_ROUTERPORT", std::to_wstring(s.routerPort)},
          {L"SURFACE_ULTRA_SERVICESDIR", v.dir},
          {L"SURFACE_ULTRA_SERVICESPORT", std::to_wstring(v.port)}};
}

bool Core::restore(const string& file, const string& hash) {
  wstring rel = os::wide(file);
  std::replace(rel.begin(), rel.end(), L'/', L'\\');
  const wstring mine = os::join(places.repo, rel), shipped = os::join(places.install, L"repo\\" + rel);
  if (trust::sameHash(trust::sha256File(mine), hash)) return true;
  string data;
  if (!os::readFile(shipped, data) || !trust::sameHash(trust::sha256(data), hash)) return false;
  return os::makeFolders(os::parent(mine)) && os::writeCopy(mine, data);
}

void Core::prepareRepo() {
  std::lock_guard lock(repoLock_);
  if (repoReady_) return;
  // The app and its start at sign-in are two programs that may do this at the same time.
  const string mark = trust::sha256(app::lower(os::utf8(places.repo))).substr(0, 16);
  const os::Handle turn(CreateMutexW(nullptr, FALSE, (L"Local\\SuperUltraFiles." + os::wide(mark)).c_str()));
  const bool mine = turn && WaitForSingleObject(turn.get(), 30000) != WAIT_TIMEOUT;
  const double began = os::nowMs();
  std::vector<string> failed;
  for (const auto& [file, hash] : build().files) {
    if (!restore(file, hash)) failed.push_back(file);
  }
  repoReady_ = failed.empty();
  if (mine) ReleaseMutex(turn.get());
  const string count = std::to_string(build().files.size() - failed.size()) + " of "
      + std::to_string(build().files.size());
  const string line = "Scripts and recipes: " + count + " files are as this version ships them ("
      + std::to_string(static_cast<int>(os::nowMs() - began)) + " ms)";
  log(failed.empty() ? line : line + "; could not be put in place: " + failed.front());
}

// A script may load any other one, and the recipes, the services and patches beside them. So all of it is checked, and
// held open so that nobody can change it between this check and the moment it is read.
std::vector<os::Handle> Core::vouched(const string& script) {
  prepareRepo();
  std::vector<os::Handle> held;
  bool shipped = false;
  for (const auto& [file, hash] : build().files) {
    if (file.starts_with("docs/")) continue;  // for people
    shipped = shipped || file == "scripts/" + script;
    if (!restore(file, hash))
      fail(file + " is not the file this version ships, and it could not be replaced. Install Super Ultra again.");
    const wstring path = os::join(places.repo, os::wide(file));
    held.emplace_back(CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr));
    if (!held.back() || !trust::sameHash(trust::sha256File(path), hash))
      fail(file + " was changed by another program, so it was not run.");
  }
  if (!shipped) fail(script + " is not part of this version.");
  return held;
}

// -I: Python loads nothing from the user's own Python settings and nothing that lies beside the program.
process::Result Core::python(const string& name, const std::vector<wstring>& args, int timeoutMs,
    process::Options options) {
  const auto held = vouched(name);
  const wstring file = os::join(places.repo, L"scripts\\" + os::wide(name));
  std::vector<wstring> command;
  {
    std::lock_guard lock(pythonLock_);
    // The Microsoft Store puts programs with these names on the PATH that only open the Store, so each has to prove
    // that it is a Python that can see the file.
    const auto works = [&](std::vector<wstring> start) {
      start.insert(start.end(),
          {L"-I", L"-c", L"import os, sys; sys.exit(0 if os.path.exists(sys.argv[1]) else 3)", file});
      return process::run(start, 20000).ok();
    };
    if (python_.empty()) {
      const wstring plain = process::findOnPath(L"python"), launcher = process::findOnPath(L"py");
      if (!plain.empty() && works({plain})) python_ = {plain};
      else if (!launcher.empty() && works({launcher, L"-3"})) python_ = {launcher, L"-3"};
    }
    command = python_;
  }
  if (command.empty()) fail("Python was not found on this PC. The Essentials page can install it.");
  command.insert(command.end(), {L"-I", L"-B", file});
  command.insert(command.end(), args.begin(), args.end());
  options.dir = places.repo;
  return process::run(command, timeoutMs, options);
}

int Core::script(const string& name, const std::vector<string>& args, const Lines& line,
    const std::function<bool()>& stop) {
  if (string problem = checkScript(name, args); !problem.empty()) fail(problem);
  const auto held = vouched(name);

  string key = "script:" + name;
  for (const ScriptRule& rule : edition().scripts) {
    if (rule.script == name && rule.turnPerSwitch && !args.empty()) key += ":" + args[0];
  }
  process::Options options;
  if (!tracked.begin(key, options.cancel)) {
    log(name + " is already running.");
    return 1;
  }
  std::vector<wstring> command = {process::tool(L"powershell"), L"-NoProfile", L"-ExecutionPolicy", L"Bypass", L"-File",
                                  os::join(places.repo, L"scripts\\" + os::wide(name))};
  string shown = "> " + name;
  for (const string& a : args) {
    command.push_back(os::wide(a));
    shown += " " + a;
  }
  log(shown);
  options.dir = places.repo;
  options.set = scriptVariables();
  options.stop = stop;
  options.leaveChildren = true;  // Start-Local-Models.ps1 leaves the router running
  options.line = [&](std::string_view l) {
    log(l);
    if (line) line(l);
  };
  const process::Result r = process::run(command, 0, options);
  tracked.end(key);
  if (!r.started) log("PowerShell did not start: " + r.error);
  if (r.cancelled) log(name + " did not end by itself and was stopped.");
  log("Finished with code " + std::to_string(r.code));
  return r.started ? r.code : 1;
}

}  // namespace core
