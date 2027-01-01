// The guided path: the thinking switch, the fix table, and the numbered menu with its picks.
#include "build/support.h"

#include "build/fixes.h"
#include "build/guided.h"

using std::string;
using std::vector;

using namespace core::deploy;

static Json failReport(const string& gate, const string& detail) {
  return Json::object(
      {{"recipe", "test-recipe"},
       {"pass", false},
       {"gates",
        Json::array({Json::object({{"id", gate},
                                   {"status", "fail"},
                                   {"measured", Json::object()},
                                   {"threshold", Json::object()},
                                   {"detail", detail},
                                   {"durationMs", 0}})})}});
}

static void guidedAsk() {
  // No thinking block: thinking stays off and the menu budget is small.
  {
    const GuidedAsk ask = guidedAskParams(Json());
    check(ask.reasoningEffort == "none" && !ask.enableThinking, "guided: ask off by default");
    check(!ask.hasBudget && ask.maxTokens == 200, "guided: ask small budget default");
  }
  {
    const GuidedAsk ask = guidedAskParams(Json::object({{"toggle", true}, {"off", "switch"}}));
    check(ask.reasoningEffort == "none" && !ask.enableThinking, "guided: ask switch off");
    check(!ask.hasBudget && ask.maxTokens == 200, "guided: ask switch budget");
  }
  // The switch is ignored: only a zero token budget ends the think now.
  {
    const GuidedAsk ask = guidedAskParams(Json::object({{"toggle", true}, {"off", "budget"}}));
    check(ask.enableThinking && ask.hasBudget && ask.thinkingBudget == 0, "guided: ask zero budget");
    check(ask.reasoningEffort.empty() && ask.maxTokens == 200, "guided: ask budget shape");
  }
  // Always-thinking models get their lowest real effort and room to think.
  {
    const GuidedAsk ask = guidedAskParams(Json::object(
        {{"toggle", false}, {"efforts", Json::array({Json("none"), Json("minimal"), Json("low")})}}));
    check(ask.reasoningEffort == "minimal" && ask.enableThinking, "guided: ask lowest effort");
    check(!ask.hasBudget && ask.maxTokens == 1024, "guided: ask thinking room");
  }
  // No listed levels: no effort is sent, but the room stays.
  {
    const GuidedAsk ask = guidedAskParams(Json::object({{"toggle", false}}));
    check(ask.reasoningEffort.empty() && ask.enableThinking, "guided: ask no levels");
    check(!ask.hasBudget && ask.maxTokens == 1024, "guided: ask no levels room");
  }
}

static void guidedFixTable() {
  // Router with an older presets copy: reload first, restart kept, tried ones gone.
  {
    const Json rep = failReport("router",
                                "Router failed: /health is ok, but x is not listed by GET /models. It is in "
                                "config/local-models.ini, so the running router has an older copy of that file.");
    const MatchedFixes first = matchFixes(rep, {});
    check(first.gate == "router", "guided: match names the gate");
    check(first.fixes.size() == 2 && first.fixes[0].id == "router-reload" &&
              first.fixes[1].id == "router-restart",
          "guided: match reload then restart");
    check(first.fixes[0].autoApply, "guided: match reload is auto");
    const MatchedFixes second = matchFixes(rep, {{"router-reload", "start_router (no change)"}});
    check(second.fixes.size() == 1 && second.fixes[0].id == "router-restart",
          "guided: match drops tried");
    const MatchedFixes empty = matchFixes(rep, {{"router-reload", "x"}, {"router-restart", "y"}});
    check(empty.fixes.empty(), "guided: match empty when all tried");
  }
  // Files: a dropped connection retries the resume; a short file redownloads.
  {
    const MatchedFixes retry = matchFixes(
        failReport("files", "download_recipe failed: Get-Model.ps1 failed. m.gguf: no data arrived in 10 tries "
                             "in a row (last curl exit 28, HTTP 200)."),
        {});
    check(retry.fixes.size() == 2 && retry.fixes[0].id == "files-resume-download" &&
              retry.fixes[0].autoApply,
          "guided: match resume download");
    check(!retry.fixes[1].stop.empty(), "guided: match retry ends in stop");
    const MatchedFixes missing =
        matchFixes(failReport("files", "m.gguf is 10 bytes and the catalog size is 20."), {});
    check(missing.fixes.size() == 1 && missing.fixes[0].id == "files-download" &&
              missing.fixes[0].autoApply,
          "guided: match redownload");
    const MatchedFixes disk = matchFixes(failReport("files", "There is not enough disk space."), {});
    check(disk.fixes.size() == 1 && !disk.fixes[0].stop.empty(), "guided: match disk stops");
  }
  // Load out of memory: four shrinking fixes, halving first.
  {
    const MatchedFixes oom =
        matchFixes(failReport("load", "Load failed: x did not load (out of memory, cudaMalloc failed)."), {});
    check(oom.fixes.size() == 4 && oom.fixes[0].id == "load-halve-ctx", "guided: match oom four");
    const MatchedFixes timeout =
        matchFixes(failReport("load", "Load failed: x Timed out after 300 s."), {});
    check(timeout.fixes.size() == 1 && timeout.fixes[0].id == "load-retry" &&
              timeout.fixes[0].autoApply,
          "guided: match load retry");
  }
  // Copilot without a provider: register first, then stop.
  {
    const MatchedFixes copilot =
        matchFixes(failReport("copilot", "Copilot failed: no provider has model id x."), {});
    check(copilot.fixes.size() == 2 && copilot.fixes[0].id == "copilot-register" &&
              copilot.fixes[0].autoApply,
          "guided: match copilot register");
  }
  // Unknown gate id: no candidates at all.
  {
    const MatchedFixes unknown = matchFixes(failReport("nope", "boom"), {});
    check(unknown.gate == "nope" && unknown.fixes.empty(), "guided: match unknown gate empty");
  }
}

