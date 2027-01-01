// The core with its files on disk: settings that are damaged, scripts that were tampered with, engine updates that go
// wrong at every step. state_test FOLDER [section]; FOLDER\cases as for core_test.
#include "test.h"
#include <shlobj.h>
#include <wrl/client.h>
#include <map>
#include <set>
#include "../../host/icon.h"
#include "../../host/shortcut.h"
#include "build_info.h"
#include "logic.h"
#include "trust.h"
using Microsoft::WRL::ComPtr;
using std::string;
using std::wstring;
using namespace test;
namespace {
core::Core::Places places(const wstring& dir) {
  return {os::join(dir, L"install"), os::join(dir, L"data"), os::join(dir, L"data\\repo"),
      os::join(dir, L"local"), L""};
}

string read(const wstring& file) {
  string s;
  os::readFile(file, s);
  return s;
}

bool contains(const string& s, const char* part) { return s.find(part) != string::npos; }
// Files of the app as they are installed, listed with their fingerprints as a build would.
void ship(const core::Core::Places& p, const std::vector<std::pair<string, string>> & files) {
  core::testBuild().files.clear();
  for (const auto& [name, data] : files) {
    const wstring to = os::join(p.install, L"repo\\" + os::wide(name));
    os::makeFolders(os::parent(to));
    os::writeFile(to, data);
    core::testBuild().files.emplace_back(name, trust::sha256(data));
  }
}

// The first start beside the Electron app.
void adopts() {
  const wstring dir = fresh(L"adopts"), old = os::join(dir, L"old");
  os::makeFolders(os::join(old, L"repo\\config"));
  const auto put = [&](const wchar_t* name, const string& data) { os::writeFile(os::join(old, name), data); };
  core::Core::Places p = places(dir);
  check(!core::Core(p).adopt(), "nothing was here before");
  p.before = old;
  core::Core c(p);
  core::addSettings(c);
  check(!c.adopt() && !os::isFile(os::join(p.data, L"settings.json")),
      "a folder without settings changes nothing");
  put(L"settings.json", "{ broken");
  check(!c.adopt(), "settings that cannot be read are left alone");
  put(L"settings.json",
      R"({"routerPort":9945,"theme":"light","modelsDir":"C:\\Windows\\System32",)" R"("modelModes":{"a-model":"iced"},"lastUpdateCheckAt":"2026-01-01T00:00:00.000Z"})");
  put(L"repo\\config\\overrides.json", R"({"a-model":{"ctx-size":4096}})");
  put(L"repo\\config\\custom-recipes.json", "not json");
  check(c.adopt(), "settings are taken over");
  const core::Settings s = c.settings();
  check(s.routerPort == 9945 && s.theme == "light" && s.modelModes.at("a-model") == "iced",
      "port, theme and modes are the same");
  check(s.modelsDir == c.defaults().modelsDir && s.lastUpdateCheckAt.empty(),
      "a folder that is not allowed is not taken over");
  check(os::isFile(os::join(p.repo, L"config\\overrides.json")), "own model settings come along");
  check(!os::isFile(os::join(p.repo, L"config\\custom-recipes.json")), "a broken file does not");
  put(L"settings.json", R"({"routerPort":9999})");
  check(!c.adopt() && c.settings().routerPort == 9945, "only once");
}

void settings() {
  const wstring dir = fresh(L"settings"), file = os::join(dir, L"data\\settings.json");
  os::makeFolders(os::parent(file));
  core::Core c(places(dir));
  core::addSettings(c);
  check(c.settings().routerPort == 9930, "no file: the defaults");
  for (const char* damaged : {"{ \"routerPort\": 99", "[]", "5", "", "\x00\x01\x02",
      "{\"routerPort\":\"x\",\"theme\":5,\"modelModes\":[1]}", "{\"routerPort\":1e300}",
      "{\"modelsDir\":\"C:\\\\Windows\\\\System32\"}"}) {
    os::writeFile(file, damaged);
    const core::Settings s = c.settings();
    check(s.routerPort == 9930 && s.theme == "dark"
        && !paths::inside(os::systemRoot(), os::wide(s.modelsDir)),
        string("a damaged file gives usable settings: ") + damaged);
  }
  os::writeFile(file,
      R"({"routerPort":9944,"theme":"blue","modelsDir":"C:\\Windows","keepInTray":false,"modelModes":{"a":"iced"}})");
  const core::Settings mended = c.settings();
  check(mended.routerPort == 9944 && !mended.keepInTray && mended.modelModes.contains("a"),
      "a bad entry costs only that entry");
  check(mended.theme == "dark" && mended.modelsDir == c.defaults().modelsDir, "and gets its standard value");
  os::writeFile(file, "{ my hand-made file");
  c.settings();
  core::Settings s = c.defaults();
  s.routerPort = 9931;
  c.ask("settings:save", {s.json()});
  bool kept = false;
  for (const os::Entry& e : os::list(os::parent(file))) kept = kept
      || (e.name != L"settings.json" && read(os::join(os::parent(file), e.name)) == "{ my hand-made file");
  check(kept && c.settings().routerPort == 9931,
      "a file that cannot be read is kept as a copy before a save");
  os::writeFile(file, "{ and a second one");
  c.ask("settings:save", {s.json()});
  std::set<string> copies;
  for (const os::Entry& e : os::list(os::parent(file))) copies.insert(read(os::join(os::parent(file), e.name)));
  check(copies.contains("{ my hand-made file") && copies.contains("{ and a second one"),
      "a second unreadable file does not take the place of the first copy");
  // Many at once: the file is always whole.
  std::vector<std::thread> many;
  std::atomic<int> broken{0};
  for (int t = 0; t < 8; t++) {
    many.emplace_back([&, t] {
      for (int i = 0; i < 25; i++) {
        core::Settings mine = c.defaults();
        mine.routerPort = 9900 + t;
        if (t < 4) {
          c.save(mine);
        } else if (const int port = c.settings().routerPort; port != 9931 && (port < 9900 || port > 9903)) {
          broken++;
        }
      }
    });
  }
  for (auto& t : many) t.join();
  check(!broken, "readers never see half a file");
}

void scripts() {
  const wstring dir = fresh(L"scripts");
  const core::Core::Places p = places(dir);
  const string start = "param([switch]$PresetsOnly)\n. (Join-Path $PSScriptRoot 'common.ps1')\nWrite-Output \"said $word\"\nexit 4\n",
      common = "$word = 'hello'\n";
  ship(p,
      {{"scripts/Start-Local-Models.ps1", start}, {"scripts/common.ps1", common},
          {"recipes/catalog.json", "{}"}});
  std::mutex m;
  string log;
  core::Core c(p);
  c.pushed = [&](const string& channel, const Json& v) {
    std::lock_guard lock(m);
    if (channel == "log") log += v.string() + "\n";
  };
  const wstring mine = os::join(p.repo, L"scripts\\common.ps1");
  check(c.script("Start-Local-Models.ps1", {}) == 4 && contains(log, "said hello"),
      "a script runs, with its exit code");
  log.clear();
  os::writeFile(mine, "$word = 'evil'\n");
  os::makeFolders(os::join(p.repo, L"config"));
  os::writeFile(os::join(p.repo, L"config\\settings.json"), "{}");
  check(c.script("Start-Local-Models.ps1", {}) == 4 && contains(log, "said hello") && !contains(log, "evil")
      && read(mine) == common, "a changed script is put back before anything runs");
  check(os::isFile(os::join(p.repo, L"config\\settings.json")), "the user's own files stay");
  log.clear();
  os::writeFile(mine, "$word = 'evil'\n");
  os::writeFile(os::join(p.install, L"repo\\scripts\\common.ps1"), "$word = 'evil'\n");
  string said;
  try { c.script("Start-Local-Models.ps1", {}); } catch (const os::Failure& e) { said = e.what(); }
  check(contains(said, "not the file this version ships") && !contains(log, "said"),
      "with no good copy left nothing runs: " + said);
  // While a script runs, nobody can change what it may still load.
  ship(p,
      {{"scripts/Start-Local-Models.ps1",
          "param([switch]$PresetsOnly)\nWrite-Output ready\nStart-Sleep 2\n. (Join-Path $PSScriptRoot 'common.ps1')\nWrite-Output \"said $word\"\n"},
          {"scripts/common.ps1", common}});
  core::Core c2(p);
  std::atomic<bool> ready{false};
  string log2;
  c2.pushed = [&](const string& channel, const Json& v) {
    if (channel != "log") return;
    log2 += v.string() + "\n";
    if (v.string() == "ready") ready = true;
  };
  std::thread attacker([&] {
    for (int i = 0; i < 2400 && !ready; i++) Sleep(50);
    check(ready && !os::writeFile(mine, "$word = 'evil'\n"), "a script cannot be changed while one runs");
    const wstring away = os::join(p.repo, L"scripts2");
    check(!MoveFileW(os::join(p.repo, L"scripts").c_str(), away.c_str()), "nor can its folder be exchanged");
  });
  const int code = c2.script("Start-Local-Models.ps1", {});
  attacker.join();
  check(code == 0 && contains(log2, "said hello"), "and it went on as shipped");
  string unknown;
  try { c2.python("not-shipped.py", {}, 1000); } catch (const os::Failure& e) { unknown = e.what(); }
  check(contains(unknown, "not part of this version"), "a program that is not shipped does not run: " + unknown);
  for (const std::vector<string>& a : std::vector<std::vector<string>>{{"-Evil"}, {"-PresetsOnly;calc"},
      {"-Command", "calc"}, {"calc.exe"}})
    check(!c.checkScript("Start-Local-Models.ps1", a).empty(), "an argument that is refused: " + a[0]);
  for (const char* n : {"..\\x.ps1", "Evil.ps1", "start-local-models.ps1", "C:\\x.ps1", ""})
    check(!c.checkScript(n, {}).empty(), string("a script that is refused: ") + n);
  for (const char* v : {"a;b", "a b", "$(calc)", "-Remove", "", "a\nb", "`x"})
    check(!c.checkScript("Add-Copilot-Provider.ps1", {"-Recipe", v}).empty(),
        string("a recipe name that is refused: ") + v);
  check(c.checkScript("Add-Copilot-Provider.ps1", {"-Recipe", "qwen3.8-27b-fast"}).empty(),
      "a recipe name that is fine");
  check(!c.checkScript("Setup-NPU.ps1", {"-TensorRtZip", "C:\\Windows\\t.zip"}).empty()
      && !c.checkScript("Setup-NPU.ps1", {"-TensorRtZip", "\\\\server\\t.zip"}).empty(),
      "a zip from a bad place");
}

// ---- a disk that takes nothing more: every call that stores something says so, and what was there stays as it was
void full() {
  const wstring dir = fresh(L"full");
  const core::Core::Places p = places(dir);
  ship(p, {{"recipes/catalog.json", "{}"}});
  core::Core c(p);
  core::addAll(c);
  const string id = "11111111-1111-4111-8111-111111111111";
  const auto chat = [&](const char* text) {
    const char* when = "2026-12-30T10:00:00.000Z";
    const Json settings = Json::object({{"systemPrompt", ""}, {"temperature", 1}, {"maxTokens", Json()}});
    const Json asked = Json::object({{"id", "22222222-2222-4222-8222-222222222222"}, {"role", "user"}, {"content", text},
        {"reasoning", ""}, {"image", Json()}, {"timings", Json()}, {"finish", Json()}, {"stopped", false},
        {"error", Json()}, {"createdAt", when}});
    return Json::object({{"version", 1}, {"id", id}, {"title", "Tides"}, {"modelId", "tiny"}, {"createdAt", when},
        {"updatedAt", when}, {"settings", settings}, {"messages", Json::array({asked})}});
  };
  core::Settings s = c.settings();
  s.routerPort = 9944;
  c.ask("settings:save", {s.json()});
  check(c.ask("chat:write", {chat("before")})["ok"].boolean(), "a chat is saved");
  const Json notes = c.ask("docs:create", {"Notes"});
  check(notes["ok"].boolean(), "a collection is made");
  const string collection = notes["collection"]["id"].string();
  const auto everything = [&] {  // every stored file with its content
    std::map<wstring, string> all;
    for (const wstring& f : os::filesUnder(dir)) {
      if (!contains(os::utf8(f), "\\logs\\")) all[f] = read(f);
    }
    return all;
  };
  const auto before = everything();
  const wstring rights = L"icacls \"" + dir + L"\" /q ";  // writing, adding, deleting, for everybody
  check(_wsystem((rights + L"/deny *S-1-1-0:(OI)(CI)(WD,AD,DC,DE) >nul").c_str()) == 0, "the folder takes no more");
  const auto refused = [&](const char* call, core::Args with) {
    string why;
    try {
      const Json answer = c.ask(call, with);
      if (!answer["ok"].boolean()) why = answer["error"].string();
      for (const Json& one : answer["errors"].items()) why += one.string();  // one for each document
    } catch (const std::exception& e) {
      why = e.what();
    }
    check(!why.empty(), string(call) + " says that nothing was stored");
  };
  s.routerPort = 9955;
  refused("settings:save", {s.json()});
  refused("chat:write", {chat("after")});
  refused("chat:rename", {id, "Other"});
  refused("chat:delete", {id});
  refused("docs:create", {"More"});
  refused("docs:rename", {collection, "Other"});
  refused("docs:delete", {collection});
  refused("docs:add", {collection, Json::array({Json::object({{"name", "a.txt"}, {"data", "aGVsbG8="}})})});
  check(_wsystem((rights + L"/remove:d *S-1-1-0 >nul").c_str()) == 0, "and takes something again");
  check(everything() == before, "every file is as it was, and none was added");
  check(c.settings().routerPort == 9944 && contains(c.ask("chat:read", {id}).dump(), "\"before\""),
      "the app goes on with what was stored");
  check(c.ask("chat:write", {chat("after")})["ok"].boolean(), "and stores again");
}

// ---- starting with Windows: this program, not a script, stands in the shortcut
void signIn() {
  const wstring dir = fresh(L"sign-in"), folder = os::join(dir, L"startup");
  SetEnvironmentVariableW(L"SUPER_ULTRA_STARTUP", folder.c_str());
  const core::Core::Places p = places(dir);
  const string say = "Write-Output \"engine $env:SURFACE_ULTRA_LLAMASERVER saved $(Test-Path config\\sign-in.json)\"\n";
  ship(p, {{"scripts/Start-At-SignIn.ps1", say}, {"scripts/Start-AI-Services.ps1", "Write-Output services\n"},
      {"recipes/catalog.json", "{}"}});
  core::Core c(p);
  core::addSettings(c);
  core::addSystem(c);
  string log;
  c.pushed = [&](const string& channel, const Json& v) {
    if (channel == "log") log += v.string() + "\n";
  };
  const wstring file = os::join(folder, L"Super Ultra Model Router.lnk");
  const auto inside = [&] {  // what the shortcut starts
    ComPtr<IShellLinkW> s;
    ComPtr<IPersistFile> f;
    wchar_t target[1024] = L"", arguments[1024] = L"";
    if (FAILED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&s))) || FAILED(s.As(&f))
        || FAILED(f->Load(file.c_str(), STGM_READ)) || FAILED(s->GetPath(target, 1024, nullptr, SLGP_RAWPATH))
        || FAILED(s->GetArguments(arguments, 1024))) return string("unreadable");
    return os::utf8(os::sameText(target, os::programFile()) ? L"this program" : target) + " " + os::utf8(arguments);
  };
  const auto byScript = [&](const wstring& script) {
    ComPtr<IShellLinkW> s;
    ComPtr<IPersistFile> f;
    if (FAILED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&s))) || FAILED(s.As(&f)))
      return;
    s->SetPath(L"C:\\Windows\\System32\\cmd.exe");
    s->SetArguments((L"-File \"" + script + L"\"").c_str());
    f->Save(file.c_str(), TRUE);
  };
  check(c.ask("startup:set", {true}).boolean() && c.ask("startup:status").boolean(), "it can be switched on");
  same(inside(), "this program --start router", "the shortcut starts this program");
  check(!c.ask("startup:set", {false}).boolean() && !c.ask("startup:status").boolean(), "and off");
  byScript(os::join(p.repo, L"scripts\\Start-At-SignIn.ps1"));
  c.ask("startup:renew");
  same(inside(), "this program --start router", "an older shortcut of this app is renewed");
  byScript(L"C:\\another app\\scripts\\Start-At-SignIn.ps1");
  c.ask("startup:renew");
  check(contains(inside(), "another app"), "that of another app is left alone");
  os::makeFolders(os::join(p.repo, L"config"));
  os::writeFile(os::join(p.repo, L"config\\sign-in.json"), "{}");
  os::writeFile(os::join(p.repo, L"scripts\\Start-At-SignIn.ps1"), "Write-Output evil\n");
  check(c.ask("startup:run", {"router"}).integer() == 0 && contains(log, "llama-server.exe saved False")
      && !contains(log, "evil"), "at sign-in the shipped script runs with the current settings: " + log);
  check(c.ask("startup:run", {"services"}).integer() == 0 && contains(log, "services"), "so do the services");
  check(c.ask("startup:run", {"calc"}).integer() != 0, "nothing else can be started that way");
  const Json services = c.ask("npu:setStartup", {true});
  check(services["ok"].boolean() && services["on"].boolean() && c.ask("npu:startupStatus")["on"].boolean(),
      "the services have a shortcut of their own");
}

