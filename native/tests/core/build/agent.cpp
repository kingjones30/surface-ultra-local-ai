// The agent path: the dry-run plan and command words, the builder choice,
// and the disk and fit gates around the download.
#include "build/support.h"

#include "build/agent.h"
#include "build/run.h"

using std::string;
using std::vector;

using namespace core::deploy;

static void agentDryRun() {
  const auto says = [](const DeployOptions& options, const char* words) {
    check(planOf(options).find(words) != string::npos, words);
  };
  const DeployOptions script{"test-recipe", 90, true, false}, stay{"test-recipe", 30, false, false};
  says(script, "files of test-recipe that are missing");
  says(script, "No model repairs it.");
  says(script, "Add the model to GitHub Copilot");
  says(script, "after 90 minutes, undo every change");
  says(stay, "Leave GitHub Copilot as it is.");
  says({"test-recipe", 90, true, false, "", "", "any-model", 5, false},
      "let Copilot repair it (model: any-model), with up to 5 attempts");
  says({"test-recipe", 90, true, false, "builder-model", "guided", "", 1, false},
      "let builder-model repair it, with up to 1 attempt.");
}

static void agentUseShape() {
  {
    AgentOptions options;
    options.recipeId = "test-recipe";
    const AgentUse use = normalizeAgentUse(options);
    check(!use.enabled && use.model.empty(), "agent: use off without builder");
    check(use.agent == "local", "agent: use agent is local");
    check(use.builderMode == "auto", "agent: use defaults to auto");
    check(!use.dryRun, "agent: use dry run off by default");
  }
  {
    AgentOptions options;
    options.builderModel = "builder-12b";
    options.builderMode = "guided";
    const AgentUse use = normalizeAgentUse(options);
    check(use.enabled && use.model == "builder-12b", "agent: use on with builder");
    check(use.builderMode == "guided", "agent: use keeps explicit mode");
  }
  {
    AgentOptions options;
    options.model = "test-recipe";
    options.localAgent = true;
    options.dryRun = true;
    const AgentUse use = normalizeAgentUse(options);
    check(use.enabled && use.model == "test-recipe", "agent: use legacy localAgent");
    check(use.dryRun, "agent: use passes dry run through");
  }
}

static void agentBuilderMode() {
  Fixture f = makeFixture(L"agent-mode", 9972);
  Json tie = testRecipe("builder-tie");
  tie.set("builder", Json::object({{"agent", Json::object({{"score", "9 of 12"}})},
                                   {"guided", Json::object({{"score", "9 of 12"}})}}));
  Json agentWins = testRecipe("builder-agent");
  agentWins.set("builder", Json::object({{"agent", Json::object({{"score", "10 of 12"}})},
                                         {"guided", Json::object({{"score", "8 of 12"}})}}));
  Json guidedWins = testRecipe("builder-guided");
  guidedWins.set("builder", Json::object({{"agent", Json::object({{"score", "8 of 12"}})},
                                          {"guided", Json::object({{"score", "10 of 12"}})}}));
  Json padded = testRecipe("builder-padded");
  padded.set("builder", Json::object({{"agent", Json::object({{"score", " 9 of 12 "}})},
                                      {"guided", Json::object({{"score", "8 of 12"}})}}));
  Json bad = testRecipe("builder-bad");
  bad.set("builder", Json::object({{"agent", Json::object({{"score", "good"}})}}));
  put(os::join(f.install, L"repo\\recipes\\catalog.json"),
      Json::object({{"recipes", Json::array({tie, agentWins, guidedWins, padded, bad, testRecipe()})}})
          .dump());
  core::Core core = makeCore(f);
  // A tie goes agent: it can also handle failures outside the fix table.
  check(resolveBuilderMode(core, "builder-tie") == "agent", "agent: tie goes agent");
  check(resolveBuilderMode(core, "builder-agent") == "agent", "agent: better agent score wins");
  check(resolveBuilderMode(core, "builder-guided") == "guided", "agent: better guided score wins");
  check(resolveBuilderMode(core, "builder-padded") == "agent", "agent: padded score parses");
  check(resolveBuilderMode(core, "builder-bad") == "guided", "agent: unmeasured falls back guided");
  check(resolveBuilderMode(core, "test-recipe") == "guided", "agent: no builder block falls back guided");
}

static void agentFitDisk() {
  {
    Fixture f = makeFixture(L"agent-fit", 9973);
    core::Core core = makeCore(f);
    check(!checkAgentFit(core, "test-recipe", 0).blocked, "agent: fit needs a budget");
    check(!checkAgentFit(core, "missing-recipe", 52.1).blocked, "agent: fit needs a recipe");
  }
  {
    check(!checkAgentDisk("b", -1, 100).blocked, "agent: disk needs a reading");
    check(!checkAgentDisk("b", 3, 0).blocked, "agent: disk needs missing bytes");
    check(!checkAgentDisk("b", 15.0, 10737418240LL).blocked, "agent: disk fits at need plus five");
    const AgentBlock blocked = checkAgentDisk("builder-12b", 3.0, 10737418240LL);
    check(blocked.blocked && blocked.title == "No disk space", "agent: disk title");
    check(blocked.body.find("builder-12b") != string::npos &&
              blocked.body.find("5 GB kept free") != string::npos &&
              blocked.body.find("Nothing was downloaded or changed.") != string::npos,
          "agent: disk body");
  }
}

static void agentBytesToDownload() {
  Fixture f = makeFixture(L"agent-bytes", 9974);
  core::Core core = makeCore(f);
  // test-recipe ships one 4-byte m.gguf; nothing on disk means all of it.
  check(bytesToDownload(core, "test-recipe") == 4, "agent: bytes all missing");
  check(bytesToDownload(core, "missing-recipe") == 0, "agent: bytes unknown recipe");
  put(os::join(f.models, L"m.gguf.part"), "t");
  check(bytesToDownload(core, "test-recipe") == 3, "agent: bytes part resumes");
  put(os::join(f.models, L"m.gguf"), "test");
  check(bytesToDownload(core, "test-recipe") == 0, "agent: bytes full file done");
}

void testAgent() {
  agentDryRun();
  agentUseShape();
  agentBuilderMode();
  agentFitDisk();
  agentBytesToDownload();
}
