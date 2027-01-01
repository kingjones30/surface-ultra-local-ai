// A model onto this PC and into the router, for a build that can be stopped at any moment.
#pragma once
#include <functional>
#include <string>

#include "build/gates_common.h"

namespace core {
namespace deploy {

// Empty: all files are there. Otherwise what went wrong. A stop keeps what has arrived, so the next try goes on there.
std::string downloadModel(Core& core, const std::string& id, const std::function<bool()>& stop);

// loaded, loading, failed or unloaded; empty when the router does not list it.
std::string modelState(const Json& body, const std::string& id);
// Has the router load a model and waits for the end of it. A program that ends while it loads is noticed at once.
struct Loading {
  std::string state;  // as above
  std::string why;    // in words, when it is not loaded
  double seconds = 0;
};
Loading loadModel(GateCtx& ctx, const std::string& id, double timeoutSec);

}  // namespace deploy
}  // namespace core
