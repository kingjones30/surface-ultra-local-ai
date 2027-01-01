// One answer from the engine, on its own thread, handed to the window's thread in pieces: however fast the model
// writes, at most one piece waits to be drawn.
#pragma once
#include <atomic>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include "engine.h"

namespace app {

struct Talk {
  std::atomic<bool> stop = false;
  // On the window's thread. Clear them to hear nothing more.
  std::function<void(std::string text, std::string thinking)> piece;
  std::function<void(int tokens, double perSecond)> speed;
  std::function<void(const EngineResult&, const su_chat_result&)> done;

  void silence() {
    stop = true;
    piece = {};
    speed = {};
    done = {};
  }

  static void begin(std::shared_ptr<Talk> t, std::shared_ptr<Engine> e, Json request);

 private:
  std::mutex m_;
  std::string text_, thinking_;
  bool posted_ = false;
  static void flush(const std::shared_ptr<Talk>& t);
};

}  // namespace app
