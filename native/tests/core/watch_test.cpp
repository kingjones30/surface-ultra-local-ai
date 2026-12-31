// Monitor, Bench and Doctor: their rules, their calls against a played server, and broken input. The repair that opens
// Windows Security is left out, because it would open on this PC.
#include <winsock2.h>
#include <ws2tcpip.h>

#include <atomic>
#include <cstdio>
#include <map>
#include <memory>
#include <mutex>
#include <thread>

#include "bench_rules.h"
#include "build_info.h"
#include "core.h"
#include "doctor_rules.h"
#include "logic.h"
#include "monitor_rules.h"
#include "trust.h"

using std::string;
using std::vector;
using std::wstring;

namespace {

int g_checks = 0;
int g_failures = 0;

void check(bool done, const string& what) {
  g_checks++;
  if (!done) {
    g_failures++;
    std::printf("FAIL: %s\n", what.c_str());
    std::fflush(stdout);
  }
}

void checkClose(double actual, double expected, double tol, const string& what) {
  check(std::isfinite(actual) && std::fabs(actual - expected) <= tol, what + " (got " + std::to_string(actual) + ")");
}

Json pj(const string& text, const string& what) {
  Json j;
  check(Json::parse(text, j), "parses: " + what);
  return j;
}

wstring workFolder(int argc, wchar_t** argv) {
  if (argc > 1) return argv[1];
  wchar_t exe[1024]{};
  GetModuleFileNameW(nullptr, exe, 1024);
  return os::join(os::parent(exe), L"tmp");
}

// ---- a small loopback server for the tests that need one

struct Route {
  int status = 200;
  string body;
  bool hang = false;  // read the question, then never answer
  bool drop = false;  // close without answering
};

class LoopServer {
 public:
  int port() const { return port_; }  // chosen by Windows, so nothing else is in the way
  ~LoopServer() { stop(); }
  void route(const string& path, const Route& r) { routes_[path] = r; }
  bool start() {
    listen_ = ::socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (listen_ == INVALID_SOCKET) return false;
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (::bind(listen_, reinterpret_cast<sockaddr*>(&addr), sizeof addr) != 0) return false;
    int size = sizeof addr;
    if (::listen(listen_, 8) != 0 ||::getsockname(listen_, reinterpret_cast<sockaddr *>(&addr), &size) != 0)
      return false;
    port_ = ntohs(addr.sin_port);
    thread_ = std::thread([this] { serve(); });
    return true;
  }
  void stop() {
    stop_ = true;
    if (thread_.joinable()) thread_.join();
    if (listen_ != INVALID_SOCKET) {
      ::closesocket(listen_);
      listen_ = INVALID_SOCKET;
    }
  }

 private:
  void serve() {
    while (!stop_) {
      fd_set readable;
      FD_ZERO(&readable);
      FD_SET(listen_, &readable);
      timeval wait{0, 100000};
      if (::select(0, &readable, nullptr, nullptr, &wait) <= 0) continue;
      const SOCKET c = ::accept(listen_, nullptr, nullptr);
      if (c == INVALID_SOCKET) continue;
      handle(c);
      ::closesocket(c);
    }
  }
  void handle(SOCKET c) {
    const DWORD timeout = 3000;
    ::setsockopt(c, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&timeout), sizeof timeout);
    string req;
    char block[4096]{};
    for (int i = 0; i < 16 && req.find("\r\n\r\n") == string::npos; i++) {
      const int n = ::recv(c, block, sizeof block, 0);
      if (n <= 0) return;
      req.append(block, static_cast<size_t>(n));
    }
    const string first = req.substr(0, req.find("\r\n"));
    string path;
    const size_t s1 = first.find(' ');
    if (s1 != string::npos) {
      const size_t s2 = first.find(' ', s1 + 1);
      path = first.substr(s1 + 1, s2 == string::npos ? string::npos : s2 - s1 - 1);
    }
    const auto it = routes_.find(path);
    const Route r = it == routes_.end() ? Route{404, "nope", false, false} : it->second;
    if (r.drop) return;
    if (r.hang) {
      for (int i = 0; i < 300 && !stop_; i++) Sleep(100);
      return;
    }
    const string out = "HTTP/1.1 " + std::to_string(r.status) + " ok\r\nContent-Length: " +
                       std::to_string(r.body.size()) + "\r\nConnection: close\r\n\r\n" + r.body;
    ::send(c, out.data(), static_cast<int>(out.size()), 0);
  }
  int port_ = 0;
  SOCKET listen_ = INVALID_SOCKET;
  std::thread thread_;
  std::atomic_bool stop_{false};
  std::map<string, Route> routes_;
};

struct Pushes {
  std::mutex m;
  vector<std::pair<string, Json>> all;
  void clear() {
    std::lock_guard lock(m);
    all.clear();
  }
  bool has(const string& channel) {
    std::lock_guard lock(m);
    for (const auto& [name, value] : all) {
      if (name == channel) return true;
    }
    return false;
  }
};

wstring g_tmp;

bool hasMember(const Json& j, const string& key) {
  for (const auto& [name, value] : j.members()) {
    if (name == key) return true;
  }
  return false;
}

