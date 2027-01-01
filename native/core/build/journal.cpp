// The journal every mutating step writes before it changes files, and the rollback that replays it.
#include "build/journal.h"

#include <algorithm>
#include <cstdio>
#include <functional>
#include <set>
#include <string>
#include <vector>

#include <TlHelp32.h>

#include <shlobj.h>

#include "build/events.h"
#include "build/script_tools.h"
#include "copilot_center_rules.h"
#include "core.h"
#include "logic.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {
namespace deploy {

// ---- journal

namespace {

wstring journalFile(const Core& core) { return os::join(stateDir(core), L"journal.jsonl"); }

bool sameFile(const wstring& a, const wstring& b) {
  if (a.size() != b.size()) {
    wstring al = a, bl = b;
    std::transform(al.begin(), al.end(), al.begin(), towlower);
    std::transform(bl.begin(), bl.end(), bl.begin(), towlower);
    return al == bl;
  }
  for (size_t i = 0; i < a.size(); i++) {
    if (towlower(a[i]) != towlower(b[i])) return false;
  }
  return true;
}

bool isRouterPidFile(const wstring& file) {
  const wstring name = os::fileName(file);
  wstring low = name;
  std::transform(low.begin(), low.end(), low.begin(), towlower);
  return low == L"router.pid";
}

bool readPidFile(const wstring& file, long& pid) {
  string raw;
  if (!os::readFile(file, raw, 1 << 16)) return false;
  string text = app::trim(raw);
  const size_t end = text.find_first_of("\r\n");
  if (end != string::npos) text = text.substr(0, end);
  if (!isDigits(app::trim(text))) return false;
  try {
    pid = std::stol(app::trim(text));
  } catch (...) {
    return false;
  }
  return pid > 0;
}

bool processRunning(long pid) {
  HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snapshot == INVALID_HANDLE_VALUE) return false;
  PROCESSENTRY32W entry = {};
  entry.dwSize = sizeof(entry);
  bool found = false;
  if (Process32FirstW(snapshot, &entry)) {
    do {
      if (static_cast<long>(entry.th32ProcessID) == pid) {
        found = true;
        break;
      }
    } while (Process32NextW(snapshot, &entry));
  }
  CloseHandle(snapshot);
  return found;
}

// Every step of the way must stay inside the repo: a link that leads out is found here, not at the end.
bool insideRepoLinks(const wstring& root, const wstring& file) {
  const wstring full = os::fullPath(file);
  if (full.empty() || !paths::inside(root, full)) return false;
  wstring at = full;
  for (;;) {
    if (os::info(at).link) return false;
    if (sameFile(at, root)) return true;
    const wstring parent = os::parent(at);
    if (parent == at || parent.size() <= root.size()) return paths::inside(root, parent);
    at = parent;
  }
}

constexpr long long kUndoMost = 20'000'000;
constexpr long long kJournalMost = 64 << 20;

Json undoList(const vector<Undo>& undo) {
  Json list = Json::array();
  for (const Undo& item : undo)
    list.push(Json::object({{"file", os::utf8(item.file)},
        {"previous", item.previous ? Json(*item.previous) : Json()}}));
  return list;
}

}  // namespace

wstring stateDir(const Core& core) {
  const wstring env = os::env(L"SURFACE_ULTRA_BUILDER_STATE");
  if (!env.empty()) return env;
  return os::join(core.places.repo, L"builder\\state");
}

