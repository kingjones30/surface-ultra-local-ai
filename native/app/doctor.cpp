// Doctor: one pass over this PC, what was found in plain words, and a fix where there is one. Checking reads only;
// a fix runs only when its own button is pressed, after asking first for the two that download or close Copilot.
#include "app.h"
#include "flow.h"
#include "system.h"

using std::string;
using std::vector;

namespace app {
namespace {

namespace text = copy::doctor;
using ui::Flow;
using ui::Tone;

const char* const kOrder[] = {"arm", "driver", "engine", "router", "services", "recipes", "copilot", "disk"};
const char* titleOf(const string& id) {   // the same checklist names as the core's report
  if (id == "arm") return "Windows on Arm64";
  if (id == "driver") return "NVIDIA driver";
  if (id == "engine") return "AI engine";
  if (id == "router") return "Model router";
  if (id == "services") return "Voice and search";
  if (id == "recipes") return "Downloaded models";
  if (id == "copilot") return "GitHub Copilot";
  return "Free disk space";
}
const char* fixLabel(const string& action) {   // what each fix is called on its button
  if (action == "start-router") return "Start the router";
  if (action == "start-services") return "Start voice and search";
  if (action == "add-copilot") return "Add to Copilot";
  if (action == "redownload") return "Download again";
  if (action == "smart-app-control") return "Open Smart App Control";
  return "";
}

struct Confirm {
  string action;
  vector<string> ids;
  string title, body;
};

class DoctorPage : public Page {
 public:
  using Page::Page;
  void open() override;
  void pushed(const string& channel, const Json& value) override;
  void tick() override;
  float draw(float x, float y, float w) override;

 private:
  const Json* item(const string& id) const;
  void run();
  void fix(const string& action, const vector<string>& ids);
  void askFix(const Json& item);
  void copyReport();
  void hashFiles();
  void checklist(Flow& f);