void monitorRules() {
  using namespace core::monitor_rules;
  // Quoted names with commas, first GPU only.
  check(splitCsv("\"NVIDIA GB10, Super\", 580.88") ==
            (vector<string>{"NVIDIA GB10, Super", "580.88"}),
        "monitor: splitCsv honours quotes");
  {
    const vector<string> fields = {"name", "driver_version", "utilization.gpu", "memory.used",
                                   "memory.total", "temperature.gpu", "power.draw"};
    const Json reading = parseNvidiaSmiCsv(
        "\"NVIDIA GB10, Super\", 580.88, 12, 1024, 16384, 41, 38.5\nOther, 1.0, 1, 2, 3, 4, 5", fields);
    check(reading["name"].string() == "NVIDIA GB10, Super", "monitor: quoted card name");
    check(reading["driver"].string() == "580.88", "monitor: driver");
    check(reading["utilization"].number(-1) == 12, "monitor: utilization");
    check(reading["memoryUsedMiB"].number(-1) == 1024, "monitor: memory used");
    check(reading["memoryTotalMiB"].number(-1) == 16384, "monitor: memory total");
    check(reading["temperatureC"].number(-1) == 41, "monitor: temperature");
    check(reading["powerW"].number(-1) == 38.5, "monitor: power");
    check(!reading["unavailable"], "monitor: available reading has no unavailable");
  }
  // N/A and unsupported fields stay empty and say why.
  {
    const vector<string> fields = {"utilization.gpu", "memory.used", "memory.total", "temperature.gpu",
                                   "power.draw", "name", "driver_version"};
    const Json reading =
        parseNvidiaSmiCsv("7, [N/A], [Not Supported], N/A, [Insufficient Permissions], Card, 555.99", fields);
    check(reading["utilization"].number(-1) == 7, "monitor: keeps a real utilization");
    check(!reading["memoryUsedMiB"] && !reading["memoryTotalMiB"], "monitor: N/A memory is null");
    check(!reading["temperatureC"] && !reading["powerW"], "monitor: N/A temperature and power are null");
    check(reading["notes"]["memory"].string().find("memory used") != string::npos, "monitor: memory note names used");
    check(reading["notes"]["memory"].string().find("memory total") != string::npos,
          "monitor: memory note names total");
    check(reading["notes"]["temperature"].string().find("temperature") != string::npos, "monitor: temperature note");
    check(reading["notes"]["power"].string().find("power") != string::npos, "monitor: power note");
    check(reading["name"].string() == "Card", "monitor: keeps the card name");
    check(reading["driver"].string() == "555.99", "monitor: keeps the driver");
    check(!parseMetric("[N/A]"), "monitor: metric N/A is null");
    check(parseMetric("1,024").number(-1) == 1024, "monitor: grouped thousands");
    checkClose(parseMetric("12,5").number(-1), 12.5, 1e-9, "monitor: single comma is a decimal");
  }
  // No reading is invented from an empty or failed query.
  {
    check(parseNvidiaSmiCsv("", {"name"})["unavailable"].string() == "nvidia-smi returned nothing.",
          "monitor: empty query");
    check(parseNvidiaSmiCsv("Failed to initialize NVML", {"name"})["unavailable"].string().find("Failed to init") !=
              string::npos,
          "monitor: failed query keeps the reason");
    const vector<string> fields = {"utilization.gpu", "memory.used", "memory.total", "temperature.gpu",
                                   "power.draw", "name", "driver_version"};
    const Json header = parseNvidiaSmiCsv(
        "utilization.gpu, memory.used, memory.total, temperature.gpu, power.draw, name, driver_version\n3, 10, 20, "
        "30, 40, Card, 1",
        fields);
    check(header["utilization"].number(-1) == 3, "monitor: header row is skipped");
  }
  // 0-1 is a fraction, 2-100 a percent.
  {
    check(progressPercent(Json(0)).number(-1) == 0, "monitor: percent 0");
    check(progressPercent(Json(0.5)).number(-1) == 50, "monitor: fraction");
    check(progressPercent(Json(1)).number(-1) == 100, "monitor: one is 100");
    check(progressPercent(Json(50)).number(-1) == 50, "monitor: percent");
    check(!progressPercent(Json(101)), "monitor: 101 is not progress");
    check(!progressPercent(Json("nope")), "monitor: words are not progress");
    check(!progressPercent(Json()), "monitor: null is not progress");
    check(!progressPercent(Json(true)), "monitor: booleans are not progress");
    check(loadProgress(pj(R"({"progress":{"value":0.5,"current":"weights"}})", "lp"))["percent"].number(-1) == 50,
          "monitor: value progress");
    check(loadProgress(pj(R"({"progress":{"value":0.5,"current":"weights"}})", "lp"))["stage"].string() == "weights",
          "monitor: progress stage");
    check(loadProgress(pj(R"({"progress":{"done":1,"total":4}})", "lp"))["percent"].number(-1) == 25,
          "monitor: done/total progress");
    check(!loadProgress(pj(R"({"progress":{"value":"nope"}})", "lp"))["percent"], "monitor: word value is null");
    check(!loadProgress(Json("x"))["percent"] && !loadProgress(Json("x"))["stage"],
          "monitor: wrong loadProgress type");
  }
  // Loaded and sleeping models, one loading model without a fake percent.
  {
    const Json view = parseRouterModels(
        pj(R"({"data":[{"id":"gemma","status":{"value":"loaded"}},{"id":"muse","status":{"value":"sleeping"}},{"id":"qwen","status":{"value":"loading"}},{"id":"skip","status":{"value":"unloaded"}},{"id":" ","status":{"value":"loaded"}},{"id":7}]})",
           "models"),
        true);
    check(view["loaded"].items().size() == 2, "monitor: two settled models");
    check(view["loaded"].items()[0]["id"].string() == "gemma", "monitor: loaded id");
    check(view["loaded"].items()[1]["state"].string() == "sleeping", "monitor: sleeping state");
    check(view["loading"]["id"].string() == "qwen", "monitor: loading id");
    check(!view["loading"]["percent"], "monitor: loading without a fake percent");
    check(view["healthy"].boolean(), "monitor: healthy");
    const Json bad = parseRouterModels(pj(R"({"nope":true})", "bad"), false);
    check(!bad["reachable"].boolean() && !bad["error"], "monitor: unreachable without words");
    const Json bad2 = parseRouterModels(pj(R"({"nope":true})", "bad"), true);
    check(bad2["error"].string() == "The router /models list was not a model list.", "monitor: bad list words");
    check(!parseRouterModels(Json(7), true)["loaded"].items().size(), "monitor: wrong models type");
  }
  // NPU ready and only the models that are actually loaded.
  {
    const Json parsed = parseServicesHealth(pj(
        R"({"npu":{"ready":false,"error":"not warmed","speech":{"whisper":{"loaded":true},"idle":{"loaded":false}},"models":{"embed":{"bge":{"loaded_buckets":["a"]},"cold":{"loaded_buckets":[]}}}},"cpu_models_loaded":{"rerank":true,"other":false}})",
        "health"));
    check(parsed["npuReady"].is(Json::Bool) && !parsed["npuReady"].boolean(), "monitor: npu not ready");
    check(parsed["npuError"].string() == "not warmed", "monitor: npu error");
    const vector<string> want = {"rerank", "whisper", "bge"};
    bool loadedOk = parsed["loaded"].items().size() == 3;
    for (const Json& name : parsed["loaded"].items()) {
      loadedOk = loadedOk && name.is(Json::String) &&
                 std::find(want.begin(), want.end(), name.string()) != want.end();
    }
    check(loadedOk, "monitor: only loaded models");
    const Json empty = parseServicesHealth(Json());
    check(!empty["npuReady"] && !empty["npuError"] && empty["loaded"].items().empty(), "monitor: null health");
    check(!parseServicesHealth(Json("x"))["loaded"].items().size(), "monitor: wrong health type");
  }
  // The router's memory with everything it started.
  {
    const Json rows = pj(R"([{"pid":2,"parent":1,"bytes":10},{"pid":3,"parent":2,"bytes":5}])", "rows");
    check(sumProcessTree(rows, 2).number(-1) == 15, "monitor: process tree sum");
    check(!sumProcessTree(rows, 9), "monitor: process tree misses the root");
    check(!sumProcessTree(Json("x"), 2), "monitor: wrong tree type");
  }
  // Hostile: huge numbers and hostile text do not crash and never invent readings.
  {
    check(!parseMetric(string(400, '9')), "monitor: overflowing metric is null");
    check(!parseNvidiaSmiCsv(string(100000, 'x'), {"name"})["name"], "monitor: long rubbish line");
  }
}

