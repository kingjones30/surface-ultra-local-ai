// Carries over copilotCenter, copilotModels, copilotClose, hermes, dashboard and buildSignIn tests: every case
// that still makes sense without the window, plus broken and hostile input. Exit code = number of failures.
#include <winsock2.h>
#include <ws2tcpip.h>

#include <atomic>
#include <cstdio>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "build_info.h"
#include "core.h"
#include "copilot_center_rules.h"
#include "copilot_signin_rules.h"
#include "dashboard_rules.h"
#include "hermes_rules.h"
#include "logic.h"
#include "trust.h"

// rpcndr.h (through windows.h) defines small as char; nothing here needs that macro.
#ifdef small
#undef small
#endif

using std::string;
using std::wstring;
namespace center_rules = copilot_center_rules;
namespace signin_rules = copilot_signin_rules;

static int failures = 0, total = 0;
static void check(bool cond, const char* what) {
  total++;
  if (!cond) {
    failures++;
    printf("FAIL %s\n", what);
  }
  fflush(stdout);  // a hang still leaves every finished check on the screen
}

static void section(const char* what) {
  printf("== %s\n", what);
  fflush(stdout);
}

static wstring tmpRoot;
static wstring fresh(const char* name) {
  const wstring dir = tmpRoot + L"\\" + os::wide(name);
  os::removeTree(dir);
  os::makeFolders(dir);
  return dir;
}

static void writeSettings(const wstring& data, const string& modelsDir, const string& engineDir, int routerPort) {
  os::makeFolders(data);
  const Json settings = Json::object({{"modelsDir", modelsDir},
                                      {"engineDir", engineDir},
                                      {"routerPort", routerPort},
                                      {"theme", "dark"},
                                      {"updateChannel", "stable"},
                                      {"copilotConnected", false}});
  check(os::writeFile(data + L"\\settings.json", settings.dump()), "seed settings written");
}

static void writeServicesPort(const wstring& repo, int port) {
  os::makeFolders(repo + L"\\config");
  const Json settings = Json::object({{"ServicesPort", port}});
  check(os::writeFile(repo + L"\\config\\settings.json", settings.dump()), "seed services port written");
}

static void seedCatalog(const wstring& install, bool withSecond) {
  const auto file = [&](const string& id, const string& title, const string& saveAs, double size) {
    return Json::object({{"id", id},
                         {"title", title},
                         {"summary", "A tiny model for tests."},
                         {"memoryGB", 1},
                         {"files",
                          Json::array({Json::object({{"role", "model"},
                                                    {"repo", "test"},
                                                    {"path", "x"},
                                                    {"saveAs", saveAs},
                                                    {"size", size},
                                                    {"sha256", string(64, 'a')}})})},
                         {"copilot",
                          Json::object(
                              {{"name", title}, {"vision", false}, {"maxPromptTokens", 1}})}});
  };
  Json recipes = Json::array({file("tiny", "Tiny", "tiny.bin", 3)});
  if (withSecond) recipes.push(file("tiny2", "Tiny Two", "tiny2.bin", 5));
  const Json catalog = Json::object({{"recipes", recipes}});
  os::makeFolders(install + L"\\repo\\recipes");
  check(os::writeFile(install + L"\\repo\\recipes\\catalog.json", catalog.dump()), "seed catalog written");
}

// Ports nobody uses, the same one for the same number.
static int port(int n) {
  static std::map<int, int> given;
  int& free = given[n];
  if (free) return free;
  const SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  sockaddr_in a{};
  a.sin_family = AF_INET;
  a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  int size = sizeof a;
  bind(s, reinterpret_cast<sockaddr*>(&a), size);
  getsockname(s, reinterpret_cast<sockaddr*>(&a), &size);
  closesocket(s);
  return free = ntohs(a.sin_port);
}

// A small loopback HTTP server for the tests that need one.
struct FakeRoute {
  int status = 200;
  string body = "{}";
  bool hang = false;  // accept and never answer, so the client's timeout fires
};

struct FakeServer {
  int port = 0;
  std::function<FakeRoute(const string& method, const string& target, const string& body)> handle;
  SOCKET listenSock = INVALID_SOCKET;
  std::thread worker;
  std::atomic<bool> stopFlag{false};

  int lastError = 0;
  bool start() {
    listenSock = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (listenSock == INVALID_SOCKET) {
      lastError = WSAGetLastError();
      return false;
    }
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = htons(static_cast<unsigned short>(port));
    int one = 1;
    setsockopt(listenSock, SOL_SOCKET, SO_REUSEADDR, reinterpret_cast<const char*>(&one), sizeof one);
    if (bind(listenSock, reinterpret_cast<sockaddr*>(&addr), sizeof addr) != 0) {
      lastError = WSAGetLastError();
      return false;
    }
    if (listen(listenSock, 8) != 0) {
      lastError = WSAGetLastError();
      return false;
    }
    worker = std::thread([this] {
      while (!stopFlag) {
        fd_set read{};
        FD_ZERO(&read);
        FD_SET(listenSock, &read);
        timeval wait{0, 100000};
        if (select(0, &read, nullptr, nullptr, &wait) <= 0) continue;
        const SOCKET s = accept(listenSock, nullptr, nullptr);
        if (s == INVALID_SOCKET) continue;
        serve(s);
        closesocket(s);
      }
    });
    return true;
  }

  void serve(SOCKET s) {
    string req;
    char buf[4096];
    size_t headerEnd = string::npos;
    for (int n = 0; n < 25 && headerEnd == string::npos; n++) {
      const int got = recv(s, buf, sizeof buf, 0);
      if (got <= 0) return;
      req.append(buf, static_cast<size_t>(got));
      headerEnd = req.find("\r\n\r\n");
    }
    if (headerEnd == string::npos) return;
    const string head = req.substr(0, headerEnd);
    const size_t eol = head.find("\r\n");
    const string requestLine = head.substr(0, eol);
    const size_t sp1 = requestLine.find(' ');
    const size_t sp2 = requestLine.find(' ', sp1 + 1);
    if (sp1 == string::npos || sp2 == string::npos) return;
    const string method = requestLine.substr(0, sp1), target = requestLine.substr(sp1 + 1, sp2 - sp1 - 1);
    size_t length = 0;
    for (size_t from = 0; from < head.size();) {
      size_t end = head.find("\r\n", from);
      if (end == string::npos) end = head.size();
      const string line = app::lower(head.substr(from, end - from));
      from = end + 2;
      if (line.rfind("content-length:", 0) == 0) length = static_cast<size_t>(atoi(app::trim(line.substr(15)).c_str()));
    }
    while (req.size() - headerEnd - 4 < length) {
      const int got = recv(s, buf, sizeof buf, 0);
      if (got <= 0) return;
      req.append(buf, static_cast<size_t>(got));
    }
    const FakeRoute route = handle(method, target, req.substr(headerEnd + 4, length));
    if (route.hang) {
      Sleep(20000);  // the client's own timeout ends this first
      return;
    }
    const string response = "HTTP/1.1 " + std::to_string(route.status)
        + " ok\r\nContent-Type: application/json\r\nContent-Length: " + std::to_string(route.body.size())
        + "\r\nConnection: close\r\n\r\n" + route.body;
    size_t sent = 0;
    while (sent < response.size()) {
      const int n = send(s, response.data() + sent, static_cast<int>(response.size() - sent), 0);
      if (n <= 0) return;
      sent += static_cast<size_t>(n);
    }
  }

  void stopNow() {
    stopFlag = true;
    if (listenSock != INVALID_SOCKET) closesocket(listenSock);
    if (worker.joinable()) worker.join();
  }
};

struct EnvGuard {
  wstring name, old;
  bool had = false;
  EnvGuard(const wchar_t* variable, const wstring& value) : name(variable) {
    const DWORD need = GetEnvironmentVariableW(variable, nullptr, 0);
    if (need > 1) {
      old.resize(need - 1);
      GetEnvironmentVariableW(variable, old.data(), need);
      had = true;
    }
    SetEnvironmentVariableW(variable, value.c_str());
  }
  ~EnvGuard() {
    if (had)
      SetEnvironmentVariableW(name.c_str(), old.c_str());
    else
      SetEnvironmentVariableW(name.c_str(), nullptr);
  }
};

