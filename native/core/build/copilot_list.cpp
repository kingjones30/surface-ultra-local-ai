// Adding a recipe to the Copilot app's list, and undoing what a build changed.
#include "build/copilot_list.h"

#include <vector>

#include "copilot_center_rules.h"
#include "logic.h"

#include "build/journal.h"
#include "build/script_tools.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {
namespace deploy {

namespace {

ListChange runScript(Core& core, const string& recipe, const wstring& database, const std::function<bool()>& stop) {
  const double started = os::nowMs();
  const long long entry =
      appendEntry(core, "register_copilot", Json::object({{"recipe", recipe}}), {{database, std::nullopt}});
  markResult(core, entry, kUnfinished);
  string output;
  int code = 1;
  try {
    code = core.script("Add-Copilot-Provider.ps1", {"-Recipe", recipe},
                       [&](std::string_view line) { output += string(line) + "\n"; }, stop);
  } catch (const std::exception& e) {
    output += e.what();
  }
  string backup = backupFileFromOutput(database, output);
  if (backup.empty()) backup = os::utf8(firstBackupSince(os::parent(database), started));
  // The journal keeps the backup's name and never the database: that holds the user's own Copilot data.
  if (!backup.empty()) noteUndo(core, entry, {{database, backup}});
  markResult(core, entry, code == 0 ? "ok" : "error");
  if (code != 0) return {false, "Add-Copilot-Provider.ps1 failed.\n" + tailText(app::redact(output), 20)};
  if (backup.empty())
    return {true, "Registered the recipe.\nThe backup file name was not found, so rollback cannot restore the "
                  "Copilot database."};
  return {true, "Registered the recipe."};
}

}  // namespace

ListChange addToCopilot(Core& core, const string& recipe, const std::function<bool()>& stop) {
  const wstring database = copilotDatabase();
  if (!os::isFile(database))
    return {false, "Copilot database not found, so nothing was changed. Open the GitHub Copilot app once and sign in, "
                   "then run this again."};
  const copilot_center_rules::Guard guard = copilotGuard(core);
  bool wasOpen = false;
  bool reopened = false;
  ListChange change;
  try {
    change = copilot_center_rules::withCopilotClosed(guard, [&] { return runScript(core, recipe, database, stop); },
                                                     reopened, &wasOpen);
  } catch (const os::Failure& e) {
    return {false, string("Could not register in the Copilot database. ") + e.what()};
  }
  if (!wasOpen) return change;
  change.detail += reopened ? "\nThe GitHub Copilot app was closed for this and has been opened again."
                            : "\nThe GitHub Copilot app was closed for this and could not be opened again: open it "
                              "from the Start menu.";
  return change;
}

long long undoTo(Core& core, long long toEntry, long long floor) {
  const copilot_center_rules::Guard guard = copilotGuard(core);
  bool wasOpen = false;
  const auto close = [&]() -> string {
    if (!guard.running()) return {};
    wasOpen = true;
    guard.close();
    if (!guard.running()) return {};
    return "Could not restore the Copilot database because the GitHub Copilot app is open and did not close.";
  };
  const auto open = [&]() -> string {
    if (!wasOpen || guard.open()) return {};
    return "it could not be opened again";
  };
  const auto stopRouter = [&](const vector<wstring>& scripts) {
    int code = 1;
    for (const wstring& script : scripts) code = core.script(os::utf8(script), {});
    return code;
  };
  return rollback(core, toEntry, floor, close, stopRouter, open);
}

}  // namespace deploy
}  // namespace core
