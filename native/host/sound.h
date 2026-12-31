// The microphone and the speaker for the Voice page. Windows converts between our format and the device's. Each has a
// thread of its own and reports through sys::post, so the window never waits for sound.
#pragma once
#include <atomic>
#include <condition_variable>
#include <deque>
#include <functional>
#include <mutex>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

#include "os.h"

namespace sound {

// A WAV file as the speech service writes it: 16-bit samples, one or two channels.
struct Wav {
  int channels = 0, rate = 0;
  std::string_view samples;  // whole frames, inside the file's bytes
  size_t frame() const { return static_cast<size_t>(channels) * 2; }
};
bool parseWav(std::string_view file, Wav& out, std::string& error);  // false: refused, with the reason
std::string wavOf(std::string_view samples, int rate = 16000);       // 16-bit samples of one channel as a file

// How loud it is now, 0 to 1, and the wave in 28 bars: what the orb draws.
class Meter {
 public:
  static constexpr size_t kBars = 28;
  float level() const;
  std::vector<float> bars() const;

 protected:
  void measure(std::string_view samples);
  void quiet() { measure({}); }

 private:
  mutable std::mutex lock_;
  float level_ = 0;
  std::vector<float> bars_ = std::vector<float>(kBars);
};

using Told = std::function<void(const std::string& error)>;  // on the window's thread; empty: no error

// Records from the moment it is made, at most five minutes. The microphone is open only while this object lives.
class Recorder : public Meter {
 public:
  Recorder(Told ready, Told ended);  // ended: it stopped by itself, because time is up or the microphone is gone
  ~Recorder();
  std::string finish();              // stops; a WAV of 16 kHz and one channel, empty when nothing was recorded

 private:
  void run();
  std::string record();
  const Told ready_, ended_;
  os::Handle stop_;
  bool opened_ = false;
  std::string samples_;
  std::thread thread_;
};

// Plays files one after the other.
class Player : public Meter {
 public:
  explicit Player(Told done);  // the last one was played, or playing failed; silent after stop()
  ~Player();
  bool play(std::string file, std::string& error);  // false: not a file it plays
  void stop();                                      // at once, and forgets the rest
  bool busy() const;

 private:
  void run();
  std::string playOne(const std::string& file, unsigned turn);
  const Told done_;
  mutable std::mutex lock_;
  std::condition_variable wake_;
  std::deque<std::string> files_;
  bool busy_ = false, quit_ = false;
  std::atomic<unsigned> turn_ = 0;  // one more at every stop
  std::thread thread_;
};

}  // namespace sound
