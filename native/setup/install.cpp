#include "install.h"

#include <windows.h>
#include <shlobj.h>
#include <tlhelp32.h>
#include <wrl/client.h>

#include <algorithm>
#include <set>
#include <vector>

#include "archive.h"
#include "contain.h"
#include "json.h"
#include "logic.h"
#include "os.h"
#include "programs.h"
#include "sandbox.h"
#include "updates.h"

using Microsoft::WRL::ComPtr;
using std::string;
using std::string_view;
using std::wstring;

namespace setup {

namespace {

constexpr wchar_t kList[] = L"installed.json";
constexpr size_t kLargest = 256u << 20;  // of one file

struct Stop {
  string why;
};

wstring beside(const Places& p, const wchar_t* end) { return p.program + end; }

// ---- what is there

Json listOf(const wstring& dir) {
  string raw;
  Json j;
  return os::readFile(os::join(dir, kList), raw, 4 << 20) && Json::parse(raw, j) ? j : Json();
}

// Takes away what an installation put there and nothing else: a file somebody added stays, and so does its folder.
bool removeInstalled(const wstring& dir) {
  if (!os::isFolder(dir)) return true;
  const Json list = listOf(dir);
  std::set<wstring> folders;
  bool all = true;
  for (const Json& name : list["files"].items()) {
    if (!archive::nameAllowed(name.string())) continue;
    const wstring file = os::fullPath(os::join(dir, os::wide(name.string())));
    if (os::isFile(file)) all = os::removeFile(file) && all;
    for (wstring d = os::parent(file); d.size() > dir.size(); d = os::parent(d)) folders.insert(d);
  }
  if (all) os::removeFile(os::join(dir, kList));
  for (auto d = folders.rbegin(); d != folders.rend(); ++d) RemoveDirectoryW(d->c_str());  // only when it is empty
  RemoveDirectoryW(dir.c_str());
  return all;
}

// What somebody added to the old version's folder moves along to the new one.
void carryOver(const wstring& from, const wstring& to) {
  for (const wstring& name : os::filesUnder(from)) {
    const wstring there = os::join(to, name);
    if (os::isFile(there) || os::sameText(name, kList)) continue;
    os::makeFolders(os::parent(there));
    os::move(os::join(from, name), there);
  }
}

// Virus scanners look at new files and keep them open for a moment.
bool patiently(const std::function<bool()>& act) {
  for (int i = 0; i < 40; i++) {
    if (act()) return true;
    const DWORD why = GetLastError();
    if (why != ERROR_ACCESS_DENIED && why != ERROR_SHARING_VIOLATION && why != ERROR_LOCK_VIOLATION) return false;
    Sleep(250);
  }
  return false;
}
bool rename(const wstring& from, const wstring& to) {
  return patiently([&] { return MoveFileExW(from.c_str(), to.c_str(), 0) != 0; });
}

// ---- the running app

std::vector<os::Handle> running(const wstring& dir, std::vector<DWORD>& ids) {
  std::vector<os::Handle> out;
  const os::Handle all(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0));
  PROCESSENTRY32W e{sizeof e};
  for (BOOL more = Process32FirstW(all.get(), &e); more; more = Process32NextW(all.get(), &e)) {
    if (e.th32ProcessID == GetCurrentProcessId()) continue;
    os::Handle h(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, e.th32ProcessID));
    wchar_t path[MAX_PATH * 2];
    DWORD size = ARRAYSIZE(path);
    if (!h || !QueryFullProcessImageNameW(h.get(), 0, path, &size)) continue;
    if (!os::sameText(os::parent(path), dir)) continue;
    ids.push_back(e.th32ProcessID);
    out.push_back(std::move(h));
  }
  return out;
}

