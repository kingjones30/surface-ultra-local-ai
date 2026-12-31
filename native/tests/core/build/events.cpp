// Build events: the wire shape the page gets.
#include "build/support.h"

using std::string;
using std::vector;
using std::wstring;

void testEvents() { 
   using namespace core::deploy;
  const char* at = "2026-01-02T03:04:05.000Z";
  // Each known event parses; a gate the contract did not list stays; extras are ignored.
  {
    Json gates;
    check(Json::parse(string("{\"recipe\":\"gemma-4-26b-a4b-fast\",\"startedAt\":\"") + at + "\",\"finishedAt\":\"" +
                          at +
                          "\",\"pass\":false,\"note\":\"ignored\",\"gates\":["
                          "{\"id\":\"speed\",\"status\":\"fail\",\"measured\":{\"proseTokS\":10.25,\"nested\":{\"skip\":true}},"
                          "\"threshold\":{\"proseTokS\":20},\"detail\":\"Too slow.\",\"durationMs\":12},"
                          "{\"id\":\"mxc\",\"status\":\"skip\",\"measured\":{},\"threshold\":{},\"detail\":\"Not measured.\",\"durationMs\":0},"
                          "{\"id\":\"files\",\"status\":\"maybe\",\"detail\":\"bad\"}]}",
                      gates),
          "events: test json parses");
    Json event = Json::object({{"type", "gates"}, {"at", at}, {"sandbox", true}, {"report", gates}});
    const Json parsed = parseBuildEvent(event);
    check(parsed["type"].string() == "gates", "events: gates type");
    check(parsed["report"]["gates"].items().size() == 2, "events: broken gate dropped");
    check(parsed["report"]["gates"].items()[0]["measured"].members().size() == 1, "events: nested measured dropped");
    check(!parsed["sandbox"], "events: extras ignored");
  }
  // Blank lines, non-JSON and unknown event types are ignored.
  {
    Json out;
    check(!parseBuildEventLine("", out), "events: blank ignored");
    check(!parseBuildEventLine("   ", out), "events: spaces ignored");
    check(!parseBuildEventLine("progress: still working", out), "events: noise ignored");
    check(!parseBuildEventLine("{", out), "events: broken json ignored");
    check(!parseBuildEventLine(Json::object({{"type", "container"}, {"at", at}, {"id", "mxc"}}).dump(), out),
          "events: unknown type ignored");
    check(!parseBuildEventLine(Json::object({{"type", "step"}, {"at", at}, {"step", ""}, {"status", "start"}}).dump(),
                              out),
          "events: empty step ignored");
    check(!parseBuildEventLine(
              Json::object({{"type", "agent"}, {"at", at}, {"attempt", 1.5}, {"status", "start"}}).dump(), out),
          "events: fractional attempt ignored");
    check(!parseBuildEventLine(Json::object({{"type", "step"}, {"step", "x"}}).dump(), out),
          "events: missing at ignored");
  }
  // A done event stays when its report cannot be parsed.
  {
    Json out;
    check(parseBuildEventLine(
              Json::object({{"type", "done"},
                            {"at", at},
                            {"pass", false},
                            {"summary", "Gave up"},
                            {"report", Json::object({{"pass", false}})},
                            {"future", 1}})
                  .dump(),
              out),
          "events: done parses");
    check(out["report"].is(Json::Null), "events: broken report becomes null");
    check(parseBuildEventLine(
              Json::object({{"type", "done"}, {"at", at}, {"pass", true}, {"summary", "Done"}, {"report", Json()}})
                  .dump(),
              out),
          "events: null report parses");
    check(out["report"].is(Json::Null), "events: null report stays null");
  }
  // Download and agent progress with real numbers; a bad scope is rejected.
  {
    Json out;
    check(parseBuildEventLine(Json::object({{"type", "progress"},
                                            {"at", at},
                                            {"scope", "download"},
                                            {"label", "m.gguf"},
                                            {"done", 100},
                                            {"total", 200},
                                            {"rate", 50},
                                            {"state", "downloading"},
                                            {"extra", "ignored"}})
                                  .dump(),
                              out),
          "events: download parses");
    check(out["progress"]["scope"].string() == "download" && out["progress"]["done"].integer() == 100 &&
              !out["progress"]["extra"],
          "events: download fields");
    check(parseBuildEventLine(Json::object({{"type", "progress"},
                                            {"at", at},
                                            {"scope", "agent"},
                                            {"done", 2},
                                            {"total", 5},
                                            {"rate", 60000},
                                            {"budgetMs", 5400000}})
                                  .dump(),
                              out),
          "events: agent progress parses");
    check(!parseBuildEventLine(Json::object({{"type", "progress"}, {"at", at}, {"scope", "timer"}}).dump(), out),
          "events: bad scope rejected");
    check(parseBuildEventLine(
              Json::object({{"type", "progress"}, {"at", at}, {"scope", "download"}, {"done", "half"}}).dump(), out),
          "events: bad number dropped");
    check(out["progress"]["scope"].string() == "download" && !out["progress"]["done"], "events: only scope kept");
  }
  // A live gate event parses; a bad one is rejected.
  {
    Json out;
    check(parseBuildEventLine(Json::object({{"type", "gate"},
                                            {"at", at},
                                            {"id", "load"},
                                            {"status", "start"},
                                            {"index", 2},
                                            {"total", 8},
                                            {"detail", "Loading 12 s"},
                                            {"elapsedSec", 12},
                                            {"extra", "ignored"}})
                                  .dump(),
                              out),
          "events: gate start parses");
    check(out["gate"]["id"].string() == "load" && out["gate"]["elapsedSec"].integer() == 12, "events: gate fields");
    check(!parseBuildEventLine(Json::object({{"type", "gate"},
                                             {"at", at},
                                             {"id", "load"},
                                             {"status", "start"},
                                             {"index", 8},
                                             {"total", 8}})
                                   .dump(),
                               out),
          "events: index past total rejected");
    check(!parseBuildEventLine(Json::object({{"type", "gate"},
                                             {"at", at},
                                             {"id", "load"},
                                             {"status", "maybe"},
                                             {"index", 0},
                                             {"total", 8}})
                                   .dump(),
                               out),
          "events: bad status rejected");
    check(!parseBuildEventLine(Json::object({{"type", "gate"},
                                             {"at", at},
                                             {"id", ""},
                                             {"status", "start"},
                                             {"index", 0},
                                             {"total", 8}})
                                   .dump(),
                               out),
          "events: empty id rejected");
    check(!parseBuildEventLine(Json::object({{"type", "gate"},
                                             {"at", at},
                                             {"id", "Load Gate <b>"},
                                             {"status", "start"},
                                             {"index", 0},
                                             {"total", 8}})
                                   .dump(),
                               out),
          "events: html id rejected");
    check(!parseBuildEventLine(Json::object({{"type", "gate"},
                                             {"at", at},
                                             {"id", string(40, 'x')},
                                             {"status", "start"},
                                             {"index", 0},
                                             {"total", 8}})
                                   .dump(),
                               out),
          "events: long id rejected");
    check(parseBuildEventLine(Json::object({{"type", "gate"},
                                            {"at", at},
                                            {"id", "speed"},
                                            {"status", "fail"},
                                            {"index", 5},
                                            {"total", 8},
                                            {"detail", string(5000, 'y')}})
                                  .dump(),
                              out),
          "events: long detail parses");
    check(out["gate"]["detail"].string().size() == 603, "events: detail cut to 600 plus dots");
    check(validGateId("prompt-cache") && !validGateId("Load") && !validGateId(string(33, 'a')),
          "events: gate id rule");
  }
  // Report files list newest first; path names are rejected.
  {
    const Json older = summarizeReport(
        "gemma-4-26b-a4b-fast-2026-01-01T00-00-00-000Z.json",
        "{\"recipe\":\"gemma-4-26b-a4b-fast\",\"startedAt\":\"2026-01-01T00:00:00.000Z\","
        "\"finishedAt\":\"2026-01-01T00:10:00.000Z\",\"pass\":false,\"gates\":[]}");
    const Json newer = summarizeReport(
        "gemma-4-26b-a4b-fast-2026-01-02T00-00-00-000Z.json",
        "{\"recipe\":\"gemma-4-26b-a4b-fast\",\"startedAt\":\"2026-01-02T00:00:00.000Z\","
        "\"finishedAt\":\"2026-01-02T00:10:00.000Z\",\"pass\":true,\"gates\":[]}");
    check(older && newer, "events: summaries parse");
    const vector<Json> sorted = sortReports({older, newer});
    check(sorted[0]["pass"].boolean() && !sorted[1]["pass"].boolean(), "events: newest first");
    check(!summarizeReport("../secret.json", "{}"), "events: dot-dot rejected");
    check(!summarizeReport("notes.txt", "{}"), "events: txt rejected");
    check(!summarizeReport("broken.json", "{"), "events: broken json rejected");
    check(reportFileName("r", "2026-01-02T03:04:05.000Z") == "r-2026-01-02T03-04-05-000Z.json", "events: report name");
  }
}
