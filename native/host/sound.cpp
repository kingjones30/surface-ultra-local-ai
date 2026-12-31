#include "sound.h"

#include <windows.h>
#include <audioclient.h>
#include <mmdeviceapi.h>
#include <wrl/client.h>

#include <algorithm>
#include <cmath>
#include <cstring>

#include "system.h"

using Microsoft::WRL::ComPtr;
using std::string;
using std::string_view;

namespace sound {

namespace {

constexpr size_t kMostFile = 128u << 20;
constexpr int kVoiceRate = 16000;                              // what the speech service listens to
constexpr size_t kMostRecorded = size_t{kVoiceRate} * 2 * 60 * 5;  // five minutes
constexpr REFERENCE_TIME kBuffer = 600000;                     // 60 ms, in units of 100 ns

int read(string_view s, size_t at, int bytes) {
  unsigned v = 0;
  for (int i = bytes; i-- > 0;) v = v << 8 | static_cast<unsigned char>(s[at + i]);
  return static_cast<int>(v);
}

void put(string& s, unsigned v, int bytes) {
  for (int i = 0; i < bytes; i++) s += static_cast<char>(v >> 8 * i);
}

// Loudness of 16-bit samples, 0 to 1.
float loudness(string_view samples) {
  double sum = 0;
  const size_t n = samples.size() / 2;
  for (size_t i = 0; i < n; i++) {
    int16_t v;
    memcpy(&v, samples.data() + i * 2, 2);
    sum += static_cast<double>(v) * v;
  }
  return n ? static_cast<float>(std::sqrt(sum / static_cast<double>(n)) / 32768) : 0;
}

struct Com {
  Com() { ok = SUCCEEDED(CoInitializeEx(nullptr, COINIT_MULTITHREADED)); }
  ~Com() { if (ok) CoUninitialize(); }
  bool ok;
};

// The default device, ready for 16-bit samples of this rate. Empty, or why it cannot be used.
string open(EDataFlow flow, int channels, int rate, HANDLE beat, ComPtr<IAudioClient>& client) {
  const bool mic = flow == eCapture;
  const string none = mic ? "No microphone was found on this PC." : "No speaker was found on this PC.";
  const string closed = mic ? "The microphone could not be opened." : "The speaker could not be opened.";
  const string blocked = "Windows' privacy settings block the microphone. Allow it there, then try again.";
  ComPtr<IMMDeviceEnumerator> devices;
  ComPtr<IMMDevice> device;
  if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&devices))))
    return closed;
  if (FAILED(devices->GetDefaultAudioEndpoint(flow, eConsole, &device))) return none;
  HRESULT hr = device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, &client);
  if (SUCCEEDED(hr)) {
    const auto frame = static_cast<WORD>(channels * 2);
    const WAVEFORMATEX format = {WAVE_FORMAT_PCM, static_cast<WORD>(channels), static_cast<DWORD>(rate),
                                 static_cast<DWORD>(rate) * frame, frame, 16, 0};
    const DWORD convert = AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
    hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_EVENTCALLBACK | convert, kBuffer, 0, &format,
        nullptr);
  }
  if (hr == E_ACCESSDENIED && mic) return blocked;
  return SUCCEEDED(hr) && SUCCEEDED(client->SetEventHandle(beat)) ? string() : closed;
}

}  // namespace

// ---- WAV files