namespace {

// The journal as it is, or empty when there is none. One that cannot be read must not be taken for an empty one:
// the next entry would replace it.
string journalText(const Core& core) {
  string raw;
  const wstring file = journalFile(core);
  if (!os::readFile(file, raw, kJournalMost) && os::info(file).there)
    fail("builder/state/journal.jsonl could not be read.");
  return raw;
}

// Changes one entry and keeps every other line as it is.
void updateEntry(const Core& core, long long n, const std::function<void(Json&)>& change) {
  string out;
  bool found = false;
  for (const string& line : splitTextLines(journalText(core))) {
    if (app::trim(line).empty()) continue;
    Json value;
    if (!found && Json::parse(line, value) && value.is(Json::Object) && value["n"].integer(-1) == n) {
      change(value);
      out += value.dump() + "\n";
      found = true;
    } else {
      out += line + "\n";
    }
  }
  if (!found) fail("Journal entry " + std::to_string(n) + " does not exist.");
  if (!os::writeFile(journalFile(core), out)) fail("The journal could not be written.");
}

}  // namespace

vector<Json> readJournal(const Core& core) {
  vector<Json> entries;
  string raw = journalText(core);
  if (raw.substr(0, 3) == "\xEF\xBB\xBF") raw = raw.substr(3);
  size_t at = 0;
  long long lineNo = 0;
  while (at <= raw.size()) {
    size_t end = raw.find('\n', at);
    if (end == string::npos) end = raw.size();
    lineNo++;
    string line = app::trim(raw.substr(at, end - at));
    if (!line.empty()) {
      Json value;
      if (!Json::parse(line, value) || !value.is(Json::Object))
        fail("builder/state/journal.jsonl line " + std::to_string(lineNo) + " is not valid JSON.");
      if (!value["n"].is(Json::Number) || value["n"].integer(-1) < 1)
        fail("builder/state/journal.jsonl line " + std::to_string(lineNo) + " has no entry number.");
      if (!value["at"].is(Json::String) || !value["tool"].is(Json::String))
        fail("builder/state/journal.jsonl line " + std::to_string(lineNo) + " is missing at or tool.");
      if (!value["undo"].is(Json::Array))
        fail("builder/state/journal.jsonl line " + std::to_string(lineNo) + " is missing undo.");
      if (const string how = value["result"].string(); how != "ok" && how != "error" && how != kUnfinished)
        fail("builder/state/journal.jsonl line " + std::to_string(lineNo) + " has no result.");
      entries.push_back(value);
    }
    if (end == raw.size()) break;
    at = end + 1;
  }
  return entries;
}

long long journalHead(const vector<Json>& entries) {
  long long head = 0;
  for (const Json& entry : entries) head = std::max(head, static_cast<long long>(entry["n"].integer(0)));
  return head;
}

bool unsafeFilePath(const string& file) {
  if (file.empty() || file.find('\0') != string::npos) return true;
  if (file.rfind("\\\\.\\", 0) == 0 || file.rfind("//./", 0) == 0) return true;
  string rest = file;
  if (rest.rfind("\\\\?\\UNC\\", 0) == 0 || rest.rfind("\\\\?\\unc\\", 0) == 0) rest = "\\\\" + rest.substr(8);
  else if (rest.rfind("\\\\?\\", 0) == 0) rest = rest.substr(4);
  if (rest.size() >= 2 && rest[1] == ':' &&
      ((rest[0] >= 'a' && rest[0] <= 'z') || (rest[0] >= 'A' && rest[0] <= 'Z')))
    rest = rest.substr(2);
  else if (rest.rfind("\\\\", 0) == 0) rest = rest.substr(2);
  if (rest.find(':') != string::npos) return true;
  string base = rest;
  const size_t slash = base.find_last_of("/\\");
  if (slash != string::npos) base = base.substr(slash + 1);
  while (!base.empty() && (base.back() == '.' || base.back() == ' ')) base.pop_back();
  string name = app::lower(base);
  const size_t dot = name.find('.');
  const string stem = dot == string::npos ? name : name.substr(0, dot);
  if (stem == "con" || stem == "prn" || stem == "aux" || stem == "nul") return true;
  if (stem.size() == 4 && (stem.rfind("com", 0) == 0 || stem.rfind("lpt", 0) == 0) && stem[3] >= '1' &&
      stem[3] <= '9')
    return true;
  return false;
}

