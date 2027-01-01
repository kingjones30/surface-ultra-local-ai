// Which paths the app may read, write or delete. Text checks first, then the file system: links and junctions that
// lead out of a folder are found by looking at every step on the way, not only at the end.
#pragma once
#include <string>
#include <string_view>
#include <vector>

namespace paths {

// Syntax that must never be a models path, a document path or a script path. Empty: allowed.
std::string rejected(std::string_view path);
bool isDeviceName(std::string_view part);             // con, nul, com1, ...
bool safeSaveAs(std::string_view name);               // one plain file name
bool inside(const std::wstring& root, const std::wstring& path);  // the folder itself or anything in it, by text

struct Limits {
  std::vector<std::wstring> install;  // the app's own folders: no settings folder may point into them
};
std::string folderProblem(const std::string& path, const Limits& limits);  // for the user; empty: fine

struct Checked {
  bool ok = false, missing = false;
  std::wstring path;
  std::string error;
};
Checked realFileInside(const std::wstring& root, const std::wstring& path);  // a file, reached without a link
Checked userFile(const std::string& path, const Limits& limits);             // a file the user picked
// What Delete in the Library may remove: a real file in the models folder, or exactly one of the known files elsewhere.
Checked deletable(const std::string& path, const std::wstring& models, const std::vector<std::wstring>& known,
                  const Limits& limits);

}  // namespace paths