void benchRules(const wstring& dir) {
  using namespace core::bench_rules;
  // tok/s, grouped samples, draft acceptance as a fraction.
  check(parsePrintedNumber("1,234").number(-1) == 1234, "bench: grouped integer");
  checkClose(parsePrintedNumber("87,3").number(-1), 87.3, 1e-9, "bench: comma decimal");
  check(parsePrintedNumber("1.204", true).number(-1) == 1204, "bench: dotted thousands");
  {
    const string text =
        "[31mBenchmarking gemma[0m\n"
        "    prose      gen   87.3 tok/s (86/89)   prompt   1,204 tok/s  draft accept 64%\n"
        "codeEdit   gen   87,3 tok/s (1.204/1.205)   prompt   1.204 tok/s\n"
        "    longPrompt request failed";
    const Json parsed = parseBenchOutput(text);
    checkClose(parsed["kinds"]["prose"]["genTokS"].number(-1), 87.3, 1e-9, "bench: prose gen");
    check(parsed["kinds"]["prose"]["promptTokS"].number(-1) == 1204, "bench: prose prompt");
    check(parsed["kinds"]["prose"]["samples"].items().size() == 2, "bench: prose samples");
    checkClose(parsed["kinds"]["prose"]["draftAccept"].number(-1), 0.64, 1e-9, "bench: draft fraction");
    checkClose(parsed["kinds"]["codeEdit"]["genTokS"].number(-1), 87.3, 1e-9, "bench: euro gen");
    check(parsed["kinds"]["codeEdit"]["promptTokS"].number(-1) == 1204, "bench: euro prompt");
    check(parsed["kinds"]["codeEdit"]["samples"].items().size() == 2, "bench: euro samples");
    check(!parsed["kinds"]["codeEdit"]["draftAccept"], "bench: no draft means null");
    check(parsed["kinds"]["longPrompt"]["error"].string() == "request failed", "bench: failed kind");
    check(!parsed["kinds"]["longPrompt"]["genTokS"], "bench: failed kind has no speed");
    check(!parsed["error"], "bench: no run error");
  }
  // A real zero and a router failure without invented speeds.
  {
    const Json zero = parseBenchOutput("prose      gen    0.0 tok/s (0/0)   prompt       0 tok/s");
    check(zero["kinds"]["prose"]["genTokS"].number(-1) == 0, "bench: keeps a real zero");
    const Json down = parseBenchOutput("The router is not running at the saved address. Start it first.");
    check(down["kinds"].members().empty(), "bench: no kinds on failure");
    check(down["error"].string().find("router is not running") != string::npos, "bench: router failure words");
    check(parseExpectedTokS(pj(R"({"expectedTokS":{"prose":87.3,"extra":1}})", "std"))["expected"]["prose"]
                  .number(-1) == 87.3,
          "bench: standards keep known kinds");
    check(parseExpectedTokS(pj(R"({})", "std"))["ok"].boolean(), "bench: missing standards are fine");
    check(!parseExpectedTokS(pj(R"({"expectedTokS":{"prose":"fast"}})", "std"))["ok"].boolean(),
          "bench: bad standard fails");
    check(!parseExpectedTokS(Json(7))["ok"].boolean(), "bench: wrong standards type fails");
    check(!parseExpectedTokS(pj(R"({"expectedTokS":7})", "std"))["ok"].boolean(), "bench: numeric standards fail");
  }
  // Saves, lists, and exports only this folder of runs.
  {
    const wstring bench = os::join(dir, L"bench-rules");
    os::removeTree(bench);
    auto run = [](const string& id, const string& at, const string& recipe) {
      return Json::object({{"id", id},
                           {"at", at},
                           {"recipe", recipe},
                           {"exitCode", 0},
                           {"stopped", false},
                           {"kinds", Json::object()},
                           {"error", Json()},
                           {"engineBuild", "llama-server b1"},
                           {"engineNote", Json()},
                           {"driver", "580.88"},
                           {"driverNote", Json()}});
    };
    Json first = run(runId("2026-01-02T03:04:05.000Z", "gemma-4"), "2026-01-02T03:04:05.000Z", "gemma-4");
    first.set("kinds",
        pj(R"({"prose":{"genTokS":10,"promptTokS":20,"samples":[9,11],"draftAccept":0.641,"error":null}})", "kinds"));
    Json second = run(runId("2026-02-02T03:04:05.000Z", "muse"), "2026-02-02T03:04:05.000Z", "muse");
    second.set("error", "Stopped before the benchmark finished.");
    second.set("stopped", true);
    saveRun(bench, first);
    saveRun(bench, second);
    os::writeFile(os::join(bench, L"notes.txt"), "not a run");
    os::writeFile(os::join(bench, L"bad.json"), "{oops");
    os::writeFile(os::join(bench, L"x.json"), "{}");
    const Json listed = listRuns(bench);
    check(listed.items().size() == 2, "bench: lists only valid runs");
    check(listed.items()[0]["recipe"].string() == "gemma-4", "bench: oldest first");
    const string csv = runsToCsv(listed);
    check(csv.find("prose_tok_s") != string::npos, "bench: csv header");
    check(csv.find("10,20,64.1") != string::npos, "bench: csv draft percent");
    check(csv.find("Stopped before the benchmark finished.") != string::npos, "bench: csv error");
    const string md = runsToMarkdown(listed, pj(R"({"gemma-4":{"prose":87.3},"muse":{}})", "doc"));
    check(md.find("| gemma-4 | 10 |") != string::npos, "bench: markdown measured");
    check(md.find("| gemma-4 | 87.3 |  |  |") != string::npos, "bench: markdown documented");
    check(md.find("| muse |  |  |  |") != string::npos, "bench: markdown missing");
    Json evil = first;
    evil.set("recipe", "../secret");
    check(!isBenchRun(evil), "bench: rejects .. recipes");
    bool threw = false;
    try {
      saveRun(bench, evil);
    } catch (const os::Failure&) {
      threw = true;
    }
    check(threw, "bench: refuses to save outside the folder");
    Json dots = first;
    dots.set("id", "..");
    threw = false;
    try {
      saveRun(bench, dots);
    } catch (const os::Failure&) {
      threw = true;
    }
    check(threw, "bench: refuses a dot-only id");
    check(listRuns(os::join(dir, L"no-such-dir")).items().empty(), "bench: missing folder lists empty");
  }
  // Latest run per recipe, history, and comparison.
  {
    Json older =
        pj(R"({"id":"a","at":"2026-01-01T00:00:00.000Z","recipe":"gemma-4","exitCode":0,"stopped":false,"kinds":{"prose":{"genTokS":1,"promptTokS":null,"samples":[],"draftAccept":null,"error":null}},"error":null,"engineBuild":null,"engineNote":null,"driver":null,"driverNote":null})",
           "older");
    Json newer =
        pj(R"({"id":"b","at":"2026-02-01T00:00:00.000Z","recipe":"gemma-4","exitCode":0,"stopped":false,"kinds":{"prose":{"genTokS":0,"promptTokS":null,"samples":[],"draftAccept":null,"error":null}},"error":null,"engineBuild":null,"engineNote":null,"driver":null,"driverNote":null})",
           "newer");
    Json other =
        pj(R"({"id":"c","at":"2026-01-15T00:00:00.000Z","recipe":"qwen","exitCode":0,"stopped":false,"kinds":{"codeEdit":{"genTokS":4,"promptTokS":null,"samples":[],"draftAccept":null,"error":null}},"error":null,"engineBuild":null,"engineNote":null,"driver":null,"driverNote":null})",
           "other");
    const Json runs = Json::array({older, other, newer});
    const Json latest = latestByRecipe(runs);
    check(latest.items().size() == 2 && latest.items()[0]["id"].string() == "b", "bench: latest per recipe");
    check(historyPoints(runs, "gemma-4", "prose").items().size() == 2, "bench: history keeps values");
    check(historyPoints(runs, "gemma-4", "prose").items()[1]["value"].number(-1) == 0, "bench: history keeps zero");
    check(kindGen(newer, "prose").number(-1) == 0, "bench: kindGen keeps zero");
    check(!kindGen(newer, "codeEdit"), "bench: kindGen misses null");
    const Json bars = compareKind(runs, pj(R"({"gemma-4":{"prose":87.3}})", "doc"), "prose");
    check(bars.items().size() == 2, "bench: compares every recipe");
    check(bars.items()[0]["measured"].number(-1) == 0, "bench: measured latest");
    check(bars.items()[0]["documented"].number(-1) == 87.3, "bench: documented speed");
    check(!bars.items()[1]["measured"] && !bars.items()[1]["documented"], "bench: missing bar is null");
    check(compareKind(Json::array(), Json::object(), "prose").items().empty(), "bench: empty compare");
  }
  // Hostile: rubbish output, huge numbers, wrong types.
  {
    check(parseBenchOutput("").members().size() == 2, "bench: empty output is an empty parse");
    check(!parsePrintedNumber(string(400, '9')), "bench: overflowing number is null");
    check(!parsePrintedNumber("abc"), "bench: words are not numbers");
    check(!parsePrintedNumber(""), "bench: empty is not a number");
    check(!isBenchRun(Json("x")) && !isBenchRun(Json::array()), "bench: wrong run types fail");
    check(!kindGen(Json::object(), "prose"), "bench: kindGen on empty run");
    check(runId("2026-01-02T03:04:05.000Z", "../x") == "2026-01-02T03-04-05-000Z-..x", "bench: runId strips paths");
  }
}