bool parseWav(string_view file, Wav& out, string& error) {
  const auto no = [&](const char* why) {
    out = {};
    error = why;
    return false;
  };
  out = {};
  if (file.size() > kMostFile) return no("That sound file is too large.");
  if (file.size() < 12 || file.substr(0, 4) != "RIFF" || file.substr(8, 4) != "WAVE")
    return no("That is not a WAV file.");
  for (size_t at = 12; at + 8 <= file.size();) {
    const string_view name = file.substr(at, 4);
    const auto size = static_cast<uint32_t>(read(file, at + 4, 4));
    at += 8;
    if (size > file.size() - at) return no("That sound file is cut off.");
    if (name == "fmt ") {
      if (size < 16) return no("That sound file is cut off.");
      out.channels = read(file, at + 2, 2);
      out.rate = read(file, at + 4, 4);
      const bool plain = read(file, at, 2) == WAVE_FORMAT_PCM && read(file, at + 14, 2) == 16;
      const bool sane = out.channels >= 1 && out.channels <= 2 && out.rate >= 8000 && out.rate <= 192000;
      if (!plain || !sane || read(file, at + 12, 2) != out.channels * 2)
        return no("That kind of sound file cannot be played here.");
    }
    if (name == "data") {
      if (!out.channels) return no("That sound file does not say what it holds.");
      out.samples = file.substr(at, size - size % out.frame());
      return !out.samples.empty() || no("That sound file is empty.");
    }
    at += static_cast<size_t>(size) + size % 2;
  }
  return no("That sound file is cut off.");
}

string wavOf(string_view samples, int rate) {
  string s = "RIFF";
  const auto bytes = static_cast<unsigned>(samples.size());
  s.reserve(44 + samples.size());
  put(s, 36 + bytes, 4);
  s += "WAVEfmt ";
  put(s, 16, 4);
  put(s, WAVE_FORMAT_PCM, 2);
  put(s, 1, 2);
  put(s, static_cast<unsigned>(rate), 4);
  put(s, static_cast<unsigned>(rate) * 2, 4);
  put(s, 2, 2);
  put(s, 16, 2);
  s += "data";
  put(s, bytes, 4);
  return s.append(samples);
}

// ---- how loud it is

float Meter::level() const {
  std::lock_guard lock(lock_);
  return level_;
}

std::vector<float> Meter::bars() const {
  std::lock_guard lock(lock_);
  return bars_;
}

void Meter::measure(string_view samples) {
  std::vector<float> next(kBars);
  const size_t each = samples.size() / 2 / kBars * 2;
  for (size_t i = 0; i < kBars && each; i++) next[i] = (std::min)(1.f, loudness(samples.substr(i * each, each)) * 3);
  const float level = (std::min)(1.f, loudness(samples) * 4);
  std::lock_guard lock(lock_);
  level_ = level;
  bars_ = std::move(next);
}

// ---- the microphone

Recorder::Recorder(Told ready, Told ended)
    : ready_(std::move(ready)), ended_(std::move(ended)), stop_(CreateEventW(nullptr, TRUE, FALSE, nullptr)) {
  thread_ = std::thread([this] { run(); });
}

Recorder::~Recorder() { finish(); }

string Recorder::finish() {
  SetEvent(stop_.get());
  if (thread_.joinable()) thread_.join();
  return samples_.empty() ? string() : wavOf(samples_, kVoiceRate);
}

void Recorder::run() {
  const Com com;
  const string problem = record();
  quiet();
  const bool asked = WaitForSingleObject(stop_.get(), 0) == WAIT_OBJECT_0;
  if (!opened_) {
    sys::post([told = ready_, problem] { told(problem); });
  } else if (!asked) {
    sys::post([told = ended_, problem] { told(problem); });
  }
}

