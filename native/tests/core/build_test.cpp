// Build Mode tests: the launch rules, the build events, the timeline, the journal, the gates, the preset,
// the router helpers, the script path of the loop, the local builder model, the Copilot MCP server and its
// launcher, plus hostile and broken input. Data lives in fresh folders below tmp/, never the user's.
// Exit code = failures.
#include <cstdio>

#include "build/support.h"

int wmain(int argc, wchar_t** argv) {
  if (argc < 2) return 2;
  setTestFolder(argv[1]);
  testLaunch();
  testEvents();
  testTimeline();
  testJournal();
  testPreset();
  testRouterTools();
  testModels();
  testScriptHelpers();
  testGates();
  testStandards();
  testDeploy();
  testBuildCalls();
  testAppCalls();
  testSession();
  testAgentTools();
  testAgentChat();
  testGuided();
  testAgent();
  testRecipeFiles();
  testMcp();
  testCopilot();
  std::printf("%d checks, %d failures\n", checks, failures);
  return failures;
}
