// Copilot Center: the custom providers in the GitHub Copilot app and the recommended tools.
// The core closes the Copilot app around every change and opens it again; a failed call only shows its words.
#include <algorithm>
#include <string>
#include <vector>

#include "app.h"
#include "flow.h"
#include "routing_rules.h"

using std::string;
using std::vector;

namespace app {
namespace {

namespace text = copy::tools;  // copilotCenterCopy, under its generated name
using ui::Flow;
using ui::Tone;

// The generated names lose the dashes, so the server ids map back here.
const char* blurbFor(const string& id) {
  if (id == "context7") return text::blurbs::context7;
  if (id == "microsoft-learn") return text::blurbs::microsoftLearn;
  if (id == "huggingface-hf-mcp-server") return text::blurbs::huggingfaceHfMcpServer;
  if (id == "io-github-microsoft-EnterpriseMCP") return text::blurbs::ioGithubMicrosoftEnterpriseMCP;
  if (id == "markitdown") return text::blurbs::markitdown;
  if (id == "windows-mcp") return text::blurbs::windowsMcp;
  if (id == "playwright") return text::blurbs::playwright;
  return nullptr;
}
const char* installFor(const string& id) {
  if (id == "markitdown") return text::installCommand::markitdown;
  if (id == "windows-mcp") return text::installCommand::windowsMcp;
  return nullptr;
}

// The Auto model has a card of its own, with a switch.
bool isAuto(const Json& provider) {
  const vector<Json>& models = provider["models"].items();
  return std::any_of(models.begin(), models.end(),
      [](const Json& m) { return m["modelId"].string() == routing_rules::kAutoModelId; });
}

class CopilotCenterPage : public Page {
 public:
  using Page::Page;
  void open() override;
  void pushed(const string& channel, const Json& value) override;
  float draw(float x, float y, float w) override;

 private:
  void loadProviders();
  void loadTools();
  void loadAuto();
  void setAuto(bool on);
  void autoCard(Flow& f);
  void remove(const string& id);
  void repairAll();
  void addTool(const string& id);
  void install(const string& id);
  void stopInstall();
  void closeCopilot();
  void providerCard(Flow& f, const Json& p);
  void toolCard(Flow& f, const string& id);

