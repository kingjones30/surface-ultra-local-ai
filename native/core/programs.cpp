#include "programs.h"

#include <winsock2.h>
#include <windows.h>
#include <iphlpapi.h>
#include <shellapi.h>
#include <shlobj.h>

#include <algorithm>
#include <mutex>

#include "logic.h"

using std::string;
using std::wstring;

namespace process {

wstring tool(std::wstring_view name) {
  const wstring root = os::systemRoot();
  const wstring system = root + L"\\System32\\";
  if (name == L"powershell") return system + L"WindowsPowerShell\\v1.0\\powershell.exe";
  if (name == L"explorer") return root + L"\\explorer.exe";
  if (name == L"winget") return os::folder(FOLDERID_LocalAppData) + L"\\Microsoft\\WindowsApps\\winget.exe";
  return system + wstring(name) + L".exe";
}

wstring findOnPath(std::wstring_view name) {
  for (const wchar_t c : name) {
    if (!iswalnum(c) && c != L'_' && c != L'-') return {};
  }
  const wstring list = os::env(L"PATH");
  for (size_t from = 0; from <= list.size();) {
    const size_t end = std::min(list.find(L';', from), list.size());
    wstring dir = list.substr(from, end - from);
    from = end + 1;
    std::erase(dir, L'"');
    const bool drive = dir.size() > 2 && iswalpha(dir[0]) && dir[1] == L':' && (dir[2] == L'\\' || dir[2] == L'/');
    if (!drive) continue;
    for (const wchar_t* ext : {L".com", L".exe"}) {
      const wstring full = os::join(dir, wstring(name) + ext);
      if (os::isFile(full)) return full;
    }
  }
  return {};
}

bool secretName(std::string_view name) {
  static const std::vector<string> words = {"TOKEN",      "SECRET",      "PASSWORD",   "PASSWD",     "PWDKEY",
                                            "PWD_KEY",    "APIKEY",      "API_KEY",    "ACCESSKEY",  "ACCESS_KEY",
                                            "PRIVATEKEY", "PRIVATE_KEY", "CREDENTIAL", "CREDENTIALS", "AUTH",
                                            "PAT",        "COOKIE",      "SESSIONKEY", "SESSION_KEY", "BEARER"};
  string s = "_";
  for (const unsigned char c : name) s += isalnum(c) ? static_cast<char>(toupper(c)) : '_';
  if (s.ends_with("KEY")) return true;  // OPENAI_KEY, but also MYKEY
  s += '_';
  return std::any_of(words.begin(), words.end(), [&](const string& w) { return s.find("_" + w + "_") != string::npos;
      });
}

wstring quote(const std::vector<wstring>& command) {
  wstring out;
  for (const wstring& arg : command) {
    if (!out.empty()) out += L' ';
    if (!arg.empty() && arg.find_first_of(L" \t\n\v\"") == wstring::npos) {
      out += arg;
      continue;
    }
    out += L'"';
    size_t slashes = 0;
    for (const wchar_t c : arg) {
      if (c == L'\\') {
        slashes++;
        continue;
      }
      out.append(c == L'"' ? slashes * 2 + 1 : slashes, L'\\');
      slashes = 0;
      out += c;
    }
    out.append(slashes * 2, L'\\');
    out += L'"';
  }
  return out;
}

namespace {

wstring environment(const Options& options) {
  struct NoCase {
    bool operator()(const wstring& a, const wstring& b) const { return _wcsicmp(a.c_str(), b.c_str()) < 0; }
  };
  std::map<wstring, wstring, NoCase> all;
  wchar_t* block = GetEnvironmentStringsW();
  for (const wchar_t* at = block; *at; at += wcslen(at) + 1) {
    const std::wstring_view entry = at;
    const size_t cut = entry.find(L'=', 1);
    if (cut == std::wstring_view::npos) continue;
    const wstring name(entry.substr(0, cut));
    const bool kept = std::any_of(options.keep.begin(), options.keep.end(), [&](const wstring& k) {
      return os::sameText(k, name);
    });
    if (kept || !secretName(os::utf8(name))) all[name] = entry.substr(cut + 1);
  }
  FreeEnvironmentStringsW(block);
  for (const auto& [name, value] : options.set) all[name] = value;
  wstring out;
  for (const auto& [name, value] : all) out += name + L'=' + value + L'\0';
  return out + L'\0';
}

// Cuts text into lines as it arrives, and keeps the last piece until its end is there.
struct Lines {
  const std::function<void(std::string_view)>& tell;
  string rest;
  void add(std::string_view text) {
    rest += text;
    size_t from = 0;
    for (size_t end; (end = rest.find('\n', from)) != string::npos; from = end + 1) say(from, end);
    rest.erase(0, from);
    if (rest.size() > (1 << 16)) finish();
  }
  void finish() {
    say(0, rest.size());
    rest.clear();
  }
  void say(size_t from, size_t end) const {
    if (end > from && rest[end - 1] == '\r') end--;
    if (end > from) tell(std::string_view(rest).substr(from, end - from));
  }
};

struct Attributes {
  std::vector<char> memory;
  LPPROC_THREAD_ATTRIBUTE_LIST list = nullptr;
  explicit Attributes(DWORD count) {
    SIZE_T size = 0;
    InitializeProcThreadAttributeList(nullptr, count, 0, &size);
    memory.resize(size);
    list = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(memory.data());
    InitializeProcThreadAttributeList(list, count, 0, &size);
  }
  ~Attributes() { DeleteProcThreadAttributeList(list); }
  void set(DWORD_PTR what, void* value, SIZE_T size) {
    UpdateProcThreadAttribute(list, 0, what, value, size, nullptr, nullptr);
  }
};

bool makePipe(os::Handle& read, os::Handle& write, bool childReads) {
  SECURITY_ATTRIBUTES inherit{sizeof inherit, nullptr, TRUE};
  HANDLE r = nullptr, w = nullptr;
  if (!CreatePipe(&r, &w, &inherit, 0)) return false;
  read.reset(r);
  write.reset(w);
  return SetHandleInformation(childReads ? w : r, HANDLE_FLAG_INHERIT, 0);
}

}  // namespace

Result run(const std::vector<wstring>& command, int timeoutMs, const Options& options) {
  Result out;
  os::Handle outRead, outWrite, inRead, inWrite;
  if (!makePipe(outRead, outWrite, false) || !makePipe(inRead, inWrite, true)) {
    out.error = os::errorText();
    return out;
  }
  SECURITY_ATTRIBUTES inherit{sizeof inherit, nullptr, TRUE};
  const os::Handle nothing(CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &inherit,
      OPEN_EXISTING, 0, nullptr));