// Asks the app to end, so that it saves everything. Nothing is ended by force.
void closeApp(const wstring& dir, int patience) {
  const ULONGLONG until = GetTickCount64() + patience;
  std::vector<DWORD> ids;
  const std::vector<os::Handle> open = running(dir, ids);
  if (open.empty()) return;
  const UINT quit = RegisterWindowMessageW(kQuitMessage);
  for (HWND w = nullptr; (w = FindWindowExW(nullptr, w, kWindowClass, nullptr)) != nullptr;) {
    DWORD process = 0;
    GetWindowThreadProcessId(w, &process);
    if (std::find(ids.begin(), ids.end(), process) != ids.end()) PostMessageW(w, quit, 0, 0);
  }
  for (const os::Handle& h : open) {
    const ULONGLONG now = GetTickCount64();
    if (WaitForSingleObject(h.get(), now < until ? static_cast<DWORD>(until - now) : 0) != WAIT_OBJECT_0) {
      throw Stop{"Super Ultra is still open. Quit it (its icon beside the clock, Quit), then try again."};
    }
  }
}

// ---- the new version

void unpack(const wstring& dir, string_view zip, const string& version, const Tell& tell) {
  archive::Zip z;
  string error;
  const auto read = [zip](uint64_t offset, size_t size) {
    return offset < zip.size() ? string(zip.substr(static_cast<size_t>(offset), size)) : string();
  };
  if (!z.open(read, zip.size(), error)) throw Stop{"This installer is damaged: " + error + " Download it again."};
  Json files = Json::array();
  double all = 0;
  for (const archive::Entry& e : z.entries()) {
    if (!archive::nameAllowed(e.name)) throw Stop{"This installer is damaged: a file name in it is not allowed."};
    if (e.name.ends_with("/")) continue;
    files.push(e.name);
    all += e.size;
  }
  if (!(os::freeBytes(dir) > all + 64e6)) {
    throw Stop{"There is not enough free space. Super Ultra needs " + std::to_string(static_cast<int>(all / 1e6) + 64)
        + " MB."};
  }
  // First the list, so that a half unpacked version can be taken away again.
  if (!os::makeFolders(dir)
      || !os::writeFile(os::join(dir, kList), Json::object({{"version", version}, {"files", files}}).dump() + "\n")) {
    throw Stop{"The folder " + os::utf8(dir) + " could not be written: " + os::errorText()};
  }
  double done = 0;
  std::vector<wstring> written;
  for (const archive::Entry& e : z.entries()) {
    if (e.name.ends_with("/")) continue;
    string data;
    if (!z.extract(e, data, kLargest, error)) throw Stop{"This installer is damaged: " + error + " Download it again."};
    const wstring to = os::fullPath(os::join(dir, os::wide(e.name)));
    if (!os::makeFolders(os::parent(to)) || !os::writeCopy(to, data)) {
      throw Stop{os::utf8(to) + " could not be written: " + os::errorText()};
    }
    written.push_back(to);
    done += e.size;
    tell(10 + static_cast<int>(done * 60 / std::max(1., all)), "Unpacking");
  }
  // A power cut after the old version is gone must not find half of the new one.
  if (!os::toDisk(written)) throw Stop{"The new version could not be written to the disk: " + os::errorText()};
}

// It loads, Windows' protections are in force, and every file is the one it was built with.
void check(const wstring& dir) {
  const process::Result r = process::run({os::join(dir, kProgram), L"--check"}, 60000);
  if (r.ok()) return;
  throw Stop{"The new version did not pass its own check on this PC, so nothing was changed." +
             (r.error.empty() ? r.output.empty() ? "" : " " + app::trim(r.output) : " " + r.error)};
}

// Is this running where windows can be seen? Over SSH or in a service nothing can draw, which says nothing about a
// version.
bool onScreen() {
  USEROBJECTFLAGS flags{};
  DWORD size = 0;
  return GetUserObjectInformationW(GetProcessWindowStation(), UOI_FLAGS, &flags, sizeof flags, &size)
      && (flags.dwFlags & WSF_VISIBLE);
}