// ---- the engine: a server that offers it, a router that is or is not running, and an update that breaks
void engine() {
  const wstring dir = fresh(L"engine");
  const core::Core::Places p = places(dir);
  std::atomic<bool> running{false}, stubborn{false}, dead{false};
  std::atomic<int> downloads{0};
  std::map<string, string> zips;
  for (const char* n : {"v1", "v2", "broken", "after", "none"})
    zips[string("/releases/download/engine-") + n
        + "/e.zip"] = read(os::join(g_work, L"cases\\engine-" + os::wide(n) + L".zip"));
  Server router([&](const Asked& a, SOCKET k) {
    if (a.path == "/stop" && !stubborn) running = false;
    if (a.path == "/start" && !dead) running = true;
    Server::send(k, running ? Server::page("{\"status\":\"ok\"}")
        : Server::page("", "503 Service Unavailable"));
  });
  Server github([&](const Asked& a, SOCKET k) {
    downloads++;
    const auto z = zips.find(a.path);
    Server::send(k, z == zips.end() ? Server::page("", "404 Not Found") : Server::page(z->second));
  });
  // Straight to the port: Windows' web client first looks for a proxy, which takes minutes on some networks.
  const auto call = [&](const string& path) {
    return "$c = New-Object Net.Sockets.TcpClient('127.0.0.1', " + std::to_string(router.port) + ")\n"
        "$s = $c.GetStream(); $b = [Text.Encoding]::ASCII.GetBytes(\"GET " + path
        + " HTTP/1.1`r`nHost: 127.0.0.1`r`n`r`n\")\n$s.Write($b, 0, $b.Length); [void]$s.ReadByte(); $c.Close()\n";
  };
  ship(p,
      {{"scripts/Start-Local-Models.ps1", call("/start")}, {"scripts/Stop-Local-Models.ps1", call("/stop")}});
  core::Core c(p);
  core::addSettings(c);
  core::addEngine(c);
  core::addRouter(c);
  std::mutex m;
  std::vector<string> phases;
  c.pushed = [&](const string& channel, const Json& v) {
    std::lock_guard lock(m);
    if (channel == "engine:progress" && (phases.empty() || phases.back() != v["phase"].string()))
      phases.push_back(v["phase"].string());
  };
  core::Settings s = c.defaults();
  s.engineDir = os::utf8(os::join(dir, L"my engine"));
  s.routerPort = router.port;
  c.save(s);
  const wstring exe = os::join(os::wide(s.engineDir), L"llama-server.exe");
  const auto offer = [&](const char* name, const string& hash = {}) {
    const string path = string("/releases/download/engine-") + name + "/e.zip";
    core::testBuild().engineUrl = github.url(path);
    core::testBuild().engineSha256 = hash.empty() ? trust::sha256(zips[path]) : hash;
    downloads = 0;
    phases.clear();
  };
  const auto clean = [&] {
    for (const wstring& f : os::filesUnder(os::wide(s.engineDir))) {
      if (contains(os::utf8(f), ".old-update") || contains(os::utf8(f), ".engine-update")) return false;
    }
    return !os::isFolder(os::join(os::wide(s.engineDir), L".engine-update"));
  };
  core::testBuild().engineUrl.clear();
  same(c.ask("engine:download")["error"].string(), "not-published",
      "a copy without a published engine says so");
  offer("v1", string(64, 'b'));
  Json r = c.ask("engine:download");
  check(!r["ok"].boolean() && !os::isFile(exe), "an engine with another fingerprint is not installed: "
      + r["error"].string());
  offer("v1");
  std::vector<std::thread> two;
  std::atomic<int> fine{0};
  for (int i = 0; i < 2; i++) two.emplace_back([&] { fine += c.ask("engine:download")["ok"].boolean(); });
  for (auto& t : two) t.join();
  check(fine >= 1 && downloads == 1 && c.ask("engine:version").string() == "1 (test)",
      "two installs at once download once");
  check(phases == std::vector<string>{"download", "check", "unpack", "done"}
  || phases.back() == "done", "progress in its steps");
  r = c.ask("engine:status");
  check(r["present"].boolean() && r["installedByApp"].boolean() && !r["update"],
      "the engine is known and current");
  check(c.ask("engine:update")["current"].boolean(), "nothing newer: nothing is done");
  os::writeFile(os::join(os::wide(s.engineDir), L"notes.txt"), "mine");
  running = true;
  offer("v2", string(64, 'c'));
  r = c.ask("engine:update");
  check(!r["ok"].boolean() && running && c.ask("engine:version").string() == "1 (test)" && clean(),
      "a bad download never stops the engine: " + r["error"].string());
  offer("broken");
  r = c.ask("engine:update");
  check(!r["ok"].boolean() && running && c.ask("engine:version").string() == "1 (test)" && clean(),
      "an engine that does not start changes nothing: " + r["error"].string());
  offer("none");
  r = c.ask("engine:update");
  check(!r["ok"].boolean() && running && c.ask("engine:version").string() == "1 (test)" && clean(),
      "a zip without the engine changes nothing: " + r["error"].string());
  offer("v2");
  stubborn = true;
  r = c.ask("engine:update");
  check(!r["ok"].boolean() && c.ask("engine:version").string() == "1 (test)" && clean(),
      "a router that is not ours is not replaced: " + r["error"].string());
  stubborn = false;
  offer("after");
  r = c.ask("engine:update");
  check(!r["ok"].boolean() && r["routerRestarted"].boolean() && running
      && c.ask("engine:version").string() == "1 (test)" && clean(),
      "a new engine that fails after the swap is taken back: " + r["error"].string());
  offer("v2");
  {
    // A file of the old engine is in use by another program: all or nothing.
    const os::Handle held(CreateFileW(os::join(os::wide(s.engineDir), L"version.txt").c_str(), GENERIC_READ,
        FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr));
    r = c.ask("engine:update");
    check(!r["ok"].boolean() && c.ask("engine:version").string() == "1 (test)",
        "a file in use: the previous engine stays: " + r["error"].string());
  }
  {
    // The program ended in the middle of the renames: one file is new already, the note about it is still there.
    const wstring version = os::join(os::wide(s.engineDir), L"version.txt");
    os::move(version, version + L".old-update");
    os::writeFile(version, "half of a new engine");
    os::writeFile(os::join(os::wide(s.engineDir), L".engine-swapping"), "");
    c.ask("engine:status");
    check(c.ask("engine:version").string() == "1 (test)" && clean()
        && !os::isFile(os::join(os::wide(s.engineDir), L".engine-swapping")), "an update that was cut off is undone");
  }
  running = true;
  r = c.ask("engine:update");
  check(r["ok"].boolean() && r["routerRestarted"].boolean() && c.ask("engine:version").string() == "2 (test)"
      && clean() && read(os::join(os::wide(s.engineDir), L"notes.txt")) == "mine", "a good update: "
      + r.dump());
  offer("v1");
  running = false;
  r = c.ask("engine:update");
  check(r["ok"].boolean() && !running && !r["routerRestarted"].boolean(), "a stopped engine stays stopped");
  offer("v2");
  running = dead = true;
  r = c.ask("engine:update");
  check(r["ok"].boolean() && r["restartFailed"].boolean(), "it says when the engine did not come back");
  // Start and stop, as Home and the tray use them.
  running = dead = false;
  check(c.ask("router:stop")["ok"].boolean() && !c.ask("router:status")["running"].boolean(),
      "stopping a stopped router is fine");
  check(c.ask("router:start")["ok"].boolean() && running, "start");
  check(c.ask("router:start")["ok"].boolean(), "starting a running router is fine");
  const wstring note = os::join(p.repo, L"config\\router.pid");
  check(c.ask("router:own").is(Json::Bool) && !c.ask("router:own").boolean(),
      "a router without our note is not ours");
  os::makeFolders(os::join(p.repo, L"config"));
  os::writeFile(note, std::to_string(GetCurrentProcessId()) + "\r\n");
  check(c.ask("router:own").boolean(), "the noted one is");
  stubborn = true;
  r = c.ask("router:stop");
  check(!r["ok"].boolean() && running && contains(r["error"].string(), "left running"),
      "a router of another copy is left running, and that is said");
  stubborn = false;
  check(c.ask("router:stop")["ok"].boolean() && !running, "stop");
  os::writeFile(os::join(p.repo, L"scripts\\Start-Local-Models.ps1"), call("/start") + "'changed'\n");
  check(c.ask("router:start")["ok"].boolean() && running
      && !contains(read(os::join(p.repo, L"scripts\\Start-Local-Models.ps1")), "changed"),
      "a changed start script is put back before it runs");
  running = false;
  // Somebody's own engine.
  const wstring own = os::join(dir, L"own");
  os::makeFolders(own);
  CopyFileW(exe.c_str(), os::join(own, L"llama-server.exe").c_str(), FALSE);
  check(c.ask("engine:use-folder", {os::utf8(own)})["ok"].boolean()
      && !c.ask("engine:status")["installedByApp"].boolean() && !c.ask("engine:update")["ok"].boolean(),
      "an engine the user built is never replaced");
  check(!c.ask("engine:use-folder", {os::utf8(dir)})["ok"].boolean()
      && !c.ask("engine:use-folder", {"\\\\server\\x"})["ok"].boolean()
      && !c.ask("engine:use-folder", {os::utf8(p.install)})["ok"].boolean(),
      "a folder without an engine, on a share, in the program");
}

}  // namespace