// ---- copilot-center rules: provider list ----

static void testProviderList() {
  const string sample =
      "[{\"id\":\"p1\",\"name\":\"Local\",\"baseUrl\":\"http://127.0.0.1:9930/v1/\","
      "\"models\":[{\"modelId\":\"my-model\",\"displayName\":\"Mine\",\"vision\":1}]},"
      "{\"id\":\"p2\",\"name\":\"Elsewhere\",\"baseUrl\":\"http://localhost:9930/v1\","
      "\"models\":[{\"modelId\":\"not-ours\",\"displayName\":\"\",\"vision\":false}]},{\"id\":\"skip\"}]";
  const center_rules::ParsedProviders parsed = center_rules::parseProviderList(sample);
  check(parsed.ok, "provider list parses");
  check(parsed.providers.size() == 2, "provider list skips rows without a name");
  check(parsed.providers[1].models[0].displayName == "not-ours", "empty display name falls back to the id");
  check(parsed.providers[0].models[0].vision, "numeric vision reads as true");
  const auto decorated = center_rules::decorateProviders(parsed.providers, "http://127.0.0.1:9930/v1", {"my-model"},
                                                         {"my-model", "other"});
  check(decorated[0].pointsAtRouter, "trailing slash and case do not hide the router");
  check(decorated[0].recipeDownloaded, "downloaded recipe marked");
  check(decorated[0].knownRecipe, "known recipe marked");
  check(!decorated[1].pointsAtRouter, "another host is not the router");
  check(!decorated[1].knownRecipe, "unknown recipe marked");
  check(!decorated[1].recipeDownloaded, "missing recipe not downloaded");
  const auto waiting =
      center_rules::decorateProviders(parsed.providers, "http://127.0.0.1:9930/v1", {}, {"my-model"});
  check(waiting[0].knownRecipe && !waiting[0].recipeDownloaded, "known but not downloaded");
  check(!center_rules::parseProviderList("{").ok, "broken JSON rejected");
  check(!center_rules::parseProviderList("{}").ok, "non-list rejected");
  check(!center_rules::parseProviderList("[1]").ok || center_rules::parseProviderList("[1]").providers.empty(),
        "non-object rows skipped");
  const auto empty = center_rules::parseProviderList("");
  check(empty.ok && empty.providers.empty(), "empty list is empty");
  check(center_rules::normalizeUrl("HTTP://127.0.0.1:9930/V1///") == "http://127.0.0.1:9930/v1",
        "url normalized for compare");
  check(center_rules::validProviderId("my-model_1.2"), "plain provider id valid");
  check(!center_rules::validProviderId("-x"), "dash-first provider id refused");
  check(!center_rules::validProviderId("a/b"), "slash provider id refused");
  check(!center_rules::validProviderId(""), "empty provider id refused");
  check(!center_rules::validProviderId(string(81, 'a')), "long provider id refused");
}

// ---- copilot-center rules: tools merge ----

static void testMcpMerge() {
  const string existing =
      "{\"note\":\"keep me\",\"mcpServers\":{\"mine\":{\"command\":\"mine\"},\"markitdown\":{\"command\":\"custom\"}}}";
  Json recommended = Json::object(
      {{"markitdown", Json::object({{"command", "markitdown-mcp"}})}, {"context7", Json::object({{"command", "npx"}})}});
  Json existingJson;
  check(Json::parse(existing, existingJson), "merge fixture parses");
  const center_rules::McpMerge first = center_rules::mergeMcpConfig(existingJson, recommended);
  check(first.ok, "merge ok");
  check(first.changed, "merge changed");
  check(first.added == std::vector<string>{"context7"}, "merge added only the missing server");
  check(first.keptUser == (std::vector<string>{"markitdown", "mine"}), "merge kept the user entries");
  Json next;
  check(Json::parse(first.next, next), "merge result parses");
  check(next["note"].string() == "keep me", "merge keeps unknown keys");
  check(next["mcpServers"]["mine"]["command"].string() == "mine", "merge keeps the user entry");
  check(next["mcpServers"]["markitdown"]["command"].string() == "custom", "recommended does not overwrite");
  check(next["mcpServers"]["context7"]["command"].string() == "npx", "recommended added");
  Json againParsed;
  Json::parse(first.next, againParsed);
  check(!center_rules::mergeMcpConfig(againParsed, recommended).changed, "merge is idempotent");
  check(center_rules::serverNames(againParsed) == (std::vector<string>{"mine", "markitdown", "context7"}),
        "server names listed");
  check(center_rules::serverNames(Json()).empty(), "server names of nothing is nothing");

  const wstring dir = fresh("mcp");
  const wstring file = dir + L"\\mcp-config.json";
  check(os::writeFile(file, existing), "merge fixture written");
  const center_rules::AppliedMcp wrote = center_rules::applyMcpMerge(file, recommended);
  check(wrote.ok && wrote.changed, "merge file written");
  check(!wrote.backup.empty() && os::isFile(wrote.backup), "merge writes one backup");
  string backup;
  check(os::readFile(wrote.backup, backup, 1 << 20) && backup == existing, "backup holds the old file");
  const center_rules::AppliedMcp second = center_rules::applyMcpMerge(file, recommended);
  check(second.ok && !second.changed, "second merge changes nothing");
  check(second.backup.empty(), "unchanged merge writes no backup");
  int backups = 0;
  for (const os::Entry& e : os::list(dir)) {
    if (e.name.find(L".backup-") != wstring::npos) backups++;
  }
  check(backups == 1, "only one backup exists");
  const wstring broken = dir + L"\\broken.json";
  check(os::writeFile(broken, "{"), "broken fixture written");
  check(!center_rules::applyMcpMerge(broken, recommended).ok, "broken tools file refused");
  string kept;
  check(os::readFile(broken, kept, 1 << 20) && kept == "{", "broken tools file untouched");
  Json notObject;
  Json::parse("{\"mcpServers\":[]}", notObject);
  check(!center_rules::mergeMcpConfig(notObject, recommended).ok, "mcpServers array refused");
  check(center_rules::applyMcpMerge(dir + L"\\missing.json", recommended).ok, "missing file merges");
  // A hostile file: valid JSON of the wrong shape is refused and kept whole.
  const wstring hostile = dir + L"\\hostile.json";
  check(os::writeFile(hostile, "[1,2]"), "hostile fixture written");
  check(!center_rules::applyMcpMerge(hostile, recommended).ok, "hostile tools file refused");
  const string stamp = center_rules::backupStamp();
  check(stamp.size() == 15 && stamp[8] == '-', "backup stamp shape");
  std::vector<wstring> args;
  check(center_rules::installArgs("markitdown", args)
      && args == (std::vector<wstring>{L"tool", L"install", L"markitdown-mcp"}), "markitdown install args");
  check(center_rules::installArgs("windows-mcp", args)
      && args == (std::vector<wstring>{L"tool", L"install", L"windows-mcp"}), "windows-mcp install args");
  check(!center_rules::installArgs("evil-tool", args), "unknown install refused");
}

// ---- copilot-center rules: withCopilotClosed ----

struct Closer {
  std::vector<string> log;
  std::vector<bool> running;
  bool openOk = true;
  center_rules::Guard guard() {
    center_rules::Guard g;
    g.running = [this] {
      log.push_back("status");
      const bool was = running.empty() ? false : running.front();
      if (!running.empty()) running.erase(running.begin());
      return was;
    };
    g.close = [this] {
      log.push_back("close");
      return true;
    };
    g.open = [this] {
      log.push_back("open");
      return openOk;
    };
    return g;
  }
};

