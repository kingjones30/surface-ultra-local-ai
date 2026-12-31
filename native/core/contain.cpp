#include "contain.h"

#include <aclapi.h>
#include <sddl.h>

#include <map>
#include <memory>
#include <mutex>
#include <thread>

#include "container.h"
#include "programs.h"
#include "trust.h"

using std::string;
using std::wstring;

namespace contain {

bool signedByGitHub(const wstring& exe, string& error) {
  const trust::Signature got = trust::signatureOf(exe);
  if (got.state == trust::Signature::valid && got.publisher == "GitHub, Inc.") return true;
  error = got.state == trust::Signature::valid
      ? "The Copilot program is signed by " + got.publisher + " and not by GitHub, so it was not started."
      : "The Copilot program has no valid signature of GitHub, so it was not started. Install it again from Essentials.";
  return false;
}

namespace {

constexpr container::Kind kKind = {L"SuperUltra.Agent", L"Super Ultra agent",
    L"Runs Copilot's program for Super Ultra"};
constexpr size_t kMemory = size_t{4} << 30;
constexpr DWORD kReadyMs = 15000;
// It compiles its JavaScript while it runs, loads parts it unpacks into its own folder, and ends at once without
// Windows' drawing calls, so of kOwnCode it gets the rest.
constexpr DWORD64 kForeignCode =
    PROCESS_CREATION_MITIGATION_POLICY_EXTENSION_POINT_DISABLE_ALWAYS_ON | PROCESS_CREATION_MITIGATION_POLICY_FONT_DISABLE_ALWAYS_ON |
    PROCESS_CREATION_MITIGATION_POLICY_IMAGE_LOAD_NO_REMOTE_ALWAYS_ON | PROCESS_CREATION_MITIGATION_POLICY_IMAGE_LOAD_PREFER_SYSTEM32_ALWAYS_ON |
    PROCESS_CREATION_MITIGATION_POLICY_HEAP_TERMINATE_ALWAYS_ON | PROCESS_CREATION_MITIGATION_POLICY_BOTTOM_UP_ASLR_ALWAYS_ON |
    PROCESS_CREATION_MITIGATION_POLICY_HIGH_ENTROPY_ASLR_ALWAYS_ON;

[[noreturn]] void fail(DWORD why = GetLastError()) { throw os::Failure("Copilot could not start: "
    + os::errorText(why)); }

// A folder with exactly these rights, whatever its parent has. The container's own sign may be on two of them: Windows
// lets a contained program in only where both the container and the sign-in it runs under have the right.
void makeFolder(const wstring& path, const wstring& containerMay) {
  const wstring text = L"D:P(A;OICI;FA;;;" + container::ownSid() + L")(A;OICI;FA;;;SY)(A;OICI;" + containerMay
      + L";;;" +
                       container::signInSid() + L")(A;OICI;" + containerMay + L";;;" + container::sidOf(kKind) + L")";
  if (!os::makeFolders(path)) fail();
  if (os::info(path).link) throw os::Failure("Copilot could not start: its folder is a link to another one.");
  PSECURITY_DESCRIPTOR access = nullptr;
  if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(text.c_str(), SDDL_REVISION_1, &access, nullptr)) fail();
  const std::unique_ptr<void, decltype(&LocalFree)> freed(access, LocalFree);
  BOOL present = FALSE, byDefault = FALSE;
  PACL list = nullptr;
  if (!GetSecurityDescriptorDacl(access, &present, &list, &byDefault)) fail();
  wstring name = path;
  const DWORD why = SetNamedSecurityInfoW(name.data(), SE_FILE_OBJECT,
      DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, nullptr, nullptr, list, nullptr);
  if (why != ERROR_SUCCESS) fail(why);
}

// The program asks Windows for the real path of its folder, and gets no answer about the folders above: they are closed
// to it. The root of a drive has none above. The letter lasts until the last run in this folder has ended; one that a
// crash left behind is used again.
class Place {
 public:
  explicit Place(const wstring& folder) : folder_(folder), target_(L"\\??\\" + folder) {
    std::lock_guard lock(m_);
    One& one = all_[folder_];
    if (one.runs == 0) {
      for (const os::Entry& left : os::list(folder_))
        if (left.name.starts_with(L"run-")) os::removeTree(os::join(folder_, left.name));
      one.drive = letter();
    }
    drive_ = one.drive;
    one.runs++;
    name_ = L"run-" + os::wide(os::newId().substr(0, 8));
  }
  // Nothing a run wrote is there for the next one: neither here nor in the folder Windows gives the container.
  ~Place() {
    std::lock_guard lock(m_);
    os::removeTree(run());
    One& one = all_[folder_];
    if (--one.runs) return;
    DefineDosDeviceW(kHow | DDD_REMOVE_DEFINITION | DDD_EXACT_MATCH_ON_REMOVE, one.drive.c_str(), target_.c_str());
    all_.erase(folder_);
    if (all_.empty()) forget();
  }
  Place(const Place&) = delete;
  Place& operator=(const Place&) = delete;
  wstring run() const { return os::join(folder_, name_); }
  wstring inside(const wstring& path) const { return drive_ + L"\\" + path; }
  wstring runInside() const { return inside(name_); }

