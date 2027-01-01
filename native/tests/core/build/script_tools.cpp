// Script gate helpers.
#include "build/support.h"

using std::string;
using std::vector;
using std::wstring;

void testScriptHelpers() { 
   using namespace core::deploy;
  // CSV with quotes, N/A memory, and a failed line that is not a GPU.
  check(splitCsv("\"a,b\",c") == vector<string>({"a,b", "c"}), "script: csv quotes");
  {
    const GpuInfo info = parseNvidiaSmiCsv("NVIDIA RTX Pro 4000, 580.0, 24576 MiB\n");
    check(info.gpu == "NVIDIA RTX Pro 4000" && info.driver == "580.0" && info.hasMemoryMiB &&
              info.memoryMiB == 24576,
          "script: nvidia row");
  }
  {
    const GpuInfo info = parseNvidiaSmiCsv("Failed to initialize NVML\n");
    check(!info.hasMemoryMiB && info.gpu.empty(), "script: failed line ignored");
  }
  {
    const GpuInfo info = parseNvidiaSmiCsv("GPU, 1.0, N/A\n");
    check(!info.hasMemoryMiB, "script: n/a memory ignored");
  }
  // The shared-memory rule and the 3 GB reserve, as the scripts use them.
  check(modelBudgetGB(0, 64e9) != modelBudgetGB(0, 64e9), "script: no gpu means unknown");
  check(modelBudgetGB(11264, 64e9) == 56.8, "script: budget math");
  // The engine's version line, or why it did not start.
  {
    const EngineDesc missing = describeEngine(false, 0, "", "", false);
    check(!missing.found && missing.problem.find("llama-server.exe is not in the engine folder") != string::npos,
          "script: missing engine");
  }
  {
    const EngineDesc slow = describeEngine(true, 0, "", "", true);
    check(slow.problem.find("15 seconds") != string::npos, "script: engine timeout");
  }
  {
    const EngineDesc ok = describeEngine(true, 0, "version: 1.1.0-dev (build 12974)\n", "", false);
    check(ok.version == "1.1.0-dev (build 12974)" && ok.problem.empty(), "script: engine version");
  }
  {
    char hex[16];
    snprintf(hex, sizeof hex, "0x%08X", static_cast<unsigned>(0xC0000135));
    const EngineDesc bad = describeEngine(true, static_cast<int>(0xC0000135), "no version here\n", "", false);
    check(bad.version.empty() && bad.problem.find("DLL") != string::npos, "script: engine start code");
  }
  // Script output tails: CRLF flattened, trailing blanks dropped, capped.
  check(tailText("a\r\nb\r\n\r\n", 80) == "a\nb", "script: tail text");
  check(tailText("a\nb\nc", 2) == "b\nc", "script: tail cap");
  {
    const ScriptResult ok{0, true, false, "hi", ""};
    check(scriptDetail(ok, "fallback") == "hi", "script: detail text");
    const ScriptResult blank{1, true, false, "", ""};
    check(scriptDetail(blank, "fallback") == "fallback", "script: detail fallback");
    const ScriptResult slow{0, false, true, "half", ""};
    check(scriptDetail(slow, "fallback") == "half\nThe script timed out.", "script: detail timeout");
  }
  // The backup the provider script prints, and the first one since the run started.
  {
    Fixture f = makeFixture(L"script-backup", 9961);
    const wstring db = os::join(f.repo, L"data.db");
    put(db, "db");
    check(backupFileFromOutput(db, "wrote backup data.db.backup-20261230-120000 ok") ==
              os::utf8(os::join(os::parent(db), L"data.db.backup-20261230-120000")),
          "script: backup parsed");
    check(backupFileFromOutput(db, "no backup here").empty(), "script: no backup empty");
    const wstring dir = os::parent(db);
    put(os::join(dir, L"data.db.backup-20261230-120001"), "new");
    put(os::join(dir, L"data.db.backup-20261230-120500"), "later");
    put(os::join(dir, L"data.db.backup-20250101-000000"), "old");
    put(os::join(dir, L"notes.txt"), "no");
    tm noon{};
    noon.tm_year = 126;
    noon.tm_mon = 11;
    noon.tm_mday = 30;
    noon.tm_hour = 12;
    noon.tm_isdst = -1;
    const double since = static_cast<double>(mktime(&noon)) * 1000;
    check(firstBackupSince(dir, since) == os::join(dir, L"data.db.backup-20261230-120001"),
        "script: the first backup since then, not an old one and not a later one");
    check(firstBackupSince(dir, since + 3600000).empty() && firstBackupSince(dir, 1e30).empty(),
        "script: no backup since the future");
  }
}
