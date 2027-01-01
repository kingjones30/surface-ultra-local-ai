#include "container.h"

#include <aclapi.h>
#include <sddl.h>
#include <userenv.h>

#include <algorithm>
#include <memory>
#include <vector>

using std::wstring;

namespace container {

namespace {

using Sid = std::unique_ptr<void, decltype(&FreeSid)>;

Sid derive(const Kind& kind) {
  PSID sid = nullptr;
  const HRESULT got = DeriveAppContainerSidFromAppContainerName(kind.name, &sid);
  if (FAILED(got)) SetLastError(static_cast<DWORD>(got));
  return {FAILED(got) ? nullptr : sid, FreeSid};
}

void enroll(const Kind& kind) {
  PSID sid = nullptr;
  CreateAppContainerProfile(kind.name, kind.title, kind.what, nullptr, 0, &sid);
  if (sid) FreeSid(sid);
}

wstring textOf(PSID sid) {
  wchar_t* text = nullptr;
  if (!sid || !ConvertSidToStringSidW(sid, &text)) return {};
  const wstring out = text;
  LocalFree(text);
  return out;
}

os::Handle ownToken(DWORD access) {
  HANDLE own = nullptr;
  return os::Handle(OpenProcessToken(GetCurrentProcess(), access, &own) ? own : nullptr);
}

// This user's token without the user: what belongs to the user is closed for it, even if the container were not there.
os::Handle nobody() {
  const os::Handle own = ownToken(TOKEN_DUPLICATE | TOKEN_QUERY | TOKEN_ASSIGN_PRIMARY | TOKEN_ADJUST_DEFAULT);
  if (!own) return {};
  alignas(TOKEN_USER) BYTE user[256];
  BYTE admins[SECURITY_MAX_SID_SIZE];
  DWORD n = 0, size = sizeof admins;
  if (!GetTokenInformation(own.get(), TokenUser, user, sizeof user, &n)
      || !CreateWellKnownSid(WinBuiltinAdministratorsSid, nullptr, admins, &size))
    return {};
  SID_AND_ATTRIBUTES closed[] = {{reinterpret_cast<TOKEN_USER*>(user)->User.Sid, 0}, {admins, 0}};
  HANDLE made = nullptr;
  if (!CreateRestrictedToken(own.get(), DISABLE_MAX_PRIVILEGE, 2, closed, 0, nullptr, 0, nullptr, &made)) return {};
  os::Handle nobody(made);
  // What it creates would belong to the user alone, and it could not open it again: it belongs to this sign-in too.
  alignas(TOKEN_GROUPS) BYTE logon[256];
  alignas(TOKEN_DEFAULT_DACL) BYTE before[4096];
  if (!GetTokenInformation(own.get(), TokenLogonSid, logon, sizeof logon, &n)
      || !GetTokenInformation(own.get(), TokenDefaultDacl, before, sizeof before, &n))
    return {};
  EXPLICIT_ACCESSW all{GENERIC_ALL, GRANT_ACCESS, NO_INHERITANCE, {}};
  all.Trustee.TrusteeForm = TRUSTEE_IS_SID;
  all.Trustee.ptstrName = static_cast<LPWSTR>(reinterpret_cast<TOKEN_GROUPS*>(logon)->Groups[0].Sid);
  PACL list = nullptr;
  if (SetEntriesInAclW(1, &all, reinterpret_cast<TOKEN_DEFAULT_DACL*>(before)->DefaultDacl, &list) != ERROR_SUCCESS)
    return {};
  const std::unique_ptr<void, decltype(&LocalFree)> freeList(list, LocalFree);
  TOKEN_DEFAULT_DACL after{list};
  if (!SetTokenInformation(made, TokenDefaultDacl, &after, sizeof after)) return {};
  return nobody;
}

class Attributes {
 public:
  explicit Attributes(DWORD count) {
    SIZE_T size = 0;
    InitializeProcThreadAttributeList(nullptr, count, 0, &size);
    memory_.resize(size);
    list_ = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(memory_.data());
    if (!InitializeProcThreadAttributeList(list_, count, 0, &size)) list_ = nullptr;
  }
  ~Attributes() {
    if (list_) DeleteProcThreadAttributeList(list_);
  }
  Attributes(const Attributes&) = delete;
  Attributes& operator=(const Attributes&) = delete;
  bool set(DWORD_PTR what, void* value, size_t size) {
    return list_ && UpdateProcThreadAttribute(list_, 0, what, value, size, nullptr, nullptr);
  }
  LPPROC_THREAD_ATTRIBUTE_LIST list() const { return list_; }

