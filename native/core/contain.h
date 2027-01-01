// Runs a foreign program (GitHub Copilot's own) that may be talked into anything by what it reads. It lives in an app
// container: it sees one folder, as a drive of its own, and Windows' files, and nothing of the user's. It can start no
// program. Its only way out leads through this app (egress.h), which lets through what was agreed on before the start.
#pragma once
#include <functional>
#include <map>
#include <string>
#include <vector>

#include "egress.h"
#include "os.h"

namespace contain {

struct Request {
  std::wstring folder;                      // of the app's own data: holds a copy of the program and one run
  std::wstring program;                     // as installed
  std::vector<std::wstring> args;
  std::map<std::wstring, std::wstring> env;    // these and what Windows needs, and nothing of this process
  std::map<std::wstring, std::string> files;  // of the folder it starts in, the only one it can write to
  // In the values of env and in the files, {run} stands for that folder and {bridge} for the address of the way out.
  egress::Allowed allowed;
  int timeoutMs = 0;                        // 0: no limit
  size_t mostOutput = size_t{8} << 20;     // what it prints beyond that is not kept
  os::Cancel cancel;
  std::function<bool(const std::wstring& exe, std::string& error)> trusted;  // tests: in place of GitHub's signature
};
struct Outcome {
  bool started = false, timedOut = false, cancelled = false;
  int code = -1;
  std::string output, error;  // error: why it did not start, for the user
};
Outcome run(Request request);

bool signedByGitHub(const std::wstring& exe, std::string& error);  // error: for the user
std::string unavailable();  // why this Windows cannot do it; empty: it can. There is no switch to do without it
void forget();              // removes what Windows keeps for the container (uninstall, tests)

// The way out from inside: this same program, started with "--bridge PIPE" in the same container. It gives the program
// an address to talk to, 127.0.0.1 and a free port, which outside the container leads nowhere. False: not started so.
bool bridge(int& exitCode);

}  // namespace contain
