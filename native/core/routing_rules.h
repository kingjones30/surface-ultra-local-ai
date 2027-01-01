// The Router page's rules: which settings make sense, which address may get a key, and what the Auto model's server
// reports. No files, programs or network here, so every rule has its own test. What decides about a question is in
// scripts/auto_memory.py and scripts/auto_outside.py, which check all of this again.
#pragma once
#include <string>
#include <string_view>

#include "json.h"

namespace routing_rules {

inline constexpr char kAutoModelId[] = "super-ultra-auto";
inline constexpr const char* kTaskKinds[] = {"reasoning", "coding", "long", "general", "vision"};
inline constexpr double kLeastFreeGB = 4;

struct KnownProvider {
  const char *id, *title, *base;
  bool key;             // it needs one
  const char* keyPage;  // where the user gets it; empty: nowhere
};
// The same names and addresses as KNOWN in scripts/auto_outside.py (tests/vectors.mjs compares them).
inline constexpr KnownProvider kProviders[] = {
    {"openrouter", "OpenRouter", "https://openrouter.ai/api/v1", true, "openrouter.ai/keys"},
    {"openai", "OpenAI", "https://api.openai.com/v1", true, "platform.openai.com/api-keys"},
    {"deepseek", "DeepSeek", "https://api.deepseek.com", true, "platform.deepseek.com"},
    {"minimax", "MiniMax", "https://api.minimax.io/v1", true, "platform.minimax.io"},
    {"glm", "GLM (Z.ai)", "https://api.z.ai/api/paas/v4", true, "z.ai"},
    {"ollama", "Ollama on this PC", "http://127.0.0.1:11434/v1", false, ""},
    {"ollama-cloud", "Ollama Cloud", "https://ollama.com/v1", true, "ollama.com"},
};
const KnownProvider* knownProvider(std::string_view id);  // null: one the user named
bool validProvider(std::string_view id);

// ---- what is saved. Settings are kept as the JSON of config\ready-models.json and config\outside.json.

Json defaultReady();
Json defaultOutside();
Json checkReady(const Json& input);          // the settings, or Null when they do not make sense
Json readReady(const std::string& file);     // of a missing or damaged file: the defaults
struct Checked {
  Json settings;
  std::string error;  // empty: fine
};
// Nothing is guessed: a rule that is not understood must not be saved as another.
Checked checkOutside(const Json& input);
struct Outside {
  Json settings;
  bool broken = false;  // the file cannot be read, so nothing leaves this PC
};
Outside readOutside(bool there, const std::string& file);

// Why a key or a chat may not go to this address; empty: it may. plain: the user allowed a home network without
// encryption.
std::string addressProblem(std::string_view base, bool plain);
std::string hostOf(std::string_view base);
std::string originOf(std::string_view base);  // scheme, host and port: what a saved key belongs to
bool isLocal(std::string_view host);
bool isHome(std::string_view host);

// ---- what the server reports

Json readyNow(const std::string& body);                               // Null: not its answer
Json spentOf(bool there, const std::string& file, const std::string& today);  // today: 2026-12-31
Json autoDecisions(const std::string& body, size_t most);
double advisedLeaveGB(double ramGB);  // a sixth of Windows' memory, 6 to 12 GB, as advised_leave in auto_memory.py
bool autoEnabled(const std::string& file);
int autoPort(const std::string& example, const std::string& settings);

}  // namespace routing_rules
