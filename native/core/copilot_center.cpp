// The Copilot Center: providers, repair, the tools file and local installs. The rules live in
// copilot_center_rules.h; this file adds the calls, which close the Copilot app around every change.
#include <algorithm>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "copilot_center_rules.h"
#include "core.h"
#include "logic.h"
#include "routing_rules.h"

using std::string;
using std::wstring;
namespace rules = copilot_center_rules;

namespace core {

namespace {

struct Center {
  std::mutex m;
  std::shared_ptr<os::Cancel> installStop;
  string installTool;
};

wstring homeDir() { return os::env(L"USERPROFILE"); }
wstring mcpConfigPath() { return homeDir() + L"\\.copilot\\mcp-config.json"; }
wstring exampleFile(const Core& c) { return os::join(c.places.repo, L"docs\\examples\\mcp-config.example.json"); }

// What the script printed, for the user; `otherwise` when it said nothing.
string reason(const process::Result& r, const char* otherwise) {
  const string said = app::redact(app::trim(r.started ? r.output : r.error));
  return said.empty() ? otherwise : said;
}

// The downloaded recipe ids: every catalog file present in the models folder. Custom recipes belong to the
// Library and are not counted here yet.
void recipeSets(const Core& c, std::vector<string>& downloaded, std::vector<string>& known) {
  const Settings s = c.settings();
  // The catalog outlives the loop: iterating a temporary's members would dangle.
  const Json catalog = c.catalog();
  for (const Json& recipe : catalog["recipes"].items()) {
    const string id = recipe["id"].string();
    if (!id.empty()) known.push_back(id);
    bool allThere = !recipe["files"].items().empty();
    for (const Json& f : recipe["files"].items()) {
      const wstring path = os::join(os::wide(s.modelsDir), os::wide(f["saveAs"].string()));
      if (static_cast<double>(os::fileSize(path)) != f["size"].number()) allThere = false;
    }
    if (allThere) downloaded.push_back(id);
  }
}

Json providers(Core& c) {
  const auto problem = [](const string& error) {
    return Json::object({{"ok", false}, {"missing", false}, {"providers", Json::array()}, {"error", error}});
  };
  if (!os::isFile(copilotDatabase())) {
    return Json::object({{"ok", true}, {"missing", true}, {"providers", Json::array()}, {"error", Json()}});
  }
  process::Result run;
  try {
    run = c.python("copilot_provider.py", {L"--list", L"--db", copilotDatabase()}, 60000);
  } catch (const os::Failure& e) {
    return problem(e.what());
  }
  if (!run.ok()) return problem(reason(run, "Could not read the Copilot provider list."));
  const rules::ParsedProviders parsed = rules::parseProviderList(run.output);
  if (!parsed.ok) return problem(parsed.error);
  std::vector<string> downloaded, known;
  recipeSets(c, downloaded, known);
  const string routerV1 = "http://127.0.0.1:" + std::to_string(c.settings().routerPort) + "/v1";
  const std::vector<rules::DecoratedProvider> decorated =
      rules::decorateProviders(parsed.providers, routerV1, downloaded, known);
  Json list = Json::array();
  for (const rules::DecoratedProvider& d : decorated) {
    Json models = Json::array();
    for (const rules::ProviderModel& m : d.base.models) {
      Json model = Json::object(
          {{"modelId", m.modelId}, {"displayName", m.displayName}, {"vision", m.vision}});
      if (m.hasMaxPrompt) model.set("maxPrompt", m.maxPrompt);
      models.push(std::move(model));
    }
    list.push(Json::object({{"id", d.base.id},
                            {"name", d.base.name},
                            {"baseUrl", d.base.baseUrl.empty() ? Json() : Json(d.base.baseUrl)},
                            {"models", std::move(models)},
                            {"pointsAtRouter", d.pointsAtRouter},
                            {"recipeDownloaded", d.recipeDownloaded},
                            {"knownRecipe", d.knownRecipe}}));
  }
  return Json::object(
      {{"ok", true}, {"missing", false}, {"providers", std::move(list)}, {"error", Json()}});
}

string readRecommended(const Core& c, Json& servers) {
  string raw;
  Json file;
  if (!os::readFile(exampleFile(c), raw, 1 << 20) || !Json::parse(raw, file))
    return "The example tools file could not be read.";
  if (!file["mcpServers"].is(Json::Object)) return "The example tools file has no mcpServers object.";
  servers = file["mcpServers"];
  return {};
}

}  // namespace

wstring copilotDatabase() { return homeDir() + L"\\.copilot\\data.db"; }

rules::Guard copilotGuard(Core& c) {
  rules::Guard g;
  g.running = [&c] { return c.ask("copilot:status")["running"].boolean(); };
  g.close = [&c] { return c.ask("copilot:close")["ok"].boolean(true); };
  g.open = [&c] { return c.ask("copilot:open")["ok"].boolean(true); };
  return g;
}

void addCopilotCenter(Core& c) {
  const auto state = std::make_shared<Center>();

  c.on("copilot-center:providers", [&c](const Args&) { return providers(c); });

  c.on("copilot-center:remove", [&c](const Args& a) {
    const string id = arg(a, 0).string();
    if (!rules::validProviderId(id)) return Json::object({{"ok", false}, {"error", "Choose a provider to remove."}});
    // Looked up first, so the user's Copilot app is not closed for something that cannot work.
    const Json now = providers(c);
    if (!now["ok"].boolean()) return Json::object({{"ok", false}, {"error", now["error"]}});
    const auto& list = now["providers"].items();
    if (std::none_of(list.begin(), list.end(), [&](const Json& p) { return p["id"].string() == id; })) {
      return Json::object({{"ok", false}, {"error", "That provider is not in the list any more."}});
    }
    bool reopened = false;
    process::Result run;
    try {
      run = rules::withCopilotClosed(copilotGuard(c), [&] {
        return c.python("copilot_provider.py", {L"--remove", L"--id", os::wide(id), L"--db", copilotDatabase()}, 60000);
      }, reopened);
    } catch (const os::Failure& e) {
      return Json::object({{"ok", false}, {"error", e.what()}});
    }
    if (!run.ok()) {
      return Json::object({{"ok", false}, {"error", reason(run, "Could not remove that provider.")},
          {"reopened", reopened}});
    }
    return Json::object({{"ok", true}, {"detail", app::redact(run.output)}, {"reopened", reopened}});
  });

  c.on("copilot-center:repair-all", [&c](const Args&) {
    std::vector<string> downloaded, known;
    recipeSets(c, downloaded, known);
    if (downloaded.empty()) return Json::object({{"ok", false}, {"error", "No downloaded recipe to add."}});
    // How long a chat the Auto model takes follows from the downloaded models, so it is written again too.
    if (c.ask("copilot:auto-status")["on"].boolean()) downloaded.push_back(routing_rules::kAutoModelId);
    bool reopened = false;
    std::vector<std::pair<string, int>> results;
    try {
      // The provider script refuses while the app runs: close it first, and open it again afterwards.
      rules::withCopilotClosed(copilotGuard(c), [&] {
        for (const string& id : downloaded) {
          const int code = c.script("Add-Copilot-Provider.ps1", {"-Recipe", id});
          results.push_back({id, code});
          if (code != 0) break;
        }
        return 0;
      }, reopened);
    } catch (const os::Failure& e) {
      return Json::object({{"ok", false}, {"error", e.what()}});
    }
    Json list = Json::array();
    for (const auto& [id, code] : results) list.push(Json::object({{"id", id}, {"code", code}}));
    for (const auto& [id, code] : results) {
      if (code != 0)
        return Json::object(
            {{"ok", false}, {"error", "Could not add " + id + "."}, {"results", list}, {"reopened", reopened}});
    }
    return Json::object({{"ok", true}, {"results", list}, {"reopened", reopened}});
  });

  c.on("copilot-center:tools", [&c](const Args&) {
    Json servers = Json::object();
    if (string error = readRecommended(c, servers); !error.empty())
      return Json::object(
          {{"ok", false}, {"error", error}, {"servers", Json::object()}, {"names", Json::array()}});
    const rules::ReadMcp current = rules::readMcpText(mcpConfigPath());
    Json parsed;
    if (!current.missing && current.error.empty()) Json::parse(current.text, parsed);
    Json names = Json::array();
    for (const string& name : rules::serverNames(parsed)) names.push(name);
    return Json::object({{"ok", true},
                         {"error", current.error.empty() ? Json() : Json(current.error)},
                         {"missing", current.missing && current.error.empty()},
                         {"names", names},
                         {"servers", servers}});
  });

  c.on("copilot-center:mcp-add", [&c](const Args& a) {
    Json servers = Json::object();
    if (string error = readRecommended(c, servers); !error.empty())
      return Json::object({{"ok", false}, {"error", error}});
    const string id = arg(a, 0).string();
    if (!servers[id]) return Json::object({{"ok", false}, {"error", "That tool is not in the example config."}});
    bool reopened = false;
    rules::AppliedMcp merged;
    try {
      const auto guarded = rules::withCopilotClosed(copilotGuard(c), [&] {
        Json one = Json::object();
        one.set(id, servers[id]);
        return rules::applyMcpMerge(mcpConfigPath(), one);
      }, reopened);
      merged = guarded;
    } catch (const os::Failure& e) {
      return Json::object({{"ok", false}, {"error", e.what()}});
    }
    if (!merged.ok) return Json::object({{"ok", false}, {"error", merged.error}});
    Json added = Json::array(), kept = Json::array();
    for (const string& name : merged.added) added.push(name);
    for (const string& name : merged.keptUser) kept.push(name);
    return Json::object({{"ok", true},
                         {"changed", merged.changed},
                         {"backup", merged.backup.empty() ? Json() : Json(os::utf8(merged.backup))},
                         {"added", added},
                         {"keptUser", kept},
                         {"reopened", reopened}});
  });

  c.on("copilot-center:install", [&c, state](const Args& a) {
    const string tool = arg(a, 0).string();
    std::vector<wstring> args;
    if (!rules::installArgs(tool, args))
      return Json::object({{"ok", false}, {"error", "That install is not one of the local tools."}});
    {
      std::lock_guard lock(state->m);
      if (state->installStop) return Json::object({{"ok", false}, {"error", "An install is already running."}});
      state->installStop = std::make_shared<os::Cancel>();
      state->installTool = tool;
    }
    const wstring uv = process::findOnPath(L"uv");
    if (uv.empty()) {
      std::lock_guard lock(state->m);
      state->installStop.reset();
      return Json::object({{"ok", false}, {"error", "uv was not found, so nothing was installed."}});
    }
    std::vector<wstring> command{uv};
    command.insert(command.end(), args.begin(), args.end());
    process::Options options;
    options.line = [&](std::string_view line) {
      // Secrets never reach the page: the tool prints its own commands back.
      c.push("copilot-center:install-log",
             Json::object({{"tool", tool}, {"line", app::redact(line)}, {"done", false}, {"code", Json()}}));
    };
    {
      std::lock_guard lock(state->m);
      options.cancel = state->installStop ? *state->installStop : os::Cancel();
    }
    const process::Result r = process::run(command, 0, options);
    int code = r.started ? r.code : 1;
    {
      std::lock_guard lock(state->m);
      state->installStop.reset();
    }
    c.push("copilot-center:install-log",
           Json::object({{"tool", tool}, {"line", ""}, {"done", true}, {"code", code}}));
    if (!r.started) return Json::object({{"ok", false}, {"error", "uv did not start: " + r.error}});
    return Json::object({{"ok", code == 0}, {"code", code}});
  });

  c.on("copilot-center:install-stop", [state](const Args&) {
    std::lock_guard lock(state->m);
    if (!state->installStop) return Json::object({{"ok", false}, {"error", "No install is running."}});
    state->installStop->now();
    return Json::object({{"ok", true}});
  });
}

}  // namespace core
