// The markdown of a reply: paragraphs, headings, lists, quotes, rules, tables, code with highlighting and a copy
// button, links that ask before they open, and the inline spans behind them.
#include "chat.h"
#include <algorithm>
#include <string>
#include "system.h"

namespace app {
namespace {
namespace text = copy::chat;

void spans(const Inlines& l, std::wstring& out, std::vector<ui::Span>& sp,
           std::vector<std::pair<ui::Span, std::string>>& links, Color link, int weight, bool italic) {
  for (const Inline& i : l) {
    ui::Span s;
    s.at = static_cast<uint32_t>(out.size());
    s.weight = weight;
    s.italic = italic;
    if (i.kind == Inline::strong) {
      spans(i.kids, out, sp, links, link, 700, italic);
      continue;
    }
    if (i.kind == Inline::em) {
      spans(i.kids, out, sp, links, link, weight, true);
      continue;
    }
    if (i.kind == Inline::code) {
      out += L'\u2009';
      out += ui::wide(i.s);
      out += L'\u2009';
      s.mono = true;
      s.chip = true;
    } else {
      out += ui::wide(i.s);
    }
    if (i.kind == Inline::link) {
      s.coloured = true;
      s.color = link;
      s.weight = 500;
    }
    s.len = static_cast<uint32_t>(out.size()) - s.at;
    if (i.kind == Inline::link)
      links.push_back({s, i.href});
    if (s.len && (s.weight || s.italic || s.mono || s.coloured))
      sp.push_back(s);
  }
}
}  // namespace

ui::Text& ChatPage::lay(const Inlines& l, const Type& t, float w, bool strong) {
  std::wstring o;
  std::vector<ui::Span> sp;
  std::vector<std::pair<ui::Span, std::string>> links;
  spans(l, o, sp, links, u.t->accentText, strong ? 600 : 0, false);
  return u.text(o, t, w, 0, sp);
}

void ChatPage::words(const Inlines& l, Id id, float x, float y, float w, const Type& t, Color c,
                      bool strong) {
  std::wstring o;
  std::vector<ui::Span> sp;
  std::vector<std::pair<ui::Span, std::string>> links;
  spans(l, o, sp, links, u.t->accentText, strong ? 600 : 0, false);
  ui::Text& k = u.text(o, t, w, 0, sp);
  u.copyable(id, k, x, y, c);
  if (!k.layout)
    return;
  for (size_t n = 0; n < links.size(); n++) {
    DWRITE_HIT_TEST_METRICS found[16];
    UINT32 count = 0;
    const DWRITE_TEXT_RANGE range{links[n].first.at, links[n].first.len};
    const HRESULT hr = k.layout->HitTestTextRange(range.startPosition, range.length, x, y, found, 16, &count);
    if (FAILED(hr))
      continue;
    const Id link = hashOn("link", id + n);
    for (UINT32 i = 0; i < count; i++) {
      const Rect r{found[i].left, found[i].top, found[i].width, found[i].height};
      const bool hit = u.touch(link, r, Role::link, links[n].second, false, {}, i == 0);
      if (u.hot(link))
        u.fill({r.x, r.b() - 3, r.w, 1}, u.t->accentText);
      u.focusRing(link, r, 4);
      if (hit) {
        const std::string safe = safeHttpUrl(links[n].second);
        // Later: the question has a message loop of its own, and this picture is not finished.
        sys::post([this, safe] {
          if (!safe.empty() && sys::confirm(L"Open this link in your browser?\n\n" + os::wide(safe)))
            s.core->call("link:open", {safe});
        });
      }
    }
  }
}

float ChatPage::blocks(const std::vector<Block>& list, float x, float y0, float w, Id id, bool draw) {
  auto& c = *u.t;
  const Type body{14, 400, Face::body, 22.4f};
  const Type item{14, 400, Face::body, 21};
  float y = y0;
  float gap = 0;
  int n = 0;
  auto space = [&](float above) {
    y += std::max(gap, above);
    gap = 0;
  };
  for (const Block& b : list) {
    n++;
    const Id me = hashOn("block", id + n);
    if (b.kind == Block::paragraph) {
      space(0);
      ui::Text& t = lay(b.inlines, body, w);
      if (draw)
        words(b.inlines, me, x, y, w, body, c.text);
      y += t.h;
      gap = 8;
    } else if (b.kind == Block::heading) {
      space(8);
      const Type t = b.level == 1 ? Type{34, 600, Face::display, 38, -.8f}
                     : b.level == 2 ? Type{26, 600, Face::display, 30.7f, -.5f}
                     : b.level == 3 ? Type{15, 600, Face::body, 0, -.1f}
                     : b.level == 4 ? Type{12, 600, Face::body, 0, .6f}
                                    : Type{13, 700};
      ui::Text& k = lay(b.inlines, t, w, true);
      if (draw)
        words(b.inlines, me, x, y, w, t, b.level == 4 ? c.subtle : c.text, true);
      y += k.h;
      gap = 8;
    } else if (b.kind == Block::list) {
      space(0);
      int k = 0;
      for (const Inlines& line : b.items) {
        if (k)
          y += 8;
        ui::Text& t = lay(line, item, w - 17);
        if (draw) {
          if (b.ordered) {
            ui::Text& m = u.text(std::to_string(k + 1) + ".", item);
            u.draw(m, x + 13 - m.w, y, c.text);
          } else {
            u.fill({x + 5, y + 8.5f, 5, 5}, c.text, 2.5f);
          }
          words(line, hashOn("item", me + k), x + 17, y, w - 17, item, c.text);
        }
        y += t.h;
        k++;
      }
      gap = 8;
    } else if (b.kind == Block::quote) {
      space(8);
      ui::Text& t = lay(b.inlines, item, w - 15);
      if (draw) {
        u.fill({x, y, 3, t.h}, c.info);
        words(b.inlines, me, x + 15, y, w - 15, item, c.muted);
      }
      y += t.h;
      gap = 8;
    } else if (b.kind == Block::rule) {
      space(8);
      if (draw)
        u.fill({x, y, w, 1}, c.border);
      y += 1;
      gap = 8;
    } else if (b.kind == Block::code) {
      space(8);
      y += codeBlock(b, x, y, w, me, draw);
      gap = 8;
    } else if (b.kind == Block::table && !b.rows.empty()) {
      space(8);
      y += tableBlock(b, x, y, w, me, draw);
      gap = 8;
    }
  }
  return y + gap - y0;
}

float ChatPage::codeBlock(const Block& b, float x, float y, float w, Id me, bool draw) {
  auto& c = *u.t;
  std::vector<ui::Span> sp;
  std::wstring all;
  for (const Token& t : highlight(b.body, b.language)) {
    const std::wstring o = ui::wide(t.s);
    if (t.kind != Token::plain) {
      ui::Span q;
      q.at = static_cast<uint32_t>(all.size());
      q.len = static_cast<uint32_t>(o.size());
      q.coloured = true;
      if (t.kind == Token::keyword)
        q.color = c.info;
      else if (t.kind == Token::string)
        q.color = c.ok;
      else if (t.kind == Token::number)
        q.color = c.warn;
      else
        q.color = c.muted;
      sp.push_back(q);
    }
    all += o;
  }
  ui::Text& t = u.text(all, {13, 400, Face::mono, 19.5f}, ui::kAnyWidth, 0, sp);
  const bool wide = t.w > w - 26;
  const float wideH = wide ? 10.f : 0.f;
  const Rect r{x, y, w, 42 + 1 + 24 + t.h + wideH};
  if (draw) {
    u.fill(r, c.bg, 12);
    u.clip({r.x, r.y, r.w, 42});
    u.fill({r.x, r.y, r.w, 60}, c.surface2, 12);
    u.unclip();
    u.border(r, c.border, 12);
    if (b.language.empty())
      u.label(text::code, x + 13, y + 12, {12}, c.muted);
    else
      u.label(b.language, x + 13, y + 12, {12}, c.muted);
    const std::string key = std::to_string(me);
    const bool done = copied_ == key && GetTickCount64() - copiedAt_ < 2000;
    if (done)
      u.after(2000);
    ButtonStyle g;
    g.look = Look::ghost;
    g.sm = true;
    const char* label = done ? text::copied : text::copy;
    if (u.button(hashOn("copy", me), r.r() - 7 - u.buttonWidth(label, g), y + 6, label, g)) {
      sys::copyText(ui::wide(b.body));
      copied_ = key;
      copiedAt_ = GetTickCount64();
    }
    const Rect v{x + 13, y + 42, w - 26, r.h - 43};
    float off = 0;
    const Id sc = hashOn("code", me);
    if (wide)
      off = u.across(sc, v);
    u.copyable(hashOn("code-text", me), t, v.x - off, v.y + 12, c.text);
    if (wide)
      u.crossed(t.w);
  }
  return r.h;
}

float ChatPage::tableBlock(const Block& b, float x, float y, float w, Id me, bool draw) {
  auto& c = *u.t;
  const Type item{14, 400, Face::body, 21};
  const size_t cols = b.rows[0].size();
  std::vector<float> cw(cols, 0);
  float sum = 0;
  for (size_t r = 0; r < b.rows.size(); r++) {
    for (size_t k = 0; k < cols && k < b.rows[r].size(); k++)
      cw[k] = std::max(cw[k], lay(b.rows[r][k], item, ui::kAnyWidth, r == 0).w + 18);
  }
  for (float v : cw)
    sum += v;
  if (sum <= w) {
    for (float& v : cw)
      v += (w - sum) * v / sum;
  } else {
    const float fair = w / static_cast<float>(cols);
    float left = w;
    float big = 0;
    for (float v : cw) {
      if (v <= fair)
        left -= v;
      else
        big += v;
    }
    for (float& v : cw) {
      if (v > fair)
        v = std::max(48.f, v * left / big);
    }
  }
  float yy = y;
  for (size_t r = 0; r < b.rows.size(); r++) {
    float h = 0;
    for (size_t k = 0; k < cols && k < b.rows[r].size(); k++)
      h = std::max(h, lay(b.rows[r][k], item, cw[k] - 17, r == 0).h);
    h += 13;
    float cx = x;
    for (size_t k = 0; k < cols; k++) {
      if (draw) {
        const Rect q{cx, yy, cw[k], h};
        if (!r)
          u.fill(q, c.surface2);
        u.fill({q.x, q.y, q.w, 1}, c.border);
        u.fill({q.x, q.y, 1, q.h}, c.border);
        if (k + 1 == cols)
          u.fill({q.r() - 1, q.y, 1, q.h}, c.border);
        if (r + 1 == b.rows.size())
          u.fill({q.x, q.b() - 1, q.w, 1}, c.border);
        if (k < b.rows[r].size())
          words(b.rows[r][k], hashOn("cell", me + r * 64 + k), cx + 9, yy + 7, cw[k] - 17, item, c.text,
                r == 0);
      }
      cx += cw[k];
    }
    yy += h;
  }
  return yy - y;
}

}  // namespace app
