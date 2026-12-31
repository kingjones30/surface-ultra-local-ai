// Speed runs of Bench-Model.ps1: started, stopped, saved, exported.
#include <algorithm>
#include <cmath>
#include <mutex>

#include "bench_rules.h"
#include "core.h"
#include "logic.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {

namespace {

constexpr char kScript[] = "Bench-Model.ps1";
constexpr size_t kLogCap = 400;         // lines the page shows
constexpr size_t kSaidMost = 4u << 20;  // what is searched for results

struct Bench {
  std::mutex m;
  bool running = false;
  bool stop = false;
  string recipe;
  vector<string> log;
};

wstring benchDir(const Core& c) { return os::join(c.places.local, L"bench"); }

// For the page; Core::script has written the line to the log already.
void keepLine(const Core& c, const std::shared_ptr<Bench>& b, const string& text) {
  const string line = app::redact(text);
  {
    std::lock_guard lock(b->m);
    b->log.push_back(line);
    if (b->log.size() > kLogCap) b->log.erase(b->log.begin());
  }
  c.push("bench:log", Json::object({{"line", line}}));
}

Json readStandards(const Core& c) {
  const wstring dir = os::join(c.places.repo, L"standards\\recipes");
  Json expected = Json::object();
  Json errors = Json::array();
  bool listed = false;
  vector<wstring> names;
  const vector<os::Entry> entries = os::list(dir);
  for (const os::Entry& e : entries) {
    if (e.info.folder) continue;
    names.push_back(e.name);
  }
  // os::list cannot tell a missing folder from an empty one; the loop below
  // staying empty and the folder check together decide which sentence wins.
  listed = os::isFolder(dir);
  if (!listed) {
    errors.push(Json::object(
        {{"id", ""}, {"error", "The documented speed files are not in this copy of the app."}}));
    return Json::object({{"expected", expected}, {"errors", errors}});
  }
  for (const wstring& name : names) {
    const string file = os::utf8(name);
    bool shape = file.size() > 5 && file.ends_with(".json");
    for (const char ch : file) {
      const bool ok = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '_' ||
                      ch == '.' || ch == '-';
      if (!ok) shape = false;
    }
    if (!shape) continue;
    const string id = file.substr(0, file.size() - 5);
    string raw;
    Json parsed;
    if (!os::readFile(os::join(dir, name), raw, 1 << 20) || !Json::parse(raw, parsed)) {
      errors.push(Json::object({{"id", id}, {"error", "The documented speed file could not be read."}}));
      continue;
    }
    const Json judged = bench_rules::parseExpectedTokS(parsed);
    if (judged["ok"].boolean()) {
      expected.set(id, judged["expected"]);
    } else {
      errors.push(Json::object({{"id", id}, {"error", judged["error"].string()}}));
    }
  }
  return Json::object({{"expected", expected}, {"errors", errors}});
}

Json engineLine(const Core& c) {
  if (!os::isFile(os::join(os::wide(c.settings().engineDir), L"llama-server.exe"))) {
    return Json::object({{"engineBuild", Json()}, {"engineNote", "llama-server.exe is not in the engine folder."}});
  }
  const string version = c.ask("engine:version").string();
  if (version.empty()) {
    return Json::object({{"engineBuild", Json()}, {"engineNote", "llama-server.exe did not print a version."}});
  }
  return Json::object({{"engineBuild", version}, {"engineNote", Json()}});
}

Json driverLine() {
  const process::Result r = process::run({process::tool(L"nvidia-smi"), L"--query-gpu=driver_version",
                                          L"--format=csv,noheader,nounits"},
                                         8000);
  if (!r.started) return Json::object({{"driver", Json()}, {"driverNote", "nvidia-smi is not on this PC."}});
  string line;
  for (size_t from = 0; from <= r.output.size();) {
    size_t end = r.output.find('\n', from);
    if (end == string::npos) end = r.output.size();
    const string row = app::trim(r.output.substr(from, end - from));
    if (!row.empty() && line.empty()) line = row;
    from = end + 1;
  }
  if (line.empty() || app::lower(line).find("n/a") != string::npos) {
    return Json::object({{"driver", Json()},
                         {"driverNote",
                          r.error.empty() ? "nvidia-smi did not report a driver version." : r.error}});
  }
  return Json::object({{"driver", app::cutUnits(line, 80)}, {"driverNote", Json()}});
}

Json refuse(const string& why) { return Json::object({{"ok", false}, {"error", why}}); }

// Every folder on the way to a new export file must already be real.
bool parentsReal(const wstring& dir) {
  wstring at = dir;
  for (;;) {
    const os::FileInfo info = os::info(at);
    if (!info.there || info.link || !info.folder) return false;
    if (at.size() <= 3) return true;
    at = os::parent(at);
  }
}

// One run from start to end, saved even when it failed or was stopped.
Json measure(Core& c, const std::shared_ptr<Bench>& b, const string& recipe) {
  const string startedAt = os::isoTime(os::nowMs());
  const Json engine = engineLine(c), driver = driverLine();
  keepLine(c, b, "Benchmarking " + recipe);
  const auto stopped = [&] {
    std::lock_guard lock(b->m);
    return b->stop;
  };
  string said;
  Json code, error;
  try {
    if (!stopped()) {
      code = c.script(kScript, {"-Model", recipe}, [&](std::string_view line) {
        if (!line.empty()) keepLine(c, b, string(line));
        if (stopped()) c.tracked.stop(string("script:") + kScript);  // asked to in the moment before it started
        if (said.size() < kSaidMost) said += string(line) + "\n";
      });
    }
  } catch (const std::exception& e) {
    error = e.what();
    keepLine(c, b, e.what());
  }
  const Json parsed = bench_rules::parseBenchOutput(said);
  if (!error) error = parsed["error"];
  if (!error && stopped()) error = "Stopped before the benchmark finished.";
  if (!error && code.integer() != 0 && parsed["kinds"].members().empty()) {
    error = "The benchmark stopped with code " + std::to_string(code.integer()) + ".";
  }
  const Json run = Json::object({{"id", bench_rules::runId(startedAt, recipe)},
                                 {"at", startedAt},
                                 {"recipe", recipe},
                                 {"exitCode", code},
                                 {"stopped", stopped()},
                                 {"kinds", parsed["kinds"]},
                                 {"error", error},
                                 {"engineBuild", engine["engineBuild"]},
                                 {"engineNote", engine["engineNote"]},
                                 {"driver", driver["driver"]},
                                 {"driverNote", driver["driverNote"]}});
  try {
    bench_rules::saveRun(benchDir(c), run);
  } catch (const std::exception& e) {
    keepLine(c, b, e.what());
  }
  return run;
}

}  // namespace

