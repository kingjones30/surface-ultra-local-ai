// engine_check: runs the rules of CONTRACT.md against a real engine and a real model.
//   engine_check [--dll engine.dll] [--config file.json] [--model id] [--describe-model file.json]
//                [--image file.png] [--lifecycle]
// --lifecycle also starts and stops the engine: only for an engine nobody else is using.
#include <algorithm>
#include <windows.h>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <fstream>
#include <sstream>
#include <thread>
#include "engine.h"
using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;
static int g_failed = 0, g_passed = 0;
static void check(bool ok, const char* rule, const std::string& detail = {}) {
  (ok ? g_passed : g_failed)++;
  printf("%s  %s%s%s\n", ok ? "pass" : "FAIL", rule, detail.empty() ? "" : "  -  ", detail.c_str());
  fflush(stdout);
}

static void skip(const char* rule, const char* why) { printf("skip  %s  -  %s\n", rule, why); }
static std::string read(const char* file) {
  std::ifstream f(file, std::ios::binary);
  std::stringstream s;
  s << f.rdbuf();
  return s.str();
}

static bool utf8(std::string_view s) {
  return s.empty()
      || MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s.data(), (int) s.size(), nullptr, 0) > 0;
}

static double since(Clock::time_point t) { return std::chrono::duration<double>(Clock::now() - t).count(); }
static std::string sec(double s) {
  char b[32];
  snprintf(b, sizeof b, "%.2f s", s);
  return b;
}

static std::string base64(const std::string& in) {
  static const char* a = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string o;
  for (size_t i = 0; i < in.size(); i += 3) {
    unsigned v = 0;
    for (int k = 0; k < 3; k++) v = v << 8 | (i + k < in.size() ? (unsigned char) in[i + k] : 0);
    for (int k = 0; k < 4; k++) o += i + k > in.size() ? '=' : a[v >> (18 - 6 * k) & 63];
  }
  return o;
}

static Json msg(const char* role, Json content) {
  return Json::object({{"role", role}, {"content", std::move(content)}});
}

struct Turn {
  EngineResult r;
  su_chat_result s{};
  std::string text, thinking;
  std::vector<std::string> tools;
  int pieces = 0;
  bool valid = true;
  double quiet = 0, seconds = 0;
};

static Turn talk(Engine& e, const Json& request, std::function<bool(Turn &, su_event)> go = {}) {
  Turn t;
  auto began = Clock::now(), last = began;
  t.r = e.chat(request, [&](su_event k, std::string_view s) {
    t.quiet = std::max(t.quiet, since(last));
    last = Clock::now();
    t.valid = t.valid && utf8(s);
    if (k == SU_EVENT_TEXT) {
      t.text += s;
      t.pieces++;
    } else if (k == SU_EVENT_THINKING) {
      t.thinking += s;
      t.pieces++;
    } else if (k == SU_EVENT_TOOL_CALL) t.tools.emplace_back(s);
    return !go || go(t, k);
  }, t.s);
  t.seconds = since(began);
  return t;
}

