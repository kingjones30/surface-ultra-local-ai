#include "build_signin.h"

#include "app.h"
#include "system.h"

using std::string;

namespace app {
namespace {

namespace text = copy::build::signIn;
using ui::Flow;
using ui::Tone;

// The code spelled out, so a screen reader reads it letter by letter instead of as one word.
string spelled(const string& code) {
  string out;
  for (char c : code) {
    if (!out.empty()) out += ' ';
    out += c;
  }
  return out;
}

}  // namespace

void SignInCard::apply(State next, const string& login, bool fromEnvironment) {
  state_ = next;
  login_ = login;
  fromEnvironment_ = fromEnvironment;
  a.u.again();
}

// Waits for the user to approve on GitHub; the core ends the sign-in after 15 minutes.
void SignInCard::waitForApproval() {
  a.s.core->call("build:signin-wait", {}, [this](const Json& v, const string& error) {
    if (!error.empty()) {
      apply(State::out);
      error_ = error;
    } else if (v["ok"].boolean()) {
      error_.clear();
      apply(State::in_, v["login"].string(), false);
    } else {
      apply(State::out);
      if (!v["cancelled"].boolean()) error_ = v["error"].string(text::failed);
    }
    a.u.again();
  });
}

void SignInCard::open() {
  a.s.core->call("build:signin-status", {}, [this](const Json& v, const string& error) {
    if (!error.empty()) {
      apply(State::out);
    } else if (v["signedIn"].boolean()) {
      apply(State::in_, v["login"].string(), v["fromEnvironment"].boolean());
    } else if (v["waiting"] && !v["waiting"]["code"].string().empty()) {
      code_ = v["waiting"]["code"].string();
      url_ = v["waiting"]["url"].string();
      apply(State::waiting);
      // A sign-in started before this page was reopened is still waiting for GitHub.
      waitForApproval();
    } else {
      apply(State::out);
    }
    a.u.again();
  });
}

void SignInCard::signIn() {
  busy_ = true;
  error_.clear();
  msg_.clear();
  a.s.core->call("build:signin-start", {}, [this](const Json& v, const string& error) {
    busy_ = false;  // cleared on failure too, or the button would stay busy
    if (!error.empty()) {
      error_ = error;
    } else if (!v["ok"].boolean() || v["code"].string().empty() || v["url"].string().empty()) {
      error_ = v["error"].string(text::failed);
    } else {
      code_ = v["code"].string();
      url_ = v["url"].string();
      // The browser opens with the code already on the clipboard.
      sys::copyText(ui::wide(code_));
      a.s.core->call("link:open", {url_});
      apply(State::waiting);
      waitForApproval();
    }
    a.u.again();
  });
}

void SignInCard::copyCode() {
  sys::copyText(ui::wide(code_));
  msg_ = text::copied;
  a.u.again();
}

void SignInCard::openAgain() {
  a.s.core->call("link:open", {url_}, [this](const Json& v, const string& error) {
    if (!error.empty())
      error_ = error;
    else if (!v["ok"].boolean())
      error_ = v["error"].string(text::failed);
    a.u.again();
  });
}

void SignInCard::cancel() {
  a.s.core->call("build:signin-cancel", {}, [this](const Json&, const string&) { a.u.again(); });
}

void SignInCard::signOut() {
  a.s.core->call("build:signin-clear", {}, [this](const Json&, const string&) {
    open();  // the status is read again, and says signed out
    msg_ = text::signedOut;
    a.u.again();
  });
}

void SignInCard::draw(Flow& f, bool highlight) {
  if (state_ == State::reading) {
    f.card(hash("build-signin"), [&](Flow& c) { c.text(text::reading); });
    return;
  }
  if (state_ == State::in_) {
    f.card(hash("build-signin"), [&](Flow& c) {
      c.heading(fromEnvironment_ ? text::fromEnvironment : text::signedIn(login_).c_str());
      if (!msg_.empty()) c.text(msg_);
      if (!fromEnvironment_ && c.button(hash("build-signin-out"), text::signOut)) signOut();
    });
    return;
  }
  if (state_ == State::waiting) {
    ui::CardStyle notice;
    notice.tone = Tone::info;
    f.card(hash("build-signin"), [&](Flow& c) {
      c.heading(text::waitTitle);
      c.words(text::codeLabel, {.tone = Tone::muted});
      // Drawn by hand so the room it takes is the room it gets; the name spells the code out.
      ui::Text& laid = a.u.text(code_, {24, 600, ui::Face::mono, 0, 2}, f.w);
      ui::Rect q = c.place(laid.w, laid.h);
      a.u.draw(laid, q.x, q.y, a.u.t->text);
      a.u.touch(hash("build-signin-code"), q, ui::Role::text, spelled(code_), false, code_, false);
      for (const char* step : text::waitSteps) c.text(step);
      c.text(text::waiting);
      if (!msg_.empty()) c.text(msg_);
      if (c.button(hash("build-signin-open"), text::openAgain)) openAgain();
      if (c.button(hash("build-signin-copy"), text::copyCode)) copyCode();
      if (c.button(hash("build-signin-cancel"), text::cancel)) cancel();
      if (!error_.empty()) c.text(error_, {.tone = Tone::warn});
    }, notice);
    return;
  }
  ui::CardStyle plain;
  if (highlight) plain.tone = Tone::info;
  f.card(hash("build-signin"), [&](Flow& c) {
    c.heading(text::title);
    c.text(text::why);
    if (busy_) c.text(text::starting);
    if (!error_.empty()) c.text(error_, {.tone = Tone::warn});
    if (!msg_.empty()) c.text(msg_);
    ui::ButtonStyle go;
    go.look = Look::primary;
    go.icon = Icon::copilot;
    go.busy = go.disabled = busy_;
    if (c.button(hash("build-signin-go"), text::submit, go)) signIn();
  }, plain);
}

}  // namespace app