  Json providers_;  // null until the first answer
  bool providersKnown_ = false, missing_ = false;
  string providersError_;
  bool autoListed_ = false;  // Copilot has the Auto model in its list
  Json auto_;  // null until the first answer
  Json tools_;  // null until the first answer
  bool toolsKnown_ = false;
  string toolsError_;
  string notice_, busy_, log_;
};

void CopilotCenterPage::open() {
  loadProviders();
  loadAuto();
  loadTools();
}

void CopilotCenterPage::loadProviders() {
  a.s.core->call("copilot-center:providers", {}, [this](const Json& v, const string& error) {
    providersKnown_ = true;
    if (!error.empty()) {
      providersError_ = error;
      providers_ = Json();
    } else {
      providers_ = Json::array();
      autoListed_ = false;
      for (const Json& p : v["providers"].items()) {
        if (isAuto(p)) autoListed_ = true;
        else providers_.push(p);
      }
      missing_ = v["missing"].boolean();
      providersError_ = v["ok"].boolean(true) ? "" : v["error"].string();
    }
    a.u.again();
  });
}

void CopilotCenterPage::loadTools() {
  a.s.core->call("copilot-center:tools", {}, [this](const Json& v, const string& error) {
    toolsKnown_ = true;
    if (!error.empty()) {
      toolsError_ = error;
      tools_ = Json();
    } else {
      tools_ = v;
      toolsError_ = v["error"].string();
    }
    a.u.again();
  });
}

void CopilotCenterPage::loadAuto() {
  a.s.core->call("copilot:auto-status", {}, [this](const Json& v, const string& error) {
    auto_ = error.empty() ? v : Json();
    a.u.again();
  });
}

void CopilotCenterPage::setAuto(bool on) {
  if (!busy_.empty()) return;
  busy_ = "auto";
  a.s.core->call("copilot:auto-set", {on}, [this, on](const Json& v, const string& error) {
    busy_.clear();
    if (!error.empty()) {
      notice_ = error;
    } else if (!v["ok"].boolean()) {
      notice_ = v["error"].string(text::closeFirst);
    } else {
      notice_ = !v["reopened"].boolean(true) ? text::reopenedFail : on ? text::autoOnDone : text::autoOffDone;
    }
    loadProviders();
    loadAuto();
    a.u.again();
  });
}

// The switch for the Auto model, and its latest choices with their reasons.
void CopilotCenterPage::autoCard(Flow& f) {
  const bool on = autoListed_ && auto_["on"].boolean(), running = on && auto_["running"].boolean();
  f.heading(text::auto_, 15, 6, Icon::route);
  f.text(text::autoLead, {.below = 14});
  if (f.toggle(hash("copilot-center-auto"), text::autoSwitch, {}, on, !busy_.empty())) setAuto(!on);
  if (busy_ == "auto") f.spinner();
  if (running) f.chip(text::autoReady, Tone::ok);
  if (f.button(hash("copilot-center-router"), "Set its rules on the Router page", {.sm = true, .icon = Icon::route}))
    a.go("routing");
  if (on && !running) f.notice(Tone::warn, Icon::info, text::autoStopped);
  if (!running) return;
  const vector<Json>& rows = auto_["decisions"].items();
  if (rows.empty()) f.text(text::autoNone, {.size = 12.5f});
  else f.heading(text::autoLast, 13.5f, 8);
  for (const Json& row : rows) {
    f.words(row["model"].string(), {.tone = Tone::plain, .weight = 500});
    if (row["loads"].boolean()) f.chip(text::autoLoads);
    f.gap(2);
    f.text(clock(row["at"].string()) + " · " + row["reason"].string(), {.size = 12.5f, .below = 8});
  }
}

void CopilotCenterPage::pushed(const string& channel, const Json& value) {
  if (channel != "copilot-center:install-log") return;
  if (!value["line"].string().empty()) log_ += value["line"].string() + "\n";
  if (value["done"].boolean()) busy_.clear();
  a.u.again();
}

void CopilotCenterPage::remove(const string& id) {
  if (!busy_.empty()) return;
  busy_ = id;
  a.s.core->call("copilot-center:remove", {id}, [this](const Json& v, const string& error) {
    busy_.clear();
    if (!error.empty()) {
      notice_ = error;
    } else if (!v["ok"].boolean()) {
      notice_ = v["error"].string();
    } else {
      notice_ = v["reopened"].boolean(true) ? text::removed : text::reopenedFail;
    }
    loadProviders();
    loadTools();
    a.u.again();
  });
}

void CopilotCenterPage::repairAll() {
  if (!busy_.empty()) return;
  busy_ = "repair";
  a.s.core->call("copilot-center:repair-all", {}, [this](const Json& v, const string& error) {
    busy_.clear();
    if (!error.empty()) {
      notice_ = error;
    } else if (!v["ok"].boolean()) {
      notice_ = v["error"].string();
    } else {
      notice_ = v["reopened"].boolean(true) ? text::repairDone : text::reopenedFail;
      a.s.saveSettings({{"copilotConnected", true}}, [this](const Answer& r) {
        if (!r.ok) notice_ = r.detail;
        a.s.refreshSetup();
        a.u.again();
      });
    }
    loadProviders();
    loadTools();
    a.u.again();
  });
}

void CopilotCenterPage::addTool(const string& id) {
  if (!busy_.empty()) return;
  busy_ = id;
  a.s.core->call("copilot-center:mcp-add", {id}, [this](const Json& v, const string& error) {
    busy_.clear();
    if (!error.empty()) {
      notice_ = error;
    } else if (!v["ok"].boolean()) {
      notice_ = v["error"].string();
    } else {
      const bool changed = v["changed"].boolean(true);
      notice_ = v["reopened"].boolean(true) ? (changed ? text::added : text::kept) : text::reopenedFail;
    }
    loadTools();
    a.u.again();
  });
}

void CopilotCenterPage::install(const string& id) {
  if (!busy_.empty()) return;
  log_.clear();
  busy_ = "install:" + id;
  a.s.core->call("copilot-center:install", {id}, [this](const Json& v, const string& error) {
    if (!error.empty()) {
      busy_.clear();
      notice_ = error;
      a.u.again();
      return;
    }
    // The answer only matters when it failed outright; progress arrives through pushed().
    if (!v["ok"].boolean(true) && !v["error"].string().empty()) {
      busy_.clear();
      notice_ = v["error"].string();
    }
    a.u.again();
  });
}

void CopilotCenterPage::stopInstall() {
  a.s.core->call("copilot-center:install-stop", {}, [this](const Json&, const string&) { a.u.again(); });
}

void CopilotCenterPage::closeCopilot() {
  if (!busy_.empty()) return;
  busy_ = "close";
  a.s.core->call("copilot:close", {}, [this](const Json& v, const string& error) {
    busy_.clear();
    notice_ = !error.empty() ? error : v["ok"].boolean(true) ? text::closedNow : text::couldNotClose;
    a.u.again();
  });
}

void CopilotCenterPage::providerCard(Flow& c, const Json& p) {
  const string id = p["id"].string(), name = p["name"].string();
  c.heading(name);
  string models;
  for (const Json& m : p["models"].items()) {
    if (!models.empty()) models += ", ";
    const string shown = m["displayName"].string();
    models += shown.empty() ? m["modelId"].string() : shown;
  }
  if (models != name) c.text(models.empty() ? "—" : models, {.size = 12.5f});
  if (p["pointsAtRouter"].boolean()) {
    c.chip(text::pointsHere, Tone::ok);
  } else if (!p["baseUrl"].string().empty()) {
    c.chip(text::pointsElsewhere(p["baseUrl"].string()), Tone::warn);
  } else {
    c.chip(text::noUrl, Tone::warn);
  }
  if (!p["knownRecipe"].boolean()) {
    c.chip(text::unknownRecipe, Tone::muted);
  } else if (p["recipeDownloaded"].boolean()) {
    c.chip(text::downloaded, Tone::ok);
  } else {
    c.chip(text::notDownloaded, Tone::muted);
  }
  bool vision = false;
  for (const Json& m : p["models"].items()) vision |= m["vision"].boolean();
  if (vision) c.chip(text::vision);
  ButtonStyle remove;
  remove.look = Look::danger;
  remove.sm = true;
  remove.busy = remove.disabled = busy_ == id;
  string say = string(text::remove) + " " + name;
  remove.say = say.c_str();
  c.gap(12);
  if (c.button(hash("copilot-center-remove", id), text::remove, remove)) this->remove(id);
}

void CopilotCenterPage::toolCard(Flow& f, const string& id) {
  const Json& servers = tools_["servers"];
  const Json& server = servers[id];
  const bool added = tools_["names"].is(Json::Array) &&
                     [&] {
                       for (const Json& n : tools_["names"].items())
                         if (n.string() == id) return true;
                       return false;
                     }();
  const char* blurb = blurbFor(id);
  const char* installCommand = installFor(id);
  // The grid draws the box around it.
  f.card(hash("copilot-center-tool", id), [&](Flow& c) {
    c.heading(id);
    c.text(blurb ? blurb : id);
    c.chip(added ? text::added : text::notAdded, added ? Tone::ok : Tone::muted);
    const string command = server["command"].string();
    if (!command.empty()) {
      string args;
      for (const Json& a : server["args"].items()) {
        if (!args.empty()) args += " ";
        args += a.string();
      }
      c.text(string(text::command) + ": " + command + (args.empty() ? "" : " " + args), {.size = 12.5f});
    }
    if (installCommand) c.text(string(text::localNote) + " " + installCommand, {.size = 12.5f});
    ButtonStyle add;
    add.look = Look::primary;
    add.busy = add.disabled = !busy_.empty();
    string addSay = string(text::add) + " " + id;
    add.say = addSay.c_str();
    if (c.button(hash("copilot-center-add", id), text::add, add)) addTool(id);
    if (installCommand) {
      ButtonStyle get;
      get.busy = get.disabled = !busy_.empty();
      string getSay = string(text::install) + " " + id;
      get.say = getSay.c_str();
      if (c.button(hash("copilot-center-install", id), text::install, get)) install(id);
      if (busy_ == "install:" + id && c.button(hash("copilot-center-stop", id), text::stop)) stopInstall();
    }
    if (added) c.text(text::kept, {.size = 12.5f});
  }, {.pad = 0, .below = 0, .plain = true});
}

float CopilotCenterPage::draw(float x, float y, float w) {
  a.header(y, x, w, text::eyebrow, text::title, text::desc);
  Flow f(a.u, x, y, w);
  if (!providersError_.empty()) f.notice(Tone::warn, Icon::info, providersError_);
  if (!notice_.empty()) f.text(notice_);
  if (notice_ == text::closeFirst) {
    ButtonStyle close;
    string say = string(text::closeForMe);
    close.say = say.c_str();
    close.disabled = !busy_.empty();
    if (f.button(hash("copilot-center-close"), text::closeForMe, close)) closeCopilot();
  }
  {
    ButtonStyle repair;
    repair.look = Look::primary;
    repair.busy = repair.disabled = !busy_.empty();
    if (f.button(hash("copilot-center-repair"), text::repairAll, repair)) repairAll();
    f.words(text::repairAllHelp, {.size = 12.5f});
  }
  f.gap(16);
  if (auto_ && providersKnown_ && !missing_)
    f.card(hash("copilot-center-auto-card"), [&](Flow& c) { autoCard(c); });
  f.heading(text::providers);
  if (missing_) f.text(text::providersMissing);
  if (!providersKnown_ && providersError_.empty()) f.progress(-1, text::providers);
  if (providersKnown_ && !missing_ && providersError_.empty()) {
    if (!providers_.is(Json::Array) || providers_.items().empty()) {
      f.text(text::providersEmpty);
    } else {
      const vector<Json>& list = providers_.items();
      f.grid(hash("copilot-center-providers"), static_cast<int>(list.size()),
             [&](int i, Flow& c) { providerCard(c, list[static_cast<size_t>(i)]); });
    }
  }
  f.heading(text::tools);
  f.text(text::toolsLead);
  if (!toolsError_.empty()) f.notice(Tone::warn, Icon::info, toolsError_);
  if (toolsKnown_) {
    vector<string> ids;
    if (tools_["servers"].is(Json::Object))
      for (const Json::Member& m : tools_["servers"].members()) ids.push_back(m.first);
    if (!ids.empty()) {
      f.grid(hash("copilot-center-tools"), static_cast<int>(ids.size()),
             [&](int i, Flow& c) { toolCard(c, ids[static_cast<size_t>(i)]); });
    }
  }
  if (!log_.empty()) {
    f.card(hash("copilot-center-log"), [&](Flow& c) {
      c.heading(text::output);
      c.text(log_, {.size = 12.5f, .mono = true});
    });
  }
  f.heading(text::skillsTitle);
  f.text(text::skillsLead);
  f.grid(hash("copilot-center-skills"), static_cast<int>(std::size(text::skills)), [&](int i, Flow& c) {
    c.heading(text::skills[static_cast<size_t>(i)].name);
    c.text(text::skills[static_cast<size_t>(i)].body);
  });
  f.heading(text::plugins);
  f.grid(hash("copilot-center-plugins"), static_cast<int>(std::size(text::pluginList)), [&](int i, Flow& c) {
    c.heading(text::pluginList[static_cast<size_t>(i)].name);
    c.text(text::pluginList[static_cast<size_t>(i)].body);
  });
  return f.bottom();
}

}  // namespace

std::unique_ptr<Page> makeCopilotCenter(App& a) { return std::make_unique<CopilotCenterPage>(a); }

}  // namespace app
