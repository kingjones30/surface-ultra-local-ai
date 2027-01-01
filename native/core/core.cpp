#include "core.h"
#include "deploy.h"
#include "edition.h"

#include <shlobj.h>

#include <algorithm>

#include "logic.h"
#include "loopback.h"
#include "trust.h"

using std::string;
using std::wstring;

namespace core {

void fail(const string& message) { throw os::Failure(message); }

const Json& arg(const Args& args, size_t i) {
  static const Json none;
  return i < args.size() ? args[i] : none;
}

string text(const Args& args, size_t i, const char* problem) {
  const string& s = arg(args, i).string();
  if (s.empty()) fail(problem);
  return s;
}

Core::Core(Places p) : places(std::move(p)) {}

// ---- calls

void Core::on(const string& name, Handler handler) { handlers_[name] = std::move(handler); }

std::vector<string> Core::names() const {
  std::vector<string> out;
  for (const auto& h : handlers_) out.push_back(h.first);
  return out;
}

Json Core::ask(const string& name, const Args& args) const {
  const auto h = handlers_.find(name);
  if (h == handlers_.end()) fail("There is no call named " + name.substr(0, 80));
  return h->second(args);
}

void Core::call(const string& name, Args args, Reply reply) const {
  os::work([this, name, args = std::move(args), reply = std::move(reply)] {
    Json value;
    string error;
    const double began = os::nowMs();
    try {
      value = ask(name, args);
    } catch (const std::exception& e) {
      error = e.what();
      log(name + ": " + error);
    }
    if (const double took = os::nowMs() - began; took > 10000)
      log(name + " took " + std::to_string(static_cast<int>(took / 1000)) + " s");
    if (reply) post([reply, value = std::move(value), error] { reply(value, error); });
  });
}

void Core::push(const string& channel, Json value) const {
  if (!pushed) return;
  post([this, channel, value = std::move(value)] { pushed(channel, value); });
}

void Core::log(std::string_view line) const { push("log", app::redact(line).substr(0, 4000)); }

// ---- the router

string Core::router(const string& path) const {
  return "http://127.0.0.1:" + std::to_string(settings().routerPort) + path;
}

Json Core::localJson(const string& path, int timeoutMs) const {
  const HttpAnswer a = loopback_http("GET", settings().routerPort, path, {}, {.timeout_ms = timeoutMs});
  Json out;
  if (a.status == 200) Json::parse(a.body, out);
  return out;
}

Core::Services Core::services() const {
  Json values = Json::object({{"ServicesDir", "%USERPROFILE%\\models\\surface-ultra\\services"},
      {"ServicesPort", 9940}});
  for (const wchar_t* name : {L"config\\settings.example.json", L"config\\settings.json"}) {
    string raw;
    Json file;
    if (!os::readFile(os::join(places.repo, name), raw, 1 << 20) || !Json::parse(raw, file)) continue;
    for (const char* key : {"ServicesDir", "ServicesPort"}) {
      if (file[key]) values.set(key, file[key]);
    }
  }
  if (const wstring dir = os::env(L"SURFACE_ULTRA_SERVICESDIR"); !dir.empty()) values.set("ServicesDir", os::utf8(dir));
  if (const wstring port = os::env(L"SURFACE_ULTRA_SERVICESPORT"); !port.empty())
    values.set("ServicesPort", _wtoi(port.c_str()));
  Services out;
  const wstring dir = os::expand(os::wide(values["ServicesDir"].string()));
  const bool absolute = dir.size() > 2 && dir[1] == L':';
  out.dir = absolute ? dir : os::join(places.repo, dir);
  const int port = values["ServicesPort"].integer();
  out.port = port > 0 && port < 65536 ? port : 9940;
  out.tensorRt = os::join(places.repo, L"bin\\tensorrt");
  out.python = os::join(places.repo, L"services\\.venv\\Scripts\\python.exe");
  return out;
}

void addAll(Core& c) {
  addSettings(c);
  addCatalog(c);
  addEngine(c);
  addModels(c);
  addRouter(c);
  addSystem(c);
  addUpdates(c);
  addChats(c);
  addLibrary(c);
  addVoice(c);
  addCopilotCenter(c);
  addCopilotSignIn(c);
  addDashboard(c);
  addHermes(c);
  addRouting(c);
  addDocs(c);
  addMonitor(c);
  addBench(c);
  addDoctor(c);
  deploy::addBuild(c);
  if (edition().join) edition().join(c);
}

}  // namespace core