  // The job exists before the program runs its first instruction, so nothing it starts can escape it.
  os::Handle job(CreateJobObjectW(nullptr, nullptr));
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  if (!options.leaveChildren) limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  SetInformationJobObject(job.get(), JobObjectExtendedLimitInformation, &limits, sizeof limits);

  HANDLE handles[] = {inRead.get(), outWrite.get(), nothing.get()};
  HANDLE jobs[] = {job.get()};
  const wstring variables = environment(options), dir = options.dir.empty() ? os::parent(os::programFile())
      : options.dir;
  const DWORD flags = EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | (options.window ? 0
      : CREATE_NO_WINDOW);
  PROCESS_INFORMATION made{};
  const auto start = [&](bool inJob) {
    Attributes attributes(2);
    attributes.set(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles, sizeof handles);
    if (inJob) attributes.set(PROC_THREAD_ATTRIBUTE_JOB_LIST, jobs, sizeof jobs);
    STARTUPINFOEXW info{};
    info.StartupInfo.cb = sizeof info;
    info.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    info.StartupInfo.hStdInput = inRead.get();
    info.StartupInfo.hStdOutput = outWrite.get();
    info.StartupInfo.hStdError = options.raw ? nothing.get() : outWrite.get();
    info.lpAttributeList = attributes.list;
    wstring line = quote(command), block = variables;
    // The program is named by itself and not only in the command line, so a blank in its path cannot be misread.
    return CreateProcessW(command[0].c_str(), line.data(), nullptr, nullptr, TRUE, flags, block.data(), dir.c_str(),
                          &info.StartupInfo, &made) != FALSE;
  };
  // Windows keeps all running programs of one Store package in a job of its own. While somebody else's winget runs, a
  // second one can therefore not start inside our job. It then starts without, and is ended by its process tree.
  const bool store = app::lower(os::utf8(command[0])).find("\\microsoft\\windowsapps\\") != string::npos;
  bool inJob = start(true);
  if (!inJob && !(store && GetLastError() == ERROR_ACCESS_DENIED && start(false))) {
    out.error = os::errorText();
    return out;
  }
  const os::Handle thread(made.hThread), child(made.hProcess);
  out.started = true;
  inRead.reset();
  outWrite.reset();
  if (!options.input.empty()) {
    DWORD n = 0;
    WriteFile(inWrite.get(), options.input.data(), static_cast<DWORD>(options.input.size()), &n, nullptr);
  }
  inWrite.reset();