Undo snapshot(const wstring& file) {
  Undo now{file, std::nullopt};
  if (!os::info(file).there) return now;
  string text;
  if (!os::readFile(file, text, kUndoMost))
    fail("Nothing was changed, because " + os::utf8(os::fileName(file)) + " could not be read first.");
  now.previous = std::move(text);
  return now;
}

long long appendEntry(const Core& core, const string& tool, const Json& args, const vector<Undo>& undo) {
  const long long n = journalHead(readJournal(core)) + 1;
  const Json entry = Json::object({{"n", n},
                                   {"at", app::nowIso()},
                                   {"tool", tool},
                                   {"args", args.is(Json::Object) ? args : Json::object()},
                                   {"undo", undoList(undo)},
                                   {"result", "error"}});
  const wstring file = journalFile(core);
  os::makeFolders(os::parent(file));
  string text = journalText(core);
  if (!text.empty() && text.back() != '\n') text += '\n';
  if (!os::writeFile(file, text + entry.dump() + "\n")) fail("The journal could not be written.");
  return n;
}

void markResult(const Core& core, long long n, const string& result) {
  updateEntry(core, n, [&](Json& entry) { entry.set("result", result); });
}

void noteUndo(const Core& core, long long n, const vector<Undo>& undo) {
  updateEntry(core, n, [&](Json& entry) { entry.set("undo", undoList(undo)); });
}

namespace {

// A Copilot undo stores the backup path, not the database bytes.
bool isCopilotBackup(const wstring& dbFile, const string& previous) {
  const wstring file = os::wide(previous);
  return previous.size() <= 1024 && isBackupName(os::fileName(file)) && sameFile(os::parent(file), os::parent(dbFile));
}

bool isModelFile(const string& file) {
  string name = file;
  const size_t slash = name.find_last_of("/\\");
  if (slash != string::npos) name = name.substr(slash + 1);
  return app::lower(name).find(".gguf") != string::npos;
}

bool isRegular(const wstring& file) {
  const os::FileInfo info = os::info(file);
  return info.there && !info.folder && !info.link;
}

struct RestoreOutcome {
  bool ok = false, copilot = false;
  string problem;
};

// began: when an entry that never finished was begun, else 0.
RestoreOutcome restoreItem(const wstring& root, const Json& item, double began,
                           const std::function<string()>& copilotClosed, bool& copilotClosedHere) {
  const string name = item["file"].string();
  if (unsafeFilePath(name)) return {false, false, "Skipped an unsafe path."};
  const wstring file = os::fullPath(os::wide(name));
  if (file.empty() || unsafeFilePath(os::utf8(file))) return {false, false, "Skipped an unsafe path."};
  if (os::info(file).link || os::info(os::parent(file)).link) return {false, false, "Skipped an unsafe path."};
  string previous = item["previous"].is(Json::String) ? item["previous"].string() : string();
  bool had = item["previous"].is(Json::String);
  if (!insideRepoLinks(root, file)) {
    if (!sameFile(file, copilotDatabase()))
      return {false, false, "Skipped a file outside the repo."};
    if (!had && began > 0) {  // the app ended after the backup was made and before its name was noted
      previous = os::utf8(firstBackupSince(os::parent(file), began));
      had = !previous.empty();
    }
    if (!had || unsafeFilePath(previous) || !isCopilotBackup(file, previous))
      return {false, true, "Could not restore the Copilot database because the backup file is missing."};
    const wstring backup = os::wide(previous);
    if (!isRegular(backup) || os::fileSize(backup) > kUndoMost)
      return {false, true, "Could not restore the Copilot database because the backup file is missing."};
    if (os::isFile(file) && !isRegular(file))
      return {false, true, "Could not restore the Copilot database because the backup file is missing."};
    const string blocked = copilotClosed();
    if (!blocked.empty()) return {false, true, blocked};
    copilotClosedHere = true;
    string data;
    if (!os::readFile(backup, data, kUndoMost))
      return {false, true, "Could not restore the Copilot database because the backup file is missing."};
    os::makeFolders(os::parent(file));
    if (!os::writeFile(file, data))
      return {false, true, "Could not restore the Copilot database because the backup file is missing."};
    for (const wchar_t* side : {L"-wal", L"-shm"}) {
      const wstring extra = file + side;
      if (os::isFile(extra) && isRegular(extra)) os::removeFile(extra);
    }
    return {true, false, {}};
  }
  if (isModelFile(os::utf8(file))) return {false, false, "Skipped a model file."};
  if (!had) {
    if (os::isFile(file)) {
      if (!isRegular(file)) return {false, false, "Skipped a path that is not a file."};
      if (!os::removeFile(file)) return {false, false, "Could not remove " + os::utf8(os::fileName(file)) + "."};
    }
    return {true, false, {}};
  }
  if (static_cast<long long>(previous.size()) > kUndoMost)
    return {false, false, "Skipped an undo that is larger than 20 MB."};
  if (os::isFile(file) && !isRegular(file)) return {false, false, "Skipped an unsafe path."};
  os::makeFolders(os::parent(file));
  if (!os::writeFile(file, previous))
    return {false, false, "Could not restore " + os::utf8(os::fileName(file)) + "."};
  return {true, false, {}};
}

}  // namespace

