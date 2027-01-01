// The journal every mutating step writes before it changes files, and the rollback that replays it.
#pragma once
#include <functional>
#include <optional>
#include <string>
#include <vector>

#include "core.h"

namespace core {
namespace deploy {

std::wstring stateDir(const Core& core);  // SURFACE_ULTRA_BUILDER_STATE, else repo/builder/state
std::vector<Json> readJournal(const Core& core);
long long journalHead(const std::vector<Json>& entries);
bool unsafeFilePath(const std::string& file);
// What a rollback puts back: the text a file had, or nothing at all when the file did not exist yet.
struct Undo {
  std::wstring file;
  std::optional<std::string> previous;
};
// The file as it is now. Throws when it is there and cannot be read: a change nobody can undo is not made.
Undo snapshot(const std::wstring& file);
// Appends an entry with result "error"; the caller marks it "ok" when the step worked.
long long appendEntry(const Core& core, const std::string& tool, const Json& args, const std::vector<Undo>& undo);
// The result of an entry whose undo is known only later. It stays when the app ends in between.
constexpr char kUnfinished[] = "unfinished";
// Replaces what an entry puts back, for a step that only knows it after its script ran.
void noteUndo(const Core& core, long long n, const std::vector<Undo>& undo);
void markResult(const Core& core, long long n, const std::string& result);
// Restores entries above toEntry (and never at or below floor), newest first. Outside this app's own folder it
// restores one file only: the Copilot app's database, from its dated backup.
long long rollback(const Core& core, long long toEntry, long long floor,
                   const std::function<std::string()>& copilotClosed,
                   const std::function<int(const std::vector<std::wstring>&)>& runStopScript,
                   const std::function<std::string()>& copilotOpen = {});
std::string reportFileName(const std::string& recipe, const std::string& atIso);
std::wstring writeGateReport(const Core& core, const Json& report, const std::string& atIso);

}  // namespace deploy
}  // namespace core
