// What the page draws from the build events: the timeline, the stages, and the gate summaries.
#pragma once
#include <string>
#include <vector>

#include "json.h"

namespace core {
namespace deploy {

std::string stepTitle(const std::string& step);
std::string gateLabel(const std::string& id);
struct MeasureRow {
  std::string label, measured, wanted;  // wanted: the limit in words, empty when there is none to show
};
// What a check measured, for a person: known fields only, the report file has all of them.
std::vector<MeasureRow> measureRows(const Json& measured, const Json& threshold);
struct TimelineState {
  std::vector<Json> entries;  // step, agent, gates and rollback rows, oldest first
  Json report;                // the latest gates report; Null until the first one
  std::vector<Json> rollbacks;
  Json done;                                        // Null until the done event
  Json download, agentProgress;                     // latest progress events; Null until one
  std::vector<Json> gateProgress;                   // live gate events of the latest run
  bool filesPresent = false;                        // the files step said the files are there
};
TimelineState reduceBuildEvents(const std::vector<Json>& events);
std::string presentPhase(bool running, bool started, bool dryRun, bool stopped, const Json& done);
struct BuildStage {
  std::string key, title, status;  // todo, running, ok, fail
};
struct StagesResult {
  std::vector<BuildStage> stages;
  long long done = 0, total = 0;
};
StagesResult buildStages(const TimelineState& state);
// The builder model's own download is not the recipe's download.
bool downloadIsBuilder(const TimelineState& state);
struct GatesSummary {
  long long pass = 0, fail = 0, skip = 0, total = 0, done = 0;
  bool running = false;
  std::string firstFail, currentId, currentLabel, currentDetail;
  long long currentIndex = -1;  // -1: no gate is running now
};
GatesSummary gatesSummary(const TimelineState& state);

}  // namespace deploy
}  // namespace core
