// Build launch rules and the wire shapes the page draws: calls, arguments, JSONL events, report lists.
#include "build/events.h"

#include <algorithm>
#include <cmath>
#include <string>
#include <vector>

#include "logic.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {
namespace deploy {

// ---- small text helpers

bool isDigits(const string& s) {
  if (s.empty()) return false;
  for (char c : s) {
    if (c < '0' || c > '9') return false;
  }
  return true;
}

string normUrl(const string& url) {
  string out = app::trim(url);
  while (!out.empty() && out.back() == '/') out.pop_back();
  return app::lower(out);
}

bool endsWith(const string& s, const string& end) {
  return s.size() >= end.size() && s.compare(s.size() - end.size(), end.size(), end) == 0;
}

// Compact JSON for details: one line, at most max characters.
string clip(const string& text, size_t max) {
  string flat;
  bool space = true;
  for (char c : text) {
    const bool white = c == ' ' || c == '\t' || c == '\n' || c == '\r';
    if (white) {
      if (!space) flat += ' ';
      space = true;
    } else {
      flat += c;
      space = false;
    }
  }
  while (!flat.empty() && flat.back() == ' ') flat.pop_back();
  if (flat.size() <= max) return flat;
  while (max && (flat[max] & 0xC0) == 0x80) max--;  // never through the middle of a character
  return flat.substr(0, max) + "...";
}

bool isRecord(const Json& v) { return v.is(Json::Object); }

long long intOr(const Json& v, long long fallback) {
  if (!v.is(Json::Number)) return fallback;
  const double n = v.number();
  if (n < -9e15 || n > 9e15 || n != std::floor(n)) return fallback;
  return static_cast<long long>(n);
}

string optString(const Json& v) { return v.is(Json::String) ? v.string() : string(); }

bool optNumber(const Json& v, double& out) {
  if (!v.is(Json::Number) || !std::isfinite(v.number())) return false;
  out = v.number();
  return true;
}

Json scalarMap(const Json& value) {
  Json out = Json::object();
  if (!isRecord(value)) return out;
  for (const auto& [key, item] : value.members()) {
    if (item.is(Json::Number) || item.is(Json::String) || item.is(Json::Bool)) out.set(key, item);
  }
  return out;
}

// ---- launch rules

bool wholeNumber(const Json& value, long long& out) {
  if (value.is(Json::Number)) {
    const double n = value.number();
    if (n < 0 || n > 9007199254740991.0 || n != std::floor(n)) return false;
    out = static_cast<long long>(n);
    return true;
  }
  if (!value.is(Json::String)) return false;
  const string s = app::trim(value.string());
  if (!isDigits(s) || s.size() > 16) return false;
  try {
    const long long n = std::stoll(s);
    if (n < 0) return false;
    out = n;
    return true;
  } catch (...) {
    return false;
  }
}

string validModelId(const Json& value) {
  if (!value.is(Json::String)) return {};
  const string model = app::trim(value.string());
  if (model.empty() || model.size() > 200 || model[0] == '-') return {};
  for (char c : model) {
    const bool ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
                    c == '.' || c == '_' || c == ':' || c == '+' || c == '@' || c == '/' || c == '-';
    if (!ok) return {};
  }
  return model;
}

string validRecipeId(const Json& value, const vector<string>& known) {
  if (!value.is(Json::String)) return {};
  const string& id = value.string();
  if (id.empty() || id.size() > 200) return {};
  for (char c : id) {
    const bool ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
                    c == '.' || c == '_' || c == '-';
    if (!ok) return {};
  }
  return std::find(known.begin(), known.end(), id) != known.end() ? id : string();
}

string safeReportName(const Json& value) {
  if (!value.is(Json::String)) return {};
  const string& file = value.string();
  if (file.empty() || file.size() > 260) return {};
  for (char c : file) {
    const bool ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
                    c == '.' || c == '_' || c == '-';
    if (!ok) return {};
  }
  if (!endsWith(file, ".json")) return {};
  if (file == ".json") return {};
  return file;
}

// ---- build events

bool validGateId(const string& id) {
  if (id.empty() || id.size() > 32 || !(id[0] >= 'a' && id[0] <= 'z')) return false;
  for (char c : id) {
    const bool ok = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-';
    if (!ok) return false;
  }
  return true;
}

namespace {

bool validGateStatus(const Json& value) {
  const string& s = value.string();
  return s == "pass" || s == "warn" || s == "fail" || s == "skip";
}

}  // namespace

Json parseGateResult(const Json& value) {
  if (!isRecord(value)) return {};
  if (!value["id"].is(Json::String) || value["id"].string().empty()) return {};
  if (!validGateStatus(value["status"])) return {};
  double duration = 0;
  optNumber(value["durationMs"], duration);
  return Json::object({{"id", value["id"]},
                       {"status", value["status"]},
                       {"measured", scalarMap(value["measured"])},
                       {"threshold", scalarMap(value["threshold"])},
                       {"detail", value["detail"].is(Json::String) ? value["detail"] : Json("")},
                       {"durationMs", duration}});
}

Json parseGateReport(const Json& value) {
  if (!isRecord(value)) return {};
  if (!value["recipe"].is(Json::String) || value["recipe"].string().empty()) return {};
  if (!value["startedAt"].is(Json::String) || !value["finishedAt"].is(Json::String)) return {};
  if (!value["pass"].is(Json::Bool)) return {};
  if (!value["gates"].is(Json::Array)) return {};
  Json gates = Json::array();
  for (const Json& gate : value["gates"].items()) {
    const Json parsed = parseGateResult(gate);
    if (parsed) gates.push(parsed);
  }
  return Json::object({{"recipe", value["recipe"]},
                       {"startedAt", value["startedAt"]},
                       {"finishedAt", value["finishedAt"]},
                       {"gates", gates},
                       {"pass", value["pass"]}});
}

Json parseBuildProgress(const Json& value) {
  if (!isRecord(value)) return {};
  const string& scope = value["scope"].string();
  if (scope != "download" && scope != "agent") return {};
  Json progress = Json::object({{"scope", scope}});
  if (value["label"].is(Json::String)) progress.set("label", value["label"]);
  double n = 0;
  if (optNumber(value["done"], n)) progress.set("done", n);
  if (optNumber(value["total"], n)) progress.set("total", n);
  if (optNumber(value["rate"], n)) progress.set("rate", n);
  if (optNumber(value["budgetMs"], n)) progress.set("budgetMs", n);
  if (value["state"].is(Json::String)) progress.set("state", value["state"]);
  return progress;
}

Json parseGateProgress(const Json& value) {
  if (!isRecord(value)) return {};
  if (!value["id"].is(Json::String) || !validGateId(value["id"].string())) return {};
  const string& status = value["status"].string();
  if (status != "start" && status != "pass" && status != "warn" && status != "fail" && status != "skip") return {};
  const long long index = intOr(value["index"], -1), total = intOr(value["total"], 0);
  if (index < 0 || total <= 0 || index >= total) return {};
  Json progress = Json::object(
      {{"id", value["id"]}, {"status", value["status"]}, {"index", index}, {"total", total}});
  double n = 0;
  if (optNumber(value["durationMs"], n)) progress.set("durationMs", n);
  if (value["detail"].is(Json::String)) {
    string detail = value["detail"].string();
    if (detail.size() > kGateDetailCap) detail = detail.substr(0, kGateDetailCap) + "\xE2\x80\xA6";
    progress.set("detail", detail);
  }
  if (optNumber(value["elapsedSec"], n)) progress.set("elapsedSec", n);
  return progress;
}

Json parseBuildEvent(const Json& value) {
  if (!isRecord(value) || !value["type"].is(Json::String) || !value["at"].is(Json::String)) return {};
  const string& type = value["type"].string();
  const Json& at = value["at"];
  if (type == "step") {
    if (!value["step"].is(Json::String) || value["step"].string().empty()) return {};
    const string& status = value["status"].string();
    if (status != "start" && status != "ok" && status != "fail") return {};
    Json event =
        Json::object({{"type", "step"}, {"at", at}, {"step", value["step"]}, {"status", value["status"]}});
    if (value["detail"].is(Json::String)) event.set("detail", value["detail"]);
    return event;
  }
  if (type == "gate") {
    const Json gate = parseGateProgress(value);
    if (!gate) return {};
    return Json::object({{"type", "gate"}, {"at", at}, {"gate", gate}});
  }
  if (type == "gates") {
    const Json report = parseGateReport(value["report"]);
    if (!report) return {};
    return Json::object({{"type", "gates"}, {"at", at}, {"report", report}});
  }
  if (type == "agent") {
    const long long attempt = intOr(value["attempt"], -1);
    if (attempt < 0) return {};
    const string& status = value["status"].string();
    if (status != "start" && status != "done" && status != "error") return {};
    Json event = Json::object(
        {{"type", "agent"}, {"at", at}, {"attempt", attempt}, {"status", value["status"]}});
    if (value["summary"].is(Json::String)) event.set("summary", value["summary"]);
    double calls = 0;
    if (optNumber(value["toolCalls"], calls) && calls >= 0) event.set("toolCalls", calls);
    return event;
  }
  if (type == "progress") {
    const Json progress = parseBuildProgress(value);
    if (!progress) return {};
    return Json::object({{"type", "progress"}, {"at", at}, {"progress", progress}});
  }
  if (type == "rollback") {
    const long long reverted = intOr(value["reverted"], -1);
    if (reverted < 0) return {};
    return Json::object({{"type", "rollback"}, {"at", at}, {"reverted", reverted}});
  }
  if (type == "done") {
    if (!value["pass"].is(Json::Bool) || !value["summary"].is(Json::String)) return {};
    Json report;
    if (value["report"].is(Json::Object)) report = parseGateReport(value["report"]);
    return Json::object(
        {{"type", "done"}, {"at", at}, {"pass", value["pass"]}, {"summary", value["summary"]}, {"report", report}});
  }
  return {};
}

bool parseBuildEventLine(const string& line, Json& out) {
  string text = line;
  while (!text.empty() && (text.back() == '\r' || text.back() == '\n')) text.pop_back();
  const string stripped = app::trim(text);
  if (!stripped.empty() && stripped.substr(0, 3) == "\xEF\xBB\xBF") text = stripped.substr(3);
  else text = stripped;
  if (text.empty()) return false;
  Json value;
  if (!Json::parse(text, value)) return false;
  out = parseBuildEvent(value);
  return static_cast<bool>(out);
}

Json summarizeReport(const string& file, const string& text) {
  if (safeReportName(Json(file)).empty()) return {};
  Json value;
  if (!Json::parse(text, value)) return {};
  const Json report = parseGateReport(value);
  if (!report) return {};
  return Json::object({{"file", file},
                       {"recipe", report["recipe"]},
                       {"startedAt", report["startedAt"]},
                       {"finishedAt", report["finishedAt"]},
                       {"pass", report["pass"]}});
}

vector<Json> sortReports(vector<Json> items) {
  std::sort(items.begin(), items.end(), [](const Json& a, const Json& b) {
    const string& fa = a["finishedAt"].string();
    const string& fb = b["finishedAt"].string();
    if (fa != fb) return fa > fb;
    return a["file"].string() > b["file"].string();
  });
  return items;
}

}  // namespace deploy
}  // namespace core