static void testWithCopilotClosed() {
  {
    Closer c;
    bool reopened = false;
    const int out = center_rules::withCopilotClosed(c.guard(), [&] { return 42; }, reopened);
    check(out == 42 && reopened, "closed app runs untouched");
    check(c.log == (std::vector<string>{"status"}), "closed app asks once");
  }
  {
    Closer c;
    c.running = {true, false};
    bool reopened = false;
    const auto out = center_rules::withCopilotClosed(
        c.guard(),
        [&] {
          c.log.push_back("work");
          return string("done");
        },
        reopened);
    check(out == "done" && reopened, "open app closes, runs, reopens");
    check(c.log == (std::vector<string>{"status", "close", "status", "work", "open"}), "close-change-open order");
  }
  {
    Closer c;
    c.running = {true, true};
    bool reopened = true, ran = false;
    bool threw = false;
    try {
      center_rules::withCopilotClosed(c.guard(), [&] {
        ran = true;
        return 0;
      }, reopened);
    } catch (const os::Failure& e) {
      threw = string(e.what()) == center_rules::kOpenRefusal;
    }
    check(threw && !ran, "stuck app refuses without running");
    check(c.log == (std::vector<string>{"status", "close", "status"}), "stuck app stops before the work");
  }
  {
    Closer c;
    c.running = {true, false};
    bool reopened = false, threw = false;
    try {
      center_rules::withCopilotClosed(c.guard(), [&]() -> int { throw os::Failure("script broke"); }, reopened);
    } catch (const os::Failure& e) {
      threw = string(e.what()) == "script broke";
    }
    check(threw, "failed work still throws its own error");
    check(c.log == (std::vector<string>{"status", "close", "status", "open"}), "failed work still reopens");
  }
  {
    Closer c;
    c.running = {true, false};
    c.openOk = false;
    bool reopened = true;
    const int out = center_rules::withCopilotClosed(c.guard(), [&] { return 7; }, reopened);
    check(out == 7 && !reopened, "lost reopen reported");
  }
}

// ---- hermes rules ----

static void testHermesRules() {
  const string providerOut =
      "base_url: http://127.0.0.1:9956/v1\r\nname: Super Ultra\r\napi_mode: chat_completions\r\n"
      "default_model: gemma-4-e4b-fast\r\nmodels:\r\n  gemma-4-e4b-fast:\r\n    context_length: 131072\r\n"
      "  lfm3-1.7b-fast:\r\n    context_length: 262144\r\n";
  const hermes_rules::HermesProvider p = hermes_rules::parseHermesProvider(providerOut);
  check(p.present, "provider printed");
  check(p.hasBaseUrl && p.baseUrl == "http://127.0.0.1:9956/v1", "provider base url");
  check(p.hasDefaultModel && p.defaultModel == "gemma-4-e4b-fast", "provider default model");
  check(p.models == (std::vector<string>{"gemma-4-e4b-fast", "lfm3-1.7b-fast"}), "provider models");
  const hermes_rules::HermesProvider quoted = hermes_rules::parseHermesProvider(
      "base_url: 'http://127.0.0.1:9930/v1'\nmodels:\n  '1.5': {context_length: 65536}\n  ok-model:\n    context_length: 65536\n");
  check(quoted.models == (std::vector<string>{"1.5", "ok-model"}), "quoted and inline models");
  check(quoted.baseUrl == "http://127.0.0.1:9930/v1", "quoted base url unquoted");
  check(!hermes_rules::parseHermesProvider("").present, "empty provider absent");
  check(!hermes_rules::parseHermesProvider("Config key not set: providers.super-ultra").present,
        "missing key is not a provider");
  const hermes_rules::HermesDefault d =
      hermes_rules::parseHermesDefault("provider: custom:super-ultra\r\ndefault: gemma-4-e4b-fast\r\n");
  check(d.hasProvider && d.provider == "custom:super-ultra", "hermes default provider");
  check(d.hasModel && d.model == "gemma-4-e4b-fast", "hermes default model");
  check(!hermes_rules::parseHermesDefault("").hasModel, "empty default absent");
  check(hermes_rules::hermesKeyNotSet("Config key not set: model.provider"), "key-not-set read");
  check(!hermes_rules::hermesKeyNotSet("Traceback (most recent call last)"), "traceback is not key-not-set");
  hermes_rules::HermesProvider at;
  at.present = true;
  at.hasBaseUrl = true;
  at.baseUrl = "http://127.0.0.1:9930/v1";
  check(hermes_rules::providerMatchesRouter(at, 9930), "router port matches");
  at.baseUrl = "http://localhost:9930/v1/";
  check(hermes_rules::providerMatchesRouter(at, 9930), "localhost with slash matches");
  at.baseUrl = "http://127.0.0.1:9930/v1";
  check(!hermes_rules::providerMatchesRouter(at, 9956), "other port does not match");
  at.baseUrl = "not a url";
  check(!hermes_rules::providerMatchesRouter(at, 9930), "rubbish url does not match");
  at.present = false;
  check(!hermes_rules::providerMatchesRouter(at, 9930), "missing provider does not match");
  const wstring dir = fresh("hermes-path");
  check(os::writeFile(dir + L"\\hermes.exe", ""), "hermes fixture written");
  std::map<wstring, bool> files{{dir + L"\\hermes.com", false}, {dir + L"\\hermes.exe", true}};
  const auto exists = [&](const wstring& f) {
    const auto atFile = files.find(f);
    return atFile != files.end() && atFile->second;
  };
  check(hermes_rules::findHermes(wstring(L"relative;") + dir, exists) == dir + L"\\hermes.exe",
        "hermes found in absolute folders only");
  check(hermes_rules::findHermes(L"relative", exists).empty(), "relative folders skipped");
  check(hermes_rules::hermesPublishArgs("gemma-4-12b-fast", true) ==
            (std::vector<string>{"-Default", "gemma-4-12b-fast"}),
        "publish args name the default");
  check(hermes_rules::hermesPublishArgs("bad id", true).empty(), "publish args refuse a bad id");
  check(hermes_rules::hermesPublishArgs("", false).empty(), "publish args leave Hermes alone");
  check(hermes_rules::downloadedKey({"b", "a", "b"}) == "a,b", "downloaded key sorted and unique");
  check(hermes_rules::hermesNeedsRepublish(true, "a", true, "a,b"), "republish on change");
  check(!hermes_rules::hermesNeedsRepublish(true, "a,b", true, "a,b"), "no republish without change");
  check(!hermes_rules::hermesNeedsRepublish(false, "a", true, "a,b"), "no republish when not opted in");
  check(!hermes_rules::hermesNeedsRepublish(true, "", false, "a,b"), "no republish before the first publish");
  check(!hermes_rules::hermesNeedsRepublish(true, "a", true, ""), "no republish with nothing downloaded");
}

// ---- dashboard rules ----

namespace dash = dashboard_rules;

static dash::FitRecipe fitRecipe(const string& id, double memoryGB, int ctx,
                                 std::vector<std::pair<int, double>> points) {
  dash::FitRecipe r;
  r.id = id;
  r.memoryGB = memoryGB;
  r.ctxSize = ctx;
  r.fitGB = std::move(points);
  return r;
}

