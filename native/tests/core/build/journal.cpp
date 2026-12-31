// Journal and rollback.
#include "build/support.h"

#include "copilot_center_rules.h"

#include "build/copilot_list.h"

using std::string;
using std::vector;
using std::wstring;

static wstring journalFile(const Fixture& f) {
  return os::join(f.repo, L"builder\\state\\journal.jsonl");
}

void testJournal() {
  using namespace core::deploy;
  // An entry appends with result error; markResult flips it in place.
  {
    Fixture f = makeFixture(L"journal-append", 9961);
    core::Core core = makeCore(f);
    const long long n = appendEntry(core, "set_preset_value", Json::object({{"recipe", "r"}}), {});
    check(n == 1, "journal: first entry is 1");
    check(os::isFile(journalFile(f)), "journal: file written");
    markResult(core, n, "ok");
    const vector<Json> entries = readJournal(core);
    check(entries.size() == 1 && entries[0]["result"].string() == "ok"
        && entries[0]["tool"].string() == "set_preset_value",
          "journal: result flips");
    check(journalHead(entries) == 1, "journal: head");
  }
  // Newest first, with the note; a created file is deleted on rollback.
  {
    Fixture f = makeFixture(L"journal-rollback", 9961);
    core::Core core = makeCore(f);
    const wstring a = os::join(f.repo, L"config\\a.ini");
    const wstring b = os::join(f.repo, L"config\\b.ini");
    put(a, "old-a");
    const long long n1 = appendEntry(core, "set_preset_value", Json::object(), {{a, "old-a"}});
    const long long n2 = appendEntry(core, "register_copilot", Json::object(), {{b, std::nullopt}});
    put(b, "new-b");
    markResult(core, n1, "ok");
    markResult(core, n2, "ok");
    const long long reverted =
        rollback(core, 0, 0, [] { return string(); }, nullptr, [] { return string(); });
    check(reverted == 2, "journal: reverts both");
    string kept;
    check(os::readFile(a, kept, 1 << 20) && kept == "old-a", "journal: oldest restored");
    check(!os::isFile(b), "journal: created file deleted");
    const vector<Json> after = readJournal(core);
    check(after.back()["tool"].string() == "rollback" && after.back()["args"]["reverted"].integer() == 2,
          "journal: rollback recorded");
    check(rollback(core, 0, 0, [] { return string(); }, nullptr, [] { return string(); }) == 0,
          "journal: no double restore");
  }
  // Nothing outside the repo, no model file, no unsafe path.
  {
    Fixture f = makeFixture(L"journal-unsafe", 9961);
    core::Core core = makeCore(f);
    const wstring inside = os::join(f.repo, L"config\\keep.ini");
    put(inside, "before");
    const long long n = appendEntry(core, "set_preset_value", Json::object(),
                                    {{inside, "before"},
                                     {L"C:\\Windows\\Temp\\su-build-test-outside.ini", "x"},
                                     {os::join(f.repo, L"m.gguf"), "gguf-bytes"},
                                     {os::join(f.repo, L"con"), "device"}});
    (void)n;
    const long long reverted =
        rollback(core, 0, 0, [] { return string(); }, nullptr, [] { return string(); });
    string kept;
    // The entry is half-restored, so it counts as not reverted: the inside file is back,
    // the rest is reported as problems.
    check(reverted == 0 && os::readFile(inside, kept, 1 << 20) && kept == "before", "journal: only inside restored");
    const vector<Json> after = readJournal(core);
    check(after.back()["args"]["ok"].boolean() == false, "journal: problems recorded");
  }
  // A failed build undoes only its own entries: the floor keeps earlier builds.
  {
    Fixture f = makeFixture(L"journal-floor", 9961);
    core::Core core = makeCore(f);
    const wstring old = os::join(f.repo, L"config\\old.ini");
    const wstring cur = os::join(f.repo, L"config\\cur.ini");
    put(old, "old");
    put(cur, "cur");
    appendEntry(core, "set_preset_value", Json::object(), {{old, "earlier"}});
    put(old, "changed");
    appendEntry(core, "set_preset_value", Json::object(), {{cur, "now"}});
    put(cur, "changed");
    check(rollback(core, 0, 1, [] { return string(); }, nullptr, [] { return string(); }) == 1,
          "journal: floor keeps earlier builds");
    string text;
    os::readFile(old, text, 1 << 20);
    check(text == "changed", "journal: earlier entry kept");
    os::readFile(cur, text, 1 << 20);
    check(text == "now", "journal: own entry restored");
  }
  // A running router's PID file is left in place when this build did not start it.
  {
    Fixture f = makeFixture(L"journal-pid", 9961);
    core::Core core = makeCore(f);
    const wstring pid = os::join(f.repo, L"config\\router.pid");
    const wstring ini = os::join(f.repo, L"config\\local-models.ini");
    put(pid, std::to_string(GetCurrentProcessId()) + "\n");
    put(ini, "before");
    appendEntry(core, "something", Json::object(), {{pid, "old-pid"}, {ini, "before"}});
    put(ini, "after");
    check(rollback(core, 0, 0, [] { return string(); }, nullptr, [] { return string(); }) == 1,
          "journal: pid protected but ini restored");
    string text;
    os::readFile(pid, text, 1 << 20);
    check(text.find(std::to_string(GetCurrentProcessId())) != string::npos, "journal: running pid kept");
    os::readFile(ini, text, 1 << 20);
    check(text == "before", "journal: other file restored");
    const vector<Json> after = readJournal(core);
    check(after.back()["args"]["note"].string().find("did not start the running router") != string::npos,
          "journal: protection noted");
  }
  // toEntry must be an integer of 0 or more.
  {
    Fixture f = makeFixture(L"journal-bad", 9961);
    core::Core core = makeCore(f);
    bool failed = false;
    try {
      rollback(core, -1, 0, [] { return string(); }, nullptr, [] { return string(); });
    } catch (const std::exception& e) {
      failed = string(e.what()).find("toEntry") != string::npos;
    }
    check(failed, "journal: negative toEntry refused");
  }
  // A rollback entry is not restored again.
  {
    Fixture f = makeFixture(L"journal-once", 9961);
    core::Core core = makeCore(f);
    const wstring a = os::join(f.repo, L"config\\a.ini");
    put(a, "v1");
    appendEntry(core, "set_preset_value", Json::object(), {{a, "v1"}});
    put(a, "v2");
    check(rollback(core, 0, 0, [] { return string(); }, nullptr, [] { return string(); }) == 1,
        "journal: first revert");
    check(rollback(core, 0, 0, [] { return string(); }, nullptr, [] { return string(); }) == 0,
          "journal: second revert empty");
  }
  // A journal that cannot be read is not an empty one: nothing is changed, and nothing replaces it.
  {
    Fixture f = makeFixture(L"journal-locked", 9961);
    core::Core core = makeCore(f);
    const wstring a = os::join(f.repo, L"config\\a.ini");
    put(a, "v1");
    appendEntry(core, "set_preset_value", Json::object(), {snapshot(a)});
    string before;
    check(os::readFile(journalFile(f), before), "journal: there");
    const HANDLE held = CreateFileW(journalFile(f).c_str(), GENERIC_READ, 0, nullptr, OPEN_EXISTING, 0, nullptr);
    bool refused = false;
    try {
      appendEntry(core, "set_preset_value", Json::object(), {snapshot(a)});
    } catch (const std::exception&) {
      refused = true;
    }
    const HANDLE file = CreateFileW(a.c_str(), GENERIC_READ, 0, nullptr, OPEN_EXISTING, 0, nullptr);
    bool noSnapshot = false;
    try {
      snapshot(a);
    } catch (const std::exception&) {
      noSnapshot = true;
    }
    CloseHandle(file);
    CloseHandle(held);
    string after;
    check(refused && os::readFile(journalFile(f), after) && after == before, "journal: kept when it cannot be read");
    check(noSnapshot, "journal: a file that cannot be read has no snapshot");
    check(!snapshot(os::join(f.repo, L"none.ini")).previous, "journal: a missing file is noted as missing");
  }
  // The Copilot app's list: added through the script, the backup's name noted, and put back by a rollback.
  {
    Fixture f = makeFixture(L"journal-copilot", 9961);
    core::Core core = makeCore(f);
    const wstring home = os::env(L"USERPROFILE");
    const wstring play = os::join(os::parent(f.repo), L"home");
    SetEnvironmentVariableW(L"USERPROFILE", play.c_str());
    const wstring list = os::join(play, L".copilot\\data.db");
    const wstring backup = list + L".backup-20261230-101112";
    check(core::copilotDatabase() == list, "copilot list: in the test folder");
    bool open = true;
    int opened = 0;
    core.on("copilot:status", [&](const core::Args&) { return Json::object({{"running", open}}); });
    core.on("copilot:close", [&](const core::Args&) {
      open = false;
      return Json::object({{"ok", true}});
    });
    core.on("copilot:open", [&](const core::Args&) {
      open = true;
      opened++;
      return Json::object({{"ok", true}});
    });
    check(!addToCopilot(core, "tiny").ok && readJournal(core).empty(), "copilot list: nothing without a database");
    const string secret = "the user's own Copilot data";
    put(list, "new list");
    put(backup, secret);
    const long long n = appendEntry(core, "register_copilot", Json::object(), {{list, std::nullopt}});
    noteUndo(core, n, {{list, os::utf8(backup)}});
    markResult(core, n, "ok");
    string journal;
    os::readFile(journalFile(f), journal);
    check(journal.find(secret) == string::npos, "copilot list: the journal holds no Copilot data");
    check(undoTo(core, 0, 0) == 1, "copilot list: undone");
    string now;
    os::readFile(list, now);
    check(now == secret && open && opened == 1, "copilot list: put back, and the app opened again");
    open = false;
    put(list, "newer list");
    const long long again = appendEntry(core, "register_copilot", Json::object(), {{list, os::utf8(backup)}});
    markResult(core, again, "ok");
    check(undoTo(core, again - 1, 0) == 1 && !open && opened == 1, "copilot list: a closed app stays closed");
    put(list, "newest list");
    const long long cut = appendEntry(core, "register_copilot", Json::object(), {{list, std::nullopt}});
    markResult(core, cut, kUnfinished);
    const time_t soon = static_cast<time_t>(os::nowMs() / 1000) + 1;
    tm local{};
    localtime_s(&local, &soon);
    wchar_t name[40];
    wcsftime(name, 40, L"\\data.db.backup-%Y%m%d-%H%M%S", &local);
    put(os::parent(list) + name, "what stood there");
    check(undoTo(core, cut - 1, 0) == 1 && os::readFile(list, now) && now == "what stood there",
        "copilot list: put back although the app ended before the backup was noted");
    SetEnvironmentVariableW(L"USERPROFILE", home.c_str());
  }
}
