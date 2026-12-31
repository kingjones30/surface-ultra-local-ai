// Voice: talk with the chat model, and the NPU speech services beside it. The assistant streams a reply from
// the router like Chat does (talk.h) and speaks each finished sentence through the services while it streams.
#include <algorithm>
#include <cmath>
#include <memory>
#include <string>
#include <vector>

#include "app.h"
#include "flow.h"
#include "sound.h"
#include "system.h"
#include "talk.h"

using std::string;
using std::vector;

namespace app {
namespace {
namespace text = copy::voice;
namespace talk = copy::talk;
using ui::Flow;
using ui::Tone;

// ---- this page's own rules, beside the shared ones in core/voice.cpp
// Prefer a downloaded model the router has already loaded.
string pickSpokenFor(const vector<string>& downloaded, const vector<string>& loaded) {
  if (downloaded.empty()) return {};
  for (const string& id : loaded)
    if (std::find(downloaded.begin(), downloaded.end(), id) != downloaded.end()) return id;
  return downloaded[0];
}

// Finished sentences of a growing reply. A period keeps its sentence until the next character arrives, and a
// decimal like 3.14 is not a break.
struct Split {
  vector<string> ready;
  string rest;
};
Split takeComplete(const string& text, bool flush) {
  Split out;
  size_t start = 0;
  for (size_t i = 0; i < text.size(); i++) {
    const char ch = text[i];
    if (ch != '.' && ch != '!' && ch != '?') continue;
    const char prev = i > 0 ? text[i - 1] : 0;
    const size_t next = i + 1;
    if (next >= text.size()) {
      if (!flush) break;
      string sentence = trim(text.substr(start));
      if (!sentence.empty()) out.ready.push_back(sentence);
      return {std::move(out.ready), {}};
    }
    const char after = text[next];
    const bool digit = prev >= '0' && prev <= '9' && after >= '0' && after <= '9';
    if (ch == '.' && digit) continue;
    if (after == ' ' || after == '\t' || after == '\n' || after == '\r') {
      string sentence = trim(text.substr(start, next - start));
      if (!sentence.empty()) out.ready.push_back(sentence);
      size_t cursor = next + 1;
      while (cursor < text.size() && (text[cursor] == ' ' || text[cursor] == '\t' || text[cursor] == '\n' ||
                                     text[cursor] == '\r'))
        cursor++;
      start = cursor;
      i = cursor - 1;
    }
  }
  out.rest = text.substr(start);
  return out;
}

double addMeasured(double current, const Json& next) {
  if (!next.is(Json::Number) || !known(next.number())) return current;
  return (known(current) ? current : 0) + next.number();
}

Timings timingsOf(const su_chat_result& r) {
  Timings t;
  auto n = [](int v) { return v < 0 ? kNone : v; };
  t.predictedTokens = n(r.generated_tokens);
  t.cachedTokens = n(r.cached_tokens);
  if (r.prompt_tokens >= 0) t.promptTokens = r.prompt_tokens - (r.cached_tokens > 0 ? r.cached_tokens : 0);
  if (r.generate_ms > 0 && r.generated_tokens > 0)
    t.predictedPerSecond = r.generated_tokens * 1000. / r.generate_ms;
  if (r.prompt_ms > 0 && known(t.promptTokens)) t.promptPerSecond = t.promptTokens * 1000 / r.prompt_ms;
  if (r.draft_tokens > 0) {
    t.draftN = r.draft_tokens;
    t.draftAccepted = n(r.draft_accepted);
  }
  return t;
}

string joined(const vector<string>& parts) {
  string o;
  for (auto& p : parts) {
    if (p.empty()) continue;
    if (!o.empty()) o += " · ";
    o += p;
  }
  return o;
}

// Sentences with a value in them.
string heardFor(double s) { return number(s) + "s of audio"; }
string wroteIn(double s) { return "written down in " + number(s) + "s"; }
string spokeFor(double s) { return number(s) + "s spoken"; }
string spokeIn(double s) { return "spoken in " + number(s) + "s"; }
string generatedRate(double n) { return number(n) + " tok/s generated"; }
string readRate(double n) { return number(n) + " tok/s read"; }
string generatedCount(double n) { return number(n) + " tokens generated"; }
string readCount(double n) { return number(n) + " tokens read"; }
string draftCount(double n) { return number(n) + " draft tokens"; }
string draftKept(double n) { return number(n) + " draft tokens accepted"; }
string npuNot(const string& e) { return "NPU not ready" + (e.empty() ? string() : ": " + e); }
string stopped(const string& e) { return "Stopped" + (e.empty() ? string() : " — " + e); }
string chatFailed(const string& d) { return "Could not chat: " + d; }
string speechFailed(const string& d) { return "Could not speak: " + d; }
string voicesFailed(const string& d) { return "Could not load voices: " + d; }

// The router's speeds for one spoken reply.
vector<string> speedsOf(const Timings& t) {
  vector<string> o;
  if (known(t.predictedPerSecond)) o.push_back(generatedRate(t.predictedPerSecond));
  if (known(t.promptPerSecond)) o.push_back(readRate(t.promptPerSecond));
  if (known(t.predictedTokens)) o.push_back(generatedCount(t.predictedTokens));
  if (known(t.promptTokens)) o.push_back(readCount(t.promptTokens));
  if (known(t.draftN)) o.push_back(draftCount(t.draftN));
  if (known(t.draftAccepted)) o.push_back(draftKept(t.draftAccepted));
  return o;
}

// The setup steps the page shows, from the files the setup script leaves behind.
struct Step {
  string detail;
  bool done = false, current = false;
};
vector<Step> setupSteps(const Json& files, bool known, bool hasZip) {
  const bool tensorRt = known && files["tensorRtUnpacked"].boolean();
  const bool venv = known && files["venvPresent"].boolean();
  const bool weights = known && files["weightsPresent"].boolean();
  const bool compiled = known && files["compiledPresent"].boolean();
  const bool setup = known && venv && weights && compiled;
  string tensorDetail = "Download the zip from NVIDIA, then choose it below.";
  if (!known)
    tensorDetail = "Unavailable in preview";
  else if (tensorRt)
    tensorDetail = "TensorRT is unpacked (compiler DLL and Python wheel in bin\\tensorrt).";
  else if (hasZip)
    tensorDetail = "Zip chosen — it is unpacked by the next step.";
  string missing;
  if (known && !venv) missing += "Python environment";
  if (known && !weights) missing += (missing.empty() ? "" : ", ") + string("model weights");
  if (known && !compiled) missing += (missing.empty() ? "" : ", ") + string("compiled NPU files");
  string setupDetail = "Downloads several GB of models and compiles the NPU files once — this takes a while.";
  if (!known)
    setupDetail = "Unavailable in preview";
  else if (setup)
    setupDetail = "Python environment, model weights and compiled NPU files are present.";
  else if (!missing.empty())
    setupDetail = "Still to do: " + missing + ".";
  string doneDetail = "Finishes when the files above are all present.";
  if (known && tensorRt && setup) doneDetail = "The NPU is set up. Start the services below.";
  return {{tensorDetail, tensorRt, !tensorRt}, {setupDetail, setup, tensorRt && !setup}, {doneDetail, false, false}};
}

const char* kHeadlines[][2] = {
    {"Speech-to-text", "1.59% word error rate at 69× real time"},
    {"Text-to-speech", "21 s of speech in 0.61 s"},
    {"Embeddings", "SciFact nDCG@10 0.846"},
    {"Re-ranking", "20 passages in 950 ms"},
};

enum class Mode { idle, listening, thinking, speaking };

class VoicePage : public Page {
 public:
  using Page::Page;
  void open() override;
  void close() override;
  void tick() override;
  float draw(float x, float y, float w) override;

