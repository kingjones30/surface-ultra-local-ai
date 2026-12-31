// The model library, stored chats and the voice list: rules, and calls against a played server.
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#include <atomic>
#include <cstdio>
#include <optional>
#include <functional>
#include <memory>
#include <string>
#include <thread>
#include <tuple>
#include <vector>

#include "core.h"
#include "library_rules.h"
#include "logic.h"
#include "trust.h"

using std::map;
using std::string;
using std::vector;
using std::wstring;

// The pure NPU step readers live in voice.cpp; they have no header of their own, so the declarations are repeated
// here and must match that file exactly.
namespace core::voice {
struct NpuFileState {
  bool tensorRtUnpacked = false, venvPresent = false, weightsPresent = false, compiledPresent = false;
};
struct NpuStep {
  string id, title, detail;
  bool done = false, current = false;
};
struct NpuSteps {
  vector<NpuStep> steps;
  bool allDone = false;
};
NpuSteps computeNpuSteps(const NpuFileState* files, bool preview, bool hasZip);
struct SetupProgress {
  long step = 0, total = 7, pct = 0;
  string label;
  bool done = false;
};
SetupProgress parseSetupProgress(const vector<string>& lines);
}  // namespace core::voice

namespace {

int g_ok = 0, g_bad = 0;
void check(bool ok, const string& what) {
  if (ok) {
    g_ok++;
    return;
  }
  g_bad++;
  printf("FAIL %s\n", what.substr(0, 400).c_str());
}

wstring kTmp;  // the folder given on the command line

wstring wpath(const string& tail) { return kTmp + L"\\" + os::wide(tail); }

void freshDir(const wstring& dir) {
  os::removeTree(dir);
  check(os::makeFolders(dir), "make " + os::utf8(dir));
}

void putFile(const wstring& path, const string& data) {
  os::makeFolders(os::parent(path));
  check(os::writeFile(path, data), "write " + os::utf8(path));
}

Json askOk(core::Core& c, const string& call, const core::Args& args) {
  try {
    return c.ask(call, args);
  } catch (const std::exception& e) {
    check(false, call + " threw: " + e.what());
    return Json();
  }
}

// ---- a small loopback server for the services calls, on a port that is free

struct Server {
  using Route = std::function<std::tuple<int, string, string>(const string&, const string&, const string&)>;
  SOCKET listen_ = INVALID_SOCKET;
  int port = 0, mode = 0;  // 0: route, 1: close without answering, 2: accept and never answer
  Route route;
  std::atomic<int> calls{0};
  string lastTarget, lastBody, lastContentType;
  std::thread worker;
  std::atomic<bool> stop{false};