 private:
  struct One {
    int runs = 0;
    wstring drive;
  };
  wstring letter() const {
    wchar_t name[] = L"Z:";
    for (; name[0] >= L'E'; name[0]--) {
      wchar_t to[2 * MAX_PATH]{};
      const bool taken = QueryDosDeviceW(name, to, 2 * MAX_PATH) != 0;
      if (taken ? os::sameText(to, target_) : DefineDosDeviceW(kHow, name, target_.c_str()) != FALSE) return name;
    }
    throw os::Failure("Copilot could not start: no drive letter is free.");
  }
  static constexpr DWORD kHow = DDD_RAW_TARGET_PATH | DDD_NO_BROADCAST_SYSTEM;
  static inline std::mutex m_;
  static inline std::map<wstring, One> all_;
  wstring folder_, target_, name_, drive_;
};

// The user could be talked into nothing here: this copy is what was checked, and until the end nobody can change it.
os::Handle checkedCopy(const Request& request, const wstring& copy) {
  static std::mutex one;
  std::lock_guard lock(one);
  if (os::fileSize(copy) != os::fileSize(request.program) || os::changed(copy) != os::changed(request.program)) {
    if (!CopyFileW(request.program.c_str(), copy.c_str(), FALSE)) fail();
  }
  os::Handle held(CreateFileW(copy.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr));
  if (!held) fail();
  string error;
  if (!(request.trusted ? request.trusted(copy, error) : signedByGitHub(copy, error))) throw os::Failure(error);
  return held;
}

template <class Text>
Text filled(Text text, const Text& name, const Text& value) {
  for (size_t at = 0; (at = text.find(name, at)) != Text::npos; at += value.size()) text.replace(at, name.size(),
      value);
  return text;
}

// The number of the port the bridge listens on: its first and only line.
string portOf(HANDLE output, HANDLE process) {
  string line;
  for (const ULONGLONG until = GetTickCount64() + kReadyMs; GetTickCount64() < until;) {
    DWORD ready = 0, n = 0;
    char c = 0;
    if (!PeekNamedPipe(output, nullptr, 0, nullptr, &ready, nullptr)) break;
    if (!ready) WaitForSingleObject(process, 10);
    else if (!ReadFile(output, &c, 1, &n, nullptr) || !n || c == '\n') break;
    else line += c;
  }
  return line;
}

void runIn(Request& request, Outcome& out) {
  const wstring own = os::join(request.folder, L"program");
  makeFolder(request.folder, L"0x1200a9");  // read and start
  makeFolder(own, L"0x1200a9");
  const Place place(request.folder);
  makeFolder(place.run(), L"0x1301bf");  // and change
  const os::Handle held = checkedCopy(request, os::join(own, L"copilot.exe"));

  const os::Cancel ended = request.allowed.ended;
  egress::WayOut wayOut(container::sidOf(kKind), std::move(request.allowed));
  const os::Handle limits = container::job(2, kMemory);
  container::Pipe nothing = container::pipe(true), port = container::pipe(false), said = container::pipe(false);
  if (!limits || !nothing.read || !port.read || !said.read) fail();
  nothing.write.reset();

  container::Program program;
  program.job = limits.get();
  program.input = nothing.read.get();
  program.exe = os::programFile();
  program.commandLine = process::quote({program.exe, L"--bridge", wayOut.pipe()});
  program.folder = os::systemRoot();
  program.environment = container::forWindows();
  program.output = port.write.get();
  program.defaults = true;  // Windows' network does not start without them
  DWORD id = 0;
  const os::Handle bridge = container::start(kKind, program, &id);
  if (!bridge) fail();
  wayOut.only(id);
  port.write.reset();
  const string address = "127.0.0.1:" + portOf(port.read.get(), bridge.get());
  if (address.ends_with(':')) throw os::Failure("Copilot could not start: its way out did not open.");

  const wstring run = place.runInside();
  std::map<wstring, wstring> vars = container::forWindows();
  for (const wchar_t* name : {L"LOCALAPPDATA", L"APPDATA", L"USERPROFILE", L"HOME", L"TEMP", L"TMP", L"COPILOT_HOME",
                              L"COPILOT_CACHE_HOME"})
    vars[name] = run;
  vars[L"HOMEDRIVE"] = run.substr(0, 2);
  vars[L"HOMEPATH"] = run.substr(2);
  vars[L"HTTPS_PROXY"] = vars[L"HTTP_PROXY"] = L"http://" + os::wide(address);
  vars[L"NO_PROXY"] = L"127.0.0.1,localhost";
  vars[L"COPILOT_AUTO_UPDATE"] = L"false";
  vars[L"COPILOT_ALLOW_PROCESS_SPAWN"] = L"0";
  for (const auto& [name, value] : request.env)
    vars[name] = filled<wstring>(filled<wstring>(value, L"{run}", run), L"{bridge}", os::wide(address));
  for (const auto& [name, text] : request.files)
    if (!os::writeFile(os::join(place.run(), name), filled<string>(text, "{bridge}", address))) fail();

  program.exe = place.inside(L"program\\copilot.exe");
  request.args.insert(request.args.begin(), program.exe);
  program.commandLine = process::quote(request.args);
  program.folder = run;
  program.environment = vars;
  program.output = said.write.get();
  program.policy = kForeignCode;
  const os::Handle process = container::start(kKind, program);
  if (!process) fail();
  out.started = true;
  said.write.reset();
  std::thread reader([&] {
    std::vector<char> piece(1 << 16);
    for (DWORD n = 0; ReadFile(said.read.get(), piece.data(), static_cast<DWORD>(piece.size()), &n, nullptr) && n;)
      out.output.append(piece.data(), std::min<size_t>(n, request.mostOutput - out.output.size()));
  });
  const ULONGLONG until = request.timeoutMs ? GetTickCount64() + request.timeoutMs : ULLONG_MAX;
  while (WaitForSingleObject(process.get(), 50) == WAIT_TIMEOUT) {
    out.cancelled = request.cancel.wanted();
    out.timedOut = !out.cancelled && GetTickCount64() > until;
    if (out.cancelled || out.timedOut) break;
  }
  ended.now();
  DWORD code = 1;
  GetExitCodeProcess(process.get(), &code);
  if (code != STILL_ACTIVE) out.code = static_cast<int>(code);
  TerminateJobObject(limits.get(), 1);
  reader.join();
  // Windows frees the files and the drive only when both programs are gone.
  WaitForSingleObject(process.get(), 5000);
  WaitForSingleObject(bridge.get(), 5000);
}

}  // namespace

Outcome run(Request request) {
  Outcome out;
  request.folder = os::fullPath(request.folder);
  try {
    runIn(request, out);
  } catch (const os::Failure& e) {
    out.error = e.what();
  }
  return out;
}

string unavailable() {
  return container::sidOf(kKind).empty()
      ? "This Windows cannot run Copilot in a container of its own (" + os::errorText()
          + "), and without one it is not "
        "started. Choose another way to repair."
      : string();
}

void forget() { container::forget(kKind); }

}  // namespace contain
