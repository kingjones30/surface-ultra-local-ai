// The gates that read this PC: files, the router, loading, and a first chat.
#include "build/gates_fast.h"

#include <string>
#include <vector>

#include "build/events.h"
#include "build/gates_common.h"
#include "build/journal.h"
#include "build/models.h"
#include "core.h"
#include "logic.h"
#include "loopback.h"
#include "trust.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {
namespace deploy {

// files: every recipe file present, same size, same SHA-256. The hash is cached by path + size + mtime.
Json gateFiles(GateCtx& ctx) {
  const double started = os::nowMs();
  const Json& recipe = ctx.recipe;
  const Json& files = recipe["files"];
  const long long count = files.is(Json::Array) ? static_cast<long long>(files.items().size()) : 0;
  const wstring modelsDir = os::wide(ctx.core->settings().modelsDir);
  const wstring cacheFile = os::join(stateDir(*ctx.core), L"hash-cache.json");
  string raw;
  Json cache = Json::object();
  if (os::readFile(cacheFile, raw, 1 << 20)) {
    Json parsed;
    if (Json::parse(raw, parsed) && parsed.is(Json::Object)) {
      for (const auto& [key, value] : parsed.members()) {
        if (value.is(Json::String) && trust::isSha256(value.string())) cache.set(key, app::lower(value.string()));
      }
    }
  }
  bool cacheDirty = false;
  long long matched = 0;
  const auto saveCache = [&]() {
    if (cacheDirty) {
      cacheDirty = false;
      os::makeFolders(os::parent(cacheFile));
      os::writeFile(cacheFile, cache.dump(2));
    }
  };
  if (!files.is(Json::Array)) {
    saveCache();
    return gateDone("files", "fail", Json::object({{"files", count}, {"matched", matched}}),
                    Json::object({{"files", count}}), "Files failed: the recipe lists no files.", started);
  }
  for (const Json& file : files.items()) {
    const string& saveAs = file["saveAs"].string();
    const wstring full = os::join(modelsDir, os::wide(saveAs));
    const long long size = static_cast<long long>(file["size"].number(0));
    const os::FileInfo info = os::info(full);
    if (!info.there) {
      saveCache();
      return gateDone("files", "fail",
                      Json::object({{"files", count}, {"matched", matched}, {"failedFile", saveAs},
                          {"present", false}}),
                      Json::object({{"files", count}, {"expectedSize", static_cast<double>(size)}}),
                      "Files failed: " + saveAs + " is missing.", started);
    }
    if (info.folder || info.link || info.size != size) {
      saveCache();
      if (info.folder || info.link)
        return gateDone("files", "fail",
                        Json::object({{"files", count}, {"matched", matched}, {"failedFile", saveAs},
                            {"present", false}}),
                        Json::object({{"files", count}}), "Files failed: " + saveAs + " is not a file.", started);
      return gateDone(
          "files", "fail",
          Json::object({{"files", count}, {"matched", matched}, {"failedFile", saveAs},
              {"actualSize", static_cast<double>(info.size)}, {"expectedSize", static_cast<double>(size)}}),
          Json::object({{"files", count}, {"expectedSize", static_cast<double>(size)}}),
          "Files failed: " + saveAs + " is " + std::to_string(info.size) + " bytes and the catalog size is " +
              std::to_string(size) + ".",
          started);
    }
    const string key = os::utf8(full) + "|" + std::to_string(size) + "|" +
                       std::to_string((static_cast<long long>(os::unixMs(info.changed) * 1000 + 0.5)));
    string sha = cache[key].is(Json::String) ? cache[key].string() : string();
    if (sha.empty()) {
      sha = app::lower(trust::sha256File(full));
      cache.set(key, sha);
      cacheDirty = true;
      os::makeFolders(os::parent(cacheFile));
      os::writeFile(cacheFile, cache.dump(2));
      cacheDirty = false;
    }
    if (!trust::sameHash(sha, file["sha256"].string())) {
      saveCache();
      return gateDone("files", "fail",
                      Json::object({{"files", count},
                                    {"matched", matched},
                                    {"failedFile", saveAs},
                                    {"actualSha256", sha},
                                    {"expectedSha256", app::lower(file["sha256"].string())}}),
                      Json::object({{"files", count}, {"expectedSha256", app::lower(file["sha256"].string())}}),
                      "Files failed: " + saveAs + " SHA-256 is " + sha + " and the catalog SHA-256 is " +
                          app::lower(file["sha256"].string()) + ".",
                      started);
    }
    matched++;
  }
  saveCache();
  const string noun = count == 1 ? "file" : "files";
  return gateDone("files", "pass", Json::object({{"files", static_cast<double>(count)}, {"matched",
      static_cast<double>(matched)}}),
                  Json::object({{"files", static_cast<double>(count)}}),
                  "Files passed: " + std::to_string(count) + " catalog " + noun + " matched in size and SHA-256.",
                  started);
}

Json gateRouter(GateCtx& ctx) {
  const double started = os::nowMs();
  const string& id = ctx.recipe["id"].string();
  HttpJson health = requestJson(ctx, "GET", "/health", {}, ctx.healthMs);
  if (health.timedOut || health.status == 0)
    return gateDone("router", "fail", Json::object({{"healthOk", false}}), Json::object({{"health", "ok"}}),
                    "Router failed: GET /health did not answer (" + health.error + ").", started);
  const bool healthOk =
      health.status == 200 && health.json.is(Json::Object) && health.json["status"].string() == "ok";
  if (!healthOk) {
    string reported;
    if (health.json.is(Json::Object) && health.json["status"].is(Json::String))
      reported = " with status " + health.json["status"].string();
    return gateDone("router", "fail",
                    Json::object({{"healthOk", false}, {"httpStatus", static_cast<double>(health.status)}}),
                    Json::object({{"health", "ok"}}),
                    "Router failed: GET /health returned HTTP " + std::to_string(health.status) + reported + ".",
                    started);
  }
  HttpJson models = requestJson(ctx, "GET", "/models", {}, ctx.modelsMs);
  if (models.timedOut || models.status == 0)
    return gateDone("router", "fail", Json::object({{"healthOk", true}}), Json::object({{"health", "ok"}}),
                    "Router failed: GET /models did not answer (" + models.error + ").", started);
  if (models.status != 200)
    return gateDone("router", "fail",
                    Json::object({{"healthOk", true}, {"httpStatus", static_cast<double>(models.status)}}),
                    Json::object({{"health", "ok"}}),
                    "Router failed: GET /models returned HTTP " + std::to_string(models.status) + ".", started);
  if (modelState(models.json, id).empty()) {
    const bool inPresets = presetsFileLists(*ctx.core, id);
    const string why =
        inPresets
            ? "It is in config/local-models.ini, so the running router has an older copy of that file. Call "
              "start_router (it asks the router to reload), then start_router with restart true if it is still not "
              "listed."
            : "It is not in config/local-models.ini: a recipe file is missing, or this PC's memory fit left the "
              "recipe out (start_router prints \"Leaving out " +
                  id + "\"). Check the files gate and the start_router detail.";
    return gateDone("router", "fail",
                    Json::object({{"healthOk", true}, {"listed", false}, {"inPresetsFile", inPresets}}),
                    Json::object({{"health", "ok"}, {"listed", true}}),
                    "Router failed: /health is ok, but " + id + " is not listed by GET /models. " + why, started);
  }
  return gateDone("router", "pass", Json::object({{"healthOk", true}, {"listed", true}}),
                  Json::object({{"health", "ok"}, {"listed", true}}),
                  "Router passed: /health is ok and " + id + " is listed.", started);
}

// Reads after the POST decide the outcome. A state seen before the POST is not final.
Json gateLoad(GateCtx& ctx) {
  const double started = os::nowMs();
  const string& id = ctx.recipe["id"].string();
  const double most = ctx.standard["loadTimeoutSec"].number(300);
  const Loading ran = loadModel(ctx, id, most);
  const bool ok = ran.state == "loaded";
  return gateDone("load", ok ? "pass" : "fail",
      Json::object({{"state", ran.state.empty() ? "missing" : ran.state}, {"seconds", ran.seconds}}),
      Json::object({{"loadTimeoutSec", most}}),
      ok ? "Load passed: " + id + " was loaded in " + round1(ran.seconds) + " s."
          : "Load failed after " + round1(ran.seconds) + " s: " + ran.why, started);
}

Json gateChat(GateCtx& ctx) {
  const double started = os::nowMs();
  const string& id = ctx.recipe["id"].string();
  HttpJson res{0, {}, false, {}};
  {
    const Json body = Json::object({{"model", id},
                                    {"messages", Json::array({Json::object({{"role", "user"},
                                        {"content", "Reply with the single word pong."}})})},
                                    {"max_tokens", 512},
                                    {"temperature", 0},
                                    {"stream", false}});
    res = requestJson(ctx, "POST", "/v1/chat/completions", body, ctx.chatMs);
  }
  if (res.timedOut || res.status == 0)
    return gateDone("chat", "fail", Json::object({{"httpOk", false}}), Json::object(),
                    "Chat failed: POST /v1/chat/completions did not answer (" + res.error + ").", started);
  if (res.status != 200)
    return gateDone("chat", "fail", Json::object({{"httpStatus", static_cast<double>(res.status)}}), Json::object(),
                    "Chat failed: POST /v1/chat/completions returned HTTP " + std::to_string(res.status) + ".",
                    started);
  const string text = messageText(choiceMessage(res.json));
  if (text.empty())
    return gateDone("chat", "fail", Json::object({{"empty", true}}), Json::object({{"nonEmpty", true}}),
                    "Chat failed: the completion returned empty text.", started);
  return gateDone("chat", "pass", Json::object({{"empty", false}, {"text", clip(text, 80)}}),
                  Json::object({{"nonEmpty", true}}), "Chat passed: the completion returned non-empty text.",
                  started);
}

// The 60-rule script the prompt-cache gate asks about twice.
string cacheScript() {
  string rules;
  for (long long i = 1; i <= 60; i++) {
    rules += "Rule " + std::to_string(i) + ": when the user asks about topic " + std::to_string(i) +
             ", answer in plain English, cite the rule number, and keep the answer under 80 words.\n";
  }
  return "You are a careful assistant for a home lab.\n" + rules;
}

Json chatMessage(const string& role, const string& text) {
  return Json::object({{"role", role}, {"content", text}});
}

}  // namespace deploy
}  // namespace core
