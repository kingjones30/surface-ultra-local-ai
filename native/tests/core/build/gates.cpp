// The gates and their standards.
#include "build/support.h"

#include "copilot_center_rules.h"

using std::string;
using std::vector;
using std::wstring;

static core::deploy::GateCtx makeCtx(core::Core& core, const Json& recipe, int routerPort) {
  core::deploy::GateCtx ctx;
  ctx.core = &core;
  ctx.recipe = recipe;
  ctx.standard = core::deploy::loadStandard(core, recipe["id"].string());
  ctx.healthMs = 2000;
  ctx.modelsMs = 2000;
  ctx.chatMs = 2000;
  ctx.longMs = 3000;
  ctx.loadPollMs = 20;
  (void)routerPort;
  return ctx;
}

void testGates() { 
   using namespace core::deploy;
  // Files: missing, wrong size, wrong hash, then matched with the cached hash.
  {
    Fixture f = makeFixture(L"gates-files", 9961);
    core::Core core = makeCore(f);
    GateCtx ctx = makeCtx(core, testRecipe(), 9961);
    Json missing = runGateSet(ctx, {"files"});
    check(!missing["pass"].boolean()
        && missing["gates"].items()[0]["detail"].string().find("is missing") != string::npos,
          "gates: files missing");
    put(os::join(f.models, L"m.gguf"), "wrong size content here");
    Json sized = runGateSet(ctx, {"files"});
    check(!sized["pass"].boolean() &&
              sized["gates"].items()[0]["detail"].string().find("catalog size") != string::npos,
          "gates: files size");
    put(os::join(f.models, L"m.gguf"), "nope");
    Json hashed = runGateSet(ctx, {"files"});
    check(!hashed["pass"].boolean() &&
              hashed["gates"].items()[0]["detail"].string().find("SHA-256") != string::npos,
          "gates: files hash");
    Sleep(40);  // a fingerprint is kept for a size and a time: the next file must have a time of its own
    put(os::join(f.models, L"m.gguf"), "test");
    Json passed = runGateSet(ctx, {"files"});
    check(passed["pass"].boolean() && passed["gates"].items()[0]["detail"].string().find("matched") != string::npos,
          "gates: files pass");
    string cache;
    check(os::readFile(os::join(f.repo, L"builder\\state\\hash-cache.json"), cache, 1 << 20) &&
              cache.find("9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08") != string::npos,
          "gates: hash cached");
    const Json cached = runGateSet(ctx, {"files"});
    check(cached["pass"].boolean(), "gates: files pass from cache");
  }
  // Router: down, refused, wrong recipe, and ok.
  {
    ScriptedRouter scripted;
    check(scripted.start(), "gates: router starts");
    Fixture f = makeFixture(L"gates-router", scripted.router.port);
    core::Core core = makeCore(f);
    GateCtx ctx = makeCtx(core, testRecipe(), scripted.router.port);
    Json up = runGateSet(ctx, {"router"});
    check(up["pass"].boolean(), "gates: router pass");
    scripted.healthMode = "500";
    Json down = runGateSet(ctx, {"router"});
    check(!down["pass"].boolean() &&
              down["gates"].items()[0]["detail"].string().find("returned HTTP 500") != string::npos,
          "gates: router health down");
    scripted.healthMode = "";
    scripted.modelsMode = "missing";
    Json absent = runGateSet(ctx, {"router"});
    check(!absent["pass"].boolean() &&
              absent["gates"].items()[0]["detail"].string().find("not in config/local-models.ini") != string::npos,
          "gates: router recipe absent");
    put(os::join(f.repo, L"config\\local-models.ini"), "[test-recipe]\n");
    Json stale = runGateSet(ctx, {"router"});
    check(!stale["pass"].boolean() &&
              stale["gates"].items()[0]["detail"].string().find("older copy") != string::npos,
          "gates: router stale presets");
    scripted.modelsMode = "";
    const int free = scripted.router.port;
    scripted.finish();
    Fixture f2 = makeFixture(L"gates-refused", free);
    core::Core core2 = makeCore(f2);
    GateCtx ctx2 = makeCtx(core2, testRecipe(), free);
    Json refused = runGateSet(ctx2, {"router"});
    check(!refused["pass"].boolean() &&
              refused["gates"].items()[0]["detail"].string().find("did not answer") != string::npos,
          "gates: router refused");
  }
  // Load: already loaded, through POST, failed, missing, and the timeout.
  {
    ScriptedRouter scripted;
    check(scripted.start(), "gates: load router starts");
    Fixture f = makeFixture(L"gates-load", scripted.router.port);
    core::Core core = makeCore(f);
    GateCtx ctx = makeCtx(core, testRecipe(), scripted.router.port);
    // Load needs the router first, like the standard order.
    const auto loadOnly = [&](const Json& report) { return report["gates"].items()[1]; };
    check(runGateSet(ctx, {"router", "load"})["pass"].boolean(), "gates: load already");
    scripted.loadState = "loading";
    scripted.loadedPosted = false;
    Json loaded = runGateSet(ctx, {"router", "load"});
    check(loaded["pass"].boolean() && scripted.loadedPosted, "gates: load through post");
    scripted.loadState = "missing-model";
    Json missing = runGateSet(ctx, {"router", "load"});
    check(!missing["pass"].boolean() &&
              loadOnly(missing)["detail"].string().find("has no model") != string::npos,
          "gates: load missing model");
    const Json after = runGateSet(ctx, {"router", "load", "chat", "quality"});
    check(after["gates"].items()[2]["status"].string() == "skip" && after["gates"].items()[3]["status"].string() == "skip",
          "gates: nothing is asked of a model that did not load");
    scripted.loadState = "loading";
    scripted.loadStuck = true;
    Json standard = loadStandard(core, "test-recipe");
    standard.set("loadTimeoutSec", static_cast<double>(0));
    ctx.standard = standard;
    Json timed = runGateSet(ctx, {"router", "load"});
    check(!timed["pass"].boolean() &&
              loadOnly(timed)["detail"].string().find("within 0 s") != string::npos,
          "gates: load timeout");
    // Progress events carry the elapsed load time.
    ctx.standard = loadStandard(core, "test-recipe");
    scripted.loadStuck = false;
    scripted.loadState = "loaded";
    vector<Json> progress;
    ctx.onGate = [&](const Json& event) { progress.push_back(event); };
    check(runGateSet(ctx, {"router", "load"})["pass"].boolean(), "gates: load progress pass");
    bool loadStart = false;
    for (const Json& event : progress) {
      if (event["id"].string() == "load" && event["status"].string() == "start" &&
          event["index"].integer() == 1 && event["total"].integer() == 2)
        loadStart = true;
    }
    check(loadStart, "gates: load progress shape");
    scripted.finish();
  }
  // Chat: text, empty, HTTP error, and rubbish.
  {
    ScriptedRouter scripted;
    check(scripted.start(), "gates: chat router starts");
    Fixture f = makeFixture(L"gates-chat", scripted.router.port);
    core::Core core = makeCore(f);
    GateCtx ctx = makeCtx(core, testRecipe(), scripted.router.port);
    check(runGateSet(ctx, {"chat"})["pass"].boolean(), "gates: chat pass");
    scripted.chatMode = "500";
    check(!runGateSet(ctx, {"chat"})["pass"].boolean(), "gates: chat http error");
    scripted.chatMode = "rubbish";
    const Json rubbish = runGateSet(ctx, {"chat"});
    check(!rubbish["pass"].boolean() &&
              rubbish["gates"].items()[0]["detail"].string().find("empty text") != string::npos,
          "gates: chat rubbish");
    scripted.chatMode = "";
    scripted.finish();
  }
  // Prompt cache: reused, below the bar, missing usage, the cache_n variant, and a dead turn.
  {
    ScriptedRouter scripted;
    check(scripted.start(), "gates: cache router starts");
    Fixture f = makeFixture(L"gates-cache", scripted.router.port);
    core::Core core = makeCore(f);
    core::deploy::GateCtx ctx = makeCtx(core, testRecipe(), scripted.router.port);
    const Json pass = runGateSet(ctx, {"prompt-cache"});
    check(pass["pass"].boolean() &&
              pass["gates"].items()[0]["detail"].string().find("reused 360 tokens") != string::npos,
          "gates: cache pass");
    // A stingy server reports 10 reused tokens: below 90 % of 400.
    scripted.cacheMode = "stingy";
    const Json stingy = runGateSet(ctx, {"prompt-cache"});
    check(!stingy["pass"].boolean() &&
              stingy["gates"].items()[0]["detail"].string().find("below 90% of") != string::npos,
          "gates: cache fail");
    scripted.cacheMode = "no-usage";
    check(!runGateSet(ctx, {"prompt-cache"})["pass"].boolean(), "gates: cache no usage fails");
    scripted.cacheMode = "cache-n";
    check(runGateSet(ctx, {"prompt-cache"})["pass"].boolean(), "gates: cache_n passes");
    scripted.cacheMode = "turn1-500";
    const Json dead = runGateSet(ctx, {"prompt-cache"});
    check(!dead["pass"].boolean() &&
              dead["gates"].items()[0]["detail"].string().find("turn 1 returned HTTP 500") != string::npos,
          "gates: cache dead turn");
    scripted.finish();
  }
  // A refused chat answer, a slow speed reading, and the strict switch.
  {
    ScriptedRouter scripted;
    scripted.chatMode = "hang";
    check(scripted.start(), "gates: hang router starts");
    Fixture f = makeFixture(L"gates-hang", scripted.router.port);
    core::Core core = makeCore(f);
    core::deploy::GateCtx ctx = makeCtx(core, testRecipe(), scripted.router.port);
    ctx.chatMs = 500;
    const Json slow = runGateSet(ctx, {"chat"});
    check(!slow["pass"].boolean() && slow["gates"].items()[0]["detail"].string().find("did not answer") != string::npos,
          "gates: chat hang fails");
    scripted.finish();
  }
  // Speed: above the bar, below it as a warning, and below it as a failure when strict.
  {
    ScriptedRouter scripted;
    check(scripted.start(), "gates: speed router starts");
    Fixture f = makeFixture(L"gates-speed", scripted.router.port);
    core::Core core = makeCore(f);
    core::deploy::GateCtx ctx = makeCtx(core, testRecipe(), scripted.router.port);
    // Speed needs load first, like the standard order.
    const vector<string> order = {"router", "load", "speed"};
    const auto speedOnly = [&](const Json& report) { return report["gates"].items()[2]; };
    const Json fast = runGateSet(ctx, order);
    check(fast["pass"].boolean() &&
              speedOnly(fast)["detail"].string().find("60 tok/s (bar 35)") != string::npos,
          "gates: speed pass");
    scripted.benchTokS = 20;
    const Json slow = runGateSet(ctx, order);
    check(slow["pass"].boolean() && speedOnly(slow)["status"].string() == "warn" &&
              speedOnly(slow)["detail"].string().find("not counted as a failure") != string::npos,
          "gates: speed warn");
    ctx.strictSpeed = true;
    const Json strict = runGateSet(ctx, order);
    check(!strict["pass"].boolean(), "gates: strict speed fails");
    ctx.strictSpeed = false;
    scripted.benchTokS = 60;
    scripted.benchNoTimings = true;
    const Json blind = runGateSet(ctx, order);
    check(!blind["pass"].boolean() &&
              speedOnly(blind)["detail"].string().find("prose request failed") != string::npos,
          "gates: speed no timings fails");
    scripted.benchNoTimings = false;
    ctx.standard.set("expectedTokS", Json());
    check(runGateSet(ctx, order)["pass"].boolean(), "gates: unjudged speed passes");
    scripted.finish();
  }
  // Quality: fixed answers, the vision need, and the tool call.
  {
    ScriptedRouter scripted;
    check(scripted.start(), "gates: quality router starts");
    Fixture f = makeFixture(L"gates-quality", scripted.router.port);
    core::Core core = makeCore(f);
    core::deploy::GateCtx ctx = makeCtx(core, testRecipe(), scripted.router.port);
    const Json pass = runGateSet(ctx, {"quality"});
    check(pass["pass"].boolean() && pass["gates"].items()[0]["measured"]["vision"].string() == "skip",
          "gates: quality pass without vision");
    scripted.fixedAnswer = "nothing here";
    const Json wrong = runGateSet(ctx, {"quality"});
    check(!wrong["pass"].boolean() &&
              wrong["gates"].items()[0]["detail"].string().find("did not match") != string::npos,
          "gates: quality fixed fails");
    scripted.fixedAnswer = "Pong.";
    scripted.toolOk = false;
    check(!runGateSet(ctx, {"quality"})["pass"].boolean(), "gates: quality tool fails");
    scripted.toolOk = true;
    // A recipe with a vision file needs the vision image on this PC.
    Json withVision = testRecipe();
    Json files = withVision["files"];
    files.push(Json::object({{"role", "mmproj"},
                             {"repo", "org/Model"},
                             {"path", "m-mmproj.gguf"},
                             {"saveAs", "m-mmproj.gguf"},
                             {"size", 1},
                             {"sha256", string(64, 'd')}}));
    withVision.set("files", files);
    ctx.recipe = withVision;
    const Json noImage = runGateSet(ctx, {"quality"});
    check(!noImage["pass"].boolean() &&
              noImage["gates"].items()[0]["detail"].string().find("builder/assets/heron-6274.png is missing") !=
                  string::npos,
          "gates: vision missing image");
    put(os::join(f.repo, L"builder\\assets\\heron-6274.png"), string("\x89PNG\r\n\x1a\n", 8));
    check(runGateSet(ctx, {"quality"})["pass"].boolean(), "gates: vision pass");
    scripted.visionAnswer = "a cat";
    check(!runGateSet(ctx, {"quality"})["pass"].boolean(), "gates: vision wrong text");
    scripted.finish();
  }
  // A long answer ends by length; then the router still answers.
  {
    ScriptedRouter scripted;
    check(scripted.start(), "gates: long router starts");
    Fixture f = makeFixture(L"gates-long", scripted.router.port);
    core::Core core = makeCore(f);
    core::deploy::GateCtx ctx = makeCtx(core, testRecipe(), scripted.router.port);
    const Json pass = runGateSet(ctx, {"long-answer"});
    check(pass["pass"].boolean() &&
              pass["gates"].items()[0]["detail"].string().find("finish_reason is length") != string::npos,
          "gates: long pass");
    scripted.longReason = "stop";
    check(runGateSet(ctx, {"long-answer"})["pass"].boolean(), "gates: long stop pass");
    scripted.longReason = "content_filter";
    const Json cut = runGateSet(ctx, {"long-answer"});
    check(!cut["pass"].boolean() &&
              cut["gates"].items()[0]["detail"].string().find("finish_reason is content_filter") != string::npos,
          "gates: long cut fails");
    scripted.longReason = "length";
    scripted.healthMode = "down";
    const Json sick = runGateSet(ctx, {"long-answer"});
    check(!sick["pass"].boolean() && sick["gates"].items()[0]["detail"].string().find("/health did not answer") !=
                                         string::npos,
          "gates: long health fails");
    scripted.finish();
  }
  // The Copilot gate names the missing database, and an unknown gate is refused.
  {
    Fixture f = makeFixture(L"gates-copilot", 9961);
    core::Core core = makeCore(f);
    core::deploy::GateCtx ctx = makeCtx(core, testRecipe(), 9961);
    const wstring home = os::env(L"USERPROFILE");
    SetEnvironmentVariableW(L"USERPROFILE", os::join(os::parent(f.repo), L"home").c_str());
    const Json missing = runGateSet(ctx, {"copilot"});
    SetEnvironmentVariableW(L"USERPROFILE", home.c_str());
    check(!missing["pass"].boolean() &&
              missing["gates"].items()[0]["detail"].string().find("was not found") != string::npos,
          "gates: copilot missing db");
    bool unknown = false;
    try {
      runGateSet(ctx, {"mxc"});
    } catch (const std::exception& e) {
      unknown = string(e.what()).find("Unknown gate 'mxc'") != string::npos;
    }
    check(unknown, "gates: unknown refused");
  }
  // A failed gate stops the gates that need it, and only those.
  {
    ScriptedRouter scripted;
    scripted.healthMode = "500";
    check(scripted.start(), "gates: prereq router starts");
    Fixture f = makeFixture(L"gates-prereq", scripted.router.port);
    put(os::join(f.models, L"m.gguf"), "test");
    core::Core core = makeCore(f);
    core::deploy::GateCtx ctx = makeCtx(core, testRecipe(), scripted.router.port);
    vector<string> ids = {"files", "router", "load", "chat"};
    const Json report = runGateSet(ctx, ids);
    const vector<Json>& gates = report["gates"].items();
    check(gates.size() == 4 && gates[0]["status"].string() == "pass" && gates[1]["status"].string() == "fail" &&
              gates[2]["status"].string() == "skip" &&
              gates[2]["detail"].string() == "Not tested: the router does not answer." &&
              gates[3]["detail"].string() ==
                  "Not tested: the router does not answer.",
          "gates: prereq skips");
    check(!report["pass"].boolean(), "gates: prereq report fails");
    scripted.finish();
  }
  // Every gate brackets its run with a start and an end that names the duration.
  {
    ScriptedRouter scripted;
    check(scripted.start(), "gates: order router starts");
    Fixture f = makeFixture(L"gates-order", scripted.router.port);
    put(os::join(f.models, L"m.gguf"), "test");
    core::Core core = makeCore(f);
    core::deploy::GateCtx ctx = makeCtx(core, testRecipe(), scripted.router.port);
    vector<Json> seen;
    ctx.onGate = [&](const Json& event) { seen.push_back(event); };
    const Json report = runGateSet(ctx, {"files", "router"});
    check(report["pass"].boolean() && seen.size() == 4 && seen[0]["status"].string() == "start" &&
              seen[0]["index"].integer() == 0 && seen[1]["status"].string() == "pass" &&
              seen[1]["durationMs"].is(Json::Number) && seen[1]["detail"].is(Json::String) &&
              seen[3]["index"].integer() == 1 && seen[3]["total"].integer() == 2,
          "gates: start then end");
    check(runGateSet(ctx, {"files"})["finishedAt"].is(Json::String), "gates: finished at");
    scripted.finish();
  }
}