int main(int argc, char **argv) {
  SetConsoleOutputCP(CP_UTF8);
  std::wstring dll;
  Json config = Json::object(), model;
  std::string id, image;
  bool lifecycle = false;
  for (int i = 1; i < argc; i++) {
    std::string a = argv[i], v = i + 1 < argc ? argv[i + 1] : "";
    if (a == "--lifecycle") {
      lifecycle = true;
      continue;
    }
    i++;
    if (a == "--dll") {
      wchar_t full[MAX_PATH];
      GetFullPathNameA(v.c_str(), 0, nullptr, nullptr);
      MultiByteToWideChar(CP_ACP, 0, v.c_str(), -1, full, MAX_PATH);
      wchar_t abs[MAX_PATH];
      GetFullPathNameW(full, MAX_PATH, abs, nullptr);
      dll = abs;
    } else if (a == "--config") {
      if (!Json::parse(read(v.c_str()), config)) {
        puts("The config file is not JSON.");
        return 2;
      }
    } else if (a == "--model") id = v;
    else if (a == "--image") image = v;
    else if (a == "--describe-model") {
      if (!Json::parse(read(v.c_str()), model)) {
        puts("The model file is not JSON.");
        return 2;
      }
      id = model["id"].string();
    } else {
      printf("Unknown option %s\n", a.c_str());
      return 2;
    }
  }
  std::string error;
  auto e = Engine::open(dll, config, [](std::string_view s) {
    printf("log   %.*s\n", (int) s.size(), s.data());
  }, error);
  check(e != nullptr, "opens and offers interface version 1", error);
  if (!e) return 1;
  auto info = e->describe();
  check(!info.name.empty(), "says its name", info.name + " " + info.version);
  check(info.prompt_cache, "supports prompt caching (required)");
  EngineState st;
  auto t0 = Clock::now();
  check(e->state(st), "state() is valid JSON");
  check(since(t0) < 1, "state() answers within a second", sec(since(t0)));
  if (lifecycle) {
    int beats = 0;
    t0 = Clock::now();
    auto r = e->start([&](su_event, std::string_view) {
      beats++;
      return true;
    });
    e->state(st);
    check(r && st.running, "start() returns when it is ready", r.error + sec(since(t0)));
    t0 = Clock::now();
    check(bool(e->start()), "start() twice is not an error", sec(since(t0)));
  }
  if (!st.running) {
    puts("The engine is not running, so the rest cannot be checked. Use --lifecycle to start it here.");
    return 1;
  }
  if (id.empty() && !st.models.empty()) id = st.models[0].id;
  if (!model) model = Json::object({{"id", id}});
  printf("      model: %s\n", id.c_str());
  check(e->load(Json::object({{"id", "no-such-model"}})).status == SU_NOT_FOUND,
      "load() of an unknown model says not found");
  Json one = Json::array({msg("user", "Say hi.")});
  auto bad = talk(*e, Json::object({{"model", "no-such-model"}, {"messages", one}}));
  check(bad.r.status == SU_NOT_FOUND && !bad.r.error.empty(), "chat() with an unknown model says not found",
      bad.r.error);
  check(talk(*e, Json::object({{"messages", one}})).r.status == SU_BAD_REQUEST,
      "chat() without a model says bad request");
  check(talk(*e, Json::object({{"model", id}})).r.status == SU_BAD_REQUEST,
      "chat() without messages says bad request");
  t0 = Clock::now();
  auto last = t0;
  double quiet = 0;
  auto loaded = e->load(model, [&](su_event, std::string_view) {
    quiet = std::max(quiet, since(last));
    last = Clock::now();
    return true;
  });
  check(bool(loaded), "load() returns when the model is ready", loaded.error + sec(since(t0)));
  if (!loaded) return 1;
  EngineModel me;
  auto look = [&] {
    e->state(st);
    for (auto& m : st.models) if (m.id == id) me = m;
    return me.state;
  };
  check(look() == "loaded", "state() then says loaded", me.state);
  check(me.context > 0, "state() says the context size", std::to_string(me.context));
  auto about = e->describe();
  check(!about.version.empty(), "describe() says the version", about.version);
  // One conversation, two turns: the second must not read the first again.
  std::string rules = "You answer in plain sentences.";
  for (int i = 1; i <= 40; i++) rules += " Rule " + std::to_string(i)
      + ": keep answers short, correct and friendly, and never mention rule number " + std::to_string(i) + ".";
  Json talk1 = Json::array({msg("system", rules), msg("user", "Name three fruits, separated by commas.")});
  auto a = talk(*e,
      Json::object({{"model", id}, {"messages", talk1}, {"max_tokens", 400},
          {"seed", static_cast<long long>(GetTickCount64() & 0xffffff)}}));
  check(a.r && !a.text.empty(), "chat() answers", a.r.error + a.text.substr(0, 60));
  check(a.pieces > 1, "the answer arrives in pieces", std::to_string(a.pieces));
  check(a.valid, "every piece is whole UTF-8");
  check(std::string(a.s.finish) == "stop", "finish says stop", a.s.finish);
  check(a.s.prompt_tokens > 0 && a.s.generated_tokens > 0 && a.s.generate_ms > 0, "reports tokens and time",
      std::to_string(a.s.prompt_tokens) + " prompt, " + std::to_string(a.s.generated_tokens) + " generated");
  talk1.push(msg("assistant", a.text)).push(msg("user", "And two vegetables?"));
  auto b = talk(*e, Json::object({{"model", id}, {"messages", talk1}, {"max_tokens", 400}}));
  check(b.r && b.s.cached_tokens >= a.s.prompt_tokens * 8 / 10,
      "turn 2 reuses at least 80% of turn 1's prompt", std::to_string(b.s.cached_tokens) + " of "
      + std::to_string(b.s.prompt_tokens) + " reused");
  auto u = talk(*e,
      Json::object({{"model", id},
          {"messages",
              Json::array({msg("user", "Repeat exactly, with nothing added: Grüße 你好 🙂👩‍💻 Ελλάδα")})},
          {"max_tokens", 400}}));
  check(u.valid && u.text.find("你好") != std::string::npos && u.text.find("🙂") != std::string::npos,
      "other scripts and emoji survive", u.text);
  auto l = talk(*e,
      Json::object({{"model", id},
          {"messages", Json::array({msg("user", "Count from 1 to 500, one number per line.")})},
          {"max_tokens", 20}}));
  check(std::string(l.s.finish) == "length" && l.s.generated_tokens <= 21, "max_tokens stops with length",
      std::string(l.s.finish) + ", " + std::to_string(l.s.generated_tokens));
  // Cancel while it writes, and while it still reads a long prompt.
  Clock::time_point asked{};
  auto stop_after = [&](int pieces) {
    return[&, pieces](Turn& t, su_event) {
      if (t.pieces < pieces) return true;
      if (asked == Clock::time_point{}) asked = Clock::now();
      return false;
    };
  };
  auto c = talk(*e,
      Json::object({{"model", id},
          {"messages", Json::array({msg("user", "Write a very long story about a lighthouse.")})}}),
      stop_after(5));
  check(c.r.status == SU_CANCELLED && since(asked) < 1, "cancel while writing returns within a second",
      sec(since(asked)));
  std::string book = "Reading check " + std::to_string(GetTickCount64()) + ".";
  for (int i = 0; i < 9000; i++) book += " item" + std::to_string(i * 7919 % 100003);
  asked = {};
  auto p = talk(*e,
      Json::object({{"model", id}, {"messages", Json::array({msg("user", book)})}, {"max_tokens", 8}}),
      [&](Turn& t, su_event) {
    (void) t;
    if (asked == Clock::time_point{}) asked = Clock::now();
    return since(asked) < 0.3;
  });
  check(p.r.status == SU_CANCELLED && since(asked) < 1.3,
      "cancel while reading a long prompt returns within a second", sec(since(asked) - 0.3));
  auto after = talk(*e, Json::object({{"model", id}, {"messages", one}, {"max_tokens", 60}}));
  check(bool(after.r), "answers normally after a cancel", after.r.error);
  std::atomic<bool> busy{true};
  double slowest = 0;
  int looks = 0;
  std::thread watcher([&] {
    while (busy) {
      EngineState s;
      auto w = Clock::now();
      e->state(s);
      slowest = std::max(slowest, since(w));
      looks++;
      std::this_thread::sleep_for(100ms);
    }
  });
  auto w = talk(*e,
      Json::object({{"model", id},
          {"messages", Json::array({msg("user", "Write four sentences about rain.")})},
          {"max_tokens", 300}}));
  busy = false;
  watcher.join();
  check(w.r && slowest < 1, "state() stays quick while chat() runs", std::to_string(looks)
      + " calls, slowest " + sec(slowest));
  check(w.quiet < 0.6 && quiet < 0.6, "never silent for more than half a second",
      sec(std::max(w.quiet, quiet)));
  if (info.tools) {
    Json tool;
    Json::parse(R"([{"type":"function","function":{"name":"get_weather","description":"Weather for a city","parameters":{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}}}])",
        tool);
    auto t = talk(*e,
        Json::object({{"model", id},
            {"messages", Json::array({msg("user", "What is the weather in Oslo? Use the tool.")})},
            {"tools", tool}, {"max_tokens", 800}}));
    Json call, args;
    bool ok = t.tools.size() == 1 && Json::parse(t.tools[0], call)
        && Json::parse(call["arguments"].string(), args);
    check(ok && call["name"].string() == "get_weather"
        && args["city"].string().find("Oslo") != std::string::npos && !call["id"].string().empty(),
        "a tool call arrives whole", t.tools.empty() ? t.text.substr(0, 80) : t.tools[0]);
  } else skip("a tool call arrives whole", "the engine has no tools");
  if (info.images && me.images && !image.empty()) {
    Json parts = Json::array({Json::object({{"type", "text"},
        {"text", "What is the main colour of this picture? One word."}}),
        Json::object({{"type", "image_url"},
            {"image_url",
                Json::object({{"url", "data:image/png;base64," + base64(read(image.c_str()))}})}})});
    auto t = talk(*e,
        Json::object({{"model", id}, {"messages", Json::array({msg("user", parts)})}, {"max_tokens", 400}}));
    for (auto& ch : t.text) ch = (char) tolower(ch);
    check(t.r && t.text.find("red") != std::string::npos, "reads an image (the test picture is red)",
        t.r.error + t.text.substr(0, 60));
  } else skip("reads an image", image.empty() ? "no --image given" : "this model has no vision");
  if (info.thinking) {
    Json q = Json::array({msg("user", "What is 17 * 23? Think first.")});
    auto off = talk(*e,
        Json::object({{"model", id}, {"messages", q}, {"thinking", "off"}, {"max_tokens", 1500}}));
    check(off.r && off.thinking.empty() && !off.text.empty(), "thinking off answers without thinking",
        off.r.error);
  } else skip("thinking off answers without thinking", "the engine has no thinking control");
  if (lifecycle) {
    check(bool(e->unload(id)) && look() == "unloaded", "unload() returns when it is unloaded", me.state);
    check(bool(e->unload(id)), "unload() twice is not an error");
    t0 = Clock::now();
    auto r = e->stop();
    e->state(st);
    check(r && !st.running, "stop() returns when it has stopped", r.error + sec(since(t0)));
    check(bool(e->stop()), "stop() twice is not an error");
    check(talk(*e, Json::object({{"model", id}, {"messages", one}})).r.status == SU_NOT_RUNNING,
        "chat() on a stopped engine says not running");
  }
  printf("\n%d passed, %d failed\n", g_passed, g_failed);
  return g_failed ? 1 : 0;
}
