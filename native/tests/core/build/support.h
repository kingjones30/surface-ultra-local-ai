// Shared ground for the Build Mode tests: the check counter, scratch folders below tmp/ (never the user's),
// a working copy with the catalog recipe the tests use, and the loopback test server on a free port.
#pragma once
#include <atomic>
#include <cstdio>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include <winsock2.h>
#include <ws2tcpip.h>

#include "core.h"
#include "deploy.h"

using std::string;
using std::vector;
using std::wstring;

extern int checks;
extern int failures;
void check(bool ok, const std::string& what);

// ---- scratch folders below tmp/, never the user's

void setTestFolder(const wchar_t* folder);
wstring tmpRoot();
wstring freshDir(const wchar_t* name);
bool put(const wstring& path, const string& text);

// A working copy with the catalog recipe the tests use, plus settings that point at it.
struct Fixture {
  wstring install, data, repo, local, models;
  int routerPort = 9961;
};
Json testRecipe(const string& id = "test-recipe");
extern const char* kStandard;
Fixture makeFixture(const wchar_t* name, int routerPort);
core::Core makeCore(const Fixture& f);

// ---- loopback test server (Winsock). A free port on 127.0.0.1 only, read back from the system.

string httpJson(int status, const string& body);

struct FakeRouter {
  std::function<string(const string& method, const string& path, const string& body)> handle;
  std::atomic<bool> stop{false};
  std::mutex seenMutex;
  vector<string> seen;
  SOCKET sock = INVALID_SOCKET;
  std::thread thread;
  int port = 0;

  bool start() {
    WSADATA wsa = {};
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) return false;
    SOCKET s = socket(AF_INET, SOCK_STREAM, 0);
    if (s == INVALID_SOCKET) return false;
    sockaddr_in addr = {};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port = 0;  // a free port from the system, read back below
    if (bind(s, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0 || listen(s, 8) != 0) {
      closesocket(s);
      return false;
    }
    int size = sizeof(addr);
    if (getsockname(s, reinterpret_cast<sockaddr*>(&addr), &size) != 0 || ntohs(addr.sin_port) == 0) {
      closesocket(s);
      return false;
    }
    sock = s;
    port = ntohs(addr.sin_port);
    thread = std::thread([this] {
      while (!stop) {
        fd_set read = {};
        FD_ZERO(&read);
        FD_SET(sock, &read);
        timeval wait = {0, 100000};
        if (select(0, &read, nullptr, nullptr, &wait) <= 0) continue;
        SOCKET client = accept(sock, nullptr, nullptr);
        if (client == INVALID_SOCKET) continue;
        string request;
        char buf[4096];
        for (;;) {
          const int got = recv(client, buf, sizeof(buf), 0);
          if (got <= 0) break;
          request.append(buf, static_cast<size_t>(got));
          const size_t head = request.find("\r\n\r\n");
          if (head != string::npos) {
            size_t length = 0;
            const size_t cl = request.find("Content-Length:");
            if (cl != string::npos && cl < head) length = static_cast<size_t>(atoi(request.c_str() + cl + 15));
            if (request.size() >= head + 4 + length) break;
          }
          if (request.size() > (1 << 20)) break;
        }
        string method, path;
        const size_t sp = request.find(' ');
        if (sp != string::npos) {
          method = request.substr(0, sp);
          const size_t sp2 = request.find(' ', sp + 1);
          if (sp2 != string::npos) path = request.substr(sp + 1, sp2 - sp - 1);
        }
        string body;
        const size_t head = request.find("\r\n\r\n");
        if (head != string::npos) body = request.substr(head + 4);
        {
          std::lock_guard lock(seenMutex);
          seen.push_back(method + " " + path);
        }
        const string response = handle ? handle(method, path, body) : string();
        if (!response.empty()) send(client, response.c_str(), static_cast<int>(response.size()), 0);
        closesocket(client);
      }
    });
    return true;
  }

