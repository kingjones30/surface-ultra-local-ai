#include <algorithm>
#include "paths.h"

#include "logic.h"
#include "os.h"

using std::string;
using std::string_view;
using std::wstring;

namespace paths {

static bool isSlash(char c) { return c == '\\' || c == '/'; }

bool isDeviceName(string_view part) {
  const string stem = app::lower(part.substr(0, part.find('.')));
  if (stem == "con" || stem == "prn" || stem == "aux" || stem == "nul") return true;
  return stem.size() == 4 && (stem.starts_with("com") || stem.starts_with("lpt")) && stem[3] >= '1' && stem[3] <= '9';
}

string rejected(string_view path) {
  const string trimmed = app::trim(path);
  if (trimmed.empty()) return "empty";
  if (path.size() > 4096 || path.find_first_of(string_view("\0\r\n", 3)) != string_view::npos) return "control";
  if (trimmed.starts_with("\\\\?\\") || trimmed.starts_with("\\\\.\\")) return "device-ns";
  if (isSlash(trimmed[0]) && trimmed.size() > 1 && trimmed[1] == trimmed[0]) return "unc";
  const bool drive = trimmed.size() > 1 && trimmed[1] == ':' && isalpha(static_cast<unsigned char>(trimmed[0]));
  if (trimmed.find(':', drive ? 2 : 0) != string::npos) return "ads";
  for (size_t from = 0; from <= trimmed.size();) {
    const size_t end = std::min(trimmed.find_first_of("\\/", from), trimmed.size());
    if (isDeviceName(string_view(trimmed).substr(from, end - from))) return "device";
    from = end + 1;
  }
  return {};
}

bool safeSaveAs(string_view name) {
  if (name.empty() || name.size() > 180 || name == "." || name.find("..") != string_view::npos) return false;
  for (const char c : name) {
    if (static_cast<unsigned char>(c) < 32 || strchr("\\/:<>\"|?*", c)) return false;
  }
  return name.back() != '.' && name.back() != ' ' && rejected(name).empty();  // Windows drops those at the end
}

bool inside(const wstring& root, const wstring& path) {
  const wstring base = os::fullPath(root), full = os::fullPath(path);
  if (base.empty() || full.size() < base.size()) return false;
  if (!os::sameText(std::wstring_view(full).substr(0, base.size()), base)) return false;
  return full.size() == base.size() || base.back() == L'\\' || full[base.size()] == L'\\';
}

static string forbidden(const string& path, const Limits& limits) {
  if (string why = rejected(path); !why.empty()) return why;
  const wstring full = os::fullPath(os::wide(path));
  if (full.empty()) return "resolve";
  const string given = app::trim(path);
  if (given.size() < 3 || given[1] != ':' || !isSlash(given[2]))
    return "relative";  // relative to what is never clear here
  if (string why = rejected(os::utf8(full)); !why.empty()) return why;
  if (inside(os::systemRoot(), full)) return "windows";
  for (const wstring& dir : limits.install) {
    if (!dir.empty() && inside(dir, full)) return "install";
  }
  return {};
}

string folderProblem(const string& path, const Limits& limits) {
  const string why = forbidden(path, limits);
  if (why.empty()) return {};
  if (why == "windows") return "That folder is inside Windows, so it was not saved.";
  if (why == "install") return "That folder is inside the app install, so it was not saved.";
  if (why == "unc") return "A network path was not saved.";
  return "A folder path was not valid.";
}

static Checked no(string error) { return {false, false, {}, std::move(error)}; }

// Looks at every folder from `from` down to `path`. False: something on the way is a link, or is not there.
static bool stepsAreReal(const wstring& from, const wstring& path, bool& missing) {
  missing = false;
  for (size_t cut = from.size();;) {
    const os::FileInfo at = os::info(path.substr(0, cut));
    if (!at.there) return missing = true, false;
    if (at.link) return false;
    if (cut >= path.size()) return true;
    cut = std::min(path.find(L'\\', cut + 1), path.size());
  }
}

Checked realFileInside(const wstring& root, const wstring& path) {
  if (!rejected(os::utf8(path)).empty()) return no("That path is not allowed.");
  const wstring base = os::fullPath(root), full = os::fullPath(path);
  if (!inside(base, full)) return no("That path is outside its folder.");
  bool missing = false;
  if (!stepsAreReal(base, full, missing)) {
    if (missing) return {false, true, {}, "missing"};
    return no("That path follows a link, so nothing was changed.");
  }
  if (os::isFolder(full)) return no("That path is not a file.");
  return {true, false, full, {}};
}

Checked userFile(const string& path, const Limits& limits) {
  if (!forbidden(path, limits).empty()) return no("That file path is not allowed.");
  const wstring full = os::fullPath(os::wide(path));
  bool missing = false;
  if (!stepsAreReal(full.substr(0, 3), full, missing)) {
    if (missing) return {false, true, {}, "That file is not there."};
    return no("That file path is a link, so it was not read.");
  }
  if (os::isFolder(full)) return no("That file path is not allowed.");
  return {true, false, full, {}};
}

Checked deletable(const string& path, const wstring& models, const std::vector<wstring>& known, const Limits& limits) {
  if (!rejected(path).empty()) return no("That path is not allowed.");
  const wstring full = os::fullPath(os::wide(path));
  const wstring root = os::fullPath(models);
  if (inside(root, full) && full.size() > root.size()) return realFileInside(root, full);
  bool match = false;
  for (const wstring& file : known) {
    const wstring at = os::fullPath(file);
    match = match || os::sameText(at, full) || os::sameText(at + L".part", full);
  }
  if (!match) return no("That path is outside the library, so nothing was removed.");
  return userFile(path, limits);
}

}  // namespace paths