 private:
  std::vector<char> memory_;
  LPPROC_THREAD_ATTRIBUTE_LIST list_ = nullptr;
};

}  // namespace

wstring sidOf(const Kind& kind) { return textOf(derive(kind).get()); }

void forget(const Kind& kind) { DeleteAppContainerProfile(kind.name); }

wstring ownSid() {
  const os::Handle own = ownToken(TOKEN_QUERY);
  alignas(TOKEN_USER) BYTE user[256];
  DWORD n = 0;
  if (!own || !GetTokenInformation(own.get(), TokenUser, user, sizeof user, &n)) return {};
  return textOf(reinterpret_cast<TOKEN_USER*>(user)->User.Sid);
}

wstring signInSid() {
  const os::Handle own = ownToken(TOKEN_QUERY);
  alignas(TOKEN_GROUPS) BYTE logon[256];
  DWORD n = 0;
  if (!own || !GetTokenInformation(own.get(), TokenLogonSid, logon, sizeof logon, &n)) return {};
  return textOf(reinterpret_cast<TOKEN_GROUPS*>(logon)->Groups[0].Sid);
}

std::map<wstring, wstring> forWindows() {
  const wstring root = os::systemRoot();
  std::map<wstring, wstring> out = {{L"SystemRoot", root}, {L"windir", root}, {L"SystemDrive", root.substr(0, 2)},
                                    {L"PATH", root + L"\\System32"}};
  for (const wchar_t* name : {L"LOCALAPPDATA", L"TEMP", L"TMP"}) out[name] = root;
  return out;
}

os::Handle job(DWORD programs, size_t memoryEach) {
  os::Handle j(CreateJobObjectW(nullptr, nullptr));
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS |
                                            JOB_OBJECT_LIMIT_PROCESS_MEMORY | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
  limits.BasicLimitInformation.ActiveProcessLimit = programs;
  limits.ProcessMemoryLimit = memoryEach;
  JOBOBJECT_BASIC_UI_RESTRICTIONS ui{JOB_OBJECT_UILIMIT_ALL};  // no clipboard, no desktops, no other windows
  if (!j || !SetInformationJobObject(j.get(), JobObjectExtendedLimitInformation, &limits, sizeof limits) ||
      !SetInformationJobObject(j.get(), JobObjectBasicUIRestrictions, &ui, sizeof ui))
    return {};
  return j;
}

os::Handle start(const Kind& kind, const Program& program, DWORD* id) {
  const Sid sid = derive(kind);
  if (!sid) return {};
  SECURITY_CAPABILITIES rights{sid.get(), nullptr, 0, 0};  // without a single permission
  HANDLE handles[] = {program.input, program.output}, jobs[] = {program.job};
  DWORD64 policy[2] = {program.policy, 0};
  DWORD noChildren = PROCESS_CREATION_CHILD_PROCESS_RESTRICTED;
  DWORD noDefaults = PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT;
  Attributes attributes(6);
  if (!attributes.set(PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, &rights, sizeof rights) ||
      !attributes.set(PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles, sizeof handles) ||
      !attributes.set(PROC_THREAD_ATTRIBUTE_JOB_LIST, jobs, sizeof jobs) ||
      !attributes.set(PROC_THREAD_ATTRIBUTE_MITIGATION_POLICY, policy, sizeof policy) ||
      !attributes.set(PROC_THREAD_ATTRIBUTE_CHILD_PROCESS_POLICY, &noChildren, sizeof noChildren) ||
      (!program.defaults &&
          !attributes.set(PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY, &noDefaults, sizeof noDefaults)))
    return {};
  STARTUPINFOEXW start{};
  start.StartupInfo.cb = sizeof start;
  start.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  start.StartupInfo.hStdInput = program.input;
  start.StartupInfo.hStdOutput = start.StartupInfo.hStdError = program.output;
  start.lpAttributeList = attributes.list();
  const os::Handle token = nobody();
  if (!token) return {};
  // Windows starts such a process only for a registered container. The first start on this PC registers it, and so does
  // one that finds it gone because another copy of the app was removed. Two programs that register at the same moment
  // disturb each other, so it is tried a few times.
  wstring environment, line;
  for (const auto& [name, value] : program.environment) environment += name + L'=' + value + L'\0';
  environment += L'\0';
  for (int tries = 0;; tries++) {
    PROCESS_INFORMATION made{};
    line = program.commandLine;
    // No console either (DETACHED_PROCESS): its helper program would be one more process in the job.
    if (CreateProcessAsUserW(token.get(), program.exe.c_str(), line.data(), nullptr, nullptr, TRUE,
            DETACHED_PROCESS | EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT, environment.data(),
            program.folder.c_str(), &start.StartupInfo, &made)) {
      CloseHandle(made.hThread);
      if (id) *id = made.dwProcessId;
      return os::Handle(made.hProcess);
    }
    const DWORD why = GetLastError();
    // ERROR_GEN_FAILURE: it was taken away while Windows was at it.
    const bool unregistered = why == ERROR_PATH_NOT_FOUND || why == ERROR_FILE_NOT_FOUND || why == ERROR_GEN_FAILURE;
    if (unregistered && tries < 10) {
      if (tries) Sleep(static_cast<DWORD>(10 * tries));
      enroll(kind);
      continue;
    }
    SetLastError(why);
    return {};
  }
}

Pipe pipe(bool programReads) {
  SECURITY_ATTRIBUTES inherit{sizeof inherit, nullptr, TRUE};
  HANDLE read = nullptr, write = nullptr;
  if (!CreatePipe(&read, &write, &inherit, 1 << 20)) return {};
  Pipe made{os::Handle(read), os::Handle(write)};
  SetHandleInformation(programReads ? write : read, HANDLE_FLAG_INHERIT, 0);
  return made;
}

bool sendAll(HANDLE to, std::string_view data) {
  while (!data.empty()) {
    DWORD n = 0;
    const DWORD piece = static_cast<DWORD>(std::min(data.size(), size_t{1} << 20));
    if (!WriteFile(to, data.data(), piece, &n, nullptr) || !n) return false;
    data.remove_prefix(n);
  }
  return true;
}

bool readAll(HANDLE from, std::string& out, size_t most) {
  std::vector<char> block(1 << 16);
  for (DWORD n = 0; ReadFile(from, block.data(), static_cast<DWORD>(block.size()), &n, nullptr) && n;) {
    if (out.size() + n > most) return false;
    out.append(block.data(), n);
  }
  return true;
}

}  // namespace container
