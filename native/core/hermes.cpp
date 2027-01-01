// Hermes Agent: status from its own CLI, opened by its Store app id. The rules live in hermes_rules.h.
#include <future>
#include <string>
#include <vector>

#include "core.h"
#include "hermes_rules.h"
#include "logic.h"

using std::string;
using std::wstring;
namespace rules = hermes_rules;

namespace core {

namespace {

// The Hermes CLI on PATH: the Store alias is a reparse point, so anything present that is not a folder counts.
wstring findHermesExe() {
  return rules::findHermes(os::env(L"PATH"), [](const wstring& file) {
    const os::FileInfo info = os::info(file);
    return info.there && !info.folder;
  });
}

struct HermesRun {
  int code = 1;
  string text;
};

// Both answers together: each call starts Hermes' Python, so they run at once.
HermesRun runHermes(const wstring& exe, const std::vector<wstring>& args) {
  std::vector<wstring> command{exe};
  command.insert(command.end(), args.begin(), args.end());
  // Output and errors arrive together; the start failure rides along separately.
  const process::Result r = process::run(command, 60000);
  HermesRun out;
  out.code = r.started ? r.code : 1;
  out.text = r.started ? r.output : r.error;
  return out;
}

string firstLine(const string& text) {
  const string clean = app::redact(app::trim(text));
  size_t end = clean.find('\n');
  string line = app::trim(clean.substr(0, end));
  return app::cutUnits(line, 300);
}

bool hermesExists(const wstring& exe) { return !exe.empty(); }

Json providerJson(const rules::HermesProvider& p) {
  if (!p.present) return Json();
  Json models = Json::array();
  for (const string& id : p.models) models.push(id);
  return Json::object({{"baseUrl", p.hasBaseUrl ? Json(p.baseUrl) : Json()},
                       {"defaultModel", p.hasDefaultModel ? Json(p.defaultModel) : Json()},
                       {"models", models}});
}

Json defaultJson(const rules::HermesDefault& d) {
  return Json::object({{"provider", d.hasProvider ? Json(d.provider) : Json()},
                       {"model", d.hasModel ? Json(d.model) : Json()}});
}

Json readStatus(int routerPort) {
  const wstring exe = findHermesExe();
  const Json noneDefault = Json::object({{"provider", Json()}, {"model", Json()}});
  if (!hermesExists(exe))
    return Json::object({{"installed", false},
                         {"provider", Json()},
                         {"hermesDefault", noneDefault},
                         {"matchesRouter", false},
                         {"error", Json()}});
  auto prov = std::async(std::launch::async, [&] {
    return runHermes(exe, {L"config", L"get", L"providers.super-ultra"});
  });
  auto def = std::async(std::launch::async, [&] { return runHermes(exe, {L"config", L"get", L"model"}); });
  const HermesRun p = prov.get(), d = def.get();
  rules::HermesProvider provider;
  string error;
  if (p.code == 0) {
    provider = rules::parseHermesProvider(p.text);
    if (!provider.present) error = "Hermes printed its Super Ultra settings in a form this app does not read.";
  } else if (!rules::hermesKeyNotSet(p.text)) {
    const string first = firstLine(p.text);
    error = "Hermes could not read its settings: " + (first.empty() ? "exit code " + std::to_string(p.code) : first);
  }
  const rules::HermesDefault hermesDefault = d.code == 0 ? rules::parseHermesDefault(d.text) : rules::HermesDefault{};
  return Json::object({{"installed", true},
                       {"provider", providerJson(provider)},
                       {"hermesDefault", defaultJson(hermesDefault)},
                       {"matchesRouter", rules::providerMatchesRouter(provider, routerPort)},
                       {"error", error.empty() ? Json() : Json(error)}});
}

}  // namespace

void addHermes(Core& c) {
  c.on("hermes:status", [&c](const Args&) { return readStatus(c.settings().routerPort); });
  c.on("hermes:open", [](const Args&) {
    if (!hermesExists(findHermesExe()))
      return Json::object({{"ok", false}, {"error", "Hermes Agent is not installed on this PC."}});
    // Explorer starts the Store app by its app id, the same way the Start menu does.
    const wstring target = L"shell:AppsFolder\\" + os::wide(rules::kAppId);
    const process::Result r = process::run({process::tool(L"explorer"), target}, 15000);
    if (!r.started) return Json::object({{"ok", false}, {"error", "Windows did not open Hermes Agent: " + r.error}});
    return Json::object({{"ok", true}});
  });
}

}  // namespace core
