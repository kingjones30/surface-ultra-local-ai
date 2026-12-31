// Reading Hermes Agent: its provider entry and its default model, from the Hermes CLI's own words. Nothing runs
// here, so every rule has its own test.
#pragma once
#include <functional>
#include <string>
#include <vector>

namespace hermes_rules {

// The provider key scripts\Add-Hermes-Provider.ps1 writes (`providers.super-ultra` in Hermes' config.yaml).
inline const char kProviderKey[] = "super-ultra";
// How Hermes names a configured provider in `model.provider`.
inline const char kProviderRef[] = "custom:super-ultra";
// Hermes Agent's app id from its Microsoft Store package. The part after the underscore comes from the publisher's
// signing certificate, so it is the same on every PC.
inline const char kAppId[] = "NousResearchInc.HermesAgent_sznbd6dv1j3v4!HermesBundled";

struct HermesProvider {
  bool present = false;  // the CLI printed the key at all
  std::string baseUrl, defaultModel;
  bool hasBaseUrl = false, hasDefaultModel = false;
  std::vector<std::string> models;
};

struct HermesDefault {
  std::string provider, model;
  bool hasProvider = false, hasModel = false;
};

// Reads what `hermes config get providers.super-ultra` prints: the provider mapping as block YAML, with one
// `  <model id>:` line per model under `models:`. Not present when the text is not that shape.
HermesProvider parseHermesProvider(const std::string& text);
// Reads what `hermes config get model` prints (`provider: ...` and `default: ...` lines).
HermesDefault parseHermesDefault(const std::string& text);
// Hermes said the key is not in its config (`hermes config get` exits 1 with this text).
bool hermesKeyNotSet(const std::string& text);
// Whether Hermes' provider points at this router's port (a changed router port needs a new publish).
bool providerMatchesRouter(const HermesProvider& provider, int port);
// The Hermes CLI on PATH: every absolute PATH folder, `hermes.com` before `hermes.exe`. Empty when missing.
std::wstring findHermes(const std::wstring& pathEnv, const std::function<bool(const std::wstring&)>& exists);

// The downloaded model ids at the last publish, as one sorted key.
std::string downloadedKey(std::vector<std::string> ids);
// Publish again only when the user opted in, published before, and the downloaded models changed since.
bool hermesNeedsRepublish(bool keep, const std::string& lastKey, bool hasLastKey, const std::string& currentKey);
// Script arguments: make `defaultId` Hermes' default model too, or leave Hermes' choice alone.
std::vector<std::string> hermesPublishArgs(const std::string& defaultId, bool hasDefault);

}  // namespace hermes_rules
