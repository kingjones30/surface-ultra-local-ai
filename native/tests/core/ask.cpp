// The core without a window: reads one JSON line per call {"id":1,"call":"settings:get","args":[]} and writes one per
// answer. tests/parity.mjs asks this program and the Electron app's own backend the same questions.
#include <cstdio>
#include <iostream>
#include <mutex>

#include "contain.h"
#include "core.h"
#include "readers.h"

int wmain() {
  int code = 0;
  if (reader(code) || contain::bridge(code)) return code;
  static std::mutex out;
  const auto say = [](Json j) {
    std::lock_guard lock(out);
    const std::string line = j.dump() + "\n";
    fwrite(line.data(), 1, line.size(), stdout);
    fflush(stdout);
  };
  core::Core c({os::env(L"SU_INSTALL"), os::env(L"SU_DATA"), os::env(L"SU_REPO"), os::env(L"SU_LOCAL")});
  c.pushed = [&](const std::string& channel, const Json& value) {
    say(Json::object({{"push", channel}, {"value", value}}));
  };
  core::addAll(c);
  say(Json::object({{"ready", true}}));
  for (std::string line; std::getline(std::cin, line);) {
    Json q;
    if (!Json::parse(line, q)) continue;
    const Json id = q["id"];
    c.call(q["call"].string(), q["args"].items(), [=](const Json& value, const std::string& error) {
      Json a = Json::object({{"id", id}, {"value", value}});
      if (!error.empty()) a.set("error", error);
      say(a);
    });
  }
  Sleep(200);
  return 0;
}
