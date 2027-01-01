// One end of a connection, used the same way whether it is a pipe or a socket: every wait has a limit, and all of them
// end at once when the owner stops. One thread may read an end while another writes it.
#pragma once
#include <winsock2.h>
#include <windows.h>

#include <functional>
#include <string_view>

#include "os.h"

namespace streams {

class End {
 public:
  End(HANDLE pipe, HANDLE stop);  // takes the pipe, which was opened with FILE_FLAG_OVERLAPPED
  End(SOCKET socket, HANDLE stop);
  ~End();
  End(const End&) = delete;
  End& operator=(const End&) = delete;

  // How many bytes came. 0: the other side ended. -1: nothing came in time, or this end was left.
  int read(char* to, DWORD most, DWORD ms);
  bool write(std::string_view data, DWORD ms);  // all of it, each piece within ms
  void leave() { SetEvent(left_.get()); }       // ends every wait, now and later
  bool over() const;

 private:
  int settle(BOOL started, OVERLAPPED& o, DWORD ms);

  HANDLE handle_;
  bool socket_;
  HANDLE stop_;
  os::Handle left_, readDone_, writeDone_;
};

// Carries bytes both ways until one side ends, nothing has moved for idleMs, or allow says no to a piece.
void relay(End& a, End& b, DWORD idleMs, const std::function<bool(bool fromA, size_t bytes)>& allow);

// The other end of a named pipe of this app. It waits while as many as may be are talking. Empty: not in time.
os::Handle openPipe(const std::wstring& name, DWORD ms);

bool network();  // Windows' sockets are ready for this process

}  // namespace streams