  bool saw(const string& prefix) {
    std::lock_guard lock(seenMutex);
    for (const string& s : seen) {
      if (s.rfind(prefix, 0) == 0) return true;
    }
    return false;
  }

  void finish() {
    stop = true;
    if (thread.joinable()) thread.join();
    if (sock != INVALID_SOCKET) closesocket(sock);
    sock = INVALID_SOCKET;
    WSACleanup();
  }
};

core::deploy::GateCtx gateCtx(core::Core& core, const Json& recipe, FakeRouter& router);

// A fake router that answers the standard gates. Flags script one broken answer at a time.
struct ScriptedRouter {
  FakeRouter router;
  // failures by path prefix: "500", "rubbish" (non-JSON), "hang" (sleep past the timeout).
  string chatMode, healthMode, modelsMode, loadState = "loaded";
  string cacheMode;  // "stingy", "no-usage", "cache-n", "turn1-500"
  bool loadedPosted = false;
  bool loadStuck = false;  // POST answers but the state never reaches loaded
  string visionAnswer = "HERON 6274 is written in the image.";
  string fixedAnswer = "Pong.";
  bool emptyAnswer = false;  // every chat answer carries no text
  bool loopTools = false;    // every chat answer is a tool call that goes nowhere
  bool streamChat = false;   // answer chat as server-sent events, as stream_chat reads them
  bool toolOk = true;
  string longReason = "length";
  double benchTokS = 60;
  bool benchNoTimings = false;

  static string chatBody(const string& answer, double promptTokens, double cached = -1, bool tool = false,
                         bool vision = false, double tokS = 60) {
    string usage = "\"usage\":{\"prompt_tokens\":" + std::to_string(static_cast<long long>(promptTokens)) +
                   ",\"completion_tokens\":5";
    if (cached >= 0) usage += ",\"prompt_tokens_details\":{\"cached_tokens\":" + std::to_string(cached) + "}";
    usage += "}";
    string message;
    if (tool) {
      message =
          "\"message\":{\"role\":\"assistant\",\"content\":null,\"tool_calls\":[{\"id\":\"1\",\"type\":\"function\","
          "\"function\":{\"name\":\"get_weather\",\"arguments\":\"{\\\"city\\\": \\\"Lisbon\\\"}\"}}]}";
    } else {
      message = "\"message\":{\"role\":\"assistant\",\"content\":\"" + answer + "\"}";
    }
    return "{\"id\":\"c\",\"object\":\"chat.completion\",\"choices\":[{\"index\":0," + message +
           ",\"finish_reason\":\"stop\"}],\"timings\":{\"predicted_per_second\":" + std::to_string(tokS) + "}," +
           usage + "}";
    (void)vision;
  }

  static string sse(const string& deltaJson) {
    const string body = "data: " + deltaJson + "\n\ndata: [DONE]\n\n";
    return "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: " +
           std::to_string(body.size()) + "\r\nconnection: close\r\n\r\n" + body;
  }

