// The Copilot Center's rules. The .cpp adds the calls; this file stays free of processes and windows.
#include "copilot_center_rules.h"

#include <windows.h>

#include <algorithm>

#include "logic.h"
#include "net.h"
#include "routing_rules.h"

using std::string;
using std::wstring;

namespace copilot_center_rules {

namespace {

bool truthy(const Json& v) {
  if (v.is(Json::Bool)) return v.boolean();
  if (v.is(Json::Number)) return v.number() != 0;
  if (v.is(Json::String)) return !v.string().empty();
  if (v.is(Json::Array)) return !v.items().empty();
  if (v.is(Json::Object)) return !v.members().empty();
  return false;
}

bool has(const std::vector<string>& list, const string& id) {
  return std::find(list.begin(), list.end(), id) != list.end();
}

string stable(const string& text) {
  Json parsed;
  if (!Json::parse(text, parsed)) return text;
  return parsed.dump();
}

}  // namespace

string normalizeUrl(std::string_view url) {
  string out = app::trim(url);
  while (!out.empty() && out.back() == '/') out.pop_back();
  return app::lower(out);
}

ParsedProviders parseProviderList(const std::string& raw) {
  ParsedProviders out;
  if (app::trim(raw).empty()) {
    out.ok = true;
    return out;
  }
  Json data;
  if (!Json::parse(raw, data)) {
    out.error = "The provider list was not valid JSON.";
    return out;
  }
  if (!data.is(Json::Array)) {
    out.error = "The provider list was not a list.";
    return out;
  }
  for (const Json& entry : data.items()) {
    if (!entry.is(Json::Object)) continue;
    const string& id = entry["id"].string();
    const string& name = entry["name"].string();
    if (!entry["id"].is(Json::String) || !entry["name"].is(Json::String)) continue;
    Provider p{id, name};
    if (entry["baseUrl"].is(Json::String)) p.baseUrl = entry["baseUrl"].string();
    if (entry["models"].is(Json::Array)) {
      for (const Json& item : entry["models"].items()) {
        if (!item.is(Json::Object)) continue;
        if (!item["modelId"].is(Json::String) || item["modelId"].string().empty()) continue;
        ProviderModel m;
        m.modelId = item["modelId"].string();
        m.displayName = (!item["displayName"].is(Json::String) || item["displayName"].string().empty())
                            ? m.modelId
                            : item["displayName"].string();
        m.vision = truthy(item["vision"]);
        if (item["maxPrompt"].is(Json::Number)) {
          m.maxPrompt = item["maxPrompt"].number();
          m.hasMaxPrompt = true;
        }
        p.models.push_back(std::move(m));
      }
    }
    out.providers.push_back(std::move(p));
  }
  out.ok = true;
  return out;
}

// A port of this PC, as the Auto model's server has one in front of the router.
static bool ownServer(const string& baseUrl) {
  net::Url url;
  return net::parse(normalizeUrl(baseUrl), url) && !url.secure && routing_rules::isLocal(url.host) && url.path == "/v1";
}

std::vector<DecoratedProvider> decorateProviders(const std::vector<Provider>& providers, const std::string& routerV1,
                                                 const std::vector<std::string>& downloadedIds,
                                                 const std::vector<std::string>& knownIds) {
  const string wanted = normalizeUrl(routerV1);
  std::vector<DecoratedProvider> out;
  for (const Provider& p : providers) {
    DecoratedProvider d;
    d.base = p;
    d.pointsAtRouter = !p.baseUrl.empty() && normalizeUrl(p.baseUrl) == wanted;
    std::vector<string> ids;
    for (const ProviderModel& m : p.models) ids.push_back(m.modelId);
    if (has(ids, routing_rules::kAutoModelId) && ownServer(p.baseUrl)) {
      d.pointsAtRouter = d.recipeDownloaded = d.knownRecipe = true;
      out.push_back(std::move(d));
      continue;
    }
    d.knownRecipe = std::any_of(ids.begin(), ids.end(), [&](const string& id) { return has(knownIds, id); });
    d.recipeDownloaded =
        !ids.empty() && std::all_of(ids.begin(), ids.end(), [&](const string& id) { return has(downloadedIds, id); });
    out.push_back(std::move(d));
  }
  return out;
}

bool validProviderId(std::string_view id) {
  if (id.empty() || id.size() > 80 || id.front() == '-') return false;
  for (const char c : id) {
    const bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '.'
        || c == '-';
    if (!ok) return false;
  }
  return true;
}

std::vector<std::string> serverNames(const Json& parsed) {
  if (!parsed.is(Json::Object)) return {};
  const Json& servers = parsed["mcpServers"];
  if (!servers.is(Json::Object)) return {};
  std::vector<string> names;
  for (const auto& [name, _] : servers.members()) names.push_back(name);
  return names;
}

McpMerge mergeMcpConfig(const Json& existing, const Json& recommended) {
  McpMerge out;
  if (!recommended.is(Json::Object)) {
    out.error = "The example tools file has no mcpServers object.";
    return out;
  }
  Json root = Json::object();
  if (existing.is(Json::Object)) root = existing;
  const Json& current = root["mcpServers"];
  if (current && !current.is(Json::Object)) {
    out.error = "The Copilot tools file has an mcpServers value that is not an object, so nothing was changed.";
    return out;
  }
  Json servers = Json::object();
  if (current.is(Json::Object)) servers = current;
  // Every key the file already has keeps the user's entry, whether recommended or not; only missing
  // recommended servers are added. So every pre-existing key ends up in keptUser.
  for (const auto& [name, value] : recommended.members()) {
    if (!servers[name]) {
      servers.set(name, value);
      out.added.push_back(name);
    }
  }
  for (const auto& [name, _] : servers.members()) {
    if (!has(out.added, name)) out.keptUser.push_back(name);
  }
  std::sort(out.added.begin(), out.added.end());
  std::sort(out.keptUser.begin(), out.keptUser.end());
  Json nextRoot = root;
  nextRoot.set("mcpServers", servers);
  out.next = nextRoot.dump(2) + "\n";
  out.changed = !existing.is(Json::Object) || stable(existing.dump()) != stable(out.next);
  out.ok = true;
  return out;
}

std::string backupStamp() {
  SYSTEMTIME t{};
  GetLocalTime(&t);
  char stamp[16];
  snprintf(stamp, sizeof stamp, "%04d%02d%02d-%02d%02d%02d", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond);
  return stamp;
}

ReadMcp readMcpText(const std::wstring& file) {
  ReadMcp out;
  if (!os::info(file).there) {
    out.missing = true;
    return out;
  }
  if (!os::readFile(file, out.text, 4 << 20)) out.error = "Could not read the Copilot tools file: " + os::errorText();
  return out;
}

AppliedMcp applyMcpMerge(const std::wstring& file, const Json& recommended) {
  AppliedMcp out;
  const ReadMcp current = readMcpText(file);
  if (!current.error.empty()) {
    out.error = current.error;
    return out;
  }
  Json existing;
  if (!current.missing) {
    if (!Json::parse(current.text, existing) || !existing.is(Json::Object)) {
      // Same words the merge reports for a broken file.
      if (existing && !existing.is(Json::Object)) {
        out.error = "The Copilot tools file is not a JSON object, so nothing was changed.";
      } else {
        out.error = "The Copilot tools file is not valid JSON, so nothing was changed.";
      }
      return out;
    }
  }
  const McpMerge merged = mergeMcpConfig(existing, recommended);
  if (!merged.ok) {
    out.error = merged.error;
    return out;
  }
  if (!merged.changed) {
    out.ok = true;
    return out;
  }
  if (!current.missing) {
    wstring backup = file + L".backup-" + os::wide(backupStamp());
    if (os::info(backup).there) backup += L"-" + std::to_wstring(GetCurrentProcessId());
    if (!CopyFileW(file.c_str(), backup.c_str(), TRUE)) {
      out.error = "The backup of the Copilot tools file could not be written: " + os::errorText();
      return out;
    }
    out.backup = backup;
  }
  os::makeFolders(os::parent(file));
  if (!os::writeFile(file, merged.next)) {
    out.error = "The Copilot tools file could not be written: " + os::errorText();
    return out;
  }
  out.ok = true;
  out.changed = true;
  out.added = merged.added;
  out.keptUser = merged.keptUser;
  return out;
}

const std::map<std::string, std::vector<std::wstring>>& installTools() {
  static const std::map<string, std::vector<wstring>> tools = {
      {"markitdown", {L"tool", L"install", L"markitdown-mcp"}},
      {"windows-mcp", {L"tool", L"install", L"windows-mcp"}},
  };
  return tools;
}

bool installArgs(const std::string& tool, std::vector<std::wstring>& out) {
  const auto& tools = installTools();
  const auto found = tools.find(tool);
  if (found == tools.end()) return false;
  out = found->second;
  return true;
}

}  // namespace copilot_center_rules
