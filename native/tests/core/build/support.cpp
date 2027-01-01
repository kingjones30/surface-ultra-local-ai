// Shared ground for the Build Mode tests.
#include "build/support.h"

int checks = 0;
int failures = 0;
static wstring g_testFolder;

void setTestFolder(const wchar_t* folder) { g_testFolder = os::fullPath(folder); }

void check(bool ok, const std::string& what) {
  checks++;
  if (!ok) {
    failures++;
    std::puts(("FAIL " + string(what)).c_str());
    std::fflush(stdout);
  }
}

wstring tmpRoot() { return os::join(g_testFolder, L"build-test"); }

wstring freshDir(const wchar_t* name) {
  static long long n = 0;
  wstring dir = os::join(tmpRoot(), wstring(name) + L"-" + std::to_wstring(GetCurrentProcessId()) + L"-" +
                                            std::to_wstring(n++));
  os::removeTree(dir);
  os::makeFolders(dir);
  return dir;
}

bool put(const wstring& path, const string& text) {
  os::makeFolders(os::parent(path));
  return os::writeFile(path, text);
}

// A working copy with the catalog recipe the tests use, plus settings that point at it.
Json testRecipe(const string& id) {
  return Json::object(
      {{"id", id},
       {"title", "Test recipe"},
       {"family", "t"},
       {"summary", "s"},
       {"memoryGB", 1},
       {"files",
        Json::array({Json::object({{"role", "model"},
                                   {"repo", "org/Model"},
                                   {"path", "m.gguf"},
                                   {"saveAs", "m.gguf"},
                                   {"size", 4},
                                   {"sha256", "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"}})})},
       {"preset", Json::object({{"ctx-size", 8192}})},
       {"copilot", Json::object({{"name", "Test recipe"}, {"vision", false}, {"maxPromptTokens", 1024}})}});
}

const char* kStandard = R"({
  "promptCacheReuseMin": 0.9,
  "speedMinRatio": 0.7,
  "loadTimeoutSec": 300,
  "expectedTokS": {"prose": 50},
  "quality": {
    "fixedAnswers": [{"prompt": "Say pong.", "expectRegex": "(?i)pong"}],
    "vision": true,
    "toolCall": true
  },
  "gates": ["files", "router", "load", "chat", "prompt-cache", "speed", "quality", "long-answer", "copilot"]
})";

Fixture makeFixture(const wchar_t* name, int routerPort) {
  Fixture f;
  wstring root = freshDir(name);
  f.install = os::join(root, L"install");
  f.data = os::join(root, L"data");
  f.repo = os::join(root, L"repo");
  f.local = os::join(root, L"local");
  f.models = os::join(root, L"models");
  f.routerPort = routerPort;
  // The real repo always has a config folder: the preset and the router files live there.
  os::makeFolders(os::join(f.repo, L"config"));
  put(os::join(f.install, L"repo\\recipes\\catalog.json"),
      Json::object({{"recipes", Json::array({testRecipe()})}}).dump());
  put(os::join(f.repo, L"standards\\default.json"), kStandard);
  put(os::join(f.data, L"settings.json"),
      Json::object({{"modelsDir", os::utf8(f.models)},
                    {"engineDir", os::utf8(os::join(root, L"engine"))},
                    {"routerPort", f.routerPort},
                    {"theme", "dark"},
                    {"updateChannel", "stable"},
                    {"copilotConnected", false}})
          .dump());
  return f;
}

core::Core makeCore(const Fixture& f) {
  return core::Core({f.install, f.data, f.repo, f.local});
}

// ---- loopback test server (Winsock). A free port on 127.0.0.1 only, read back from the system.

string httpJson(int status, const string& body) {
  const char* reason = "OK";
  if (status == 404) reason = "Not Found";
  else if (status == 500) reason = "Error";
  return "HTTP/1.1 " + std::to_string(status) + " " + reason +
         "\r\ncontent-type: application/json\r\ncontent-length: " + std::to_string(body.size()) +
         "\r\nconnection: close\r\n\r\n" + body;
}

core::deploy::GateCtx gateCtx(core::Core& core, const Json& recipe, FakeRouter& router) {
  core::deploy::GateCtx ctx;
  ctx.core = &core;
  ctx.recipe = recipe;
  ctx.standard = core::deploy::loadStandard(core, recipe["id"].string());
  ctx.healthMs = 2000;
  ctx.modelsMs = 2000;
  ctx.chatMs = 2000;
  ctx.longMs = 3000;
  ctx.loadPollMs = 20;
  (void)router;
  return ctx;
}
