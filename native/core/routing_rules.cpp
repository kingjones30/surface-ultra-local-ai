#include "routing_rules.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <iterator>
#include <optional>
#include <vector>

#include "logic.h"
#include "net.h"

using std::string;
using std::string_view;

namespace routing_rules {

namespace {

constexpr char kNotValid[] = "These settings are not valid.";
constexpr char kNoAddress[] = "That address is not valid. It looks like https://host/v1.";

Json object(const string& text) {
  Json out;
  return Json::parse(text, out) && out.is(Json::Object) ? out : Json();
}

std::optional<double> within(const Json& v, double least, double most) {
  if (!v.is(Json::Number) || !(v.number() >= least && v.number() <= most)) return std::nullopt;
  return v.number();
}

Json orNull(std::optional<double> v) { return v ? Json(*v) : Json(); }
Json finite(const Json& v) { return v.is(Json::Number) && std::isfinite(v.number()) ? v : Json(); }
Json cut(const Json& v, size_t most = 300) { return Json(app::cutUnits(v.string(), most)); }

// Counted as the page counts: in UTF-16 units.
bool fits(const string& s, size_t most) { return s.size() <= most || app::cutUnits(s, most) == s; }

bool taskKind(string_view s) {
  return std::any_of(std::begin(kTaskKinds), std::end(kTaskKinds), [&](const char* k) { return s == k; });
}
bool plainWord(string_view s, const char* others) {
  return std::all_of(s.begin(), s.end(), [&](unsigned char c) {
    return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || (c && strchr(others, c));
  });
}
bool modelId(string_view s) {
  return !s.empty() && s.size() <= 200 && plainWord(app::lower(s), "_./:@+-");
}

// Everything in over, on top of under.
Json merged(Json under, const Json& over) {
  for (const auto& [key, value] : over.members()) under.set(key, value);
  return under;
}

string checkModels(const Json& list, Json& out) {
  out = Json::array();
  for (size_t i = 0; i < std::min<size_t>(list.items().size(), 200); i++) {
    const Json& m = list[i];
    const string& id = m["id"].string();
    if (!m.is(Json::Object) || !modelId(id)) return "A model name is not valid.";
    const auto in = within(m["in"], 0, 99999), reply = within(m["out"], 0, 99999);
    // A price nobody knows is there and says so: null.
    const auto unknown = [&](const char* price) {
      const auto& all = m.members();
      return !m[price] && std::any_of(all.begin(), all.end(), [&](const auto& one) { return one.first == price; });
    };
    if ((!in && !unknown("in")) || (!reply && !unknown("out"))) return "The price of " + id + " is not valid.";
    out.push(Json::object({{"id", id},
                           {"context", within(m["context"], 0, 1e9).value_or(0)},
                           {"vision", m["vision"].boolean()},
                           {"in", orNull(in)},
                           {"out", orNull(reply)}}));
  }
  return {};
}

string checkProviders(const Json& input, Json& out) {
  out = Json::object();
  size_t count = 0;
  for (const auto& [id, p] : input.members()) {
    if (++count > 32) break;
    const string& base = p["base"].string();
    const bool shaped = p.is(Json::Object) && p["base"].is(Json::String) && base.size() <= 300
        && p["models"].is(Json::Array);
    if (!validProvider(id) || !shaped) return "A provider is not valid.";
    const bool plain = p["allowPlain"].boolean();
    if (string problem = addressProblem(base, plain); !problem.empty()) return problem;
    Json models;
    if (string problem = checkModels(p["models"], models); !problem.empty()) return problem;
    out.set(id, Json::object({{"base", base.substr(0, base.find_last_not_of('/') + 1)},
                              {"allowPlain", plain},
                              {"onThisPC", p["onThisPC"].boolean()},
                              {"models", std::move(models)}}));
  }
  return {};
}

string checkRules(const Json& rules, Json& out) {
  const auto& kinds = rules["kinds"].items();
  if (!rules["kinds"].is(Json::Array)
      || !std::all_of(kinds.begin(), kinds.end(), [](const Json& k) { return taskKind(k.string()); }))
    return "The kinds of task are not valid.";
  if (!rules["wish"].is(Json::String) || !fits(rules["wish"].string(), 2000))
    return "The description is longer than 2,000 characters.";
  const auto& never = rules["never"].items();
  if (!rules["never"].is(Json::Array) || never.size() > 500 || !std::all_of(never.begin(), never.end(),
      [](const Json& n) { return n.is(Json::String) && fits(n.string(), 300); }))
    return "The never list is not valid: at most 500 lines of 300 characters.";
  const auto day = within(rules["dayUSD"], 0, 10000), month = within(rules["monthUSD"], 0, 100000);
  const auto requests = within(rules["dayRequests"], 0, 100000), reply = within(rules["maxReply"], 256, 200000);
  if (!day || !month || !requests || !reply) return "A limit is not a valid number.";
  for (const char* key : {"whenLocalCannot", "images", "checkSecrets", "noTraining"}) {
    if (!rules[key].is(Json::Bool)) return kNotValid;
  }
  Json lines = Json::array(), prefer = Json::object();
  for (const Json& n : never) {
    if (string line = app::trim(n.string()); !line.empty()) lines.push(std::move(line));
  }
  for (const auto& [kind, name] : rules["prefer"].members()) {
    if ((kind == "any" || taskKind(kind)) && name.is(Json::String)) prefer.set(kind, cut(name, 250));
  }
  out = Json::object({{"kinds", rules["kinds"]},
                      {"whenLocalCannot", rules["whenLocalCannot"]},
                      {"wish", app::trim(rules["wish"].string())},
                      {"never", std::move(lines)},
                      {"images", rules["images"]},
                      {"checkSecrets", rules["checkSecrets"]},
                      {"noTraining", rules["noTraining"]},
                      {"dayUSD", *day},
                      {"monthUSD", *month},
                      {"dayRequests", std::floor(*requests)},
                      {"maxReply", std::floor(*reply)},
                      {"prefer", std::move(prefer)}});
  return {};
}

}  // namespace

const KnownProvider* knownProvider(string_view id) {
  for (const KnownProvider& p : kProviders) {
    if (id == p.id) return &p;
  }
  return nullptr;
}
bool validProvider(string_view id) {
  return !id.empty() && id.size() <= 41 && id[0] != '-' && plainWord(id, "-");
}

// ---- saved settings

Json defaultReady() { return Json::object({{"mode", "one"}, {"most", 3}, {"leaveGB", Json()}, {"preload", true}}); }

Json defaultOutside() {
  // The careful choice everywhere: no kind of question, a dollar a day, and the checks on.
  const Json rules = Json::object({{"kinds", Json::array()},
                                   {"whenLocalCannot", false},
                                   {"wish", ""},
                                   {"never", Json::array()},
                                   {"images", false},
                                   {"checkSecrets", true},
                                   {"noTraining", true},
                                   {"dayUSD", 1},
                                   {"monthUSD", 10},
                                   {"dayRequests", 50},
                                   {"maxReply", 8192},
                                   {"prefer", Json::object()}});
  return Json::object({{"on", false}, {"providers", Json::object()}, {"rules", rules}});
}

Json checkReady(const Json& in) {
  const string& mode = in["mode"].string();
  if ((mode != "one" && mode != "auto" && mode != "pick") || !in["preload"].is(Json::Bool)) return {};
  const auto most = within(in["most"], 2, 8), leave = within(in["leaveGB"], kLeastFreeGB, 512);
  if (!most || *most != std::floor(*most) || (in["leaveGB"] && !leave)) return {};
  return Json::object({{"mode", mode}, {"most", *most}, {"leaveGB", orNull(leave)}, {"preload", in["preload"]}});
}
Json readReady(const string& file) {
  const Json got = checkReady(merged(defaultReady(), object(file)));
  return got ? got : defaultReady();
}

Checked checkOutside(const Json& in) {
  if (!in["rules"].is(Json::Object) || !in["providers"].is(Json::Object) || !in["on"].is(Json::Bool))
    return {{}, kNotValid};
  Json providers, rules;
  if (string problem = checkProviders(in["providers"], providers); !problem.empty()) return {{}, problem};
  if (string problem = checkRules(in["rules"], rules); !problem.empty()) return {{}, problem};
  return {Json::object({{"on", in["on"]}, {"providers", std::move(providers)}, {"rules", std::move(rules)}}), {}};
}
Outside readOutside(bool there, const string& file) {
  if (!there) return {defaultOutside(), false};
  const Json raw = object(file);
  const Json standard = defaultOutside();
  Json whole = merged(standard, raw);
  whole.set("rules", merged(standard["rules"], raw["rules"]));
  Checked got = checkOutside(whole);
  if (!raw || !got.error.empty()) return {standard, true};
  return {std::move(got.settings), false};
}

// ---- addresses

string hostOf(string_view base) {
  net::Url url;
  return net::parse(base, url) ? url.host : string();
}
string originOf(string_view base) {
  net::Url url;
  if (!net::parse(base, url)) return {};
  return (url.secure ? "https://" : "http://") + url.host + ":" + std::to_string(url.port);
}

namespace {
// The four numbers of an IPv4 address, written the plain way only.
std::optional<std::vector<int>> numbersOf(string_view host) {
  std::vector<int> out;
  while (out.size() < 4) {
    const size_t dot = host.find('.');
    const string_view part = host.substr(0, dot);
    const bool digits = !part.empty() && part.size() <= 3 && (part[0] != '0' || part.size() == 1)
        && std::all_of(part.begin(), part.end(), [](char c) { return c >= '0' && c <= '9'; });
    if (!digits || atoi(string(part).c_str()) > 255) return std::nullopt;
    out.push_back(atoi(string(part).c_str()));
    if (dot == string_view::npos) {
      host = {};
      break;
    }
    host.remove_prefix(dot + 1);
  }
  if (out.size() != 4 || !host.empty()) return std::nullopt;
  return out;
}
}  // namespace

bool isLocal(string_view host) {
  const auto n = numbersOf(host);
  return host == "localhost" || (n && (*n)[0] == 127);
}
bool isHome(string_view host) {
  const auto n = numbersOf(host);
  if (!n) return false;
  const int a = (*n)[0], b = (*n)[1];
  return a == 10 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168) || (a == 100 && b >= 64 && b <= 127)
      || (a == 169 && b == 254);
}
string addressProblem(string_view base, bool plain) {
  net::Url url;
  if (base.find_first_of("?#") != string_view::npos || base.size() > 300) return kNoAddress;
  if (!net::parse(base, url)) {
    const size_t scheme = base.find("://");
    const bool other = scheme != string_view::npos && scheme > 0 && !app::lower(base).starts_with("http");
    return other ? "The address must start with https." : kNoAddress;
  }
  if (url.secure || isLocal(url.host)) return {};
  if (!isHome(url.host)) return "The address must start with https, so that the key and the chats are encrypted.";
  if (plain) return {};
  return "This address is on your network without encryption. Anyone on it could read the key and the chats. "
      "Allow it below only if you trust the network.";
}

