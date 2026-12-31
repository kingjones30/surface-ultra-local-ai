#include "streams.h"

#include <algorithm>
#include <atomic>
#include <thread>
#include <vector>

namespace streams {

namespace {

constexpr DWORD kPiece = 1 << 16;
constexpr DWORD kWriteMs = 30000;

HANDLE event() { return CreateEventW(nullptr, TRUE, FALSE, nullptr); }

}  // namespace

End::End(HANDLE pipe, HANDLE stop)
    : handle_(pipe), socket_(false), stop_(stop), left_(event()), readDone_(event()), writeDone_(event()) {}

End::End(SOCKET socket, HANDLE stop)
    : handle_(reinterpret_cast<HANDLE>(socket)), socket_(true), stop_(stop), left_(event()), readDone_(event()),
      writeDone_(event()) {}

// What was written to a pipe can still be read after its end is closed, so nothing waits here.
End::~End() {
  if (socket_) closesocket(reinterpret_cast<SOCKET>(handle_));
  else CloseHandle(handle_);
}

bool End::over() const {
  const HANDLE any[] = {left_.get(), stop_};
  return WaitForMultipleObjects(2, any, FALSE, 0) != WAIT_TIMEOUT;
}

int End::settle(BOOL started, OVERLAPPED& o, DWORD ms) {
  if (!started && GetLastError() != ERROR_IO_PENDING) return 0;
  const HANDLE any[] = {o.hEvent, left_.get(), stop_};
  const DWORD why = WaitForMultipleObjects(3, any, FALSE, ms);
  if (why != WAIT_OBJECT_0) CancelIoEx(handle_, &o);
  DWORD n = 0;  // it may have ended just before the cancel, and then its bytes count
  if (GetOverlappedResult(handle_, &o, &n, TRUE)) return static_cast<int>(n);
  return why == WAIT_OBJECT_0 ? 0 : -1;
}

int End::read(char* to, DWORD most, DWORD ms) {
  if (over()) return -1;
  OVERLAPPED o{};
  o.hEvent = readDone_.get();
  return settle(ReadFile(handle_, to, most, nullptr, &o), o, ms);
}

bool End::write(std::string_view data, DWORD ms) {
  while (!data.empty()) {
    if (over()) return false;
    OVERLAPPED o{};
    o.hEvent = writeDone_.get();
    const DWORD piece = static_cast<DWORD>(std::min<size_t>(data.size(), kPiece));
    const int n = settle(WriteFile(handle_, data.data(), piece, nullptr, &o), o, ms);
    if (n <= 0) return false;
    data.remove_prefix(static_cast<size_t>(n));
  }
  return true;
}

void relay(End& a, End& b, DWORD idleMs, const std::function<bool(bool fromA, size_t bytes)>& allow) {
  std::atomic<ULONGLONG> moved = GetTickCount64();
  const auto carry = [&](End& from, End& to, bool fromA) {
    std::vector<char> block(kPiece);
    for (;;) {
      const ULONGLONG quiet = GetTickCount64() - moved;
      if (quiet >= idleMs) break;
      const int n = from.read(block.data(), kPiece, static_cast<DWORD>(idleMs - quiet));
      if (n < 0 && !from.over()) continue;  // the other direction may have moved meanwhile
      if (n <= 0 || !allow(fromA, static_cast<size_t>(n))) break;
      moved = GetTickCount64();
      // The side that no longer takes anything may still have something to say: its own direction ends the relay.
      if (!to.write({block.data(), static_cast<size_t>(n)}, kWriteMs)) return;
    }
    a.leave();
    b.leave();
  };
  std::thread back([&] { carry(b, a, false); });
  carry(a, b, true);
  back.join();
}

os::Handle openPipe(const std::wstring& name, DWORD ms) {
  for (const ULONGLONG until = GetTickCount64() + ms;; Sleep(10)) {
    os::Handle pipe(CreateFileW(name.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr, OPEN_EXISTING,
        FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_ANONYMOUS, nullptr));
    if (pipe || GetTickCount64() > until) return pipe;
    const DWORD why = GetLastError();
    if (why != ERROR_PIPE_BUSY && why != ERROR_FILE_NOT_FOUND) return {};
  }
}

bool network() {
  static const bool ready = [] {
    WSADATA data;
    return WSAStartup(MAKEWORD(2, 2), &data) == 0;
  }();
  return ready;
}

}  // namespace streams