void doctorRules() {
  using namespace core::doctor_rules;
  auto facts = [] {
    return pj(
        R"({"platform":"win32","archLabel":"ARM64","arm64":true,"driverVersion":"580.88","driverName":"NVIDIA","driverError":null,"enginePresent":true,"engineVersion":"version: b1","engineError":null,"engineSacBlocked":false,"routerRunning":true,"routerError":null,"servicesRunning":true,"servicesError":null,"npuReady":true,"npuError":null,"recipes":{"intact":[{"id":"gemma","title":"Gemma"}],"partial":[]},"copilotInstalled":true,"copilotDbFound":true,"copilotDbError":null,"providers":[{"id":"gemma","title":"Gemma","present":true,"detail":"Gemma points at this PC's router."}],"freeBytes":12884901888,"diskError":null})",
        "facts");
  };
  auto row = [](const Json& items, const string& id) {
    for (const Json& item : items.items()) {
      if (item["id"].string() == id) return item;
    }
    check(false, "doctor: missing check " + id);
    return Json();
  };
  // A healthy PC passes every check and names every check.
  {
    const Json items = reduceDoctor(facts());
    const vector<string> want = {"arm", "driver", "engine", "router", "services", "recipes", "copilot", "disk"};
    check(items.items().size() == want.size(), "doctor: every check is named");
    for (size_t i = 0; i < want.size() && i < items.items().size(); i++) {
      check(items.items()[i]["id"].string() == want[i], "doctor: check order " + want[i]);
      check(items.items()[i]["status"].string() == "pass", "doctor: healthy " + want[i]);
    }
    check(row(items, "disk")["detail"].string() == "12 GB free on the models drive.", "doctor: disk words");
    check(formatBytes(1536) == "1.5 KB", "doctor: kilobytes");
    check(formatBytes(-1).empty() && formatBytes(0) == "0 B", "doctor: hostile sizes");
  }
  // Smart App Control blocking the engine names the block and offers its page.
  {
    Json bad = facts();
    bad.set("engineSacBlocked", true);
    bad.set("engineVersion", Json());
    bad.set("engineError", "llama-server.exe did not print a version.");
    const Json engine = row(reduceDoctor(bad), "engine");
    check(engine["status"].string() == "fail", "doctor: SAC blocks the engine");
    check(engine["detail"].string().find("Smart App Control is blocking the engine") != string::npos,
          "doctor: SAC words");
    check(engine["detail"].string().find("ownload") == string::npos, "doctor: SAC names no download");
    check(engine["fix"].string() == "smart-app-control", "doctor: SAC fix");
  }
  // A fix only for problems the existing scripts can repair.
  {
    Json down = facts();
    down.set("arm64", false);
    down.set("archLabel", "AMD64");
    down.set("driverVersion", Json());
    down.set("driverError", "nvidia-smi is not on PATH, so the driver could not be read.");
    down.set("enginePresent", false);
    down.set("engineVersion", Json());
    down.set("engineError", "The engine program llama-server.exe is not in the engine folder.");
    down.set("routerRunning", false);
    down.set("routerError", "The model router is not running.");
    down.set("servicesRunning", false);
    down.set("servicesError", "Voice and search is not running.");
    down.set("npuReady", Json());
    down.set("recipes",
        pj(R"({"intact":[],"partial":[{"id":"gemma","title":"Gemma","problem":"model.gguf is missing"}]})", "partial"));
    down.set("copilotDbFound", true);
    down.set("providers",
        pj(R"([{"id":"muse","title":"Muse","present":false,"detail":"Muse is not in Copilot's model list."}])",
                             "providers"));
    down.set("freeBytes", 0.0);
    const Json items = reduceDoctor(down);
    check(!row(items, "arm")["fix"], "doctor: no fix for the chip");
    check(row(items, "driver")["detail"].string().find("not on PATH") != string::npos, "doctor: driver words");
    check(!row(items, "engine")["fix"], "doctor: no fix for a missing engine");
    check(row(items, "router")["fix"].string() == "start-router", "doctor: router fix");
    check(row(items, "services")["fix"].string() == "start-services", "doctor: services fix");
    check(row(items, "recipes")["fix"].string() == "redownload", "doctor: recipes fix");
    check(row(items, "recipes")["recipeIds"].items().size() == 1, "doctor: recipes carry the id");
    check(row(items, "copilot")["fix"].string() == "add-copilot", "doctor: copilot fix");
    check(row(items, "copilot")["recipeIds"].items().size() == 1 &&
              row(items, "copilot")["recipeIds"].items()[0].string() == "muse",
          "doctor: copilot carries the id");
    check(row(items, "disk")["detail"].string() == "The models drive has no free space.", "doctor: full drive");
    check(!row(items, "disk")["fix"], "doctor: no fix for a full drive");
  }
  // No Copilot edit when the app or its list is missing.
  {
    Json none = facts();
    none.set("copilotInstalled", false);
    none.set("providers", Json::array());
    check(!row(reduceDoctor(none), "copilot")["fix"], "doctor: no fix without the app");
    Json unlisted = facts();
    unlisted.set("copilotDbFound", false);
    unlisted.set("providers", Json::array());
    check(row(reduceDoctor(unlisted), "copilot")["detail"].string().find("Open Copilot once") != string::npos,
          "doctor: unlisted words");
    Json locked = facts();
    locked.set("copilotDbError", "locked");
    locked.set("providers", Json::array());
    check(!row(reduceDoctor(locked), "copilot")["fix"], "doctor: no fix on a locked list");
    Json bare = facts();
    bare.set("recipes", pj(R"({"intact":[],"partial":[]})", "bare"));
    bare.set("providers", Json::array());
    check(!row(reduceDoctor(bare), "recipes")["fix"], "doctor: no fix without a download");
    Json npu = facts();
    npu.set("npuReady", false);
    npu.set("npuError", "warming");
    const Json services = row(reduceDoctor(npu), "services");
    check(services["status"].string() == "fail" && !services["fix"], "doctor: cold NPU has no fix");
    check(services["detail"].string().find("not ready") != string::npos, "doctor: cold NPU words");
    Json quiet = facts();
    quiet.set("npuReady", Json());
    check(row(reduceDoctor(quiet), "services")["detail"].string().find("did not say") != string::npos,
          "doctor: quiet NPU words");
    Json unset = facts();
    unset.set("freeBytes", Json());
    unset.set("diskError", "The models folder is not set.");
    check(row(reduceDoctor(unset), "disk")["detail"].string().find("not set") != string::npos,
          "doctor: unset folder words");
  }
  // Downloads, provider rows, fingerprints, and the markdown report.
  {
    const Json seen =
        pj(R"({"a.gguf":{"exists":true,"size":10,"part":false},"b.gguf":{"exists":false,"size":null,"part":true},"c.gguf":{"exists":false,"size":null,"part":false}})",
           "seen");
    const Json rollup = summarizeRecipes(
        pj(R"([{"id":"whole","title":"Whole","files":[{"saveAs":"a.gguf","size":10}]},{"id":"half","title":"Half","files":[{"saveAs":"b.gguf","size":10}]},{"id":"none","title":"None","files":[{"saveAs":"c.gguf","size":10}]}])",
           "rollup"),
        seen);
    check(rollup["intact"].items().size() == 1 && rollup["intact"].items()[0]["id"].string() == "whole",
          "doctor: intact rollup");
    check(rollup["partial"].items().size() == 1 && rollup["partial"].items()[0]["id"].string() == "half",
          "doctor: partial rollup");
    const Json gaps = providerGaps(
        pj(R"([{"id":"whole","title":"Whole"},{"id":"other","title":"Other"}])", "recipes"),
        pj(R"([{"modelId":"whole","baseUrl":"http://127.0.0.1:9930/v1/"}])", "rows"), "http://127.0.0.1:9930/v1");
    check(gaps.items()[0]["present"].boolean() && !gaps.items()[1]["present"].boolean(), "doctor: provider gaps");
    check(judgeHashFile(pj(R"({"saveAs":"a.gguf","size":10,"sha256":"Ab"})", "file"),
                        pj(R"({"exists":true,"size":10,"sha256":"ab"})", "actual"))["ok"]
                  .boolean(),
          "doctor: fingerprint ignores case");
    check(!judgeHashFile(pj(R"({"saveAs":"a.gguf","size":10,"sha256":"ab"})", "file"),
                         pj(R"({"exists":true,"size":9,"sha256":null})", "actual"))["ok"]
                  .boolean(),
          "doctor: short file is not hashed");
    check(!judgeHashFile(pj(R"({"saveAs":"a.gguf","size":10,"sha256":"ab"})", "file"),
                         pj(R"({"exists":false,"size":null,"sha256":null})", "actual"))["detail"]
                  .string()
                  .empty(),
          "doctor: missing file says so");
    const Json report = Json::object({{"at", "2026-01-02T03:04:05.000Z"},
                                      {"items", reduceDoctor(facts())},
                                      {"hash",
                                       Json::object({{"recipeId", "gemma"},
                                                     {"at", "2026-01-02T03:05:00.000Z"},
                                                     {"ok", true},
                                                     {"detail", "matched"}})}});
    const string md = reportMarkdown(report);
    check(md.find("# Doctor report") != string::npos, "doctor: markdown title");
    check(md.find("## Windows on Arm64") != string::npos, "doctor: markdown check");
    check(md.find("## File fingerprints") != string::npos, "doctor: markdown fingerprints");
    check(md.find("gemma: matched") != string::npos, "doctor: markdown hash");
  }
  // Hostile: empty facts fail every check without crashing.
  {
    const Json items = reduceDoctor(Json::object());
    check(items.items().size() == 8, "doctor: empty facts still name every check");
    for (const Json& item : items.items()) {
      check(item["status"].string() == "fail", "doctor: empty facts fail");
      check(!item["detail"].string().empty(), "doctor: empty facts explain");
    }
    check(!providerGaps(Json::array(), Json("x"), "::::").items().size(), "doctor: hostile provider gaps");
    check(formatBytes(1e30).find("TB") != string::npos, "doctor: huge drive");
  }
}

// ---- calls through Core, against loopback servers and stubs

struct Rig {
  wstring root, install, data, repo, local, models, engine;
  std::unique_ptr<core::Core> core;
  Pushes pushes;
};

string catalogJson() {
  const string gemma = trust::sha256("hello world");
  const string muse = trust::sha256("abcd");
  return string(R"({"recipes":[)")
      + R"({"id":"gemma-4","title":"Gemma","family":"test","summary":"A test model.","memoryGB":4,"files":[{"role":"model","repo":"test/gemma","path":"gemma.gguf","saveAs":"gemma.gguf","size":11,"sha256":")"
      + gemma + R"("}],"copilot":{"name":"gemma-4","vision":false,"maxPromptTokens":4096}},)"
      + R"({"id":"muse","title":"Muse","family":"test","summary":"Another test model.","memoryGB":2,"files":[{"role":"model","repo":"test/muse","path":"muse.gguf","saveAs":"muse.gguf","size":4,"sha256":")"
      + muse + R"("}],"copilot":{"name":"muse","vision":false,"maxPromptTokens":4096}}]})";
}

