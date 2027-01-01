// The app's rules without any drawing or I/O. The Electron edition has the same rules in TypeScript: tests/vectors.mjs
// asks it and logic_test compares the answers, so the two cannot drift apart unnoticed.
#pragma once
#include <cmath>
#include <limits>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <vector>
#include "json.h"
namespace app {
constexpr double kNone = std::numeric_limits<double>::quiet_NaN();  // "not known"; written to JSON as null
inline bool known(double v) { return std::isfinite(v); }
// ---- text
std::string trim(std::string_view s);
std::string lower(std::string_view s);
std::string oneSpace(std::string_view s);  // runs of white space become one space, ends trimmed
// at most this many UTF-16 units, never half a character
std::string cutUnits(std::string_view s, size_t units);
bool has(std::string_view hay, std::string_view needle);
int compareNames(std::string_view a, std::string_view b);
double parseDate(std::string_view iso);  // milliseconds since 1970, or kNone
std::string nowIso();
std::string number(double v);  // as JavaScript prints it
std::string newId();
std::string redact(std::string_view line);  // removes tokens and key assignments
// ---- links
std::string safeHttpUrl(std::string_view url);  // empty: refused
bool externalOpenAllowed(std::string_view url);
// ---- catalog
struct FileSpec {
  std::string role, saveAs;
  double size = 0;
};

struct Recipe {
  std::string id, title, family, summary, highlight, editionOf;
  double memoryGB = 0;
  std::vector<std::pair<int, double>> fitGB;
  std::vector<FileSpec> files;
  int context = 0, maxPrompt = 0;
  double temperature = kNone, maxTokens = kNone;
  bool vision = false;
  std::string copilotName, agentScore, guidedScore;
  int builderContext = 0;
  Json preset, thinking;  // scores: "11 of 12", measured as a builder
  double size() const {
    double n = 0;
    for (auto& f : files) n += f.size;
    return n;
  }
};

// false when the file does not have the catalog's shape
bool readCatalog(const Json& j, std::vector<Recipe>& out);
bool catalogNewer(const Json& candidate, const Json& current);
struct Speed { std::string value, label; };
Speed speedOf(const Recipe& r);
double speedNumber(const Recipe& r);
bool isThinking(const Recipe& r);
std::vector<std::string> tagsOf(const Recipe& r);
std::string monogramOf(const Recipe& r);
bool isModelId(std::string_view id);
bool safeFileName(std::string_view name);
// ---- does it fit this PC
struct Budget { double dedicatedGB, sharedGB, usableGB, budgetGB; };
std::optional<Budget> gpuBudget(double dedicatedMiB, double memoryGB);
struct Fit {
  enum Status{full, reduced, tooBig, unknown}
  status = unknown;
  int context = 0;
  double needGB = kNone;
};

double memoryAt(const Recipe& r, int context);
Fit recipeFit(const Recipe& r, const std::optional<Budget>& b);
bool fitsThisPc(const Recipe& r, const std::vector<Recipe>& all, const std::optional<Budget>& b);
std::string fmtGB(double bytes);
std::string fmtSpeed(double bytesPerSecond);
std::string fmtEta(double seconds);
// ---- loading models: one swap slot, always-on models stay
struct Loaded { std::string id, mode; };
std::vector<std::string> planLoad(const std::string& id, const std::string& mode,
    const std::vector<Loaded>& loaded, int slots);
// ---- dashboard
struct Together {
  std::vector<std::string> ids;
  double totalGB = kNone;
};

// the smallest first, until the budget is full
Together togetherCombo(const std::vector<const Recipe*>& recipes, const std::optional<Budget>& b);
std::vector<std::string> servicesLoaded(const Json& health);
// ---- deploy: who can repair a build
struct Builder {
  std::string id, score;
  bool agent = false;
  double ratio = 0;
};

// best first, only measured ones that fit
std::vector<Builder> recommendBuilders(const std::vector<Recipe>& all, const std::optional<Budget>& b);
struct ModelGroup {
  std::string label;
  std::vector<std::string> models;
};

std::vector<ModelGroup> groupCopilotModels(const std::vector<std::string>& ids);
// ---- settings per model
struct UserSetting {
  const char* key, *label, *help;
  int minBuild;
};

extern const UserSetting kUserSettings[10];
const UserSetting* userSetting(std::string_view key);
struct Checked {
  bool ok = false;
  Json value;
  std::string error;
};

Checked checkSetting(std::string_view key, const Json& value);
Json jsNumber(std::string_view typed);  // as JavaScript's Number(): NaN when it is not one
struct Thinking {
  enum Mode{none, always, switchable}
  mode = none;
  std::vector<std::string> efforts;
  bool zeroLimit = true, offByBudget = false;
  bool measured = false;  // the catalog says so; otherwise it was read from the model's template
};

// `props`: what the engine says about the model, for the ones the catalog says nothing about.
Thinking thinkingOf(const Json& catalog, const Json& props = {});
std::vector<int> contextOptions(const Recipe& r, const std::optional<Budget>& b);
std::string recommendedLabel(const Json& preset, std::string_view key);
int engineBuild(std::string_view version);  // -1: not in there
// ---- chats, in the same file format as the Electron app
struct Timings {
  double predictedPerSecond = kNone, promptPerSecond = kNone, predictedTokens = kNone, promptTokens = kNone,
      draftN = kNone, draftAccepted = kNone, cachedTokens = kNone;
  bool any() const;
};

struct Image {
  std::string mediaType, dataUrl;
  explicit operator bool() const { return !dataUrl.empty(); }
};

struct ChatSettings {
  std::string systemPrompt;
  double temperature = kNone, maxTokens = kNone;
  std::optional<bool> thinking = {};
};  // thinking: empty is the model's own way

struct Message {
  std::string id;
  bool user = false;
  std::string content, reasoning;
  Image image;
  Timings timings;
  std::string finish;
  bool stopped = false;
  std::string error, createdAt;
};

struct Chat {
  std::string id, title, modelId, createdAt, updatedAt;
  ChatSettings settings;
  std::vector<Message> messages;
};

struct Summary { std::string id, title, modelId, updatedAt, search; };
bool isChatId(std::string_view id);
bool readChat(const Json& j, Chat& out);
Json writeChat(const Chat& c);
Summary summaryOf(const Chat& c);
void sortSummaries(std::vector<Summary>& list);
std::string titleFromMessage(std::string_view text, bool image);
ChatSettings settingsForModel(const ChatSettings& now, const Recipe* previous, const Recipe* next);
Json completionBody(const std::string& model, const ChatSettings& s, const std::vector<Message>& messages);
std::string exportMarkdown(const Chat& c);
std::string exportFileName(std::string_view title);
struct Hud {
  std::string generation, prompt, tokens, drafts, cache;
  bool empty = true;
};

Hud hudText(const Timings& t);
// from the file's first bytes; empty when not an accepted picture
std::string imageType(std::string_view bytes);
std::string base64(std::string_view bytes);
std::string unbase64(std::string_view text);
// ---- markdown
struct Inline {
  enum Kind{text, code, strong, em, link}
  kind = text;
  std::string s, href;
  std::vector<Inline> kids;
};

using Inlines = std::vector<Inline>;
struct Block {
  enum Kind{heading, paragraph, list, quote, code, table, rule}
  kind = paragraph;
  int level = 0;
  bool ordered = false;
  Inlines inlines;
  std::vector<Inlines> items;
  std::vector<std::vector<Inlines>> rows;
  std::string language, body;
};

std::vector<Block> parseMarkdown(std::string_view text);
struct Token {
  enum Kind{plain, keyword, string, comment, number}
  kind;
  std::string s;
};

std::vector<Token> highlight(std::string_view code, std::string_view language);
// ---- command palette
struct PaletteItem {
  std::string id, title, hint;
  bool page = false;
};

std::vector<PaletteItem> rankPalette(std::string_view query, const std::vector<PaletteItem>& items);
}  // namespace app