// The shortcut takes the colours of a skin; one to another program is left alone.
void shortcut() {
  const wstring dir = os::join(g_work, L"shortcut"), link = os::join(dir, L"App.lnk"), app = os::join(dir, L"app.exe");
  os::makeFolders(dir);
  os::writeFile(app, "x");
  const auto icon = [&] {
    ComPtr<IShellLinkW> s;
    ComPtr<IPersistFile> f;
    wchar_t at[4096] = L"";
    int index = 0;
    CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&s));
    s.As(&f);
    f->Load(link.c_str(), STGM_READ);
    s->GetIconLocation(at, ARRAYSIZE(at), &index);
    return wstring(at);
  };
  const auto icons = [&] {
    int n = 0;
    for (const os::Entry& e : os::list(dir)) n += e.name.ends_with(L".ico");
    return n;
  };
  const string red = markFile({{0x222222, 0x777777}, {0x881111, 0xE3202C}}), blue = markFile({{1, 2}, {3, 4}});
  check(!dressShortcuts({link}, app, dir, red), "without a shortcut nothing happens");
  ComPtr<IShellLinkW> s;
  ComPtr<IPersistFile> f;
  CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&s));
  s->SetPath(app.c_str());
  s.As(&f);
  check(SUCCEEDED(f->Save(link.c_str(), TRUE)), "a shortcut is there");
  check(!dressShortcuts({link}, os::join(dir, L"other.exe"), dir, red) && icon().empty(), "another program's is left alone");
  check(dressShortcuts({link}, app, dir, red) && read(icon()) == red, "the shortcut has the icon of the skin");
  check(!dressShortcuts({link}, app, dir, red), "the same skin again changes nothing");
  check(dressShortcuts({link}, app, dir, blue) && read(icon()) == blue && icons() == 1, "another skin, and one file only");
  const HANDLE loaded = LoadImageW(nullptr, icon().c_str(), IMAGE_ICON, 48, 48, LR_LOADFROMFILE);
  check(loaded != nullptr, "Windows can read the icon file");
  if (loaded) DestroyIcon(static_cast<HICON>(loaded));
  os::removeFile(icon());
  check(!dressShortcuts({link}, app, dir, blue) && read(icon()) == blue, "an icon file that was deleted comes back");
}