int freePort() {
  LoopServer s;
  return s.start() ? s.port() : 0;
}

// The app ships this benchmark script: only a script whose fingerprint is known may run.
void shipBench(const Rig& rig, const string& script) {
  check(os::makeFolders(os::join(rig.install, L"repo\\scripts")), "bench: scripts folder");
  check(os::writeFile(os::join(rig.install, L"repo\\scripts\\Bench-Model.ps1"), script), "bench: script written");
  core::testBuild().files = {{"scripts/Bench-Model.ps1", trust::sha256(script)}};
}

std::unique_ptr<Rig> makeRig(const wstring& tmp, const string& name, int routerPort, int servicesPort) {
  auto rig = std::make_unique<Rig>();
  rig->root = os::join(tmp, os::wide(name));
  os::removeTree(rig->root);
  rig->install = os::join(rig->root, L"install");
  rig->data = os::join(rig->root, L"data");
  rig->repo = os::join(rig->root, L"repo");
  rig->local = os::join(rig->root, L"local");
  rig->models = os::join(rig->root, L"models");
  rig->engine = os::join(rig->root, L"engine");
  check(os::makeFolders(os::join(rig->install, L"repo\\recipes")), name + ": catalog folder");
  check(os::writeFile(os::join(rig->install, L"repo\\recipes\\catalog.json"), catalogJson()), name + ": catalog");
  check(os::makeFolders(os::join(rig->repo, L"config")), name + ": repo config folder");
  check(os::writeFile(os::join(rig->repo, L"config\\settings.json"),
                      Json::object({{"ServicesDir", os::utf8(rig->local) + "/services"},
                                    {"ServicesPort", servicesPort}})
                          .dump()),
        name + ": services config");
  check(os::makeFolders(rig->models) && os::makeFolders(rig->engine), name + ": work folders");
  rig->core = std::make_unique<core::Core>(core::Core::Places{rig->install, rig->data, rig->repo, rig->local});
  core::Core& c = *rig->core;
  core::addEngine(c);
  core::addVoice(c);
  core::addMonitor(c);
  core::addBench(c);
  core::addDoctor(c);
  c.pushed = [&rig](const string& channel, const Json& value) {
    std::lock_guard lock(rig->pushes.m);
    rig->pushes.all.emplace_back(channel, value);
  };
  core::Settings s = c.defaults();
  s.modelsDir = os::utf8(rig->models);
  s.engineDir = os::utf8(rig->engine);
  s.routerPort = routerPort;
  c.save(s);
  check(c.settings().routerPort == routerPort, name + ": test port saved");
  return rig;
}