// Starts the app and waits for its first picture; not to be seen, it ends by itself after it. False: it ended or
// never drew one.
bool comesUp(const wstring& dir, bool seen, int patience, os::Handle& process) {
  const wstring name = L"SuperUltraStarted-" + os::wide(os::newId());
  const os::Handle started(CreateEventW(nullptr, TRUE, FALSE, (L"Local\\" + name).c_str()));
  if (!started) return false;
  wstring line = process::quote({os::join(dir, kProgram), seen ? kStartedOption : kTrialOption, name});
  STARTUPINFOW s{sizeof s};
  PROCESS_INFORMATION made{};
  if (!CreateProcessW(os::join(dir, kProgram).c_str(), line.data(), nullptr, nullptr, FALSE, 0, nullptr, dir.c_str(),
      &s, &made))
    return false;
  CloseHandle(made.hThread);
  AllowSetForegroundWindow(made.dwProcessId);
  process.reset(made.hProcess);
  const HANDLE either[] = {started.get(), process.get()};
  if (WaitForMultipleObjects(2, either, FALSE, patience) != WAIT_OBJECT_0) return false;
  return seen || WaitForSingleObject(process.get(), patience) == WAIT_OBJECT_0;
}

// ---- shortcuts and Windows' list of apps

wstring shortcut(const Places& p, const wstring& folder) { return os::join(folder, os::wide(p.name) + L".lnk"); }

bool makeShortcut(const wstring& file, const wstring& program) {
  ComPtr<IShellLinkW> s;
  ComPtr<IPropertyStore> store;
  ComPtr<IPersistFile> f;
  if (FAILED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&s)))) return false;
  // One that is there keeps the icon that a skin gave it (host/shortcut.h).
  if (SUCCEEDED(s.As(&f)) && os::isFile(file)) f->Load(file.c_str(), STGM_READWRITE);
  s->SetPath(program.c_str());
  s->SetWorkingDirectory(os::parent(program).c_str());
  s->SetDescription(L"Fast, private AI on your own PC");
  if (SUCCEEDED(s.As(&store))) {  // the same name as the app gives itself, so its window belongs to this icon
    const PROPERTYKEY id{{0x9F4C2855, 0x9F79, 0x4B39, {0xA8, 0xD0, 0xE1, 0xD4, 0x2D, 0xE1, 0xD5, 0xF3}}, 5};
    wchar_t name[] = L"com.kingjones.superultra.native";
    PROPVARIANT v{};
    v.vt = VT_LPWSTR;
    v.pwszVal = name;
    store->SetValue(id, v);
    store->Commit();
  }
  if (!f || FAILED(f->Save(file.c_str(), TRUE))) return false;
  // Windows keeps the pictures of programs it has seen, also when a new version brings another one.
  SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW, program.c_str(), nullptr);
  SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSHNOWAIT, file.c_str(), nullptr);
  return true;
}

void put(HKEY key, const wchar_t* name, const wstring& value) {
  RegSetValueExW(key, name, 0, REG_SZ, reinterpret_cast<const BYTE *>(value.c_str()),
      static_cast<DWORD>((value.size() + 1) * sizeof (wchar_t)));
}
void put(HKEY key, const wchar_t* name, DWORD value) {
  RegSetValueExW(key, name, 0, REG_DWORD, reinterpret_cast<const BYTE*>(&value), sizeof value);
}

void enlist(const Places& p, const string& version) {
  HKEY key = nullptr;
  if (RegCreateKeyExW(HKEY_CURRENT_USER, p.registry.c_str(), 0, nullptr, 0, KEY_WRITE, nullptr, &key,
      nullptr) != ERROR_SUCCESS)
    return;
  const wstring remover = process::quote({os::join(p.program, kRemover)});
  long long size = 0;
  for (const wstring& f : os::filesUnder(p.program)) size += std::max(0ll, os::fileSize(os::join(p.program, f)));
  put(key, L"DisplayName", os::wide(p.name));
  put(key, L"DisplayVersion", os::wide(version));
  put(key, L"DisplayIcon", os::join(p.program, kProgram));
  put(key, L"Publisher", L"King Jones");
  put(key, L"InstallLocation", p.program);
  put(key, L"UninstallString", remover);
  put(key, L"QuietUninstallString", remover + L" /S");
  put(key, L"EstimatedSize", static_cast<DWORD>(size / 1024));
  put(key, L"NoModify", 1);
  put(key, L"NoRepair", 1);
  RegCloseKey(key);
}

