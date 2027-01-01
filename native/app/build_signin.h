// Who is signed in for Build with Copilot, or Sign in with GitHub: the browser opens with a code on the clipboard and
// the user approves it there. The code goes to the clipboard and the screen, never to a log.
#pragma once
#include <string>

#include "flow.h"

namespace app {

class App;

class SignInCard {
 public:
  explicit SignInCard(App& a) : a(a) {}
  void open();  // reads the status; a sign-in started before is still waited for
  void draw(ui::Flow& f, bool highlight);
  bool signedIn() const { return state_ == State::in_; }

 private:
  enum class State { reading, in_, out, waiting };
  App& a;
  State state_ = State::reading;
  std::string login_;
  bool fromEnvironment_ = false;
  std::string code_, url_;
  bool busy_ = false;
  std::string msg_, error_;

  void apply(State next, const std::string& login = {}, bool fromEnvironment = false);
  void waitForApproval();
  void signIn();
  void copyCode();
  void openAgain();
  void cancel();
  void signOut();
};

}  // namespace app
