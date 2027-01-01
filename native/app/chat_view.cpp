// One conversation: the messages, a Thinking box that says it opens, editing of the last user message, pictures, and
// copy buttons. Only the messages around the viewport are laid out; the rest keep the height they had, or a guess until
// they are seen. The markdown itself is in chat_mdown.cpp.
#include "chat.h"
#include <algorithm>
#include <string>
#include "system.h"

namespace app {
namespace {
namespace text = copy::chat;

constexpr float kUserWidth = 760;
constexpr float kPad = 15;
constexpr float kWhoH = 25.2f;

size_t linesOf(const std::string& s) {
  if (s.empty())
    return 0;
  size_t n = 1;
  for (char c : s) {
    if (c == '\n')
      n++;
  }
  return n;
}

}  // namespace

float ChatPage::estimate(const Message& m) const {
  float h = 13 + kWhoH + 13;
  if (m.user) {
    if (m.image)
      h += 128;
    h += static_cast<float>(linesOf(m.content)) * 22.4f;
  } else {
    if (!m.reasoning.empty())
      h += 51;
    h += static_cast<float>(linesOf(m.content)) * 22.4f + 8;
  }
  if (!m.error.empty() || m.stopped || m.finish == "length")
    h += 34;
  if (h < 60)
    h = 60;
  return h;
}

float ChatPage::rowHeight(const Message& m, float w) const {
  const auto it = views_.find(m.id);
  if (it != views_.end() && it->second.height > 0 && it->second.width == w)
    return it->second.height;
  return estimate(m);
}

const ChatPage::Picture& ChatPage::picture(const Image& i) {
  if (device_ != u.devices()) {
    device_ = u.devices();
    pictures_.clear();
  }
  const std::string key = std::to_string(ui::hash(i.dataUrl));
  const auto it = pictures_.find(key);
  if (it != pictures_.end())
    return it->second;
  Picture p;
  const size_t at = i.dataUrl.find(";base64,");
  if (at != std::string::npos) {
    const std::string raw = unbase64(std::string_view(i.dataUrl).substr(at + 8));
    p.bitmap = u.bitmap(raw.data(), raw.size());
    if (p.bitmap) {
      const auto size = p.bitmap->GetPixelSize();
      p.w = static_cast<float>(size.width);
      p.h = static_cast<float>(size.height);
    }
  }
  return pictures_[key] = p;
}

void ChatPage::thinkingBox(const Message& m, Id id, float x, float& y, float w, bool draw) {
  auto& c = *u.t;
  View& v = views_[m.id];
  const float inner = w - 18;
  const float shutH = 5 + 34 + 9;
  const float h = v.shut ? shutH : shutH + blocks(v.think, 0, 0, inner, id + 1, false);
  const Rect box{x, y, w, h};
  y += h + 8;
  if (!draw)
    return;
  u.fill(box, c.surface2, 12);
  u.border(box, c.border, 12);
  ButtonStyle g;
  g.look = Look::ghost;
  g.icon = v.shut ? Icon::chevron : Icon::chevronDown;
  g.iconSize = 14;
  g.sm = true;
  if (u.button(id + 2, box.x + 1, box.y + 5, text::thinking, g)) {
    v.shut = !v.shut;
    v.height = 0;
  }
  if (!v.shut)
    blocks(v.think, box.x + 9, box.y + 39, inner, id + 1, true);
}

float ChatPage::message(size_t n, float x, float y0, float w, bool draw) {
  auto& c = *u.t;
  Message& m = now_.messages[n];
  View& v = views_[m.id];
  const Type note{13.5f, 400, Face::body, 21.6f};
  const Type plain{14, 400, Face::body, 22.4f};
  const bool busy = talk_ && m.id == writing_;
  const bool editing = m.user && editing_ == m.id;
  const bool mayEdit = m.user && static_cast<int>(n) == lastUser(now_.messages) && !talk_;
  size_t length = m.content.size() * 4 + m.reasoning.size() * 8;
  if (editing)
    length++;
  if (mayEdit)
    length += 2;
  if (busy)
    length++;
  if (!draw && v.height > 0 && v.length == length && v.width == w && !busy && !editing)
    return v.height;
  if (v.length != length || v.blocks.empty()) {
    v.blocks = m.user ? std::vector<Block>() : parseMarkdown(m.content);
    v.think = m.reasoning.empty() ? std::vector<Block>() : parseMarkdown(m.reasoning);
  }
  float bw = std::min(kUserWidth, w * .94f);
  const float most = bw - 30;
  if (m.user && !editing) {
    float need = u.measure(text::you, {12, 750, Face::body, 0, .48f});
    if (m.image) {
      const Picture& p = picture(m.image);
      if (p.w > 0)
        need = std::max(need, p.w * std::min(1.f, std::min(280 / p.w, 220 / p.h)));
    }
    if (!m.content.empty())
      need = std::max(need, u.text(m.content, plain, most).w + 1);
    if (mayEdit)
      need = std::max(need, u.buttonWidth(text::edit, {Look::ghost}));
    bw = std::min(bw, need + 30);
  }
  const Rect r{m.user ? x + w - bw : x, y0, bw, v.height};
  if (draw)
    u.fill(r, m.user ? c.accentSoft : c.surface, 16);
  if (draw && !m.user)
    u.border(r, c.border, 16);
  const float ix = r.x + kPad;
  float y = y0 + 13;
  const float iw = bw - 30;
  const Id id = hash("message", m.id);
  if (draw)
    u.label(m.user ? "YOU" : "REPLY", ix, y, {12, 700, Face::body, 19.2f, .48f}, c.muted);
  y += kWhoH;
  if (!m.user && !m.reasoning.empty())
    thinkingBox(m, id, ix, y, iw, draw);
  if (editing) {
    editBox(id, ix, y, iw, n, draw);
  } else {
    if (m.image) {
      const Picture& p = picture(m.image);
      if (p.bitmap) {
        const float k = std::min(1.f, std::min(std::min(280.f, iw) / p.w, 220 / p.h));
        if (draw) {
          const Rect q{ix, y, p.w * k, p.h * k};
          u.image(p.bitmap.Get(), q, 12);
          u.touch(id + 7, q, Role::picture, text::attachedImage, false, {}, false);
        }
        y += p.h * k + 8;
      }
    }
    if (m.user) {
      if (!m.content.empty()) {
        ui::Text& t = u.text(m.content, plain, iw);
        if (draw)
          u.copyable(id + 8, t, ix, y, c.text);
        y += t.h;
      }
    } else {
      y += blocks(v.blocks, ix, y, iw, id + 9, draw);
    }
  }
  if (busy && m.content.empty() && m.reasoning.empty())
    waitingNote(ix, y, iw, note, draw);
  if (m.finish == "length")
    noteLine(text::lengthStop, ix, y, iw, note, c.muted, id + 20, draw);
  if (m.stopped)
    noteLine(text::stopped, ix, y, iw, note, c.muted, id + 21, draw);
  if (!m.error.empty())
    noteLine(m.error, ix, y, iw, note, c.danger, id + 22, draw);
  if (mayEdit && !editing) {
    ButtonStyle g;
    g.look = Look::ghost;
    g.sm = true;
    if (draw && u.button(id + 10, ix - 12, y, text::edit, g)) {   // its word stands under the message
      editing_ = m.id;
      edit_.set(m.content);
      editImage_ = m.image;
      u.focus(id + 3);
    }
    y += 30;
  }
  const float h = y + 13 - y0;
  if (v.height != h) {
    if (draw)
      u.again();
    v.height = h;
  }
  v.length = length;
  v.width = w;
  return h;
}

void ChatPage::editBox(Id id, float ix, float& y, float iw, size_t n, bool draw) {
  auto& c = *u.t;
  const Type note{13.5f, 400, Face::body, 21.6f};
  EditStyle e;
  e.many = true;
  const float h = u.editHeight(edit_, iw, e, 58.5f, 260);
  if (draw) {
    u.edit(id + 3, {ix, y, iw, h}, edit_, e, text::edit);
    if (u.entered(id + 3))
      sys::post([this, n, t = edit_.get(), i = editImage_] { send(n, t, i); });
    if (u.shortcut(VK_ESCAPE, false))
      editing_.clear();
  }
  y += h + 6;
  if (editImage_) {
    if (draw) {
      const float ex = ix + u.label(text::imageStays, ix, y + 6, note, c.muted) + 6;
      ButtonStyle g;
      g.look = Look::ghost;
      if (u.button(id + 4, ex, y, text::removeImage, g))
        editImage_ = {};
    }
    y += 40;
  }
  y += 10;
  if (draw) {
    ButtonStyle p;
    p.look = Look::primary;
    const float pw = u.buttonWidth(text::editResend, p);
    if (u.button(id + 5, ix, y, text::editResend, p))
      sys::post([this, n, t = edit_.get(), i = editImage_] { send(n, t, i); });
    ButtonStyle g;
    g.look = Look::ghost;
    if (u.button(id + 6, ix + pw + 8, y, text::cancel, g))
      editing_.clear();
  }
  y += 50;
}

void ChatPage::noteLine(const std::string& t, float x, float& y, float w, const Type& type, Color c, Id id,
                        bool draw) {
  y += 6;
  ui::Text& l = u.text(t, type, w);
  if (draw)
    u.copyable(hash("note", t) + id, l, x, y, c);
  y += l.h + 6;
}

void ChatPage::waitingNote(float x, float& y, float w, const Type& note, bool draw) {
  auto& c = *u.t;
  y += 6;
  const Phase p = phase();
  const bool modelWait = p == loading || p == unloaded || p == missing;
  if (draw) {
    u.spinner(x, y + 3.8f, 14, c.muted);
    u.label(modelWait ? text::unloadedNote : text::waiting, x + 22, y, note, c.muted, w - 22);
  }
  y += 27.6f;
}

void ChatPage::thread(Rect v, float mw) {
  if (sizedW_ != mw) {
    sizedW_ = mw;
    for (auto& [id, view] : views_)
      view.height = 0;
  }
  float all = 8;
  if (active_) {
    for (const Message& m : now_.messages)
      all += rowHeight(m, mw) + 12;
  }
  if (!active_ || now_.messages.empty()) {
    const float y = v.y + 8 - u.scroll(hash("chat-empty"), v);
    const char* title = active_ ? text::emptyTitle : text::noActiveTitle;
    const char* body = active_ ? text::emptyBody : listed_ ? text::noActiveBody : text::loadingChats;
    u.scrolled(8 + a.empty(v.x, y, mw, title, body));
    return;
  }
  if (!now_.messages.empty())
    u.settle(kThread, v.h, all);
  const float off = u.scroll(kThread, v, true, true);
  const float lo = off - 120;
  const float hi = off + v.h + 120;
  float top = 8;
  size_t first = now_.messages.size();
  size_t last = 0;
  for (size_t i = 0; i < now_.messages.size(); i++) {
    const float h = rowHeight(now_.messages[i], mw);
    if (top + h >= lo && top <= hi) {
      if (i < first)
        first = i;
      last = i;
    }
    top += h + 12;
  }
  for (size_t i = first; i <= last && i < now_.messages.size(); i++) {
    View& view = views_[now_.messages[i].id];
    if (view.height <= 0 || view.width != mw)
      message(i, v.x, 0, mw, false);
  }
  all = 8;
  for (const Message& m : now_.messages)
    all += rowHeight(m, mw) + 12;
  float y = v.y + 8 - off;
  for (size_t i = 0; i < now_.messages.size(); i++) {
    const float h = rowHeight(now_.messages[i], mw);
    if (y < v.b() + 60 && y + h > v.y - 60)
      message(i, v.x, y, mw, true);
    y += h + 12;
  }
  u.scrolled(all);
  if (talk_ && u.atEnd(kThread))
    u.after(16);
}

}  // namespace app
