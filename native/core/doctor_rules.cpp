// The checks of the Doctor and their words.
#include "doctor_rules.h"

#include <algorithm>
#include <cmath>

#include "logic.h"

using std::string;
using std::vector;

namespace core {
namespace doctor_rules {

namespace {

string checkTitle(const string& id) {
  if (id == "arm") return "Windows on Arm64";
  if (id == "driver") return "NVIDIA driver";
  if (id == "engine") return "AI engine";
  if (id == "router") return "Model router";
  if (id == "services") return "Voice and search";
  if (id == "recipes") return "Downloaded models";
  if (id == "copilot") return "GitHub Copilot";
  return "Free disk space";
}

Json item(const string& id, const string& status, const string& detail, const Json& fix = Json(),
          const Json& recipeIds = Json()) {
  return Json::object({{"id", id},
                       {"title", checkTitle(id)},
                       {"status", status},
                       {"detail", detail},
                       {"fix", fix},
                       {"recipeIds", recipeIds.is(Json::Array) ? recipeIds : Json::array()}});
}

string normUrl(const string& url) {
  string t = app::trim(url);
  while (!t.empty() && t.back() == '/') t.pop_back();
  return app::lower(t);
}

}  // namespace

string formatBytes(double bytes) {
  if (!std::isfinite(bytes) || bytes < 0) return {};
  if (bytes < 1024) return std::to_string(static_cast<long long>(bytes)) + " B";
  static const char* units[] = {"KB", "MB", "GB", "TB"};
  double value = bytes / 1024;
  size_t unit = 0;
  while (value >= 1024 && unit < 3) {
    value /= 1024;
    unit++;
  }
  const int digits = value >= 10 ? 0 : 1;
  const double rounded = std::round(value * (digits ? 10 : 1)) / (digits ? 10 : 1);
  string text = std::to_string(rounded);
  if (digits == 0) {
    text = std::to_string(static_cast<long long>(rounded));
  } else {
    while (!text.empty() && text.back() == '0') text.pop_back();
    if (!text.empty() && text.back() == '.') text.pop_back();
  }
  return text + " " + units[unit];
}

Json summarizeRecipes(const Json& recipes, const Json& seen) {
  Json intact = Json::array(), partial = Json::array();
  for (const Json& recipe : recipes.items()) {
    if (!recipe["files"].is(Json::Array)) continue;
    vector<string> problems;
    bool touched = false;
    for (const Json& file : recipe["files"].items()) {
      const string saveAs = file["saveAs"].string();
      const Json& got = seen[saveAs];
      if ((got["exists"].is(Json::Bool) && got["exists"].boolean()) ||
          (got["part"].is(Json::Bool) && got["part"].boolean())) {
        touched = true;
      }
      if (!got["exists"].is(Json::Bool) || !got["exists"].boolean()) {
        problems.push_back(saveAs + " is missing");
      } else if (got["size"].number(-1) != file["size"].number(-2)) {
        const long long have = static_cast<long long>(got["size"].number(0));
        const long long want = static_cast<long long>(file["size"].number(0));
        problems.push_back(saveAs + " is " + std::to_string(have) + " bytes and the catalog says " +
                           std::to_string(want));
      }
    }
    if (problems.empty()) {
      intact.push(Json::object({{"id", recipe["id"]}, {"title", recipe["title"]}}));
    } else if (touched) {
      partial.push(Json::object({{"id", recipe["id"]}, {"title", recipe["title"]}, {"problem", problems[0]}}));
    }
  }
  return Json::object({{"intact", intact}, {"partial", partial}});
}

Json providerGaps(const Json& recipes, const Json& rows, const string& wanted) {
  const string want = normUrl(wanted);
  Json out = Json::array();
  for (const Json& recipe : recipes.items()) {
    const string id = recipe["id"].string();
    Json hits = Json::array();
    for (const Json& row : rows.items()) {
      if (row["modelId"].string() == id) hits.push(row);
    }
    if (hits.items().empty()) {
      out.push(Json::object({{"id", recipe["id"]},
                             {"title", recipe["title"]},
                             {"present", false},
                             {"detail", recipe["title"].string() + " is not in Copilot's model list."}}));
      continue;
    }
    bool match = false;
    for (const Json& hit : hits.items()) {
      if (normUrl(hit["baseUrl"].string()) == want) match = true;
    }
    if (match) {
      out.push(Json::object({{"id", recipe["id"]},
                             {"title", recipe["title"]},
                             {"present", true},
                             {"detail", recipe["title"].string() + " points at this PC's router."}}));
    } else {
      out.push(Json::object({{"id", recipe["id"]},
                             {"title", recipe["title"]},
                             {"present", false},
                             {"detail", recipe["title"].string() + " is in Copilot, pointed at " +
                                            hits.items()[0]["baseUrl"].string() + "."}}));
    }
  }
  return out;
}

Json judgeHashFile(const Json& file, const Json& actual) {
  const string saveAs = file["saveAs"].string();
  const auto fail = [&](const string& detail) {
    return Json::object({{"saveAs", saveAs}, {"ok", false}, {"detail", detail}});
  };
  if (!actual["exists"].is(Json::Bool) || !actual["exists"].boolean()) {
    return fail(saveAs + " is missing, so it was not hashed.");
  }
  if (actual["size"].number(-1) != file["size"].number(-2)) {
    const long long have = static_cast<long long>(actual["size"].number(0));
    const long long want = static_cast<long long>(file["size"].number(0));
    return fail(saveAs + " is " + std::to_string(have) + " bytes and the catalog says " + std::to_string(want) +
                ", so it was not hashed.");
  }
  if (!actual["sha256"].is(Json::String)) return fail(saveAs + " could not be hashed.");
  if (app::lower(actual["sha256"].string()) == app::lower(file["sha256"].string())) {
    return Json::object({{"saveAs", saveAs}, {"ok", true}, {"detail", saveAs + " matches the catalog SHA-256."}});
  }
  return fail(saveAs + " SHA-256 is " + app::lower(actual["sha256"].string()) + " and the catalog SHA-256 is " +
              app::lower(file["sha256"].string()) + ".");
}

Json reduceDoctor(const Json& facts) {
  Json items = Json::array();
  if (facts["arm64"].boolean()) {
    items.push(item("arm", "pass", "This PC is Windows on Arm64."));
  } else {
    const string label = facts["archLabel"].string().empty() ? facts["platform"].string() : facts["archLabel"].string();
    items.push(item("arm", "fail",
                    "This PC reports " + (label.empty() ? "an unknown system" : label) +
                        ". These models are built for Windows on Arm64."));
  }

  if (!facts["driverVersion"].string().empty()) {
    const string name = facts["driverName"].string();
    items.push(item("driver", "pass",
                    "NVIDIA driver " + facts["driverVersion"].string() + " is installed" +
                        (name.empty() ? "." : " (" + name + ").")));
  } else {
    items.push(item("driver", "fail",
                    facts["driverError"].string().empty() ? "nvidia-smi did not report a driver version."
                                                          : facts["driverError"].string()));
  }

  if (facts["enginePresent"].boolean() && facts["engineSacBlocked"].boolean()) {
    items.push(item("engine", "fail",
                    "Windows Smart App Control is blocking the engine, so no model can load. Open Smart App Control "
                    "in Windows Security, choose Off, then run the checks again.",
                    "smart-app-control"));
  } else if (facts["enginePresent"].boolean() && !facts["engineVersion"].string().empty()) {
    items.push(item("engine", "pass", "The engine starts. " + facts["engineVersion"].string()));
  } else if (!facts["enginePresent"].boolean()) {
    items.push(item("engine", "fail",
                    facts["engineError"].string().empty()
                        ? "The engine program llama-server.exe is not in the engine folder."
                        : facts["engineError"].string()));
  } else {
    items.push(item("engine", "fail",
                    facts["engineError"].string().empty() ? "The engine did not print a version."
                                                          : facts["engineError"].string()));
  }

  if (facts["routerRunning"].boolean()) {
    items.push(item("router", "pass", "The model router answered and is healthy."));
  } else {
    items.push(item("router", "fail",
                    facts["routerError"].string().empty() ? "The model router is not running."
                                                          : facts["routerError"].string(),
                    "start-router"));
  }

  if (!facts["servicesRunning"].boolean()) {
    items.push(item("services", "fail",
                    facts["servicesError"].string().empty() ? "Voice and search is not running."
                                                            : facts["servicesError"].string(),
                    "start-services"));
  } else if (facts["npuReady"].is(Json::Bool) && facts["npuReady"].boolean()) {
    items.push(item("services", "pass", "Voice and search is running, and the NPU is ready."));
  } else if (facts["npuReady"].is(Json::Bool) && !facts["npuReady"].boolean()) {
    const string why = facts["npuError"].string();
    items.push(item("services", "fail",
                    string("Voice and search is running. The NPU is not ready.") + (why.empty() ? "" : " " + why)));
  } else {
    items.push(item("services", "fail", "Voice and search answered, and it did not say whether the NPU is ready."));
  }

  const Json& intact = facts["recipes"]["intact"];
  const Json& partial = facts["recipes"]["partial"];
  if (intact.is(Json::Array) && !intact.items().empty() && partial.is(Json::Array) && partial.items().empty()) {
    string names;
    for (const Json& r : intact.items()) names += (names.empty() ? "" : ", ") + r["title"].string();
    items.push(item("recipes", "pass",
                    names + (intact.items().size() == 1 ? " is" : " are") +
                        " downloaded, and the file sizes match the catalog."));
  } else if (partial.is(Json::Array) && !partial.items().empty()) {
    string names;
    for (const Json& r : partial.items()) {
      names += (names.empty() ? "" : "; ") + r["title"].string() + " (" + r["problem"].string() + ")";
    }
    string also;
    if (intact.is(Json::Array) && !intact.items().empty()) {
      also = " ";
      for (size_t i = 0; i < intact.items().size(); i++) {
        also += (i ? ", " : "") + intact.items()[i]["title"].string();
      }
      also += intact.items().size() == 1 ? " is complete." : " are complete.";
    }
    Json ids = Json::array();
    for (const Json& r : partial.items()) ids.push(r["id"]);
    items.push(item("recipes", "fail", "A download looks incomplete. " + names + "." + also, "redownload", ids));
  } else {
    items.push(item("recipes", "fail", "No model is downloaded yet. Download one on the Models page."));
  }

  if (!facts["copilotInstalled"].boolean()) {
    items.push(item("copilot", "fail", "The GitHub Copilot app is not installed. Add it from Essentials."));
  } else if (!facts["copilotDbError"].string().empty()) {
    items.push(item("copilot", "fail", facts["copilotDbError"].string()));
  } else if (!facts["copilotDbFound"].boolean()) {
    items.push(item("copilot", "fail",
                    "GitHub Copilot is installed. Its model list is not there yet. Open Copilot once so it can "
                    "create that list."));
  } else if (!facts["providers"].is(Json::Array) || facts["providers"].items().empty()) {
    items.push(
        item("copilot", "pass", "GitHub Copilot is installed. No downloaded model is waiting to be added."));
  } else {
    bool every = true;
    for (const Json& row : facts["providers"].items()) {
      if (!row["present"].boolean()) every = false;
    }
    if (every) {
      items.push(item("copilot", "pass",
                      "GitHub Copilot is installed, and each downloaded model is in its model list."));
    } else {
      string detail;
      Json ids = Json::array();
      for (const Json& row : facts["providers"].items()) {
        if (row["present"].boolean()) continue;
        detail += (detail.empty() ? "" : " ") + row["detail"].string();
        ids.push(row["id"]);
      }
      items.push(item("copilot", "fail", detail, "add-copilot", ids));
    }
  }

  if (!facts["freeBytes"].is(Json::Number)) {
    items.push(item("disk", "fail",
                    facts["diskError"].string().empty() ? "Free space on the models drive could not be read."
                                                        : facts["diskError"].string()));
  } else if (!(facts["freeBytes"].number() > 0)) {
    items.push(item("disk", "fail", "The models drive has no free space."));
  } else {
    items.push(item("disk", "pass", formatBytes(facts["freeBytes"].number()) + " free on the models drive."));
  }
  return items;
}

string reportMarkdown(const Json& report) {
  vector<string> lines = {"# Doctor report", "", "Checked: " + report["at"].string(), ""};
  for (const Json& row : report["items"].items()) {
    lines.push_back("## " + row["title"].string());
    lines.push_back("");
    lines.push_back(string(row["status"].string() == "pass" ? "Pass" : "Problem") + ". " + row["detail"].string());
    lines.push_back("");
  }
  if (report["hash"]) {
    lines.push_back("## File fingerprints");
    lines.push_back("");
    lines.push_back(string(report["hash"]["ok"].boolean() ? "Pass" : "Problem") + ". " +
                    report["hash"]["recipeId"].string() + ": " + report["hash"]["detail"].string());
    lines.push_back("");
  }
  string out;
  for (const string& line : lines) out += line + "\n";
  return out;
}

}  // namespace doctor_rules
}  // namespace core