// ---- what the server reports

Json readyNow(const string& body) {
  const Json raw = object(body);
  if (!raw["models"].is(Json::Array) || !raw["events"].is(Json::Array)) return {};
  Json models = Json::array(), events = Json::array();
  for (const Json& m : raw["models"].items()) {
    if (!m.is(Json::Object)) continue;
    Json one = Json::object({{"id", cut(m["id"])},
                             {"gb", finite(m["gb"]).number()},
                             {"busy", m["busy"].boolean()},
                             {"pinned", m["pinned"].boolean()}});
    if (!m["engine"].string().empty()) one.set("engine", cut(m["engine"], 40));
    models.push(std::move(one));
  }
  for (size_t i = 0; i < std::min<size_t>(raw["events"].items().size(), 5); i++) {
    const Json& e = raw["events"][i];
    if (!e.is(Json::Object)) continue;
    events.push(Json::object(
        {{"at", cut(e["at"])}, {"what", cut(e["what"])}, {"model", cut(e["model"])}, {"why", cut(e["why"])}}));
  }
  Json out = Json::object({{"freeGB", finite(raw["freeGB"])},
                           {"leaveGB", finite(raw["leaveGB"])},
                           {"advisedGB", finite(raw["advisedGB"])},
                           {"low", raw["low"].boolean()},
                           {"models", std::move(models)}});
  // The other engine that runs beside the router and shares its memory limit. Only its own server names it.
  if (!raw["second"].string().empty()) out.set("second", cut(raw["second"], 40));
  return out.set("events", std::move(events));
}

