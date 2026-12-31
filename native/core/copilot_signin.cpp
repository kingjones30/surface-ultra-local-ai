// Build with Copilot's sign-in: Copilot's program asks GitHub for a code, the user approves it there, and what it then
// writes into a folder of its own is moved into the app's encrypted file at once.
#include <mutex>
#include <thread>

#include "contain.h"
#include "core.h"
#include "copilot_signin_rules.h"
#include "logic.h"

using std::string;
using std::wstring;
namespace rules = copilot_signin_rules;

namespace core {

namespace {

constexpr int kCodeWaitMs = 30000;          // GitHub's device codes last 15 minutes.
constexpr int kLoginWaitMs = 15 * 60 * 1000;  // the whole sign-in

struct Login {
  std::mutex m;
  unsigned long long gen = 0;  // a new sign-in retires the old one's result
  bool active = false, codeReady = false, done = false, cancelled = false, started = false, ok = false;
  string code, url, error, login;
  os::Cancel stop;
  wstring home;
  std::vector<string> tail;
};

// A folder for one sign-in, which goes with it: in the user's temp folder, or the app's own when that cannot be used.
wstring makePrivateHome(const wstring& dataDir) {
  const wstring leaf = L"super-ultra-signin-" + os::wide(os::newId());
  wchar_t dir[MAX_PATH]{};
  const DWORD len = GetTempPathW(MAX_PATH, dir);
  if (len > 0 && len < MAX_PATH) {
    const wstring home = wstring(dir, len) + leaf;
    if (CreateDirectoryW(home.c_str(), nullptr)) return home;
  }
  const wstring fallback = os::join(dataDir, leaf);
  if (CreateDirectoryW(fallback.c_str(), nullptr)) return fallback;
  return L"";
}

void detect(Login& st, const string& line) {
  const rules::Prompt seen = rules::loginPrompt(line);
  if (seen.hasUrl && st.url.empty()) st.url = seen.url;
  if (seen.hasCode && st.code.empty()) {
    st.code = seen.code;
    if (st.url.empty()) st.url = rules::kDevicePage;
    st.codeReady = true;
  }
}

void runSignIn(const wstring& exe, const wstring& home, const wstring& dataDir, unsigned long long gen,
               const std::shared_ptr<Login>& st, const std::function<void(const string&)>& log) {
  process::Options options;
  {
    std::lock_guard lock(st->m);
    options.cancel = st->stop;  // shares the flag: cancelling the sign-in stops this child
  }
  options.set[L"COPILOT_HOME"] = home;
  options.line = [&](std::string_view raw) {
    // Token-shaped text never reaches the log or the page.
    const string line = rules::redactTokens(app::trim(string(raw)));
    if (line.empty()) return;
    std::lock_guard lock(st->m);
    if (st->gen != gen) return;
    st->tail.push_back(line);
    if (st->tail.size() > 8) st->tail.erase(st->tail.begin());
    detect(*st, line);
  };
  // Held open, so that what was checked is what starts.
  const os::Handle held(CreateFileW(exe.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, 0, nullptr));
  process::Result r;
  if (string why; !held) r.error = os::errorText(GetLastError());
  else if (contain::signedByGitHub(exe, why)) r = process::run({exe, L"login", L"--device-code"}, kLoginWaitMs,
      options);
  else r.error = why;
  string error, login;
  bool ok = false, cancelled = false;
  {
    std::lock_guard lock(st->m);
    if (st->gen != gen) {
      os::removeTree(home);  // retired: only its own folder goes
      return;
    }
    cancelled = st->cancelled;
    st->started = r.started;
    if (!r.started) {
      error = "Could not run GitHub Copilot CLI: " + r.error;
    } else if (cancelled) {
      error = "Sign-in stopped.";
    } else if (r.code != 0) {
      error = rules::loginFailure(st->tail);
    }
  }
  if (error.empty()) {
    string raw;
    os::readFile(home + L"\\config.json", raw, 1 << 20);
    const rules::FoundSignIn found = rules::loginFromCopilotConfig(raw);
    if (!found.ok) {
      error = rules::kSignInAgain;
    } else if (!rules::saveSignIn(dataDir, found.token, found.login)) {
      error = "Windows could not encrypt the sign-in for this user, so it was not saved.";
    } else {
      ok = true;
      login = found.login;
      // The login name is no secret: the page and the Logs may show it. The token never leaves the store.
      log("Build with Copilot: signed in to GitHub as " + login);
    }
  }
  os::removeTree(home);
  std::lock_guard lock(st->m);
  if (st->gen != gen) return;
  st->ok = ok;
  st->error = error;
  st->login = login;
  st->cancelled = cancelled && !ok;
  st->done = true;
}

}  // namespace

void addCopilotSignIn(Core& c) {
  const auto st = std::make_shared<Login>();

  c.on("build:signin-status", [&c, st](const Args&) {
    const rules::SignIn saved = rules::loadSignIn(c.places.data);
    if (saved.ok) return Json::object({{"signedIn", true}, {"login", saved.login}});
    std::lock_guard lock(st->m);
    if (st->active && st->codeReady && !st->done)
      return Json::object({{"signedIn", false}, {"login", ""},
          {"waiting", Json::object({{"code", st->code}, {"url", st->url}})}});
  if (st->active && !st->done) return Json::object({{"signedIn", false}, {"login", ""}, {"waiting", Json()}});
  return Json::object({{"signedIn", !app::trim(os::utf8(os::env(L"COPILOT_GITHUB_TOKEN"))).empty()}, {"login", ""},
      {"fromEnvironment", true}});
  });

  c.on("build:signin-start", [&c, st](const Args&) {
    unsigned long long gen = 0;
    {
      std::lock_guard lock(st->m);
      st->stop.now();  // a waiting sign-in ends
      st->gen++;
      gen = st->gen;
      st->active = true;
      st->codeReady = st->done = st->cancelled = st->started = st->ok = false;
      st->code.clear();
      st->url.clear();
      st->error.clear();
      st->login.clear();
      st->tail.clear();
      st->stop = os::Cancel();
      st->home.clear();
    }
    const wstring home = makePrivateHome(c.places.data);
    if (home.empty() || !os::writeFile(home + L"\\settings.json", rules::kSettings)) {
      if (!home.empty()) os::removeTree(home);
      std::lock_guard lock(st->m);
      if (st->gen == gen) st->active = false;
      return Json::object({{"ok", false}, {"error", "Could not prepare the sign-in: " + os::errorText()}});
    }
    // COPILOT_HOME drops out with the folder: no inherited token stands in for a sign-in.
    const wstring exe = rules::copilotCliFrom(os::env(L"LOCALAPPDATA"), os::env(L"PATH"), os::isFile);
    if (exe.empty()) {
      os::removeTree(home);
      std::lock_guard lock(st->m);
      if (st->gen == gen) st->active = false;
      return Json::object(
          {{"ok", false},
           {"error", "GitHub Copilot CLI was not found. Install it from Essentials, then sign in again."}});
    }
    {
      std::lock_guard lock(st->m);
      st->home = home;
    }
    const wstring dataDir = c.places.data;
    std::thread([exe, home, dataDir, gen, st, log = std::function<void(const string&)>([&c](const string& line) {
                                 c.log(line);
                               })] { runSignIn(exe, home, dataDir, gen, st, log); })
        .detach();
    for (const double start = os::nowMs(); os::nowMs() - start < kCodeWaitMs;) {
      {
        std::lock_guard lock(st->m);
        if (st->gen != gen)
          return Json::object({{"ok", false}, {"error", "Sign-in stopped."}});
        if (st->codeReady) return Json::object({{"ok", true}, {"code", st->code}, {"url", st->url}});
        if (st->done) {
          if (st->ok) return Json::object({{"ok", true}, {"login", st->login}});
          Json out = Json::object({{"ok", false}, {"error", st->error}});
          if (st->cancelled) out.set("cancelled", true);
          return out;
        }
      }
      Sleep(50);
    }
    {
      std::lock_guard lock(st->m);
      if (st->gen == gen && !st->codeReady && !st->done) {
        st->stop.now();
        st->cancelled = true;
      }
    }
    return Json::object({{"ok", false},
        {"error",
            "GitHub did not give a sign-in code within 30 seconds. Check the internet connection, then try again."}});
  });

  c.on("build:signin-wait", [st](const Args&) {
    {
      std::lock_guard lock(st->m);
      if (!st->active)
        return Json::object(
            {{"ok", false}, {"error", "No sign-in is running. Press Sign in with GitHub."}});
    }
    for (;;) {
      {
        std::lock_guard lock(st->m);
        if (st->done) {
          if (st->ok) return Json::object({{"ok", true}, {"login", st->login}});
          Json out = Json::object({{"ok", false}, {"error", st->error}});
          if (st->cancelled) out.set("cancelled", true);
          return out;
        }
      }
      Sleep(100);
    }
  });

  c.on("build:signin-cancel", [st](const Args&) {
    std::lock_guard lock(st->m);
    if (st->active) {
      st->cancelled = true;
      st->stop.now();
    }
    return Json::object({{"ok", true}});
  });

  c.on("build:signin-clear", [&c](const Args&) {
    rules::clearSignIn(c.places.data);
    return Json::object({{"ok", true}});
  });
}

}  // namespace core
