// What the page draws from the build events: the timeline, the stages, and the gate summaries.
#include "build/timeline.h"

#include <algorithm>
#include <functional>
#include <map>
#include <string>
#include <vector>

#include "build/events.h"
#include "build/gates_common.h"
#include "logic.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {
namespace deploy {

// ---- timeline

namespace {

string stepStatusOf(const Json& entry) { return entry["status"].string(); }

Json withDetail(Json entry, const Json& detail) {
  if (detail.is(Json::String)) entry.set("detail", detail);
  return entry;
}

long long latestRunning(const vector<Json>& entries, const std::function<bool(const Json&)>& pred) {
  for (long long i = static_cast<long long>(entries.size()) - 1; i >= 0; i--) {
    if (entries[static_cast<size_t>(i)]["status"].string() == "running" &&
        pred(entries[static_cast<size_t>(i)])) {
      return i;
    }
  }
  return -1;
}

}  // namespace

string gateLabel(const string& id) {
  if (id == "files") return "Files";
  if (id == "router") return "Router";
  if (id == "load") return "Load";
  if (id == "chat") return "Chat";
  if (id == "prompt-cache") return "Prompt cache";
  if (id == "speed") return "Speed";
  if (id == "quality") return "Quality";
  if (id == "long-answer") return "Long answer";
  if (id == "copilot") return "Copilot";
  return id;
}

string stepTitle(const string& step) {
  if (step == "check_pc") return "Check this PC";
  if (step == "files") return "Files on this PC";
  if (step == "download_recipe") return "Download the recipe";
  if (step == "download_builder") return "Download the builder model";
  if (step == "start_router") return "Start the router";
  if (step == "register_copilot") return "Add the model to Copilot";
  if (step == "dry-run") return "Dry run";
  if (step == "run_gates") return "Measure the result";
  // One check is named; the whole list of them stands above, with its results.
  if (step.starts_with("run_gates ") && step.find(',') == string::npos)
    return "Measure: " + gateLabel(step.substr(10));
  if (step.starts_with("run_gates ")) return "Measure the result";
  return step;
}

vector<MeasureRow> measureRows(const Json& measured, const Json& threshold) {
  struct Word {
    const char *key, *label, *unit, *limit, *relation;
  };
  static constexpr Word kWords[] = {
      {"matched", "Files that match", "", "files", "of"},
      {"failedFile", "File", "", "", ""},
      {"actualSize", "Size on this PC", " bytes", "expectedSize", "expected"},
      {"httpStatus", "HTTP status", "", "", ""},
      {"listed", "On its list of models", "", "", ""},
      {"inPresetsFile", "In its settings", "", "", ""},
      {"seconds", "Time", " s", "loadTimeoutSec", "at most"},
      {"text", "Answer", "", "", ""},
      {"turn1PromptTokens", "First question", " tokens", "", ""},
      {"turn2PromptTokens", "Second question", " tokens", "", ""},
      {"turn2CachedTokens", "Of that, reused", " tokens", "minCachedTokens", "at least"},
      {"proseTokS", "Prose", " tok/s", "proseTokS", "at least"},
      {"proseError", "Prose", "", "", ""},
      {"codeEditTokS", "Code edit", " tok/s", "codeEditTokS", "at least"},
      {"codeEditError", "Code edit", "", "", ""},
      {"longPromptTokS", "Long prompt", " tok/s", "longPromptTokS", "at least"},
      {"longPromptError", "Long prompt", "", "", ""},
      {"fixedPassed", "Right answers", "", "fixedAnswers", "of"},
      {"visionText", "Read from the picture", "", "", ""},
      {"vision", "Reads pictures", "", "", ""},
      {"toolCall", "Uses a tool", "", "", ""},
      {"completionTokens", "Length", " tokens", "maxTokens", "at most"},
      {"healthOk", "Router answers", "", "", ""},
      {"present", "In Copilot’s list", "", "", ""},
      {"baseUrl", "Address", "", "baseUrl", "expected"},
  };
  const auto plain = [](const Json& value) -> string {
    if (value.is(Json::Bool)) return value.boolean() ? "yes" : "no";
    if (value.is(Json::Number)) return round1(value.number());
    const string& text = value.string();
    return text == "pass" ? "yes" : text == "fail" ? "no" : text == "skip" ? "not tested" : text;
  };
  vector<MeasureRow> rows;
  for (const Word& w : kWords) {
    const Json& value = measured[w.key];
    if (!value || (string(w.key) == "present" && measured["failedFile"])) continue;
    MeasureRow row{w.label, plain(value), {}};
    if (row.measured.empty()) continue;
    const string limit = plain(threshold[w.limit]);
    if (limit.empty()) {
      row.measured += w.unit;
    } else if (string(w.relation) == "of") {
      row.measured += " of " + limit;
    } else {
      row.measured += w.unit;
      if (string(w.relation) != "expected" || limit != plain(value)) row.wanted = string(w.relation) + " " + limit + w.unit;
    }
    rows.push_back(row);
  }
  return rows;
}

TimelineState reduceBuildEvents(const vector<Json>& events) {
  TimelineState state;
  for (const Json& event : events) {
    const string& type = event["type"].string();
    if (type == "step") {
      const string title = stepTitle(event["step"].string());
      if (event["step"].string() == "files" && event["status"].string() == "ok") state.filesPresent = true;
      if (event["status"].string() == "start") {
        Json entry = Json::object({{"key", "step-" + std::to_string(state.entries.size()) + "-"
            + event["step"].string()},
                                   {"kind", "step"},
                                   {"at", event["at"]},
                                   {"title", title},
                                   {"status", "running"}});
        state.entries.push_back(withDetail(entry, event["detail"]));
        continue;
      }
      const string status = event["status"].string() == "ok" ? "ok" : "fail";
      const long long at = latestRunning(state.entries, [&](const Json& e) {
        return e["kind"].string() == "step" && e["title"].string() == title;
      });
      if (at >= 0) {
        Json prev = state.entries[static_cast<size_t>(at)];
        prev.set("at", event["at"]);
        prev.set("status", status);
        if (event["detail"].is(Json::String)) prev.set("detail", event["detail"]);
        state.entries[static_cast<size_t>(at)] = prev;
      } else {
        Json entry = Json::object({{"key", "step-" + std::to_string(state.entries.size()) + "-"
            + event["step"].string()},
                                   {"kind", "step"},
                                   {"at", event["at"]},
                                   {"title", title},
                                   {"status", status}});
        state.entries.push_back(withDetail(entry, event["detail"]));
      }
      continue;
    }
    if (type == "gate") {
      Json gate = event["gate"];
      gate.set("at", event["at"]);
      const bool startsNew = gate["index"].integer() == 0 && gate["status"].string() == "start" &&
                             std::any_of(state.gateProgress.begin(), state.gateProgress.end(), [](const Json& g) {
                               return g["index"].integer() == 0 && g["status"].string() != "start";
                             });
      if (startsNew) state.gateProgress = {gate};
      else state.gateProgress.push_back(gate);
      continue;
    }
    if (type == "agent") {
      const string title = "Copilot attempt " + std::to_string(event["attempt"].integer());
      if (event["status"].string() == "start") {
        Json entry = Json::object({{"key", "agent-" + std::to_string(state.entries.size()) + "-" +
                                             std::to_string(event["attempt"].integer())},
                                   {"kind", "agent"},
                                   {"at", event["at"]},
                                   {"title", title},
                                   {"status", "running"},
                                   {"attempt", event["attempt"]}});
        state.entries.push_back(entry);
        continue;
      }
      const string status = event["status"].string() == "done" ? "ok" : "error";
      const long long at = latestRunning(state.entries, [&](const Json& e) {
        return e["kind"].string() == "agent" && e["attempt"].integer() == event["attempt"].integer();
      });
      const auto apply = [&](Json prev) {
        prev.set("at", event["at"]);
        prev.set("status", status);
        prev.set("attempt", event["attempt"]);
        if (event["summary"].is(Json::String)) prev.set("detail", event["summary"]);
        double calls = 0;
        if (optNumber(event["toolCalls"], calls)) prev.set("toolCalls", calls);
        return prev;
      };
      if (at >= 0) {
        state.entries[static_cast<size_t>(at)] = apply(state.entries[static_cast<size_t>(at)]);
      } else {
        Json entry = Json::object({{"key", "agent-" + std::to_string(state.entries.size()) + "-" +
                                             std::to_string(event["attempt"].integer())},
                                   {"kind", "agent"},
                                   {"at", event["at"]},
                                   {"title", title},
                                   {"status", status},
                                   {"attempt", event["attempt"]}});
        state.entries.push_back(apply(entry));
      }
      continue;
    }
    if (type == "gates") {
      Json entry = Json::object({{"key", "gates-" + std::to_string(state.entries.size())},
                                 {"kind", "gates"},
                                 {"at", event["at"]},
                                 {"title", "Measured gates"},
                                 {"status", event["report"]["pass"].boolean() ? "ok" : "fail"},
                                 {"detail", event["report"]["pass"].boolean() ? "Passed" : "Not there yet"}});
      state.report = event["report"];
      state.entries.push_back(entry);
      continue;
    }
    if (type == "progress") {
      Json progress = event["progress"];
      progress.set("at", event["at"]);
      if (event["progress"]["scope"].string() == "download") state.download = progress;
      else state.agentProgress = progress;
      continue;
    }
    if (type == "rollback") {
      const long long reverted = event["reverted"].integer();
      string detail = "Nothing was undone.";
      if (reverted == 1) detail = "Undid 1 change.";
      else if (reverted > 1) detail = "Undid " + std::to_string(reverted) + " changes.";
      state.entries.push_back(Json::object({{"key", "rollback-" + std::to_string(state.entries.size())},
                                            {"kind", "rollback"},
                                            {"at", event["at"]},
                                            {"title", "Undo changes"},
                                            {"status", "ok"},
                                            {"reverted", reverted},
                                            {"detail", detail}}));
      state.rollbacks.push_back(Json::object({{"at", event["at"]}, {"reverted", reverted}}));
      continue;
    }
    // done
    if (event["report"]) state.report = event["report"];
    state.done = Json::object(
        {{"at", event["at"]}, {"pass", event["pass"]}, {"summary", event["summary"]}, {"report", event["report"]}});
  }
  return state;
}

string presentPhase(bool running, bool started, bool dryRun, bool stopped, const Json& done) {
  if (stopped && running) return "stopping";
  if (running) return "running";
  if (stopped) return "stopped";
  if (dryRun && done) return "dry-run";
  if (done && done["pass"].boolean()) return "success";
  if (done) return "failed";
  if (started) return "failed";
  return "idle";
}

namespace {

string stepStage(const TimelineState& state, const string& step) {
  const string title = stepTitle(step);
  string found;
  bool any = false;
  for (const Json& entry : state.entries) {
    if (entry["kind"].string() == "step" && entry["title"].string() == title) {
      any = true;
      found = stepStatusOf(entry);
    }
  }
  if (!any) return {};
  if (found == "running") return "running";
  return found == "ok" ? "ok" : "fail";
}

}  // namespace

StagesResult buildStages(const TimelineState& state) {
  string files = stepStage(state, "download_recipe");
  if (files.empty()) files = stepStage(state, "files");
  string filesDone = files;
  if (filesDone != "ok" && filesDone != "fail") filesDone = state.download ? "running" : string();
  bool gatesRunning = stepStage(state, "run_gates") == "running";
  if (!gatesRunning) {
    for (const Json& entry : state.entries) {
      if (entry["kind"].string() == "step" && stepStatusOf(entry) == "running" &&
          entry["title"].string().rfind("Measure", 0) == 0) {
        gatesRunning = true;
      }
    }
  }
  bool measured = false, agentDone = false, agentRunning = false;
  for (const Json& entry : state.entries) {
    if (entry["kind"].string() == "gates") measured = true;
    if (entry["kind"].string() == "agent" && stepStatusOf(entry) != "running") agentDone = true;
    if (entry["kind"].string() == "agent" && stepStatusOf(entry) == "running") agentRunning = true;
  }
  string fix = "todo";
  if (agentRunning) fix = "running";
  else if (agentDone) fix = "ok";
  else if (state.done && !state.done["pass"].boolean()) fix = "fail";
  else if (state.report && state.report["pass"].boolean()) fix = "ok";
  StagesResult out;
  const auto reached = [&](const char* step) {
    const string status = stepStage(state, step);
    return status.empty() ? string("todo") : status;
  };
  out.stages = {{{"check", "Check this PC", reached("check_pc")},
                 {"files", "Get the files", filesDone.empty() ? "todo" : filesDone},
                 {"router", "Start the router", reached("start_router")},
                 {"measure", "Measure", measured ? "ok" : (gatesRunning ? "running" : "todo")},
                 {"fix", "Fix and re-measure", fix},
                 {"finish", "Finish", !state.done ? "todo" : (state.done["pass"].boolean() ? "ok" : "fail")}}};
  out.total = static_cast<long long>(out.stages.size());
  for (const BuildStage& stage : out.stages) {
    if (stage.status == "ok") out.done++;
  }
  return out;
}

bool downloadIsBuilder(const TimelineState& state) {
  for (long long i = static_cast<long long>(state.entries.size()) - 1; i >= 0; i--) {
    const Json& entry = state.entries[static_cast<size_t>(i)];
    if (entry["kind"].string() != "step") continue;
    if (entry["title"].string() == "Download the builder model") return true;
    if (entry["title"].string() == "Download the recipe") return false;
  }
  return false;
}

GatesSummary gatesSummary(const TimelineState& state) {
  GatesSummary out;
  if (!state.gateProgress.empty()) {
    out.total = state.gateProgress.back()["total"].integer();
    std::map<long long, Json> finished;
    for (const Json& gate : state.gateProgress) {
      if (gate["status"].string() != "start") finished[gate["index"].integer()] = gate;
    }
    const Json& last = state.gateProgress.back();
    out.running = last["status"].string() == "start";
    vector<Json> ended;
    for (const auto& [_, gate] : finished) ended.push_back(gate);
    std::sort(ended.begin(), ended.end(),
              [](const Json& a, const Json& b) { return a["index"].integer() < b["index"].integer(); });
    vector<Json> failed;
    for (const Json& gate : ended) {
      const string& status = gate["status"].string();
      if (status == "pass" || status == "warn") out.pass++;
      else if (status == "fail") failed.push_back(gate);
      else if (status == "skip") out.skip++;
    }
    out.fail = static_cast<long long>(failed.size());
    if (!failed.empty()) out.firstFail = gateLabel(failed[0]["id"].string());
    out.done = static_cast<long long>(finished.size());
    if (out.running) {
      out.currentId = last["id"].string();
      out.currentLabel = gateLabel(last["id"].string());
      out.currentDetail = last["detail"].is(Json::String) ? last["detail"].string() : string();
      out.currentIndex = last["index"].integer();
    }
    return out;
  }
  out.total = 9;
  const Json& gates = state.report ? state.report["gates"] : Json();
  vector<Json> failed;
  if (gates.is(Json::Array)) {
    for (const Json& gate : gates.items()) {
      const string& status = gate["status"].string();
      if (status == "pass" || status == "warn") out.pass++;
      else if (status == "fail") failed.push_back(gate);
      else if (status == "skip") out.skip++;
    }
    out.done = static_cast<long long>(gates.items().size());
  }
  out.fail = static_cast<long long>(failed.size());
  if (!failed.empty()) out.firstFail = gateLabel(failed[0]["id"].string());
  for (const Json& entry : state.entries) {
    if (entry["kind"].string() == "step" && stepStatusOf(entry) == "running" &&
        entry["title"].string().rfind("Measure", 0) == 0) {
      out.running = true;
    }
  }
  return out;
}

}  // namespace deploy
}  // namespace core