static void guidedMenu() {
  Fixture f = makeFixture(L"guided-menu", 9976);
  core::Core core = makeCore(f);
  (void)core;
  const Json recipe = Json::object({{"id", "test-recipe"}, {"title", "T"}});
  const Json routerRep = failReport("router", "Router failed: older copy.");
  const Json loadRep = failReport("load", "Load failed: out of memory.");
  const MatchedFixes oom = matchFixes(loadRep, {});
  const MatchedFixes routerFixes = matchFixes(routerRep, {});
  {
    const GuidedMenu menu = buildGuidedMenu(recipe, loadRep, {}, oom.fixes);
    check(menu.maxChoice == 4, "guided: menu clamps to four");
    check(menu.text == menu.prefix + menu.suffix, "guided: menu text joins parts");
    check(menu.text.find("1. ") != string::npos, "guided: menu numbers entries");
    check(menu.schema["json_schema"]["name"].string() == "build_choice",
          "guided: menu carries the choice schema");
    const GuidedPick ok = parseGuidedPick("{\"choice\": 2, \"why\": \"Smaller batches.\"}", oom.fixes);
    check(ok.valid && !ok.stop && ok.fixId == oom.fixes[1].id, "guided: pick parses");
    check(!parseGuidedPick("{\"choice\": 9, \"why\": \"x\"}", oom.fixes).valid,
          "guided: pick rejects range");
    check(!parseGuidedPick("not json", oom.fixes).valid, "guided: pick rejects prose");
    check(!parseGuidedPick("{\"choice\": 1}", oom.fixes).valid, "guided: pick needs why");
    const GuidedPick think =
        parseGuidedPick("<think>hmm</think>{\"choice\": 1, \"why\": \"fits\"}", oom.fixes);
    check(think.valid && think.fixId == oom.fixes[0].id, "guided: pick skips think block");
  }
  {
    const GuidedPick stop =
        parseGuidedPick("{\"choice\": 1, \"why\": \"stop\"}",
                        matchFixes(failReport("quality", "Quality failed: get_weather was not called."),
                                   {})
                            .fixes);
    check(!stop.valid && stop.stop && !stop.stopText.empty(), "guided: pick stop ends");
  }
  {
    const GuidedMenu first = buildGuidedMenu(recipe, routerRep, {}, routerFixes.fixes);
    const GuidedMenu second = buildGuidedMenu(
        recipe, loadRep, {{"router-reload", "start_router (still not listed)"}}, routerFixes.fixes);
    check(first.maxChoice == 2 && second.maxChoice == 2, "guided: menu two picks");
    check(first.prefix == second.prefix, "guided: menu prefix stable");
    check(first.suffix != second.suffix, "guided: menu suffix moves");
    check(first.text.find("\"router\"") != string::npos, "guided: menu names the gate");
    const string longDetail = "Quality failed: " + string(2000, 'x');
    const GuidedMenu clipped =
        buildGuidedMenu(recipe, failReport("quality", longDetail), {}, routerFixes.fixes);
    check(clipped.text.size() < longDetail.size(), "guided: menu trims long detail");
    check(clipped.text.find("xxx...") != string::npos, "guided: menu trim marker");
  }
}

