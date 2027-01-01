// Reads and writes speed runs: the script's output, the saved list, CSV and Markdown.
#include "bench_rules.h"

#include <algorithm>
#include <cmath>

#include "core.h"
#include "logic.h"
#include "pattern.h"

using std::string;
using std::vector;
using std::wstring;

namespace core {
namespace bench_rules {

namespace {

bool hasMember(const Json& j, const string& key) {
  for (const auto& [name, value] : j.members()) {
    if (name == key) return true;
  }
  return false;
}

bool plainIdChar(char c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '.' || c == '-';
}

Json emptyKind(const Json& error) {
  return Json::object({{"genTokS", Json()}, {"promptTokS", Json()}, {"samples", Json::array()}, {"draftAccept", Json()},
      {"error", error}});
}

bool isKindValue(const Json& v) {
  if (!v.is(Json::Object)) return false;
  const Json& gen = v["genTokS"];
  const Json& prompt = v["promptTokS"];
  const Json& samples = v["samples"];
  const Json& draft = v["draftAccept"];
  const Json& error = v["error"];
  if (!gen.is(Json::Null) && !gen.is(Json::Number)) return false;
  if (!prompt.is(Json::Null) && !prompt.is(Json::Number)) return false;
  if (!samples.is(Json::Array)) return false;
  if (!draft.is(Json::Null) && !draft.is(Json::Number)) return false;
  if (!error.is(Json::Null) && !error.is(Json::String)) return false;
  return true;
}

string cell(const Json& value) {
  if (!value) return {};
  const string text = value.is(Json::String) ? value.string() : value.dump();
  if (text.find_first_of(",\"\r\n") == string::npos) return text;
  string out = "\"";
  for (const char c : text) {
    if (c == '"') out += "\"\"";
    else out += c;
  }
  return out + "\"";
}

Json kindCells(const Json& kind) {
  if (!kind || !isKindValue(kind) || kind["error"]) return Json::array({Json(), Json(), Json()});
  const Json& draft = kind["draftAccept"];
  Json pct;
  if (draft.is(Json::Number)) pct = static_cast<double>(std::llround(draft.number() * 1000)) / 10;
  return Json::array({kind["genTokS"], kind["promptTokS"], pct});
}

}  // namespace

bool isKindName(const string& name) { return name == "prose" || name == "codeEdit" || name == "longPrompt"; }

Json parsePrintedNumber(const string& raw, bool integer) {
  static const Pattern grouped("\\d{1,3}(?:[.,]\\d{3})+"), commas("\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?"),
      dots("\\d{1,3}(?:\\.\\d{3})+(?:,\\d+)?"), plain("[+-]?\\d+(?:\\.\\d+)?");
  string text = raw;
  const auto drop = [&](const char* these) {
    std::erase_if(text, [&](char c) { return std::strchr(these, c) != nullptr; });
  };
  drop(" \t\n\r");
  if (integer && grouped.is(text)) drop(".,");
  else if (commas.is(text)) drop(",");
  else if (dots.is(text)) drop(".");
  if (const size_t comma = text.find(','); comma != string::npos) text[comma] = '.';
  if (!plain.is(text)) return {};
  const double value = strtod(text.c_str(), nullptr);
  return std::isfinite(value) ? Json(value) : Json();
}

Json parseBenchOutput(const string& text) {
  static const Pattern colours("\\x1B\\[[0-9;]*m"), failed("(?i)(\\w+)\\s+request failed\\s*"),
      result("(?i)(\\w+)\\s+gen\\s+(\\S+)\\s+tok/s\\s+\\(([^)]*)\\)\\s+prompt\\s+(\\S+)\\s+tok/s(?:\\s+draft accept\\s+(\\S+?)\\s*%)?\\s*"),
      runError("(?i)router is not running|has no model named|request failed");
  const string clean = colours.replaceAll(text, "");
  Json kinds = Json::object();
  Json error;
  for (size_t from = 0; from <= clean.size();) {
    size_t end = clean.find('\n', from);
    if (end == string::npos) end = clean.size();
    string line = app::trim(clean.substr(from, end - from));
    if (!line.empty() && line.back() == '\r') line.pop_back();
    line = app::trim(line);
    from = end + 1;
    if (line.empty()) continue;
    if (const auto m = failed.whole(line); m && isKindName(m->groups[0])) {
      kinds.set(m->groups[0], emptyKind("request failed"));
      continue;
    }
    if (const auto m = result.whole(line); m && isKindName(m->groups[0])) {
      Json samples = Json::array();
      const string& inner = m->groups[2];
      for (size_t part = 0; part <= inner.size();) {
        size_t cut = inner.find('/', part);
        if (cut == string::npos) cut = inner.size();
        const Json n = parsePrintedNumber(inner.substr(part, cut - part), true);
        if (n) samples.push(n);
        part = cut + 1;
      }
      Json draft = parsePrintedNumber(m->groups[4], false);
      kinds.set(m->groups[0],
                Json::object({{"genTokS", parsePrintedNumber(m->groups[1], false)},
                              {"promptTokS", parsePrintedNumber(m->groups[3], true)},
                              {"samples", samples},
                              {"draftAccept", draft ? Json(draft.number() / 100) : Json()},
                              {"error", Json()}}));
      continue;
    }
    if (!error && runError.in(line) && !result.is(line)) error = line;
  }
  return Json::object({{"kinds", kinds}, {"error", error}});
}

Json parseExpectedTokS(const Json& json) {
  if (!json.is(Json::Object)) return Json::object({{"ok", false}, {"error", "The standard file is not an object."}});
  if (!hasMember(json, "expectedTokS")) return Json::object({{"ok", true}, {"expected", Json::object()}});
  const Json& block = json["expectedTokS"];
  if (!block.is(Json::Object)) return Json::object({{"ok", false}, {"error", "expectedTokS is not an object."}});
  Json expected = Json::object();
  for (const auto& [key, value] : block.members()) {
    if (!isKindName(key)) continue;
    if (!value.is(Json::Number) || !std::isfinite(value.number())) {
      return Json::object({{"ok", false}, {"error", "expectedTokS." + key + " is not a number."}});
    }
    expected.set(key, value);
  }
  return Json::object({{"ok", true}, {"expected", expected}});
}

string runId(const string& at, const string& recipe) {
  string stamp;
  for (const char c : at) stamp += (c == ':' || c == '.') ? '-' : c;
  string safe;
  for (const char c : recipe) {
    if (plainIdChar(c)) safe += c;
  }
  return stamp + "-" + safe;
}

Json kindGen(const Json& run, const string& kind) {
  const Json& value = run["kinds"][kind]["genTokS"];
  return value.is(Json::Number) && std::isfinite(value.number()) ? value : Json();
}

Json latestByRecipe(const Json& runs) {
  Json out = Json::array();
  vector<string> order;
  for (const Json& run : runs.items()) {
    const string recipe = run["recipe"].string();
    auto at = std::find(order.begin(), order.end(), recipe);
    if (at == order.end()) {
      order.push_back(recipe);
      out.push(run);
    } else {
      out.items()[static_cast<size_t>(at - order.begin())] = run;
    }
  }
  return out;
}

Json historyPoints(const Json& runs, const string& recipe, const string& kind) {
  Json out = Json::array();
  for (const Json& run : runs.items()) {
    if (run["recipe"].string() != recipe) continue;
    const Json value = kindGen(run, kind);
    if (!value) continue;
    const double at = app::parseDate(run["at"].string());
    if (!app::known(at)) continue;
    out.push(Json::object({{"at", at}, {"value", value}}));
  }
  return out;
}

Json compareKind(const Json& runs, const Json& expected, const string& kind) {
  Json out = Json::array();
  const Json latest = latestByRecipe(runs);
  for (const Json& run : latest.items()) {
    const Json& documented = expected[run["recipe"].string()][kind];
    out.push(Json::object({{"recipe", run["recipe"]},
                           {"measured", kindGen(run, kind)},
                           {"documented",
                            documented.is(Json::Number) && std::isfinite(documented.number()) ? documented : Json()}}));
  }
  return out;
}

bool isBenchRun(const Json& value) {
  if (!value.is(Json::Object)) return false;
  if (!value["id"].is(Json::String) || !value["at"].is(Json::String) || !value["recipe"].is(Json::String)) return false;
  const string recipe = value["recipe"].string();
  if (recipe.empty() || !std::all_of(recipe.begin(), recipe.end(), plainIdChar)) return false;
  const Json& kinds = value["kinds"];
  if (!kinds.is(Json::Object)) return false;
  for (const auto& [key, kind] : kinds.members()) {
    if (!isKindName(key) || !isKindValue(kind)) return false;
  }
  return true;
}

string saveRun(const wstring& dir, const Json& run) {
  if (!isBenchRun(run)) fail("Refusing to save a benchmark that is missing its fields.");
  if (!os::makeFolders(dir)) fail("The benchmark folder could not be made: " + os::errorText());
  string name;
  for (const char c : run["id"].string()) {
    if (plainIdChar(c)) name += c;
  }
  name += ".json";
  if (name.size() < 6 || name.find("..") != string::npos) fail("Refusing to save outside the benchmark folder.");
  const wstring dest = os::join(dir, os::wide(name));
  const wstring tmp = dest + L".tmp";
  if (!os::writeFile(tmp, run.dump(2))) fail("The benchmark run could not be saved: " + os::errorText());
  if (!os::move(tmp, dest)) fail("The benchmark run could not be saved: " + os::errorText());
  return os::utf8(dest);
}

Json listRuns(const wstring& dir) {
  Json out = Json::array();
  const vector<os::Entry> entries = os::list(dir);
  for (const os::Entry& e : entries) {
    if (e.info.folder) continue;
    const string name = os::utf8(e.name);
    static const Pattern file("[\\w.-]+\\.json");
    if (!file.is(name)) continue;
    string raw;
    Json parsed;
    if (!os::readFile(os::join(dir, e.name), raw, 16 << 20) || !Json::parse(raw, parsed)) continue;
    if (isBenchRun(parsed)) out.push(parsed);
  }
  std::sort(out.items().begin(), out.items().end(),
            [](const Json& a, const Json& b) { return a["at"].string() < b["at"].string(); });
  return out;
}

string runsToCsv(const Json& runs) {
  vector<string> lines = {"at,recipe,prose_tok_s,prose_prompt_tok_s,prose_draft_accept_pct,"
                          "code_edit_tok_s,code_edit_prompt_tok_s,code_edit_draft_accept_pct,"
                          "long_prompt_tok_s,long_prompt_prompt_tok_s,long_prompt_draft_accept_pct,"
                          "engine_build,driver,error"};
  for (const Json& run : runs.items()) {
    vector<string> row = {cell(run["at"]), cell(run["recipe"])};
    for (const char* kind : {"prose", "codeEdit", "longPrompt"}) {
      const Json cells = kindCells(run["kinds"][kind]);
      for (const Json& c : cells.items()) row.push_back(cell(c));
    }
    row.push_back(cell(run["engineBuild"]));
    row.push_back(cell(run["driver"]));
    row.push_back(cell(run["error"]));
    string line;
    for (size_t i = 0; i < row.size(); i++) {
      if (i) line += ',';
      line += row[i];
    }
    lines.push_back(line);
  }
  string out;
  for (const string& line : lines) out += line + "\n";
  return out;
}

string runsToMarkdown(const Json& runs, const Json& documented) {
  vector<string> lines = {"# Benchmark runs", "",
      "Numbers are from this PC. Documented speeds are the recipe standard, when it has one.", ""};
  if (runs.items().empty()) {
    lines.push_back("No runs saved on this PC yet.");
    lines.push_back("");
    string out;
    for (const string& line : lines) out += line + "\n";
    return out;
  }
  lines.push_back("| When | Recipe | Prose tok/s | Code edit tok/s | Long prompt tok/s | Engine | Driver |");
  lines.push_back("| --- | --- | ---: | ---: | ---: | --- | --- |");
  for (const Json& run : runs.items()) {
    string line = "| " + run["at"].string() + " | " + run["recipe"].string() + " |";
    for (const char* kind : {"prose", "codeEdit", "longPrompt"}) {
      const Json& row = run["kinds"][kind];
      string show;
      if (row) show = row["error"] ? row["error"].string() : (row["genTokS"] ? row["genTokS"].dump() : string());
      line += " " + show + " |";
    }
    line += " " + (run["engineBuild"] ? run["engineBuild"].string() : string());
    line += " | " + (run["driver"] ? run["driver"].string() : string()) + " |";
    lines.push_back(line);
  }
  lines.push_back("");
  lines.push_back("## Documented speeds");
  lines.push_back("");
  lines.push_back("| Recipe | Prose | Code edit | Long prompt |");
  lines.push_back("| --- | ---: | ---: | ---: |");
  vector<string> ids;
  for (const Json& run : runs.items()) {
    if (std::find(ids.begin(), ids.end(), run["recipe"].string()) == ids.end()) ids.push_back(run["recipe"].string());
  }
  for (const string& id : ids) {
    string line = "| " + id + " |";
    for (const char* kind : {"prose", "codeEdit", "longPrompt"}) {
      const Json& doc = documented[id][kind];
      line += " " + (doc.is(Json::Number) ? doc.dump() : string()) + " |";
    }
    lines.push_back(line);
  }
  lines.push_back("");
  string out;
  for (const string& line : lines) out += line + "\n";
  return out;
}

}  // namespace bench_rules
}  // namespace core