static void testDashboardRules() {
  const dash::FitRecipe small = fitRecipe("small", 5, 32768, {{32768, 5}});
  const dash::FitRecipe mid = fitRecipe("mid", 20, 131072, {{32768, 14}, {131072, 20}});
  const dash::FitRecipe big = fitRecipe("big", 34, 131072, {{32768, 27}, {131072, 34}});

  check(dash::modeOf({}, "small") == dash::Mode::Swap, "mode defaults to swap");
  check(dash::modeOf({{"small", "iced"}}, "small") == dash::Mode::Iced, "iced mode read");
  check(dash::modeOf({{"small", "parked"}}, "small") == dash::Mode::Swap, "bad mode is swap");
  check(dash::modelsMaxFor({}, {"small", "mid"}) == 1, "swap slot alone");
  check(dash::modelsMaxFor({{"small", "always"}, {"mid", "always"}}, {"small", "mid", "big"}) == 3, "always plus swap");
  check(dash::modelsMaxFor({{"big", "always"}, {"ghost", "always"}}, {"small"}) == 1, "ghost mode not counted");


  check(dash::memoryAtRecipe(small, 32768) == 5, "exact fit point");
  check(!app::known(dash::memoryAtRecipe(fitRecipe("one", 5, 999, {{32768, 5}}), 65536)),
        "one point off its context is unknown");
  check(dash::needOf(mid, 52).need == 20 && dash::needOf(mid, 52).status == "full", "catalog memory at full budget");
  check(dash::needOf(mid, 15).need == 14 && dash::needOf(mid, 15).status == "reduced", "steps down to fit");
  check(dash::needOf(big, 10).status == "too-big", "too big reported");
  check(dash::needOf(big, 10).need == 27, "too big names the smallest need");
  check(dash::needOf(mid, app::kNone).status == "unknown", "unknown budget is unknown");

  const dash::AlwaysFit pass = dash::checkAlwaysFit({small, mid, big}, {{"small", "always"}, {"mid", "always"}}, 60);
  check(pass.ok && pass.alwaysGB == 25 && pass.largestSwapGB == 34 && pass.totalGB == 59,
      "always plus largest swap fits");
  const dash::AlwaysFit fail = dash::checkAlwaysFit({small, mid, big}, {{"mid", "always"}, {"big", "always"}}, 52);
  check(!fail.ok, "overflowing always refused");
  check(fail.problem.find("about 59 GB") != string::npos, "refusal names the need");
  check(fail.problem.find("budget is 52 GB") != string::npos, "refusal names the budget");
  check(!dash::checkAlwaysFit({small}, {{"small", "always"}}, app::kNone).ok, "unknown budget refused");
  check(dash::checkAlwaysFit({small}, {{"small", "always"}}, app::kNone).problem.find("could not be read") !=
            string::npos,
        "unknown budget explained");
  const dash::FitRecipe mystery = fitRecipe("mystery", 0, 0, {});
  check(dash::checkAlwaysFit({mystery}, {{"mystery", "always"}}, 52).problem.find("not known") != string::npos,
        "unknown need explained");
  const dash::AlwaysFit iced =
      dash::checkAlwaysFit({small, big}, {{"small", "always"}, {"big", "iced"}}, 52);
  check(iced.ok && iced.largestSwapGB == 0, "iced models ignored");
  const dash::AlwaysFit leftOut = dash::checkAlwaysFit({small, big}, {{"small", "always"}}, 21);
  check(leftOut.ok && leftOut.largestSwapGB == 0, "presets leave the too-big swap out");
  const dash::FitRecipe custom = fitRecipe("custom", 0, 0, {});
  check(dash::checkAlwaysFit({small, custom}, {{"small", "always"}}, 52).ok, "unsized custom swap ignored");
  check(dash::jsNumber(59) == "59" && dash::jsNumber(52.1) == "52.1", "numbers print like JavaScript");
  const dash::FitRecipe huge = fitRecipe("huge", 1e30, 131072, {{32768, 1e29}, {131072, 1e30}});
  check(dash::needOf(huge, 52).status == "too-big", "huge numbers stay too big");

  const dash::Together combo = dash::togetherCombo({big, mid, small}, 40);
  check(combo.ids == (std::vector<string>{"small", "mid"}) && combo.totalGB == 25, "smallest first until full");
  check(dash::togetherCombo({small}, app::kNone).ids.empty(), "no budget means no combo");

  check(dash::planLoad("mid", dash::Mode::Swap, {}, 1).unloadFirst.empty(), "empty slots load straight ahead");
  const dash::LoadPlan swap =
      dash::planLoad("big", dash::Mode::Swap, {{"mid", dash::Mode::Swap}, {"small", dash::Mode::Always}}, 2);
  check(swap.unloadFirst == (std::vector<string>{"mid"}), "swap takes the one slot");
  check(swap.reason.find("mid is unloaded first, so big takes the swap slot.") != string::npos, "swap reason given");
  check(dash::planLoad("big", dash::Mode::Swap, {{"small", dash::Mode::Always}, {"big", dash::Mode::Swap}}, 2)
                .unloadFirst.empty(),
        "never unloads always-on or the target");
  const std::vector<dash::Loaded> full{{"other", dash::Mode::Always}, {"mid", dash::Mode::Swap}};
  check(dash::planLoad("small", dash::Mode::Always, full, 3).unloadFirst.empty(), "room needs no unload");
  check(dash::planLoad("small", dash::Mode::Always, full, 2).unloadFirst == (std::vector<string>{"mid"}),
        "full slots free the swap slot");

  check(dash::servicesShouldUnload(34, true, 10, true, {"qwen3-embedding-0.6b"}), "unload asked when tight");
  check(!dash::servicesShouldUnload(34, true, 10, true, {}), "no unload when services hold nothing");
  check(!dash::servicesShouldUnload(20, true, 30, true, {"emb"}), "no unload when memory is free");
  check(!dash::servicesShouldUnload(0, false, 10, true, {"emb"}), "no unload when the need is unknown");

  Json states;
  check(Json::parse("{\"data\":[{\"id\":\"a\",\"status\":{\"value\":\"loaded\"}},"
                    "{\"id\":\"b\",\"status\":{\"value\":\"failed\",\"error\":\"CUDA out of memory\"}},"
                    "{\"id\":\"c\"},{\"nope\":true}]}",
                    states),
        "states fixture parses");
  const auto parsed = dash::parseRouterModelStates(states);
  check(parsed.size() == 3, "bad rows skipped");
  check(parsed[0].id == "a" && parsed[0].state == "loaded" && !parsed[0].hasError, "loaded state read");
  check(parsed[1].state == "failed" && parsed[1].error == "CUDA out of memory", "load error recorded");
  check(parsed[2].state == "listed" && !parsed[2].hasError, "missing status is listed");
  check(dash::parseRouterModelStates(Json()).empty(), "no body means no states");
  Json failedFlag;
  Json::parse("{\"data\":[{\"id\":\"x\",\"status\":{\"value\":\"unloaded\",\"failed\":true,\"exit_code\":1}}]",
      failedFlag);
  Json::parse("{\"data\":[{\"id\":\"x\",\"status\":{\"value\":\"unloaded\",\"failed\":true,\"exit_code\":1}}]}",
      failedFlag);
  const auto flagged = dash::parseRouterModelStates(failedFlag);
  check(flagged.size() == 1, "failed flag count");
  if (!flagged.empty()) {
    check(flagged[0].state == "failed", "failed flag read");
    check(flagged[0].error == "The model process exited with code 1.", "exit code explained");
  }

  const auto samples = dash::parsePrometheus("# HELP x\nllamacpp:requests_total{model=\"a\"} 12\nplain 1.5\nbroken line\n");
  check(samples.size() == 2, "only samples parsed");
  check(samples[0].name == "llamacpp:requests_total" && samples[0].labels.at("model") == "a" &&
            samples[0].value == 12,
        "sample with labels");
  check(samples[1].name == "plain" && samples[1].labels.empty() && samples[1].value == 1.5, "bare sample");
  const string log = "1.0 I srv load: ok\n4.22 I srv run: instance name=x exited with status 1\n5.0 I srv load: x again";
  check(dash::lastRouterLogError(log, "x").find("exited with status 1") != string::npos, "last failure found");
  check(dash::lastRouterLogError(log, "y").empty(), "other model not blamed");
  check(dash::lastRouterLogError("2.0 I srv run: instance name=x-fast exited with status 1", "x").empty(),
        "x-fast failure is not x's");
  check(dash::lastRouterLogError("2.0 I srv run: instance name=x-fast exited with status 1", "x-fast")
                .find("x-fast exited") != string::npos,
        "whole id matches");

  const dash::ModelAnalytics analytics = dash::analyticsFromModelMetrics(
      "llamacpp:prompt_tokens_total 28\nllamacpp:tokens_predicted_total 16\n"
      "llamacpp:tokens_predicted_seconds_total 0.173635\nllamacpp:predicted_tokens_seconds 0\n"
      "llamacpp:requests_processing 0\n");
  check(analytics.tokensPerSec == 92.1, "speed from counters");
  check(!app::known(analytics.requests), "no request count served");
  check(!app::known(dash::analyticsFromModelMetrics("llamacpp:tokens_predicted_total 0").tokensPerSec),
        "no counters means no speed");
  Json slots;
  Json::parse("[{\"timings\":{\"predicted_per_second\":31.26}}]", slots);
  check(dash::tokensPerSecFromSlots(slots) == 31.3, "generating slot speed");
  Json idle;
  Json::parse("[{\"timings\":{}},{}]", idle);
  check(!app::known(dash::tokensPerSecFromSlots(idle)), "idle slots give no speed");
  check(!app::known(dash::tokensPerSecFromSlots(Json::object())), "non-list gives no speed");

  check(dash::validRecipeId("tiny-model_1.2"), "plain recipe id valid");
  check(!dash::validRecipeId("..") && !dash::validRecipeId("../x") && !dash::validRecipeId("") &&
            !dash::validRecipeId("-x") && !dash::validRecipeId("Big Model"),
        "hostile recipe ids refused");

  // Modes file: only always and iced are written, whole or not at all.
  const wstring repo = fresh("modes");
  check(dash::writeModesFile(repo, {{"a", "always"}, {"b", "swap"}, {"c", "iced"}}).empty(), "modes written");
  string modesText;
  check(os::readFile(repo + L"\\config\\model-modes.json", modesText, 1 << 20), "modes file read");
  Json modesJson;
  check(Json::parse(modesText, modesJson) && modesJson["a"].string() == "always" && modesJson["c"].string() == "iced" &&
            !modesJson["b"],
        "only always and iced kept");
  check(dash::writeModesFile(repo, {{"a", "always"}, {"b", "swap"}, {"c", "iced"}}).empty(), "same modes idempotent");
}

