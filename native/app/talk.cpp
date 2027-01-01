#include "talk.h"

#include "os.h"
#include "system.h"

namespace app {

void Talk::flush(const std::shared_ptr<Talk>& t) {
  std::string text;
  std::string thinking;
  {
    std::lock_guard lock(t->m_);
    text.swap(t->text_);
    thinking.swap(t->thinking_);
    t->posted_ = false;
  }
  if (t->piece && (!text.empty() || !thinking.empty()))
    t->piece(std::move(text), std::move(thinking));
}

void Talk::begin(std::shared_ptr<Talk> t, std::shared_ptr<Engine> e, Json request) {
  os::work([t, e = std::move(e), request = std::move(request)] {
    su_chat_result result{};
    auto pass = [&](su_event kind, std::string_view s) {
      if (kind == SU_EVENT_TEXT || kind == SU_EVENT_THINKING) {
        std::lock_guard lock(t->m_);
        if (kind == SU_EVENT_TEXT)
          t->text_.append(s);
        else
          t->thinking_.append(s);
        if (!t->posted_) {
          t->posted_ = true;
          sys::post([t] { flush(t); });
        }
      } else if (kind == SU_EVENT_PROGRESS && s.find("\"write\"") != std::string_view::npos) {
        if (Json j; Json::parse(s, j)) {
          int tokens = j["done"].integer();
          double perSecond = j["per_second"].number();
          sys::post([t, tokens, perSecond] {
            if (t->speed)
              t->speed(tokens, perSecond);
          });
        }
      }
      return !t->stop;
    };
    const EngineResult done = e->chat(request, pass, result);
    sys::post([t, done, result] {
      flush(t);
      if (t->done)
        t->done(done, result);
    });
  });
}

}  // namespace app
