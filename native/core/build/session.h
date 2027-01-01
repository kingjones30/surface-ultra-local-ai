// The build the page shows: the one that runs, or the last one. It is also kept in a file, so what happened is still
// there after the app was closed, or after it was closed in the middle.
#pragma once
#include <deque>
#include <mutex>
#include <string>
#include <vector>

#include "core.h"

namespace core {
namespace deploy {

class Session {
 public:
  explicit Session(Core& core);
  Json snapshot() const;
  bool begin(const std::string& by, bool dryRun);  // by: who does the work; false: one is running
  void event(const Json& event);
  void log(const std::string& line);
  void end(bool pass, const std::string& summary);
  void stop() const;        // asks the running one to end
  bool reset();             // forgets the last one; false: it still runs
  bool running() const;
  os::Cancel cancel() const;

 private:
  void publish(Json payload);
  void keep(bool wait) const;
  Json json() const;  // with the lock held

  Core& core_;
  const std::wstring file_;
  mutable std::mutex m_, writing_;
  os::Cancel cancel_;
  bool running_ = false, started_ = false, dryRun_ = false, blocked_ = false, passed_ = false, ended_ = false;
  std::string by_, error_;
  std::vector<Json> events_;
  std::deque<std::string> log_;
  long long seq_ = 0;
};

}  // namespace deploy
}  // namespace core