// ---- copilot models from the CLI ----

static void testCopilotModels() {
  const string help =
      "  `banner`: frequency of showing animated banner; defaults to \"once\".\n"
      "    - \"always\" displays it every time\n"
      "  `logLevel`: log level for CLI; defaults to \"default\". Set to \"all\" for debug logging.\n"
      "  `model`: AI model to use for Copilot CLI, including custom and local models; can be changed with /model "
      "command or --model flag option. Refer to `copilot help providers`.\n"
      "    - \"claude-sonnet-5.5\"\n"
      "    - \"claude-opus-4.8-fast\"\n"
      "    - \"gpt-6.2-sol\"\n"
      "    - \"gpt-5.3-codex\"\n"
      "    - \"mai-code-1.1-flash\"\n"
      "    - \"gemini-3.8-flash\"\n"
      "    - \"grok-4.7\"\n"
      "    - \"kimi-k3\"\n"
      "    - \"claude-mythos-5.2\"\n"
      "  `contextTier`: context window tier for tiered-pricing models.\n"
      "    - When unset, a model starts on the tier its catalog entry prefers, else \"default\"\n";
  const auto models = signin_rules::parseCopilotModels(help);
  check(models ==
            (std::vector<string>{"claude-sonnet-5.5", "claude-opus-4.8-fast", "gpt-6.2-sol", "gpt-5.3-codex",
                                 "mai-code-1.1-flash", "gemini-3.8-flash", "grok-4.7", "kimi-k3", "claude-mythos-5.2"}),
        "model list in CLI order");
  check(signin_rules::parseCopilotModels("  `model`: AI model\n    - \"gpt-6-sol\"\n    - Can also be set with --model\n"
                                         "    - \"not-this-one\"\n") == (std::vector<string>{"gpt-6-sol"}),
        "list stops at the first non-quoted line");
  check(signin_rules::parseCopilotModels("  `model`: AI model\n    - \"gpt-6-sol\"\n    - \"--help\"\n    - \"two words\"\n"
                                         "    - \"\"\n    - \"a;b\"\n    - \"gpt-6-sol\"\n    - \"claude-haiku-5.5\"\n") ==
            (std::vector<string>{"gpt-6-sol", "claude-haiku-5.5"}),
        "unsafe ids dropped, each id once");
  check(signin_rules::parseCopilotModels("").empty(), "empty help gives nothing");
  check(signin_rules::parseCopilotModels("  `bannerStyle`: artwork.\n    - \"mona\" is the two-Mona hi-five\n").empty(),
        "no model setting gives nothing");
  check(signin_rules::parseCopilotModels("error: unknown command \"help\"").empty(), "CLI error gives nothing");
  const auto groups = app::groupCopilotModels(models);
  check(groups.size() == 6, "six families plus other");
  check(groups[0].label == "Claude" &&
            groups[0].models == (std::vector<string>{"claude-sonnet-5.5", "claude-opus-4.8-fast", "claude-mythos-5.2"}),
        "Claude grouped in order");
  check(groups[1].label == "GPT" && groups[5].label == "Other" && groups[5].models == (std::vector<string>{"kimi-k3"}),
        "GPT and Other grouped");
  const auto withAuto = app::groupCopilotModels({"auto", "gpt-6-sol", "gpt-6-sol"});
  check(withAuto.size() == 1 && withAuto[0].models == (std::vector<string>{"gpt-6-sol"}),
        "auto left out, ids unique");
  check(app::groupCopilotModels({}).empty(), "no models means no groups");
}

// ---- build with Copilot sign-in rules ----

