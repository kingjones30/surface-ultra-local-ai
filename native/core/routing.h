// What other features need to know about the models kept ready (routing.cpp).
#pragma once
#include <optional>
#include <string>

namespace core {

class Core;

struct Loaded {
  bool ok = false;
  std::string error;  // why not, when the guard said
};
// Loads a model through the memory guard. Nothing: the guard is not in charge or does not run, so the caller loads it
// itself.
std::optional<Loaded> guardedLoad(Core& c, const std::string& id);
int mostReady(const Core& c);  // how many models the user lets Super Ultra keep ready; 0: the user picks them

}  // namespace core