// The app's autostart shortcuts start the app itself, older ones a script from its data folder. Others stay.
void removeAutostart(const Places& p) {
  for (const os::Entry& e : os::list(p.startup)) {
    if (!os::sameText(os::fileName(e.name).substr(e.name.size() > 4 ? e.name.size() - 4 : 0), L".lnk")) continue;
    const wstring file = os::join(p.startup, e.name);
    ComPtr<IShellLinkW> s;
    ComPtr<IPersistFile> f;
    wchar_t arguments[4096] = L"", target[4096] = L"";
    if (FAILED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&s))) || FAILED(s.As(&f)))
      continue;
    if (FAILED(f->Load(file.c_str(), STGM_READ)) || FAILED(s->GetArguments(arguments, ARRAYSIZE(arguments)))) continue;
    s->GetPath(target, ARRAYSIZE(target), nullptr, SLGP_RAWPATH);
    if (os::sameText(target, os::join(p.program, kProgram))
        || app::lower(os::utf8(arguments)).find(app::lower(os::utf8(p.data + L"\\"))) != string::npos)
      os::removeFile(file);
  }
}

// Only one installation at a time.
class Turn {
 public:
  // A file that nobody else can open meanwhile. Windows closes and deletes it even if this process dies.
  explicit Turn(const Places& p) {
    os::makeFolders(os::parent(p.program));
    h_ = os::Handle(CreateFileW(beside(p, L".lock").c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS,
        FILE_ATTRIBUTE_NORMAL | FILE_FLAG_DELETE_ON_CLOSE, nullptr));
    if (h_) return;
    if (GetLastError() == ERROR_SHARING_VIOLATION) throw Stop{"Another installation of Super Ultra is running."};
    throw Stop{"The folder " + os::utf8(os::parent(p.program)) + " cannot be written: " + os::errorText()};
  }

 private:
  os::Handle h_;
};

void plainFolder(const wstring& dir) {
  if (os::info(dir).link) throw Stop{os::utf8(dir) + " is a link to another place, so nothing was installed there."};
}

