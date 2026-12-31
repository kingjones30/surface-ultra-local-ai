// The Router page: models kept ready, outside models and their keys, and the switch for the Auto model. The Auto
// model's own server (scripts/auto_model.py) reads the same two files, so a rule holds with or without this app.
#include "routing.h"

#include <windows.h>

#include <cmath>
#include <future>

#include "core.h"
#include "copilot_center_rules.h"
#include "edition.h"
#include "loopback.h"
#include "routing_rules.h"

using std::string;
using std::wstring;
namespace rules = routing_rules;

namespace core {

namespace {

constexpr int kGuardMs = 600000;  // a large model from the disk, after others were unloaded

wstring configFile(const Core& c, const wchar_t* name) {
  return os::join(c.places.repo, wstring(L"config\\") + name);
}
string config(const Core& c, const wchar_t* name) {
  string text;
  os::readFile(configFile(c, name), text, 4 << 20);
  return text;
}
bool hasConfig(const Core& c, const wchar_t* name) { return os::info(configFile(c, name)).there; }

void saveConfig(const Core& c, const wchar_t* name, const Json& data) {
  const wstring file = configFile(c, name);
  os::makeFolders(os::parent(file));
  if (!os::writeFile(file, data.dump(2) + "\n")) fail("The settings could not be saved: " + os::errorText());
}

Json yes() { return Json::object({{"ok", true}}); }
Json no(const string& error) { return Json::object({{"ok", false}, {"error", error}}); }

// ---- the Auto model's server

HttpAnswer server(const Core& c, const char* method, const char* route, const string& body = {}, int patience = 4000) {
  const int port = rules::autoPort(config(c, L"settings.example.json"), config(c, L"settings.json"));
  return loopback_http(method, port, route, body, {.timeout_ms = patience});
}
string today() {
  SYSTEMTIME t;
  GetLocalTime(&t);
  char day[16];
  snprintf(day, sizeof day, "%04d-%02d-%02d", t.wYear, t.wMonth, t.wDay);
  return day;
}

Json live(const Core& c) {
  auto ready = std::async(std::launch::async, [&] { return server(c, "GET", "/auto/ready"); });
  const HttpAnswer decided = server(c, "GET", "/auto/decisions");
  const HttpAnswer now = ready.get();
  const wchar_t* spent = L"outside-spent.json";
  return Json::object({{"now", now.status == 200 ? rules::readyNow(now.body) : Json()},
                       {"spent", rules::spentOf(hasConfig(c, spent), config(c, spent), today())},
                       {"decisions", decided.status == 200 ? rules::autoDecisions(decided.body, 8) : Json::array()}});
}

// ---- scripts/auto_outside.py: keys in Windows Credential Manager, and the providers' lists of models

Json outside(Core& c, const std::vector<wstring>& args, string input = {}) {
  process::Options options;
  options.raw = true;
  options.input = std::move(input);
  const process::Result run = c.python("auto_outside.py", args, 60000, std::move(options));
  Json answer;
  if (!Json::parse(run.output, answer) || !answer.is(Json::Object))
    return no("The answer could not be read. Logs (in the sidebar) may say more.");
  return answer;
}
Json plainAnswer(const Json& got) {
  if (got["ok"].boolean()) return yes();
  return no(got["error"].string("That did not work."));
}

double ramGB() {
  MEMORYSTATUSEX memory{sizeof memory};
  GlobalMemoryStatusEx(&memory);
  return static_cast<double>(memory.ullTotalPhys) / 1e9;
}

Json state(Core& c) {
  const rules::Outside saved = rules::readOutside(hasConfig(c, L"outside.json"), config(c, L"outside.json"));
  std::vector<wstring> ask = {L"keys"};
  for (const auto& [id, provider] : saved.settings["providers"].members()) ask.push_back(os::wide(id));
  auto changing = std::async(std::launch::async, [&] { return live(c); });
  Json have, keys = Json::object();
  if (ask.size() > 1) {
    try {
      have = outside(c, ask);
    } catch (const os::Failure& e) { c.log(string("The saved keys could not be read: ") + e.what()); }
  }
  // Only the address a key was saved for, never the key.
  for (const auto& [id, provider] : saved.settings["providers"].members()) {
    keys.set(id, have[id].is(Json::String) ? have[id] : Json());
  }
  const double ram = ramGB();
  Json out = changing.get();
  out.set("ready", rules::readReady(config(c, L"ready-models.json")));
  out.set("ramGB", std::round(ram));
  out.set("advisedGB", rules::advisedLeaveGB(ram));
  out.set("autoOn", rules::autoEnabled(config(c, L"auto-model.json")));
  out.set("outside", saved.settings);
  out.set("outsideBroken", saved.broken);
  return out.set("keys", std::move(keys));
}

// Lets a running router and the Auto model's server take the new settings. A stopped router stays stopped.
Json apply(Core& c) {
  if (c.script("Start-Local-Models.ps1", {"-PresetsOnly"}) == 0) return yes();
  return no("It is saved, but the router did not take it over. Start the router again on the Home page.");
}

// ---- the page's calls

Json setKey(Core& c, const Args& a) {
  const string &id = arg(a, 0).string(), &base = arg(a, 1).string(), &key = arg(a, 3).string();
  if (!rules::validProvider(id) || !arg(a, 1).is(Json::String) || key.empty() || key.size() > 2000)
    return no("That does not look like a key.");
  const bool plain = arg(a, 2).boolean();
  if (const string problem = rules::addressProblem(base, plain); !problem.empty()) return no(problem);
  std::vector<wstring> args = {L"key-set", os::wide(id)};
  if (plain) args.push_back(L"--plain");
  return plainAnswer(outside(c, args, Json::object({{"origin", base}, {"key", key}}).dump()));
}

Json modelsOf(Core& c, const Args& a) {
  const string &id = arg(a, 0).string(), &base = arg(a, 1).string();
  if (!rules::validProvider(id) || !arg(a, 1).is(Json::String)) return no("That provider is not valid.");
  const bool plain = arg(a, 2).boolean();
  if (const string problem = rules::addressProblem(base, plain); !problem.empty()) return no(problem);
  std::vector<wstring> args = {L"models", os::wide(id), L"--base", os::wide(base)};
  if (plain) args.push_back(L"--plain");
  Json got = outside(c, args);
  if (!got["ok"].boolean() || !got["models"].is(Json::Array)) return plainAnswer(got);
  std::vector<Json> list = std::move(got)["models"].items();
  if (list.size() > 2000) list.resize(2000);
  return yes().set("models", Json::array(std::move(list)));
}

Json explain(const Core& c, const string& question) {
  if (question.find_first_not_of(" \t\r\n") == string::npos || question.size() > 60000)
    return no("Type a question first.");
  const Json message = Json::object({{"role", "user"}, {"content", question}});
  const HttpAnswer got = server(c, "POST", "/auto/explain",
      Json::object({{"messages", Json::array({message})}}).dump(), 30000);
  if (!got.status) return no("The router does not run. Start it on the Home page.");
  Json answer;
  if (!Json::parse(got.body, answer)) return no("That did not work.");
  if (got.status != 200) return no(answer["error"]["message"].string("That did not work."));
  Json out = yes();
  for (const auto& [name, value] : answer.members()) out.set(name, value);
  return out;
}

// ---- the Auto model in GitHub Copilot's list

Json autoStatus(const Core& c) {
  const bool on = rules::autoEnabled(config(c, L"auto-model.json"));
  const HttpAnswer got = on ? server(c, "GET", "/auto/decisions", {}, 2000) : HttpAnswer{};
  const bool running = got.status == 200;
  return Json::object({{"on", on},
                       {"running", running},
                       {"decisions", running ? rules::autoDecisions(got.body, 5) : Json::array()}});
}

// The script adds it to Copilot (or takes it out) and starts or stops its server.
Json setAuto(Core& c, const Json& on) {
  if (!on.is(Json::Bool)) return no("Choose on or off.");
  std::vector<string> args = {"-Recipe", rules::kAutoModelId};
  if (!on.boolean()) args.push_back("-Remove");
  bool reopened = false;
  int code = 1;
  try {
    code = copilot_center_rules::withCopilotClosed(copilotGuard(c), [&] {
      return c.script("Add-Copilot-Provider.ps1", args);
    }, reopened);
  } catch (const os::Failure& e) { return no(e.what()); }
  Json out = Json::object({{"ok", code == 0}, {"reopened", reopened}});
  if (code != 0) {
    out.set("error", string("Auto was not turned ") + (on.boolean() ? "on" : "off")
        + ". Logs (in the sidebar) has the details.");
  }
  return out;
}

}  // namespace

int mostReady(const Core& c) {
  const Json ready = rules::readReady(config(c, L"ready-models.json"));
  return ready["mode"].string() == "auto" ? ready["most"].integer() : 0;
}

std::optional<Loaded> guardedLoad(Core& c, const string& id) {
  const bool decides = mostReady(c) > 0;
  if (!decides && !(edition().second && edition().second(c))) return std::nullopt;
  const HttpAnswer got = server(c, "POST", "/auto/load", Json::object({{"model", id}}).dump(), kGuardMs);
  if (!got.status || got.status == 503) return std::nullopt;
  Json answer;
  if (!Json::parse(got.body, answer)) return std::nullopt;
  if (got.status != 200) return Loaded{false, answer["error"]["message"].string()};
  const bool ok = answer["ok"].boolean();
  if (!ok && !decides) return std::nullopt;  // it is not the one who decides here, so it does not refuse either
  return Loaded{ok, {}};
}

void addRouting(Core& c) {
  c.on("routing:get", [&c](const Args&) { return state(c); });
  c.on("routing:live", [&c](const Args&) { return live(c); });
  c.on("routing:save-ready", [&c](const Args& a) {
    const Json ready = rules::checkReady(arg(a, 0));
    if (!ready) return no("These settings are not valid.");
    saveConfig(c, L"ready-models.json", ready);
    return apply(c);
  });
  c.on("routing:save-outside", [&c](const Args& a) {
    const rules::Checked got = rules::checkOutside(arg(a, 0));
    if (!got.error.empty()) return no(got.error);
    saveConfig(c, L"outside.json", got.settings);
    return apply(c);
  });
  c.on("routing:key-set", [&c](const Args& a) { return setKey(c, a); });
  c.on("routing:key-delete", [&c](const Args& a) {
    const string& id = arg(a, 0).string();
    if (!rules::validProvider(id)) return no("That provider is not valid.");
    return plainAnswer(outside(c, {L"key-delete", os::wide(id)}));
  });
  c.on("routing:models", [&c](const Args& a) { return modelsOf(c, a); });
  c.on("routing:explain", [&c](const Args& a) { return explain(c, arg(a, 0).string()); });
  c.on("copilot:auto-status", [&c](const Args&) { return autoStatus(c); });
  c.on("copilot:auto-set", [&c](const Args& a) { return setAuto(c, arg(a, 0)); });
}

}  // namespace core
