// Small checks on this PC for a script deploy: the GPU, the engine, and the text around them.
#include "build/script_tools.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <optional>
#include <string>
#include <vector>

#include "core.h"
#include "logic.h"
#include "pattern.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {
namespace deploy {

// ---- script tools: small pure helpers

vector<string> splitCsv(const string& line) {
  vector<string> out;
  string cur;
  bool quoted = false;
  for (size_t i = 0; i < line.size(); i++) {
    const char c = line[i];
    if (quoted) {
      if (c == '"') {
        if (i + 1 < line.size() && line[i + 1] == '"') {
          cur += '"';
          i++;
        } else quoted = false;
      } else cur += c;
    } else if (c == '"') quoted = true;
    else if (c == ',') {
      out.push_back(app::trim(cur));
      cur.clear();
    } else cur += c;
  }
  out.push_back(app::trim(cur));
  return out;
}

GpuInfo parseNvidiaSmiCsv(const string& text) {
  size_t at = 0;
  while (at <= text.size()) {
    size_t end = text.find('\n', at);
    if (end == string::npos) end = text.size();
    string line = app::trim(text.substr(at, end - at));
    if (!line.empty() && line.find(',') != string::npos && app::lower(line).rfind("failed", 0) != 0) {
      const vector<string> parts = splitCsv(line);
      if (parts.size() >= 3) {
        GpuInfo info;
        info.gpu = parts[0].empty() ? "" : parts[0];
        info.driver = parts[1].empty() ? "" : parts[1];
        if (parts[0].empty()) info.gpu.clear();
        if (parts[1].empty()) info.driver.clear();
        const string& memory = parts[2];
        if (app::lower(memory).find("n/a") == string::npos) {
          size_t d = memory.find_first_of("0123456789");
          if (d != string::npos) {
            size_t e = memory.find_first_not_of("0123456789.", d);
            try {
              info.memoryMiB = static_cast<long long>(std::round(std::stod(memory.substr(d, e - d))));
              info.hasMemoryMiB = true;
            } catch (...) {
            }
          }
        }
        if (info.gpu.empty() && info.driver.empty() && !info.hasMemoryMiB) return {};
        return info;
      }
      return {};
    }
    if (end == text.size()) break;
    at = end + 1;
  }
  return {};
}

double modelBudgetGB(long long gpuMemoryMiB, double memoryBytes) {
  // Same shared-memory rule and 3 GB reserve the app uses everywhere else.
  const std::optional<app::Budget> budget =
      app::gpuBudget(static_cast<double>(gpuMemoryMiB), memoryBytes / 1e9);
  if (!budget) return std::numeric_limits<double>::quiet_NaN();
  return budget->budgetGB;
}

EngineDesc describeEngine(bool found, int code, const string& out, const string& err, bool timedOut) {
  if (!found)
    return {{}, "llama-server.exe is not in the engine folder. The app installs it from Engine > Download.", false};
  if (timedOut) return {{}, "llama-server.exe --version did not finish within 15 seconds.", true};
  string version;
  {
    const string both = out + "\n" + err;
    size_t at = 0;
    while (at <= both.size()) {
      size_t end = both.find('\n', at);
      if (end == string::npos) end = both.size();
      string line = app::trim(both.substr(at, end - at));
      if (line.size() > 8 && app::lower(line).rfind("version:", 0) == 0) {
        version = app::trim(line.substr(8));
        break;
      }
      if (end == both.size()) break;
      at = end + 1;
    }
  }
  if (code == 0 || !version.empty()) return {version, {}, true};
  const unsigned code32 = static_cast<unsigned>(code);
  string why;
  if (code32 == 0xC0000135) why = "a DLL it needs is missing";
  else if (code32 == 0xC000007B) why = "it or one of its DLLs is built for another kind of PC";
  else if (code32 == 0xC0000142) why = "a DLL it needs failed to start";
  else if (code32 == 0xC0E90002) why = "Windows Smart App Control blocked it";
  else if (code32 == 0xC0000005) why = "it crashed";
  char hex[16];
  snprintf(hex, sizeof hex, "0x%08X", code32);
  return {{}, "llama-server.exe did not start (exit code " + string(hex) + (why.empty() ? "" : ": " + why) + ").",
      true};
}

vector<string> splitTextLines(const string& text) {
  vector<string> lines(1);
  for (char c : text) {
    if (c == '\n') lines.emplace_back();
    else if (c != '\r') lines.back() += c;
  }
  return lines;
}

string tailText(const string& text, size_t lines) {
  vector<string> parts = splitTextLines(text);
  while (!parts.empty() && parts.back().empty()) parts.pop_back();
  const size_t keep = std::min(parts.size(), lines);
  string out;
  for (size_t i = parts.size() - keep; i < parts.size(); i++) {
    if (!out.empty()) out += '\n';
    out += parts[i];
  }
  return out;
}

string scriptDetail(const ScriptResult& result, const string& fallback) {
  const string text = tailText(result.out + "\n" + result.err);
  if (result.timedOut) return text.empty() ? "The script timed out." : text + "\nThe script timed out.";
  return text.empty() ? fallback : text;
}

string backupFileFromOutput(const wstring& dbPath, const string& output) {
  const auto backup = Pattern("backup\\s+(data\\.db\\.backup-\\d{8}-\\d{6})\\b").find(output);
  return backup ? os::utf8(os::join(os::parent(dbPath), os::wide(backup->groups[0]))) : string();
}

bool isBackupName(const wstring& name) {
  if (name.size() != 30) return false;
  wstring low = name;
  std::transform(low.begin(), low.end(), low.begin(), towlower);
  if (low.rfind(L"data.db.backup-", 0) != 0 || low[23] != L'-') return false;
  for (size_t i = 15; i < low.size(); i++) {
    if (i == 23) continue;
    if (low[i] < L'0' || low[i] > L'9') return false;
  }
  return true;
}

wstring firstBackupSince(const wstring& dir, double sinceMs) {
  const time_t since = static_cast<time_t>(sinceMs / 1000);
  tm local{};
  wchar_t least[40];
  if (localtime_s(&local, &since) != 0 || !wcsftime(least, 40, L"data.db.backup-%Y%m%d-%H%M%S", &local)) return {};
  wstring first;
  for (const os::Entry& entry : os::list(dir)) {
    if (!isBackupName(entry.name) || _wcsicmp(entry.name.c_str(), least) < 0) continue;
    if (first.empty() || _wcsicmp(entry.name.c_str(), first.c_str()) < 0) first = entry.name;
  }
  return first.empty() ? first : os::join(dir, first);
}

}  // namespace deploy
}  // namespace core
