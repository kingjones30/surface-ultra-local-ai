// Model files (download, pause, delete) and the settings of one model (config\overrides.json, as the scripts read it).
#include <algorithm>
#include <cmath>
#include <mutex>
#include <set>

#include "core.h"
#include "download.h"
#include "logic.h"
#include "loopback.h"
#include "net.h"

using std::string;
using std::wstring;

namespace core {

namespace {

// ---- downloads

// One download per file name. Two recipes that share a file (a fast and a thinking edition) wait for the same one.
class Downloads {
 public:
  struct Active {
    os::Cancel stop;
    std::atomic<bool> cancelled = false;
    std::set<string> recipes;
  };
  std::mutex m;
  std::map<string, std::shared_ptr<Active>> files;
  std::set<string> recipes;
};

wstring fileOf(const Settings& s, const Json& file) {
  return os::join(os::wide(s.modelsDir), os::wide(file["saveAs"].string()));
}

string fetch(Core& c, Downloads& d, const string& recipe, const Json& file) {
  const string name = file["saveAs"].string();
  const auto tell = [&](const download::Progress& p) {
    const double left = p.total - p.received;
    Json n = Json::object({{"saveAs", name}, {"received", p.received}, {"total", p.total}, {"state", p.state}});
    n.set("pct", p.total > 0 ? p.received / p.total * 100 : 0);
    n.set("bytesPerSec", std::floor(p.bytesPerSecond + .5));
    n.set("etaSec", p.bytesPerSecond > 0 && left > 0 ? Json(std::ceil(left / p.bytesPerSecond)) : Json());
    std::lock_guard lock(d.m);
    for (const string& r : d.files[name]->recipes) {
      n.set("recipeId", r);
      c.push("download-progress", n);
    }
  };

  std::shared_ptr<Downloads::Active> active, other;
  for (;;) {
    {
      std::lock_guard lock(d.m);
      if (other && other->stop.wanted()) return other->cancelled ? "cancelled" : "paused";
      auto& slot = d.files[name];
      if (!slot) {
        slot = active = std::make_shared<Downloads::Active>();
        active->recipes.insert(recipe);
        break;
      }
      slot->recipes.insert(recipe);
      other = slot;
    }
    // Another recipe is fetching this file. When it is done the file is there, and the check below finds it.
    Sleep(250);
  }

  download::Job job;
  string path;
  for (const char ch : file["path"].string()) path += ch == '/' ? "/" : net::encode(string(1, ch));
  job.url = "https://huggingface.co/" + file["repo"].string() + "/resolve/main/" + path;
  job.sha256 = file["sha256"].string();
  job.size = file["size"].number();
  job.name = name;
  job.path = fileOf(c.settings(), file);
  job.tell = tell;
  job.stop = active->stop;
  string error;
  const download::End end = download::run(job, error);
  if (end == download::End::stopped) {
    error = active->cancelled ? "cancelled" : "paused";
    const double have = static_cast<double>(std::max(0ll, os::fileSize(job.path + L".part")));
    tell({error.c_str(), have, job.size, 0});
  }
  std::lock_guard lock(d.m);
  d.files.erase(name);
  return end == download::End::done ? string() : error;
}

Json download(Core& c, Downloads& d, const string& id) {
  const auto no = [](const string& why) { return Json::object({{"ok", false}, {"error", why}}); };
  const Json recipe = c.recipe(id);
  if (!recipe) return no("unknown recipe");
  const Settings s = c.settings();
  double missing = 0;
  for (const Json& f : recipe["files"].items()) {
    const wstring path = fileOf(s, f);
    const double size = f["size"].number();
    if (static_cast<double>(os::fileSize(path)) == size) continue;
    missing += std::max(0., size - static_cast<double>(std::max(0ll, os::fileSize(path + L".part"))));
  }
  if (os::freeBytes(os::wide(s.modelsDir)) < missing)
    return no("Not enough free space for this download. Free some space, then try again.");
  {
    std::lock_guard lock(d.m);
    if (!d.recipes.insert(id).second) return no("already");
  }
  string error;
  for (const Json& f : recipe["files"].items()) {
    error = fetch(c, d, id, f);
    if (!error.empty()) break;  // Pause and Cancel stop the whole recipe, not just this file
  }
  {
    std::lock_guard lock(d.m);
    d.recipes.erase(id);
  }
  if (error.empty()) return Json::object({{"ok", true}});
  if (error != "paused" && error != "cancelled") c.log(error);
  return no(error);
}

Json stopDownload(Downloads& d, const string& recipe, const string& saveAs, bool cancel) {
  std::lock_guard lock(d.m);
  const auto f = d.files.find(saveAs);
  if (f == d.files.end() || !f->second->recipes.count(recipe)) return Json::object({{"ok", false}});
  f->second->cancelled = cancel;
  f->second->stop.now();
  return Json::object({{"ok", true}});
}

Json state(const Core& c) {
  const Settings s = c.settings();
  Json files = Json::object();
  for (const Json& r : c.catalog()["recipes"].items()) {
    for (const Json& f : r["files"].items()) {
      const wstring path = fileOf(s, f);
      const bool there = static_cast<double>(os::fileSize(path)) == f["size"].number();
      files.set(f["saveAs"].string(),
          Json::object({{"present", there}, {"partBytes", std::max(0ll, os::fileSize(path + L".part"))},
              {"size", f["size"]}}));
    }
  }
  const double free = os::freeBytes(os::wide(s.modelsDir));
  return Json::object({{"files", files}, {"freeBytes", std::isfinite(free) ? Json(free) : Json()},
      {"modelsDir", s.modelsDir}});
}

Json removeFiles(const Core& c, const string& id) {
  const Json catalog = c.catalog();
  const Settings s = c.settings();
  const Json recipe = c.recipe(id);
  if (!recipe) return Json::object({{"ok", false}});
  std::set<string> shared;
  for (const Json& r : catalog["recipes"].items()) {
    if (r["id"].string() == id) continue;
    for (const Json& f : r["files"].items()) shared.insert(f["saveAs"].string());
  }
  for (const Json& f : recipe["files"].items()) {
    if (shared.count(f["saveAs"].string())) continue;
    for (const wchar_t* end : {L"", L".part"}) {
      const paths::Checked file = paths::realFileInside(os::wide(s.modelsDir), fileOf(s, f) + end);
      if (file.ok && !os::removeFile(file.path)) return Json::object({{"ok", false}, {"error", os::errorText()}});
    }
  }
  return Json::object({{"ok", true}});
}

// ---- one model's settings

wstring overridesFile(const Core& c) { return os::join(c.places.repo, L"config\\overrides.json"); }

Json readOverrides(const Core& c) {
  string raw;
  Json all;
  if (!os::readFile(overridesFile(c), raw, 4 << 20) || app::trim(raw).empty()) return Json::object();
  if (!Json::parse(raw, all)) fail("config/overrides.json is not valid JSON, so nothing was changed.");
  if (!all.is(Json::Object)) fail("config/overrides.json must be a JSON object, so nothing was changed.");
  return all;
}
Json overridesOf(const Core& c, const string& id) {
  if (!app::isModelId(id)) fail("'" + id + "' is not a recipe id.");
  const Json all = readOverrides(c);
  const Json& mine = all[id];
  if (!mine) return Json::object();
  if (!mine.is(Json::Object))
    fail("config/overrides.json entry for " + id + " must be an object, so nothing was changed.");
  return mine;
}

Json without(const Json& object, const string& key) {
  Json out = Json::object();
  for (const auto& [name, value] : object.members()) {
    if (name != key) out.set(name, value);
  }
  return out;
}

// value Null removes the key; an empty key removes everything of this model. False: nothing was different.
bool writeOverride(const Core& c, const string& id, const string& key, const Json& value) {
  const Json mine = overridesOf(c, id), all = readOverrides(c);
  Json next = key.empty() ? Json::object() : value ? mine : without(mine, key);
  if (value) next.set(key, value);
  if (next.dump() == mine.dump() && (all[id] || next.members().empty())) return false;
  Json file = without(all, id);
  if (!next.members().empty()) {
    file = all;
    file.set(id, next);
  }
  os::makeFolders(os::parent(overridesFile(c)));
  if (!os::writeFile(overridesFile(c), file.dump(2) + "\n")) fail("The setting could not be saved: " + os::errorText());
  return true;
}

string shown(const Json& v) { return v.is(Json::String) ? v.string() : v.dump(); }

string recommended(const Json& preset, const string& key) {
  const Json& v = preset[key];
  if (v.is(Json::String) || v.is(Json::Number)) return key == "reasoning-budget" && v.number() == -1 ? "unlimited"
      : shown(v);
  return key == "reasoning-budget-message" ? "none" : "engine default";
}

Json setSetting(Core& c, const Args& args) {
  const string id = arg(args, 0).string(), key = arg(args, 2).string();
  const bool everything = !arg(args, 2);
  const Json &preset = arg(args, 1), &wanted = arg(args, 3), &thinking = arg(args, 4);
  int engine = -1;
  const auto answer = [&](bool ok, const string& detail, const char* applied = "none") {
    return Json::object({{"ok", ok}, {"detail", detail}, {"applied", applied},
        {"engineBuild", engine < 0 ? Json() : Json(engine)}});
  };
  if (!app::isModelId(id)) return answer(false, "That recipe is not valid.");
  const app::UserSetting* spec = everything ? nullptr : app::userSetting(key);
  if (!everything && !spec) return answer(false, "Unknown setting '" + key + "'.");
  Json value;
  if (!key.empty() && wanted) {
    const app::Checked checked = app::checkSetting(key, wanted);
    if (!checked.ok) return answer(false, checked.error);
    value = checked.value;
  }
  const bool shortLimit = key == "reasoning-budget" && value && value.number() >= 0 && value.number() < 32;
  if (shortLimit && thinking["zeroLimit"].is(Json::Bool) && !thinking["zeroLimit"].boolean()) {
    return answer(false, "This model ignores a thinking limit below 32 tokens, so it was not saved.");
  }
  const string version = c.ask("engine:version").string();
  if (version.empty())
    return answer(false,
        "The AI engine is not installed, so the setting was not saved. Install it on the Engine page.");
  engine = app::engineBuild(version);
  if (engine < 0) return answer(false, "The engine version could not be read, so the setting was not saved. See Logs.");
  if (spec && engine < spec->minBuild) {
    return answer(false, string("This engine is too old for ") + spec->label
        + "; update the engine on the Engine page.");
  }
  bool changed = false;
  try {
    changed = writeOverride(c, id, key, value);
  } catch (const os::Failure& e) {
    return answer(false, e.what());
  }
  if (!changed) {
    if (key.empty()) return answer(true, "All settings for " + id + " are already at the recommendations.");
    return answer(true, string(spec->label) + " is already " + (value ? shown(value) : recommended(preset, key))
        + " for " + id + ".");
  }
  if (const int code = c.script("Start-Local-Models.ps1", {"-PresetsOnly"}); code != 0) {
    return answer(true, "Saved, but the presets file was not rewritten (Start-Local-Models.ps1 exited with code "
        + std::to_string(code) + "). See Logs.");
  }

  string head;
  if (key.empty()) {
    head = "All settings for " + id + " are back to the recommendations.";
  } else if (!value) {
    head = string("Reset ") + spec->label + " to recommended: " + recommended(preset, key) + " for " + id + ".";
  } else if (key == "reasoning" && value.string() == "off" && thinking["off"].string() == "budget") {
    head = "Saved Thinking = off for " + id + ": thinking ends at once, reasoning stays on with a 0-token limit.";
  } else { head = string("Saved ") + spec->label + " = " + shown(value) + " for " + id + "."; }
  if (key == "ctx-size")
    head += " If this model is registered in GitHub Copilot, register it again so its prompt cap follows the new context size.";
  bool loaded = false;
  for (const Json& m : c.localJson("/models")["data"].items()) loaded = loaded
      || (m["id"].string() == id && m["status"]["value"].string() == "loaded");
  if (!loaded)
    return answer(true, head + " The router reloaded the presets file; it applies when " + id + " loads.", "presets");
  const string body = Json::object({{"model", id}}).dump();
  const HttpAnswer a = loopback_http("POST", c.settings().routerPort, "/models/load", body, {.timeout_ms = 20000});
  if (a.status >= 200 && a.status < 300)
    return answer(true, head + " The model reloaded with the new setting.", "model");
  return answer(true, head + " The running model did not reload, so it applies the next time the model loads.",
      "presets");
}

Json getSettings(const Core& c, const string& id) {
  if (id.empty()) return Json::object({{"ok", false}, {"error", "That recipe is not valid."}});
  try {
    const Json mine = overridesOf(c, id);
    const string version = c.ask("engine:version").string();
    const int engine = app::engineBuild(version);
    return Json::object({{"ok", true},
                         {"overrides", mine},
                         {"engineVersion", version.empty() ? Json() : Json(version)},
                         {"engineBuild", engine < 0 ? Json() : Json(engine)}});
  } catch (const os::Failure& e) {
    return Json::object({{"ok", false}, {"error", e.what()}});
  }
}

// One real question to the model as it is saved.
Json trySettings(const Core& c, const string& id) {
  const double began = os::nowMs();
  Json status;
  const auto answer = [&](const string& error, const string& said = {}, size_t thinking = 0, Json tokens = {}) {
    return Json::object({{"ok", error.empty()},
                         {"answer", said},
                         {"thinkingChars", static_cast<long long>(thinking)},
                         {"completionTokens", tokens},
                         {"seconds", std::floor((os::nowMs() - began) / 100 + .5) / 10},
                         {"error", error.empty() ? Json() : Json(error)},
                         {"status", status}});
  };
  if (!app::isModelId(id)) return answer("That recipe is not valid.");
  const Json question = Json::object({{"role", "user"},
      {"content", "What is 17 times 3? Answer with the number only."}});
  const Json body = Json::object({{"model", id}, {"messages", Json::array({question})}, {"max_tokens", 2048},
      {"stream", false}});
  const HttpAnswer a = loopback_http("POST", c.settings().routerPort, "/v1/chat/completions", body.dump(),
      {.timeout_ms = 120000});
  if (a.timed_out) return answer("The router did not answer within 120 s.");
  if (!a.status) return answer("Could not reach the router. Start it on the Home page.");
  status = a.status;
  if (a.status < 200 || a.status >= 300) {
    return answer(a.body.empty() ? "The router answered HTTP " + std::to_string(a.status) + "."
        : app::cutUnits(a.body, 500));
  }
  Json j;
  if (!Json::parse(a.body, j)) return answer("The router answered, but not in JSON.");
  static const Json none;
  const auto& choices = j["choices"].items();
  const Json& message = choices.empty() ? none : choices[0]["message"];
  return answer({}, app::trim(message["content"].string()), os::wide(message["reasoning_content"].string()).size(),
      j["usage"]["completion_tokens"]);
}

}  // namespace

void addModels(Core& c) {
  const auto d = std::make_shared<Downloads>();
  const char* unknown = "That recipe is not valid.";
  c.on("models:state", [&c](const Args&) { return state(c); });
  c.on("models:download", [&c, d, unknown](const Args& a) { return download(c, *d, text(a, 0, unknown)); });
  c.on("models:pause", [d](const Args& a) { return stopDownload(*d, arg(a, 0).string(), arg(a, 1).string(), false); });
  c.on("models:cancel", [d](const Args& a) { return stopDownload(*d, arg(a, 0).string(), arg(a, 1).string(), true); });
  c.on("models:delete", [&c, unknown](const Args& a) { return removeFiles(c, text(a, 0, unknown)); });
  c.on("models:overrides", [&c](const Args&) { return readOverrides(c); });
  c.on("models:get-settings", [&c](const Args& a) { return getSettings(c, arg(a, 0).string()); });
  c.on("models:set-setting", [&c](const Args& a) { return setSetting(c, a); });
  c.on("models:try-settings", [&c](const Args& a) { return trySettings(c, arg(a, 0).string()); });
  // autoload=false: without it the question itself would load the model and push another one out.
  c.on("models:thinking-props", [&c, unknown](const Args& a) {
    const Json props = c.localJson("/props?model=" + net::encode(text(a, 0, unknown)) + "&autoload=false");
    return Json::object({{"ok", true}, {"props", props}});
  });
}

}  // namespace core
