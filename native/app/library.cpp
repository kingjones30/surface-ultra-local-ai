// The model library: every file on this PC, what uses it, and the recipes you imported.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <functional>
#include "app.h"
#include "flow.h"
#include "system.h"

using std::string;
using std::vector;

namespace app {
namespace {

namespace text = copy::library;
using ui::Flow;
using ui::Tone;

string formatBytes(double n) {
  if (!std::isfinite(n) || n < 0) return "—";
  char b[64];
  if (n < 1000) {
    snprintf(b, sizeof b, "%d B", static_cast<int>(n));
    return b;
  }
  if (n < 1e6) {
    snprintf(b, sizeof b, "%.1f KB", n / 1e3);
    return b;
  }
  if (n < 1e9) {
    snprintf(b, sizeof b, "%.1f MB", n / 1e6);
    return b;
  }
  snprintf(b, sizeof b, "%.1f GB", n / 1e9);
  return b;
}

string slugId(const string& title) {
  string out;
  bool dash = true;
  for (char c : lower(title)) {
    const bool ok = c >= 'a' && c <= 'z' || c >= '0' && c <= '9';
    if (ok) {
      out += c;
      dash = false;
    } else if (!dash) {
      out += '-';
      dash = true;
    }
    if (out.size() >= 64) break;
  }
  while (!out.empty() && out.back() == '-') out.pop_back();
  return out.empty() ? "custom-model" : out;
}

const vector<string>& ubatchItems() {
  static const vector<string> v{"256", "512", "1024", "2048"};
  return v;
}
const vector<string>& batchItems() {
  static const vector<string> v{"512", "1024", "2048", "4096"};
  return v;
}
const vector<string>& specItems() {
  static const vector<string> v{"none", "draft-mtp", "draft-dspark", "draft-dflash",
                                "draft-dflash2", "ngram-simple",
                                "ngram-simple,draft-mtp"};
  return v;
}
const vector<string>& cacheItems() {
  static const vector<string> v{"f16", "q8_0"};
  return v;
}
const vector<string>& onOffItems() {
  static const vector<string> v{"on", "off"};
  return v;
}

class LibraryPage : public Page {
 public:
  using Page::Page;
  void open() override;
  float draw(float x, float y, float w) override;
  void pushed(const string& channel, const Json& value) override;

 private:
  void load();
  void pickRole(int slot);
  void save();
  void verify(const string& path);
  void openFileDelete(const string& path);
  void openRecipeDelete(const string& id);
  void openRepair(const string& path);
  void fileCard(Flow& f, const Json& file);
  void importForm(Flow& f);
  Json preset() const;