long long rollback(const Core& core, long long toEntry, long long floor,
                   const std::function<string()>& copilotClosed,
                   const std::function<int(const vector<wstring>&)>& runStopScript,
                   const std::function<string()>& copilotOpen) {
  if (toEntry < 0) fail("toEntry must be an integer of 0 or more.");
  const long long requested = toEntry;
  toEntry = std::max(toEntry, floor);
  wstring root = os::fullPath(core.places.repo);
  if (root.empty()) root = core.places.repo;
  const vector<Json> journal = readJournal(core);
  std::set<long long> skip;
  for (const Json& entry : journal) {
    if (entry["tool"].string() != "rollback" || !entry["args"]["revertedEntries"].is(Json::Array)) continue;
    for (const Json& n : entry["args"]["revertedEntries"].items()) {
      if (n.is(Json::Number)) skip.insert(n.integer(-1));
    }
  }
  vector<Json> targets;
  for (const Json& entry : journal) {
    if (entry["n"].integer(0) > toEntry && entry["tool"].string() != "rollback" &&
        skip.count(entry["n"].integer(0)) == 0) {
      targets.push_back(entry);
    }
  }
  std::sort(targets.begin(), targets.end(),
            [](const Json& a, const Json& b) { return a["n"].integer(0) > b["n"].integer(0); });
  // A running router's PID file is never deleted out from under it.
  std::set<wstring> protect;
  vector<string> notes, problems;
  {
    std::set<wstring> pidFiles;
    for (const Json& entry : targets) {
      for (const Json& item : entry["undo"].items()) {
        if (isRouterPidFile(os::wide(item["file"].string()))) pidFiles.insert(os::wide(item["file"].string()));
      }
    }
    bool startedRouter = false;
    for (const Json& entry : targets) {
      if (entry["tool"].string() != "start_router") continue;
      for (const Json& item : entry["undo"].items()) {
        if (isRouterPidFile(os::wide(item["file"].string()))) startedRouter = true;
      }
    }
    if (!pidFiles.empty() && !startedRouter) {
      for (const wstring& file : pidFiles) {
        long pid = 0;
        if (readPidFile(file, pid) && processRunning(pid)) {
          wstring low = file;
          std::transform(low.begin(), low.end(), low.begin(), towlower);
          protect.insert(low);
        }
      }
      if (!protect.empty())
        notes.push_back("Left router.pid in place because this build did not start the running router.");
    }
    if (startedRouter) {
      const wstring settingsPid = os::join(core.places.repo, L"config\\router.pid");
      long before = 0;
      const bool alive = readPidFile(settingsPid, before) && processRunning(before);
      if (alive && runStopScript) {
        runStopScript({L"Stop-Local-Models.ps1"});
        long now = 0;
        if (readPidFile(settingsPid, now) && now == before && processRunning(before)) {
          wstring low = settingsPid;
          std::transform(low.begin(), low.end(), low.begin(), towlower);
          protect.insert(low);
          problems.push_back("Could not stop the router this build started, so router.pid was left in place.");
        } else {
          notes.push_back("Stopped the router this build started before restoring files.");
        }
      }
    }
  }
  Json revertedEntries = Json::array();
  long long reverted = 0;
  bool copilotBlocked = false;
  bool copilotClosedHere = false;
  for (const Json& entry : targets) {
    if (!entry["undo"].is(Json::Array) || entry["undo"].items().empty()) continue;
    bool entryOk = true;
    const vector<Json>& items = entry["undo"].items();
    const double at = entry["result"].string() == kUnfinished ? app::parseDate(entry["at"].string()) : 0;
    const double began = app::known(at) ? at : 0;
    for (long long i = static_cast<long long>(items.size()) - 1; i >= 0; i--) {
      const wstring resolved = os::fullPath(os::wide(items[static_cast<size_t>(i)]["file"].string()));
      if (!resolved.empty() && isRouterPidFile(resolved)) {
        wstring low = resolved;
        std::transform(low.begin(), low.end(), low.begin(), towlower);
        if (protect.count(low) != 0) {
          if (!problems.empty()) entryOk = false;
          continue;
        }
      }
      const RestoreOutcome outcome =
          restoreItem(root, items[static_cast<size_t>(i)], began, copilotClosed, copilotClosedHere);
      if (!outcome.ok) {
        entryOk = false;
        if (outcome.copilot) copilotBlocked = true;
        if (!outcome.problem.empty() && std::find(problems.begin(), problems.end(), outcome.problem) == problems.end())
          problems.push_back(outcome.problem);
      }
    }
    if (entryOk) {
      reverted++;
      revertedEntries.push(static_cast<double>(entry["n"].integer(0)));
    }
  }
  if (copilotClosedHere && copilotOpen) {
    const string reopened = copilotOpen();
    if (!reopened.empty()) problems.push_back(reopened);
  }
  const string noun = reverted == 1 ? "entry" : "entries";
  string note = "Restored " + std::to_string(reverted) + " journal " + noun + ".";
  if (requested < toEntry)
    note += " Earlier builds' changes (entries 1 to " + std::to_string(toEntry) + ") were kept.";
  for (const string& extra : notes) note += " " + extra;
  for (const string& problem : problems) note += " " + problem;
  const long long n = appendEntry(core, "rollback",
                                  Json::object({{"toEntry", static_cast<double>(toEntry)},
                                                {"requested", static_cast<double>(requested)},
                                                {"revertedEntries", revertedEntries},
                                                {"reverted", static_cast<double>(reverted)},
                                                {"ok", problems.empty()},
                                                {"couldNotRestoreCopilot", copilotBlocked},
                                                {"note", note}}),
                                  {});
  markResult(core, n, problems.empty() ? "ok" : "error");
  return reverted;
}

string reportFileName(const string& recipe, const string& atIso) {
  string stamp = atIso;
  for (char& c : stamp) {
    if (c == ':' || c == '.') c = '-';
  }
  return recipe + "-" + stamp + ".json";
}

wstring writeGateReport(const Core& core, const Json& report, const string& atIso) {
  const wstring dir = os::join(stateDir(core), L"reports");
  os::makeFolders(dir);
  const wstring file = os::join(dir, os::wide(reportFileName(report["recipe"].string(), atIso)));
  if (!os::writeFile(file, report.dump(2) + "\n")) fail("The report could not be written.");
  return file;
}


}  // namespace deploy
}  // namespace core
