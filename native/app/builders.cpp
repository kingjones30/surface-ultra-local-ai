#include "builders.h"

#include <algorithm>

using std::string;

namespace app {

void Picks::group(const string& name) { add(ui::Ui::heading(name), ""); }

void Picks::add(const string& name, const string& id) {
  items.push_back(name);
  ids.push_back(id);
}

int Picks::at(string& id) const {
  auto found = std::find(ids.begin(), ids.end(), id);
  if (id.empty() || found == ids.end()) {
    id = ids.front();
    found = ids.begin();
  }
  return static_cast<int>(found - ids.begin());
}

void Picks::pick(int index, string& id) const {
  if (index >= 0 && !ids[static_cast<size_t>(index)].empty()) id = ids[static_cast<size_t>(index)];
}

Picks copilotPicks(const Store& s, const char* automatic) {
  Picks out;
  out.add(automatic, "auto");
  for (const ModelGroup& g : groupCopilotModels(s.copilotModels.ids)) {
    out.group(g.label);
    for (const string& id : g.models) out.add(id, id);
  }
  return out;
}

Json BuildAsk::json() const {
  Json q = Json::object({{"recipe", recipe}, {"timeBudgetMin", minutes}, {"dryRun", dryRun}});
  if (with == "script") return std::move(q.set("script", true));
  q.set("maxAttempts", attempts).set("tuneSpeed", tuneSpeed);
  if (with == "local") q.set("builderModel", builder).set("builderMode", mode);
  else q.set("model", model);
  return q;
}

}  // namespace app
