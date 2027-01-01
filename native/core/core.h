// Everything the app can do, without a window. A page asks with a name and arguments ("models:download", id) and gets
// JSON back. Each call runs on a background thread, checks its own arguments, and either answers or says in words why
// not. One door for all actions: they can be listed, tested without a window and compared with the Electron edition.
#pragma once
#include <functional>
#include <map>
#include <mutex>
#include <string>
#include <string_view>
#include <vector>

#include "json.h"
#include "os.h"
#include "paths.h"
#include "programs.h"

namespace core {

using Args = std::vector<Json>;
using Lines = std::function<void(std::string_view)>;

// What was fixed when this copy of the app was built. It is compiled in, so it is covered by the program's signature.
struct Build {
  std::string version, repoUrl, engineUrl, engineSha256;
  bool privateEdition = false;  // one person's copy: never updated from the public releases
  bool beta = false;            // "2.0.0-beta.1": it says so, and its updates come from the beta's own release
  // The files under repo\ and their SHA-256. A script that does not match is put back before it runs, or refused.
  std::vector<std::pair<std::string, std::string>> files;
};
const Build& build();

struct Settings {
  std::string modelsDir, engineDir;
  int routerPort = 9930;
  std::string theme = "dark", updateChannel = "stable", lastUpdateCheckAt;  // empty: never
  bool copilotConnected = false, keepInTray = true;
  std::map<std::string, bool> extra;              // the switches of this edition (edition.h), always all of them
  std::map<std::string, std::string> modelModes;  // swap, always, iced; a model without an entry is in swap mode
  Json json() const;
};

class Core {
 public:
  struct Places {
    std::wstring install, data, repo;  // the program; the user's data; the working copy of scripts and recipes
    std::wstring local;                // data that is large or belongs to this PC: documents, benchmark runs
    std::wstring before;               // the data folder of the Electron app; empty: none
  };
  explicit Core(Places places);

  // ---- calls
  using Handler = std::function<Json(const Args&)>;
  using Reply = std::function<void(const Json& value, const std::string& error)>;
  void on(const std::string& name, Handler handler);
  bool knows(const std::string& name) const { return handlers_.count(name) != 0; }
  std::vector<std::string> names() const;
  Json ask(const std::string& name, const Args& args = {}) const;             // here and now; throws os::Failure
  void call(const std::string& name, Args args, Reply reply = {}) const;      // in the background; replies through post
  std::function<void(os::Task)> post = [](os::Task t) { t(); };                // the window's thread
  std::function<void(const std::string& channel, const Json& value)> pushed;  // news for the pages, through post
  void push(const std::string& channel, Json value) const;
  void log(std::string_view line) const;                                      // secrets are removed

  // ---- shared state
  const Places places;
  process::Tracked tracked;
  paths::Limits limits() const { return {{places.install}}; }
  Settings settings() const;
  Settings defaults() const;
  void save(const Settings& s);                                               // throws when it cannot be written
  bool adopt();  // first start: takes over what the Electron app knows
  std::string check(const Json& input, Settings& out) const;                  // empty: valid
  Json catalog() const;                                                       // the newest valid one on this PC
  Json recipe(const std::string& id) const;                                   // Null: unknown
  std::string router(const std::string& path = {}) const;                     // http://127.0.0.1:port + path
  Json localJson(const std::string& path, int timeoutMs = 5000) const;        // GET from the router; Null: no answer
  std::string routerLog() const;                                              // the end of its log
  struct Services {
    std::wstring dir, tensorRt, python;
    int port = 9940;
  };
  Services services() const;

  // ---- scripts
  void prepareRepo();                                                         // brings the working copy up to date
  // Runs one of the app's scripts with only the arguments it documents. Returns its exit code.
  int script(const std::string& name, const std::vector<std::string>& args, const Lines& line = {},
      const std::function<bool()>& stop = {});  // stop: see process::Options
  std::string checkScript(const std::string& name, const std::vector<std::string>& args);  // empty: allowed
  std::map<std::wstring, std::wstring> scriptVariables() const;
  // Runs one of the app's Python programs with the Python of this PC. Its output and errors come together, unless the
  // options say raw. A secret goes in as options.input: every program can read the arguments of another one.
  process::Result python(const std::string& name, const std::vector<std::wstring>& args, int timeoutMs,
      process::Options options = {});

 private:
  std::map<std::string, Handler> handlers_;
  mutable std::recursive_mutex settingsLock_;
  mutable bool settingsUnreadable_ = false;
  std::mutex repoLock_;
  bool repoReady_ = false;
  bool restore(const std::string& file, const std::string& hash);
  std::vector<os::Handle> vouched(const std::string& script);
  std::mutex pythonLock_;
  std::vector<std::wstring> python_;                                          // how to start it; empty: not found yet
};

// Fails the call with a message for the user.
[[noreturn]] void fail(const std::string& message);
// Arguments, checked where they are used.
const Json& arg(const Args& args, size_t i);
std::string text(const Args& args, size_t i, const char* problem);            // fails when it is missing or empty

// The features. Each file adds its own calls.
void addSettings(Core& c);
void addCatalog(Core& c);
void addEngine(Core& c);
void addModels(Core& c);
void addRouter(Core& c);
void addSystem(Core& c);
void addUpdates(Core& c);
void addChats(Core& c);
void addLibrary(Core& c);
void addVoice(Core& c);
void addCopilotCenter(Core& c);
void addCopilotSignIn(Core& c);
void addDashboard(Core& c);
void addHermes(Core& c);
void addRouting(Core& c);
void addDocs(Core& c);
void addBench(Core& c);
void addMonitor(Core& c);
void addDoctor(Core& c);
void addBuild(Core& c);
void addAll(Core& c);

}  // namespace core