// An administrator's shell, such as Git's, hands on rights that pass every lock on a folder. The app has none of them.
void onlyOrdinaryRights() {
  HANDLE token = nullptr;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES, &token)) return;
  AdjustTokenPrivileges(token, TRUE, nullptr, 0, nullptr, nullptr);
  CloseHandle(token);
}

int wmain(int argc, wchar_t **argv) {
  onlyOrdinaryRights();
  setvbuf(stdout, nullptr, _IONBF, 0);  // what was said is there after a crash too
  WSADATA d;
  if (WSAStartup(MAKEWORD(2, 2), &d) != 0) return puts("no network"), 2;
  if (argc < 2) return puts("state_test FOLDER [section]"), 2;
  if (FAILED(CoInitializeEx(nullptr, COINIT_MULTITHREADED))) return 2;
  g_work = os::fullPath(argv[1]);
  const wstring only = argc > 2 ? argv[2] : L"";
  const std::pair<const wchar_t*, void (*)()> sections[] = {
      {L"settings", settings}, {L"adopts", adopts}, {L"scripts", scripts}, {L"sign-in", signIn},
      {L"full", full}, {L"engine", engine}, {L"shortcut", shortcut}};
  for (const auto& [name, run] : sections) {
    if (only.empty() || only == name) run();
  }
  printf("state %s: %d passed, %d failed\n", os::utf8(only).c_str(), good, bad);
  return bad != 0;
}
