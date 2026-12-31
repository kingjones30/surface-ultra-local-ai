// Timeline and report files.
#include "build/support.h"

using std::string;
using std::vector;
using std::wstring;

static Json gateReportJson(bool pass, const string& id = "speed") {
  return Json::object(
      {{"recipe", "gemma-4-26b-a4b-fast"},
       {"startedAt", "2026-01-02T00:00:00.000Z"},
       {"finishedAt", "2026-01-02T00:00:01.000Z"},
       {"pass", pass},
       {"gates",
        Json::array({Json::object({{"id", id},
                                   {"status", pass ? "pass" : "fail"},
                                   {"measured", Json::object()},
                                   {"threshold", Json::object()},
                                   {"detail", pass ? "passed" : "failed"},
                                   {"durationMs", 0}})})}});
}

static Json stepEvent(const string& at, const string& step, const string& status, const string& detail = "") {
  Json event = Json::object({{"type", "step"}, {"at", at}, {"step", step}, {"status", status}});
  if (!detail.empty()) event.set("detail", detail);
  return event;
}

static Json gateEvent(const string& at, const string& id, const string& status, int index, int total,
                      const string& detail = "") {
  Json gate = Json::object(
      {{"id", id}, {"status", status}, {"index", index}, {"total", total}});
  if (!detail.empty()) gate.set("detail", detail);
  return Json::object({{"type", "gate"}, {"at", at}, {"gate", gate}});
}

