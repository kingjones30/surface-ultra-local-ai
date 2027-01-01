// Ask your documents: collections of your own files, and answers that cite them.
#include <algorithm>
#include <cstdio>
#include <cstring>
#include <functional>
#include <memory>
#include "app.h"
#include "flow.h"
#include "docs_rules.h"
#include "system.h"
#include "talk.h"

using std::string;
using std::vector;

namespace app {
namespace {

namespace text = copy::docs;
using ui::Flow;
using ui::Tone;

vector<docs_rules::Passage> passagesOf(const Json& list) {
  vector<docs_rules::Passage> out;
  for (const Json& p : list.items()) {
    out.push_back({p["n"].integer(), p["chunkId"].string(), p["fileName"].string(), p["text"].string(),
        p["page"].integer(),
        p["pageEnd"].integer(), p["score"].is(Json::Number), p["score"].number(0)});
  }
  return out;
}

// Sentences with a choice in them; the fixed ones come from the words both editions share.
string pagesSay(const Json& v) {
  if (!v.is(Json::Number)) return "No page numbers";
  const long n = v.integer();
  return std::to_string(n) + (n == 1 ? " page" : " pages");
}
string passagesSay(long n) { return std::to_string(n) + (n == 1 ? " passage" : " passages"); }
string indexedSay(const string& name, const Json& pages, long chunks, long seconds) {
  const string p = pages.is(Json::Number) ? pagesSay(pages) : "no page numbers";
  return name + " is ready: " + p + ", " + std::to_string(chunks) + " passages, " +
         std::to_string(seconds) + "s";
}
string pickChatModel(const vector<const Recipe*>& have, const vector<string>& loaded) {
  if (have.empty()) return {};
  for (const string& id : loaded)
    for (auto* r : have)
      if (r->id == id) return id;
  return have[0]->id;
}

class DocsPage : public Page {
 public:
  using Page::Page;
  void open() override;
  float draw(float x, float y, float w) override;
  void pushed(const string& channel, const Json& value) override;
  bool dropped(const vector<std::wstring>& files) override;

 private:
  struct Turn {
    string id, question, answer, note, error, speed;
    Json passages = Json::array();
    bool done = false;
    std::shared_ptr<Talk> talk;
  };
  const Json* current() const;
  string modelId() const;
  void refreshLists();
  void create();
  void saveName();
  void confirmDelete();
  void addPicked();
  void addPaths(vector<string> paths);
  void reindex(const string& fileId);
  void ask();
  void fileRow(Flow& f, const Json& file, const string& collectionId);
  void turnCard(Flow& f, const Turn& turn);

