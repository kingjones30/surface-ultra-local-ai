// Who repairs a failed check, for the Build page and for a model's Deploy: the lists to pick from, and the request.
#pragma once
#include "app.h"

namespace app {

struct Picks {
  std::vector<std::string> items, ids;  // a group's name has no id
  void group(const std::string& name);
  void add(const std::string& name, const std::string& id);
  // Which one stands in the list. One that is gone becomes the first, which is Auto.
  int at(std::string& id) const;
  void pick(int index, std::string& id) const;  // index: what select() returned
};

Picks copilotPicks(const Store& s, const char* automatic);

struct BuildAsk {
  std::string recipe, with, model = "auto", builder, mode = "auto";
  std::string attempts = "5", minutes = "90";
  bool dryRun = false, tuneSpeed = false;
  Json json() const;
};

}  // namespace app