static void testSignInRules() {
  const signin_rules::Prompt at = signin_rules::loginPrompt(
      "To authenticate, visit https://github.com/login/device and enter code AB12-CD34");
  check(at.hasUrl && at.url == "https://github.com/login/device" && at.hasCode && at.code == "AB12-CD34",
        "device code and page read");
  check(!signin_rules::loginPrompt("Waiting for authorization...").hasCode, "waiting names no code");
  const signin_rules::Prompt evil =
      signin_rules::loginPrompt("visit https://evil.example/login/device and enter code AB12-CD34");
  check(!evil.hasUrl && evil.hasCode, "only github.com pages open");
  check(string(signin_rules::kDevicePage) == "https://github.com/login/device", "device page fallback");
  check(!signin_rules::loginPrompt("reenter the code AB12-CD34").hasCode, "reenter names no code");

  const string oauth = string("gho_") + string(36, 'x');
  const string fine = string("github_pat_") + string(22, 'A') + "_" + string(59, 'b');
  const string config =
      "// User settings belong in settings.json.\n// This file is managed automatically.\n" +
      Json::object({{"authTokens",
                      Json::object({{"https://github.com:octo:github", Json::object({{"token", oauth}})},
                                    {"https://github.com:octo", Json::object({{"token", oauth}})}})},
                     {"loggedInUsers",
                      Json::array({Json::object(
                          {{"host", "https://github.com"}, {"login", "octo"}, {"kind", "githubDotCom"}})})},
                     {"lastLoggedInUser",
                      Json::object({{"host", "https://github.com"}, {"login", "octo"}})}})
          .dump(2);
  const signin_rules::FoundSignIn found = signin_rules::loginFromCopilotConfig(config);
  check(found.ok && found.token == oauth && found.login == "octo", "sign-in taken from the private home");
  check(!signin_rules::loginFromCopilotConfig(
             "{\"lastLoggedInUser\":{\"host\":\"https://github.com\",\"login\":\"octo\"}}")
             .ok,
        "credential-manager sign-in not taken");
  check(!signin_rules::loginFromCopilotConfig("").ok, "empty home not taken");
  check(!signin_rules::loginFromCopilotConfig(
             "{\"authTokens\":{\"https://github.com:octo\":{\"token\":\"ghp_classic\"}},"
             "\"lastLoggedInUser\":{\"host\":\"https://github.com\",\"login\":\"octo\"}}")
             .ok,
        "classic token not taken");
  check(string(signin_rules::kSettings) == "{ \"storeTokenPlaintext\": true }\n", "plaintext settings kept");
  check(signin_rules::looksLikeToken(fine), "fine-grained token counts");
  check(signin_rules::looksLikeToken(oauth), "oauth token counts");
  check(!signin_rules::looksLikeToken(string("ghp_") + string(36, 'x')), "classic token does not count");

  check(signin_rules::loginFailure({"Error: the device code has expired"}).find("expired") != string::npos,
        "expired code explained");
  check(signin_rules::loginFailure({"access_denied"}).find("did not approve") != string::npos,
        "denied sign-in explained");
  check(signin_rules::loginFailure({}).find("did not finish") != string::npos, "silent failure explained");
  check(signin_rules::redactTokens("token " + oauth + " and " + fine) == "token <token> and <token>",
        "token-shaped text hidden");
  check(signin_rules::redactTokens("no secrets here") == "no secrets here", "plain lines untouched");

  const wstring cliDir = fresh("cli");
  std::map<wstring, bool> files{{cliDir + L"\\GitHubCopilotCLI\\copilot.exe", true},
                                {cliDir + L"\\tools\\copilot.exe", true}};
  const auto exists = [&](const wstring& f) {
    const auto atFile = files.find(f);
    return atFile != files.end() && atFile->second;
  };
  const wstring shim = cliDir + L"\\Programs\\Microsoft VS Code\\bin\\copilot-shim";
  const wstring other = cliDir + L"\\tools";
  check(signin_rules::copilotCliFrom(cliDir, shim + L";" + other, exists) ==
            cliDir + L"\\GitHubCopilotCLI\\copilot.exe",
        "installed CLI first");
  files[cliDir + L"\\GitHubCopilotCLI\\copilot.exe"] = false;
  // Both sides come from the same folders, so an exact compare does (Windows itself is case-blind).
  check(signin_rules::copilotCliFrom(cliDir, shim + L";" + other, exists) == other + L"\\copilot.exe",
        "PATH fallback skips the shim");
  files[other + L"\\copilot.exe"] = false;
  check(signin_rules::copilotCliFrom(cliDir, shim + L";" + other, exists).empty(), "shim alone is no CLI");
  check(signin_rules::copilotCliFrom(L"", L"relative", exists).empty(), "relative folders skipped");

  const wstring data = fresh("signin-store");
  check(signin_rules::saveSignIn(data, oauth, "octo"), "sign-in saved");
  const signin_rules::SignIn loaded = signin_rules::loadSignIn(data);
  check(loaded.ok && loaded.token == oauth && loaded.login == "octo", "sign-in round-trips encrypted");
  string raw;
  check(os::readFile(data + L"\\copilot-signin.bin", raw, 1 << 20), "store file read");
  check(raw.find(oauth) == string::npos && raw.find("octo") == string::npos, "store never holds plain secrets");
  check(os::writeFile(data + L"\\copilot-signin.bin", "rubbish"), "hostile store written");
  check(!signin_rules::loadSignIn(data).ok, "rubbish store asks for a new sign-in");
  check(os::writeFile(data + L"\\copilot-signin.bin", "{\"token\":\"x\",\"login\":\"y\"}"),
        "original-shaped store written");
  check(!signin_rules::loadSignIn(data).ok, "original format asks for a new sign-in");
  signin_rules::clearSignIn(data);
  check(!os::isFile(data + L"\\copilot-signin.bin"), "sign-in cleared");
  check(!signin_rules::saveSignIn(data, "", "octo"), "empty token not saved");
}

// ---- the calls, against a fresh Core and loopback servers ----

struct Env {
  wstring dir, data, repo, install, local, models, engine;
  std::unique_ptr<core::Core> c;
};

static Env makeEnv(const char* name, int routerPort, int servicesPort) {
  Env e;
  e.dir = fresh(name);
  e.data = e.dir + L"\\data";
  e.repo = e.dir + L"\\repo";
  e.install = e.dir + L"\\install";
  e.local = e.dir + L"\\local";
  e.models = e.dir + L"\\models";
  e.engine = e.dir + L"\\engine";
  for (const wstring& d : {e.data, e.repo, e.install, e.local, e.models, e.engine}) os::makeFolders(d);
  writeSettings(e.data, os::utf8(e.models), os::utf8(e.engine), routerPort);
  writeServicesPort(e.repo, servicesPort);
  e.c = std::make_unique<core::Core>(core::Core::Places{e.install, e.data, e.repo, e.local});
  core::addCopilotCenter(*e.c);
  core::addHermes(*e.c);
  core::addDashboard(*e.c);
  core::addCopilotSignIn(*e.c);
  return e;
}

struct CopilotFake {
  std::vector<string> log;
  std::vector<bool> running;
  bool openOk = true, automatic = false;
  void on(core::Core& c) {
    c.on("copilot:auto-status", [this](const core::Args&) { return Json::object({{"on", automatic}}); });
    c.on("copilot:status", [this](const core::Args&) {
      log.push_back("status");
      const bool was = running.empty() ? false : running.front();
      if (!running.empty()) running.erase(running.begin());
      return Json::object({{"running", was}});
    });
    c.on("copilot:close", [this](const core::Args&) {
      log.push_back("close");
      return Json::object({{"ok", true}});
    });
    c.on("copilot:open", [this](const core::Args&) {
      log.push_back("open");
      return Json::object({{"ok", openOk}});
    });
  }
};

static void seedModels(const Env& e, bool withSecond) {
  seedCatalog(e.install, withSecond);
  check(os::writeFile(e.models + L"\\tiny.bin", "abc"), "tiny model present");
  if (withSecond) check(os::writeFile(e.models + L"\\tiny2.bin", "abcde"), "second model present");
}

// Played scripts, listed with their fingerprints as a build lists the real ones.
static void seedScripts(const Env& e) {
  const auto ran = [](const string& name) {
    return "\"ran\" | Out-File -Encoding ascii \"$PSScriptRoot\\ran-" + name + ".txt\"\nexit 0\n";
  };
  const std::pair<string, string> scripts[] = {{"Add-Copilot-Provider.ps1", ran("add")},
      {"Start-Local-Models.ps1", ran("start")}, {"Stop-Local-Models.ps1", ran("stop")},
      {"copilot_provider.py", "raise SystemExit(1)\n"}};
  const wstring shipped = e.install + L"\\repo\\scripts";
  os::makeFolders(shipped);
  core::testBuild().files.clear();
  bool written = true;
  for (const auto& [name, text] : scripts) {
    written = written && os::writeFile(os::join(shipped, os::wide(name)), text);
    core::testBuild().files.emplace_back("scripts/" + name, trust::sha256(text));
  }
  check(written, "the played scripts are in place");
}

struct RouterSim {
  std::mutex m;
  std::map<string, string> state;  // id -> loaded, sleeping, failed, unloaded
  int healthCode = 200;
  string healthBody = "{\"status\":\"ok\"}";
  int modelsCode = 200;
  int slotsCode = 200;
  string slotsBody = "[]";
  int metricsCode = 200;
  string metricsBody;
  int loadCode = 200, unloadCode = 200;

  FakeRoute route(const string& method, const string& target, const string& body) {
    std::lock_guard lock(m);
    const string path = target.substr(0, target.find_first_of("?&"));
    if (method == "GET" && path == "/health") return {healthCode, healthBody};
    if (method == "GET" && path == "/models") {
      if (modelsCode != 200) return {modelsCode, "err"};
      string data;
      for (const auto& [id, st] : state) {
        data += string(data.empty() ? "" : ",") + "{\"id\":\"" + id + "\",\"status\":{\"value\":\"" + st + "\"}}";
      }
      return {200, "{\"data\":[" + data + "]}"};
    }
    if (method == "POST" && path == "/models/unload") {
      Json b;
      if (Json::parse(body, b)) state[b["model"].string()] = "unloaded";
      return {unloadCode, "{}"};
    }
    if (method == "POST" && path == "/models/load") {
      Json b;
      if (loadCode >= 200 && loadCode < 300 && Json::parse(body, b)) state[b["model"].string()] = "loaded";
      return {loadCode, "{}"};
    }
    if (method == "GET" && path == "/slots") return {slotsCode, slotsBody};
    if (method == "GET" && path == "/metrics") return {metricsCode, metricsBody};
    return {404, "{}"};
  }
};