void testStandards() { 
   using namespace core::deploy;
  // The recipe wins over the default; the rest stays.
  {
    Fixture f = makeFixture(L"standards-merge", 9961);
    put(os::join(f.repo, L"standards\\recipes\\test-recipe.json"),
        "{\"speedMinRatio\": 0.5, \"quality\": {\"toolCall\": false}}");
    core::Core core = makeCore(f);
    const Json merged = loadStandard(core, "test-recipe");
    check(merged["speedMinRatio"].number() == 0.5 && merged["promptCacheReuseMin"].number() == 0.9 &&
              !merged["quality"]["toolCall"].boolean() && merged["quality"]["vision"].boolean() &&
              gatesBeforeCopilot(merged) ==
                  vector<string>({"files", "router", "load", "chat", "prompt-cache", "speed", "quality",
                                  "long-answer"}),
          "standards: recipe wins");
  }
  // A missing default, a bad value, a bad regex, an unknown gate and a bad id all refuse.
  {
    Fixture f = makeFixture(L"standards-bad", 9961);
    core::Core core = makeCore(f);
    int bad = 0;
    string badDefault = kStandard;
    badDefault.replace(badDefault.find("0.9"), 3, "\"x\"");
    put(os::join(f.repo, L"standards\\default.json"), badDefault);
    try {
      loadStandard(core, "test-recipe");
    } catch (const std::exception& e) {
      bad += string(e.what()).find("must be a finite number") != string::npos ? 1 : 0;
    }
    put(os::join(f.repo, L"standards\\default.json"), kStandard);
    put(os::join(f.repo, L"standards\\recipes\\test-recipe.json"),
        "{\"quality\": {\"fixedAnswers\": [{\"prompt\": \"a\", \"expectRegex\": \"([\"}]}}");
    try {
      loadStandard(core, "test-recipe");
    } catch (...) {
      bad++;
    }
    os::removeFile(os::join(f.repo, L"standards\\recipes\\test-recipe.json"));
    put(os::join(f.repo, L"standards\\recipes\\test-recipe.json"), "{\"gates\": [\"files\", \"mxc\"]}");
    try {
      loadStandard(core, "test-recipe");
    } catch (const std::exception& e) {
      bad += string(e.what()).find("Unknown gate") != string::npos ? 1 : 0;
    }
    try {
      loadStandard(core, "../x");
    } catch (const std::exception& e) {
      bad += string(e.what()).find("Invalid recipe id") != string::npos ? 1 : 0;
    }
    os::removeFile(os::join(f.repo, L"standards\\default.json"));
    try {
      loadStandard(core, "test-recipe");
    } catch (const std::exception& e) {
      bad += string(e.what()).find("Standard not found") != string::npos ? 1 : 0;
    }
    check(bad == 5, "standards: bad files refuse");
    Fixture f2 = makeFixture(L"standards-default", 9961);
    core::Core core2 = makeCore(f2);
    check(loadStandard(core2, "test-recipe")["gates"].items().size() == 9, "standards: default used");
  }
  // The standards this version ships, and what they take for the right answer.
  {
    wchar_t exe[1024]{};
    GetModuleFileNameW(nullptr, exe, 1024);
    const wstring data = freshDir(L"standards-shipped");
    core::Core core({os::parent(exe), data, os::join(os::parent(exe), L"repo"), data});
    int read = 0, asked = 0;
    for (const Json& recipe : core.catalog()["recipes"].items()) {
      const string id = recipe["id"].string();
      try {
        const Json standard = loadStandard(core, id);
        read++;
        for (const Json& q : standard["quality"]["fixedAnswers"].items()) {
          const bool trip = q["prompt"].string().find("trip") != string::npos;
          asked += trip;
          const Pattern right = compileExpect(q["expectRegex"].string());
          if (!trip) continue;
          for (const char* yes : {"It takes 2 hours and 35 minutes.", "**2h 35m**", "2:35", "= 155 min"})
            check(right.in(yes), "standards: " + id + " takes " + yes);
          for (const char* no : {"12 hours 35 minutes", "1155 minutes", "2:350", "3 hours"})
            check(!right.in(no), "standards: " + id + " does not take " + no);
        }
      } catch (const std::exception& e) {
        check(false, "standards: " + id + " can be read: " + e.what());
      }
    }
    check(read > 30 && asked >= read, "standards: all that are shipped can be read, " + std::to_string(read));
  }
}