  bool hasSnapshot_ = false, asking_ = false, importOpen_ = false, idTouched_ = false;
  Json snapshot_, custom_ = Json::array(), progress_;
  bool hasProgress_ = false;
  string error_, customError_, notice_, busy_;
  vector<string> formErrors_;
  string modelPath_, mmprojPath_, draftPath_;
  Field titleF_, idF_, ctxF_, draftNF_;
  int ubatch_ = 3, batch_ = 2, spec_ = 0, cacheK_ = 0, cacheV_ = 0, flash_ = 0, fit_ = 1;
  struct Confirm {
    bool open = false;
    string title, body, confirm;
    vector<string> remove;
    vector<std::pair<string, string>> keep, stopped;
    std::function<void()> run;
  };
  Confirm dialog_;
};

void LibraryPage::open() {
  ctxF_.set("8192");
  draftNF_.set("1");
  load();
}

void LibraryPage::load() {
  if (asking_) return;
  asking_ = true;
  a.s.core->call("library:list", {}, [this](const Json& v, const string& error) {
    asking_ = false;
    if (!error.empty()) {
      error_ = error;
    } else {
      error_.clear();
      snapshot_ = v["snapshot"];
      hasSnapshot_ = snapshot_.is(Json::Object);
      error_ = v["error"].string();
      customError_ = v["customError"].string();
    }
    a.s.core->call("library:sources", {}, [this](const Json& s, const string& err) {
      if (!err.empty()) {
        customError_ = err;
      } else {
        customError_ = s["error"].string();
        custom_ = s["recipes"];
        if (!custom_.is(Json::Array)) custom_ = Json::array();
      }
      a.u.again();
    });
    a.u.again();
  });
}

void LibraryPage::pushed(const string& channel, const Json& value) {
  if (channel != "library:verify-progress") return;
  progress_ = value;
  hasProgress_ = true;
  a.u.again();
}

void LibraryPage::pickRole(int slot) {
  sys::post([this, slot] {
    Json filter =
        Json::object({{"name", "GGUF model"}, {"extensions", Json::array({"gguf"})}});
    Json answer = sys::fileDialog(
        Json::object({{"title", text::choose}, {"filters", Json::array({filter})}}), false);
    const Json& paths = answer["filePaths"];
    if (answer["canceled"].boolean() || paths.items().empty()) return;
    const string path = paths.items()[0].string();
    if (path.empty()) return;
    a.s.core->call("library:pick", {Json(path)}, [this, slot, path](const Json& v,
                                                                    const string& error) {
      if (!error.empty()) {
        notice_ = error;
      } else if (!v["ok"].boolean()) {
        notice_ = v["error"].string(text::readError);
      } else {
        const string checked = v["path"].string(path.c_str());
        if (slot == 0) modelPath_ = checked;
        if (slot == 1) mmprojPath_ = checked;
        if (slot == 2) draftPath_ = checked;
        notice_.clear();
      }
      a.u.again();
    });
  });
}

Json LibraryPage::preset() const {
  return Json::object({{"ctx-size", atoi(ctxF_.get().c_str())},
                       {"ubatch-size", atoi(ubatchItems()[ubatch_].c_str())},
                       {"batch-size", atoi(batchItems()[batch_].c_str())},
                       {"spec-draft-n-max", atoi(draftNF_.get().c_str())},
                       {"spec-type", specItems()[spec_]},
                       {"cache-type-k", cacheItems()[cacheK_]},
                       {"cache-type-v", cacheItems()[cacheV_]},
                       {"flash-attn", onOffItems()[flash_]},
                       {"fit", onOffItems()[fit_]}});
}

void LibraryPage::save() {
  formErrors_.clear();
  const string title = trim(titleF_.get());
  const string id = trim(idF_.get()).empty() ? slugId(title) : trim(idF_.get());
  Json files = Json::array();
  files.push(Json::object({{"role", "model"}, {"absolutePath", modelPath_}}));
  if (!mmprojPath_.empty())
    files.push(Json::object({{"role", "mmproj"}, {"absolutePath", mmprojPath_}}));
  if (!draftPath_.empty())
    files.push(Json::object({{"role", "draft"}, {"absolutePath", draftPath_}}));
  Json input =
      Json::object({{"id", id}, {"title", title}, {"files", files}, {"preset", preset()}});
  busy_ = "import";
  a.u.again();
  a.s.core->call("library:import", {input}, [this](const Json& v, const string& error) {
    busy_.clear();
    if (!error.empty()) {
      formErrors_.push_back(error);
    } else if (!v["ok"].boolean()) {
      for (const Json& e : v["errors"].items()) formErrors_.push_back(e.string());
      if (formErrors_.empty()) formErrors_.push_back(text::readError);
    } else {
      notice_ = text::saved;
      importOpen_ = false;
      load();
      a.s.refreshFiles();
    }
    a.u.again();
  });
}

void LibraryPage::verify(const string& path) {
  busy_ = path;
  a.u.again();
  a.s.core->call("library:verify", {Json(path)}, [this](const Json& v, const string& error) {
    busy_.clear();
    if (!error.empty())
      notice_ = error;
    else if (!v["ok"].boolean() && !v["error"].string().empty())
      notice_ = v["error"].string();
    else
      notice_.clear();
    load();
    a.u.again();
  });
}

void LibraryPage::openFileDelete(const string& path) {
  a.s.core->call("library:plan-delete", {Json(path)}, [this, path](const Json& v,
                                                                   const string& error) {
    if (!error.empty()) {
      notice_ = error;
    } else if (!v["error"].string().empty()) {
      notice_ = v["error"].string();
    } else {
      dialog_.open = true;
      dialog_.title = text::deleteTitle;
      dialog_.body = text::deleteBody;
      dialog_.confirm = text::confirmDelete;
      dialog_.remove.clear();
      for (const Json& r : v["remove"].items()) dialog_.remove.push_back(r["absolutePath"].string());
      dialog_.keep.clear();
      for (const Json& k : v["keep"].items())
        dialog_.keep.emplace_back(k["absolutePath"].string(), k["reason"].string());
      dialog_.stopped.clear();
      for (const Json& s : v["recipesStopped"].items())
        dialog_.stopped.emplace_back(s["id"].string(), s["title"].string());
      dialog_.run = [this, path] {
        a.s.core->call("library:delete",
                       {Json::object({{"absolutePath", path}, {"confirm", true}})},
                       [this](const Json& r, const string& err) {
                         if (!err.empty())
                           notice_ = err;
                         else if (!r["ok"].boolean())
                           notice_ = r["error"].string(text::readError);
                         else
                           notice_.clear();
                         dialog_.open = false;
                         load();
                         a.s.refreshFiles();
                         a.u.again();
                       });
      };
    }
    a.u.again();
  });
}

void LibraryPage::openRecipeDelete(const string& id) {
  a.s.core->call("library:plan-delete-recipe", {Json(id)},
                 [this, id](const Json& v, const string& error) {
                   if (!error.empty()) {
                     notice_ = error;
                   } else if (!v["error"].string().empty()) {
                     notice_ = v["error"].string();
                   } else {
                     dialog_.open = true;
                     dialog_.title = text::deleteRecipeTitle;
                     dialog_.body = text::deleteRecipeBody;
                     dialog_.confirm = text::confirmDelete;
                     dialog_.remove.clear();
                     for (const Json& r : v["remove"].items())
                       dialog_.remove.push_back(r["absolutePath"].string());
                     dialog_.keep.clear();
                     for (const Json& k : v["keep"].items())
                       dialog_.keep.emplace_back(k["absolutePath"].string(),
                                                 k["reason"].string());
                     dialog_.stopped.clear();
                     for (const Json& s : v["recipesStopped"].items())
                       dialog_.stopped.emplace_back(s["id"].string(), s["title"].string());
                     dialog_.run = [this, id] {
                       a.s.core->call(
                           "library:delete-recipe",
                           {Json::object({{"id", id}, {"confirm", true}})},
                           [this](const Json& r, const string& err) {
                             if (!err.empty())
                               notice_ = err;
                             else if (!r["ok"].boolean())
                               notice_ = r["error"].string(text::readError);
                             else
                               notice_.clear();
                             dialog_.open = false;
                             load();
                             a.s.refreshFiles();
                             a.u.again();
                           });
                     };
                   }
                   a.u.again();
                 });
}

void LibraryPage::openRepair(const string& path) {
  a.s.core->call("library:plan-repair", {Json(path)}, [this, path](const Json& v,
                                                                    const string& error) {
    if (!error.empty()) {
      notice_ = error;
    } else if (!v["error"].string().empty()) {
      notice_ = v["error"].string();
    } else {
      dialog_.open = true;
      dialog_.title = text::repairTitle;
      dialog_.remove.clear();
      for (const Json& r : v["remove"].items()) dialog_.remove.push_back(r.string());
      dialog_.body = dialog_.remove.empty() ? text::repairNone : text::repairBody;
      dialog_.confirm = text::confirmRepair;
      dialog_.keep.clear();
      dialog_.stopped.clear();
      dialog_.stopped.emplace_back(v["recipeId"].string(), v["recipeTitle"].string());
      dialog_.run = [this, path] {
        dialog_.open = false;
        busy_ = "repair";
        notice_ = text::repairRunning;
        a.u.again();
        a.s.core->call("library:repair",
                       {Json::object({{"absolutePath", path}, {"confirm", true}})},
                       [this](const Json& r, const string& err) {
                         busy_.clear();
                         if (!err.empty())
                           notice_ = err;
                         else if (!r["ok"].boolean())
                           notice_ = r["error"].string(text::readError);
                         else
                           notice_.clear();
                         load();
                         a.s.refreshFiles();
                         a.u.again();
                       });
      };
    }
    a.u.again();
  });
}

void LibraryPage::fileCard(Flow& f, const Json& file) {
  const string path = file["absolutePath"].string();
  const string name = file["name"].string(path.c_str());
  const bool inFolder = file["inModelsFolder"].boolean();
  string used = text::unused;
  if (!file["recipes"].items().empty()) {
    used.clear();
    for (const Json& r : file["recipes"].items()) {
      if (!used.empty()) used += ", ";
      used += r["title"].string();
    }
  }
  string checked = text::notChecked;
  if (!file["lastVerifiedAt"].string().empty()) {
    const string at = when(file["lastVerifiedAt"].string());
    checked = file["lastVerifiedOk"].boolean() ? text::checkedOk(at) : text::checkedBad(at);
  }
  const bool hasExpected =
      file["expected"].is(Json::Object) && !file["expected"]["conflict"].boolean();
  const bool canRepair = file["repairRecipeId"].is(Json::String);
  const bool busy = busy_ == path;
  f.card(hashOn("library-file", hash(path.c_str())), [&](Flow& c) {
    c.words(name, {.tone = Tone::plain, .size = 15, .weight = 600});
    c.text(path, {.size = 12});
    if (!inFolder) c.text(text::outsideFile, {.size = 12});
    c.text(formatBytes(file["size"].number()) + " · " + used + " · " + checked);
    if (hasExpected && c.button(hashOn("library-verify", hash(path.c_str())), text::verify,
                                {.busy = busy}))
      verify(path);
    if (canRepair && c.button(hashOn("library-repair", hash(path.c_str())), text::repair))
      openRepair(path);
    ButtonStyle danger;
    danger.look = Look::danger;
    const string sayDel = "Delete " + name;
    danger.say = sayDel.c_str();
    if (c.button(hashOn("library-delete", hash(path.c_str())), text::delete_, danger))
      openFileDelete(path);
    if (hasProgress_ && progress_["absolutePath"].string() == path &&
        progress_["state"].string() == "hashing") {
      const double total = progress_["total"].number();
      const double pct = total > 0 ? progress_["received"].number() / total * 100 : 0;
      const string message = progress_["message"].string();
      c.progress(pct, message, message);
    }
  });
}

void LibraryPage::importForm(Flow& f) {
  f.card(hash("library-import"), [&](Flow& c) {
    c.heading(text::importTitle);
    c.text(text::importLead);
    auto picker = [&](const char* label, int slot, const string& path, bool clear) {
      c.words(label, {.tone = Tone::plain, .size = 13.5f, .weight = 600});
      if (c.button(hash("library-pick", slot), text::choose)) pickRole(slot);
      if (clear && !path.empty() &&
          c.button(hash("library-clear", slot), text::clear, {.look = Look::ghost})) {
        if (slot == 1) mmprojPath_.clear();
        if (slot == 2) draftPath_.clear();
      }
      c.text(path.empty() ? text::none : path, {.size = 12});
    };
    picker(text::modelFile, 0, modelPath_, false);
    picker(text::mmprojFile, 1, mmprojPath_, true);
    picker(text::draftFile, 2, draftPath_, true);
    if (c.field(hash("library-title"), text::displayName, titleF_)) {
      if (!idTouched_) idF_.set(slugId(titleF_.get()));
    }
    if (c.field(hash("library-id"), text::recipeId, idF_)) idTouched_ = true;
    c.text(text::recipeIdNote, {.size = 12});
    c.heading(text::settings);
    c.field(hash("library-ctx"), text::presetLabels::ctxSize, ctxF_);
    c.text("8192–262144", {.size = 12});
    if (int p = c.choice(hash("library-ubatch"), text::presetLabels::ubatchSize, ubatchItems(),
                         ubatch_);
        p >= 0)
      ubatch_ = p;
    if (int p = c.choice(hash("library-batch"), text::presetLabels::batchSize, batchItems(),
                         batch_);
        p >= 0)
      batch_ = p;
    c.field(hash("library-draftn"), text::presetLabels::specDraftNMax, draftNF_);
    c.text("1–16", {.size = 12});
    if (int p = c.choice(hash("library-spec"), text::presetLabels::specType, specItems(), spec_);
        p >= 0)
      spec_ = p;
    if (int p =
            c.choice(hash("library-ck"), text::presetLabels::cacheTypeK, cacheItems(), cacheK_);
        p >= 0)
      cacheK_ = p;
    if (int p =
            c.choice(hash("library-cv"), text::presetLabels::cacheTypeV, cacheItems(), cacheV_);
        p >= 0)
      cacheV_ = p;
    if (int p =
            c.choice(hash("library-flash"), text::presetLabels::flashAttn, onOffItems(), flash_);
        p >= 0)
      flash_ = p;
    if (int p = c.choice(hash("library-fit"), text::presetLabels::fit, onOffItems(), fit_);
        p >= 0)
      fit_ = p;
    for (const string& e : formErrors_) c.text(e, {.tone = Tone::warn});
    ButtonStyle primary;
    primary.look = Look::primary;
    primary.busy = primary.disabled = busy_ == "import";
    if (c.button(hash("library-save"), busy_ == "import" ? text::saving : text::save,
                 primary))
      save();
  });
}

float LibraryPage::draw(float x, float y, float w) {
  a.header(y, x, w, text::eyebrow, text::title, text::desc);
  Flow f(a.u, x, y, w);
  if (!error_.empty()) f.notice(Tone::warn, Icon::info, string(text::readError) + " " + error_);
  if (!customError_.empty())
    f.notice(Tone::warn, Icon::info, string(text::customError) + " " + customError_);
  if (!notice_.empty()) f.text(notice_);
  if (asking_ && !hasSnapshot_) f.progress(-1, text::title, "");
  if (hasSnapshot_) {
    const double total = snapshot_["totalBytes"].number();
    const Json free = snapshot_["freeBytes"];
    f.grid(hash("library-stats"), 3, [&](int i, Flow& c) {
      if (i == 0) {
        c.heading(text::total);
        c.amount(formatBytes(total), 28);
        c.text(snapshot_["modelsDir"].string(), {.size = 12});
      } else if (i == 1) {
        c.heading(text::free);
        if (free.is(Json::Number)) c.amount(formatBytes(free.number()), 28);
        else c.text(text::freeUnknown);
      } else {
        c.heading(text::files);
        c.figure(std::to_string(snapshot_["files"].items().size()), {}, 28);
      }
    });
    if (snapshot_["outsideBytes"].number() > 0)
      f.text(text::outside(formatBytes(snapshot_["outsideBytes"].number())));
    if (snapshot_["folderMissing"].boolean()) f.text(text::folderMissing);
    const auto& files = snapshot_["files"].items();
    if (files.empty() && !snapshot_["folderMissing"].boolean())
      f.empty(text::emptyTitle, text::emptyBody);
    for (const Json& file : files) fileCard(f, file);
  }
  f.heading(text::yours, 15, 6);
  if (custom_.items().empty()) {
    f.text(text::yoursEmpty);
  } else {
    f.grid(hash("library-custom"), 2, [&](int i, Flow& c) {
      int n = 0;
      for (const Json& r : custom_.items()) {
        if (n++ % 2 != i) continue;
        const string id = r["id"].string();
        const string title = r["title"].string(id.c_str());
        c.card(hashOn("library-recipe", hash(id.c_str())), [&](Flow& d) {
          d.words(title, {.tone = Tone::plain, .size = 15, .weight = 600});
          d.text(id, {.size = 12});
          d.text(text::memoryUnknown, {.size = 12});
          ButtonStyle danger;
          const string sayRemove = "Remove " + title;
          danger.say = sayRemove.c_str();
          if (d.button(hashOn("library-recipe-delete", hash(id.c_str())),
                       text::deleteRecipe, danger))
            openRecipeDelete(id);
        });
      }
    });
  }
  if (f.button(hash("library-import-toggle"),
               importOpen_ ? text::importHide : text::importOpen, {.look = Look::primary}))
    importOpen_ = !importOpen_;
  if (busy_ == "repair" &&
      f.button(hash("library-repair-stop"), text::stopRepair, {.look = Look::ghost})) {
    a.s.core->call("library:repair-stop", {}, [this](const Json& v, const string& error) {
      if (!error.empty())
        notice_ = error;
      else if (!v["ok"].boolean())
        notice_ = v["error"].string();
      a.u.again();
    });
  }
  if (importOpen_) importForm(f);
  if (dialog_.open) {
    a.modal(dialog_.title, [this](Rect q) {
      Confirm& m = dialog_;
      float y = q.y;
      y += a.paragraph(m.body, q.x, y, q.w, {14, 400, Face::body, 22.4f},
                       a.u.t->muted) + 16;
      y += a.paragraph(text::willRemove, q.x, y, q.w, {13.5f, 600}, a.u.t->text2) + 6;
      if (m.remove.empty()) y += a.paragraph(text::nothingRemoved, q.x, y, q.w,
                                             {13.5f, 400, Face::body, 21.6f},
                                             a.u.t->muted) + 6;
      for (const string& r : m.remove)
        y += a.paragraph(r, q.x, y, q.w, {12, 400, Face::mono, 19.2f},
                         a.u.t->muted) + 4;
      if (!m.keep.empty()) {
        y += a.paragraph(text::willKeep, q.x, y, q.w, {13.5f, 600}, a.u.t->text2) + 6;
        for (auto& k : m.keep)
          y += a.paragraph(k.first + " \u2014 " + k.second, q.x, y, q.w,
                           {13.5f, 400, Face::body, 21.6f}, a.u.t->muted) + 4;
      }
      y += a.paragraph(text::stops, q.x, y, q.w, {13.5f, 600}, a.u.t->text2) + 6;
      if (m.stopped.empty()) y += a.paragraph(text::noneStop, q.x, y, q.w,
                                              {13.5f, 400, Face::body, 21.6f},
                                              a.u.t->muted) + 6;
      for (auto& s : m.stopped)
        y += a.paragraph(s.second, q.x, y, q.w, {13.5f, 400, Face::body, 21.6f},
                         a.u.t->muted) + 4;
      y += 12;
      ButtonStyle danger;
      danger.look = Look::danger;
      const float wb = a.u.buttonWidth(m.confirm.c_str(), danger);
      if (a.u.button(hash("library-confirm"), q.x, y, m.confirm.c_str(), danger)) {
        if (m.run) m.run();
        return y + 50 - q.y;
      }
      ButtonStyle ghost;
      ghost.look = Look::ghost;
      if (a.u.button(hash("library-cancel"), q.x + wb + 8, y, text::cancel, ghost)) {
        m.open = false;
        return y + 50 - q.y;
      }
      return y + 50 - q.y;
    });
  }
  return f.bottom();
}

}  // namespace

std::unique_ptr<Page> makeLibrary(App& a) { return std::make_unique<LibraryPage>(a); }

}  // namespace app