Json spentOf(bool there, const string& file, const string& today) {
  const auto spent = [](double day, double month, double requests, bool problem) {
    return Json::object({{"dayUSD", day}, {"monthUSD", month}, {"dayRequests", requests}, {"problem", problem}});
  };
  if (!there) return spent(0, 0, 0, false);
  const Json raw = object(file);
  const Json day = finite(raw["dayUSD"]), month = finite(raw["monthUSD"]), requests = finite(raw["dayRequests"]);
  if (!day || !month || !requests) return spent(0, 0, 0, true);
  if (raw["month"].string() != today.substr(0, 7)) return spent(0, 0, 0, false);
  if (raw["day"].string() != today) return spent(0, month.number(), 0, false);
  return spent(day.number(), month.number(), requests.number(), false);
}

Json autoDecisions(const string& body, size_t most) {
  Json out = Json::array();
  const Json rows = object(body)["decisions"];
  for (size_t i = 0; i < std::min(most, rows.items().size()); i++) {
    const Json& row = rows[i];
    if (!row.is(Json::Object)) continue;
    Json one = Json::object({{"at", cut(row["at"])},
                             {"kind", cut(row["kind"])},
                             {"model", cut(row["model"])},
                             {"reason", cut(row["reason"])},
                             {"loads", row["loads"].boolean()}});
    if (row["where"].string() == "outside") {
      one.set("outside", true);
      const std::pair<const char*, const Json&> numbers[] = {
          {"usd", row["usd"]}, {"tokens", row["tokens"][0]}, {"cached", row["tokens"][2]}};
      for (const auto& [name, value] : numbers) {
        if (finite(value)) one.set(name, value);
      }
    }
    if (!row["stays"].string().empty()) one.set("stays", cut(row["stays"]));
    out.push(std::move(one));
  }
  return out;
}

double advisedLeaveGB(double ramGB) { return std::round(std::clamp(ramGB / 6, 6., 12.) * 10) / 10; }

bool autoEnabled(const string& file) { return object(file)["enabled"].boolean(); }

int autoPort(const string& example, const string& settings) {
  for (const string* file : {&settings, &example}) {
    const Json port = object(*file)["AutoModelPort"];
    if (!port) continue;
    const double n = port.is(Json::String) ? atof(port.string().c_str()) : port.number();
    return n >= 1 && n <= 65535 && n == std::floor(n) ? static_cast<int>(n) : 9932;
  }
  return 9932;
}

}  // namespace routing_rules