  string handle(const string& method, const string& path, const string& body) {
    if (path == "/health") {
      if (healthMode == "500") return httpJson(500, "{\"status\":\"broken\"}");
      if (healthMode == "rubbish") return "HTTP/1.1 200 OK\r\ncontent-length: 3\r\n\r\n???";
      if (healthMode == "down") return httpJson(500, "{}");
      return httpJson(200, "{\"status\":\"ok\"}");
    }
    if ((path == "/models" || path == "/models/state") && method == "GET") {
      if (modelsMode == "500") return httpJson(500, "{}");
      if (modelsMode == "missing") return httpJson(200, "{\"data\":[]}");
      return httpJson(200, "{\"data\":[{\"id\":\"test-recipe\",\"status\":\"" + loadState + "\"}]}");
    }
    if (path == "/models/load") {
      loadedPosted = true;
      if (loadState == "missing-model") return httpJson(404, "{}");
      if (!loadStuck) loadState = "loaded";
      return httpJson(200, "{\"ok\":true}");
    }
    if (path == "/v1/chat/completions") {
      if (streamChat && emptyAnswer) return sse("{\"choices\":[{\"index\":0,\"delta\":{}}]}");
      if (streamChat && loopTools)
        return sse("{\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"1\","
                   "\"function\":{\"name\":\"get_weather\",\"arguments\":\"{\\\"city\\\": "
                   "\\\"Lisbon\\\"}\"}}]}}]}");
      if (emptyAnswer) return httpJson(200, chatBody("", 10));
      if (loopTools) return httpJson(200, chatBody("", 20, -1, true));
      if (chatMode == "500") return httpJson(500, "{}");
      if (chatMode == "rubbish") return "HTTP/1.1 200 OK\r\ncontent-length: 5\r\n\r\nhello";
      if (chatMode == "hang") {
        std::this_thread::sleep_for(std::chrono::seconds(5));
        return httpJson(200, chatBody("late", 10));
      }
      if (body.find("What text is written in this image") != string::npos)
        return httpJson(200, chatBody(visionAnswer, 200));
      if (body.find("Lisbon") != string::npos && body.find("tools") != string::npos) {
        if (toolOk) return httpJson(200, chatBody("", 20, -1, true));
        return httpJson(200, chatBody("It is sunny.", 20));
      }
      if (body.find("continuous explanation") != string::npos) {
        if (longReason == "length")
          return httpJson(200,
                          "{\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":\"long text\"},"
                          "\"finish_reason\":\"length\"}],\"usage\":{\"completion_tokens\":1500}}");
        return httpJson(200,
                        "{\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":\"long text\"},"
                        "\"finish_reason\":\"" +
                            longReason + "\"}],\"usage\":{\"completion_tokens\":10}}");
      }
      // Turn 2 asks "And rule 42?": the system prompt itself names every rule, so the user question decides.
      if (body.find("Rule 1") != string::npos) {
        if (body.find("And rule 42") != string::npos) {
          if (cacheMode == "stingy") return httpJson(200, chatBody("Rule 42 says hi.", 400, 10));
          if (cacheMode == "cache-n")
            return httpJson(200,
                            "{\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":\"cached\"},"
                            "\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":400},\"timings\":{\"cache_n\":"
                            "380}}");
          return httpJson(200, chatBody("Rule 42 says hi.", 400, 360));
        }
        if (cacheMode == "turn1-500") return httpJson(500, "{}");
        if (cacheMode == "no-usage")
          return httpJson(200,
                          "{\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":\"hi\"},"
                          "\"finish_reason\":\"stop\"}]}");
        return httpJson(200, chatBody("Rule 7 says hi.", 400));
      }
      if (body.find("Say pong") != string::npos) return httpJson(200, chatBody(fixedAnswer, 10));
      // Bench prompts: the code edit carries the long function list.
      if (benchNoTimings)
        return httpJson(200,
                        "{\"choices\":[{\"message\":{\"role\":\"assistant\",\"content\":\"bench\"},"
                        "\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":10}}");
      return httpJson(200, chatBody("bench text", 1000, -1, false, false, benchTokS));
    }
    return httpJson(404, "{}");
  }

  bool start() {
    auto self = this;
    router.handle = [self](const string& method, const string& path, const string& body) {
      return self->handle(method, path, body);
    };
    return router.start();
  }
  void finish() { router.finish(); }
};

// The script path of the loop: order, stop on failure, dry run, rollback, no agent.
struct DeployCalls {
  vector<string> order;
  bool present = false;
  bool downloadOk = true, routerOk = true, registerOk = true;
  string downloadDetail = "downloaded";
  Json mainGates, copilotGates;
  long long rollbacks = 0;
  bool stopped = false;
};

// One function per area file.
void testLaunch();
void testBuildCalls();
void testAppCalls();
void testSession();
void testEvents();
void testTimeline();
void testJournal();
void testPreset();
void testRouterTools();
void testModels();
void testScriptHelpers();
void testGates();
void testStandards();
void testDeploy();
void testAgentTools();
void testAgentChat();
void testGuided();
void testAgent();
void testRecipeFiles();
void testMcp();
void testCopilot();