bool waitRunning(core::Core& c, bool running, int timeoutMs) {
  for (int waited = 0; waited < timeoutMs; waited += 100) {
    if (c.ask("bench:status", {})["running"].boolean() == running) return true;
    Sleep(100);
  }
  return c.ask("bench:status", {})["running"].boolean() == running;
}

void monitorCalls() {
  std::printf("section monitorCalls\n");
  std::fflush(stdout);
  LoopServer router;
  if (!router.start()) return check(false, "monitor: a server on this PC");
  auto rig = makeRig(g_tmp, "mon", freePort(), freePort());
  core::Core& c = *rig->core;
  c.on("services:health", [](const core::Args&) {
    return Json::object(
        {{"running", true},
         {"npuReady", true},
         {"raw",
          pj(R"({"npu":{"ready":true,"speech":{"whisper":{"loaded":true}},"models":{}},"cpu_models_loaded":{"rerank":true}})",
             "raw")}});
  });
  {  // No server on the loopback: the router and services stay unreachable.
    const Json sample = c.ask("monitor:sample", {});
    check(!sample["router"]["reachable"].boolean(), "monitor: down router is unreachable");
    check(sample["router"]["error"].string().find("No answer in time") != string::npos, "monitor: down words");
    check(sample["services"]["running"].boolean(), "monitor: services stub still runs");
    check(sample["gpu"]["notes"].is(Json::Object), "monitor: gpu shape without a server");
  }
  core::Settings here = c.settings();
  here.routerPort = router.port();
  c.save(here);
  router.route("/health", Route{200, R"({"status":"ok"})", false, false});
  router.route("/models", Route{200,
                                R"({"data":[{"id":"gemma-4","status":{"value":"loaded"}},{"id":"muse","status":{"value":"sleeping"}},{"id":"qwen","status":{"value":"loading"}}]})",
                                false, false});
  std::printf("section monitor sample\n");
  std::fflush(stdout);
  const Json sample = c.ask("monitor:sample", {});
  std::printf("section monitor sampled\n");
  std::fflush(stdout);
  check(sample["router"]["reachable"].boolean() && sample["router"]["healthy"].boolean(), "monitor: router healthy");
  check(sample["router"]["loaded"].items().size() == 2, "monitor: router loaded");
  check(sample["router"]["loading"]["id"].string() == "qwen", "monitor: router loading");
  check(!sample["router"]["memoryBytes"] && !sample["router"]["memoryReason"].string().empty(),
        "monitor: no pid recorded");
  check(sample["services"]["running"].boolean(), "monitor: services running");
  check(sample["services"]["npuReady"].boolean(), "monitor: services npu");
  {
    bool both = sample["services"]["loaded"].items().size() == 2;
    for (const Json& name : sample["services"]["loaded"].items()) {
      both = both && (name.string() == "rerank" || name.string() == "whisper");
    }
    check(both, "monitor: services loaded");
  }
  check(sample["disk"]["folderBytes"].is(Json::Number), "monitor: folder measured");
  check(std::isfinite(sample["at"].number()), "monitor: sample time");
  check(sample["gpu"]["notes"].is(Json::Object) && hasMember(sample["gpu"], "unavailable"),
        "monitor: gpu shape");
  // A server that answers rubbish.
  router.route("/models", Route{200, "not json", false, false});
  {
    const Json bad = c.ask("monitor:sample", {});
    check(bad["router"]["error"].string().find("was not JSON") != string::npos, "monitor: rubbish router models");
  }
  router.route("/models", Route{200, R"({"data":[]})", false, false});
  // A server that answers nothing.
  router.route("/health", Route{200, "", false, true});
  {
    const Json down = c.ask("monitor:sample", {});
    check(!down["router"]["healthy"].boolean(), "monitor: dropped health is unhealthy");
    check(down["router"]["error"].string().find("No answer in time") != string::npos, "monitor: dropped words");
  }
  // A server that never ends its answer.
  router.route("/health", Route{200, "", true, false});
  {
    const Json hung = c.ask("monitor:sample", {});
    check(!hung["router"]["reachable"].boolean(), "monitor: hung health is unreachable");
  }
  router.stop();
}

