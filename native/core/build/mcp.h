// The builder's tools as Copilot's program asks for them: one MCP message in, one answer out. The messages come through
// the container's only way out (contain.h), so the tools have no port on this PC and need no token.
#pragma once
#include <atomic>
#include <functional>
#include <mutex>
#include <string>
#include <string_view>

#include "json.h"

#include "build/agent_tools.h"

namespace core {
namespace deploy {

class ToolTalk {
 public:
  // Runs one call whose name and arguments checkToolCall has accepted.
  using Run = std::function<ToolOutcome(const std::string& name, const Json& args)>;
  explicit ToolTalk(Run run) : run_(std::move(run)) {}

  struct Reply {
    int status = 200;
    std::string body;  // JSON, or empty
  };
  // Safe from several threads at once; the tools run one after the other.
  Reply answer(std::string_view method, std::string_view body);
  long long asked() const { return asked_; }  // 0 after an attempt: Copilot never found its tools

 private:
  Json reply(const Json& message);
  Json call(const Json& id, const Json& params);

  Run run_;
  std::mutex one_;
  std::atomic<long long> asked_{0};
};

}  // namespace deploy
}  // namespace core