void addBench(Core& c) {
  const auto b = std::make_shared<Bench>();

  c.on("bench:list", [&c](const Args&) { return bench_rules::listRuns(benchDir(c)); });
  c.on("bench:standards", [&c](const Args&) { return readStandards(c); });
  c.on("bench:status", [b](const Args&) {
    std::lock_guard lock(b->m);
    Json log = Json::array();
    for (const string& line : b->log) log.push(line);
    return Json::object(
        {{"running", b->running}, {"recipe", b->running ? Json(b->recipe) : Json()}, {"log", log}});
  });

  c.on("bench:start", [&c, b](const Args& a) {
    const string recipe = arg(a, 0).string();
    if (recipe.empty() || !c.recipe(recipe)) return refuse("Pick a model from the catalog.");
    if (const string problem = c.checkScript(kScript, {"-Model", recipe}); !problem.empty()) return refuse(problem);
    {
      std::lock_guard lock(b->m);
      if (b->running) return refuse("A benchmark is already running.");
      b->running = true;
      b->stop = false;
      b->recipe = recipe;
      b->log.clear();
    }
    os::work([&c, b, recipe] {
      const Json run = measure(c, b, recipe);
      {
        std::lock_guard lock(b->m);
        b->running = false;
        b->recipe.clear();
      }
      c.push("bench:done", Json::object({{"run", run}}));
    });
    return Json::object({{"ok", true}});
  });

  c.on("bench:stop", [&c, b](const Args&) {
    {
      std::lock_guard lock(b->m);
      if (!b->running) return Json::object({{"ok", false}});
      b->stop = true;
    }
    c.tracked.stop(string("script:") + kScript);
    return Json::object({{"ok", true}});
  });

  c.on("bench:export", [&c](const Args& a) {
    const string format = arg(a, 0).string() == "md" ? "md" : arg(a, 0).string() == "csv" ? "csv" : string();
    if (format.empty()) return refuse("Choose CSV or Markdown.");
    Json runs = bench_rules::listRuns(benchDir(c));
    const string only = arg(a, 1).string();
    if (!only.empty()) {
      Json kept = Json::array();
      for (const Json& run : runs.items()) {
        if (run["id"].string() == only) kept.push(run);
      }
      runs = kept;
    }
    if (runs.items().empty()) return refuse("There is no saved run to export.");
    const Json standards = readStandards(c);
    const string text =
        format == "csv" ? bench_rules::runsToCsv(runs) : bench_rules::runsToMarkdown(runs, standards["expected"]);
    const string path = arg(a, 2).string();
    if (path.empty()) return Json::object({{"ok", false}, {"canceled", true}});
    const paths::Checked file = paths::userFile(path, c.limits());
    wstring dest;
    if (file.ok) {
      dest = file.path;
    } else if (file.missing) {
      // A new file: the folders on the way must already be real.
      const wstring full = os::fullPath(os::wide(path));
      if (!parentsReal(os::parent(full))) return refuse("That file path is not allowed.");
      dest = full;
    } else {
      return refuse(file.error.empty() ? "That path cannot be written." : file.error);
    }
    if (!os::writeFile(dest, app::redact(text))) return refuse("The export could not be written: " + os::errorText());
    return Json::object({{"ok", true}});
  });
}

}  // namespace core
