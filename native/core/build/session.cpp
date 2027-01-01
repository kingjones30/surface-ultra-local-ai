#include "build/session.h"

#include "build/events.h"
#include "logic.h"

using std::string;

namespace core {
namespace deploy {

namespace {

constexpr size_t kMostLines = 400, kMostLine = 600;
constexpr long long kMostFile = 32 << 20;
constexpr char kKey[] = "build";
constexpr char kClosed[] =
    "Super Ultra was closed while this build was running. What it had downloaded is kept: start the build again to go on.";

// Windows' own words when Smart App Control stops a program.
bool blockedByWindows(const string& line) {
  const string low = app::lower(line);
  return low.find("application control policy has blocked this file") != string::npos ||
         low.find("0xc0e90002") != string::npos || low.find("3236495362") != string::npos;
}

}  // namespace

Session::Session(Core& core) : core_(core), file_(os::join(core.places.data, L"build-session.json")) {
  string text;
  Json kept;
  if (!os::readFile(file_, text, kMostFile) || !Json::parse(text, kept) || !kept["started"].boolean()) return;
  started_ = true;
  by_ = kept["by"].string();
  dryRun_ = kept["dryRun"].boolean();
  blocked_ = kept["smartAppControl"].boolean();
  error_ = kept["error"].string();
  if (kept["running"].boolean()) error_ = kClosed;
  else ended_ = true;
  passed_ = kept["exitCode"].number(1) == 0;
  if (kept["stopped"].boolean()) cancel_.now();
  for (const Json& one : kept["events"].items())
    if (const Json event = parseBuildEvent(one)) events_.push_back(event);
  for (const Json& line : kept["log"].items())
    if (line.is(Json::String) && log_.size() < kMostLines) log_.push_back(line.string());
}

Json Session::json() const {
  Json events = Json::array(), log = Json::array();
  for (const Json& event : events_) events.push(event);
  for (const string& line : log_) log.push(line);
  return Json::object({{"running", running_}, {"started", started_}, {"by", by_}, {"dryRun", dryRun_},
                       {"stopped", started_ && cancel_.wanted()}, {"exitCode", ended_ ? Json(passed_ ? 0 : 1) : Json()},
                       {"error", error_.empty() ? Json() : Json(error_)}, {"smartAppControl", blocked_},
                       {"events", events}, {"log", log}, {"seq", static_cast<double>(seq_)}});
}

Json Session::snapshot() const {
  std::lock_guard lock(m_);
  return json();
}

bool Session::running() const {
  std::lock_guard lock(m_);
  return running_;
}

os::Cancel Session::cancel() const {
  std::lock_guard lock(m_);
  return cancel_;
}

// The page asks for a new picture when one of these comes, so a message only says that there is something new.
void Session::publish(Json payload) {
  {
    std::lock_guard lock(m_);
    payload.set("seq", static_cast<double>(++seq_));
  }
  core_.push("build-stream", std::move(payload));
}

void Session::keep(bool wait) const {
  std::lock_guard one(writing_);
  const string text = snapshot().dump();
  wait ? os::writeFile(file_, text) : os::writeCopy(file_, text);
}

bool Session::begin(const string& by, bool dryRun) {
  {
    std::lock_guard lock(m_);
    const os::Cancel fresh;
    if (running_ || !core_.tracked.begin(kKey, fresh)) return false;
    cancel_ = fresh;
    running_ = started_ = true;
    by_ = by;
    dryRun_ = dryRun;
    blocked_ = passed_ = ended_ = false;
    error_.clear();
    events_.clear();
    log_.clear();
  }
  keep(false);
  return true;
}

void Session::event(const Json& event) {
  const bool progress = event["type"].string() == "progress";
  {
    // Progress comes several times a second for hours: only the newest of each kind matters.
    std::lock_guard lock(m_);
    const auto same = [&](const Json& old) {
      return old["type"].string() == "progress" && old["progress"]["scope"].string() == event["progress"]["scope"].string();
    };
    if (progress && !events_.empty() && same(events_.back())) events_.back() = event;
    else events_.push_back(event);
  }
  if (!progress) keep(false);
  publish(Json::object({{"kind", "event"}}));
}

void Session::log(const string& raw) {
  const string line = clip(app::redact(raw), kMostLine);
  {
    std::lock_guard lock(m_);
    blocked_ = blocked_ || blockedByWindows(raw);
    log_.push_back(line);
    if (log_.size() > kMostLines) log_.pop_front();
  }
  core_.log(line);
  publish(Json::object({{"kind", "log"}}));
}

void Session::end(bool pass, const string& summary) {
  {
    std::lock_guard lock(m_);
    running_ = false;
    ended_ = true;
    passed_ = pass && !cancel_.wanted();
    if (!pass && !cancel_.wanted()) error_ = summary;
  }
  keep(true);
  core_.tracked.end(kKey);
  publish(Json::object({{"kind", "exit"}}));
}

void Session::stop() const {
  std::lock_guard lock(m_);
  if (running_) cancel_.now();
}

bool Session::reset() {
  {
    std::lock_guard lock(m_);
    if (running_) return false;
    started_ = dryRun_ = blocked_ = passed_ = ended_ = false;
    cancel_ = os::Cancel();
    error_.clear();
    events_.clear();
    log_.clear();
  }
  os::removeFile(file_);
  return true;
}

}  // namespace deploy
}  // namespace core