void testTimeline() { 
   using namespace core::deploy;
  const auto at = [](int n) { return "2026-01-02T00:00:0" + std::to_string(n) + ".000Z"; };
  // Step, agent, gates and rollback events fold into one running row each.
  {
    const vector<Json> events = {
        stepEvent(at(1), "check_pc", "start"),
        stepEvent(at(2), "check_pc", "ok", "arm64=true"),
        stepEvent(at(3), "run_gates", "start"),
        Json::object({{"type", "gates"}, {"at", at(4)}, {"report", gateReportJson(false)}}),
        stepEvent(at(4), "run_gates", "fail", "fail"),
        Json::object({{"type", "agent"}, {"at", at(5)}, {"attempt", 1}, {"status", "start"}}),
        Json::object({{"type", "agent"},
                       {"at", at(6)},
                       {"attempt", 1},
                       {"status", "done"},
                       {"summary", "Raised the batch."},
                       {"toolCalls", 3}}),
        stepEvent(at(7), "run_gates", "start"),
        Json::object({{"type", "gates"}, {"at", at(8)}, {"report", gateReportJson(true)}}),
        stepEvent(at(8), "run_gates", "ok", "pass"),
        Json::object({{"type", "agent"}, {"at", at(9)}, {"attempt", 1}, {"status", "start"}}),
        Json::object({{"type", "agent"},
                       {"at", at(9)},
                       {"attempt", 1},
                       {"status", "error"},
                       {"summary", "Timed out."},
                       {"toolCalls", 1}}),
        Json::object({{"type", "rollback"}, {"at", at(9)}, {"reverted", 2}}),
        Json::object({{"type", "done"},
                       {"at", at(9)},
                       {"pass", false},
                       {"summary", "Gates still fail"},
                       {"report", gateReportJson(false, "chat")}}),
    };
    const TimelineState state = reduceBuildEvents(events);
    string rows;
    for (const Json& entry : state.entries)
      rows += entry["kind"].string() + ":" + entry["title"].string() + ":" + entry["status"].string() + "\n";
    check(rows == "step:Check this PC:ok\nstep:Measure the result:fail\ngates:Measured gates:fail\n"
                  "agent:Copilot attempt 1:ok\nstep:Measure the result:ok\ngates:Measured gates:ok\n"
                  "agent:Copilot attempt 1:error\nrollback:Undo changes:ok\n",
          "timeline: rows fold");
    check(state.entries[3]["toolCalls"].integer() == 3, "timeline: tool calls kept");
    check(state.entries[3]["detail"].string() == "Raised the batch.", "timeline: agent detail");
    check(state.entries[6]["toolCalls"].integer() == 1 && state.entries[6]["status"].string() == "error",
          "timeline: error attempt");
    check(state.rollbacks.size() == 1 && state.rollbacks[0]["reverted"].integer() == 2, "timeline: rollbacks");
    check(state.report["gates"].items()[0]["id"].string() == "chat", "timeline: latest report");
    check(state.done && !state.done["pass"].boolean(), "timeline: done");
    bool stray = false;
    for (const Json& entry : state.entries) {
      if (entry["kind"].string() == "step" && entry["title"].string() == "Check this PC" &&
          entry["status"].string() == "running")
        stray = true;
    }
    check(!stray, "timeline: no running check left");
  }
  // An unknown step name stays; a done without a report keeps the report.
  {
    const TimelineState state = reduceBuildEvents({
        Json::object({{"type", "gates"}, {"at", at(1)}, {"report", gateReportJson(true)}}),
        stepEvent(at(1), "future_step", "ok"),
        Json::object(
            {{"type", "done"}, {"at", at(2)}, {"pass", true}, {"summary", "Dry run: nothing was changed"},
                {"report", Json()}}),
    });
    check(stepTitle("future_step") == "future_step", "timeline: step title passthrough");
    check(state.entries[1]["title"].string() == "future_step", "timeline: unknown step kept");
    check(state.report["pass"].boolean(), "timeline: report kept");
    check(state.done["report"].is(Json::Null), "timeline: null done report");
  }
  // What was measured is said in words, with its limit when there is one.
  {
    const auto say = [](const Json& measured, const Json& threshold) {
      string out;
      for (const MeasureRow& row : measureRows(measured, threshold))
        out += row.label + ": " + row.measured + (row.wanted.empty() ? "" : " (" + row.wanted + ")") + "\n";
      return out;
    };
    check(say(Json::object({{"proseTokS", 86.125}, {"proseRuns", 2}}), Json::object({{"proseTokS", 64.25999999999999}})) ==
              "Prose: 86.1 tok/s (at least 64.3 tok/s)\n", "timeline: speed row");
    check(say(Json::object({{"files", 3}, {"matched", 2}}), Json::object({{"files", 3}})) == "Files that match: 2 of 3\n",
          "timeline: files row");
    check(say(Json::object({{"vision", "skip"}, {"toolCall", "pass"}, {"fixedPassed", 4}}), Json::object({{"fixedAnswers", 4}})) ==
              "Right answers: 4 of 4\nReads pictures: not tested\nUses a tool: yes\n", "timeline: quality rows");
    check(say(Json(), Json()).empty(), "timeline: nothing measured, nothing said");
  }
  // A dry-run done event is finished; a stop is a stop.
  {
    const Json dry = Json::object({{"at", at(1)},
                                   {"pass", false},
                                   {"summary", "Dry run: nothing was changed"},
                                   {"report", Json()}});
    check(presentPhase(false, true, true, false, dry) == "dry-run", "timeline: dry-run phase");
    Json failed = dry;
    failed.set("summary", "Gates still fail");
    check(presentPhase(false, true, false, false, failed) == "failed", "timeline: failed phase");
    Json pass = dry;
    pass.set("pass", true);
    pass.set("summary", "Gates passed");
    check(presentPhase(true, true, false, true, pass) == "stopping", "timeline: stopping phase");
    check(presentPhase(false, true, false, true, pass) == "stopped", "timeline: stopped phase");
    check(presentPhase(false, true, false, false, pass) == "success", "timeline: success phase");
    check(presentPhase(true, true, false, false, Json()) == "running", "timeline: running phase");
    check(presentPhase(true, true, false, false, pass) == "running", "timeline: run beats done");
  }
  // Download and agent progress do not touch the entries.
  {
    const TimelineState state = reduceBuildEvents({
        stepEvent(at(1), "download_recipe", "start"),
        Json::object({{"type", "progress"},
                       {"at", at(2)},
                       {"progress",
                        Json::object({{"scope", "download"},
                                      {"label", "m.gguf"},
                                      {"done", 100},
                                      {"total", 200},
                                      {"rate", 50},
                                      {"state", "downloading"}})}}),
        Json::object({{"type", "progress"},
                       {"at", at(3)},
                       {"progress",
                        Json::object(
                            {{"scope", "agent"}, {"done", 2}, {"total", 5}, {"rate", 60000}, {"budgetMs", 5400000}})}}),
    });
    check(state.entries.size() == 1, "timeline: progress adds no entries");
    check(state.download["done"].integer() == 100, "timeline: download kept");
    check(state.agentProgress["budgetMs"].integer() == 5400000, "timeline: agent progress kept");
    const StagesResult stages = buildStages(state);
    check(stages.total == 6, "timeline: six stages");
    string files;
    for (const BuildStage& stage : stages.stages) {
      if (stage.key == "files") files = stage.status;
    }
    check(files == "running", "timeline: files running while downloading");
  }
  // The checks bar steps from live gate events, with the current check and load time.
  {
    TimelineState state = reduceBuildEvents({
        gateEvent(at(1), "files", "start", 0, 8),
        gateEvent(at(2), "files", "pass", 0, 8),
        gateEvent(at(3), "router", "start", 1, 8),
        gateEvent(at(4), "router", "pass", 1, 8),
        gateEvent(at(5), "load", "start", 2, 8, "Loading 12 s"),
    });
    state.gateProgress.back().set("elapsedSec", 12);
    GatesSummary summary = gatesSummary(state);
    check(summary.done == 2 && summary.total == 8 && summary.running && summary.currentId == "load" &&
              summary.currentLabel == "Load" && summary.currentDetail == "Loading 12 s" &&
              state.entries.empty(),
          "timeline: live summary");
    vector<Json> replay;
    for (const Json& gate : state.gateProgress) replay.push_back(Json::object({{"type", "gate"}, {"at", gate["at"]},
        {"gate", gate}}));
    replay.push_back(gateEvent(at(6), "load", "pass", 2, 8));
    const GatesSummary done = gatesSummary(reduceBuildEvents(replay));
    check(done.done == 3 && !done.running && done.currentId.empty(), "timeline: finished summary");
  }
  // A failed check counts apart from passes and skips.
  {
    vector<Json> events = {
        gateEvent(at(1), "files", "pass", 0, 8),
        gateEvent(at(2), "router", "pass", 1, 8),
        gateEvent(at(3), "load", "start", 2, 8),
        gateEvent(at(4), "load", "fail", 2, 8, "Load failed."),
    };
    const vector<string> rest = {"chat", "prompt-cache", "speed", "quality", "long-answer"};
    for (size_t i = 0; i < rest.size(); i++) events.push_back(gateEvent(at(5), rest[i], "skip", 3 + (int)i, 8));
    const GatesSummary summary = gatesSummary(reduceBuildEvents(events));
    check(summary.pass == 2 && summary.fail == 1 && summary.skip == 5 && summary.firstFail == "Load" &&
              summary.done == 8 && !summary.running,
          "timeline: fail and skips");
    check(gateLabel("constructor") == "constructor", "timeline: unknown label passthrough");
  }
  // The builder model's download is named apart from the recipe download.
  {
    check(!downloadIsBuilder(reduceBuildEvents({stepEvent(at(1), "download_recipe", "start")})),
          "timeline: recipe download");
    const TimelineState builder = reduceBuildEvents({
        stepEvent(at(1), "files", "ok", "present"),
        stepEvent(at(2), "download_builder", "start"),
    });
    check(downloadIsBuilder(builder), "timeline: builder download");
    string files;
    for (const BuildStage& stage : buildStages(builder).stages) {
      if (stage.key == "files") files = stage.status;
    }
    check(files == "ok", "timeline: recipe files stay done");
  }
  // Files already on this PC show it.
  {
    check(reduceBuildEvents({stepEvent(at(1), "files", "ok", "present")}).filesPresent, "timeline: files present");
  }
  // Overall stages and gates count from real events only.
  {
    const TimelineState state = reduceBuildEvents({
        stepEvent(at(1), "check_pc", "ok"),
        stepEvent(at(2), "files", "ok", "present"),
        stepEvent(at(3), "start_router", "ok"),
        Json::object({{"type", "gates"}, {"at", at(4)}, {"report", gateReportJson(false)}}),
        Json::object({{"type", "agent"}, {"at", at(5)}, {"attempt", 1}, {"status", "done"},
            {"summary", "Raised the batch."}, {"toolCalls", 1}}),
        Json::object({{"type", "gates"}, {"at", at(6)}, {"report", gateReportJson(true)}}),
        Json::object(
            {{"type", "done"}, {"at", at(7)}, {"pass", true}, {"summary", "Gates passed"},
                {"report", gateReportJson(true)}}),
    });
    const StagesResult stages = buildStages(state);
    check(stages.done == 6, "timeline: all stages done");
    const GatesSummary summary = gatesSummary(state);
    check(summary.pass == 1 && summary.total == 9 && !summary.running, "timeline: report summary");
  }
}
