// Files from outside (a PDF, a Word document, a picture) are read by a second process that can do nothing else: no
// files, no network, no other programs, no windows. If a damaged file takes it over, it has gained nothing. It is this
// same program, started with "--reader JOB"; data goes in and out through two pipes.
#pragma once
#include <functional>
#include <map>
#include <string>
#include <string_view>

#include "os.h"

namespace sandbox {

// What a reader process can do: input bytes to output bytes; false with a message in out.
using Job = std::function<bool(std::string_view input, std::string& out)>;
using Jobs = std::map<std::string, Job>;

struct Result {
  bool ok = false;
  std::string data, error;  // error: for the user
};
// The app's side. most: of the answer. The process is ended after timeoutMs, whatever it does.
Result run(const std::string& job, std::string_view input, int timeoutMs, size_t most, const os::Cancel& cancel = {});

void forget();  // removes what Windows keeps for the container (uninstall, tests)

// The reader's side: main() calls it before anything else. False: this process is the app itself.
bool reader(const Jobs& jobs, int& exitCode);

}  // namespace sandbox