void benchCalls() {
  std::printf("section benchCalls\n");
  std::fflush(stdout);
  auto rig = makeRig(g_tmp, "bench", freePort(), freePort());
  core::Core& c = *rig->core;
  check(!c.ask("bench:status", {})["running"].boolean(), "bench: idle at first");
  check(!c.ask("bench:stop", {})["ok"].boolean(), "bench: nothing to stop");
  check(c.ask("bench:start", {})["error"].string() == "Pick a model from the catalog.", "bench: missing recipe");
  check(c.ask("bench:start", {Json("nope")})["error"].string() == "Pick a model from the catalog.",
        "bench: unknown recipe");
  check(c.ask("bench:export", {Json("xml")})["ok"].boolean() == false, "bench: bad export format");
  check(c.ask("bench:export", {Json("csv")})["error"].string() == "There is no saved run to export.",
        "bench: export without runs");
  // A fast script that prints one result line.
  shipBench(*rig,
      "param([string]$Model)\nWrite-Output 'prose      gen   87.3 tok/s (86/89)   prompt   1,204 tok/s  draft accept 64%'\n");
  check(c.ask("bench:start", {Json("gemma-4")})["ok"].boolean(), "bench: starts");
  check(waitRunning(c, false, 240000), "bench: fast script finishes");
  {
    const Json listed = c.ask("bench:list", {});
    check(listed.items().size() == 1, "bench: one run saved");
    if (listed.items().size() != 1) {
      std::printf("DIAG running=%d pushes=%d\n", (int)c.ask("bench:status", {})["running"].boolean(),
                  (int)rig->pushes.all.size());
      const vector<os::Entry> benchFiles = os::list(os::join(rig->local, L"bench"));
      for (const os::Entry& e : benchFiles) {
        std::printf("DIAG file: %s size=%lld\n", os::utf8(e.name).c_str(), (long long)e.info.size);
      }
      std::lock_guard lock(rig->pushes.m);
      size_t n = 0;
      for (auto it = rig->pushes.all.rbegin(); it != rig->pushes.all.rend() && n < 10; ++it, ++n) {
        std::printf("LOG %s: %.300s\n", it->first.c_str(), it->second.dump().c_str());
      }
      std::fflush(stdout);
    }
    checkClose(listed.items()[0]["kinds"]["prose"]["genTokS"].number(-1), 87.3, 1e-9, "bench: run kept gen");
    check(!listed.items()[0]["error"], "bench: run has no error");
    check(listed.items()[0]["at"].string().size() > 10, "bench: run is stamped");
  }
  check(rig->pushes.has("bench:done"), "bench: done is pushed");
  // A slow script that is stopped.
  shipBench(*rig,
      "param([string]$Model)\nStart-Sleep -Seconds 25\nWrite-Output 'prose      gen   10 tok/s (10/10)   prompt   20 tok/s'\n");
  check(c.ask("bench:start", {Json("muse")})["ok"].boolean(), "bench: slow start");
  std::printf("section bench slow\n");
  std::fflush(stdout);
  check(waitRunning(c, true, 60000), "bench: slow script runs");
  check(c.ask("bench:start", {Json("gemma-4")})["ok"].boolean() == false, "bench: no second run");
  std::printf("section bench stop\n");
  std::fflush(stdout);
  check(c.ask("bench:stop", {})["ok"].boolean(), "bench: stops");
  check(waitRunning(c, false, 180000), "bench: stopped run ends");
  {
    const Json listed = c.ask("bench:list", {});
    check(listed.items().size() == 2, "bench: stopped run saved");
    check(listed.items()[1]["stopped"].boolean(), "bench: run says stopped");
    check(listed.items()[1]["error"].string().find("Stopped before") != string::npos, "bench: stop words");
  }
  // A script that is not the one this version ships never runs, and the saved run says why.
  shipBench(*rig, "param([string]$Model)\nWrite-Output 'prose      gen   1 tok/s (1/1)   prompt   2 tok/s'\n");
  check(os::writeFile(os::join(rig->install, L"repo\\scripts\\Bench-Model.ps1"), "Write-Output evil\n"),
      "bench: changed script");
  check(c.ask("bench:start", {Json("gemma-4")})["ok"].boolean(), "bench: a run with a changed script starts");
  check(waitRunning(c, false, 30000), "bench: and ends");
  {
    const Json runs = c.ask("bench:list", {});
    const Json last = runs.items().empty() ? Json() : runs.items().back();
    check(last["error"].string().find("not the file this version ships") != string::npos,
        "bench: a changed script is refused");
    check(last["kinds"].members().empty(), "bench: and has no result");
    os::removeFile(os::join(os::join(rig->local, L"bench"), os::wide(last["id"].string()) + L".json"));
  }
  std::printf("section bench export\n"); std::fflush(stdout); // Export of the saved runs.
  {
    const wstring out = os::join(rig->root, L"out");
    check(os::makeFolders(out), "bench: export folder");
    const string csv = os::utf8(os::join(out, L"runs.csv"));
    const Json exported = c.ask("bench:export", {Json("csv"), Json(), Json(csv)});
    check(exported["ok"].boolean(), "bench: csv exports");
    if (!exported["ok"].boolean()) {
      std::printf("DIAG export csv: %s\n", exported.dump().c_str());
      std::fflush(stdout);
    }
    string raw;
    check(os::readFile(os::wide(csv), raw) && raw.starts_with("at,recipe,"), "bench: csv file");
    const Json missing = c.ask("bench:export", {Json("csv"), Json(), Json()});
    check(missing["canceled"].boolean(), "bench: export without a path is cancelled");
    const Json listedNow = c.ask("bench:list", {});
    const string only = listedNow.items().empty() ? string() : listedNow.items()[0]["id"].string();
    const string mdPath = os::utf8(os::join(out, L"one.md"));
    check(c.ask("bench:export", {Json("md"), Json(only), Json(mdPath)})["ok"].boolean(), "bench: md exports one");
    string mdRaw;
    check(os::readFile(os::wide(mdPath), mdRaw) && mdRaw.find("# Benchmark runs") != string::npos,
          "bench: md file");
  }
  std::printf("section bench standards\n"); std::fflush(stdout); // Standards from this copy of the app.
  {
    const Json empty = c.ask("bench:standards", {});
    check(empty["errors"].items().size() == 1, "bench: missing standards say so");
    check(os::makeFolders(os::join(rig->repo, L"standards\\recipes")), "bench: standards folder");
    check(os::writeFile(os::join(rig->repo, L"standards\\recipes\\gemma-4.json"),
                        R"({"expectedTokS":{"prose":87.3}})"),
          "bench: standard file");
    check(os::writeFile(os::join(rig->repo, L"standards\\recipes\\broken.json"), "{oops"), "bench: broken file");
    const Json standards = c.ask("bench:standards", {});
    check(standards["expected"]["gemma-4"]["prose"].number(-1) == 87.3, "bench: standard read");
    check(standards["errors"].items().size() == 1, "bench: broken standard named");
  }
}

