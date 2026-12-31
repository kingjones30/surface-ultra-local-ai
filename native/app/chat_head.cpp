// The head of a chat: its model, which also says whether it is loaded, the Thinking choice, and the buttons.
#include "chat.h"
#include <algorithm>
#include "system.h"

namespace app {
namespace {
namespace text = copy::chat;
}  // namespace

ChatPage::ModelOptions ChatPage::modelOptions() const {
  ModelOptions o;
  auto mark = [&](const std::string& id) {
    const EngineModel* m = s.router.find(id);
    if (m && m->state == "loaded")
      return std::string(" · ") + text::loaded;
    if (m && m->state == "loading")
      return std::string(" · ") + text::loading;
    return std::string();
  };
  for (const Recipe* r : s.downloaded()) {
    o.ids.push_back(r->id);
    o.names.push_back(r->title + mark(r->id));
  }
  if (s.router.running) {
    for (const EngineModel& m : s.router.models) {
      if (std::find(o.ids.begin(), o.ids.end(), m.id) != o.ids.end())
        continue;
      o.ids.push_back(m.id);
      o.names.push_back(m.id + mark(m.id));
    }
  }
  for (const OtherModel& m : edition().models()) {
    o.ids.push_back(m.id);
    std::string name = m.title + " · " + edition().engineName();
    if (m.loaded)
      name += std::string(" · ") + text::loaded;
    else if (!m.refused.empty())
      name += " · not ready";
    o.names.push_back(name);
  }
  if (!now_.modelId.empty() && std::find(o.ids.begin(), o.ids.end(), now_.modelId) == o.ids.end()) {
    o.ids.push_back(now_.modelId);
    o.names.push_back(now_.modelId + " · " + text::notOnPc);
  }
  for (size_t i = 0; i < o.ids.size(); i++) {
    if (o.ids[i] == now_.modelId)
      o.at = static_cast<int>(i);
  }
  if (o.at < 0) {
    o.ids.insert(o.ids.begin(), "");
    if (!s.router.known)
      o.names.insert(o.names.begin(), text::checkingRouter);
    else if (o.ids.size() == 1)
      o.names.insert(o.names.begin(), text::noModels);
    else
      o.names.insert(o.names.begin(), text::model);
    o.at = 0;
  }
  return o;
}

// The Thinking choice must show all of "Thinking: model default"; where the window is too narrow for that,
// short words stay and the full text remains the choice's name for screen readers.
float ChatPage::thinkingWidth(const std::vector<std::string>& options) const {
  float w = 0;
  for (const std::string& o : options)
    w = std::max(w, u.measure(o, {13.5f}));
  return w + 44;
}

void ChatPage::head(float& y, float x, float w, bool alone) {
  auto& c = *u.t;
  constexpr float kTall = 38.25f, kButton = (38.25f - 34) / 2;
  ui::Text& title = u.text(text::title, {22, 600, Face::display, 27, -.4f});
  ButtonStyle list, more, out;
  more.disabled = !active_;
  out.disabled = now_.messages.empty() || !active_;
  const float listW = alone ? u.buttonWidth("Chats", list) + 8 : 0;
  const float moreW = u.buttonWidth(text::settings, more), outW = u.buttonWidth(text::export_, out);
  const float buttons = listW + moreW + 8 + outW;
  // The model stands beside the name of the page. The buttons follow while it keeps enough room, else a row below.
  constexpr float kModel = 190;
  const float left = title.w + 16;
  const std::vector<std::string>* thinking = nullptr;
  float choice = 0;
  if (elsewhere()) {
    static const std::vector<std::string> full = {"Thinking: model default", "Thinking: on", "Thinking: off"};
    static const std::vector<std::string> brief = {"Default", "On", "Off"};
    thinking = w - left - buttons - 16 - thinkingWidth(full) >= kModel ? &full : &brief;
    choice = thinkingWidth(*thinking);
  }
  const bool one = w - left - choice - buttons - 12 >= kModel;
  u.draw(title, x, y + (kTall - title.h) / 2, c.text);
  u.heading({x, y, title.w, kTall}, text::title, 1);
  const float end = one ? x + w - buttons - 12 : x + w;
  if (thinking) {
    const int have = !now_.settings.thinking ? 0 : *now_.settings.thinking ? 1 : 2;
    const Rect box{end - choice + 8, y, choice - 8, kTall};
    const int picked = u.select(hash("chat-thinking"), box, *thinking, have, text::thinking, talk_ != nullptr);
    if (picked >= 0 && picked != have) {
      if (picked == 0)
        now_.settings.thinking = std::nullopt;
      else
        now_.settings.thinking = picked == 1;
      touched();
    }
  }
  ModelOptions o = modelOptions();
  const Rect modelBox{x + left, y, end - choice - x - left, kTall};
  const bool modelBusy = talk_ != nullptr || (o.ids.size() == 1 && o.ids[0].empty());
  const int p = u.select(hash("chat-model"), modelBox, o.names, o.at, text::model, modelBusy);
  if (p >= 0 && p != o.at && !o.ids[p].empty())
    pick(o.ids[p]);
  const float by = one ? y + kButton : y + kTall + 8;
  float bx = x + w - buttons;
  if (alone && u.button(hash("chat-list-open"), bx, by, "Chats", list))
    chatsDrawer();
  bx += listW;
  if (u.button(hash("chat-settings"), bx, by, text::settings, more))
    settingsDrawer();
  if (u.button(hash("chat-export"), bx + moreW + 8, by, text::export_, out))
    exportNow();
  y = (one ? y + kTall : by + 34) + 12;
  u.fill({x - 17, y, w + 34, 1}, c.border);
  y += 8;
}

}  // namespace app
