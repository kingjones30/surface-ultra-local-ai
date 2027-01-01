// settings.json: the same file and the same rules as the Electron app, so both can read what the other wrote.
#include <shlobj.h>

#include "core.h"
#include "edition.h"
#include "logic.h"

using std::string;
using std::wstring;

namespace core {

Json Settings::json() const {
  Json modes = Json::object();
  for (const auto& [id, mode] : modelModes) modes.set(id, mode);
  Json j = Json::object({{"modelsDir", modelsDir},
                       {"engineDir", engineDir},
                       {"routerPort", routerPort},
                       {"theme", theme},
                       {"updateChannel", updateChannel},
                       {"lastUpdateCheckAt", lastUpdateCheckAt.empty() ? Json() : Json(lastUpdateCheckAt)},
                       {"copilotConnected", copilotConnected},
                       {"modelModes", modes},
                       {"keepInTray", keepInTray}});
  for (const auto& [name, on] : extra) j.set(name, on);
  return j;
}

Settings Core::defaults() const {
  Settings s;
  s.modelsDir = os::utf8(os::expand(L"%USERPROFILE%\\models\\surface-ultra"));
  s.engineDir = os::utf8(os::join(places.local, L"engine"));
  for (const char* name : edition().switches) s.extra[name] = true;
  return s;
}

string Core::check(const Json& in, Settings& out) const {
  if (!in.is(Json::Object)) return "Settings were not valid.";
  if (!in["modelsDir"].is(Json::String) || !in["engineDir"].is(Json::String)) return "A folder path was not valid.";
  Settings s;
  s.modelsDir = in["modelsDir"].string();
  s.engineDir = in["engineDir"].string();
  for (const string* dir : {&s.modelsDir, &s.engineDir}) {
    if (string problem = paths::folderProblem(*dir, limits()); !problem.empty()) return problem;
  }
  s.routerPort = in["routerPort"].integer();
  if (s.routerPort < 1 || s.routerPort > 65535 || s.routerPort != in["routerPort"].number()) {
    return "The router port must be a whole number from 1 to 65535.";
  }
  s.theme = in["theme"].string();
  if (s.theme != "dark" && s.theme != "light") return "The theme was not valid.";
  s.updateChannel = in["updateChannel"].string();
  if (s.updateChannel != "stable" && s.updateChannel != "nightly") return "The update channel was not valid.";
  s.lastUpdateCheckAt = in["lastUpdateCheckAt"].string();
  if (s.lastUpdateCheckAt.size() > 40 || s.lastUpdateCheckAt.find_first_of("\r\n") != string::npos) {
    return "The last check time was not valid.";
  }
  if (!in["copilotConnected"].is(Json::Bool)) return "Settings were not valid.";
  s.copilotConnected = in["copilotConnected"].boolean();
  if (in["keepInTray"] && !in["keepInTray"].is(Json::Bool)) return "Settings were not valid.";
  s.keepInTray = in["keepInTray"].boolean(true);
  for (const char* name : edition().switches) s.extra[name] = in[name].boolean(true);
  // A bad entry only puts that model back to swap mode. Refusing the file would reset the folders and the port too.
  for (const auto& [id, mode] : in["modelModes"].members()) {
    const string& m = mode.string();
    if (s.modelModes.size() < 256 && app::isModelId(id) && (m == "swap" || m == "always" || m == "iced"))
      s.modelModes[id] = m;
  }
  out = std::move(s);
  return {};
}

namespace {

// What is missing in the file comes from the standard settings. When something in it is not valid, that entry does,
// and everything else stays as it was chosen.
Settings repaired(const Core& c, const Json& stored) {
  Settings good = c.defaults(), out;
  Json all = good.json();
  for (const auto& [key, value] : stored.members()) all.set(key, value);
  if (c.check(all, out).empty()) return out;
  Json kept = good.json();
  for (const auto& [key, value] : stored.members()) {
    Json next = kept;
    if (!c.check(next.set(key, value), out).empty()) continue;
    kept = std::move(next);
    good = out;
  }
  return good;
}

}  // namespace

// The Electron app and this one use the same models, engine, chats and documents. Settings and a user's own recipes
// are copied once, when this app has none yet, and never written back.
bool Core::adopt() {
  std::lock_guard lock(settingsLock_);
  string raw;
  Json old;
  if (places.before.empty() || os::info(os::join(places.data, L"settings.json")).there) return false;
  if (!os::readFile(os::join(places.before, L"settings.json"), raw, 1 << 20) || !Json::parse(raw, old)
      || !old.is(Json::Object))
    return false;
  Settings s = repaired(*this, old);
  s.lastUpdateCheckAt.clear();
  save(s);
  std::vector<const wchar_t*> files = {L"overrides.json", L"custom-recipes.json", L"ready-models.json", L"outside.json",
      L"outside-spent.json", L"auto-model.json"};
  files.insert(files.end(), edition().config.begin(), edition().config.end());
  for (const wchar_t* name : files) {
    const wstring from = os::join(places.before, wstring(L"repo\\config\\") + name),
        to = os::join(places.repo, wstring(L"config\\") + name);
    Json j;
    if (os::info(to).there || !os::readFile(from, raw, 8 << 20) || !Json::parse(raw, j) || !j.is(Json::Object))
      continue;
    os::makeFolders(os::parent(to));
    os::writeFile(to, raw);
  }
  log("First start: settings and own recipes were taken over from the app that was here before");
  return true;
}

Settings Core::settings() const {
  std::lock_guard lock(settingsLock_);
  const Settings standard = defaults();
  settingsUnreadable_ = false;
  string raw;
  if (!os::readFile(os::join(places.data, L"settings.json"), raw, 1 << 20)) return standard;
  Json stored;
  if (!Json::parse(raw, stored)) {
    settingsUnreadable_ = true;
    return standard;
  }
  return repaired(*this, stored);
}

void Core::save(const Settings& s) {
  std::lock_guard lock(settingsLock_);
  static_cast<void>(settings());  // finds out whether the file can be read
  const wstring file = os::join(places.data, L"settings.json");
  os::makeFolders(places.data);
  if (settingsUnreadable_) {
    // An earlier copy stays: ".bad", then ".bad2" and so on. The ninth takes the place of the one before it.
    wstring copy = file + L".bad";
    for (int n = 2; n < 10 && os::isFile(copy); n++) copy = file + L".bad" + std::to_wstring(n);
    CopyFileW(file.c_str(), copy.c_str(), FALSE);
    log("settings.json could not be read; a copy was kept as " + os::utf8(os::fileName(copy))
        + " and the settings were saved again");
  }
  if (!os::writeFile(file, s.json().dump(2))) fail("The settings could not be saved: " + os::errorText());
  settingsUnreadable_ = false;
  push("settings", {});
}

void addSettings(Core& c) {
  c.on("settings:get", [&c](const Args&) { return c.settings().json(); });
  c.on("settings:save", [&c](const Args& a) -> Json {
    Settings s;
    if (string problem = c.check(arg(a, 0), s); !problem.empty())
      return Json::object({{"ok", false}, {"error", problem}});
    // The modes belong to the Dashboard and the tray: a page that saves an older copy never puts one back.
    s.modelModes = c.settings().modelModes;
    c.save(s);
    c.push("settings-changed", s.json());
    return s.json();
  });
}

}  // namespace core
