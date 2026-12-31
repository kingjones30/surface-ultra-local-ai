// The page's traffic with the core: listing, reading, writing, renaming, deleting and exporting chats. The
// page never touches the chat files itself; every answer arrives on the window's thread, where it is shown.
#include "chat.h"
#include <algorithm>
#include "system.h"

namespace app {
namespace {
namespace text = copy::chat;

std::string field(double v) {
  return known(v) ? number(v) : std::string();
}

}  // namespace

Summary ChatPage::summaryFrom(const Json& v) const {
  Summary out;
  out.id = v["id"].string();
  out.title = v["title"].string();
  if (v["modelId"].is(Json::String))
    out.modelId = v["modelId"].string();
  out.updatedAt = v["updatedAt"].string();
  out.search = v["searchText"].string();
  return out;
}

void ChatPage::listNow(const Chat& c) {
  list_.erase(std::remove_if(list_.begin(), list_.end(), [&](const Summary& x) { return x.id == c.id; }),
              list_.end());
  list_.push_back(summaryOf(c));
  sortSummaries(list_);
}

void ChatPage::askList() {
  s.core->call("chat:list", {}, [this](const Json& v, const std::string& error) {
    listed_ = true;
    if (!error.empty() || !v["ok"].boolean()) {
      listError_ = error.empty() ? v["error"].string("The saved chats could not be read.") : error;
      if (!active_)
        blank();
      u.again();
      return;
    }
    list_.clear();
    for (const Json& item : v["chats"].items())
      list_.push_back(summaryFrom(item));
    unreadable_ = static_cast<int>(v["unreadable"].items().size());
    if (!active_) {
      if (!list_.empty())
        askRead(list_[0].id);
      else
        blank();
    }
    u.focus(kSay);
    u.again();
  });
}

void ChatPage::askRead(const std::string& id) {
  if (!isChatId(id)) {
    banner_ = "That chat is not on this PC.";
    return;
  }
  if (const auto it = unsaved_.find(id); it != unsaved_.end()) {  // newer than the file
    show(Chat(it->second.chat));
    return;
  }
  wanted_ = id;
  s.core->call("chat:read", {Json(id)}, [this, id](const Json& v, const std::string& error) {
    if (wanted_ != id)
      return;  // another chat was opened meanwhile
    Chat loaded;
    if (!error.empty() || !v["ok"].boolean() || !readChat(v["chat"], loaded)) {
      banner_ = error.empty() ? v["error"].string("That chat is not on this PC.") : error;
      if (!active_)
        blank();
      u.again();
      return;
    }
    show(std::move(loaded));
  });
}

// Saves the open chat on another thread. What is not on the disk yet stays in unsaved_, so switching to
// another chat, coming back or closing the app never loses a word.
void ChatPage::keep() {
  if (!active_)
    return;
  saveAt_ = 0;
  dirty_ = false;
  unsaved_[now_.id] = {now_, ++order_, false};
  saveNext();
}

void ChatPage::saveNext() {
  const auto next = std::find_if(unsaved_.begin(), unsaved_.end(), [](const auto& i) { return !i.second.failed; });
  if (saving_ || next == unsaved_.end())
    return;
  saving_ = true;
  const std::string id = next->first;
  const double order = next->second.order;
  s.core->call("chat:write", {writeChat(next->second.chat), Json(order)},
               [this, id, order](const Json& v, const std::string& error) {
                 saving_ = false;
                 const auto it = unsaved_.find(id);
                 const bool newest = it != unsaved_.end() && it->second.order == order;
                 const bool good = error.empty() && v["ok"].boolean();
                 if (!good)
                   banner_ = error.empty() ? v["error"].string() : error;
                 if (newest && good) {
                   listNow(it->second.chat);
                   unsaved_.erase(it);
                 } else if (newest) {
                   it->second.failed = true;  // the next change tries again, and so does closing the app
                 }
                 saveNext();
                 u.again();
               });
}

// The app is ending and nothing would wait for an answer any more, so this happens here and now.
std::string ChatPage::saveNow() {
  std::string why;
  for (auto it = unsaved_.begin(); it != unsaved_.end();) {
    std::string wrong;
    try {
      const Json done = s.core->ask("chat:write", {writeChat(it->second.chat), Json(it->second.order)});
      if (!done["ok"].boolean())
        wrong = done["error"].string("The chat could not be written.");
    } catch (const std::exception& e) {
      wrong = e.what();
    }
    it = wrong.empty() ? unsaved_.erase(it) : std::next(it);
    if (!wrong.empty())
      why = wrong;
  }
  return why;
}

void ChatPage::touched() {
  dirty_ = true;
  now_.updatedAt = nowIso();
  saveAt_ = GetTickCount64() + 400;
  u.after(410);
}

void ChatPage::show(Chat c) {
  wanted_.clear();
  const bool any = lastUser(c.messages) >= 0;
  titled_ = any || c.title != "New chat";
  dirty_ = false;
  preferred_ = c.modelId;
  system_.set(c.settings.systemPrompt);
  temperature_.set(field(c.settings.temperature));
  most_.set(field(c.settings.maxTokens));
  badTemperature_ = false;
  badMost_ = false;
  editing_.clear();
  renaming_.clear();
  say_.set("");
  image_ = {};
  imageNote_.clear();
  views_.clear();
  pictures_.clear();
  sizedW_ = 0;
  live_ = {};
  now_ = std::move(c);
  active_ = true;
  u.stickTo(kThread);
  u.again();
}

// The model used last. Without one: a model that is loaded, so that the first answer comes at once.
std::string ChatPage::modelForNew() const {
  const Recipe* wanted = s.recipe(preferred_);
  if (wanted && s.isDone(*wanted))
    return preferred_;
  if (!preferred_.empty() && ((s.router.running && s.router.find(preferred_)) || edition().owns(preferred_)))
    return preferred_;
  const std::vector<const Recipe*> have = s.downloaded();
  for (const Recipe* r : have) {
    const EngineModel* m = s.router.running ? s.router.find(r->id) : nullptr;
    if (m && m->state == "loaded")
      return r->id;
  }
  return have.empty() ? std::string() : have[0]->id;
}

void ChatPage::blank() {
  wanted_.clear();
  Chat c;
  c.id = newId();
  c.title = "New chat";
  c.createdAt = nowIso();
  c.updatedAt = c.createdAt;
  c.modelId = modelForNew();
  if (const Recipe* recipe = s.recipe(c.modelId)) {
    c.settings.temperature = recipe->temperature;
    c.settings.maxTokens = recipe->maxTokens;
  }
  const std::string before = preferred_;
  show(std::move(c));
  if (preferred_.empty())
    preferred_ = before;
  titled_ = false;
}

void ChatPage::begin() {
  close();
  banner_.clear();
  blank();
  u.focus(kSay);
}

void ChatPage::open() {
  if (opened_)
    return;
  opened_ = true;
  askList();
}

void ChatPage::close() {
  if (!active_)
    return;
  const bool was = talk_ != nullptr;
  stop();
  if (was || dirty_ || saveAt_)
    keep();
}

void ChatPage::renamed(const std::string& id) {
  const std::string title = cutUnits(oneSpace(trim(rename_.get())), 120);
  if (title.empty()) {
    banner_ = text::needName;
    return;
  }
  renaming_.clear();
  if (active_ && now_.id == id) {
    now_.title = title;
    titled_ = true;
    keep();
    return;
  }
  if (const auto it = unsaved_.find(id); it != unsaved_.end()) {
    it->second.chat.title = title;
    it->second.order = ++order_;
    it->second.failed = false;
    saveNext();
    return;
  }
  s.core->call("chat:rename", {Json(id), Json(title)}, [this](const Json& v, const std::string& error) {
    Chat renamed;
    if (!error.empty() || !v["ok"].boolean())
      banner_ = error.empty() ? v["error"].string() : error;
    else if (readChat(v["chat"], renamed))
      listNow(renamed);
    u.again();
  });
}

void ChatPage::remove(const std::string& id) {
  if (active_ && now_.id == id) {
    stop();
    dirty_ = false;
    saveAt_ = 0;
    active_ = false;
  }
  unsaved_.erase(id);
  const bool listed = std::any_of(list_.begin(), list_.end(), [&](const Summary& x) { return x.id == id; });
  // The order makes a save that is still under way come too late, so the file does not come back.
  s.core->call("chat:delete", {Json(id), Json(++order_)}, [this, id, listed](const Json& v, const std::string& error) {
    if (listed && (!error.empty() || !v["ok"].boolean())) {
      banner_ = error.empty() ? v["error"].string() : error;
    } else {
      list_.erase(std::remove_if(list_.begin(), list_.end(), [&](const Summary& x) { return x.id == id; }),
                  list_.end());
    }
    if (!active_) {
      if (!list_.empty())
        askRead(list_[0].id);
      else
        blank();
    }
    u.again();
  });
}

void ChatPage::exportNow() {
  sys::post([this] {
    const Json filters = Json::array({Json::object({{"name", "Markdown"}, {"extensions", Json::array({"md"})}}),
                                      Json::object({{"name", "JSON"}, {"extensions", Json::array({"json"})}})});
    const Json answer = sys::fileDialog(Json::object({{"title", text::export_},
                                                      {"defaultPath", exportFileName(now_.title)},
                                                      {"filters", filters}}),
                                        true);
    if (answer["canceled"].boolean() || answer["filePaths"].items().empty()) {
      u.again();
      return;
    }
    const std::string path = answer["filePaths"].items()[0].string();
    const size_t dot = path.find_last_of('.');
    const std::string format = dot == std::string::npos ? "" : lower(path.substr(dot + 1));
    s.core->call("chat:export", {Json(path), Json(format), writeChat(now_)},
                 [this](const Json& v, const std::string& error) {
                   if (!error.empty() || !v["ok"].boolean())
                     banner_ = error.empty() ? v["error"].string() : error;
                   u.again();
                 });
  });
}

}  // namespace app
