// The way out from inside the container. It decides nothing: each connection becomes one connection to the app's pipe.
#include <winsock2.h>
#include <ws2tcpip.h>

#include <shellapi.h>

#include <memory>
#include <string>
#include <thread>

#include "contain.h"
#include "container.h"
#include "streams.h"

namespace contain {

namespace {

constexpr DWORD kPipeMs = 30000, kForEver = 24 * 60 * 60 * 1000;  // the app's side ends a quiet connection sooner

void carry(SOCKET from, const std::wstring& name, HANDLE never) {
  streams::End client(from, never);
  os::Handle pipe = streams::openPipe(name, kPipeMs);
  if (!pipe) return;
  streams::End app(pipe.release(), never);
  streams::relay(client, app, kForEver, [](bool, size_t) { return true; });
}

int listen(const std::wstring& name) {
  if (!streams::network()) return 2;
  const SOCKET door = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  sockaddr_in at{};
  at.sin_family = AF_INET;
  at.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  int size = sizeof at;
  if (door == INVALID_SOCKET || bind(door, reinterpret_cast<const sockaddr*>(&at), sizeof at) != 0 ||
      ::listen(door, SOMAXCONN) != 0 || getsockname(door, reinterpret_cast<sockaddr*>(&at), &size) != 0)
    return 3;
  if (!container::sendAll(GetStdHandle(STD_OUTPUT_HANDLE), std::to_string(ntohs(at.sin_port)) + "\n")) return 4;
  const HANDLE never = CreateEventW(nullptr, TRUE, FALSE, nullptr);
  for (;;) {
    const SOCKET came = accept(door, nullptr, nullptr);
    if (came != INVALID_SOCKET) std::thread(carry, came, name, never).detach();
    else Sleep(20);
  }
}

}  // namespace

bool bridge(int& exitCode) {
  if (__argc != 3 || wcscmp(__wargv[1], L"--bridge") != 0) return false;
  exitCode = listen(__wargv[2]);
  return true;
}

}  // namespace contain