static void guidedSchema() {
  // choiceSchema itself is internal; the menu carries its schema, so read it there.
  CandidateFix a, b, c;
  a.id = "a";
  b.id = "b";
  c.id = "c";
  const Json recipe = Json::object({{"id", "test-recipe"}, {"title", "T"}});
  const GuidedMenu menu =
      buildGuidedMenu(recipe, failReport("load", "Load failed: out of memory."), {}, {a, b, c});
  check(menu.maxChoice == 3, "loop: menu of three carries three choices");
  const Json schema = menu.schema;
  check(schema["type"].string() == "json_schema", "loop: choice schema is a json_schema");
  check(schema["json_schema"]["name"].string() == "build_choice",
        "loop: choice schema names build_choice");
  check(schema["json_schema"]["strict"].boolean(false), "loop: choice schema is strict");
  const Json inner = schema["json_schema"]["schema"];
  check(inner["type"].string() == "object", "loop: choice schema wraps an object");
  check(inner["properties"]["choice"]["type"].string() == "integer",
        "loop: choice field is an integer");
  check(inner["properties"]["choice"]["minimum"].number(0) == 1.0 &&
            inner["properties"]["choice"]["maximum"].number(0) == 3.0,
        "loop: choice field spans 1..maxChoice");
  check(inner["properties"]["why"]["minLength"].number(0) == 1.0 &&
            inner["properties"]["why"]["maxLength"].number(0) == 200.0,
        "loop: why field is 1..200 chars");
  bool required = false;
  if (inner["required"].is(Json::Array)) {
    bool hasChoice = false, hasWhy = false;
    for (const Json& name : inner["required"].items()) {
      if (name.string() == "choice") hasChoice = true;
      if (name.string() == "why") hasWhy = true;
    }
    required = hasChoice && hasWhy;
  }
  check(required, "loop: choice schema requires choice and why");
  check(inner["additionalProperties"].boolean(true) == false,
        "loop: choice schema takes no extra properties");
}

void guidedEmptyAndBrokenAnswers() {
  // Router-free except the scripted loopback: the builder files are on disk and the router
  // answers, so the attempt reaches the chat turn and only the answer shape matters.
  ScriptedRouter scripted;
  scripted.streamChat = true;
  scripted.emptyAnswer = true;
  check(scripted.start(), "guided: answer router starts");
  Fixture f = makeFixture(L"guided-empty", scripted.router.port);
  core::Core core = makeCore(f);
  put(os::join(f.models, L"m.gguf"), "test");
  AttemptContext context{};
  vector<string> logLines;
  auto log = [&](const string& line) { logLines.push_back(line); };
  {
    const GuidedAttempt ran = runGuidedAttempt(
        core, scripted.router.port, "test-recipe", "test-recipe",
        failReport("load", "Load failed: x did not load (out of memory, cudaMalloc failed)."), {},
        60000, log, context);
    check(ran.outcome == "stopped", "guided: empty answer stops the attempt");
    check(ran.summary.find("empty answer") != string::npos, "guided: empty answer words");
    check(ran.toolCalls == 0, "guided: empty answer runs no tool");
  }
  {
    scripted.emptyAnswer = false;
    scripted.chatMode = "rubbish";
    const GuidedAttempt ran = runGuidedAttempt(
        core, scripted.router.port, "test-recipe", "test-recipe",
        failReport("load", "Load failed: x did not load (out of memory, cudaMalloc failed)."), {},
        60000, log, context);
    check(ran.outcome == "stopped", "guided: broken answer stops the attempt");
    check(ran.summary.find("could not be reached") != string::npos, "guided: broken answer words");
  }
  scripted.finish();
}

void testGuided() {
  guidedAsk();
  guidedFixTable();
  guidedMenu();
  guidedSchema();
  guidedEmptyAndBrokenAnswers();
}
