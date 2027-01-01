// The list of pages: which file draws which entry of the sidebar.
#include <map>

#include "edition_ui.h"
#include "page.h"

namespace app {

std::unique_ptr<Page> makeHome(App& a);
std::unique_ptr<Page> makeChat(App& a);
std::unique_ptr<Page> makeModels(App& a);
std::unique_ptr<Page> makeDashboard(App& a);
std::unique_ptr<Page> makeSettings(App& a);
std::unique_ptr<Page> makeCheck(App& a);
std::unique_ptr<Page> makeEngine(App& a);
std::unique_ptr<Page> makeWelcome(App& a);
std::unique_ptr<Page> makeEssentials(App& a);
std::unique_ptr<Page> makeCopilot(App& a);
std::unique_ptr<Page> makeVoice(App& a);
std::unique_ptr<Page> makeLibrary(App& a);
std::unique_ptr<Page> makeDocs(App& a);
std::unique_ptr<Page> makeCopilotCenter(App& a);
std::unique_ptr<Page> makeHermes(App& a);
std::unique_ptr<Page> makeMonitor(App& a);
std::unique_ptr<Page> makeBench(App& a);
std::unique_ptr<Page> makeDoctor(App& a);
std::unique_ptr<Page> makeBuild(App& a);
std::unique_ptr<Page> makeRouting(App& a);

std::unique_ptr<Page> makePage(App& a, const std::string& id) {
  using Maker = std::unique_ptr<Page> (*)(App&);
  static const std::map<std::string, Maker> makers = {
      {"home", makeHome},           {"chat", makeChat},         {"models", makeModels},
      {"dashboard", makeDashboard}, {"settings", makeSettings}, {"check", makeCheck},
      {"engine", makeEngine},       {"welcome", makeWelcome},   {"essentials", makeEssentials},
      {"copilot", makeCopilot},     {"voice", makeVoice},         {"library", makeLibrary},
      {"docs", makeDocs},           {"hermes", makeHermes},     {"copilot-center", makeCopilotCenter},
      {"monitor", makeMonitor},     {"bench", makeBench},       {"doctor", makeDoctor},
      {"build", makeBuild},         {"routing", makeRouting},
  };
  const auto maker = makers.find(id);
  return maker == makers.end() ? edition().page(a, id) : maker->second(a);
}

std::unique_ptr<Page> Edition::page(App&, std::string_view) { return nullptr; }

}  // namespace app
