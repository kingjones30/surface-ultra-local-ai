// Build with Copilot's sign-in: reading the device code, taking the sign-in out of the private Copilot home,
// and keeping it encrypted for this Windows user. Secrets never reach a log or an error text.
#pragma once
#include <functional>
#include <string>
#include <vector>

#include "core.h"

namespace copilot_signin_rules {

// settings.json for the private sign-in home: the CLI writes the sign-in to config.json there.
inline const char kSettings[] = "{ \"storeTokenPlaintext\": true }\n";
// The page the device sign-in sends the user to, when the CLI's own line does not name one.
inline const char kDevicePage[] = "https://github.com/login/device";

// GitHub sign-in tokens (gho_, ghu_) and fine-grained tokens (github_pat_…): what the Copilot CLI accepts.
bool looksLikeToken(std::string_view value);

struct FoundSignIn {
  bool ok = false;
  std::string token, login;
};

// The sign-in the CLI wrote to config.json in the private home: comment lines, then the authTokens mapping and
// the last logged-in user. Null shape when the CLI did not hand one over.
FoundSignIn loginFromCopilotConfig(const std::string& text);

struct Prompt {
  std::string url, code;
  bool hasUrl = false, hasCode = false;
};

// The page and one-time code in a line of `copilot login --device-code`. Only github.com pages count.
Prompt loginPrompt(const std::string& line);

// Hides anything token-shaped before a sign-in line reaches the log or the page.
std::string redactTokens(const std::string& line);

// What a failed `copilot login` printed, as one sentence for the page. The tail holds redacted lines.
std::string loginFailure(const std::vector<std::string>& tail);

// The model ids the installed Copilot CLI lists: only the quoted lines right under the `model` setting,
// in the CLI's order. Each id kept once.
std::vector<std::string> parseCopilotModels(const std::string& helpText);

// The real Copilot CLI. VS Code also puts a `copilot` shim on PATH, so the installed CLI comes first and the
// shim folders never count. Empty when there is none.
std::wstring copilotCliFrom(const std::wstring& localAppData, const std::wstring& pathEnv,
                            const std::function<bool(const std::wstring&)>& exists);

// The sign-in as kept in the app's data folder, encrypted for this Windows user. Null when there is none, or
// when what is there cannot be read: then the page asks for a new sign-in.
struct SignIn {
  bool ok = false;
  std::string token, login;
};
SignIn loadSignIn(const std::wstring& dataDir);
bool saveSignIn(const std::wstring& dataDir, const std::string& token, const std::string& login);
void clearSignIn(const std::wstring& dataDir);

// Asks for a new sign-in: the file there is cannot be read here.
inline const char kSignInAgain[] =
    "GitHub approved the sign-in, but Copilot CLI did not hand it over. "
    "Update it (Essentials, or \"copilot update\"), then sign in again.";

}  // namespace copilot_signin_rules

namespace core {
// The sign-in calls of Build with Copilot.
void addCopilotSignIn(Core& c);
}  // namespace core