static void testCenterCalls() {
  Env e = makeEnv("center", port(1), port(9));
  CopilotFake fake;
  fake.on(*e.c);
  seedScripts(e);

  const Json tools = e.c->ask("copilot-center:tools");
  check(!tools["ok"].boolean() && !tools["error"].string().empty(), "tools without example errors");
  const Json mcp = e.c->ask("copilot-center:mcp-add", {Json("x")});
  check(!mcp["ok"].boolean(), "mcp-add without example errors");
  const Json bad = e.c->ask("copilot-center:remove", {Json("-x")});
  check(!bad["ok"].boolean() && bad["error"].string() == "Choose a provider to remove.", "bad provider id refused");
  const Json repairEmpty = e.c->ask("copilot-center:repair-all");
  check(!repairEmpty["ok"].boolean() && repairEmpty["error"].string() == "No downloaded recipe to add.",
        "repair-all with nothing downloaded");
  const Json stop = e.c->ask("copilot-center:install-stop");
  check(!stop["ok"].boolean() && stop["error"].string() == "No install is running.", "idle install stops nothing");
  const Json install = e.c->ask("copilot-center:install", {Json("evil-tool")});
  check(!install["ok"].boolean() && install["error"].string() == "That install is not one of the local tools.",
        "unknown install refused");
  // Hostile call arguments never throw: they answer with an error.
  const Json hostile = e.c->ask("dashboard:load", {Json(5)});
  check(!hostile["ok"].boolean(), "numeric id refused");
  const Json hostileMode = e.c->ask("dashboard:set-mode", {Json("tiny"), Json(true)});
  check(!hostileMode["ok"].boolean(), "boolean mode refused");

  // With no python on PATH the guarded change reports it, and the app is never touched.
  {
    const EnvGuard path(L"PATH", e.dir);  // an empty folder: no python, no uv
    const EnvGuard user(L"USERPROFILE", e.dir);
    os::makeFolders(e.dir + L"\\.copilot");
    check(os::writeFile(e.dir + L"\\.copilot\\data.db", ""), "a played copilot database");
    const Json remove = e.c->ask("copilot-center:remove", {Json("p1")});
    check(!remove["ok"].boolean() && remove["error"].string().find("Python") != string::npos,
          "remove without python errors");
    check(fake.log.empty(), "remove never reached the app without python");
  }

  // repair-all closes the app, runs the provider script for every downloaded recipe, and reopens it.
  seedModels(e, false);
  fake.running = {true, false};
  fake.log.clear();
  const Json repair = e.c->ask("copilot-center:repair-all");
  check(repair["ok"].boolean(), "repair-all succeeds");
  check(repair["results"].items().size() == 1 && repair["results"].items()[0]["id"].string() == "tiny" &&
            repair["results"].items()[0]["code"].integer() == 0,
        "repair-all ran the script once");
  check(repair["reopened"].boolean(), "repair-all reopened the app");
  check(fake.log == (std::vector<string>{"status", "close", "status", "open"}), "repair-all guarded the change");
  check(os::isFile(e.repo + L"\\scripts\\ran-add.txt"), "provider script ran");
  // With the Auto model on, its entry is written again too: how long a chat it takes follows from the others.
  fake.automatic = true;
  fake.running = {false};
  const Json both = e.c->ask("copilot-center:repair-all")["results"];
  check(both.items().size() == 2 && both.items()[1]["id"].string() == "super-ultra-auto", "repair-all includes Auto");
  fake.automatic = false;
  // The app stuck open: the script never runs.
  fake.running = {true, true, true};
  fake.log.clear();
  check(os::removeFile(e.repo + L"\\scripts\\ran-add.txt"), "marker cleared");
  const Json stuck = e.c->ask("copilot-center:repair-all");
  check(!stuck["ok"].boolean() && stuck["error"].string() == center_rules::kOpenRefusal, "stuck app refuses");
  check(!os::isFile(e.repo + L"\\scripts\\ran-add.txt"), "stuck app runs no script");
}

static void testHermesAndSignInCalls() {
  Env e = makeEnv("hermes", port(1), port(9));
  // A hermes.exe and Copilot CLI nowhere on PATH, and no Copilot database: fast, read-only answers.
  const wstring empty = fresh("empty-path");
  const wstring home = fresh("fake-home");
  const EnvGuard path(L"PATH", empty);
  const EnvGuard local(L"LOCALAPPDATA", empty);
  const EnvGuard user(L"USERPROFILE", home);

  const Json status = e.c->ask("hermes:status");
  check(status["installed"].boolean() == false, "hermes missing means not installed");
  check(!status["provider"] && !status["matchesRouter"].boolean(), "missing hermes has no provider");

  const Json providers = e.c->ask("copilot-center:providers");
  check(providers["ok"].boolean() && providers["missing"].boolean(), "missing database reported");

  Json signin = e.c->ask("build:signin-status");
  check(!signin["signedIn"].boolean(), "signed out at first");
  const Json wait = e.c->ask("build:signin-wait");
  check(!wait["ok"].boolean() && wait["error"].string().find("No sign-in is running") != string::npos,
        "idle wait explains itself");
  check(e.c->ask("build:signin-cancel")["ok"].boolean(), "idle cancel ok");
  const Json start = e.c->ask("build:signin-start");
  check(!start["ok"].boolean() && start["error"].string().find("GitHub Copilot CLI was not found") != string::npos,
        "start without CLI errors fast");
  const string oauth = string("gho_") + string(36, 'x');
  check(signin_rules::saveSignIn(e.data, oauth, "octo"), "test sign-in saved");
  signin = e.c->ask("build:signin-status");
  check(signin["signedIn"].boolean() && signin["login"].string() == "octo", "saved sign-in reported");
  check(signin["token"].string().empty(), "status never carries the token");
  check(e.c->ask("build:signin-clear")["ok"].boolean(), "clear ok");
  check(!e.c->ask("build:signin-status")["signedIn"].boolean(), "cleared sign-in reported");
}

