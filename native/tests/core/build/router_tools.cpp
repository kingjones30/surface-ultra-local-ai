// Router start/stop/load helpers.
#include "build/support.h"

using std::string;
using std::vector;
using std::wstring;

void testRouterTools() { 
   using namespace core::deploy;
  // Restart only a running router this repo started after a change, or when asked.
  check(routerRestartPlan(true, true, true, false), "router: change restarts owned");
  check(routerRestartPlan(true, false, true, true), "router: asked restarts owned");
  check(!routerRestartPlan(true, true, false, true), "router: never a foreign router");
  check(!routerRestartPlan(false, true, true, true), "router: nothing to restart");
  check(!routerRestartPlan(true, false, true, false), "router: no change no restart");
  // The router's own arguments, quotes grouped.
  check(commandLineArgs("\"C:\\Program Files\\x\\llama-server.exe\" --models-preset \"C:\\a b\\local-models.ini\" "
                        "--models-max 1") ==
            vector<string>({"C:\\Program Files\\x\\llama-server.exe", "--models-preset", "C:\\a b\\local-models.ini",
                            "--models-max", "1"}),
        "router: quoted split");
  // Owned only when --models-preset itself is this file.
  {
    Fixture f = makeFixture(L"router-preset", 9961);
    const wstring preset = os::join(f.repo, L"config\\local-models.ini");
    put(preset, "; test\n");
    const string owned = "llama-server.exe --port 9930 --models-preset " + os::utf8(preset) + " --models-max 1";
    check(commandOwnsPreset(owned, preset), "router: owns its preset");
    check(!commandOwnsPreset("llama-server.exe --models-preset D:\\other\\local-models.ini --log-file " +
                                 os::utf8(preset),
                             preset),
          "router: log path is not ownership");
    check(!commandOwnsPreset("llama-server.exe --models-preset " + os::utf8(preset) + ".bak", preset),
          "router: backup is not ownership");
    check(!commandOwnsPreset("llama-server.exe --models-preset config\\local-models.ini", preset),
          "router: relative is not ownership");
    check(!commandOwnsPreset("llama-server.exe " + os::utf8(preset), preset), "router: bare path is not ownership");
    check(!commandOwnsPreset("", preset), "router: empty owns nothing");
  }
}