void doctorCalls() {
  std::printf("section doctorCalls\n");
  std::fflush(stdout);
  LoopServer router, services;
  if (!router.start() || !services.start()) return check(false, "doctor: servers on this PC");
  auto rig = makeRig(g_tmp, "doc", router.port(), services.port());
  core::Core& c = *rig->core;
  router.route("/health", Route{200, R"({"status":"ok"})", false, false});
  services.route("/health", Route{200, R"({"status":"ok","npu":{"ready":true,"error":null}})", false, false});
  int scriptCode = 0;
  c.on("script:run", [&scriptCode](const core::Args&) { return Json(scriptCode); });
  c.on("models:download", [](const core::Args&) { return Json::object({{"ok", true}}); });
  c.on("engine:smart-app-control", [](const core::Args&) {
    return Json::object({{"state", "off"}, {"blocked", false}});
  });
  bool copilotOpen = true;
  c.on("copilot:status", [&copilotOpen](const core::Args&) {
    return Json::object({{"running", copilotOpen}});
  });
  c.on("copilot:close", [&copilotOpen](const core::Args&) {
    copilotOpen = false;
    return Json::object({{"ok", true}});
  });
  c.on("copilot:open", [&copilotOpen](const core::Args&) {
    copilotOpen = true;
    return Json::object({{"ok", true}});
  });
  check(os::writeFile(os::join(rig->models, L"gemma.gguf"), "hello world"), "doctor: gemma file");
  check(os::writeFile(os::join(rig->models, L"muse.gguf.part"), ""), "doctor: muse part file");
  check(!c.ask("doctor:last", {}), "doctor: no report yet");
  check(c.ask("doctor:copy", {})["error"].string() == "Run checks first.", "doctor: copy needs a run");
  const Json report = c.ask("doctor:run", {});
  check(report["items"].items().size() == 8, "doctor: every check runs");
  auto item = [&report](const string& id) {
    for (const Json& row : report["items"].items()) {
      if (row["id"].string() == id) return row;
    }
    check(false, "doctor: missing " + id);
    return Json();
  };
  check(item("router")["status"].string() == "pass", "doctor: router passes");
  check(item("services")["status"].string() == "pass", "doctor: services pass direct");
  check(item("engine")["status"].string() == "fail", "doctor: missing engine fails");
  check(item("recipes")["status"].string() == "fail", "doctor: partial download fails");
  check(item("recipes")["fix"].string() == "redownload", "doctor: partial offers redownload");
  check(rig->pushes.has("doctor:progress"), "doctor: progress is pushed");
  check(c.ask("doctor:last", {})["items"].items().size() == 8, "doctor: report is saved");
  check(c.ask("doctor:copy", {})["text"].string().find("# Doctor report") != string::npos, "doctor: copy text");
  // Fingerprints of one present file and one missing file.
  {
    const Json gemma = c.ask("doctor:hash", {Json("gemma-4")});
    check(gemma["ok"].boolean(), "doctor: matching fingerprint");
    if (!gemma["ok"].boolean()) {
      std::printf("DIAG hash gemma: %s\n", gemma.dump().c_str());
      std::fflush(stdout);
    }
    check(gemma["detail"].string().find("matches the catalog SHA-256") != string::npos, "doctor: match words");
    const Json missing = c.ask("doctor:hash", {Json("muse")});
    check(!missing["ok"].boolean() && missing["detail"].string().find("is missing") != string::npos,
          "doctor: missing file words");
    check(c.ask("doctor:hash", {Json("../x")})["detail"].string() == "Pick a model from the catalog.",
          "doctor: hostile recipe");
    check(rig->pushes.has("doctor:hash-progress"), "doctor: hash progress is pushed");
  }
  // Fixes through the existing calls.
  {
    check(c.ask("doctor:fix", {Json("nope")})["detail"].string() == "That fix is not available.",
          "doctor: unknown fix");
    scriptCode = 0;
    check(c.ask("doctor:fix", {Json("start-router")})["detail"].string() == "The router start script finished.",
          "doctor: router fix runs");
    scriptCode = 3;
    check(c.ask("doctor:fix", {Json("start-services")})["detail"].string().find("code 3") != string::npos,
          "doctor: failing fix names the code");
    scriptCode = 0;
    check(c.ask("doctor:fix", {Json("redownload"), Json::array({Json("gemma-4")})})["ok"].boolean(),
          "doctor: redownload runs");
    check(c.ask("doctor:fix", {Json("redownload")})["detail"].string() == "Pick a model from the catalog.",
          "doctor: fix needs a recipe");
    copilotOpen = true;
    check(c.ask("doctor:fix", {Json("add-copilot"), Json::array({Json("gemma-4")})})["detail"].string() ==
              "Added to Copilot.",
          "doctor: copilot fix closes and adds");
    check(copilotOpen, "doctor: copilot is open again");
    copilotOpen = false;
    c.ask("doctor:fix", {Json("add-copilot"), Json::array({Json("gemma-4")})});
    check(!copilotOpen, "doctor: a closed copilot stays closed");
    c.on("copilot:close", [](const core::Args&) { return Json::object({{"ok", true}}); });
    copilotOpen = true;
    c.on("copilot:status", [](const core::Args&) { return Json::object({{"running", true}}); });
    check(c.ask("doctor:fix", {Json("add-copilot"), Json::array({Json("gemma-4")})})["detail"].string().find(
                  "Close it first") != string::npos,
          "doctor: stuck copilot refuses");
  }
  // A services server that answers 500, with and without a detail.
  auto servicesItem = [&c](const string& what) {
    const Json again = c.ask("doctor:run", {});
    for (const Json& row : again["items"].items()) {
      if (row["id"].string() == "services") return row;
    }
    check(false, "doctor: missing services " + what);
    return Json();
  };
  {
    services.route("/health", Route{500, "bad", false, false});
    check(servicesItem("plain")["detail"].string() == "The services answered 500: bad", "doctor: plain 500 words");
    services.route("/health", Route{500, R"({"detail":"overloaded"})", false, false});
    check(servicesItem("detail")["detail"].string() == "overloaded", "doctor: detailed 500 words");
    services.route("/health", Route{200, "not json", false, false});
    check(servicesItem("rubbish")["status"].string() == "fail", "doctor: rubbish services fail");
    // The services health through a call, when one exists.
    services.route("/health", Route{200, R"({"status":"ok","npu":{"ready":true,"error":null}})", false, false});
    c.on("services:health", [](const core::Args&) { return Json::object({{"running", true}, {"npuReady", true}}); });
    check(servicesItem("call")["status"].string() == "pass", "doctor: services pass by call");
  }
  {
    c.on("services:health",
         [](const core::Args&) { return Json::object({{"running", false}, {"error", "boom"}}); });
    check(servicesItem("down")["detail"].string() == "boom", "doctor: failing call words");
  }
  router.stop();
  services.stop();
}

void run() {
  WSADATA data{};
  check(WSAStartup(MAKEWORD(2, 2), &data) == 0, "winsock starts");
  const wstring mine = os::join(g_tmp, os::wide("watch-" + std::to_string(GetCurrentProcessId())));
  os::removeTree(mine);
  check(os::makeFolders(mine), "fresh tmp folder");
  monitorRules();
  benchRules(mine);
  doctorRules();
  monitorCalls();
  benchCalls();
  doctorCalls();
  std::printf("watch: %d passed, %d failed\n", g_checks - g_failures, g_failures);
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
  g_tmp = workFolder(argc, argv);
  run();
  return g_failures;
}


