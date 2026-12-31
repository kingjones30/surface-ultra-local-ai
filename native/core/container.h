// Starts a program in an app container of Windows, with less than Windows gives by default: no permission, no user, no
// other program, no window of others. sandbox.h (this app's own reader) and contain.h (Copilot's program) use it.
#pragma once
#include <windows.h>

#include <map>
#include <string>
#include <string_view>

#include "os.h"

namespace container {

// A container, registered with Windows under its name. Its folders and pipes name it by its SID.
struct Kind {
  const wchar_t *name, *title, *what;
};
std::wstring sidOf(const Kind& kind);  // as text; empty: Windows has no containers
void forget(const Kind& kind);         // removes what Windows keeps for it

std::wstring ownSid();     // the user of this process
std::wstring signInSid();  // this sign-in to Windows. A contained program has lost its user and still has this one

std::map<std::wstring, std::wstring> forWindows();  // the least a program needs of the environment

// What is started in here ends with this handle.
os::Handle job(DWORD programs, size_t memoryEach);

// This app's own code can live without all of this. The last one closes the part of Windows' kernel that draws and
// manages windows (win32k).
constexpr DWORD64 kOwnCode =
    PROCESS_CREATION_MITIGATION_POLICY_EXTENSION_POINT_DISABLE_ALWAYS_ON | PROCESS_CREATION_MITIGATION_POLICY_PROHIBIT_DYNAMIC_CODE_ALWAYS_ON |
    PROCESS_CREATION_MITIGATION_POLICY_CONTROL_FLOW_GUARD_ALWAYS_ON | PROCESS_CREATION_MITIGATION_POLICY_FONT_DISABLE_ALWAYS_ON |
    PROCESS_CREATION_MITIGATION_POLICY_IMAGE_LOAD_NO_REMOTE_ALWAYS_ON | PROCESS_CREATION_MITIGATION_POLICY_IMAGE_LOAD_NO_LOW_LABEL_ALWAYS_ON |
    PROCESS_CREATION_MITIGATION_POLICY_IMAGE_LOAD_PREFER_SYSTEM32_ALWAYS_ON | PROCESS_CREATION_MITIGATION_POLICY_STRICT_HANDLE_CHECKS_ALWAYS_ON |
    PROCESS_CREATION_MITIGATION_POLICY_BLOCK_NON_MICROSOFT_BINARIES_ALWAYS_ON | PROCESS_CREATION_MITIGATION_POLICY_HEAP_TERMINATE_ALWAYS_ON |
    PROCESS_CREATION_MITIGATION_POLICY_BOTTOM_UP_ASLR_ALWAYS_ON | PROCESS_CREATION_MITIGATION_POLICY_HIGH_ENTROPY_ASLR_ALWAYS_ON |
    PROCESS_CREATION_MITIGATION_POLICY_WIN32K_SYSTEM_CALL_DISABLE_ALWAYS_ON;

struct Program {
  std::wstring exe, commandLine, folder;
  // All of it, and nothing of this process. Windows replaces LOCALAPPDATA, TEMP and TMP by the container's own folder.
  std::map<std::wstring, std::wstring> environment;
  HANDLE input = nullptr, output = nullptr;  // inheritable; the output takes the errors too
  HANDLE job = nullptr;
  DWORD64 policy = kOwnCode;
  bool defaults = false;  // with what every app container may read: files below Windows and the registry
};
// Its process, or nothing: GetLastError says why.
os::Handle start(const Kind& kind, const Program& program, DWORD* id = nullptr);

// A pipe for one direction. The program gets the end that is inheritable.
struct Pipe {
  os::Handle read, write;
};
Pipe pipe(bool programReads);
bool sendAll(HANDLE to, std::string_view data);
bool readAll(HANDLE from, std::string& out, size_t most);  // to the end; false: more than allowed

}  // namespace container
