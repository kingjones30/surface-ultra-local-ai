// The list of recipes. It comes with the app, and a newer one is fetched from the project's main branch, so a recipe
// whose files were moved is repaired without a new version of the app. Every copy passes the same checks.
#include "core.h"
#include "logic.h"
#include "net.h"

using std::string;
using std::wstring;

namespace core {

static bool readList(const wstring& file, Json& out) {
  string raw;
  std::vector<app::Recipe> recipes;
  return os::readFile(file, raw, 16 << 20) && Json::parse(raw, out) && app::readCatalog(out, recipes);
}
static wstring shippedFile(const Core& c) { return os::join(c.places.install, L"repo\\recipes\\catalog.json"); }
static wstring liveFile(const Core& c) { return os::join(c.places.data, L"live-catalog.json"); }
static wstring liveMeta(const Core& c) { return os::join(c.places.data, L"live-catalog-meta.json"); }
static wstring scriptsFile(const Core& c) { return os::join(c.places.repo,
    L"config\\live-catalog.json"); }  // what the scripts read

Json Core::catalog() const {
  Json best, other;
  readList(shippedFile(*this), best);
  for (const wstring& file : {liveFile(*this), scriptsFile(*this)}) {
    if (readList(file, other) && (!best || app::catalogNewer(other, best))) best = std::move(other);
  }
  return best;
}

Json Core::recipe(const string& id) const {
  for (const Json& r : catalog()["recipes"].items()) {
    if (r["id"].string() == id) return r;
  }
  return {};
}

static Json meta(const Core& c) {
  string raw;
  Json m;
  if (os::readFile(liveMeta(c), raw, 1 << 16) && Json::parse(raw, m) && m["fetchedAt"].is(Json::String)) {
    return Json::object({{"source", "live"}, {"updatedAt", m["fetchedAt"]}});
  }
  return Json::object({{"source", "bundled"}, {"updatedAt", Json()}});
}

// After an update of the app its own list may be the newest. Saved copies that are not newer go.
static bool dropOld(const Core& c) {
  Json shipped, copy;
  if (!readList(shippedFile(c), shipped)) return false;
  bool dropped = false;
  for (const wstring& file : {liveFile(c), scriptsFile(c)}) {
    if (!os::isFile(file) || (readList(file, copy) && app::catalogNewer(copy, shipped))) continue;
    dropped = os::removeFile(file) || dropped;
    if (file == liveFile(c)) os::removeFile(liveMeta(c));
  }
  return dropped;
}

static Json refresh(const Core& c) {
  const auto answer = [&](bool updated) {
    Json m = meta(c);
    m.set("updated", updated);
    return m;
  };
  constexpr std::string_view site = "https://github.com/";
  const string repo = build().repoUrl;
  if (!repo.starts_with(site)) return answer(false);
  net::Request r;
  r.url = "https://raw.githubusercontent.com/" + repo.substr(site.size()) + "/main/recipes/catalog.json";
  r.stallMs = 20000;
  const net::Answer a = net::send(r);
  Json remote;
  std::vector<app::Recipe> recipes;
  if (a.status != 200 || !a.complete || !Json::parse(a.body, remote) || !app::readCatalog(remote, recipes))
    return answer(false);
  if (!app::catalogNewer(remote, c.catalog())) {
    if (dropOld(c)) c.push("catalog-updated", meta(c));
    return answer(false);
  }
  const string text = remote.dump(2);
  os::makeFolders(c.places.data);
  os::makeFolders(os::parent(scriptsFile(c)));
  if (!os::writeFile(liveFile(c), text) || !os::writeFile(scriptsFile(c), text)) return answer(false);
  os::writeFile(liveMeta(c), Json::object({{"fetchedAt", app::nowIso()}}).dump(2));
  c.push("catalog-updated", meta(c));
  return answer(true);
}

void addCatalog(Core& c) {
  c.on("catalog", [&c](const Args&) { return c.catalog()["recipes"]; });
  c.on("catalog:meta", [&c](const Args&) { return meta(c); });
  c.on("catalog:refresh", [&c](const Args&) { return refresh(c); });
}

}  // namespace core
