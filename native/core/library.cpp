// The model library: listing, importing, checking and deleting .gguf files.
#include <chrono>
#include <mutex>

#include <algorithm>

#include "core.h"
#include "library_rules.h"
#include "logic.h"
#include "trust.h"

using std::map;
using std::string;
using std::vector;
using std::wstring;

namespace core {

namespace library {

namespace {

// ---- hashing with progress and stop
//
// Every hash registers its path here. A second hash of the same path stops the first one through its step
// function, so a slow file never hashes twice at once.
struct Hashes {
  std::mutex m;
  map<string, unsigned long long> generation;
  unsigned long long begin(const string& path) {
    std::lock_guard lock(m);
    return ++generation[path];
  }
  bool current(const string& path, unsigned long long token) {
    std::lock_guard lock(m);
    const auto at = generation.find(path);
    return at != generation.end() && at->second == token;
  }
};

bool truthy(const Json& v) {
  if (v.is(Json::Bool)) return v.boolean();
  if (v.is(Json::Number)) return v.number() != 0;
  if (v.is(Json::String)) return !v.string().empty();
  return v.is(Json::Array) || v.is(Json::Object);
}

string stampNow() {
  SYSTEMTIME t;
  GetLocalTime(&t);
  char b[32];
  snprintf(b, sizeof b, "%04d%02d%02d-%02d%02d%02d", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute,
           t.wSecond);
  return b;
}

// ---- the custom-recipes file

wstring customFile(const Core& c) { return os::join(c.places.repo, L"config\\custom-recipes.json"); }

struct CustomStore {
  vector<Json> recipes;
  string error;
};

CustomStore readCustom(const wstring& file) {
  if (!os::isFile(file)) return {{}, {}};
  string raw;
  Json parsed;
  if (!os::readFile(file, raw) || !Json::parse(raw, parsed)) return {{}, os::errorText()};
  const library::CustomDocument doc = library::parseCustomDocument(parsed);
  return {doc.recipes, doc.error};
}

string datedBackup(const wstring& file) {
  if (!os::isFile(file)) return {};
  string dest = os::utf8(file) + ".backup-" + stampNow();
  if (os::isFile(os::wide(dest))) dest += "-" + std::to_string(GetCurrentProcessId());
  if (!CopyFileW(file.c_str(), os::wide(dest).c_str(), TRUE)) return {};
  return dest;
}

struct Stored {
  string backup;  // empty: none
  vector<Json> recipes;
};

Stored writeCustom(const wstring& file, const vector<Json>& recipes) {
  os::makeFolders(os::parent(file));
  const string backup = datedBackup(file);
  Json list = Json::array();
  for (const Json& recipe : recipes) list.push(recipe);
  const wstring tmp = file + L".tmp";
  if (!os::writeFile(tmp, Json::object({{"recipes", list}}).dump(2) + "\n") || !os::move(tmp, file)) {
    fail("The custom recipe could not be saved.");
  }
  return {backup, recipes};
}

// ---- the snapshot

vector<string> catalogIds(const Core& c) {
  vector<string> out;
  const Json recipes = c.catalog()["recipes"];
  if (!recipes.is(Json::Array)) return out;
  for (const Json& recipe : recipes.items()) {
    if (!recipe["id"].string().empty()) out.push_back(recipe["id"].string());
  }
  return out;
}

Json catalogRecipes(const Core& c) {
  const Json recipes = c.catalog()["recipes"];
  return recipes.is(Json::Array) ? recipes : Json::array();
}

vector<library::DirEntry> readModelsFolder(const wstring& modelsDir, bool& missing) {
  vector<library::DirEntry> out;
  if (!os::isFolder(modelsDir)) {
    missing = true;
    return out;
  }
  missing = false;
  for (const os::Entry& entry : os::list(modelsDir)) {
    if (entry.info.folder) continue;
    const wstring full = os::join(modelsDir, entry.name);
    out.push_back({os::utf8(entry.name), os::utf8(full), static_cast<double>(entry.info.size)});
  }
  return out;
}

struct Bundle {
  Settings settings;
  wstring customPath;
  vector<Json> custom;
  string customError, folderError;
  Json catalog;
  vector<library::KnownFile> known;
  map<string, library::VerifyRecord> verified;
  Json snapshot;
};

wstring verifyFile(const Core& c) { return os::join(c.places.data, L"library-verify.json"); }

map<string, library::VerifyRecord> readVerified(const wstring& file) {
  map<string, library::VerifyRecord> out;
  string raw;
  Json parsed;
  if (!os::readFile(file, raw) || !Json::parse(raw, parsed)) return out;
  if (!parsed["files"].is(Json::Object)) return out;
  for (const auto& [key, value] : parsed["files"].members()) {
    if (!value["at"].is(Json::String) || !value["ok"].is(Json::Bool)) continue;
    out[library::normalizePath(key)] = {value["at"].string(), value["sha256"].string(), value["ok"].boolean(),
                                        value["size"].number()};
  }
  return out;
}

void writeVerified(const wstring& file, const map<string, library::VerifyRecord>& records) {
  Json files = Json::object();
  for (const auto& [key, record] : records) {
    files.set(key, Json::object({{"at", record.at},
                                 {"ok", record.ok},
                                 {"size", record.size},
                                 {"sha256", record.sha256}}));
  }
  os::makeFolders(os::parent(file));
  if (!os::writeFile(file + L".tmp", Json::object({{"files", files}}).dump(2) + "\n") ||
      !os::move(file + L".tmp", file)) {
    fail("The check could not be saved.");
  }
}

Bundle loadBundle(const Core& c) {
  Bundle b;
  b.settings = c.settings();
  b.customPath = customFile(c);
  const CustomStore custom = readCustom(b.customPath);
  b.custom = custom.recipes;
  b.customError = custom.error;
  b.catalog = catalogRecipes(c);
  b.known = library::knownFiles(b.catalog, b.custom, b.settings.modelsDir);
  const wstring models = os::wide(b.settings.modelsDir);
  bool missing = false;
  const vector<library::DirEntry> entries = readModelsFolder(models, missing);
  vector<library::OutsideFile> outside;
  map<string, bool> seen;
  for (const Json& recipe : b.custom) {
    if (!recipe["files"].is(Json::Array)) continue;
    for (const Json& file : recipe["files"].items()) {
      const string path = file["absolutePath"].string();
      const string key = library::normalizePath(path);
      if (seen.count(key)) continue;
      seen[key] = true;
      const string parent = library::normalizePath(os::utf8(os::parent(os::wide(path))));
      if (parent == library::normalizePath(b.settings.modelsDir)) continue;
      const long long size = os::fileSize(os::wide(path));
      outside.push_back({path, size < 0 ? 0 : static_cast<double>(size)});
    }
  }
  b.verified = readVerified(verifyFile(c));
  const double free = os::freeBytes(models);
  b.snapshot = library::describeLibrary(b.settings.modelsDir, missing, entries, outside, b.known, b.verified,
                                        std::isfinite(free) ? Json(free) : Json());
  return b;
}

void remember(const Core& c, Bundle& b, const string& absolutePath, const library::VerifyRecord& record) {
  b.verified[library::normalizePath(absolutePath)] = record;
  writeVerified(verifyFile(c), b.verified);
}

Json stoppedRecipes(const vector<library::StoppedRecipe>& stopped) {
  Json out = Json::array();
  for (const auto& r : stopped) out.push(Json::object({{"id", r.id}, {"title", r.title}}));
  return out;
}

Json deletePlanJson(const library::DeletePlan& plan) {
  if (!plan.ok) return Json::object({{"error", plan.error}});
  Json remove = Json::array(), keep = Json::array();
  for (const auto& r : plan.remove) {
    remove.push(Json::object({{"absolutePath", r.absolutePath}, {"kind", r.kind}}));
  }
  for (const auto& k : plan.keep) {
    keep.push(Json::object({{"absolutePath", k.absolutePath}, {"reason", k.reason}}));
  }
  return Json::object(
      {{"remove", remove}, {"keep", keep}, {"recipesStopped", stoppedRecipes(plan.recipesStopped)}});
}

// Nothing is removed without going through paths::deletable: a real file in the models folder, or exactly one
// of the known files elsewhere (a missing file is already gone and counts as removed).
Json applyDelete(const Core& c, const Bundle& b, const library::DeletePlan& plan) {
  vector<wstring> known;
  for (const library::KnownFile& file : b.known) {
    known.push_back(os::wide(file.absolutePath));
    known.push_back(os::wide(file.absolutePath + ".part"));
  }
  vector<string> planned;
  for (const library::DeletePath& item : plan.remove) {
    const paths::Checked gate =
        paths::deletable(item.absolutePath, os::wide(b.settings.modelsDir), known, c.limits());
    if (!gate.ok && !gate.missing) return Json::object({{"ok", false}, {"error", gate.error}});
    if (!gate.ok || gate.missing) continue;
    planned.push_back(os::utf8(gate.path));
  }
  Json removed = Json::array();
  for (const string& path : planned) {
    if (!os::removeFile(os::wide(path))) return Json::object({{"ok", false}, {"error", os::errorText()}});
    removed.push(path);
  }
  return Json::object({{"ok", true}, {"removed", removed}});
}

vector<string> partPaths(const vector<library::KnownFile>& known) {
  vector<string> out;
  for (const library::KnownFile& file : known) {
    if (os::isFile(os::wide(file.absolutePath + ".part"))) out.push_back(file.absolutePath + ".part");
  }
  return out;
}

library::DeletePlan filePlan(const vector<library::KnownFile>& known, const string& target) {
  string real = target;
  for (const library::KnownFile& file : known) {
    if (library::samePath(file.absolutePath, target)) {
      real = file.absolutePath;
      break;
    }
  }
  return library::planFileDelete(real, known, os::isFile(os::wide(real + ".part")));
}

library::DeletePlan recipePlan(const vector<library::KnownFile>& known, const string& id) {
  vector<library::KnownFile> mine;
  for (const library::KnownFile& file : known) {
    if (file.recipeId == id && file.custom) mine.push_back(file);
  }
  if (mine.empty()) return {false, "That custom recipe is not in the library.", {}, {}, {}};
  return library::planRecipeDelete(id, known, partPaths(known));
}

// ---- hashing

string hashWithProgress(const Core& c, Hashes& hashes, const string& absolutePath, const string& phase,
                        const string& hashingMessage) {
  const unsigned long long token = hashes.begin(absolutePath);
  const long long total = os::fileSize(os::wide(absolutePath));
  const auto step = [&](double received) {
    if (!hashes.current(absolutePath, token)) return false;
    c.push("library:verify-progress", Json::object({{"phase", phase},
                                                    {"absolutePath", absolutePath},
                                                    {"received", received},
                                                    {"total", total < 0 ? Json()
                                                                            : Json(static_cast<double>(total))},
                                                    {"state", "hashing"},
                                                    {"message", hashingMessage}}));
    return true;
  };
  const string hex = trust::sha256File(os::wide(absolutePath), step);
  if (hex.empty() && !hashes.current(absolutePath, token)) fail("Checking stopped.");
  return hex;
}

// The recipe whose file is being fetched again; empty: none.
struct Repair {
  std::mutex m;
  string recipe;
  struct Done {
    Repair& r;
    ~Done() {
      std::lock_guard lock(r.m);
      r.recipe.clear();
    }
  };
};

}  // namespace

void addLibrary(Core& c) {
  const auto hashes = std::make_shared<Hashes>();
  const auto repair = std::make_shared<Repair>();

  c.on("library:list", [&c](const Args&) {
    Bundle b = loadBundle(c);
    return Json::object({{"ok", b.folderError.empty()},
                         {"snapshot", b.snapshot},
                         {"error", b.folderError.empty() ? Json() : Json(b.folderError)},
                         {"customError", b.customError.empty() ? Json() : Json(b.customError)}});
  });

  c.on("library:sources", [&c](const Args&) {
    Bundle b = loadBundle(c);
    if (!b.customError.empty()) return Json::object({{"recipes", Json::array()}, {"error", b.customError}});
    vector<library::OutsideFile> present;
    for (const Json& recipe : b.custom) {
      if (!recipe["files"].is(Json::Array)) continue;
      for (const Json& file : recipe["files"].items()) {
        const long long size = os::fileSize(os::wide(file["absolutePath"].string()));
        present.push_back({file["absolutePath"].string(), size < 0 ? -1 : static_cast<double>(size)});
      }
    }
    return Json::object({{"recipes", library::chatRecipes(b.custom, present)}, {"error", Json()}});
  });

  c.on("library:pick", [&c](const Args& a) {
    if (!arg(a, 0)) return Json::object({{"ok", false}});
    const string path = arg(a, 0).string();
    if (path.empty()) return Json::object({{"ok", false}});
    const paths::Checked gate = paths::userFile(path, c.limits());
    if (!gate.ok) return Json::object({{"ok", false}, {"error", gate.error}});
    return Json::object({{"ok", true}, {"path", os::utf8(gate.path)}});
  });

  c.on("library:import", [&c, hashes](const Args& a) {
    Bundle b = loadBundle(c);
    if (!b.customError.empty()) {
      return Json::object({{"ok", false}, {"errors", Json::array({b.customError})}});
    }
    const vector<string> ids = catalogIds(c);
    const library::ValidatedRecipe checked = library::validateCustomRecipe(arg(a, 0), ids);
    if (!checked.ok) {
      Json errors = Json::array();
      for (const string& e : checked.errors) errors.push(e);
      return Json::object({{"ok", false}, {"errors", errors}});
    }
    vector<library::MeasuredFile> measured;
    for (const library::CustomFile& file : checked.files) {
      const paths::Checked gate = paths::userFile(file.absolutePath, c.limits());
      if (!gate.ok) return Json::object({{"ok", false}, {"errors", Json::array({gate.error})}});
      const long long size = os::fileSize(gate.path);
      if (size < 0) {
        return Json::object({{"ok", false}, {"errors", Json::array({"That file is not there."})}});
      }
      const string path = os::utf8(gate.path);
      const string hex = hashWithProgress(c, *hashes, path, "import", "Reading the file\xE2\x80\xA6");
      if (hex.empty()) {
        return Json::object({{"ok", false}, {"errors", Json::array({"The file could not be read."})}});
      }
      c.push("library:verify-progress", Json::object({{"phase", "import"},
                                                      {"absolutePath", file.absolutePath},
                                                      {"received", static_cast<double>(size)},
                                                      {"total", static_cast<double>(size)},
                                                      {"state", "done"},
                                                      {"message", "Fingerprint saved."}}));
      measured.push_back({file.role, path, hex, static_cast<double>(size)});
    }
    map<string, bool> taken;
    if (b.catalog.is(Json::Array)) {
      for (const Json& recipe : b.catalog.items()) {
        if (!recipe["files"].is(Json::Array)) continue;
        for (const Json& file : recipe["files"].items()) taken[app::lower(file["saveAs"].string())] = true;
      }
    }
    for (const Json& recipe : b.custom) {
      if (!recipe["files"].is(Json::Array)) continue;
      for (const Json& file : recipe["files"].items()) taken[app::lower(file["saveAs"].string())] = true;
    }
    const library::PreparedImport prepared = library::prepareImport(arg(a, 0), ids, taken, measured);
    if (!prepared.ok) {
      Json errors = Json::array();
      for (const string& e : prepared.errors) errors.push(e);
      return Json::object({{"ok", false}, {"errors", errors}});
    }
    const CustomStore current = readCustom(b.customPath);
    if (!current.error.empty()) {
      return Json::object({{"ok", false}, {"errors", Json::array({current.error})}});
    }
    const Stored saved =
        writeCustom(b.customPath, library::upsertCustomRecipe(current.recipes, prepared.recipe));
    return Json::object({{"ok", true},
                         {"recipe", prepared.recipe},
                         {"backup", saved.backup.empty() ? Json() : Json(saved.backup)}});
  });

  c.on("library:verify", [&c, hashes](const Args& a) {
    Bundle b = loadBundle(c);
    const string absolutePath = arg(a, 0).is(Json::String) ? arg(a, 0).string() : "";
    Json row;
    for (const Json& file : b.snapshot["files"].items()) {
      if (library::samePath(file["absolutePath"].string(), absolutePath)) {
        row = file;
        break;
      }
    }
    if (!row) return Json::object({{"ok", false}, {"error", "That file is not in the library."}});
    if (!row["expected"].is(Json::Object)) {
      return Json::object(
          {{"ok", false},
           {"error", "Nothing to check this file against. No recipe lists its size and fingerprint."}});
    }
    if (row["expected"]["conflict"].boolean()) {
      return Json::object({{"ok", false}, {"error", "Recipes disagree on this file, so it was not checked."}});
    }
    const double expectedSize = row["expected"]["size"].number();
    const string expectedSha = row["expected"]["sha256"].string();
    const string path = row["absolutePath"].string();
    const long long size = os::fileSize(os::wide(path));
    if (size < 0) {
      remember(c, b, path, {app::nowIso(), {}, false, 0});
      return Json::object({{"ok", false}, {"error", "The file is not there."}});
    }
    if (static_cast<double>(size) != expectedSize) {
      remember(c, b, path, {app::nowIso(), {}, false, static_cast<double>(size)});
      return Json::object({{"ok", false},
                           {"error", "Size is " + std::to_string(size) + " bytes. The recipe lists " +
                                         app::number(expectedSize) + " bytes."}});
    }
    const string hex = hashWithProgress(c, *hashes, path, "verify", "Checking the fingerprint\xE2\x80\xA6");
    if (hex.empty()) return Json::object({{"ok", false}, {"error", "The file could not be read."}});
    const bool ok = app::lower(hex) == app::lower(expectedSha);
    remember(c, b, path, {app::nowIso(), hex, ok, static_cast<double>(size)});
    c.push("library:verify-progress", Json::object({{"phase", "verify"},
                                                    {"absolutePath", path},
                                                    {"received", static_cast<double>(size)},
                                                    {"total", static_cast<double>(size)},
                                                    {"state", ok ? "done" : "fail"},
                                                    {"message", ok ? "Fingerprint matches."
                                                                   : "Fingerprint does not match."}}));
    Json answer = Json::object({{"ok", ok}, {"sha256", hex}, {"via", "hash"}});
    answer.set("error", ok ? Json() : Json("Fingerprint does not match. Got " + hex + "."));
    return answer;
  });

  c.on("library:plan-delete", [&c](const Args& a) {
    const Bundle b = loadBundle(c);
    const string target = arg(a, 0).is(Json::String) ? arg(a, 0).string() : "";
    return deletePlanJson(filePlan(b.known, target));
  });

  c.on("library:delete", [&c](const Args& a) {
    if (!truthy(arg(a, 0)["confirm"])) {
      return Json::object({{"ok", false}, {"error", "Delete was not confirmed."}});
    }
    const Bundle b = loadBundle(c);
    const string target =
        arg(a, 0)["absolutePath"].is(Json::String) ? arg(a, 0)["absolutePath"].string() : "";
    const library::DeletePlan plan = filePlan(b.known, target);
    if (!plan.ok) return Json::object({{"ok", false}, {"error", plan.error}});
    Json applied = applyDelete(c, b, plan);
    if (!applied["ok"].boolean()) return applied;
    applied.set("recipesStopped", stoppedRecipes(plan.recipesStopped));
    return applied;
  });

  c.on("library:plan-delete-recipe", [&c](const Args& a) {
    const Bundle b = loadBundle(c);
    const string id = arg(a, 0).is(Json::String) ? arg(a, 0).string() : "";
    return deletePlanJson(recipePlan(b.known, id));
  });

  c.on("library:delete-recipe", [&c](const Args& a) {
    if (!truthy(arg(a, 0)["confirm"])) {
      return Json::object({{"ok", false}, {"error", "Delete was not confirmed."}});
    }
    Bundle b = loadBundle(c);
    const string id = arg(a, 0)["id"].is(Json::String) ? arg(a, 0)["id"].string() : "";
    const library::DeletePlan plan = recipePlan(b.known, id);
    if (!plan.ok) return Json::object({{"ok", false}, {"error", plan.error}});
    Json applied = applyDelete(c, b, plan);
    if (!applied["ok"].boolean()) return applied;
    const CustomStore current = readCustom(b.customPath);
    if (!current.error.empty()) {
      return Json::object({{"ok", false}, {"error", current.error}, {"removed", applied["removed"]}});
    }
    if (std::none_of(current.recipes.begin(), current.recipes.end(),
                     [&](const Json& r) { return r["id"].string() == id; })) {
      return Json::object({{"ok", false},
                           {"error", "That custom recipe is not saved."},
                           {"removed", applied["removed"]}});
    }
    const Stored saved = writeCustom(b.customPath, library::removeCustomRecipe(current.recipes, id));
    Json keep = Json::array();
    for (const auto& k : plan.keep) {
      keep.push(Json::object({{"absolutePath", k.absolutePath}, {"reason", k.reason}}));
    }
    return Json::object({{"ok", true},
                         {"removed", applied["removed"]},
                         {"kept", keep},
                         {"recipesStopped", stoppedRecipes(plan.recipesStopped)},
                         {"backup", saved.backup.empty() ? Json() : Json(saved.backup)}});
  });

  c.on("library:plan-repair", [&c](const Args& a) {
    const Bundle b = loadBundle(c);
    const string absolutePath = arg(a, 0).is(Json::String) ? arg(a, 0).string() : "";
    Json row;
    for (const Json& file : b.snapshot["files"].items()) {
      if (library::samePath(file["absolutePath"].string(), absolutePath)) {
        row = file;
        break;
      }
    }
    if (!row || !row["repairRecipeId"].is(Json::String)) {
      return Json::object({{"error", "This file was imported. Copy it back into place yourself. There is no "
                                       "download to repeat."}});
    }
    const string repairId = row["repairRecipeId"].string();
    string dest = row["absolutePath"].string();
    for (const library::KnownFile& file : b.known) {
      const bool partRow = app::lower(row["name"].string()) == app::lower(file.saveAs) + ".part";
      if (file.recipeId == repairId && !file.custom &&
          (library::samePath(file.absolutePath, row["absolutePath"].string()) || partRow)) {
        dest = file.absolutePath;
        break;
      }
    }
    Json remove = Json::array();
    if (os::isFile(os::wide(dest))) remove.push(dest);
    if (os::isFile(os::wide(dest + ".part")) && dest + ".part" != dest) remove.push(dest + ".part");
    string title = repairId;
    if (b.catalog.is(Json::Array)) {
      for (const Json& recipe : b.catalog.items()) {
        if (recipe["id"].string() != repairId || recipe["title"].string().empty()) continue;
        title = recipe["title"].string();
      }
    }
    return Json::object({{"recipeId", repairId}, {"recipeTitle", title}, {"remove", remove}});
  });

  c.on("library:repair", [&c, repair](const Args& a) {
    if (!truthy(arg(a, 0)["confirm"])) {
      return Json::object({{"ok", false}, {"error", "Repair was not confirmed."}});
    }
    {
      std::lock_guard lock(repair->m);
      if (!repair->recipe.empty()) return Json::object({{"ok", false}, {"error", "A repair is already running."}});
      repair->recipe = "?";  // until it is known which
    }
    const Repair::Done done{*repair};
    const Bundle b = loadBundle(c);
    const string absolutePath =
        arg(a, 0)["absolutePath"].is(Json::String) ? arg(a, 0)["absolutePath"].string() : "";
    Json row;
    for (const Json& file : b.snapshot["files"].items()) {
      if (library::samePath(file["absolutePath"].string(), absolutePath)) {
        row = file;
        break;
      }
    }
    const string repairId = row["repairRecipeId"].string();
    Json failed;
    if (repairId.empty()) {
      failed = Json::object(
          {{"ok", false},
           {"error", "This file was imported. Copy it back into place yourself. There is no download "
                      "to repeat."}});
    } else {
      string dest = row["absolutePath"].string();
      for (const library::KnownFile& file : b.known) {
        const bool partRow = app::lower(row["name"].string()) == app::lower(file.saveAs) + ".part";
        if (file.recipeId == repairId && !file.custom &&
            (library::samePath(file.absolutePath, row["absolutePath"].string()) || partRow)) {
          dest = file.absolutePath;
          break;
        }
      }
      vector<wstring> known;
      for (const library::KnownFile& file : b.known) {
        known.push_back(os::wide(file.absolutePath));
        known.push_back(os::wide(file.absolutePath + ".part"));
      }
      for (const string& target : {dest, dest + ".part"}) {
        const paths::Checked gate =
            paths::deletable(target, os::wide(b.settings.modelsDir), known, c.limits());
        if (!gate.ok && !gate.missing) {
          failed = Json::object({{"ok", false}, {"error", gate.error}});
          break;
        }
        if (gate.ok && !gate.missing && !os::removeFile(gate.path)) {
          failed = Json::object({{"ok", false}, {"error", os::errorText()}});
          break;
        }
      }
    }
    if (failed) return failed;
    {
      std::lock_guard lock(repair->m);
      repair->recipe = repairId;
    }
    return c.ask("models:download", {Json(repairId)});
  });

  c.on("library:repair-stop", [&c, repair](const Args&) {
    string id;
    {
      std::lock_guard lock(repair->m);
      id = repair->recipe;
    }
    if (id.empty()) return Json::object({{"ok", false}, {"error", "No repair is running."}});
    bool stopped = false;  // it keeps what it has; the next download of this model goes on from there
    const Json recipe = c.recipe(id);
    for (const Json& f : recipe["files"].items()) {
      stopped = c.ask("models:pause", {Json(id), f["saveAs"]})["ok"].boolean() || stopped;
    }
    return Json::object({{"ok", stopped}});
  });
}

}  // namespace library

void addLibrary(Core& c) { library::addLibrary(c); }

}  // namespace core