  Json report_;
  vector<Json> items_;
  string active_;
  bool busy_ = false, hashing_ = false;
  string note_;
  bool noteOk_ = false, haveReport_ = false;
  string hashRecipe_, hashFile_;
  double hashSeen_ = 0, hashTotal_ = 0;
  bool hashKnown_ = false;
  bool confirmOpen_ = false;
  Confirm confirm_;
};

void DoctorPage::open() {
  a.s.core->call("doctor:last", {}, [this](const Json& v, const string& error) {
    if (error.empty() && v["items"].is(Json::Array)) {
      report_ = v;
      haveReport_ = true;
      items_.clear();
      for (const Json& row : v["items"].items()) items_.push_back(row);
    }
    a.u.again();
  });
}

void DoctorPage::tick() {
  if (hashRecipe_.empty() && !a.s.recipes.empty()) hashRecipe_ = a.s.recipes[0].id;
}

void DoctorPage::pushed(const string& channel, const Json& value) {
  if (channel == "doctor:progress") {
    if (value["phase"].string() == "start") {
      active_ = value["id"].string();
    } else if (value["item"]) {
      const string id = value["item"]["id"].string();
      bool found = false;
      for (Json& row : items_) {
        if (row["id"].string() == id) {
          row = value["item"];
          found = true;
        }
      }
      if (!found) items_.push_back(value["item"]);
      if (active_ == id) active_.clear();
    }
    a.u.again();
  } else if (channel == "doctor:hash-progress") {
    if (hashing_) {
      hashFile_ = value["saveAs"].string();
      hashSeen_ = value["seen"].number(0);
      hashTotal_ = value["total"].number(0);
      hashKnown_ = true;
      a.u.again();
    }
  }
}

const Json* DoctorPage::item(const string& id) const {
  for (const Json& row : items_) {
    if (row["id"].string() == id) return &row;
  }
  return nullptr;
}

void DoctorPage::run() {
  busy_ = true;
  note_.clear();
  noteOk_ = false;
  items_.clear();
  active_.clear();
  a.s.core->call("doctor:run", {}, [this](const Json& v, const string& error) {
    busy_ = false;  // cleared on failure too, or the button would stay busy
    if (!error.empty()) {
      note_ = error;
    } else if (v["items"].is(Json::Array)) {
      report_ = v;
      haveReport_ = true;
      items_.clear();
      for (const Json& row : v["items"].items()) items_.push_back(row);
    } else {
      note_ = "The check could not finish.";
    }
    a.u.again();
  });
}

void DoctorPage::fix(const string& action, const vector<string>& ids) {
  confirmOpen_ = false;
  busy_ = true;
  note_.clear();
  noteOk_ = false;
  Json list = Json::array();
  for (const string& id : ids) list.push(id);
  a.s.core->call("doctor:fix", {Json(action), list}, [this, action](const Json& v, const string& error) {
    busy_ = false;  // cleared on failure too, or the button would stay busy
    note_ = !error.empty() ? error : v["detail"].string();
    a.u.again();
    // Opening Smart App Control changes nothing until the user chooses Off there, so the checks wait for them.
    if (error.empty() && v["ok"].boolean() && action != "smart-app-control") run();
  });
}

void DoctorPage::askFix(const Json& found) {
  const string action = found["fix"].string();
  if (action.empty()) return;
  vector<string> ids;
  for (const Json& id : found["recipeIds"].items()) {
    if (id.is(Json::String)) ids.push_back(id.string());
  }
  if (action == "redownload") {
    confirm_ = {action, ids, text::confirmDownloadTitle, text::confirmDownload};
    confirmOpen_ = true;
  } else if (action == "add-copilot") {
    confirm_ = {action, ids, text::confirmCopilotTitle, text::confirmCopilot};
    confirmOpen_ = true;
  } else {
    fix(action, ids);
  }
}

void DoctorPage::copyReport() {
  a.s.core->call("doctor:copy", {}, [this](const Json& v, const string& error) {
    if (!error.empty()) {
      note_ = error;
      noteOk_ = false;
    } else if (v["ok"].boolean()) {
      sys::copyText(os::wide(v["text"].string()));
      note_ = text::copied;
      noteOk_ = true;
    } else {
      note_ = v["error"].string().empty() ? text::copyFail : v["error"].string();
      noteOk_ = false;
    }
    a.u.again();
  });
}

void DoctorPage::hashFiles() {
  if (hashRecipe_.empty()) return;
  hashing_ = true;
  hashKnown_ = false;
  note_.clear();
  noteOk_ = false;
  a.s.core->call("doctor:hash", {Json(hashRecipe_)}, [this](const Json& v, const string& error) {
    hashing_ = false;  // cleared on failure too, or the button would stay busy
    note_ = !error.empty() ? error : v["detail"].string();
    a.u.again();
    a.s.core->call("doctor:last", {}, [this](const Json& saved, const string&) {
      if (saved["items"].is(Json::Array)) {
        report_ = saved;
        haveReport_ = true;
      }
      a.u.again();
    });
  });
}

void DoctorPage::checklist(Flow& f) {
  for (const char* id : kOrder) {
    const Json* found = item(id);
    const bool running = active_ == id;
    const string state = running ? "run" : found ? (*found)["status"].string() : "wait";
    const char* word = state == "run" ? text::checking : state == "pass" ? text::pass
                           : state == "fail"            ? text::problem
                                                      : text::waiting;
    const string detail = found && !(*found)["detail"].string().empty()
                                      ? string(word) + "\n" + (*found)["detail"].string()
                                      : string(word);
    const Icon mark = state == "run" ? Icon::count : state == "pass" ? Icon::checkmark
                                           : state == "fail"         ? Icon::x
                                                                     : Icon::circle;
    const Tone tone = state == "run" ? Tone::accent : state == "pass" ? Tone::ok
                                           : state == "fail"         ? Tone::danger
                                                                     : Tone::muted;
    const string label = found ? fixLabel((*found)["fix"].string()) : "";
    if (!label.empty()) {
      const float wide = a.u.buttonWidth(label, ButtonStyle{});
      f.entry(hash("doctor", id), mark, tone, titleOf(id), detail,
              [&](ui::Rect q) {
                if (a.u.button(hash("doctor-fix", id), q.x, q.y, label, {})) askFix(*found);
              },
              wide);
    } else if (running) {
      f.entry(hash("doctor", id), mark, tone, titleOf(id), detail,
              [&](ui::Rect q) { a.u.spinner(q.x + 10, q.y + 10, 14, a.u.t->muted); }, 34);
    } else {
      f.entry(hash("doctor", id), mark, tone, titleOf(id), detail);
    }
  }
}

float DoctorPage::draw(float x, float y, float w) {
  a.header(y, x, w, text::eyebrow, text::title, text::desc);
  Flow f(a.u, x, y, w);
  ButtonStyle go;
  go.look = Look::primary;
  go.busy = go.disabled = busy_ || hashing_;
  if (f.button(hash("doctor-run"), text::run, go)) run();
  if (f.button(hash("doctor-copy"), text::copy, {.disabled = !haveReport_})) copyReport();
  if (haveReport_ && report_["at"].is(Json::String)) {
    f.text(string(text::last) + ": " + when(report_["at"].string()), {.tone = Tone::muted, .size = 12.5f});
  }
  if (!haveReport_ && !busy_) f.text(text::noneYet, {.tone = Tone::muted});
  checklist(f);
  f.card(hash("doctor-hash"), [&](Flow& c) {
    vector<string> titles, ids;
    for (const Recipe& r : a.s.recipes) {
      titles.push_back(r.title);
      ids.push_back(r.id);
    }
    int now = 0;
    for (size_t i = 0; i < ids.size(); i++) {
      if (ids[i] == hashRecipe_) now = static_cast<int>(i);
    }
    if (!ids.empty()) {
      const int picked = c.choice(hash("doctor-pick"), text::hashPick, titles, now, busy_ || hashing_);
      if (picked >= 0) hashRecipe_ = ids[static_cast<size_t>(picked)];
    }
    c.text(text::hashNote);
    ButtonStyle check;
    check.busy = hashing_;
    check.disabled = hashRecipe_.empty() || busy_ || hashing_;
    if (c.button(hash("doctor-hash"), text::hash, check)) hashFiles();
    if (hashing_ && hashKnown_) {
      const double percent = hashTotal_ > 0 ? hashSeen_ / hashTotal_ * 100 : -1;
      c.progress(percent, hashFile_, "");
    }
  });
  if (!note_.empty()) f.text(note_, {.tone = noteOk_ ? Tone::ok : Tone::muted});
  if (confirmOpen_) {
    a.modal(confirm_.title, [this](ui::Rect q) {
      auto& v = a.u;
      float h = a.paragraph(confirm_.body, q.x, q.y, q.w, {14, 400, ui::Face::body, 22.4f}, v.t->muted) + 28;
      ButtonStyle yes;
      yes.look = Look::primary;
      const float w1 = v.buttonWidth(text::confirm, yes);
      if (v.button(hash("doctor-yes"), q.x, q.y + h, text::confirm, yes)) fix(confirm_.action, confirm_.ids);
      ButtonStyle no;
      no.look = Look::ghost;
      if (v.button(hash("doctor-no"), q.x + w1 + 8, q.y + h, text::cancel, no)) confirmOpen_ = false;
      return h + 50;
    });
  }
  return f.bottom();
}

}  // namespace

std::unique_ptr<Page> makeDoctor(App& a) { return std::make_unique<DoctorPage>(a); }

}  // namespace app
