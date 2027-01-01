// Readers for what the Monitor shows.
#include "monitor_rules.h"

#include <cmath>
#include <functional>

#include "logic.h"
#include "pattern.h"

using std::string;
using std::vector;

namespace core {
namespace monitor_rules {

namespace {

bool hasMember(const Json& j, const char* key) {
  if (!j.is(Json::Object)) return false;
  for (const auto& [name, value] : j.members()) {
    if (name == key) return true;
  }
  return false;
}

// JavaScript's Number() for the small integers this file reads: empty is 0.
double jsNumber(const string& text) {
  const string t = app::trim(text);
  if (t.empty()) return 0;
  try {
    size_t at = 0;
    const double v = std::stod(t, &at);
    if (at != t.size()) return std::numeric_limits<double>::quiet_NaN();
    return v;
  } catch (...) {
    return std::numeric_limits<double>::quiet_NaN();
  }
}

// [N/A], [Not Supported], [Insufficient Permissions], [Unknown Error], in any case.
bool isNaToken(const string& text) {
  string t = app::lower(app::trim(text));
  if (t.empty()) return true;
  if (t.size() >= 2 && t.front() == '[' && t.back() == ']') t = app::trim(t.substr(1, t.size() - 2));
  string packed;
  for (const char c : t) {
    if (c != ' ' && c != '\t') packed += c;
  }
  return packed == "n/a" || packed == "na" || packed == "notsupported" || packed == "insufficientpermissions" ||
         packed == "unknownerror";
}

string metricNote(const string& raw, const string& label) {
  const string text = app::trim(raw);
  if (isNaToken(text)) return "nvidia-smi did not report " + label + ".";
  return "nvidia-smi returned \"" + text + "\" for " + label + ", which is not a number.";
}

Json emptyGpu(const string& unavailable) {
  return Json::object({{"name", Json()},
                       {"driver", Json()},
                       {"utilization", Json()},
                       {"memoryUsedMiB", Json()},
                       {"memoryTotalMiB", Json()},
                       {"temperatureC", Json()},
                       {"powerW", Json()},
                       {"unavailable", unavailable.empty() ? Json() : Json(unavailable)},
                       {"notes", Json::object()}});
}

string fieldKey(const string& field) {
  if (field == "utilization.gpu") return "utilization";
  if (field == "memory.used") return "memoryUsedMiB";
  if (field == "memory.total") return "memoryTotalMiB";
  if (field == "temperature.gpu") return "temperatureC";
  if (field == "power.draw") return "powerW";
  if (field == "name") return "name";
  if (field == "driver_version") return "driver";
  return {};
}

bool isRecord(const Json& j) { return j.is(Json::Object); }

void pushLoaded(Json& names, const Json& name) {
  if (!name.is(Json::String) || app::trim(name.string()).empty()) return;
  for (const Json& have : names.items()) {
    if (have.string() == name.string()) return;
  }
  names.push(name);
}

}  // namespace

vector<string> splitCsv(const string& line) {
  vector<string> out;
  string cur;
  bool quoted = false;
  for (size_t i = 0; i < line.size(); i++) {
    const char c = line[i];
    if (quoted) {
      if (c == '"') {
        if (i + 1 < line.size() && line[i + 1] == '"') {
          cur += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cur += c;
      }
    } else if (c == '"') {
      quoted = true;
    } else if (c == ',') {
      out.push_back(app::trim(cur));
      cur.clear();
    } else {
      cur += c;
    }
  }
  out.push_back(app::trim(cur));
  return out;
}

Json parseMetric(const string& raw) {
  const string text = app::trim(raw);
  if (isNaToken(text)) return {};
  string bare;
  vector<string> kept;
  string word;
  const auto flush = [&] {
    const string low = app::lower(word);
    if (!word.empty() && low != "mib" && low != "gib" && low != "mb" && low != "gb" && low != "w" && low != "c")
      kept.push_back(word);
    word.clear();
  };
  for (const char c : text) {
    if (c == '%') continue;
    if (c == ' ' || c == '\t') {
      flush();
    } else {
      word += c;
    }
  }
  flush();
  for (size_t i = 0; i < kept.size(); i++) {
    if (i) bare += ' ';
    bare += kept[i];
  }
  // The degree sign is multi-byte UTF-8 (0xC2 0xB0); drop both bytes.
  string stripped;
  for (size_t i = 0; i < bare.size(); i++) {
    if (static_cast<unsigned char>(bare[i]) == 0xC2 && i + 1 < bare.size()
        && static_cast<unsigned char>(bare[i + 1]) == 0xB0) {
      i++;
      continue;
    }
    stripped += bare[i];
  }
  const string t = app::trim(stripped);
  if (isNaToken(t)) return {};
  static const Pattern grouped("\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?"), plain("[+-]?\\d+(?:\\.\\d+)?");
  string normalized;
  if (grouped.is(t)) {
    for (const char c : t) {
      if (c != ',') normalized += c;
    }
  } else {
    normalized = t;
    const size_t at = normalized.find(',');
    if (at != string::npos) normalized[at] = '.';
  }
  if (!plain.is(normalized)) return {};
  try {
    const double v = std::stod(normalized);
    return std::isfinite(v) ? Json(v) : Json();
  } catch (...) {
    return {};
  }
}

Json parseNvidiaSmiCsv(const string& text, const vector<string>& fields) {
  vector<string> lines;
  for (size_t from = 0; from <= text.size();) {
    size_t end = text.find('\n', from);
    if (end == string::npos) end = text.size();
    string line = app::trim(text.substr(from, end - from));
    if (!line.empty() && line.back() == '\r') line.pop_back();
    line = app::trim(line);
    if (!line.empty()) lines.push_back(line);
    from = end + 1;
  }
  string data;
  for (const string& line : lines) {
    if (line.find(',') == string::npos) continue;
    if (app::lower(line).starts_with("failed")) continue;
    const vector<string> parts = splitCsv(line);
    bool header = true;
    for (size_t i = 0; i < fields.size(); i++) {
      const string cell = i < parts.size() ? app::lower(parts[i]) : string();
      if (cell != app::lower(fields[i])) {
        header = false;
        break;
      }
    }
    if (header) continue;
    data = line;
    break;
  }
  if (data.empty()) {
    string reason;
    for (const string& line : lines) {
      if (!app::lower(line).starts_with("failed")) {
        reason = line;
        break;
      }
    }
    if (reason.empty() && !lines.empty()) reason = lines[0];
    if (reason.empty()) reason = "nvidia-smi returned nothing.";
    return emptyGpu(reason);
  }
  const vector<string> parts = splitCsv(data);
  Json reading = emptyGpu({});
  Json notes = Json::object();
  for (size_t i = 0; i < fields.size(); i++) {
    const string key = fieldKey(fields[i]);
    if (key.empty()) continue;
    const string raw = i < parts.size() ? parts[i] : string();
    if (key == "name" || key == "driver") {
      if (isNaToken(raw)) {
        notes.set(key, key == "name" ? "nvidia-smi did not report a graphics card name."
                                      : "nvidia-smi did not report a driver version.");
      } else {
        reading.set(key, raw);
      }
      continue;
    }
    const Json value = parseMetric(raw);
    if (value) {
      reading.set(key, value);
      continue;
    }
    const string label = key == "utilization" ? "utilization"
                         : key == "memoryUsedMiB" ? "memory used"
                         : key == "memoryTotalMiB" ? "memory total" : key == "temperatureC" ? "temperature" : "power";
    const string noteKey = key == "memoryUsedMiB" || key == "memoryTotalMiB" ? "memory"
                           : key == "temperatureC" ? "temperature" : key == "powerW" ? "power" : "utilization";
    const string note = metricNote(raw, label);
    const string have = notes[noteKey].string();
    notes.set(noteKey, have.empty() ? note : have + " " + note);
  }
  reading.set("notes", notes);
  return reading;
}

Json progressPercent(const Json& value) {
  double n = std::numeric_limits<double>::quiet_NaN();
  if (value.is(Json::Number)) {
    n = value.number();
  } else if (value.is(Json::String)) {
    const string t = app::trim(value.string());
    if (t.empty()) return {};
    n = jsNumber(t);
  } else {
    return {};
  }
  if (!std::isfinite(n)) return {};
  if (n >= 0 && n <= 1) return Json(static_cast<double>(std::llround(n * 100)));
  if (n > 1 && n <= 100) return Json(static_cast<double>(std::llround(n)));
  return {};
}

Json loadProgress(const Json& status) {
  const auto none = [] { return Json::object({{"percent", Json()}, {"stage", Json()}}); };
  if (!isRecord(status)) return none();
  const Json& progress = status["progress"];
  if (progress.is(Json::Number) || progress.is(Json::String))
    return Json::object({{"percent", progressPercent(progress)}, {"stage", Json()}});
  if (!isRecord(progress)) return none();
  const Json& current = progress["current"];
  const Json stage = current.is(Json::String) && !app::trim(current.string()).empty() ? current : Json();
  if (hasMember(progress, "value"))
    return Json::object({{"percent", progressPercent(progress["value"])}, {"stage", stage}});
  const Json& done = progress["done"];
  const Json& total = progress["total"];
  if (done.is(Json::Number) && total.is(Json::Number) && total.number() > 0) {
    return Json::object({{"percent", progressPercent(done.number() / total.number())}, {"stage", stage}});
  }
  double have = 0, all = 0;
  int files = 0;
  for (const auto& [name, entry] : progress.members()) {
    if (!isRecord(entry) || !entry["done"].is(Json::Number) || !entry["total"].is(Json::Number)) continue;
    if (entry["total"].number() <= 0) return Json::object({{"percent", Json()}, {"stage", stage}});
    have += entry["done"].number();
    all += entry["total"].number();
    files++;
  }
  if (files == 0 || all <= 0) return none();
  return Json::object({{"percent", progressPercent(have / all)}, {"stage", stage}});
}

Json parseRouterModels(const Json& body, bool healthOk) {
  const Json& data = body["data"];
  if (!data.is(Json::Array)) {
    return Json::object({{"reachable", healthOk},
                         {"healthy", healthOk},
                         {"error", healthOk ? Json("The router /models list was not a model list.") : Json()},
                         {"loaded", Json::array()},
                         {"loading", Json()}});
  }
  Json loaded = Json::array();
  Json loading;
  for (const Json& entry : data.items()) {
    if (!isRecord(entry) || !entry["id"].is(Json::String) || app::trim(entry["id"].string()).empty()) continue;
    const Json& status = entry["status"];
    const Json box = isRecord(status) ? status : Json::object();
    const string value = box["value"].is(Json::String) ? box["value"].string() : string();
    if (value == "loaded" || value == "sleeping") loaded.push(Json::object({{"id", entry["id"]}, {"state", value}}));
    if (value == "loading" && !loading) {
      const Json progress = loadProgress(box);
      loading = Json::object({{"id", entry["id"]}, {"percent", progress["percent"]}, {"stage", progress["stage"]}});
    }
  }
  return Json::object(
      {{"reachable", true}, {"healthy", healthOk}, {"error", Json()}, {"loaded", loaded}, {"loading", loading}});
}

Json parseServicesHealth(const Json& body) {
  const auto none = [] { return Json::object({{"npuReady", Json()}, {"npuError", Json()}, {"loaded", Json::array()}});
      };
  if (!isRecord(body)) return none();
  const Json& npu = body["npu"];
  const Json npuBox = isRecord(npu) ? npu : Json::object();
  const Json& ready = npuBox["ready"];
  const Json& error = npuBox["error"];
  Json loaded = Json::array();
  const Json& cpu = body["cpu_models_loaded"];
  if (isRecord(cpu)) {
    for (const auto& [name, on] : cpu.members()) {
      if (on.is(Json::Bool) && on.boolean()) pushLoaded(loaded, Json(name));
    }
  }
  const Json& speech = npuBox["speech"];
  if (isRecord(speech)) {
    for (const auto& [name, info] : speech.members()) {
      if (isRecord(info) && info["loaded"].is(Json::Bool) && info["loaded"].boolean()) pushLoaded(loaded, Json(name));
    }
  }
  const Json& models = npuBox["models"];
  if (isRecord(models)) {
    for (const auto& [groupName, group] : models.members()) {
      if (!isRecord(group)) continue;
      for (const auto& [name, info] : group.members()) {
        if (isRecord(info) && info["loaded_buckets"].is(Json::Array) && !info["loaded_buckets"].items().empty()) {
          pushLoaded(loaded, Json(name));
        }
      }
    }
  }
  return Json::object({{"npuReady", ready.is(Json::Bool) ? ready : Json()},
                       {"npuError", error.is(Json::String) && !app::trim(error.string()).empty() ? error : Json()},
                       {"loaded", loaded}});
}

Json sumProcessTree(const Json& rows, double root) {
  if (!rows.is(Json::Array)) return {};
  auto at = [&](double pid) -> const Json* {
    for (const Json& row : rows.items()) {
      if (row["pid"].is(Json::Number) && row["pid"].number() == pid) return &row;
    }
    return nullptr;
  };
  if (!at(root)) return {};
  vector<double> seen;
  std::function<double(double)> walk = [&](double pid) -> double {
    for (const double p : seen) {
      if (p == pid) return 0;
    }
    seen.push_back(pid);
    double total = 0;
    if (const Json* self = at(pid)) {
      const double bytes = (*self)["bytes"].number(std::numeric_limits<double>::quiet_NaN());
      if (std::isfinite(bytes) && bytes >= 0) total = bytes;
    }
    for (const Json& row : rows.items()) {
      if (row["parent"].is(Json::Number) && row["parent"].number() == pid && row["pid"].is(Json::Number) &&
          row["pid"].number() != pid) {
        total += walk(row["pid"].number());
      }
    }
    return total;
  };
  return Json(walk(root));
}

}  // namespace monitor_rules
}  // namespace core