void doInstall(const Places& p, string_view zip, const string& version, const Wish& wish, const Tell& tell) {
  const Turn turn(p);
  const wstring fresh = beside(p, L".new"), old = beside(p, L".old");
  for (const wstring& dir : {p.program, fresh, old}) plainFolder(dir);

  // An installation that was cut off between the two renames left only the old version, under its other name.
  if (!os::isFolder(p.program) && os::isFile(os::join(old, kProgram))) rename(old, p.program);
  const string before = installed(p);
  if (wish.forwards && !before.empty() && updates::compare(version, before).value_or(1) < 0) {
    throw Stop{"Version " + before + " is already installed, which is newer than " + version + "."};
  }

  tell(5, "Getting ready");
  for (const wstring& dir : {old, fresh}) {
    removeInstalled(dir);
    if (os::isFolder(dir)) throw Stop{"The folder " + os::utf8(dir)
        + " is in the way. Look at what is in it, then delete it."};
  }
  try {
    unpack(fresh, zip, version, tell);
    tell(72, "Checking the new version");
    check(fresh);
    tell(80, "Closing Super Ultra");
    closeApp(p.program, wish.patience);
  } catch (const Stop&) {
    removeInstalled(fresh);
    throw;
  }

  tell(86, "Switching to the new version");
  const bool had = os::isFolder(p.program);
  if (had && !rename(p.program, old)) {
    const string why = os::errorText();
    removeInstalled(fresh);
    throw Stop{"The installed version could not be replaced: " + why + " A program may still use its folder."};
  }
  if (!rename(fresh, p.program)) {
    const string why = os::errorText();
    if (had) rename(old, p.program);
    removeInstalled(fresh);
    throw Stop{"The new version could not be put in place: " + why};
  }

  const bool tried = wish.reopen || (had && onScreen());
  if (tried) tell(92, wish.reopen ? "Starting Super Ultra" : "Trying the new version");
  os::Handle process;
  if (tried && !comesUp(p.program, wish.reopen, wish.patience, process)) {
    TerminateProcess(process.get(), 1);  // the one started a moment ago
    WaitForSingleObject(process.get(), 5000);
    rename(p.program, fresh);
    if (had && rename(old, p.program)) {
      os::writeFile(os::join(p.data, L"update-failed.json"), Json::object({{"version", version}}).dump() + "\n");
      if (wish.reopen) comesUp(p.program, true, wish.patience, process);
    }
    removeInstalled(fresh);
    throw Stop{"Version " + version + " did not start on this PC."
        + (had ? " The version from before is back." : "")};
  }

  const wstring program = os::join(p.program, kProgram);
  makeShortcut(shortcut(p, p.startMenu), program);
  // On the desktop only the first time: whoever deleted it does not want it back.
  if (!had) makeShortcut(shortcut(p, p.desktop), program);
  enlist(p, version);
  os::removeFile(os::join(p.data, L"update-failed.json"));
  removeInstalled(old);
  if (os::isFolder(old)) {
    carryOver(old, p.program);
    os::removeTree(old);
  }
  tell(100, "Done");
}

void doRemove(const Places& p, bool data, int patience, const Tell& tell) {
  const Turn turn(p);
  plainFolder(p.program);
  tell(10, "Closing Super Ultra");
  closeApp(p.program, patience);
  tell(40, "Removing the program");
  bool all = patiently([&] { return removeInstalled(p.program); });
  removeInstalled(beside(p, L".old"));
  removeInstalled(beside(p, L".new"));
  removeAutostart(p);
  os::removeFile(shortcut(p, p.startMenu));
  os::removeFile(shortcut(p, p.desktop));
  sandbox::forget();
  contain::forget();
  if (data) {
    tell(70, "Removing the settings");
    all = os::removeTree(p.data) && all;
  }
  if (!all) throw Stop{"Some files are still in use. Restart the PC, then remove Super Ultra again."};
  RegDeleteTreeW(HKEY_CURRENT_USER, p.registry.c_str());
  tell(100, "Done");
}

Outcome guarded(const std::function<void()>& act) {
  const HRESULT com = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
  Outcome out;
  try {
    act();
    out.ok = true;
  } catch (const Stop& s) {
    out.error = s.why;
  } catch (const std::exception& e) {
    out.error = e.what();
  }
  if (SUCCEEDED(com)) CoUninitialize();
  return out;
}

}  // namespace

Places places() {
  Places p;
  p.program = os::join(os::folder(FOLDERID_UserProgramFiles), L"Super Ultra Native");
  p.data = os::join(os::folder(FOLDERID_RoamingAppData), L"Super Ultra Native");
  p.startMenu = os::folder(FOLDERID_Programs);
  p.desktop = os::folder(FOLDERID_Desktop);
  p.startup = os::folder(FOLDERID_Startup);
  p.registry = L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\com.kingjones.superultra.native";
  return p;
}

string installed(const Places& p) {
  return os::isFile(os::join(p.program, kProgram)) ? listOf(p.program)["version"].string() : string();
}

Outcome install(const Places& p, string_view zip, const string& version, const Wish& wish, const Tell& tell) {
  return guarded([&] { doInstall(p, zip, version, wish, tell); });
}
Outcome remove(const Places& p, bool data, int patience, const Tell& tell) {
  return guarded([&] { doRemove(p, data, patience, tell); });
}

}  // namespace setup