  bool hasLists_ = false, askingLists_ = false, asking_ = false;
  string root_, selected_, banner_, busyId_, pendingDelete_, renameFor_;
  Json collections_ = Json::array(), progress_;
  bool hasProgress_ = false;
  Field nameF_, renameF_, questionF_; // renameF_ follows the picked collection, like the web
  static bool docNameOk(const string& name) {
    string low = lower(name);
    for (const char* end : {".pdf", ".docx", ".md", ".markdown", ".txt", ".html", ".htm"}) {
      const size_t n = strlen(end);
      if (low.size() >= n && low.compare(low.size() - n, n, end) == 0) return true;
    }
    return false;
  }
  vector<Turn> turns_;
};

const Json* DocsPage::current() const {
  for (const Json& c : collections_.items())
    if (c["id"].string() == selected_) return &c;
  return nullptr;
}

string DocsPage::modelId() const {
  return pickChatModel(a.s.downloaded(), a.s.router.loaded());
}

void DocsPage::open() { refreshLists(); }

void DocsPage::refreshLists() {
  if (askingLists_) return;
  askingLists_ = true;
  a.s.core->call("docs:info", {}, [this](const Json& v, const string& error) {
    if (error.empty()) root_ = v["root"].string();
    a.s.core->call("docs:list", {}, [this](const Json& l, const string& err) {
      askingLists_ = false;
      if (!err.empty()) {
        banner_ = err;
      } else {
        collections_ = l["collections"];
        if (!collections_.is(Json::Array)) collections_ = Json::array();
        bool kept = false;
        for (const Json& c : collections_.items()) kept |= c["id"].string() == selected_;
        if (!kept) selected_ = collections_.items().empty() ? "" : collections_[0]["id"].string();
        hasLists_ = true;
      }
      a.u.again();
    });
    a.u.again();
  });
}

void DocsPage::pushed(const string& channel, const Json& value) {
  if (channel != "docs:progress") return;
  progress_ = value;
  hasProgress_ = true;
  a.u.again();
}

bool DocsPage::dropped(const vector<std::wstring>& files) {
  const Json* at = current();
  if (!at || files.empty() || !busyId_.empty()) return false;
  banner_.clear();
  vector<string> paths;
  string rejected;
  for (auto& f : files) {
    const string path = os::utf8(f);
    if (!docNameOk(path)) {
      if (!rejected.empty()) rejected += " ";
      rejected += text::wrongType(path);
      continue;
    }
    paths.push_back(path);
  }
  if (!rejected.empty()) banner_ = rejected;
  if (paths.empty()) return true;
  busyId_ = selected_;
  addPaths(std::move(paths));
  return true;
}

void DocsPage::create() {
  const string name = trim(nameF_.get());
  banner_.clear();
  a.s.core->call("docs:create", {Json(name)}, [this](const Json& v, const string& error) {
    if (!error.empty()) {
      banner_ = error;
    } else if (!v["ok"].boolean()) {
      banner_ = v["error"].string();
    } else {
      nameF_.set("");
      selected_ = v["collection"]["id"].string(selected_.c_str());
      refreshLists();
    }
    a.u.again();
  });
}

void DocsPage::saveName() {
  const Json* at = current();
  if (!at) return;
  banner_.clear();
  const string name = trim(renameF_.get());
  a.s.core->call("docs:rename", {Json(at->operator[]("id").string()), Json(name)},
                 [this](const Json& v, const string& error) {
                   banner_ = !error.empty() ? error : v["error"].string();
                   if (banner_.empty()) refreshLists();
                   a.u.again();
                 });
}

void DocsPage::confirmDelete() {
  if (pendingDelete_.empty()) return;
  const string id = pendingDelete_;
  a.s.core->call("docs:delete", {Json(id)}, [this, id](const Json& v, const string& error) {
    if (!error.empty()) {
      banner_ = error;
    } else if (!v["ok"].boolean()) {
      banner_ = v["error"].string();
    } else {
      pendingDelete_.clear();
      if (selected_ == id) selected_.clear();
      refreshLists();
    }
    a.u.again();
  });
}

void DocsPage::addPicked() {
  const Json* at = current();
  if (!at) return;
  sys::post([this, id = at->operator[]("id").string()] {
    Json filter = Json::object({{"name", "Documents"},
                                {"extensions", Json::array({"pdf", "docx", "md", "markdown",
                                                           "txt", "html", "htm"})}});
    Json answer = sys::fileDialog(Json::object({{"title", text::add},
                                                {"multi", true},
                                                {"filters", Json::array({filter})}}),
                                  false);
    const Json& picked = answer["filePaths"];
    if (answer["canceled"].boolean() || picked.items().empty()) return;
    vector<string> paths;
    for (const Json& p : picked.items()) paths.push_back(p.string());
    banner_.clear();
    busyId_ = id;
    addPaths(std::move(paths));
    a.u.again();
  });
}

void DocsPage::addPaths(vector<string> paths) {
  const Json* at = current();
  if (!at) {
    busyId_.clear();
    return;
  }
  Json items = Json::array();
  for (const string& p : paths) items.push(Json::object({{"path", p}}));
  const string id = at->operator[]("id").string();
  a.s.core->call(
      "docs:add", {Json(id), items}, [this](const Json& v, const string& error) {
        busyId_.clear();
        if (!error.empty()) {
          banner_ = error;
        } else if (!v["error"].string().empty()) {
          banner_ = v["error"].string();
        } else {
          string both;
          for (const Json& e : v["errors"].items()) {
            if (!both.empty()) both += " ";
            both += e.string();
          }
          if (!both.empty()) banner_ = both;
        }
        refreshLists();
        a.u.again();
      });
}

void DocsPage::reindex(const string& fileId) {
  const Json* at = current();
  if (!at) return;
  banner_.clear();
  busyId_ = fileId;
  a.s.core->call("docs:reindex",
                 {Json(at->operator[]("id").string()), Json(fileId)},
                 [this](const Json& v, const string& error) {
                   busyId_.clear();
                   if (!error.empty())
                     banner_ = error;
                   else if (!v["ok"].boolean())
                     banner_ = v["error"].string();
                   refreshLists();
                   a.u.again();
                 });
}

void DocsPage::ask() {
  const Json* at = current();
  if (!at) return;
  const string id = at->operator[]("id").string();
  const string question = trim(questionF_.get());
  if (question.empty()) {
    banner_ = text::needQuestion;
    return;
  }
  if (!at->operator[]("chunks").is(Json::Number) || at->operator[]("chunks").number() <= 0) {
    banner_ = text::emptyCollection;
    return;
  }
  const string model = modelId();
  if (model.empty()) {
    banner_ = text::noModel;
    return;
  }
  banner_.clear();
  asking_ = true;
  questionF_.set("");
  Turn turn;
  turn.id = newId();
  turn.question = question;
  turns_.push_back(turn);
  const string me = turn.id;
  auto patch = [this, me](std::function<void(Turn&)> edit) {
    for (Turn& t : turns_)
      if (t.id == me) {
        edit(t);
        break;
      }
    a.u.again();
  };
  a.s.core->call(
      "docs:ask", {Json(id), Json(question)},
      [this, patch, model, question](const Json& v, const string& error) {
        if (!error.empty() || !v["ok"].boolean()) {
          patch([&](Turn& t) {
            t.error = text::chatFailed(!error.empty() ? error : v["error"].string());
            t.done = true;
          });
          asking_ = false;
          a.u.again();
          return;
        }
        string note;
        if (!v["embedModel"].string().empty()) note = v["embedModel"].string();
        if (!v["rerankModel"].string().empty())
          note += (note.empty() ? "" : " · ") + v["rerankModel"].string();
        patch([&](Turn& t) {
          t.passages = v["passages"];
          t.note = note;
        });
        Json messages = Json::array();
        for (const docs_rules::DocsMessage& m : docs_rules::buildDocsMessages(question, passagesOf(v["passages"])))
          messages.push(Json::object({{"role", m.role}, {"content", m.content}}));
        auto talk = std::make_shared<Talk>();
        patch([&](Turn& t) { t.talk = talk; });
        talk->piece = [patch](string text, string) {
          patch([&](Turn& t) { t.answer += text; });
        };
        talk->done = [this, patch](const EngineResult& r, const su_chat_result& n) {
          patch([&](Turn& t) {
            t.done = true;
            if (!r) {
              t.error = text::chatFailed(redact(r.error));
            } else if (n.generated_tokens > 0 && n.generate_ms > 0) {
              char b[48];
              snprintf(b, sizeof b, "%.1f tokens/s",
                       n.generated_tokens * 1000. / n.generate_ms);
              t.speed = b;
            }
          });
          asking_ = false;
          a.u.again();
        };
        Talk::begin(talk, a.s.engine(),
                    Json::object({{"model", model}, {"messages", messages}}));
      });
}

void DocsPage::fileRow(Flow& f, const Json& file, const string& collectionId) {
  const string name = file["name"].string();
  const string id = file["id"].string();
  const bool bad = file["status"].string() == "error";
  string line = bad ? string(text::error) : text::ready;
  if (bad && !file["error"].string().empty()) line += ": " + file["error"].string();
  line += " · " + pagesSay(file["pages"]) + " · " + passagesSay(file["chunks"].integer()) +
          " · " + text::seconds(std::to_string(file["seconds"].integer()));
  const bool busy = busyId_ == id;
  f.card(hashOn("docs-file", hash(id.c_str())), [&](Flow& c) {
    c.words(name, {.tone = Tone::plain, .size = 15, .weight = 600});
    c.text(line, {.tone = bad ? Tone::warn : Tone::muted});
    ButtonStyle re;
    const string say = "Read again " + name;
    re.say = say.c_str();
    re.busy = re.disabled = busy || !busyId_.empty();
    if (c.button(hashOn("docs-reindex", hash(id.c_str())), text::reindex, re))
      reindex(id);
  });
  (void)collectionId;
}

void DocsPage::turnCard(Flow& f, const Turn& turn) {
  f.card(hashOn("docs-turn", hash(turn.id.c_str())), [&](Flow& c) {
    c.words(text::question, {.tone = Tone::plain, .size = 13.5f, .weight = 600});
    c.text(turn.question);
    if (!turn.note.empty()) c.text(string(text::where) + ": " + turn.note, {.size = 12});
    if (!turn.answer.empty()) c.text(turn.answer);
    if (!turn.error.empty()) c.text(turn.error, {.tone = Tone::warn});
    if (turn.done && !turn.answer.empty() && turn.speed.empty()) c.text(text::noSpeed);
    if (!turn.speed.empty()) c.text(turn.speed, {.size = 12});
    const vector<docs_rules::Passage> all = passagesOf(turn.passages);
    const vector<int> numbers = docs_rules::parseCitations(ui::wide(turn.answer), all.size());
    bool any = false;
    for (const docs_rules::Passage& p : all) {
      if (std::find(numbers.begin(), numbers.end(), p.n) == numbers.end()) continue;
      if (!any) c.heading(text::cited, 13.5f);
      any = true;
      c.card(hash("docs-passage", static_cast<long long>(hash(turn.id)) + p.n), [&](Flow& d) {
        d.heading(std::to_string(p.n) + ". " + docs_rules::passageWhere(p.fileName, p.page, p.pageEnd), 13.5f);
        d.text(p.text);
        if (p.hasScore) d.text(text::score(number(std::round(p.score * 1000) / 1000)), {.size = 12});
      });
    }
    if (turn.done && !turn.answer.empty() && !any) c.text(text::noCitations);
  });
}

float DocsPage::draw(float x, float y, float w) {
  a.header(y, x, w, text::eyebrow, text::title, text::desc);
  Flow f(a.u, x, y, w);
  if (!root_.empty()) f.text(text::savedAt(root_), {.size = 12});
  const bool servicesUp = a.s.services.known && a.s.services.running;
  const bool routerUp = a.s.router.known && a.s.router.running;
  if (a.s.services.known && !servicesUp) {
    f.card(hash("docs-services"), [&](Flow& c) {
      string down = text::servicesDown;
      if (!a.s.services.error.empty()) down += " " + a.s.services.error;
      c.text(down, {.tone = Tone::warn});
      if (c.button(hash("docs-start-services"), text::startServices, {.look = Look::primary}))
        a.s.startServices();
    });
  }
  if (servicesUp && a.s.router.known && !routerUp) {
    f.card(hash("docs-router"), [&](Flow& c) {
      c.text(text::routerDown, {.tone = Tone::warn});
      if (c.button(hash("docs-start-router"), text::startRouter, {.look = Look::primary}))
        a.s.startRouter();
    });
  }
  const string model = modelId();
  if (servicesUp && routerUp && model.empty()) {
    f.card(hash("docs-model"), [&](Flow& c) {
      c.text(text::noModel, {.tone = Tone::warn});
      if (c.button(hash("docs-go-models"), text::noModelAction, {.look = Look::primary}))
        a.go("models");
    });
  }
  if (!model.empty()) f.text(text::modelLine(model) + " " + text::slowFirst);
  if (!banner_.empty()) f.notice(Tone::warn, Icon::info, banner_);
  if (askingLists_ && !hasLists_) f.progress(-1, text::title, "");
  f.card(hash("docs-new"), [&](Flow& c) {
    c.heading(text::newCollection);
    c.field(hash("docs-name"), text::name, nameF_, {.hint = text::namePlaceholder});
    if (c.button(hash("docs-create"), text::create, {.look = Look::primary})) create();
  });
  if (hasLists_ && collections_.items().empty()) f.empty(text::emptyTitle, text::emptyText);
  for (const Json& c : collections_.items()) {
    const string id = c["id"].string();
    ButtonStyle chip;
    if (id == selected_) chip.look = Look::primary;
    if (f.button(hashOn("docs-pick", hash(id.c_str())), c["name"].string(id.c_str()).c_str(),
                 chip)) {
      selected_ = id;
      renameF_.set(c["name"].string());
    }
  }
  const Json* at = current();
  if (at) {
    const string cur = (*at)["id"].string();
    const string curName = (*at)["name"].string();
    if (renameFor_ != cur) {
      renameF_.set(curName);
      renameFor_ = cur;
    }
    f.card(hash("docs-current"), [&](Flow& c) {
      c.field(hash("docs-rename"), text::rename, renameF_);
      if (c.button(hash("docs-save-name"), text::rename)) saveName();
      ButtonStyle danger;
      const string say = "Delete " + curName;
      danger.say = say.c_str();
      if (c.button(hash("docs-delete"), text::delete_, danger)) pendingDelete_ = cur;
      if ((*at)["chunks"].is(Json::Number)) c.text(passagesSay((*at)["chunks"].integer()));
      c.text(text::drop);
      ButtonStyle add;
      add.look = Look::primary;
      add.icon = Icon::folder;
      add.busy = add.disabled = !busyId_.empty();
      if (c.button(hash("docs-add"), text::add, add)) addPicked();
      if (hasProgress_ && progress_["collectionId"].string() == cur) {
        const string phase = progress_["phase"].string();
        const string file = progress_["fileName"].string();
        string line = file;
        if (phase == "reading") line = text::reading(file);
        if (phase == "embedding")
          line = text::embedding(file, std::to_string(progress_["embedded"].integer()),
                                 std::to_string(progress_["chunks"].integer()),
                                 std::to_string(progress_["seconds"].integer()));
        if (phase == "done")
          line = indexedSay(file, progress_["pages"], progress_["chunks"].integer(),
                            progress_["seconds"].integer());
        if (phase == "error") line = text::failed(file, progress_["error"].string());
        c.text(line);
        const double chunks = progress_["chunks"].number();
        const double embedded = progress_["embedded"].number();
        if (phase == "embedding" && chunks > 0)
          c.progress(embedded / chunks * 100, line, line);
        if (phase == "done")
          c.text(indexedSay(file, progress_["pages"], progress_["chunks"].integer(),
                            progress_["seconds"].integer()));
      }
      c.heading(text::files);
      if ((*at)["files"].items().empty()) c.text(text::noFiles);
      for (const Json& file : (*at)["files"].items()) fileRow(f, file, cur);
      EditStyle many;
      many.many = true;
      many.hint = text::questionPlaceholder;
      c.field(hash("docs-question"), text::question, questionF_, many);
      ButtonStyle askStyle;
      askStyle.look = Look::primary;
      askStyle.busy = asking_;
      askStyle.disabled = !servicesUp || !routerUp || model.empty() || asking_;
      if (c.button(hash("docs-ask"), asking_ ? text::asking : text::askButton, askStyle))
        if (!asking_) ask();
    });
  }
  for (const Turn& t : turns_) turnCard(f, t);
  if (!pendingDelete_.empty()) {
    a.modal(text::deleteTitle, [this](Rect q) {
      float y = q.y;
      y += a.paragraph(text::deleteBody, q.x, y, q.w, {14, 400, Face::body, 22.4f},
                       a.u.t->muted) + 16;
      ButtonStyle ghost;
      ghost.look = Look::ghost;
      if (a.u.button(hash("docs-cancel"), q.x, y, text::cancel, ghost)) pendingDelete_.clear();
      ButtonStyle danger;
      danger.look = Look::danger;
      const float wb = a.u.buttonWidth(text::cancel, ghost);
      if (a.u.button(hash("docs-confirm"), q.x + wb + 8, y, text::delete_, danger)) {
        confirmDelete();
        return y + 50 - q.y;
      }
      return y + 50 - q.y;
    });
  }
  return f.bottom();
}

}  // namespace

std::unique_ptr<Page> makeDocs(App& a) { return std::make_unique<DocsPage>(a); }

}  // namespace app