 private:
  struct Turn {
    string id, you, reply, error;
    double sttAudio = kNone, sttTook = kNone, ttsAudio = kNone, ttsTook = kNone;
    Timings timings;
    bool done = false;
  };
  struct Job {
    string turn;
    string sentence;
  };

  void askFiles();
  void askStartup();
  void askVoices();
  void refreshModel();
  void pickZip();
  void runSetup();
  void runScript(const char* name);
  void toggleStartup();
  void pumpDone(const string& error);
  Turn* findTurn(const string& id);
  void patchError(const string& id, const string& error);

  void pressTalk();
  void startTalk();
  void talkButton(Flow& f, const ButtonStyle& style);
  void releaseTalk();
  void transcribeNow(string wav);
  void beginChat(const string& id, const string& text, double sttAudio, double sttTook);
  void feedSpeech(const string& id, const string& full, bool flush);
  void pump();
  void stopAll();

  float assistant(Flow& f);
  void orb(Flow& f);
  float setup(Flow& f);
  float services(Flow& f);

  Json files_;
  bool filesKnown_ = false, askingFiles_ = false;
  string zip_, msg_;
  bool setupRunning_ = false;
  bool startupKnown_ = false, startupOn_ = false;
  bool lastServicesUp_ = false;

  Mode mode_ = Mode::idle;
  string phase_, banner_;
  vector<string> voices_;
  string voice_, voiceNote_;
  bool askingVoices_ = false;
  string model_;
  vector<Turn> turns_;
  vector<Job> queue_;
  string liveReply_;
  size_t spoken_ = 0;
  int gen_ = 0;
  bool pumping_ = false;
  std::unique_ptr<sound::Recorder> rec_;
  ULONGLONG heldSince_ = 0;
  bool startedByHold_ = false;
  std::unique_ptr<sound::Player> player_;
  std::shared_ptr<Talk> talk_;
};

void VoicePage::askFiles() {
  if (askingFiles_) return;
  askingFiles_ = true;
  a.s.core->call("npu:state", {}, [this](const Json& v, const string& error) {
    askingFiles_ = false;
    if (error.empty()) {
      files_ = v;
      filesKnown_ = true;
    }
    a.u.again();
  });
}

void VoicePage::askStartup() {
  a.s.core->call("npu:startupStatus", {}, [this](const Json& v, const string& error) {
    if (error.empty()) {
      startupOn_ = v["on"].boolean();
      startupKnown_ = true;
      a.u.again();
    }
  });
}

void VoicePage::askVoices() {
  if (askingVoices_) return;
  askingVoices_ = true;
  a.s.core->call("services:voices", {}, [this](const Json& v, const string& error) {
    askingVoices_ = false;
    if (!error.empty()) {
      voiceNote_ = voicesFailed(error);
    } else if (!v["ok"].boolean()) {
      voiceNote_ = v["error"].string(talk::servicesSilent);
    } else {
      voices_.clear();
      for (const Json& item : v["voices"].items())
        if (item.is(Json::String) && !item.string().empty()) voices_.push_back(item.string());
      if (std::find(voices_.begin(), voices_.end(), voice_) == voices_.end())
        voice_ = voices_.empty() ? string() : voices_[0];
      voiceNote_ = voices_.empty() ? talk::noVoices : string();
    }
    a.u.again();
  });
}

void VoicePage::refreshModel() {
  vector<string> downloaded;
  for (auto* r : a.s.downloaded()) downloaded.push_back(r->id);
  model_ = pickSpokenFor(downloaded, a.s.router.loaded());
}

void VoicePage::open() {
  askFiles();
  askStartup();
  refreshModel();
  if (a.s.services.running) askVoices();
  lastServicesUp_ = a.s.services.running;
}

void VoicePage::close() { stopAll(); }

void VoicePage::tick() {
  refreshModel();
  if (a.s.services.running != lastServicesUp_) {
    lastServicesUp_ = a.s.services.running;
    if (lastServicesUp_) askVoices();
    a.u.again();
  }
  if (mode_ == Mode::listening || mode_ == Mode::speaking) a.u.after(120);
}

void VoicePage::stopAll() {
  gen_++;
  if (talk_) {
    talk_->silence();
    talk_.reset();
  }
  queue_.clear();
  pumping_ = false;
  if (player_) player_->stop();
  if (rec_) rec_.reset();
  liveReply_.clear();
  spoken_ = 0;
  mode_ = Mode::idle;
  phase_.clear();
}

VoicePage::Turn* VoicePage::findTurn(const string& id) {
  for (auto& t : turns_)
    if (t.id == id) return &t;
  return nullptr;
}

void VoicePage::patchError(const string& id, const string& error) {
  if (Turn* t = findTurn(id)) {
    t->error = error;
    t->done = true;
  }
  queue_.clear();
  pumping_ = false;
  mode_ = Mode::idle;
  phase_.clear();
  a.u.again();
}

void VoicePage::pickZip() {
  sys::post([this] {
    const Json answer = sys::fileDialog(
        Json::object({{"title", text::chooseZip},
                      {"filters", Json::array({Json::object(
                                       {{"name", "TensorRT"}, {"extensions", Json::array({"zip"})}})})}}),
        false);
    const Json& picked = answer["filePaths"];
    if (answer["canceled"].boolean() || picked.items().empty()) return;
    a.s.core->call("npu:pickZip", {picked[0].string()}, [this](const Json& v, const string& error) {
      if (!error.empty())
        msg_ = text::pickerFailed(error);
      else if (!v["ok"].boolean())
        msg_ = text::pickerFailed(v["error"].string());
      else {
        zip_ = v["path"].string();
        msg_.clear();
      }
      a.u.again();
    });
  });
}

void VoicePage::runSetup() {
  if (setupRunning_) return;
  setupRunning_ = true;
  msg_.clear();
  Json args = Json::array();
  if (!zip_.empty()) {
    args.push("-TensorRtZip");
    args.push(zip_);
  }
  a.logsDrawer();
  a.s.core->call("script:run", {"Setup-NPU.ps1", args}, [this](const Json& code, const string& error) {
    setupRunning_ = false;
    if (!error.empty())
      msg_ = error;
    else if (code.integer(1) != 0)
      msg_ = text::setupFailed;
    askFiles();
    a.u.again();
  });
}

void VoicePage::runScript(const char* name) {
  a.logsDrawer();
  a.s.core->call("script:run", {name, Json::array()}, [this](const Json&, const string& error) {
    if (!error.empty()) msg_ = error;
    askFiles();
    if (a.s.services.running) askVoices();
    a.u.again();
  });
}

void VoicePage::toggleStartup() {
  a.s.core->call("npu:setStartup", {Json(!startupOn_)}, [this](const Json& v, const string& error) {
    if (!error.empty())
      msg_ = error;
    else {
      startupOn_ = v["on"].boolean(startupOn_);
      startupKnown_ = true;
    }
    a.u.again();
  });
}

void VoicePage::pressTalk() {
  if (rec_) {
    releaseTalk();
    return;
  }
  startTalk();
}

void VoicePage::startTalk() {
  stopAll();
  banner_.clear();
  const int gen = ++gen_;
  mode_ = Mode::listening;
  phase_ = talk::listening;
  if (!player_) player_ = std::make_unique<sound::Player>([this](const string& error) { pumpDone(error); });
  rec_ = std::make_unique<sound::Recorder>(
      [this, gen](const string& error) {
        if (gen != gen_) return;
        if (!error.empty()) {
          banner_ = error;
          rec_.reset();
          mode_ = Mode::idle;
          phase_.clear();
        }
        a.u.again();
      },
      [this, gen](const string& error) {
        // The recording ended by itself: time was up, or the device went away.
        if (gen != gen_) return;
        if (!error.empty()) {
          banner_ = error;
          rec_.reset();
          mode_ = Mode::idle;
          phase_.clear();
          a.u.again();
          return;
        }
        releaseTalk();
      });
  a.u.again();
}

void VoicePage::releaseTalk() {
  if (!rec_) return;
  string wav = rec_->finish();
  rec_.reset();
  mode_ = Mode::thinking;
  phase_ = talk::transcribing;
  a.u.again();
  transcribeNow(std::move(wav));
}

void VoicePage::transcribeNow(string wav) {
  const int gen = gen_;
  if (wav.empty()) {
    // Tapped without recording anything: an empty turn, as if nothing was heard.
    Turn t;
    t.id = newId();
    t.done = true;
    turns_.push_back(std::move(t));
    mode_ = Mode::idle;
    phase_.clear();
    a.u.again();
    return;
  }
  a.s.core->call("services:transcribe", {base64(wav), "recording.wav"},
                 [this, gen](const Json& v, const string& error) {
                   if (gen != gen_) return;
                   if (!error.empty()) {
                     banner_ = error;
                     mode_ = Mode::idle;
                     phase_.clear();
                   } else if (!v["ok"].boolean()) {
                     banner_ = v["error"].string(talk::servicesSilent);
                     mode_ = Mode::idle;
                     phase_.clear();
                   } else {
                     beginChat(newId(), trim(v["text"].string()), addMeasured(kNone, v["durationSeconds"]),
                               addMeasured(kNone, v["processingSeconds"]));
                   }
                   a.u.again();
                 });
}

void VoicePage::beginChat(const string& id, const string& text, double sttAudio, double sttTook) {
  Turn t;
  t.id = id;
  t.you = text;
  t.sttAudio = sttAudio;
  t.sttTook = sttTook;
  t.done = text.empty();
  turns_.push_back(t);
  if (text.empty()) {
    mode_ = Mode::idle;
    phase_.clear();
    return;
  }
  refreshModel();
  if (model_.empty()) {
    patchError(id, talk::noModel);
    return;
  }
  phase_ = talk::thinking;
  liveReply_.clear();
  spoken_ = 0;
  vector<Message> history;
  for (auto& past : turns_) {
    if (past.id == id || past.you.empty() || past.reply.empty()) continue;
    history.push_back(Message());
    history.back().user = true;
    history.back().content = past.you;
    history.push_back(Message());
    history.back().content = past.reply;
  }
  Message ask;
  ask.user = true;
  ask.content = text;
  history.push_back(std::move(ask));
  const int gen = gen_;
  Json body = completionBody(model_, ChatSettings(), history);
  talk_ = std::make_shared<Talk>();
  talk_->piece = [this, id, gen](string a1, string) {
    if (gen != gen_) return;
    liveReply_ += a1;
    if (Turn* t = findTurn(id)) t->reply = liveReply_;
    feedSpeech(id, liveReply_, false);
    a.u.again();
  };
  talk_->done = [this, id, gen](const EngineResult& r, const su_chat_result& n) {
    if (gen != gen_) return;
    if (Turn* t = findTurn(id)) {
      t->timings = timingsOf(n);
      if (r.status == SU_CANCELLED)
        t->error = "";
      else if (!r)
        t->error = chatFailed(redact(r.error));
      t->done = true;
    }
    talk_.reset();
    feedSpeech(id, liveReply_, true);
    a.u.again();
  };
  Talk::begin(talk_, a.s.engine(), std::move(body));
}

void VoicePage::feedSpeech(const string& id, const string& full, bool flush) {
  if (full.size() < spoken_) {
    spoken_ = 0;
    return;
  }
  const Split split = takeComplete(full.substr(spoken_), flush);
  spoken_ += full.size() - spoken_ - split.rest.size();
  for (auto& s : split.ready) queue_.push_back({id, s});
  pump();
}

void VoicePage::pump() {
  if (pumping_ || queue_.empty()) {
    if (queue_.empty() && !talk_ && mode_ != Mode::listening) {
      mode_ = Mode::idle;
      phase_.clear();
      a.u.again();
    }
    return;
  }
  pumping_ = true;
  const Job job = queue_.front();
  queue_.erase(queue_.begin());
  const int gen = gen_;
  mode_ = Mode::speaking;
  phase_ = talk::speaking;
  // Always three arguments, as the call checks them: an empty voice means the default one.
  Json args = Json::array({job.sentence, voice_.empty() ? string() : voice_, "supertonic-3"});
  core::Args speech = {job.sentence, voice_, "supertonic-3"};
  a.s.core->call("services:speech", speech, [this, job, gen](const Json& v, const string& error) {
    if (gen != gen_) return;
    if (!error.empty()) {
      patchError(job.turn, speechFailed(error));
      return;
    }
    if (!v["ok"].boolean() || !v["audioBase64"].is(Json::String)) {
      patchError(job.turn, v["error"].string(talk::servicesSilent));
      return;
    }
    const string raw = unbase64(v["audioBase64"].string());
    if (Turn* t = findTurn(job.turn)) {
      t->ttsAudio = addMeasured(t->ttsAudio, v["audioSeconds"]);
      t->ttsTook = addMeasured(t->ttsTook, v["processingSeconds"]);
    }
    string playError;
    if (!player_ || !player_->play(raw, playError)) {
      patchError(job.turn, playError.empty() ? talk::servicesSilent : playError);
      return;
    }
    pumping_ = false;
    // The player's done() reports the end of the sentence and starts the next one.
    a.u.again();
  });
}

void VoicePage::pumpDone(const string& error) {
  if (!error.empty()) {
    banner_ = error;
    queue_.clear();
    pumping_ = false;
    mode_ = Mode::idle;
    phase_.clear();
    a.u.again();
    return;
  }
  pumping_ = false;
  pump();
}

void VoicePage::orb(Flow& f) {
  float level = 0;
  vector<float> bins(sound::Meter::kBars);
  if (rec_) {
    level = rec_->level();
    bins = rec_->bars();
  } else if (player_ && player_->busy()) {
    level = player_->level();
    bins = player_->bars();
  }
  const bool live = mode_ == Mode::listening || mode_ == Mode::speaking;
  const auto& c = *a.u.t;
  const Color white{1, 1, 1, 1}, sky = fade(c.info, 1), rose = c.dark ? ui::hex(0xD77AB8) : ui::hex(0xB0457F);
  const float d = std::min(240.f, f.w), top = f.place(d, d).y;
  f.gap(24);
  // At rest it breathes slowly, faster while it thinks.
  const float turn = static_cast<float>(GetTickCount64() % 34000) / (mode_ == Mode::thinking ? 1600.f : 3400.f);
  const float breath = live || a.u.calm ? 1 : 1 + .0175f * (1 - std::cos(turn * 6.2832f));
  const float x = f.x + f.w / 2, y = top + d / 2 + 6, r = d / 2 * breath * .94f;
  a.u.light(x, y, r * 1.5f, x, y, r * (1.15f + .35f * level), fade(sky, .30f + .35f * level));
  a.u.fill({x - r * .86f, y - r * .86f, r * 1.72f, r * 1.72f}, c.accent, r * .86f);
  a.u.light(x, y, r * .86f, x + r * .16f, y + r * .42f, r * .92f, fade(rose, .85f));
  a.u.light(x, y, r * .86f, x + r * .60f, y - r * .10f, r * .80f, fade(sky, .70f));
  a.u.light(x, y, r * .86f, x - r * .28f, y - r * .36f, r * .84f, fade(white, .60f));
  const float core = r * .46f;
  a.u.fill({x - core, y - core, 2 * core, 2 * core}, fade(c.surface, .55f), core);
  a.u.border({x - core, y - core, 2 * core, 2 * core}, fade(white, .35f), core);
  const float span = r * .58f, step = span * 2 / static_cast<float>(bins.size());
  for (size_t i = 0; i < bins.size(); i++) {
    const float h = std::max(step - 3, bins[i] * r * .6f);
    a.u.fill({x - span + static_cast<float>(i) * step + 1.5f, y - h / 2, step - 3, h}, fade(white, .9f),
        (step - 3) / 2);
  }
  if (live) a.u.after(33);
  else if (!a.u.calm) a.u.after(50);
}

// Held by a mouse or a finger, it records until it is let go. A short press, or a key, starts it, and the next one
// sends.
void VoicePage::talkButton(Flow& f, const ButtonStyle& style) {
  constexpr ULONGLONG kLong = 400;
  const ui::Id id = hash("voice-talk");
  const bool clicked = f.button(id, rec_ ? talk::listening : talk::hold, style);
  a.u.holdBy(VK_SPACE, id);
  const bool held = a.u.held(id);
  if (held && !heldSince_) {
    heldSince_ = GetTickCount64();
    startedByHold_ = !rec_;
    if (startedByHold_) pressTalk();
  } else if (!held && heldSince_) {
    const bool brief = GetTickCount64() - heldSince_ < kLong;
    heldSince_ = 0;
    if (rec_ && !(startedByHold_ && brief)) pressTalk();
  } else if (clicked) {
    pressTalk();
  }
}

float VoicePage::assistant(Flow& f) {
  const bool servicesUp = a.s.services.running;
  const bool routerUp = a.s.router.running;
  const bool blocked = !servicesUp || !routerUp || model_.empty();
  orb(f);
  if (!phase_.empty()) f.text(phase_);
  if (!servicesUp && a.s.services.known) {
    string why = talk::servicesDown;
    if (!a.s.services.error.empty()) why += " " + a.s.services.error;
    f.text(why, {.tone = Tone::warn});
  } else if (servicesUp && !routerUp && a.s.router.known) {
    f.text(talk::routerDown, {.tone = Tone::warn});
  } else if (servicesUp && routerUp && model_.empty()) {
    f.text(talk::noModel, {.tone = Tone::warn});
  }
  if (!model_.empty()) f.text(talk::modelLine(model_) + " " + talk::slowFirst);
  if (!servicesUp && a.s.services.known) {
    ButtonStyle start;
    start.look = Look::primary;
    if (f.button(hash("voice-start-services"), talk::startServices, start)) a.s.startServices();
  }
  if (servicesUp && !routerUp && a.s.router.known) {
    ButtonStyle start;
    start.look = Look::primary;
    if (f.button(hash("voice-start-router"), talk::startRouter, start))
      runScript("Start-Local-Models.ps1");
  }
  if (servicesUp && routerUp && model_.empty()) {
    ButtonStyle go;
    go.look = Look::primary;
    if (f.button(hash("voice-go-models"), talk::noModelAction, go)) a.go("models");
  }
  ButtonStyle talkStyle;
  talkStyle.look = Look::primary;
  talkStyle.big = true;
  talkStyle.disabled = blocked && !rec_;
  talkButton(f, talkStyle);
  f.text(string(talk::spaceHint) + " Or press once to start and once more to send. " + talk::micHint);
  if (servicesUp && a.s.services.known) {
    int now = -1;
    for (size_t i = 0; i < voices_.size(); i++)
      if (voices_[i] == voice_) now = static_cast<int>(i);
    const int picked =
        f.choice(hash("voice-voice"), talk::voiceLabel, voices_, now, voices_.empty());
    if (picked >= 0) voice_ = voices_[static_cast<size_t>(picked)];
  }
  if (!voiceNote_.empty()) f.text(voiceNote_, {.tone = Tone::warn});
  if (!banner_.empty()) f.notice(Tone::warn, Icon::info, banner_);
  for (size_t i = 0; i < turns_.size(); i++) {
    const Turn& t = turns_[i];
    f.card(hash("voice-turn", t.id), [&](Flow& c) {
      c.heading(talk::you);
      c.text(t.you.empty() ? talk::noSpeech : t.you);
      vector<string> heard;
      if (known(t.sttAudio)) heard.push_back(heardFor(t.sttAudio));
      if (known(t.sttTook)) heard.push_back(wroteIn(t.sttTook));
      if (!heard.empty()) c.text(joined(heard), {.size = 12.5f});
      if (!t.reply.empty() || !t.error.empty()) {
        c.heading(talk::reply);
        if (!t.reply.empty()) c.text(t.reply);
        if (!t.error.empty()) c.text(t.error, {.tone = Tone::warn});
        vector<string> bits;
        if (known(t.ttsAudio)) bits.push_back(spokeFor(t.ttsAudio));
        if (known(t.ttsTook)) bits.push_back(spokeIn(t.ttsTook));
        for (auto& s : speedsOf(t.timings)) bits.push_back(s);
        if (bits.empty() && t.done && !t.reply.empty()) bits.push_back(talk::noSpeed);
        if (!bits.empty()) c.text(joined(bits), {.size = 12.5f});
      }
    });
  }
  return f.bottom();
}

float VoicePage::setup(Flow& f) {
  const vector<Step> steps = setupSteps(files_, filesKnown_, !zip_.empty());
  const bool tensorRt = steps[0].done;
  f.heading(text::setup);
  f.card(hash("voice-setup"), [&](Flow& c) {
    const char* names[] = {text::tensor, text::venv, text::weights, text::compiled};
    const bool states[] = {tensorRt, filesKnown_ && files_["venvPresent"].boolean(),
                           filesKnown_ && files_["weightsPresent"].boolean(),
                           filesKnown_ && files_["compiledPresent"].boolean()};
    const char* ids[] = {"tensor", "venv", "weights", "compiled"};
    for (int i = 0; i < 4; i++) {
      const bool known = filesKnown_;
      c.entry(hash("voice-state", ids[i]), known && states[i] ? Icon::checkmark : Icon::search,
              known && states[i] ? Tone::ok : Tone::muted, names[i],
              !known ? text::checking : states[i] ? text::present : text::missing);
    }
    if (files_["weights"].is(Json::Array)) {
      for (const Json& w : files_["weights"].items())
        c.chip(w["label"].string() + ": " +
                   (w["present"].boolean() ? string(text::weightPresent) : string(text::weightMissing)),
               w["present"].boolean() ? Tone::ok : Tone::muted);
    }
    c.text(filesKnown_ ? text::servicesFolder(files_["servicesDir"].string()) : text::pathsReading);
    c.heading(text::stepTensor);
    c.text(text::tensorBody);
    c.text(steps[0].detail);
    ButtonStyle open;
    open.look = Look::primary;
    if (c.button(hash("voice-tensorrt"), text::openNvidia, open)) {
      a.s.core->call("npu:openTensorRt", {}, [this](const Json& v, const string& error) {
        if (!error.empty())
          msg_ = error;
        else if (!v["ok"].boolean())
          msg_ = v["error"].string();
        a.u.again();
      });
    }
    if (c.button(hash("voice-zip"), text::chooseZip)) pickZip();
    string page = string(text::downloadPage) + ": https://developer.nvidia.com/tensorrt/download";
    if (!zip_.empty()) {
      const size_t cut = zip_.find_last_of("/\\");
      page += " · " + string(text::chosen) + ": " + zip_.substr(cut == string::npos ? 0 : cut + 1);
    }
    c.text(page, {.size = 12.5f});
    c.heading(text::stepSetup);
    c.text(steps[1].detail);
    c.text(text::setupBody);
    if (setupRunning_) c.progress(-1, text::setupButton);
    ButtonStyle run;
    run.look = Look::primary;
    run.disabled = run.busy = setupRunning_ || (zip_.empty() && !tensorRt);
    if (c.button(hash("voice-setup-run"), text::setupButton, run)) runSetup();
    if (c.button(hash("voice-setup-refresh"), text::refresh)) askFiles();
    if (!tensorRt && zip_.empty()) c.text(text::needZip, {.tone = Tone::warn});
    c.heading(text::stepDone);
    if (tensorRt && steps[1].done) {
      c.words(text::done, {.tone = Tone::ok, .weight = 600});
    } else {
      c.text(steps[2].detail);
    }
  });
  return f.bottom();
}

float VoicePage::services(Flow& f) {
  const int port = a.s.servicesPort();
  const bool running = a.s.services.running;
  f.heading(text::services);
  f.card(hash("voice-services"), [&](Flow& c) {
    if (!a.s.services.known) {
      c.text(text::checking);
    } else if (running) {
      const string npu =
          a.s.services.npuReady ? string(text::npuReady) : npuNot(a.s.services.npuError);
      c.text(text::running(number(port), npu));
    } else {
      c.text(stopped(a.s.services.error));
    }
    ButtonStyle start;
    start.look = Look::primary;
    start.disabled = running;
    if (c.button(hash("voice-services-start"), text::start, start)) a.s.startServices();
    ButtonStyle stop;
    stop.disabled = !running;
    if (c.button(hash("voice-services-stop"), text::stop, stop)) runScript("Stop-AI-Services.ps1");
    if (c.button(hash("voice-services-refresh"), text::refresh)) {
      askFiles();
      askVoices();
    }
    c.text(string(text::signIn));
    ButtonStyle startup;
    startup.disabled = !startupKnown_;
    if (c.button(hash("voice-startup"), startupOn_ ? text::signOn : text::signOff, startup)) toggleStartup();
    c.text(text::signNote, {.size = 12.5f});
  });
  return f.bottom();
}

float VoicePage::draw(float x, float y, float w) {
  a.header(y, x, w, talk::eyebrow, talk::title, talk::desc);
  Flow f(a.u, x, y, w);
  f.middle = true;
  assistant(f);
  f.gap(12);
  f.middle = false;
  f.text(text::lead);
  f.text(text::local(number(a.s.servicesPort())));
  for (auto& [label, value] : kHeadlines) f.chip(string(label) + ": " + value);
  if (!msg_.empty()) f.notice(Tone::warn, Icon::info, msg_);
  setup(f);
  services(f);
  return f.bottom();
}

}  // namespace

std::unique_ptr<Page> makeVoice(App& a) { return std::make_unique<VoicePage>(a); }

}  // namespace app