string Recorder::record() {
  const string gone = "The microphone was unplugged.";
  const os::Handle beat(CreateEventW(nullptr, FALSE, FALSE, nullptr));
  ComPtr<IAudioClient> client;
  ComPtr<IAudioCaptureClient> in;
  if (string problem = open(eCapture, 1, kVoiceRate, beat.get(), client); !problem.empty()) return problem;
  if (FAILED(client->GetService(IID_PPV_ARGS(&in))) || FAILED(client->Start()))
    return "The microphone could not be opened.";
  opened_ = true;
  sys::post([told = ready_] { told({}); });

  // A device that is pulled out may stop its beat, so it is asked at least twice a second.
  const HANDLE either[] = {stop_.get(), beat.get()};
  while (samples_.size() < kMostRecorded && WaitForMultipleObjects(2, either, FALSE, 500) != WAIT_OBJECT_0) {
    for (;;) {
      UINT32 frames = 0;
      BYTE* data = nullptr;
      DWORD flags = 0;
      if (FAILED(in->GetNextPacketSize(&frames))) return gone;
      if (!frames) break;
      if (FAILED(in->GetBuffer(&data, &frames, &flags, nullptr, nullptr))) return gone;
      const size_t from = samples_.size();
      if (flags & AUDCLNT_BUFFERFLAGS_SILENT) samples_.append(size_t{frames} * 2, '\0');
      else samples_.append(reinterpret_cast<const char*>(data), size_t{frames} * 2);
      in->ReleaseBuffer(frames);
      measure(string_view(samples_).substr(from));
    }
  }
  client->Stop();
  return {};
}

// ---- the speaker

Player::Player(Told done) : done_(std::move(done)) {
  thread_ = std::thread([this] { run(); });
}

Player::~Player() {
  stop();
  {
    std::lock_guard lock(lock_);
    quit_ = true;
  }
  wake_.notify_all();
  thread_.join();
}

bool Player::play(string file, string& error) {
  Wav wav;
  if (!parseWav(file, wav, error)) return false;
  {
    std::lock_guard lock(lock_);
    files_.push_back(std::move(file));
    busy_ = true;
  }
  wake_.notify_all();
  return true;
}

void Player::stop() {
  std::lock_guard lock(lock_);
  files_.clear();
  busy_ = false;
  turn_++;
}

bool Player::busy() const {
  std::lock_guard lock(lock_);
  return busy_;
}

void Player::run() {
  const Com com;
  std::unique_lock lock(lock_);
  for (;;) {
    wake_.wait(lock, [this] { return quit_ || !files_.empty(); });
    if (quit_) return;
    const string file = std::move(files_.front());
    const unsigned turn = turn_;
    files_.pop_front();
    lock.unlock();
    const string problem = playOne(file, turn);
    quiet();
    lock.lock();
    if (turn != turn_) continue;  // stopped: nobody waits for news of it
    if (!problem.empty()) files_.clear();
    if (!files_.empty()) continue;
    busy_ = false;
    sys::post([told = done_, problem] { told(problem); });
  }
}

string Player::playOne(const string& file, unsigned turn) {
  const string gone = "The speaker was unplugged.";
  const os::Handle beat(CreateEventW(nullptr, FALSE, FALSE, nullptr));
  ComPtr<IAudioClient> client;
  ComPtr<IAudioRenderClient> out;
  Wav wav;
  string problem;
  UINT32 room = 0;
  if (!parseWav(file, wav, problem)) return problem;
  if (problem = open(eRender, wav.channels, wav.rate, beat.get(), client); !problem.empty()) return problem;
  if (FAILED(client->GetBufferSize(&room)) || FAILED(client->GetService(IID_PPV_ARGS(&out))) || FAILED(client->Start()))
    return gone;

  for (string_view left = wav.samples; turn == turn_;) {
    UINT32 waiting = 0;
    if (FAILED(client->GetCurrentPadding(&waiting))) return gone;
    if (left.empty() && !waiting) break;  // the last of it has been heard
    const auto frames = static_cast<UINT32>((std::min)(size_t{room - waiting}, left.size() / wav.frame()));
    if (frames) {
      BYTE* to = nullptr;
      const string_view part = left.substr(0, frames * wav.frame());
      if (FAILED(out->GetBuffer(frames, &to))) return gone;
      memcpy(to, part.data(), part.size());
      if (FAILED(out->ReleaseBuffer(frames, 0))) return gone;
      measure(part);
      left.remove_prefix(part.size());
    }
    WaitForSingleObject(beat.get(), 100);
  }
  client->Stop();
  return {};
}

}  // namespace sound
