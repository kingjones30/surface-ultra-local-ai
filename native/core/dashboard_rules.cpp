// The Dashboard's rules.
#include "dashboard_rules.h"

#include <algorithm>
#include <cmath>

#include "os.h"

using std::string;
using std::wstring;

namespace dashboard_rules {

namespace {

bool integer(double v) { return std::isfinite(v) && v == std::floor(v); }

double r1(double v) { return std::round(v * 10) / 10; }

}  // namespace

Mode modeOf(const std::map<std::string, std::string>& modes, const std::string& id) {
  const auto found = modes.find(id);
  if (found != modes.end()) {
    if (found->second == "always") return Mode::Always;
    if (found->second == "iced") return Mode::Iced;
  }
  return Mode::Swap;
}

const char* modeName(Mode mode) {
  if (mode == Mode::Always) return "always";
  if (mode == Mode::Iced) return "iced";
  return "swap";
}

int modelsMaxFor(const std::map<std::string, std::string>& modes, const std::vector<std::string>& ids, int most) {
  int always = 0;
  for (const string& id : ids) {
    if (modeOf(modes, id) == Mode::Always) always++;
  }
  return std::max(most, always + 1);
}

double memoryAtRecipe(const FitRecipe& recipe, int context) {
  std::vector<std::pair<int, double>> points;
  for (const auto& [ctx, gb] : recipe.fitGB) {
    if (ctx > 0 && gb > 0) points.push_back({ctx, gb});
  }
  std::sort(points.begin(), points.end());
  if (points.empty()) return context == recipe.ctxSize && recipe.memoryGB > 0 ? recipe.memoryGB : app::kNone;
  for (const auto& [ctx, gb] : points) {
    if (ctx == context) return gb;
  }
  if (points.size() == 1) return app::kNone;
  size_t lo = 0;
  if (context > points.back().first) {
    lo = points.size() - 2;
  } else {
    for (size_t i = 0; i + 1 < points.size(); i++) {
      if (context >= points[i].first && context <= points[i + 1].first) {
        lo = i;
        break;
      }
    }
  }
  // Outside every measured span the line through the nearest two points goes on.
  const auto& [loCtx, loGB] = points[lo];
  const auto& [hiCtx, hiGB] = points[lo + 1];
  return r1(loGB + (hiGB - loGB) / (hiCtx - loCtx) * (context - loCtx));
}

Need needOf(const FitRecipe& recipe, double budgetGB) {
  static const int kContexts[] = {262144, 131072, 65536, 32768};
  Need out;
  if (!std::isfinite(budgetGB) || recipe.ctxSize <= 0) return out;
  const int full = recipe.ctxSize;
  double last = app::kNone;
  // The full context first, then the smaller measured ones, like the preset writer runs it.
  if (true) {
    const double need = memoryAtRecipe(recipe, full);
    if (app::known(need)) {
      if (need <= budgetGB) {
        out.need = need;
        out.status = "full";
        return out;
      }
      last = need;
    }
  }
  for (const int ctx : kContexts) {
    if (ctx >= full) continue;
    const double need = memoryAtRecipe(recipe, ctx);
    if (!app::known(need)) continue;
    if (need <= budgetGB) {
      out.need = need;
      out.status = "reduced";
      return out;
    }
    last = need;
  }
  if (app::known(last)) {
    out.need = last;
    out.status = "too-big";
    return out;
  }
  return out;
}

AlwaysFit checkAlwaysFit(const std::vector<FitRecipe>& recipes, const std::map<std::string, std::string>& modes,
                         double budgetGB) {
  AlwaysFit out;
  out.budgetGB = budgetGB;
  if (!std::isfinite(budgetGB)) {
    out.problem = "This PC's GPU memory budget could not be read, so Always on cannot be checked.";
    return out;
  }
  double alwaysGB = 0, largestSwapGB = 0;
  for (const FitRecipe& recipe : recipes) {
    const Need need = needOf(recipe, budgetGB);
    const Mode mode = modeOf(modes, recipe.id);
    if (mode == Mode::Iced) continue;
    if (mode == Mode::Swap && (!app::known(need.need) || need.status == "unknown" || need.status == "too-big"))
      continue;
    if (!app::known(need.need) || need.status == "unknown") {
      out.problem = "The memory " + recipe.id + " needs is not known, so Always on cannot be checked.";
      return out;
    }
    if (mode == Mode::Always) {
      if (need.status == "too-big") {
        out.alwaysGB = alwaysGB;
        out.problem = recipe.id + " does not fit this PC even on its own (about " + jsNumber(need.need) +
                      " GB at a 32K context, budget " + jsNumber(budgetGB) + " GB).";
        return out;
      }
      alwaysGB = r1(alwaysGB + need.need);
    } else if (need.need > largestSwapGB) {
      largestSwapGB = need.need;
    }
  }
  const double totalGB = r1(alwaysGB + largestSwapGB);
  if (totalGB > budgetGB) {
    out.totalGB = totalGB;
    out.alwaysGB = alwaysGB;
    out.largestSwapGB = largestSwapGB;
    out.problem = "Always-on models plus the largest swap model need about " + jsNumber(totalGB) +
                  " GB, and this PC's budget is " + jsNumber(budgetGB) +
                  " GB. Ice or swap a model first.";
    return out;
  }
  out.ok = true;
  out.totalGB = totalGB;
  out.alwaysGB = alwaysGB;
  out.largestSwapGB = largestSwapGB;
  return out;
}

Together togetherCombo(const std::vector<FitRecipe>& recipes, double budgetGB) {
  Together out;
  if (!std::isfinite(budgetGB)) return out;
  std::vector<std::pair<string, double>> sized;
  for (const FitRecipe& recipe : recipes) {
    const Need need = needOf(recipe, budgetGB);
    if (app::known(need.need)) sized.push_back({recipe.id, need.need});
  }
  std::sort(sized.begin(), sized.end(), [](const auto& a, const auto& b) {
    if (a.second != b.second) return a.second < b.second;
    return a.first < b.first;
  });
  double total = 0;
  for (const auto& [id, need] : sized) {
    if (r1(total + need) > budgetGB) continue;
    total = r1(total + need);
    out.ids.push_back(id);
  }
  out.totalGB = r1(total);
  return out;
}

LoadPlan planLoad(const std::string& targetId, Mode targetMode, const std::vector<Loaded>& loaded, int modelsMax) {
  LoadPlan out;
  size_t others = 0;
  std::vector<string> swaps;
  for (const Loaded& m : loaded) {
    if (m.id == targetId) continue;
    others++;
    if (m.mode == Mode::Swap) swaps.push_back(m.id);
  }
  // A swap model takes the one swap slot; an always-on reload frees it only when every slot is taken.
  if (targetMode != Mode::Swap && static_cast<int>(others) < modelsMax) return out;
  out.unloadFirst = swaps;
  if (out.unloadFirst.empty()) return out;
  string names;
  for (size_t i = 0; i < out.unloadFirst.size(); i++) names += (i ? ", " : "") + out.unloadFirst[i];
  out.reason = names + (out.unloadFirst.size() == 1 ? " is" : " are") + " unloaded first, so " + targetId +
               " takes the swap slot.";
  return out;
}

bool servicesShouldUnload(double needGB, bool hasNeed, double freeGB, bool hasFree,
                          const std::vector<std::string>& servicesLoaded) {
  return hasNeed && hasFree && needGB > freeGB && !servicesLoaded.empty();
}

std::vector<RouterModelState> parseRouterModelStates(const Json& body) {
  std::vector<RouterModelState> out;
  if (!body.is(Json::Object) || !body["data"].is(Json::Array)) return out;
  for (const Json& entry : body["data"].items()) {
    if (!entry.is(Json::Object)) continue;
    if (!entry["id"].is(Json::String) || app::trim(entry["id"].string()).empty()) continue;
    RouterModelState state;
    state.id = entry["id"].string();
    state.state = "listed";
    const Json& status = entry["status"];
    if (status.is(Json::Object)) {
      if (status["value"].is(Json::String)) state.state = status["value"].string();
      for (const char* key : {"error", "failed_reason", "message"}) {
        if (status[key].is(Json::String) && !app::trim(status[key].string()).empty()) {
          state.error = app::trim(status[key].string());
          state.hasError = true;
          break;
        }
      }
      if (status["failed"].is(Json::Bool) && status["failed"].boolean()) {
        state.state = "failed";
        if (!state.hasError) {
          if (status["exit_code"].is(Json::Number)) {
            state.error = "The model process exited with code " + std::to_string(status["exit_code"].integer()) + ".";
          } else {
            state.error = "The model failed to load.";
          }
          state.hasError = true;
        }
      }
    }
    out.push_back(std::move(state));
  }
  return out;
}

std::vector<PromSample> parsePrometheus(const std::string& text) {
  std::vector<PromSample> out;
  for (size_t from = 0; from <= text.size();) {
    size_t end = text.find('\n', from);
    if (end == string::npos) end = text.size();
    string line = app::trim(text.substr(from, end - from));
    from = end + 1;
    if (line.empty() || line.front() == '#') continue;
    // name{labels} value, labels optional, value plain or scientific.
    size_t nameEnd = 0;
    while (nameEnd < line.size() &&
           ((line[nameEnd] >= 'a' && line[nameEnd] <= 'z') || (line[nameEnd] >= 'A' && line[nameEnd] <= 'Z') ||
            (line[nameEnd] >= '0' && line[nameEnd] <= '9') || line[nameEnd] == '_' || line[nameEnd] == ':'))
      nameEnd++;
    if (nameEnd == 0) continue;
    PromSample sample;
    sample.name = line.substr(0, nameEnd);
    size_t at = nameEnd;
    if (at < line.size() && line[at] == '{') {
      const size_t close = line.find('}', at);
      if (close == string::npos) continue;
      const string labels = line.substr(at + 1, close - at - 1);
      for (size_t l = 0; l <= labels.size();) {
        size_t comma = labels.find(',', l);
        if (comma == string::npos) comma = labels.size();
        const string pair = labels.substr(l, comma - l);
        l = comma + 1;
        const size_t eq = pair.find('=');
        if (eq == string::npos) continue;
        // One leading and one trailing quote go, separately.
        string value = app::trim(pair.substr(eq + 1));
        if (!value.empty() && value.front() == '"') value.erase(value.begin());
        if (!value.empty() && value.back() == '"') value.pop_back();
        sample.labels[app::trim(pair.substr(0, eq))] = value;
      }
      at = close + 1;
    }
    // Only -12, 1.5 and 2e-3 forms are numbers: no hex, no inf, no thousands commas, no lonely dot.
    const string number = app::trim(line.substr(at));
    size_t pos = 0;
    if (pos < number.size() && number[pos] == '-') pos++;
    size_t head = 0;
    while (pos < number.size() && number[pos] >= '0' && number[pos] <= '9') {
      pos++;
      head++;
    }
    if (head == 0) continue;
    if (pos < number.size() && number[pos] == '.') {
      size_t frac = 0;
      pos++;
      while (pos < number.size() && number[pos] >= '0' && number[pos] <= '9') {
        pos++;
        frac++;
      }
      if (frac == 0) continue;
    }
    if (pos < number.size() && (number[pos] == 'e' || number[pos] == 'E')) {
      size_t exp = pos + 1;
      if (exp < number.size() && (number[exp] == '+' || number[exp] == '-')) exp++;
      size_t expDigits = 0;
      while (exp < number.size() && number[exp] >= '0' && number[exp] <= '9') {
        exp++;
        expDigits++;
      }
      if (expDigits == 0) continue;
      pos = exp;
    }
    if (pos != number.size()) continue;
    char* parsedEnd = nullptr;
    const double value = strtod(number.c_str(), &parsedEnd);
    if (!std::isfinite(value)) continue;
    sample.value = value;
    out.push_back(std::move(sample));
  }
  return out;
}

ModelAnalytics analyticsFromModelMetrics(const std::string& text) {
  ModelAnalytics out;
  std::map<string, double> byName;
  for (const PromSample& sample : parsePrometheus(text)) byName[sample.name] = sample.value;
  const auto get = [&](const char* name) {
    const auto found = byName.find(name);
    return found == byName.end() ? app::kNone : found->second;
  };
  const double gauge = get("llamacpp:predicted_tokens_seconds");
  const double predicted = get("llamacpp:tokens_predicted_total");
  const double seconds = get("llamacpp:tokens_predicted_seconds_total");
  if (std::isfinite(gauge) && gauge > 0) {
    out.tokensPerSec = r1(gauge);
  } else if (std::isfinite(predicted) && predicted > 0 && std::isfinite(seconds) && seconds > 0) {
    out.tokensPerSec = r1(predicted / seconds);
  }
  return out;
}

double tokensPerSecFromSlots(const Json& body) {
  if (!body.is(Json::Array)) return app::kNone;
  for (const Json& slot : body.items()) {
    if (!slot.is(Json::Object)) continue;
    const Json& timings = slot["timings"];
    if (!timings.is(Json::Object)) continue;
    const Json& speed = timings["predicted_per_second"];
    if (speed.is(Json::Number) && std::isfinite(speed.number()) && speed.number() > 0) return r1(speed.number());
  }
  return app::kNone;
}

std::string lastRouterLogError(const std::string& logText, const std::string& id) {
  string found;
  for (size_t from = 0; from <= logText.size();) {
    size_t end = logText.find('\n', from);
    if (end == string::npos) end = logText.size();
    string line = logText.substr(from, end - from);
    from = end + 1;
    if (!line.empty() && line.back() == '\r') line.pop_back();
    const string folded = app::lower(line), want = app::lower(id);
    // The whole id only: "x" never matches "x-fast".
    bool named = false;
    for (size_t at = folded.find(want); at != string::npos; at = folded.find(want, at + 1)) {
      const bool left = at == 0 || !(folded[at - 1] == '.' || folded[at - 1] == '_' || folded[at - 1] == '-' ||
                                    (folded[at - 1] >= 'a' && folded[at - 1] <= 'z') ||
                                    (folded[at - 1] >= '0' && folded[at - 1] <= '9'));
      const size_t after = at + want.size();
      const bool right = after >= folded.size()
          || !(folded[after] == '.' || folded[after] == '_' || folded[after] == '-'
              || (folded[after] >= 'a' && folded[after] <= 'z') || (folded[after] >= '0' && folded[after] <= '9'));
      if (left && right) {
        named = true;
        break;
      }
    }
    if (!named) continue;
    if (folded.find("fail") == string::npos && folded.find("error") == string::npos &&
        folded.find("exited with status") == string::npos)
      continue;
    found = app::trim(line);
  }
  // Like the page's slice: at most 300 units, never half a character.
  return app::cutUnits(found, 300);
}

std::string writeModesFile(const std::wstring& repoRoot, const std::map<std::string, std::string>& modes) {
  Json kept = Json::object();
  for (const auto& [id, mode] : modes) {
    if (mode == "always" || mode == "iced") kept.set(id, mode);
  }
  const string text = kept.dump(2) + "\n";
  const wstring file = os::join(repoRoot, L"config\\model-modes.json");
  string have;
  if (os::readFile(file, have, 1 << 20) && have == text) return {};
  if (!os::makeFolders(os::parent(file))) return "The model modes could not be saved: " + os::errorText();
  const wstring tmp = file + L".tmp-" + std::to_wstring(GetCurrentProcessId());
  if (!os::writeFile(tmp, text)) return "The model modes could not be saved: " + os::errorText();
  if (!os::move(tmp, file)) return "The model modes could not be saved: " + os::errorText();
  return {};
}

bool validRecipeId(std::string_view id) {
  if (id.empty() || id.size() > 81) return false;
  const char first = id.front();
  if (!((first >= 'a' && first <= 'z') || (first >= '0' && first <= '9'))) return false;
  for (const char c : id) {
    const bool ok = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-';
    if (!ok) return false;
  }
  return true;
}

std::string jsNumber(double value) {
  if (!std::isfinite(value)) return "null";
  if (value == std::floor(value) && std::fabs(value) < 1e15) {
    char out[32];
    snprintf(out, sizeof out, "%lld", static_cast<long long>(value));
    return out;
  }
  char out[32];
  snprintf(out, sizeof out, "%.10g", value);
  return out;
}

}  // namespace dashboard_rules