static void testDashboardCalls() {
  Env e = makeEnv("dash", port(1), port(2));
  CopilotFake fake;
  fake.on(*e.c);
  seedModels(e, true);
  seedScripts(e);
  RouterSim router;
  router.state = {{"tiny", "loaded"}, {"tiny2", "unloaded"}};
  router.slotsBody = "[{\"timings\":{\"predicted_per_second\":31.26}}]";
  router.metricsBody =
      "llamacpp:prompt_tokens_total 28\nllamacpp:tokens_predicted_total 16\n"
      "llamacpp:tokens_predicted_seconds_total 0.173635\nllamacpp:predicted_tokens_seconds 0\n";
  FakeServer routerServer;
  routerServer.port = port(1);
  routerServer.handle = [&](const string& method, const string& target, const string& body) {
    return router.route(method, target, body);
  };
  const bool routerUp = routerServer.start();
  check(routerUp, "router server up");
  if (!routerUp) {
    printf("router server error=%d\n", routerServer.lastError);
    fflush(stdout);
  }
  FakeServer servicesServer;
  servicesServer.port = port(2);
  servicesServer.handle = [](const string& method, const string& target, const string&) -> FakeRoute {
    if (method == "GET" && target == "/health")
      return {200,
              "{\"npu\":{\"ready\":true,\"speech\":{\"whisper\":{\"loaded\":true}}},"
              "\"cpu_models_loaded\":{\"m\":true,\"x\":false}}"};
    return {404, "{}"};
  };
  const bool servicesUp = servicesServer.start();
  check(servicesUp, "services server up");
  if (!servicesUp) {
    printf("services server error=%d\n", servicesServer.lastError);
    fflush(stdout);
  }

  const Json snap = e.c->ask("dashboard:snapshot");
  check(snap["engine"]["running"].boolean(), "snapshot sees the router");
  check(snap["engine"]["port"].integer() == port(1), "snapshot names the port");
  check(snap["models"].items().size() == 2, "snapshot lists both models");
  Json tiny;
  if (!snap["models"].items().empty()) tiny = snap["models"].items()[0];
  check(tiny["id"].string() == "tiny" && tiny["loaded"].boolean(), "tiny loaded");
  check(tiny["health"].string() == "loaded", "tiny health");
  check(tiny["analytics"]["tokensPerSec"].number() == 31.3, "slot speed wins");
  check(snap["models"]["x"].string().empty(), "models is a list");
  check(snap["services"]["running"].boolean() && snap["services"]["port"].integer() == port(2), "services seen");
  check(snap["servicesRawLoaded"].items().size() == 2, "services models parsed");
  check(snap["together"]["ids"].is(Json::Array), "together combo present");
  check(os::isFile(e.repo + L"\\config\\model-modes.json"), "modes file written");

  const Json unload = e.c->ask("dashboard:unload", {Json("tiny")});
  check(unload["ok"].boolean() && unload["detail"].string() == "tiny is unloaded.", "unload works");
  const Json unloadBad = e.c->ask("dashboard:unload", {Json("..")});
  check(!unloadBad["ok"].boolean() && unloadBad["detail"].string() == "That model id is not valid.",
        "hostile unload refused");

  // Loading tiny back, then tiny2 unloads it first, so tiny2 takes the swap slot.
  const Json reload = e.c->ask("dashboard:load", {Json("tiny")});
  check(reload["ok"].boolean() && reload["detail"].string().find("tiny is loaded.") != string::npos, "tiny loads back");
  const Json load = e.c->ask("dashboard:load", {Json("tiny2")});
  check(load["ok"].boolean(), "load works");
  check(load["detail"].string().find("tiny was unloaded first, so tiny2 takes the swap slot.") != string::npos,
        "swap slot explained");
  check(load["detail"].string().find("tiny2 is loaded.") != string::npos, "loaded confirmed");
  const Json again = e.c->ask("dashboard:load", {Json("tiny2")});
  check(again["ok"].boolean() && again["detail"].string() == "tiny2 is already loaded.", "loaded load repeats");
  const Json ghost = e.c->ask("dashboard:load", {Json("ghost")});
  check(!ghost["ok"].boolean() && ghost["detail"].string() == "ghost is not downloaded.", "unknown load refused");

  // Modes: ice, already, bad mode, thaw. No Copilot database here, so its list is untouched.
  const wstring home = fresh("dash-home");
  const EnvGuard user(L"USERPROFILE", home);
  const Json ice = e.c->ask("dashboard:set-mode", {Json("tiny"), Json("iced")});
  check(ice["ok"].boolean(), "ice works");
  check(ice["detail"].string().find("tiny is now iced (parked, not served).") != string::npos, "ice confirmed");
  check(ice["detail"].string().find("Copilot is not installed on this PC") != string::npos, "no copilot said");
  check(e.c->settings().modelModes.at("tiny") == "iced", "mode saved");
  const Json already = e.c->ask("dashboard:set-mode", {Json("tiny"), Json("iced")});
  check(already["ok"].boolean() && already["detail"].string() == "tiny is already iced.", "ice repeats");
  const Json badMode = e.c->ask("dashboard:set-mode", {Json("tiny"), Json("parked")});
  check(!badMode["ok"].boolean() && badMode["detail"].string() == "That mode is not valid.", "bad mode refused");
  const Json thaw = e.c->ask("dashboard:set-mode", {Json("tiny"), Json("swap")});
  check(thaw["ok"].boolean() && thaw["detail"].string().find("tiny is now on demand.") != string::npos, "thaw works");
  check(thaw["detail"].string().find("Copilot is not installed on this PC") != string::npos, "thaw without Copilot");
  // With a Copilot database the thaw puts the recipe back and says so. The closer is faked: the status call is
  // unknown, so the app counts as closed and the script runs straight ahead.
  check(os::makeFolders(home + L"\\.copilot"), "fake copilot folder made");
  check(os::writeFile(home + L"\\.copilot\\data.db", ""), "fake copilot database made");
  fake.on(*e.c);
  const Json iceAgain = e.c->ask("dashboard:set-mode", {Json("tiny"), Json("iced")});
  check(iceAgain["ok"].boolean(), "ice again works");
  const Json thawBack = e.c->ask("dashboard:set-mode", {Json("tiny"), Json("swap")});
  check(thawBack["ok"].boolean() &&
            thawBack["detail"].string().find("added back to Copilot's list") != string::npos,
        "thaw note added");
  // The router answering rubbish: nothing parses, but nothing throws either.
  RouterSim rubbish;
  rubbish.healthCode = 200;
  rubbish.healthBody = "not json";
  rubbish.modelsCode = 200;
  FakeServer rubbishServer;
  rubbishServer.port = port(5);
  rubbishServer.handle = [&](const string& method, const string& target, const string& body) {
    return rubbish.route(method, target, body);
  };
  const bool rubbishUp = rubbishServer.start();
  check(rubbishUp, "rubbish server up");
  if (!rubbishUp) {
    printf("rubbish server error=%d\n", rubbishServer.lastError);
    fflush(stdout);
  }
  Env bad2 = makeEnv("dashrubbish", port(5), port(9));
  const Json badSnap = bad2.c->ask("dashboard:snapshot");
  check(!badSnap["engine"]["running"].boolean(), "rubbish health means stopped");
  rubbishServer.stopNow();

  // Nothing listening: the refusal says so.
  Env quiet = makeEnv("dashquiet", port(3), port(9));
  const Json quietUnload = quiet.c->ask("dashboard:unload", {Json("tiny")});
  check(!quietUnload["ok"].boolean() && quietUnload["detail"].string().find("nothing") != string::npos,
        "refused connection said");
  const Json quietSnap = quiet.c->ask("dashboard:snapshot");
  check(!quietSnap["engine"]["running"].boolean(), "silent router means stopped");

  // A server that never ends: the snapshot still answers, marked stopped.
  FakeServer hangServer;
  hangServer.port = port(4);
  hangServer.handle = [](const string&, const string&, const string&) { return FakeRoute{200, "{}", true}; };
  const bool hangUp = hangServer.start();
  check(hangUp, "hang server up");
  if (!hangUp) {
    printf("hang server error=%d\n", hangServer.lastError);
    fflush(stdout);
  }
  Env hanging = makeEnv("dashhang", port(4), port(9));
  const double start = os::nowMs();
  const Json hangSnap = hanging.c->ask("dashboard:snapshot");
  const double took = os::nowMs() - start;
  check(!hangSnap["engine"]["running"].boolean(), "hanging router means stopped");
  check(took < 60000, "hanging router answered in time");
  hangServer.stopNow();

  routerServer.stopNow();
  servicesServer.stopNow();
}

int wmain(int argc, wchar_t** argv) {
  if (argc < 2) return puts("copilot_test EMPTY_FOLDER"), 2;
  WSADATA data{};
  if (WSAStartup(MAKEWORD(2, 2), &data) != 0) {
    printf("FAIL winsock did not start\n");
    return 1;
  }
  tmpRoot = os::join(argv[1], L"copilot");
  os::makeFolders(tmpRoot);

  section("provider list");
  testProviderList();
  section("mcp merge");
  testMcpMerge();
  section("with copilot closed");
  testWithCopilotClosed();
  section("hermes");
  testHermesRules();
  section("dashboard rules");
  testDashboardRules();
  section("copilot models");
  testCopilotModels();
  section("sign-in rules");
  testSignInRules();
  section("center calls");
  testCenterCalls();
  section("hermes and sign-in calls");
  testHermesAndSignInCalls();
  section("dashboard calls");
  testDashboardCalls();

  WSACleanup();
  printf("%d checks, %d failures\n", total, failures);
  return failures;
}



