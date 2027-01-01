// The saved chats at the left: new chat, search, open, rename and delete. What it shows comes from chat:list;
// opening, renaming and deleting go back through the core, so the files stay the core's business.
#include "chat.h"
#include <algorithm>

namespace app {
namespace {
namespace text = copy::chat;

bool matches(const Summary& item, const std::string& query) {
  if (query.empty())
    return true;
  return has(lower(item.title + " " + item.modelId), query) || has(item.search, query);
}

constexpr float kRow = 51.8f;
}  // namespace

void ChatPage::side(Rect r) {
  auto& c = *u.t;
  u.shadow(r, 18, 6, 20, {0, 0, 0, c.dark ? .28f : .06f});
  u.fill(r, c.surface, 18);
  u.border(r, c.border, 18);
  chats(r.inset(13));
}

// Where the window has no room beside the conversation, the same list opens in a drawer.
void ChatPage::chatsDrawer() {
  a.drawer(text::title, false, [this](Rect at) {
    at.h = std::max(240.f, u.height() - at.y - 24);
    if (chats(at)) a.closeOver();
    return at.h;
  });
}

bool ChatPage::chats(Rect r) {
  auto& c = *u.t;
  const float x = r.x;
  const float w = r.w;
  float y = r.y;
  bool chosen = false;
  ButtonStyle fresh;
  fresh.look = Look::primary;
  fresh.width = w;
  if (u.button(hash("chat-new"), x, y, text::newChat, fresh)) {
    begin();
    chosen = true;
  }
  y += 42;
  EditStyle findStyle;
  findStyle.hint = text::search;
  u.edit(hash("chat-find"), {x, y, w, 38.25f}, find_, findStyle, text::search);
  y += 46.25f;
  const float foot = unreadable_ ? 40.f : 0;
  const Rect view{x, y, w, r.b() - foot - y};
  const float off = u.scroll(hash("chat-list"), view);
  // The open chat stands in the list before it is saved for the first time.
  std::vector<const Summary*> shown;
  const std::string query = lower(trim(find_.get()));
  const auto same = [&](const Summary& i) { return i.id == now_.id; };
  Summary open;
  if (active_ && std::none_of(list_.begin(), list_.end(), same)) {
    open = {now_.id, now_.title, now_.modelId, now_.updatedAt, {}};
    if (matches(open, query))
      shown.push_back(&open);
  }
  for (const Summary& i : list_) {
    if (matches(i, query))
      shown.push_back(&i);
  }
  float rowY = y - off;
  if (!listed_)
    u.label(text::loadingChats, x, rowY, {12}, c.muted);
  else if (shown.empty())
    u.label(query.empty() ? text::noChats : text::searchEmpty, x, rowY, {12}, c.muted);
  std::string openId;
  for (const Summary* item : shown) {
    // A screen above and below is enough: Tab scrolls on, and thousands of chats cost nothing.
    if (rowY + kRow > view.y - view.h && rowY < view.b() + view.h && row(*item, {x, rowY, w, kRow}, view))
      openId = item->id;
    rowY += kRow + 4;
  }
  u.scrolled(rowY + off - y);
  if (unreadable_)
    unreadableNote(x, r, w, c.muted);
  chosen = chosen || !openId.empty();
  if (!openId.empty() && (!active_ || openId != now_.id)) {
    close();
    banner_.clear();
    askRead(openId);
    u.focus(kSay);
  }
  return chosen;
}

bool ChatPage::row(const Summary& item, Rect k, Rect view) {
  auto& c = *u.t;
  if (renaming_ == item.id) {
    const Id id = hash("chat-name");
    EditStyle style;
    style.hint = text::renamePlaceholder;
    u.edit(id, {k.x, k.y + 6, k.w, 38.25f}, rename_, style, text::rename);
    if (u.entered(id))
      renamed(item.id);
    else if (u.shortcut(VK_ESCAPE, false))
      renaming_.clear();
    return false;
  }
  const Id id = hash("chat", item.id);
  const Id pen = hash("chat-rename", item.id);
  const Id bin = hash("chat-delete", item.id);
  const bool on = active_ && now_.id == item.id;
  const bool over = k.both(view).has(u.mx, u.my) && u.layerNow() == 0;
  const bool tools = over || u.focused(id) || u.focused(pen) || u.focused(bin);
  if (on) {
    u.fill(k, over ? c.surface3 : c.surface2, 12);
    u.border(k, c.border, 12);
  } else if (over) {
    u.fill(k, c.surface2, 12);
  }
  u.focusRing(id, k.inset(3), 9);
  const float textW = k.w - 20 - (tools ? 62 : 0);
  const std::string sub = item.modelId.empty() ? "—" : item.modelId;
  u.label(item.title, k.x + 10, k.y + 8, {14, 700, Face::body, 18.2f}, c.text, textW);
  u.label(sub, k.x + 10, k.y + 28.2f, {12, 400, Face::body, 15.6f}, c.muted, textW);
  const bool pressed = u.touch(id, k, Role::tab, item.title, false, on ? "selected" : "");
  if (tools) {
    if (u.iconButton(pen, {k.r() - 66, k.y + 10, 30, 32}, Icon::file, 15, text::rename, false, 8)) {
      renaming_ = item.id;
      rename_.set(item.title);
      u.focus(hash("chat-name"));
    }
    if (u.iconButton(bin, {k.r() - 35, k.y + 10, 30, 32}, Icon::trash, 15, text::delete_, false, 8))
      deleteAsk(item.id);
  }
  return pressed;
}

void ChatPage::deleteAsk(const std::string& id) {
  a.modal(text::deleteTitle, [this, id](Rect m) {
    float h = a.paragraph(text::deleteBody, m.x, m.y, m.w, {14, 400, Face::body, 22.4f}, u.t->muted);
    h += 28;
    ButtonStyle yes;
    yes.look = Look::danger;
    const float yesW = u.buttonWidth(text::deleteConfirm, yes);
    ButtonStyle no;
    no.look = Look::ghost;
    if (u.button(hash("delete-yes"), m.x, m.y + h, text::deleteConfirm, yes)) {
      a.closeOver();
      remove(id);
      return h + 50;
    }
    if (u.button(hash("delete-no"), m.x + yesW + 8, m.y + h, text::cancel, no))
      a.closeOver();
    return h + 50;
  });
}

void ChatPage::unreadableNote(float x, Rect r, float w, Color c) {
  std::string note;
  if (unreadable_ == 1)
    note = "1 saved chat could not be read.";
  else
    note = std::to_string(unreadable_) + " saved chats could not be read.";
  a.paragraph(note, x, r.b() - 27, w, {13.5f, 400, Face::body, 21.6f}, c, 1);
}

}  // namespace app
