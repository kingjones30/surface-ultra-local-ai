// host/sound.cpp: which WAV files are played, and with --speak what really happens at the speaker and the microphone.
#include "../host/sound.h"

#include <windows.h>

#include <cmath>
#include <cstdio>

#include "../host/system.h"

using std::string;

namespace {
std::mutex g_lock;
std::vector<sys::Task> g_posted;
int g_ok = 0, g_bad = 0;

void check(bool ok, const char* what) {
  (ok ? g_ok : g_bad)++;
  if (!ok) printf("FAIL %s\n", what);
}

void runPosted() {
  std::vector<sys::Task> now;
  {
    std::lock_guard lock(g_lock);
    now.swap(g_posted);
  }
  for (auto& t : now) t();
}

bool until(int ms, const std::function<bool()>& done) {
  for (const ULONGLONG end = GetTickCount64() + ms; GetTickCount64() < end; Sleep(5)) {
    runPosted();
    if (done()) return true;
  }
  return false;
}

string samples(double seconds, double loud, int rate) {
  string s;
  for (int i = 0; i < seconds * rate; i++) {
    const auto v = static_cast<int16_t>(std::sin(i * 440 * 6.2832 / rate) * loud * 32767);
    s.append(reinterpret_cast<const char*>(&v), 2);
  }
  return s;
}

void files() {
  const string good = sound::wavOf(samples(.1, .5, 16000));
  sound::Wav w;
  string why;
  check(sound::parseWav(good, w, why) && w.rate == 16000 && w.channels == 1 && w.samples.size() == 3200,
      "our own file");
  bool cut = true;
  for (size_t n = 0; n < good.size(); n++) cut &= !sound::parseWav(std::string_view(good).substr(0, n), w, why)
      && !why.empty() && w.samples.empty();
  check(cut, "every cut-off file is refused with a reason");
  const auto with = [&](size_t at, int value, int bytes) {
    string s = good;
    for (int i = 0; i < bytes; i++) s[at + i] = static_cast<char>(value >> 8 * i);
    return !sound::parseWav(s, w, why);
  };
  check(with(20, 6, 2) && with(20, 3, 2) && with(34, 8, 2) && with(34, 24, 2), "other kinds of samples are refused");
  check(with(22, 0, 2) && with(22, 9, 2) && with(24, 0, 4) && with(24, 1 << 30, 4) && with(24, -1, 4) && with(32, 3, 2),
      "impossible numbers are refused");
  check(with(16, -1, 4) && with(40, -1, 4) && with(40, 0, 4) && with(16, 4, 4), "impossible sizes are refused");
  check(!sound::parseWav("RIFF....WAVEdata\x04\0\0\0abcd", w, why) && !sound::parseWav("RIFF....WAVE", w, why),
      "no format");
  string more = good;
  more.insert(36, string("LIST\x03\0\0\0abc\0", 12));
  check(sound::parseWav(more, w, why) && w.samples.size() == 3200, "other parts are skipped");
}

// Quiet, but on the real devices of this PC.
void devices() {
  string error = "none", why;
  int done = 0;
  sound::Player player([&](const string& e) { done++; error = e; });
  const string half = sound::wavOf(samples(.5, .003, 24000), 24000);
  ULONGLONG began = GetTickCount64();
  check(player.play(half, why) && player.play(half, why) && player.busy(), "two files are taken");
  check(until(3000, [&] { return done == 1; }) && error.empty() && !player.busy(),
      "they play, and one message says so");
  const auto took = static_cast<int>(GetTickCount64() - began);
  printf("1000 ms of sound took %d ms\n", took);
  check(took >= 980 && took < 5000, "to the last sample");  // waking a sleeping speaker takes a moment
  began = GetTickCount64();
  check(player.play(sound::wavOf(samples(5, .003, 16000)), why) && until(1000, [&] { return player.level() > 0; }),
      "it shows how loud it is");
  player.stop();
  check(!player.busy() && until(500, [&] { return player.level() == 0; }) && done == 1,
      "stop is at once and says nothing");
  check(player.play(half, why) && until(2000, [&] { return done == 2; }), "and it plays again");

  bool ready = false, ended = false;
  sound::Recorder mic([&](const string& e) { ready = true; error = e; }, [&](const string&) { ended = true; });
  check(until(3000, [&] { return ready; }), "the microphone answers");
  printf("microphone: %s\n", error.empty() ? "open" : error.c_str());
  if (!error.empty()) return;
  until(600, [] { return false; });
  sound::Wav w;
  const string file = mic.finish();
  check(sound::parseWav(file, w, why) && w.rate == 16000 && w.channels == 1, "a recording is a file it can play");
  const double seconds = static_cast<double>(w.samples.size()) / 32000;
  printf("recorded %.2f s\n", seconds);
  check(seconds > .4 && seconds < .9 && !ended, "as long as it was open");
}
}  // namespace

void sys::post(Task t) {
  std::lock_guard lock(g_lock);
  g_posted.push_back(std::move(t));
}

int main(int argc, char** argv) {
  files();
  if (argc > 1 && string(argv[1]) == "--speak") devices();
  printf("sound: %d passed, %d failed\n", g_ok, g_bad);
  return g_bad != 0;
}
