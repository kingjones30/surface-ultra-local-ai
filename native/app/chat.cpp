// The frame around the Chat page: the model it talks to, sending and stopping, the window-height layout that
// holds the list, the conversation, the numbers and the composer together. Talk (talk.*) carries the reply.
#include "chat.h"
#include <algorithm>
#include <cmath>
#include "system.h"

namespace app {
namespace {
namespace text = copy::chat;

std::string field(double v) {
  return known(v) ? number(v) : std::string();
}

Message make(bool user, std::string content, Image image) {
  Message m;
  m.id = newId();
  m.user = user;
  m.content = std::move(content);
  m.image = std::move(image);
  m.createdAt = nowIso();
  return m;
}
}  // namespace

int lastUser(const std::vector<Message>& list) {
  for (size_t i = list.size(); i--;) {
    if (list[i].user)
      return static_cast<int>(i);
  }
  return -1;
}

bool ChatPage::elsewhere() const {
  return edition().owns(now_.modelId);
}

const OtherModel* ChatPage::other() const {
  for (const OtherModel& m : edition().models()) {
    if (m.id == now_.modelId)
      return &m;
  }
  return nullptr;
}

void ChatPage::otherNotes(const std::function<void(const std::string&, Color)>& line) const {
  const OtherModel* m = other();
  if (m && !m->refused.empty())
    line(m->refused, u.t->warn);
  if (m && !m->note.empty() && !talk_)
    line(m->note, u.t->muted);
}

ChatPage::Phase ChatPage::phase() const {
  if (elsewhere())
    return none;
  if (now_.modelId.empty())
    return none;
  if (!s.router.known)
    return checking;
  if (!s.router.running)
    return down;
  const EngineModel* m = s.router.find(now_.modelId);
  if (!m)
    return missing;
  if (m->state == "loading")
    return loading;
  if (m->state == "loaded")
    return loaded;
  if (m->state == "failed")
    return failed;
  if (m->state == "unloaded")
    return unloaded;
  return unknown;
}

std::optional<bool> ChatPage::sees() const {
  if (elsewhere())
    return false;
  if (const EngineModel* m = s.router.find(now_.modelId))
    return m->images;
  if (const Recipe* r = s.recipe(now_.modelId)) {
    if (s.isDone(*r)) {
      for (const FileSpec& f : r->files) {
        if (f.role == "mmproj")
          return true;
      }
      return false;
    }
  }
  if (!s.router.running)
    return std::nullopt;
  return false;
}

void ChatPage::pick(const std::string& id) {
  preferred_ = id;
  const Recipe* was = s.recipe(now_.modelId);
  if (was && !s.isDone(*was))
    was = nullptr;
  const Recipe* next = s.recipe(id);
  if (next && !s.isDone(*next))
    next = nullptr;
  now_.settings = settingsForModel(now_.settings, was, next);
  now_.modelId = id;
  temperature_.set(field(now_.settings.temperature));
  most_.set(field(now_.settings.maxTokens));
  badTemperature_ = false;
  badMost_ = false;
  if (sees() == false) {
    image_ = {};
    imageNote_.clear();
  }
  banner_.clear();
  touched();
  // It loads now, not on the first message, so the wait overlaps the typing.
  const EngineModel* m = s.router.find(id);
  if (!elsewhere() && s.router.running && m && m->state != "loaded" && m->state != "loading")
    s.load(id, [this, id](const Answer& r) {
      if (!r.ok && preferred_ == id) {
        banner_ = r.detail;
        u.again();
      }
    });
}

Timings ChatPage::timingsOf(const su_chat_result& r) const {
  Timings t;
  auto num = [](int v) { return v < 0 ? kNone : v; };
  t.predictedTokens = num(r.generated_tokens);
  t.cachedTokens = num(r.cached_tokens);
  if (r.prompt_tokens >= 0)
    t.promptTokens = r.prompt_tokens - std::max(0, r.cached_tokens);
  if (r.draft_tokens > 0) {
    t.draftN = r.draft_tokens;
    t.draftAccepted = num(r.draft_accepted);
  }
  if (r.generate_ms > 0 && r.generated_tokens > 0)
    t.predictedPerSecond = r.generated_tokens * 1000. / r.generate_ms;
  if (r.prompt_ms > 0 && known(t.promptTokens))
    t.promptPerSecond = t.promptTokens * 1000 / r.prompt_ms;
  return t;
}

void ChatPage::send(size_t history, const std::string& words, Image image) {
  if (!active_ || talk_)
    return;
  if (badTemperature_ || badMost_) {
    banner_ = text::settingsBlock;
    u.again();
    return;
  }
  if (now_.modelId.empty()) {
    banner_ = text::needModel;
    u.again();
    return;
  }
  const std::string t = trim(words);
  if (t.empty() && !image) {
    banner_ = text::needText;
    u.again();
    return;
  }
  now_.messages.resize(std::min(history, now_.messages.size()));
  if (!titled_ && lastUser(now_.messages) < 0) {
    const std::string title = titleFromMessage(t, bool(image));
    if (title != "New chat") {
      now_.title = title;
      titled_ = true;
    }
  }
  now_.messages.push_back(make(true, t, std::move(image)));
  Json body = completionBody(now_.modelId, now_.settings, now_.messages);
  now_.messages.push_back(make(false, "", {}));
  now_.updatedAt = nowIso();
  writing_ = now_.messages.back().id;
  live_ = {};
  banner_.clear();
  say_.set("");
  image_ = {};
  imageNote_.clear();
  editing_.clear();
  u.stickTo(kThread);
  keep();
  auto here = [this] {
    if (now_.messages.empty() || now_.messages.back().id != writing_)
      return static_cast<Message*>(nullptr);
    return &now_.messages.back();
  };
  talk_ = std::make_shared<Talk>();
  talk_->piece = [this, here](std::string a1, std::string b1) {
    if (Message* m = here()) {
      m->content += a1;
      m->reasoning += b1;
    }
    u.again();
  };
  talk_->speed = [this](int n, double v) {
    live_.predictedPerSecond = v;
    live_.predictedTokens = n;
    u.again();
  };
  talk_->done = [this, here](const EngineResult& r, const su_chat_result& n) {
    if (Message* m = here()) {
      m->timings = timingsOf(n);
      m->finish = n.finish;
      if (r.status == SU_CANCELLED)
        m->stopped = true;
      else if (!r)
        m->error = redact(r.error);
    }
    talk_.reset();
    writing_.clear();
    live_ = {};
    now_.updatedAt = nowIso();
    keep();
    u.focus(kSay);
    u.again();
  };
  if (elsewhere() && now_.settings.thinking)
    body.set("thinking", *now_.settings.thinking ? "on" : "off");
  std::shared_ptr<Engine> engine = elsewhere() ? edition().engine() : s.engine();
  if (engine) {
    Talk::begin(talk_, std::move(engine), std::move(body));
    return;
  }
  std::string why = "The engine is not ready yet.";
  if (elsewhere())
    why = std::string(edition().engineName()) + " is not ready yet.";
  sys::post([t = talk_, none = EngineResult{SU_NOT_RUNNING, why}] {
    if (t->done)
      t->done(none, {});
  });
}

void ChatPage::stop() {
  if (!talk_)
    return;
  talk_->silence();
  talk_.reset();
  for (Message& m : now_.messages) {
    if (m.id == writing_) {
      m.stopped = true;
      if (live_.any())
        m.timings = live_;
    }
  }
  writing_.clear();
}

void ChatPage::show(const std::string& model) {
  open();
  begin();
  pick(model);
}

float ChatPage::draw(float x, float y, float w) {
  open();
  auto& c = *u.t;
  if (saveAt_ && GetTickCount64() >= saveAt_)
    keep();
  else if (saveAt_)
    u.after(static_cast<int>(saveAt_ - GetTickCount64()) + 1);
  if (u.shortcut('L', true))
    begin();
  // The page may open before it is known which models are on this PC.
  if (active_ && now_.modelId.empty() && now_.messages.empty() && say_.get().empty() && !modelForNew().empty())
    blank();
  // Both boxes end 24 px above the lower edge, whatever the window's height is.
  // With large text in a small window that is too little: then the page is taller, and scrolls.
  constexpr float kLeast = 160;
  const float height = std::max({420.f, u.height() - 24 - y, needs_ + kLeast});
  const bool alone = w < 640;
  if (!alone)
    side({x, y, 272, height});
  const float beside = alone ? 0.f : 288.f;
  const Rect p{x + beside, y, w - beside, height};
  u.shadow(p, 18, 6, 20, {0, 0, 0, c.dark ? .28f : .06f});
  u.fill(p, c.surface, 18);
  u.border(p, c.border, 18);
  const float ix = p.x + 17;
  const float iw = p.w - 34;
  const float cw = iw - 22;
  float top = p.y + 15;
  head(top, ix, iw, alone);
  top += notesTop(ix, top, iw);
  // From the bottom up: the composer stays at the bottom, Regenerate 12 px above it, the numbers above that.
  const float composerH = composerHeight(cw);
  const float composerTop = p.b() - 13 - composerH;
  const int again = regenerateAt();
  const float regenH = again < 0 ? 0.f : 30.f;
  const float regenTop = composerTop - (again < 0 ? 0.f : 12 + regenH);
  const float numbersH = numbers(ix, 0, iw, false);
  const float numbersTop = regenTop - 8 - numbersH;
  const Rect threadV{ix, top, iw, std::max(kLeast, numbersTop - 8 - top)};
  const float needs = height - (numbersTop - 8 - top);
  if (std::fabs(needs - needs_) > .5f)
    u.again();
  needs_ = needs;
  const float mw = iw - 12;
  u.clip(p.inset(1));
  thread(threadV, mw);
  u.unclip();
  numbers(ix, numbersTop, iw, true);
  const bool regenSend = again >= 0 ? regenerateDraw(ix, regenTop) : false;
  const bool composerSend = composerDraw(ix, composerTop, cw);
  // Esc stops a running reply, but only when no box took it first for cancelling an edit or a rename.
  if (talk_ && u.shortcut(VK_ESCAPE, false)) {
    stop();
    u.again();
  }
  if (regenSend && again >= 0) {
    const Message& m = now_.messages[again];
    send(again, m.content, m.image);
  } else if (composerSend) {
    send(now_.messages.size(), say_.get(), image_);
  }
  return y + height;
}

float ChatPage::notesTop(float x, float top, float w) {
  auto& c = *u.t;
  const Type note{13.5f, 400, Face::body, 21.6f};
  float y = top;
  auto line = [&](const std::string& t, Color k, bool wait) {
    y += 6;
    if (wait)
      u.spinner(x, y + 3.8f, 14, k);
    y += a.paragraph(t, x + (wait ? 22 : 0), y, w - (wait ? 22 : 0), note, k) + 6;
  };
  otherNotes([&](const std::string& t, Color k) { line(t, k, false); });
  if (s.downloaded().empty() && edition().models().empty() && s.router.known &&
      (!s.router.running || s.router.models.empty())) {
    y += 12;
    y += a.paragraph(text::noModelsBody, x + 4, y, w - 8, {14, 400, Face::body, 22.4f}, c.muted) + 12;
    ButtonStyle b;
    b.look = Look::primary;
    if (u.button(hash("chat-models"), x + 4, y, text::openModels, b))
      a.go("models");
    y += 46;
  }
  if (!banner_.empty())
    line(banner_, c.danger, false);
  if (!listError_.empty())
    line(listError_, c.danger, false);
  const Phase ph = phase();
  if (ph == checking)
    line(text::checkingRouter, c.muted, false);
  if (!elsewhere() && s.router.known && !s.router.running) {
    const std::string down = "The router is not answering on port " + std::to_string(s.settings.port) +
                             ". Start it from Home, then come back.";
    line(down, c.danger, false);
  }
  if (ph == loading)
    line(std::string(text::loading) + ". " + text::unloadedNote, c.muted, true);
  if (ph == unloaded)
    line(text::unloadedNote, c.muted, false);
  if (ph == failed)
    line(text::failed, c.danger, false);
  if (ph == missing)
    line(text::notListed, c.muted, false);
  if (ph == unknown) {
    const EngineModel* m = s.router.find(now_.modelId);
    const std::string state = m ? m->state : "";
    line("The router says this model is \"" + state +
             "\". The first reply waits while this model loads.",
         c.muted, false);
  }
  return y - top;
}

std::unique_ptr<Page> makeChat(App& a) {
  return std::make_unique<ChatPage>(a);
}

}  // namespace app