  explicit Server(int m, Route r = {}) : mode(m), route(std::move(r)) {
    listen_ = socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in a{};
    a.sin_family = AF_INET;
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    const int bound = bind(listen_, reinterpret_cast<sockaddr*>(&a), sizeof a);
    const int hearing = listen(listen_, 8);
    int size = sizeof a;
    getsockname(listen_, reinterpret_cast<sockaddr*>(&a), &size);
    port = ntohs(a.sin_port);
    check(bound == 0 && hearing == 0, "a loopback server");
    worker = std::thread([this] { serve(); });
  }
  ~Server() {
    stop = true;
    closesocket(listen_);
    if (worker.joinable()) worker.join();
  }
  void serve() {
    for (;;) {
      SOCKET k = accept(listen_, nullptr, nullptr);
      if (k == INVALID_SOCKET) return;
      handle(k);
      closesocket(k);
    }
  }
  void handle(SOCKET k) {
    DWORD tv = 5000;
    setsockopt(k, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char*>(&tv), sizeof tv);
    string req;
    char b[8192];
    size_t need = 0;
    bool headed = false;
    for (;;) {
      const int n = recv(k, b, sizeof b, 0);
      if (n <= 0) break;
      req.append(b, n);
      if (!headed) {
        const size_t at = req.find("\r\n\r\n");
        if (at == string::npos) {
          if (req.size() > 1 << 20) break;
          continue;
        }
        headed = true;
        string head = req.substr(0, at);
        for (char& c : head) c = static_cast<char>(tolower(c));
        const size_t cl = head.find("content-length:");
        need = at + 4;
        if (cl != string::npos) need += static_cast<size_t>(atoi(head.c_str() + cl + 15));
      }
      if (headed && req.size() >= need) break;
      if (req.size() > (70 << 20)) break;
    }
    calls++;
    if (mode == 1 || req.empty()) return;
    if (mode == 2) {
      Sleep(6000);  // the caller must time out first
      return;
    }
    const size_t sp1 = req.find(' '), sp2 = req.find(' ', sp1 + 1);
    lastTarget = req.substr(sp1 + 1, sp2 - sp1 - 1);
    const size_t at = req.find("\r\n\r\n");
    lastBody = at == string::npos ? "" : req.substr(at + 4);
    string head = req.substr(0, at);
    lastContentType.clear();
    for (char& c : head) c = static_cast<char>(tolower(c));
    const size_t ct = head.find("content-type:");
    if (ct != string::npos) {
      size_t from = ct + 13;
      while (from < head.size() && head[from] == ' ') from++;
      size_t to = head.find("\r\n", from);
      lastContentType = req.substr(from, to - from);
      for (char& c : lastContentType) c = static_cast<char>(tolower(c));
    }
    const auto [status, extra, body] = route(lastTarget, lastBody, lastContentType);
    string answer = "HTTP/1.1 " + std::to_string(status) + " x\r\nContent-Length: " +
                    std::to_string(body.size()) + "\r\n" + extra + "Connection: close\r\n\r\n" + body;
    send(k, answer.data(), static_cast<int>(answer.size()), 0);
  }
};

void setServicesEnv(const wstring& dir, int port) {
  SetEnvironmentVariableW(L"SURFACE_ULTRA_SERVICESDIR", dir.c_str());
  SetEnvironmentVariableW(L"SURFACE_ULTRA_SERVICESPORT", std::to_wstring(port).c_str());
}

// ---- library rules

Json validInput() {
  Json file = Json::object({{"role", "model"}, {"absolutePath", "D:\\models\\mine.gguf"}});
  return Json::object({{"id", "my-model"},
                       {"title", "My model"},
                       {"files", Json::array({file})},
                       {"preset", core::library::defaultPreset()}});
}

void rulesValidation() {
  using namespace core::library;
  check(presetKeys() ==
            vector<string>({"ctx-size", "ubatch-size", "batch-size", "spec-draft-n-max", "spec-type",
                            "cache-type-k", "cache-type-v", "flash-attn", "fit"}),
        "preset keys match the builder contract in order");
  const auto def = defaultPreset();
  check(def["ctx-size"].number() == 8192 && def["ubatch-size"].number() == 2048 &&
            def["spec-type"].string() == "none" && def["flash-attn"].string() == "on" && def["fit"].string() == "off",
        "default preset values");
  check(validateCustomRecipe(validInput(), {"other"}).ok, "one model file and the defaults validate");
  check(!validateCustomRecipe(validInput(), {"my-model"}).ok, "a catalog collision is refused");
  Json bad = validInput();
  bad.set("id", "Bad Id");
  check(!validateCustomRecipe(bad, {}).ok, "a bad id is refused");
  bad = validInput();
  bad.set("title", "");
  check(!validateCustomRecipe(bad, {}).ok, "an empty name is refused");
  bad = validInput();
  bad.set("title", string(81, 'x'));
  check(!validateCustomRecipe(bad, {}).ok, "a name over 80 chars is refused");
  bad = validInput();
  bad.set("files", Json::array());
  check(!validateCustomRecipe(bad, {}).ok, "no files is refused");
  bad = validInput();
  bad.set("files", Json::array({Json::object({{"role", "model"}, {"absolutePath", "D:\\a.gguf"}}),
                                Json::object({{"role", "model"}, {"absolutePath", "D:\\b.gguf"}})}));
  check(!validateCustomRecipe(bad, {}).ok, "two model files are refused");
  bad = validInput();
  bad.set("files", Json::array({Json::object({{"role", "frog"}, {"absolutePath", "D:\\a.gguf"}})}));
  const auto unknownRole = validateCustomRecipe(bad, {});
  check(!unknownRole.ok && unknownRole.errors[0] == "Unknown file role 'frog'.", "an unknown role is refused");
  bad = validInput();
  bad.set("files", Json::array({Json::object({{"role", 5}, {"absolutePath", "D:\\a.gguf"}})}));
  const auto numberRole = validateCustomRecipe(bad, {});
  check(!numberRole.ok && numberRole.errors[0] == "Unknown file role '5'.", "a non-string role is refused");
  for (const char* path : {"models\\mine.gguf", "D:\\models\\mine.bin", "\\\\server\\share\\mine.gguf",
                           "C:\\Windows\\System32\\mine.gguf", "C:\\models\\..\\Windows\\mine.gguf"}) {
    bad = validInput();
    bad.set("files", Json::array({Json::object({{"role", "model"}, {"absolutePath", path}})}));
    check(!validateCustomRecipe(bad, {}).ok, string("a forbidden path is refused: ") + path);
  }
  bad = validInput();
  bad.set("files",
      Json::array({Json::object({{"role", "model"}, {"absolutePath", "C:\\Windows\\..\\models\\mine.gguf"}})}));
  check(validateCustomRecipe(bad, {}).ok, "a path that climbs out of Windows validates");
  Json wide = defaultPreset();
  wide.set("ctx-size", 100);
  bad = validInput();
  bad.set("preset", wide);
  check(!validateCustomRecipe(bad, {}).ok, "a small ctx-size is refused");
  wide = defaultPreset();
  wide.set("ctx-size", 1e30);
  bad = validInput();
  bad.set("preset", wide);
  check(!validateCustomRecipe(bad, {}).ok, "a huge ctx-size is refused");
  Json extra = defaultPreset();
  extra.set("nope", 1);
  bad = validInput();
  bad.set("preset", extra);
  const auto extraKey = validateCustomRecipe(bad, {});
  check(!extraKey.ok && extraKey.errors[0].find("Unknown setting 'nope'") == 0, "an unknown preset key is refused");
  Json missing = defaultPreset();
  missing = Json::object({{"ctx-size", missing["ctx-size"]}});
  bad = validInput();
  bad.set("preset", missing);
  const auto missingKey = validateCustomRecipe(bad, {});
  check(!missingKey.ok && missingKey.errors[0] == "Missing setting ubatch-size.", "a missing preset key is refused");
  check(specTypeNeedsDraft("draft-mtp") && specTypeNeedsDraft("ngram-simple,draft-mtp") &&
            !specTypeNeedsDraft("none") && !specTypeNeedsDraft("ngram-simple"),
        "draft detection follows the spec-type");
  Json drafting = defaultPreset();
  drafting.set("spec-type", "draft-mtp");
  bad = validInput();
  bad.set("preset", drafting);
  check(!validateCustomRecipe(bad, {}).ok, "drafting without a draft file is refused");
  bad.set("files", Json::array({Json::object({{"role", "model"}, {"absolutePath", "D:\\models\\mine.gguf"}}),
                                Json::object({{"role", "draft"}, {"absolutePath", "D:\\models\\draft.gguf"}})}));
  check(validateCustomRecipe(bad, {}).ok, "drafting with a draft file validates");
  const auto intAsDouble = checkPresetValue("ctx-size", Json(8192.0));
  check(intAsDouble.ok, "an integer-valued double passes an int setting");
  check(!checkPresetValue("ctx-size", Json("8192")).ok, "a string fails an int setting");
  check(!checkPresetValue("ctx-size", Json()).ok, "a missing value fails an int setting");
  check(!checkPresetValue("flash-attn", Json("ON")).ok, "an enum is case sensitive");
  check(!checkPresetValue("ubatch-size", Json(1000)).ok, "an off-list enum number fails");
  check(checkPresetValue("ubatch-size", Json(1024)).ok, "an on-list enum number passes");
  check(!checkPresetValue("fit", Json(true)).ok, "a boolean fails an enum setting");
  check(!validateCustomRecipe(Json::array(), {}).ok, "an array input fails with errors, not a crash");
  check(!validateCustomRecipe(Json(), {}).ok, "a null input fails with errors, not a crash");
}

void rulesRecipes() {
  using namespace core::library;
  check(saveAsFor("my-model", "D:\\models\\mine.gguf", {{"mine.gguf", true}}) == "my-model--mine.gguf",
        "a taken name is prefixed with the id");
  check(saveAsFor("my-model", "D:\\models\\mine.gguf", {{"mine.gguf", true}, {"my-model--mine.gguf", true}}) ==
            "my-model--2--mine.gguf",
        "a twice-taken name counts up");
  map<string, bool> taken;
  const auto prepared = prepareImport(
      validInput(), {}, taken,
      {{{"model", "D:\\models\\mine.gguf", "AA", 4}}});
  check(prepared.ok && taken.empty(), "preparing an import does not change the caller's taken set");
  check(prepared.recipe["files"].items()[0]["saveAs"].string() == "mine.gguf", "a free name is kept");
  const auto unmeasured =
      prepareImport(validInput(), {}, {}, {{{"model", "D:\\other.gguf", "AA", 4}}});
  check(!unmeasured.ok && unmeasured.errors[0] == "A chosen file could not be measured.",
        "a file without a measurement is refused");
  const Json recipe = assembleCustomRecipe(
      "my-model", "My model", defaultPreset(),
      {Json::object({{"role", "model"},
                     {"absolutePath", "D:\\models\\mine.gguf"},
                     {"size", 4},
                     {"sha256", "ABC"},
                     {"saveAs", "my-model--mine.gguf"}}),
       Json::object({{"role", "mmproj"},
                     {"absolutePath", "D:\\models\\proj.gguf"},
                     {"size", 2},
                     {"sha256", "DEF"},
                     {"saveAs", "proj.gguf"}})});
  check(recipe["summary"].string() == "A model you added from your own files.", "the custom summary is stable");
  check(recipe["memoryGB"].number() == 0 && recipe["custom"].boolean(), "a custom recipe carries no size");
  check(recipe["files"].items()[0]["sha256"].string() == "abc", "fingerprints are stored lowercase");
  check(recipe["files"].items()[0]["repo"].string().empty(), "imported files carry no repo");
  check(recipe["copilot"]["vision"].boolean() && recipe["copilot"]["maxPromptTokens"].number() == 8192,
        "a projector means vision with the context size");
  const Json ready = chatRecipes(
      {recipe}, {{"d:/models/mine.gguf", 4}, {"D:\\models\\proj.gguf", 2}});
  check(ready.items().size() == 1 && ready.items()[0]["id"].string() == "my-model", "a complete recipe is ready");
  check(chatRecipes({recipe}, {{"D:\\models\\mine.gguf", 4}}).items().empty(), "a partial recipe is not ready");
  check(chatRecipes({recipe}, {{"D:\\models\\mine.gguf", 999}}).items().empty(), "a wrong size is not ready");
  CustomDocument doc = parseCustomDocument(Json());
  check(doc.recipes.empty() && doc.error.empty(), "an empty document reads as no recipes");
  Json raw;
  check(Json::parse("{\"recipes\":[{\"id\":\"a\",\"title\":\"A\",\"files\":[]},5]}", raw), "test json parses");
  doc = parseCustomDocument(raw);
  check(doc.recipes.size() == 1 && doc.error.empty(), "bad entries are skipped, good ones kept");
  check(!parseCustomDocument(Json::array()).error.empty(), "a list document is an error");
  check(!parseCustomDocument(Json::object({{"recipes", Json::object()}})).error.empty(),
        "a non-list recipes field is an error");
  vector<Json> list = {Json::object({{"id", "a"}})};
  list = upsertCustomRecipe(list, Json::object({{"id", "a"}, {"title", "A2"}}));
  check(list.size() == 1 && list[0]["title"].string() == "A2", "upsert replaces the same id");
  check(removeCustomRecipe(list, "a").empty(), "remove drops the id");
  check(slugId("My Model 2!") == "my-model-2", "a title slugifies");
  check(slugId("!!!") == "custom-model", "an empty slug falls back");
  check(formatBytes(Json()) == "\xE2\x80\x94" && formatBytes(Json(-3)) == "\xE2\x80\x94", "no size renders as a dash");
  check(formatBytes(Json(0)) == "0 B" && formatBytes(Json(999)) == "999 B", "bytes render whole");
  check(formatBytes(Json(1500)) == "1.5 KB" && formatBytes(Json(2500000)) == "2.5 MB" &&
            formatBytes(Json(3000000000.0)) == "3.0 GB",
        "kilos, megas and gigas render with one decimal");

  core::library::KnownFile sharedA{"custom-a", "A", "model", "D:\\models\\shared.gguf", "shared.gguf", "aa", "", true,
                                   8};
  core::library::KnownFile sharedB{"custom-b", "B", "model", "D:\\models\\shared.gguf", "shared.gguf", "aa", "", true,
                                   8};
  core::library::KnownFile own{"custom-a", "A", "draft", "D:\\models\\only.gguf", "only.gguf", "bb", "", true, 8};
  const vector<core::library::KnownFile> files{sharedA, sharedB, own};
  const auto filePlan = core::library::planFileDelete("d:/models/shared.gguf", files, true);
  check(filePlan.ok && filePlan.remove.size() == 2 && filePlan.remove[1].kind == "part" &&
            filePlan.recipesStopped.size() == 2,
        "a shared file stops both recipes and takes its part");
  check(!core::library::planFileDelete("D:\\missing.gguf", files, false).ok, "an unknown file has no plan");
  const auto noPart = core::library::planFileDelete("D:\\models\\only.gguf", files, false);
  check(noPart.ok && noPart.remove.size() == 1, "a file without a part removes one file");
  const auto recipePlan = core::library::planRecipeDelete("custom-a", files, {"D:\\models\\only.gguf.part"});
  check(recipePlan.ok && recipePlan.keep.size() == 1 &&
            recipePlan.keep[0].reason == "Still used by B." &&
            recipePlan.remove.size() == 2 && recipePlan.recipesStopped.size() == 1,
        "a recipe delete keeps a shared file with its reason");
  check(!core::library::planRecipeDelete("built-in", files, {}).ok, "a built-in recipe has no delete plan");

  const core::library::DirEntry entry{"built-in.gguf", "D:\\models\\built-in.gguf", 10};
  const core::library::DirEntry part{"built-in.gguf.part", "D:\\models\\built-in.gguf.part", 3};
  core::library::KnownFile catalogFile{"built-in", "Built in", "model", "D:\\models\\built-in.gguf", "built-in.gguf",
                                       "abc", "org/model", false, 10};
  core::library::KnownFile imported{"my-model", "Mine", "model", "E:\\imports\\mine.gguf", "mine.gguf", "def", "",
                                    true, 8};
  const auto snapshot = core::library::describeLibrary(
      "D:\\models", false, {entry, part}, {{"E:\\imports\\mine.gguf", 0}}, {catalogFile, imported},
      {{"d:\\models\\built-in.gguf", {"2026-01-02T00:00:00.000Z", "abc", true, 10}}}, Json(50));
  check(snapshot["totalBytes"].number() == 13 && snapshot["outsideBytes"].number() == 0 &&
            snapshot["freeBytes"].number() == 50,
        "the snapshot sums the folder and keeps outside files separate");
  const Json* row = nullptr;
  for (const Json& f : snapshot["files"].items()) {
    if (f["absolutePath"].string() == "D:\\models\\built-in.gguf") row = &f;
  }
  check(row && (*row)["lastVerifiedAt"].string() == "2026-01-02T00:00:00.000Z" &&
            (*row)["lastVerifiedOk"].boolean() &&
            (*row)["recipes"].items()[0]["id"].string() == "built-in" &&
            (*row)["expected"]["sha256"].string() == "abc",
        "a known file carries its check record and its expected fingerprint");
  const Json* partial = nullptr;
  const Json* outside = nullptr;
  for (const Json& f : snapshot["files"].items()) {
    if (f["absolutePath"].string() == "D:\\models\\built-in.gguf.part") partial = &f;
    if (f["absolutePath"].string() == "E:\\imports\\mine.gguf") outside = &f;
  }
  check(partial && (*partial)["repairRecipeId"].string() == "built-in", "a partial offers repair");
  check(outside && !(*outside)["inModelsFolder"].boolean() &&
            !(*outside)["repairRecipeId"] && (*outside)["size"].number() == 0,
        "an imported file stays outside with no repair");
  check(samePath("D:/MODELS\\x.gguf", "d:\\models\\x.gguf"), "paths compare case and slash blind");
  check(baseName("D:\\models\\x.gguf") == "x.gguf", "the base name is the last part");
  check(isAbsolutePath("D:\\x") && isAbsolutePath("\\\\s\\x") && !isAbsolutePath("x\\y"), "absolute detection");
  check(!collapseDrivePath("D:\\a\\..\\..\\x").has_value(), "climbing past the drive root fails");
  check(collapseDrivePath("C:\\Windows\\..\\models\\m.gguf") == "C:\\models\\m.gguf", "harmless dots collapse");
  check(recipePathForbidden("C:\\Windows\\w.gguf") && !recipePathForbidden("D:\\models\\m.gguf"),
        "Windows is forbidden, a models folder is not");
}

std::unique_ptr<core::Core> makeCore(const string& area) {
  freshDir(wpath(area));
  auto c = std::make_unique<core::Core>(
      core::Core::Places{wpath(area + "\\install"), wpath(area + "\\data"), wpath(area + "\\repo"),
                         wpath(area + "\\local")});
  core::addLibrary(*c);
  core::addVoice(*c);
  core::addChats(*c);
  return c;
}

void writeSettings(core::Core& c, const string& area) {
  putFile(wpath(area + "\\data\\settings.json"),
          Json::object({{"modelsDir", os::utf8(wpath(area + "\\models"))},
                        {"engineDir", os::utf8(wpath(area + "\\engine"))}})
              .dump());
  (void)c;
}

string validSha(char c) { return string(64, c); }

void writeCatalog(const string& area) {
  const Json file = Json::object({{"role", "model"},
                                  {"repo", "org/built-in"},
                                  {"path", "built-in.gguf"},
                                  {"saveAs", "built-in.gguf"},
                                  {"size", 10},
                                  {"sha256", validSha('a')}});
  const Json recipe = Json::object({{"id", "built-in"},
                                    {"title", "Built in"},
                                    {"summary", "A built-in model."},
                                    {"memoryGB", 4},
                                    {"files", Json::array({file})},
                                    {"copilot", Json::object({{"name", "Built in"},
                                                              {"vision", false},
                                                              {"maxPromptTokens", 8192}})}});
  putFile(wpath(area + "\\install\\repo\\recipes\\catalog.json"),
          Json::object({{"recipes", Json::array({recipe})}}).dump());
}

void libraryFiles() {
  auto c = makeCore("lib-empty");
  writeSettings(*c, "lib-empty");
  writeCatalog("lib-empty");
  Json list = askOk(*c, "library:list", {});
  check(list["ok"].boolean() && list["snapshot"]["folderMissing"].boolean() &&
            list["snapshot"]["files"].items().empty() && !list["error"] && !list["customError"],
        "an empty library lists nothing with no error");

  auto d = makeCore("lib-full");
  writeSettings(*d, "lib-full");
  writeCatalog("lib-full");
  const string content(1024, 'g');
  putFile(wpath("lib-full\\models\\built-in.gguf"), content);
  putFile(wpath("lib-full\\imports\\mine.gguf"), string(256, 'm'));
  const Json importFile = Json::object({{"role", "model"},
                                          {"absolutePath", os::utf8(wpath("lib-full\\imports\\mine.gguf"))}});
  Json import = Json::object({{"id", "my-model"},
                              {"title", "My model"},
                              {"files", Json::array({importFile})},
                              {"preset", core::library::defaultPreset()}});
  vector<string> pushed;
  d->pushed = [&](const string& channel, const Json& value) {
    pushed.push_back(channel + ":" + value["state"].string());
  };
  Json done = askOk(*d, "library:import", {import});
  check(done["ok"].boolean() && done["recipe"]["id"].string() == "my-model" && !done["backup"] &&
            done["recipe"]["files"].items()[0]["sha256"].string() == trust::sha256(string(256, 'm')),
        "an import stores the recipe with the measured fingerprint");
  check(!pushed.empty(), "an import reports hashing progress");
  list = askOk(*d, "library:list", {});
  check(list["ok"].boolean() && list["snapshot"]["files"].items().size() == 2, "an import adds an outside file");
  const Json* mine = nullptr;
  for (const Json& f : list["snapshot"]["files"].items()) {
    if (f["absolutePath"].string() == os::utf8(wpath("lib-full\\imports\\mine.gguf"))) mine = &f;
  }
  check(mine && !(*mine)["inModelsFolder"].boolean() &&
            (*mine)["recipes"].items()[0]["id"].string() == "my-model" &&
            (*mine)["expected"]["size"].number() == 256,
        "the imported row names its recipe and its expected size");
  Json sources = askOk(*d, "library:sources", {});
  check(sources["recipes"].items().size() == 1 && sources["recipes"].items()[0]["id"].string() == "my-model" &&
            !sources["error"],
        "sources serve the ready recipe");
  Json again = askOk(*d, "library:import", {import});
  check(again["ok"].boolean() && again["backup"].is(Json::String), "a second import keeps a backup");
  Json badImport = import;
  badImport.set("files", Json::array({Json::object({{"role", "model"}, {"absolutePath", "relative\\mine.gguf"}})}));
  const Json refused = askOk(*d, "library:import", {badImport});
  check(!refused["ok"].boolean() && refused["errors"].items().size() == 1, "a relative import path is refused");
  Json missing = import;
  missing.set("files", Json::array({Json::object(
                          {{"role", "model"},
                           {"absolutePath", os::utf8(wpath("lib-full\\imports\\gone.gguf"))}})}));
  const Json gone = askOk(*d, "library:import", {missing});
  check(!gone["ok"].boolean() && gone["errors"].items()[0].string() == "That file is not there.",
        "a missing import file is refused");
  const Json wrongType = askOk(*d, "library:import", {Json("nope")});
  check(!wrongType["ok"].boolean() && !wrongType["errors"].items().empty(), "a hostile import type fails cleanly");

  Json pick = askOk(*d, "library:pick", {});
  check(!pick["ok"].boolean(), "no chosen path cancels a pick");
  pick = askOk(*d, "library:pick", {Json(os::utf8(wpath("lib-full\\imports\\mine.gguf")))});
  check(pick["ok"].boolean() && !pick["path"].string().empty(), "a real file picks");
  pick = askOk(*d, "library:pick", {Json("..\\secret.gguf")});
  check(!pick["ok"].boolean(), "a hostile pick path is refused");

  Json verify = askOk(*d, "library:verify", {Json(os::utf8(wpath("lib-full\\models\\built-in.gguf")))});
  check(!verify["ok"].boolean() && verify["error"].string().find("bytes") != string::npos,
        "a wrong-sized catalog file fails with its sizes");
  putFile(wpath("lib-full\\models\\built-in.gguf"), string(10, 'b'));
  verify = askOk(*d, "library:verify", {Json(os::utf8(wpath("lib-full\\models\\built-in.gguf")))});
  check(!verify["ok"].boolean() && verify["sha256"].is(Json::String) && verify["via"].string() == "hash" &&
            verify["error"].string().find("Fingerprint does not match. Got ") == 0,
        "a wrong fingerprint fails with the hash that was found");
  check(!pushed.empty() && pushed.back().find("verify") != string::npos, "a verify reports progress");
  (void)0;
  putFile(wpath("lib-full\\models\\built-in.gguf"), string(10, 'a'));
  verify = askOk(*d, "library:verify", {Json(os::utf8(wpath("lib-full\\models\\built-in.gguf")))});
  check(!verify["ok"].boolean(), "a right-sized wrong-content file still fails without the recipe hash");
  verify = askOk(*d, "library:verify", {Json("C:\\models\\..\\Windows\\x.gguf")});
  check(!verify["ok"].boolean() && verify["error"].string() == "That file is not in the library.",
        "a hostile verify path is not in the library");
  putFile(wpath("lib-full\\models\\stray.gguf"), "stray");
  verify = askOk(*d, "library:verify", {Json(os::utf8(wpath("lib-full\\models\\stray.gguf")))});
  check(!verify["ok"].boolean() &&
            verify["error"].string() ==
                "Nothing to check this file against. No recipe lists its size and fingerprint.",
        "a file no recipe lists has nothing to check");

  Json plan = askOk(*d, "library:plan-delete", {Json(os::utf8(wpath("lib-full\\models\\built-in.gguf")))});
  check(plan["remove"].items().size() == 1 && plan["recipesStopped"].items()[0]["id"].string() == "built-in",
        "a catalog file plans one removal");
  Json del = askOk(*d, "library:delete",
                   {Json::object({{"absolutePath", os::utf8(wpath("lib-full\\models\\built-in.gguf"))}})});
  check(!del["ok"].boolean() && del["error"].string() == "Delete was not confirmed.",
        "a delete without confirm is refused");
  del = askOk(*d, "library:delete",
              {Json::object({{"absolutePath", os::utf8(wpath("lib-full\\models\\built-in.gguf"))},
                             {"confirm", true}})});
  check(del["ok"].boolean() && del["removed"].items().size() == 1 &&
            !os::isFile(wpath("lib-full\\models\\built-in.gguf")),
        "a confirmed delete removes the file");
  del = askOk(*d, "library:delete",
              {Json::object({{"absolutePath", os::utf8(wpath("lib-full\\models\\built-in.gguf"))},
                             {"confirm", true}})});
  check(del["ok"].boolean() && del["removed"].items().empty(),
        "deleting a gone file again removes nothing, still ok");
  Json recipePlan = askOk(*d, "library:plan-delete-recipe", {Json("my-model")});
  check(recipePlan["remove"].items().size() == 1, "a recipe plan removes its own file");
  Json recipeDel =
      askOk(*d, "library:delete-recipe", {Json::object({{"id", "my-model"}, {"confirm", true}})});
  check(recipeDel["ok"].boolean() && recipeDel["removed"].items().size() == 1 &&
            !os::isFile(wpath("lib-full\\imports\\mine.gguf")),
        "a recipe delete removes its files and drops the recipe");
  list = askOk(*d, "library:list", {});
  check(list["snapshot"]["files"].items().size() == 1, "the dropped recipe leaves the snapshot");
  recipeDel = askOk(*d, "library:delete-recipe", {Json::object({{"id", "my-model"}, {"confirm", true}})});
  check(!recipeDel["ok"].boolean() &&
            recipeDel["error"].string() == "That custom recipe is not in the library.",
        "a dropped recipe has no second plan");
  recipeDel = askOk(*d, "library:delete-recipe", {Json::object({{"id", "built-in"}, {"confirm", true}})});
  check(!recipeDel["ok"].boolean(), "a built-in recipe is never deleted");

  putFile(wpath("lib-full\\models\\built-in.gguf.part"), "par");
  Json repair = askOk(*d, "library:plan-repair", {Json(os::utf8(wpath("lib-full\\models\\built-in.gguf.part")))});
  check(repair["recipeId"].string() == "built-in" && repair["recipeTitle"].string() == "Built in" &&
            repair["remove"].items().size() == 1,
        "a partial plans a repair against the catalog recipe");
  Json stop = askOk(*d, "library:repair-stop", {});
  check(!stop["ok"].boolean() && stop["error"].string() == "No repair is running.",
        "no repair running stops nothing");
  Json noConfirm = askOk(*d, "library:repair",
                          {Json::object({{"absolutePath", os::utf8(wpath("lib-full\\models\\built-in.gguf.part"))}})});
  check(!noConfirm["ok"].boolean() && noConfirm["error"].string() == "Repair was not confirmed.",
        "a repair without confirm is refused");
  string fetched, paused;  // the real one is tested in core_test
  d->on("models:download", [&](const core::Args& a) {
    fetched = a[0].string();
    const Json second = askOk(*d, "library:repair",
                              {Json::object({{"absolutePath", os::utf8(wpath("lib-full\\models\\built-in.gguf.part"))},
                                             {"confirm", true}})});
    check(second["error"].string() == "A repair is already running.", "one repair at a time");
    check(askOk(*d, "library:repair-stop", {})["ok"].boolean(), "a running repair can be stopped");
    return Json::object({{"ok", false}, {"error", "paused"}});
  });
  d->on("models:pause", [&](const core::Args& a) {
    paused = a[0].string() + " " + a[1].string();
    return Json::object({{"ok", true}});
  });
  const Json repairRun =
      askOk(*d, "library:repair",
            {Json::object({{"absolutePath", os::utf8(wpath("lib-full\\models\\built-in.gguf.part"))},
                           {"confirm", true}})});
  check(repairRun["error"].string() == "paused" && fetched == "built-in" && paused == "built-in built-in.gguf" &&
            !os::isFile(wpath("lib-full\\models\\built-in.gguf.part")),
        "a repair removes the bad file, then downloads the recipe again");
  check(!askOk(*d, "library:repair-stop", {})["ok"].boolean(), "afterwards none is running");
}

void npuRules() {
  using namespace core::voice;
  const NpuFileState all{true, true, true, true}, none{false, false, false, false};
  const auto preview = computeNpuSteps(&all, true, true);
  check(!preview.allDone && !preview.steps[0].done && !preview.steps[1].done && !preview.steps[2].done,
        "preview reports nothing done even with all files");
  const auto unknown = computeNpuSteps(nullptr, false, false);
  check(!unknown.allDone && !unknown.steps[0].done, "an unknown read reports nothing done");
  const NpuFileState tensorRt{true, false, false, false};
  const auto first = computeNpuSteps(&tensorRt, false, false);
  check(first.steps[0].done && !first.steps[1].done && first.steps[1].current && !first.allDone,
        "only TensorRT done moves the current step to setup");
  const NpuFileState noCompiled{true, true, true, false};
  const auto partial = computeNpuSteps(&noCompiled, false, true);
  check(!partial.steps[1].done && partial.steps[1].detail.find("compiled NPU files") != string::npos &&
            !partial.allDone,
        "setup waits for the compiled files and says so");
  const auto done = computeNpuSteps(&all, false, false);
  check(done.allDone && done.steps[0].done && done.steps[1].done && done.steps[2].done,
        "all files present finishes every step");
  (void)none;
  const auto waiting = parseSetupProgress({"Super Ultra NPU services - setup"});
  check(waiting.step == 0 && waiting.pct == 0 && !waiting.done, "no numbered line waits at zero");
  const auto fourth = parseSetupProgress({"1. Checking this PC ...", "2. NVIDIA TensorRT", "4. cuDLA runtime ..."});
  check(fourth.step == 4 && fourth.pct == 57 && fourth.label == "cuDLA runtime" && !fourth.done,
        "the highest numbered step line wins");
  const auto finished = parseSetupProgress({"7. Compiling the NPU files ...",
                                            "Done. The services work without the NPU too (CPU models):"});
  check(finished.pct == 100 && finished.done && finished.step == 7, "only the Done line finishes");
}

void voiceServices() {
  auto c = makeCore("voice");
  Server health(0, [](const string& target, const string&, const string&) {
    if (target == "/health") {
      return std::make_tuple(200, string(),
                             "{\"status\":\"ok\",\"npu\":{\"ready\":true,\"error\":null,\"enabled\":true}}");
    }
    if (target == "/v1/audio/voices?model=supertonic-3") {
      return std::make_tuple(200, string(), "{\"model\":\"supertonic-3\",\"voices\":[\"F1\",\"M1\",\"\",5]}");
    }
    return std::make_tuple(404, string(), "nope");
  });
  setServicesEnv(wpath("voice\\svc"), health.port);
  Json h = askOk(*c, "services:health", {});
  check(h["running"].boolean() && h["npuReady"].boolean() && h["npuEnabled"].boolean() &&
            h["servicesPort"].number() == health.port && h["raw"]["status"].string() == "ok" && !h["npuError"],
        "a healthy services answers running with its NPU state");
  Json v = askOk(*c, "services:voices", {});
  check(v["ok"].boolean() && v["model"].string() == "supertonic-3" && v["voices"].items().size() == 2 &&
            v["voices"].items()[0].string() == "F1",
        "the voice list keeps only real voices");
  check(health.lastTarget == "/v1/audio/voices?model=supertonic-3", "the voice list asks only this PC");

  Server errors(0, [](const string& target, const string&, const string&) {
    if (target == "/health") return std::make_tuple(200, string(), "{\"status\":\"ok\"}");
    return std::make_tuple(500, string(), "nope");
  });
  setServicesEnv(wpath("voice\\svc"), errors.port);
  v = askOk(*c, "services:voices", {});
  check(!v["ok"].boolean() && v["error"].string() == "The services answered 500: nope",
        "a 500 voice list reports the services words");
  errors.route = [](const string& target, const string&, const string&) {
    if (target == "/health") return std::make_tuple(200, string(), "{\"status\":\"ok\"}");
    return std::make_tuple(200, string(), "hello");
  };
  v = askOk(*c, "services:voices", {});
  check(!v["ok"].boolean() && v["error"].string() == "The services did not return a voice list.",
        "a non-JSON voice list is refused");
  errors.route = [](const string& target, const string&, const string&) {
    if (target == "/health") return std::make_tuple(200, string(), "{\"status\":\"ok\"}");
    return std::make_tuple(500, string(), "");
  };
  v = askOk(*c, "services:voices", {});
  check(!v["ok"].boolean() && v["error"].string() == "The services answered 500.",
        "an empty 500 voice list names only the status");
  errors.route = [](const string& target, const string&, const string&) {
    if (target == "/health") return std::make_tuple(500, string(), "{\"detail\":\"boom\"}");
    return std::make_tuple(200, string(), "{}");
  };
  v = askOk(*c, "services:voices", {});
  check(!v["ok"].boolean() && v["error"].string() == "boom", "a health detail passes through");
  h = askOk(*c, "services:health", {});
  check(!h["running"].boolean() && h["error"].string() == "boom", "health reports a 500 detail");
  errors.route = [](const string& target, const string&, const string&) {
    if (target == "/health") return std::make_tuple(200, string(), "garbage");
    return std::make_tuple(200, string(), "{}");
  };
  h = askOk(*c, "services:health", {});
  check(!h["running"].boolean() && h["error"].string().find("Not reachable:") == 0,
        "a garbage health body is not reachable");
  Server hang(2);
  setServicesEnv(wpath("voice\\svc"), hang.port);
  h = askOk(*c, "services:health", {});
  check(!h["running"].boolean() && h["error"].string().find("timed out") != string::npos,
        "a services that never answers times out");
  setServicesEnv(wpath("voice\\svc"), 9969);  // nothing listens here
  h = askOk(*c, "services:health", {});
  check(!h["running"].boolean() && h["error"].string().find("Not reachable:") == 0,
        "a silent port is not reachable");
  v = askOk(*c, "services:voices", {});
  check(!v["ok"].boolean() && v["error"].string().find("Not reachable:") == 0,
        "voices carry the health error when the services are down");

  Server speech(0, [](const string& target, const string&, const string&) {
    if (target != "/v1/audio/speech") return std::make_tuple(404, string(), "nope");
    return std::make_tuple(200,
                           string("Content-Type: audio/wav\r\nX-Audio-Seconds: 2.5\r\nX-Model: m\r\nX-Backend: b\r\n"),
                           "WAVEbytes");
  });
  setServicesEnv(wpath("voice\\svc"), speech.port);
  Json said = askOk(*c, "services:speech", {Json("hello"), Json("F1"), Json("supertonic-3")});
  check(said["ok"].boolean() && said["audioBase64"].string() == app::base64("WAVEbytes") &&
            said["mime"].string() == "audio/wav" && said["audioSeconds"].number() == 2.5 &&
            said["model"].string() == "m" && said["backend"].string() == "b",
        "speech answers carry the audio as base64 with its headers");
  check(speech.lastContentType == "application/json", "speech posts JSON");
  said = askOk(*c, "services:speech", {Json("hi")});
  check(said["ok"].boolean(), "voice and model stay out when not given");
  check(speech.lastBody.find("\"voice\"") == string::npos, "an omitted voice is not sent");
  check(!askOk(*c, "services:speech", {Json("")})["ok"].boolean(), "empty speech input is refused");
  check(!askOk(*c, "services:speech", {Json(string(8001, 'x'))})["ok"].boolean(), "long speech input is refused");
  check(!askOk(*c, "services:speech", {Json("ok"), Json("bad!voice")})["ok"].boolean(), "a bad voice is refused");
  check(!askOk(*c, "services:speech", {Json("ok"), Json(""), Json("other")})["ok"].boolean(),
        "an unknown speech model is refused");
  check(!askOk(*c, "services:speech", {})["ok"].boolean(), "a missing speech input is refused");
  speech.route = [](const string&, const string&, const string&) {
    return std::make_tuple(500, string(), "{\"detail\":\"bad request\"}");
  };
  said = askOk(*c, "services:speech", {Json("hello")});
  check(!said["ok"].boolean() && said["error"].string() == "bad request", "a speech detail passes through");
  speech.route = [](const string&, const string&, const string&) {
    return std::make_tuple(500, string(), "<html>oops</html>");
  };
  said = askOk(*c, "services:speech", {Json("hello")});
  check(!said["ok"].boolean() && said["error"].string() == "The services answered 500: <html>oops</html>",
        "a speech HTML failure is trimmed to one line");
  speech.route = [](const string&, const string&, const string&) {
    return std::make_tuple(200, string(), "raw");
  };
  said = askOk(*c, "services:speech", {Json("hello")});
  check(said["ok"].boolean() && said["mime"].string() == "audio/wav" && !said["audioSeconds"] && !said["model"] &&
            !said["backend"],
        "missing speech headers fall back to wav and nulls");

  Server stt(0, [](const string& target, const string&, const string&) {
    if (target == "/v1/audio/transcriptions") {
      return std::make_tuple(200, string(),
                             "{\"text\":\"hello\",\"model\":\"m\",\"backend\":\"b\",\"duration_seconds\":1.5,"
                             "\"processing_seconds\":0.2}");
    }
    if (target == "/v1/rerank") {
      return std::make_tuple(200, string(),
                             "{\"model\":\"r\",\"backend\":\"rb\",\"results\":[{\"index\":1,\"relevance_score\":0.9},"
                             "{\"index\":\"x\",\"relevance_score\":\"y\"}]}");
    }
    return std::make_tuple(404, string(), "nope");
  });
  setServicesEnv(wpath("voice\\svc"), stt.port);
  const string clip = app::base64("DATA");
  Json heard = askOk(*c, "services:transcribe", {Json(clip), Json("rec.wav")});
  check(heard["ok"].boolean() && heard["text"].string() == "hello" && heard["model"].string() == "m" &&
            heard["durationSeconds"].number() == 1.5 && heard["processingSeconds"].number() == 0.2,
        "a transcription maps the JSON and the headers");
  check(stt.lastContentType.find("multipart/form-data") == 0
      && stt.lastBody.find("filename=\"rec.wav\"") != string::npos, "a transcription uploads multipart with its name");
  heard = askOk(*c, "services:transcribe", {Json(clip)});
  check(heard["ok"].boolean() && stt.lastBody.find("filename=\"recording.wav\"") != string::npos,
        "no name records as recording.wav");
  check(!askOk(*c, "services:transcribe", {Json("!!!")})["ok"].boolean(), "a bad recording is refused");
  check(!askOk(*c, "services:transcribe", {Json("")})["ok"].boolean(), "an empty recording is refused");
  check(!askOk(*c, "services:transcribe", {Json(clip), Json("a/b.wav")})["ok"].boolean(), "a bad name is refused");
  check(!askOk(*c, "services:transcribe", {Json(clip), Json(7)})["ok"].boolean(), "a hostile name is refused");
  stt.route = [](const string&, const string&, const string&) {
    return std::make_tuple(200, string(), "not json");
  };
  heard = askOk(*c, "services:transcribe", {Json(clip)});
  check(!heard["ok"].boolean() && heard["error"].string().find("Could not reach the services:") == 0,
        "a garbage transcription body fails closed");
}

void voiceState() {
  auto c = makeCore("npu");
  setServicesEnv(wpath("npu\\svc"), 9968);
  for (const wchar_t* dll :
       {L"nvdla_compiler.dll", L"nvinfer_11.dll", L"nvonnxparser_11.dll", L"nvinfer_plugin_11.dll"}) {
    putFile(wpath("npu\\repo\\bin\\tensorrt\\") + dll, "dll");
  }
  putFile(wpath("npu\\repo\\bin\\tensorrt\\tensorrt-10.10.0-cp313-none-win_arm64.whl"), "wheel");
  putFile(wpath("npu\\svc\\weights\\ibm-granite--granite-speech-5.0-470m-turboctc\\model.safetensors"), "w");
  putFile(wpath("npu\\svc\\weights\\Supertone--supertonic-3\\onnx\\tts.json"), "w");
  putFile(wpath("npu\\svc\\weights\\nvidia--Nemotron-3-Embed-1B-BF16\\model.safetensors"), "w");
  putFile(wpath("npu\\svc\\weights\\BAAI--bge-reranker-v2-m3\\model.safetensors"), "w");
  putFile(wpath("npu\\repo\\services\\.venv\\Scripts\\python.exe"), "py");
  putFile(wpath("npu\\svc\\cache\\services.json"), "{}");
  putFile(wpath("npu\\repo\\bin\\cudla\\bin\\arm64\\cudla.dll"), "cudla");
  Json state = askOk(*c, "npu:state", {});
  check(state["tensorRtUnpacked"].boolean()
      && state["tensorRtWheel"].string() == "tensorrt-10.10.0-cp313-none-win_arm64.whl"
      && state["weightsPresent"].boolean() && state["weights"].items().size() == 4 && state["venvPresent"].boolean()
      && state["compiledPresent"].boolean() && state["cudlaPresent"].boolean()
      && state["servicesPort"].number() == 9968, "a full NPU folder reads as set up");
  os::removeFile(wpath("npu\\repo\\bin\\tensorrt\\nvinfer_plugin_11.dll"));
  state = askOk(*c, "npu:state", {});
  check(!state["tensorRtUnpacked"].boolean(), "a missing compiler DLL unpacks nothing");
  putFile(wpath("npu\\repo\\bin\\tensorrt\\nvinfer_plugin_11.dll"), "dll");
  os::removeFile(wpath("npu\\repo\\bin\\tensorrt\\tensorrt-10.10.0-cp313-none-win_arm64.whl"));
  putFile(wpath("npu\\repo\\bin\\tensorrt\\tensorrt_cu13_dispatch-10.3.1-cp313-none-win_arm64.whl"), "lean");
  state = askOk(*c, "npu:state", {});
  check(!state["tensorRtUnpacked"].boolean() && !state["tensorRtWheel"], "a dispatch wheel is not the builder wheel");
  os::removeFile(wpath("npu\\repo\\bin\\tensorrt\\tensorrt_cu13_dispatch-10.3.1-cp313-none-win_arm64.whl"));
  putFile(wpath("npu\\repo\\bin\\tensorrt\\tensorrt_cu13_bindings-10.3.1-cp313-none-win_arm64.whl"), "bindings");
  state = askOk(*c, "npu:state", {});
  check(state["tensorRtUnpacked"].boolean() &&
            state["tensorRtWheel"].string() == "tensorrt_cu13_bindings-10.3.1-cp313-none-win_arm64.whl",
        "a bindings wheel counts");

  Json pick = askOk(*c, "npu:pickZip", {});
  check(!pick["ok"].boolean(), "no chosen zip cancels the pick");
  putFile(wpath("npu\\tensorrt.zip"), "zip");
  pick = askOk(*c, "npu:pickZip", {Json(os::utf8(wpath("npu\\tensorrt.zip")))});
  check(pick["ok"].boolean() && !pick["path"].string().empty(), "a real zip picks");
  pick = askOk(*c, "npu:pickZip", {Json("..\\tensorrt.zip")});
  check(!pick["ok"].boolean(), "a hostile zip path is refused");
}

Json sampleChat() {
  const string id = "11111111-1111-4111-8111-111111111111";
  const string user = "22222222-2222-4222-8222-222222222222";
  const string assistant = "33333333-3333-4333-8333-333333333333";
  Json messages = Json::array();
  messages.push(Json::object({{"id", user},
                              {"role", "user"},
                              {"content", "What is a tide?"},
                              {"reasoning", ""},
                              {"image",
                               Json::object({{"mediaType", "image/png"},
                                             {"dataUrl", "data:image/png;base64,SECRETDATA"}})},
                              {"timings", Json()},
                              {"finish", Json()},
                              {"stopped", false},
                              {"error", Json()},
                              {"createdAt", "2026-01-01T00:00:00.000Z"}}));
  messages.push(Json::object(
      {{"id", assistant},
       {"role", "assistant"},
       {"content", "A tide is the rise and fall of the sea."},
       {"reasoning", "Recall the moon."},
       {"image", Json()},
       {"timings",
        Json::object({{"predictedPerSecond", 42.2},
                      {"promptPerSecond", 100},
                      {"predictedTokens", 9},
                      {"promptTokens", 4},
                      {"draftN", 3},
                      {"draftAccepted", 2},
                      {"cachedTokens", 120}})},
       {"finish", Json()},
       {"stopped", false},
       {"error", Json()},
       {"createdAt", "2026-01-01T00:00:01.000Z"}}));
  return Json::object({{"version", 1},
                       {"id", id},
                       {"title", "New chat"},
                       {"modelId", "muse-glimmer-30b-fast"},
                       {"createdAt", "2026-01-01T00:00:00.000Z"},
                       {"updatedAt", "2026-01-01T00:00:00.000Z"},
                       {"settings", Json::object({{"systemPrompt", "Be brief."},
                                                  {"temperature", 1},
                                                  {"maxTokens", Json()}})},
                       {"messages", messages}});
}

// Two apps, one folder of chats. The other one writes a message into a chat that is open here.
void bothApps() {
  auto c = makeCore("both");
  const string id = "11111111-1111-4111-8111-111111111111";
  const wstring file = wpath("both\\local\\chats\\" + id + ".json");
  const auto with = [](const Json& chat, const char* messageId, const char* words) {
    Json m = chat["messages"].items()[0], out = chat, all = Json::array();
    m.set("id", messageId);
    m.set("content", words);
    m.set("image", Json());
    for (const Json& x : chat["messages"].items()) all.push(x);
    all.push(m);
    out.set("messages", all);
    return out;
  };
  const auto count = [&] { return askOk(*c, "chat:list", {})["chats"].items().size(); };
  askOk(*c, "chat:write", {sampleChat(), Json(1)});
  const Json open = askOk(*c, "chat:read", {Json(id)})["chat"];
  const Json mine = with(open, "77777777-7777-4777-8777-777777777777", "written here");
  askOk(*c, "chat:write", {mine, Json(2)});
  check(count() == 1, "saving again makes no second chat");
  putFile(file, with(open, "88888888-8888-4888-8888-888888888888", "written in the other app").dump());
  const Json more = with(mine, "99999999-9999-4999-8999-999999999999", "written here again");
  check(askOk(*c, "chat:write", {more, Json(3)})["ok"].boolean() && count() == 2, "the other app's version stays");
  check(askOk(*c, "chat:read", {Json(id)})["chat"]["messages"].items().size() == 4, "and this one is saved whole");
  bool theirs = false;
  for (const Json& s : askOk(*c, "chat:list", {})["chats"].items()) {
    const Json other = askOk(*c, "chat:read", {s["id"]})["chat"];
    theirs |= s["id"].string() != id && other["title"].string().ends_with(" (from the other app)")
        && other["messages"].items().back()["content"].string() == "written in the other app";
  }
  check(theirs, "as a chat of its own that says where it comes from");
  askOk(*c, "chat:write", {open, Json(4)});
  check(count() == 2, "messages that were removed here do not come back as a chat");
  putFile(file, with(open, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "new there").dump());
  const Json fresh = askOk(*c, "chat:read", {Json(id)})["chat"];
  askOk(*c, "chat:write", {with(fresh, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "goes on here"), Json(5)});
  check(count() == 2, "a chat that was read again goes on without a copy");
}

void chats() {
  auto c = makeCore("chats");
  const string id = "11111111-1111-4111-8111-111111111111";
  Json saved = askOk(*c, "chat:write", {sampleChat()});
  check(saved["ok"].boolean() && saved["chat"]["title"].string() == "New chat", "a chat saves");
  Json loaded = askOk(*c, "chat:read", {Json(id)});
  check(loaded["ok"].boolean() && loaded["chat"].dump() == saved["chat"].dump(), "a chat loads back as saved");
  check(loaded["chat"]["messages"].items()[0]["image"]["dataUrl"].string().find("SECRETDATA") != string::npos,
        "the image bytes survive the round trip");
  Json missing = askOk(*c, "chat:read", {Json("44444444-4444-4444-8444-444444444444")});
  check(!missing["ok"].boolean() && missing["error"].string() == "That chat is not on this PC.",
        "a missing chat is not on this PC");
  missing = askOk(*c, "chat:read", {Json("nope")});
  check(!missing["ok"].boolean() && missing["error"].string() == "That chat is not on this PC.",
        "a hostile id is not on this PC");
  Json badRole = sampleChat();
  Json messages = Json::array();
  Json first = badRole["messages"].items()[0];
  first.set("role", "wizard");
  messages.push(first);
  for (size_t i = 1; i < badRole["messages"].items().size(); i++) {
    messages.push(badRole["messages"].items()[i]);
  }
  badRole.set("messages", messages);
  const Json badWrite = askOk(*c, "chat:write", {badRole});
  check(!badWrite["ok"].boolean() && badWrite["error"].string() == "That chat could not be saved.",
        "a bad role cannot be saved");
  const Json badType = askOk(*c, "chat:write", {Json("nope")});
  check(!badType["ok"].boolean(), "a hostile chat type cannot be saved");
  Json renamed = askOk(*c, "chat:rename", {Json(id), Json("Tide notes")});
  check(renamed["ok"].boolean() && renamed["chat"]["title"].string() == "Tide notes", "a chat renames");
  check(askOk(*c, "chat:read", {Json(id)})["chat"]["title"].string() == "Tide notes", "a rename sticks");
  const Json blank = askOk(*c, "chat:rename", {Json(id), Json("   ")});
  check(!blank["ok"].boolean() && blank["error"].string() == "Give the chat a name.", "a blank name is refused");
  Json crlf = askOk(*c, "chat:rename", {Json(id), Json("line one\r\nline two")});
  check(crlf["ok"].boolean() && crlf["chat"]["title"].string() == "line one line two", "line breaks flatten to spaces");
  Json listed = askOk(*c, "chat:list", {});
  check(listed["ok"].boolean() && listed["chats"].items().size() == 1 &&
            listed["chats"].items()[0]["id"].string() == id && listed["unreadable"].items().empty() &&
            listed["chats"].items()[0]["modelId"].string() == "muse-glimmer-30b-fast",
        "a list holds the saved chat");
  const string search = listed["chats"].items()[0]["searchText"].string();
  check(search.find("tide") != string::npos && search.find("moon") != string::npos &&
            search.find("secretdata") == string::npos,
        "search covers titles and words, never image bytes");
  Json second = sampleChat();
  second.set("id", "55555555-5555-4555-8555-555555555555");
  second.set("title", "Second");
  second.set("updatedAt", "2027-02-01T00:00:00.000Z");  // past the rename just made
  check(askOk(*c, "chat:write", {second})["ok"].boolean(), "a second chat saves");
  listed = askOk(*c, "chat:list", {});
  check(listed["chats"].items().size() == 2 &&
            listed["chats"].items()[0]["id"].string() == "55555555-5555-4555-8555-555555555555",
        "the newest chat lists first");
  putFile(wpath("chats\\local\\chats\\66666666-6666-4666-8666-666666666666.json"), "{");
  putFile(wpath("chats\\local\\chats\\notes.txt"), "skip me");
  listed = askOk(*c, "chat:list", {});
  check(listed["chats"].items().size() == 2 && listed["unreadable"].items().size() == 1 &&
            listed["unreadable"].items()[0].string() == "66666666-6666-4666-8666-666666666666",
        "an unreadable file lists by id, a text file is skipped");
  bool tmpLeft = false;
  for (const os::Entry& e : os::list(wpath("chats\\local\\chats"))) {
    if (os::utf8(e.name).ends_with(".tmp")) tmpLeft = true;
  }
  check(!tmpLeft, "no temporary file is left behind");
  const wstring mdPath = wpath("chats\\export.md");
  const wstring picture = wpath("chats\\dropped.bin");
  os::writeFile(picture, string("\x89PNG\r\n\x1a\n", 8) + "rest");
  const Json taken = askOk(*c, "chat:picture", {Json(os::utf8(picture))});
  check(taken["ok"].boolean() && taken["type"].string() == "image/png" && taken["data"].string().starts_with("iVBOR"),
      "a dropped picture is known by its content, not by its name");
  os::writeFile(picture, "MZ no picture");
  check(askOk(*c, "chat:picture", {Json(os::utf8(picture))})["why"].string() == "type", "what is no picture is refused");
  check(askOk(*c, "chat:picture", {Json("Z:\\gone.png")})["why"].string() == "read", "a picture that is not there");
  Json exported = askOk(*c, "chat:export", {Json(os::utf8(mdPath)), Json("md"), Json(id)});
  check(exported["ok"].boolean() && exported["path"].string() == os::utf8(mdPath), "a chat exports to markdown");
  string mdText;
  check(os::readFile(mdPath, mdText) && mdText.rfind("# line one line two", 0) == 0,
        "the markdown export starts with the chat title");
  const wstring jsonPath = wpath("chats\\export.json");
  exported = askOk(*c, "chat:export", {Json(os::utf8(jsonPath)), Json("json"), Json(id)});
  check(exported["ok"].boolean(), "a chat exports to json");
  string jsonText;
  Json back;
  check(os::readFile(jsonPath, jsonText) && Json::parse(jsonText, back) &&
            back["id"].string() == id && back["title"].string() == "line one line two",
        "the json export loads back with the same id and title");
  Json badExport = askOk(*c, "chat:export", {Json(os::utf8(wpath("chats\\export.txt"))), Json("txt"), Json(id)});
  check(!badExport["ok"].boolean(), "an unknown export format is refused");
  badExport = askOk(*c, "chat:export", {Json(os::utf8(mdPath)), Json("json"), Json(id)});
  check(!badExport["ok"].boolean(), "a format that does not match the file name is refused");
  badExport = askOk(*c, "chat:export", {Json("export.md"), Json("md"), Json(id)});
  check(!badExport["ok"].boolean(), "a relative export path is refused");
  const wstring folderMd = wpath("chats\\folder.md");
  check(os::makeFolders(folderMd), "a folder named like an export");
  badExport = askOk(*c, "chat:export", {Json(os::utf8(folderMd)), Json("md"), Json(id)});
  check(!badExport["ok"].boolean() && os::isFolder(folderMd), "a folder is never overwritten by an export");
  badExport = askOk(*c, "chat:export",
                   {Json(os::utf8(mdPath)), Json("md"), Json("44444444-4444-4444-8444-444444444444")});
  check(!badExport["ok"].boolean() && badExport["error"].string() == "That chat is not on this PC.",
        "a missing chat cannot export");
  Json del = askOk(*c, "chat:delete", {Json("nope")});
  check(!del["ok"].boolean() && del["error"].string() == "That chat id is not valid.", "a hostile id cannot delete");
  del = askOk(*c, "chat:delete", {Json("44444444-4444-4444-8444-444444444444")});
  check(!del["ok"].boolean() && del["error"].string() == "That chat is not on this PC.",
        "a missing chat cannot delete");
  check(askOk(*c, "chat:delete", {Json(id)})["ok"].boolean(), "a chat deletes");
  check(!askOk(*c, "chat:read", {Json(id)})["ok"].boolean(), "a deleted chat stays deleted");

  // Saves run on other threads and may arrive in the wrong order.
  const auto titled = [&](const char* title) {
    Json chat = sampleChat();
    chat.set("title", title);
    return chat;
  };
  const auto title = [&] { return askOk(*c, "chat:read", {Json(id)})["chat"]["title"].string(); };
  askOk(*c, "chat:write", {titled("newer"), Json(5)});
  askOk(*c, "chat:write", {titled("older"), Json(4)});
  check(title() == "newer", "a save that comes too late does not overwrite newer words");
  bothApps();
  askOk(*c, "chat:write", {titled("newest"), Json(6)});
  check(title() == "newest", "the next save is written");
  askOk(*c, "chat:delete", {Json(id), Json(8)});
  askOk(*c, "chat:write", {titled("late"), Json(7)});
  check(!askOk(*c, "chat:read", {Json(id)})["ok"].boolean(), "a late save does not bring a deleted chat back");
  exported = askOk(*c, "chat:export", {Json(os::utf8(mdPath)), Json("md"), titled("Open chat")});
  string openText;
  check(exported["ok"].boolean() && os::readFile(mdPath, openText) && openText.starts_with("# Open chat"),
        "the open chat is exported as it stands on the screen");
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 2) return puts("library_test FOLDER"), 2;
  kTmp = os::fullPath(os::join(os::wide(argv[1]), L"library_test"));
  SetConsoleOutputCP(CP_UTF8);
  WSADATA wsa;
  check(WSAStartup(MAKEWORD(2, 2), &wsa) == 0, "winsock starts");
  os::removeTree(kTmp);
  rulesValidation();
  rulesRecipes();
  npuRules();
  libraryFiles();
  voiceServices();
  voiceState();
  chats();
  WSACleanup();
  printf("library_test: %d passed, %d failed\n", g_ok, g_bad);
  return g_bad;
}