  Lines lines{options.line, {}};
  const ULONGLONG began = GetTickCount64();
  ULONGLONG ended = 0, asked = 0;
  for (;;) {
    DWORD have = 0;
    if (!PeekNamedPipe(outRead.get(), nullptr, 0, nullptr, &have, nullptr)) break;  // everyone closed the other end
    if (have) {
      char block[8192];
      DWORD n = 0;
      if (!ReadFile(outRead.get(), block, std::min(have, static_cast<DWORD>(sizeof block)), &n, nullptr)) break;
      const std::string_view text(block, n);
      if (options.text) options.text(text);
      if (options.line) lines.add(text);
      if (out.output.size() < (8u << 20)) out.output += text;
      continue;
    }
    if (!asked && options.stop && options.stop()) asked = GetTickCount64();
    if (options.cancel.wanted() || (asked && GetTickCount64() - asked > static_cast<ULONGLONG>(options.patienceMs))) {
      out.cancelled = true;
      break;
    }
    if (timeoutMs && GetTickCount64() - began > static_cast<ULONGLONG>(timeoutMs)) {
      out.timedOut = true;
      break;
    }
    // A server it started keeps the pipe open, so the end of the program itself counts, after a moment for its last
    // words.
    if (WaitForSingleObject(child.get(), ended ? 0 : 30) == WAIT_OBJECT_0) {
      if (!ended) ended = GetTickCount64();
      if (GetTickCount64() - ended > (options.leaveChildren ? 700u : 200u)) break;
      if (ended) Sleep(10);
    }
  }
  if (options.line) lines.finish();
  if (out.cancelled || out.timedOut) {
    if (inJob) TerminateJobObject(job.get(), 1);
    else run({tool(L"taskkill"), L"/PID", std::to_wstring(made.dwProcessId), L"/T", L"/F"}, 10000);
  }
  WaitForSingleObject(child.get(), 5000);
  DWORD code = 1;
  GetExitCodeProcess(child.get(), &code);
  out.code = static_cast<int>(code);
  return out;
}

unsigned long listener(int port) {
  string table;
  ULONG size = 16 << 10;
  for (int i = 0; i < 4; i++) {
    table.resize(size);
    const DWORD r = GetExtendedTcpTable(table.data(), &size, FALSE, AF_INET, TCP_TABLE_OWNER_PID_LISTENER, 0);
    if (r == NO_ERROR) {
      const auto* rows = reinterpret_cast<const MIB_TCPTABLE_OWNER_PID*>(table.data());
      for (DWORD n = 0; n < rows->dwNumEntries; n++) {
        if (ntohs(static_cast<u_short>(rows->table[n].dwLocalPort)) == port) return rows->table[n].dwOwningPid;
      }
      return 0;
    }
    if (r != ERROR_INSUFFICIENT_BUFFER) return 0;
  }
  return 0;
}

bool openLink(const string& address, string& error) {
  // Windows would start a program for almost any text, so it only gets a web address that was read and put together
  // again, or the one page of its own settings that the Doctor points to.
  const wstring wide = os::wide(address == "windowsdefender://smartapp" ? address : app::safeHttpUrl(address));
  if (wide.empty()) {
    error = "That address is not allowed.";
    return false;
  }
  SHELLEXECUTEINFOW about{sizeof about};
  about.fMask = SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;  // this thread may end right afterwards
  about.lpFile = wide.c_str();
  about.nShow = SW_SHOWNORMAL;
  if (ShellExecuteExW(&about)) return true;
  error = os::errorText();
  return false;
}

bool open(const wstring& program, string& error) {
  STARTUPINFOW start{sizeof start};
  PROCESS_INFORMATION made{};
  wstring line = quote({program});
  wstring variables = environment({});
  if (!CreateProcessW(program.c_str(), line.data(), nullptr, nullptr, FALSE, CREATE_UNICODE_ENVIRONMENT,
      variables.data(), os::parent(program).c_str(), &start, &made)) {
    error = os::errorText();
    return false;
  }
  CloseHandle(made.hThread);
  CloseHandle(made.hProcess);
  return true;
}

// ---- what runs now

struct Tracked::State {
  std::mutex m;
  std::map<string, os::Cancel> jobs;
};

std::shared_ptr<Tracked::State> Tracked::make() { return std::make_shared<State>(); }

bool Tracked::begin(const string& key, const os::Cancel& cancel) {
  std::lock_guard lock(state_->m);
  return state_->jobs.emplace(key, cancel).second;
}
void Tracked::end(const string& key) {
  std::lock_guard lock(state_->m);
  state_->jobs.erase(key);
}
bool Tracked::running(const string& key) const {
  std::lock_guard lock(state_->m);
  return state_->jobs.count(key) != 0;
}
bool Tracked::stop(const string& key) {
  std::lock_guard lock(state_->m);
  const auto job = state_->jobs.find(key);
  if (job == state_->jobs.end()) return false;
  job->second.now();
  return true;
}
void Tracked::stopAll() {
  std::lock_guard lock(state_->m);
  for (const auto& job : state_->jobs) job.second.now();
}
bool Tracked::settle(int ms) const {
  for (const ULONGLONG until = GetTickCount64() + ms;; Sleep(20)) {
    {
      std::lock_guard lock(state_->m);
      if (state_->jobs.empty()) return true;
    }
    if (GetTickCount64() >= until) return false;
  }
}

}  // namespace process
