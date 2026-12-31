// One file from the internet onto this PC: resumes after a break, and counts only when its SHA-256 is right.
#pragma once
#include <algorithm>
#include <functional>
#include <string>

#include "net.h"
#include "os.h"

namespace download {

struct Progress {
  const char* state = "downloading";  // downloading, verifying, done, paused, cancelled
  double received = 0, total = 0, bytesPerSecond = 0;
};
struct Job {
  std::string url, sha256, name;       // name: for messages
  std::wstring path;                   // while it is not complete: path + ".part"
  double size = 0;                     // 0: not known before (the server says it)
  std::function<void(const Progress&)> tell;
  os::Cancel stop;
  // Waits between tries grow. After this many tries in a row without a new byte it gives up; what is there stays.
  int stallMs = 60000, tries = 10;
  std::function<int(int stuck)> waitMs = [](int stuck) {
    return stuck == 0 ? 2000 : std::min(60000, 5000 << std::min(stuck - 1, 8));
  };
};
enum class End { done, stopped, failed };
End run(const Job& job, std::string& error);

}  // namespace download
