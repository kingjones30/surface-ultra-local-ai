// Small checks on this PC for a script deploy: the GPU, the engine, and the text around them.
#pragma once
#include <string>
#include <vector>

#include "json.h"

namespace core {
namespace deploy {

std::vector<std::string> splitCsv(const std::string& line);
struct GpuInfo {
  std::string gpu, driver;
  bool hasMemoryMiB = false;
  long long memoryMiB = 0;
};
GpuInfo parseNvidiaSmiCsv(const std::string& text);
// Shared-memory rule and the 3 GB reserve, as the scripts use it; Null (kNone) when unknown.
double modelBudgetGB(long long gpuMemoryMiB, double memoryBytes);
struct EngineDesc {
  std::string version, problem;
  bool found = false;
};
EngineDesc describeEngine(bool found, int code, const std::string& out, const std::string& err, bool timedOut);
std::vector<std::string> splitTextLines(const std::string& text);  // a line ends at \n, and \r is dropped
std::string tailText(const std::string& text, size_t lines = 80);
struct ScriptResult {
  int code = 1;
  bool hasCode = false, timedOut = false;
  std::string out, err;
};
std::string scriptDetail(const ScriptResult& result, const std::string& fallback);
// The provider script prints the backup it wrote; that path is the journal undo.
std::string backupFileFromOutput(const std::wstring& dbPath, const std::string& output);
bool isBackupName(const std::wstring& name);  // data.db.backup-YYYYMMDD-HHMMSS
// The first one made since then: what stood there before the change.
std::wstring firstBackupSince(const std::wstring& dir, double sinceMs);

}  // namespace deploy
}  // namespace core
