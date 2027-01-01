#include <algorithm>
#include <cmath>
#include "app.h"
#include "talk.h"
using std::string;
namespace app {
namespace {
class HomePage : public Page {
 public:
  using Page::Page;
  float draw(float x, float y, float w) override;
  void close() override;
 private:
  Field input_;
  struct Bubble { std::string who, text; };
  std::vector<Bubble> chat_;
  std::vector<double> speeds_;
  std::string rate_ = "—";
  std::shared_ptr<Talk> talk_;
  void send();
};

}  // namespace

std::unique_ptr<Page> makeHome(App& a) { return std::make_unique<HomePage>(a); }
namespace text = copy::home;
static bool here(const string& iso, SYSTEMTIME& local) {
  const double ms = parseDate(iso);
  if (!known(ms)) return false;
  ULARGE_INTEGER v;
  v.QuadPart = static_cast<ULONGLONG>(ms) * 10000 + 116444736000000000ull;
  const FILETIME f{v.LowPart, v.HighPart};
  SYSTEMTIME u;
  return FileTimeToSystemTime(&f, &u) && SystemTimeToTzSpecificLocalTime(nullptr, &u, &local);
}
string clock(const string& iso) {
  SYSTEMTIME l;
  wchar_t t[80];
  if (!here(iso, l) || !GetTimeFormatEx(nullptr, 0, &l, nullptr, t, 80)) return iso;
  return os::utf8(std::wstring_view(t));
}
string when(const string& iso) {
  SYSTEMTIME l;
  wchar_t d[80];
  if (!here(iso, l) || !GetDateFormatEx(nullptr, DATE_SHORTDATE, &l, nullptr, d, 80, nullptr)) return iso;
  return os::utf8(std::wstring_view(d)) + ", " + clock(iso);
}
string thousands(double v) {
  string s = number(std::floor(v + .5));
  for (int i = static_cast<int>(s.size()) - 3; i > 0; i -= 3) s.insert(static_cast<size_t>(i), ",");
  return s;
}

void HomePage::close() {
  if (talk_) {
    talk_->silence();
    talk_.reset();
    if (!chat_.empty() && chat_.back().text.empty()) chat_.pop_back();
  }
}

void HomePage::send() {
  string say = input_.get();
  if (trim(say).empty() || talk_) return;
  auto have = a.s.downloaded();
  if (have.empty()) {
    chat_.push_back({"app", text::needModel});
    return;
  }
  const string model = have[0]->id;
  Json messages = Json::array();
  for (auto& b : chat_) if (b.who == "you" || b.who == model)
    messages.push(Json::object({{"role", b.who == "you" ? "user" : "assistant"}, {"content", b.text}}));
  messages.push(Json::object({{"role", "user"}, {"content", say}}));
  input_.set("");
  rate_ = "—";
  chat_.push_back({"you", say});
  chat_.push_back({model, ""});
  a.u.stickTo(hash("home-chat"));
  auto show = [this](double v) {
    if (!(v > 0)) return;
    char b[32];
    snprintf(b, sizeof b, "%.1f tok/s", v);
    rate_ = b;
    if (speeds_.empty() || std::fabs(speeds_.back() - v) >= .05) speeds_.push_back(v);
    if (speeds_.size() > 24) speeds_.erase(speeds_.begin());
    a.u.again();
  };
  talk_ = std::make_shared<Talk>();
  talk_->piece = [this](string t, string) {
    chat_.back().text += t;
    a.u.again();
  };
  talk_->speed = [show](int, double v) { show(v); };
  talk_->done = [this, show](const EngineResult& r, const su_chat_result & n) {
    talk_.reset();
    if (!r)
      chat_.back() = {"app", "Could not chat: " + r.error
          +(r.status == SU_NOT_RUNNING ? "" : " Is the router running?")};
    else if (n.generated_tokens > 1 && n.generate_ms > 0) show(n.generated_tokens * 1000./ n.generate_ms);
    a.u.again();
  };
  Talk::begin(talk_, a.s.engine(), Json::object({{"model", model}, {"messages", messages}}));
}

float HomePage::draw(float x, float y, float w) {
  auto& u = a.u;
  auto& c = *u.t;
  auto& s = a.s;
  const bool narrow = u.width() <= 980;
  ButtonStyle open;
  open.look = Look::primary;
  open.icon = Icon::copilot;
  open.iconSize = 15;
  open.busy = s.busy("open");
  open.disabled = open.busy;
  if (u.button(hash("open-copilot"), x + w - u.buttonWidth(text::open, open), y, text::open, open))
    s.openCopilot();
  a.header(y, x, w - 150, text::eyebrow, text::title, text::desc, 18);
  // Router, voice and search, start with Windows.
  auto loaded = s.router.loaded();
  string names;
  for (auto& l : loaded) names += (names.empty() ? "" : ", ") + l;
  struct Tile {
    string title, state, more;
    bool on, known, bad;
  };
  Tile tiles[3] = {{text::router, !s.router.known ? text::checking : !s.router.running ? text::stopped
      : names.empty() ? text::runningIdle : "Running · loaded: " + names, "", s.router.running,
      s.router.known, false},
      {text::voice, !s.services.known ? text::checking : s.services.running ? string("Running · ")
          +(s.services.npuReady ? text::npuReady : "NPU not ready"
              +(s.services.npuError.empty() ? "" : ": " + s.services.npuError))
          : text::stopped, "", s.services.running, s.services.known, false},
      {text::startup, !s.startup ? text::startupUnknown : *s.startup ? text::startupOn : text::startupOff,
          s.startup && *s.startup && s.signIn.known ? "Last sign-in (" + when(s.signIn.at) + "): the router "
          +(s.signIn.ok ? "started." : "did not start. " + s.signIn.detail) : "", true, true, s.signIn.known
          && !s.signIn.ok}};
  const float tw = narrow ? w : (w - 24) / 3, in = tw - 38;
  float th[3];
  for (int i = 0; i < 3; i++) {
    th[i] = 34 + 20.25f + 6 + u.text(tiles[i].state, {13.5f, 500, Face::body, 21.6f}, in).h
        +(tiles[i].more.empty() ? 0 : 6 + u.text(tiles[i].more, {12.5f, 500, Face::body, 20}, in).h)
        +(i < 2 ? 12 + 30 : 0);
  }
  if (!narrow) th[0] = th[1] = th[2] = std::max(th[0], std::max(th[1], th[2]));
  for (int i = 0; i < 3; i++) {
    Rect r = narrow ? Rect{x, y, w, th[i]}
    : Rect{x + i * (tw + 12), y, tw, th[i]};
    a.card(r);
    auto& t = tiles[i];
    float ix = r.x + 19, iy = r.y + 17;
    const bool live = i < 2 && t.on;
    if (i < 2) {
      if (live) u.fill({ix - 3, iy + 3, 14, 14}, c.okSoft, 7);
      u.fill({ix, iy + 6, 8, 8}, live ? c.ok : t.known ? c.n500 : c.n600, 4);
      u.label(t.title, ix + 17, iy, {13.5f, 600, Face::body, 0, -.1f}, c.text2);
    } else {
      u.icon(Icon::clock, ix, iy + 2.5f, 15, c.subtle);
      u.label(t.title, ix + 24, iy, {13.5f, 600, Face::body, 0, -.1f}, c.text2);
      const bool on = s.startup.value_or(false), wait = !s.startup || s.busy("startup");
      if (u.toggle(hash("startup"), r.r() - 19 - 36, iy, on, text::startup, wait)) s.startWithWindows(!on);
    }
    iy += 26.25f;
    const bool dim = i < 2 && !t.on && t.known;
    iy += a.paragraph(t.state, ix, iy, in, {13.5f, dim ? 400 : 500, Face::body, 21.6f}, dim ? c.muted
        : c.text);
    if (!t.more.empty())
      a.paragraph(t.more, ix, iy + 6, in, {12.5f, 500, Face::body, 20}, t.bad ? c.warn : c.muted);
    float by = r.b() - 17 - 30;
    const bool busy = s.busy("start") || s.busy("stop");
    if (i == 0) {
      ButtonStyle b;
      b.sm = true;
      b.look = s.router.running ? Look::secondary : Look::primary;
      b.busy = s.busy("start");
      b.disabled = busy;
      float bw = u.buttonWidth(text::start, b);
      if (u.button(hash("start"), ix, by, text::start, b)) s.startRouter();
      ButtonStyle g;
      g.sm = true;
      g.look = Look::ghost;
      g.busy = s.busy("stop");
      g.disabled = busy;
      if (u.button(hash("stop"), ix + bw + 6, by, text::stop, g)) s.stopRouter();
    }
    if (i == 1) {
      ButtonStyle b;
      b.sm = true;
      b.after = Icon::chevron;
      if (u.button(hash("open-voice"), ix, by, text::openVoice, b)) a.go("voice");
    }
    if (narrow) y += th[i] + 12;
  }
  y += narrow ? -12 : th[0];
  y += 22;
  u.label(upper(text::quick), x, y, {12, 600, Face::body, 0, .6f}, c.subtle);
  y += 26;
  struct Quick {
    const char* page, *title, *sub;
    Icon icon;
  };
  static const Quick quick[] = {{"chat", "Chat", "Talk to a local model here, with live speed.", Icon::chat},
      {"models", "Models", "Measured recipes, one click to download.", Icon::models},
      {"copilot", "Connect to Copilot", "Put your models in the Copilot picker.", Icon::copilot},
      {"build", "Build with Copilot", "Let Copilot set up and tune a recipe.", Icon::wand}};
  const int cols = u.width() > 1180 ? 4 : 2;
  const float qw = (w - 12 * (cols - 1)) / cols;
  float qh = 0;
  for (auto& q : quick)
    qh = std::max(qh, 30 + 20.25f + 2
        +u.text(q.sub, {12.5f, 400, Face::body, 18.1f}, qw - 30 - 46 - 27).h);
  for (int i = 0; i < 4; i++) {
    Rect r{x + i % cols * (qw + 12), y + i / cols * (qh + 12), qw, qh};
    Id id = hash("quick", i);
    if (u.touch(id, r, Role::button, quick[i].title)) a.go(quick[i].page);
    const bool hot = u.hot(id);
    if (hot) r.y -= 2;
    if (hot) u.shadow(r, 12, 6, 20, {0, 0, 0, c.dark ? .28f : .06f});
    u.fill(r, c.surface, 12);
    u.border(r, hot ? c.borderStrong : c.border, 12);
    u.focusRing(id, r, 12);
    u.fill({r.x + 15, r.y + 15, 34, 34}, c.surface2, 9);
    u.border({r.x + 15, r.y + 15, 34, 34}, c.border, 9);
    u.icon(quick[i].icon, r.x + 23, r.y + 23, 18, c.accentText);
    u.label(quick[i].title, r.x + 61, r.y + 15, {13.5f, 600}, c.text);
    a.paragraph(quick[i].sub, r.x + 61, r.y + 37.25f, qw - 30 - 46 - 27, {12.5f, 400, Face::body, 18.1f},
        c.muted);
    u.icon(Icon::arrowUpRight, r.r() - 30 + (hot ? 1 : 0), r.y + 15 - (hot ? 1 : 0), 15, hot ? c.text
        : c.subtle);
  }
  y += (qh + 12) * (4 / cols) - 12 + 22;
  // Try a chat.
  const float ix = x + 21, iw = w - 42;
  float ch = 0;
  const Id log = hash("home-chat");
  std::vector<float> hs;
  const Type body{13.5f, 400, Face::body, 21.6f};
  for (auto& b : chat_) {
    hs.push_back(20 + 21 + 8 + u.text(b.text.empty() ? "…" : b.text, body, iw * .85f - 28).h);
    ch += hs.back() + (hs.size() > 1 ? 8 : 0);
  }
  const float lh = chat_.empty() ? u.text(text::tryEmpty, body, iw).h : std::min(ch, 340.f);
  const float row = speeds_.empty() ? 0.f : speeds_.size() < 2 ? 21.6f + 12 : 36.f + 12;
  const float h = 21 + 34.5f + lh + 16 + row + 38.25f + 21;
  Rect card{x, y, w, h};
  a.card(card);
  float cy = y + 21;
  u.label(text::tryTitle, ix, cy, {15, 600, Face::body, 0, -.1f}, c.text);
  cy += 34.5f;
  if (chat_.empty()) a.paragraph(text::tryEmpty, ix, cy, iw, body, c.muted);
  else {
    float off = u.scroll(log, {ix, cy, iw, lh}, true, true), by = cy - off;
    for (size_t i = 0; i < chat_.size(); i++) {
      auto& b = chat_[i];
      const bool you = b.who == "you";
      auto& t = u.text(b.text.empty() ? "…" : b.text, body, iw * .85f - 28);
      auto& who = u.text(b.who, {14, 700});
      float bw = std::min(iw * .85f, std::max(t.w, who.w) + 28 + 1);
      Rect r{you ? ix + iw - bw : ix, by, you ? bw : iw * .85f, hs[i]};
      u.fill(r, you ? c.accentSoft : c.surface2, 12);
      if (!you) u.border(r, c.border, 12);
      u.draw(who, r.x + 14, r.y + 10, c.text);
      u.copyable(hash("bubble", static_cast<long long>(i)), t, r.x + 14, r.y + 35, c.text);
      by += hs[i] + 8;
    }
    u.scrolled(ch);
  }
  cy += lh + 16;
  if (!speeds_.empty()) {
    const float sx = ix + u.label(string(text::speed) + ": " + rate_, ix, cy, body, c.muted) + 8;
    auto[lo, hi] = std::minmax_element(speeds_.begin(), speeds_.end());
    double span = *hi - *lo > 0 ? *hi - *lo : 1;
    float px = 0, py = 0;
    for (size_t i = 0; speeds_.size() > 1 && i < speeds_.size(); i++) {
      float qx = sx + static_cast<float>(i) / (speeds_.size() - 1) * 124 + 2, qy = cy + 33
          -static_cast<float>((speeds_[i] - *lo) / span) * 28;
      if (i) u.line(px, py, qx, qy, c.accent, 2.2f);
      px = qx;
      py = qy;
    }
  }
  cy += row;
  Id box = hash("home-input");
  EditStyle e;
  e.hint = text::placeholder;
  ButtonStyle b;
  b.look = Look::primary;
  b.icon = Icon::send;
  b.busy = b.disabled = talk_ != nullptr;
  const char* say = talk_ ? text::thinking : text::send;
  const float wide = u.buttonWidth(say, b);
  u.edit(box, {ix, cy, iw - wide - 10, 38.25f}, input_, e, text::placeholder);
  bool go = u.entered(box);
  if (u.button(hash("home-send"), ix + iw - wide, cy + 2, say, b)) go = true;
  if (go) send();
  return y + h + 16;
}

}  // namespace app
