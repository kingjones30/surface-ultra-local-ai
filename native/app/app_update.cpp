#include "app_update.h"

#include "assets.h"

using std::string;

namespace app {

string AppUpdate::comingText() const {
  const string version = state_["availableVersion"].string();
  const string what = version.empty() ? "Downloading an update" : "Downloading version " + version;
  return percent() < 0 ? what + "…" : what + ": " + std::to_string(static_cast<int>(percent())) + "%";
}

string AppUpdate::readyText() const {
  const string version = state_["availableVersion"].string();
  return (version.empty() ? "An update" : "Version " + version) +
         " is ready. Restart to install it now, or it installs when you close the app.";
}

string AppUpdate::readyNote() const {
  const string version = state_["availableVersion"].string();
  return (version.empty() ? "A new version" : "Version " + version) +
         " is downloaded. Restart now to update, or it installs when you close the app.";
}

string AppUpdate::signedText() const {
  if (!state_["signed"].is(Json::Bool)) return {};
  return isSigned() ? copy::settings::signed_(state_["publisherName"].string()) : string(copy::settings::unsigned_);
}

void AppUpdate::run(const char* call, core::Args args, bool& busy, std::function<void(const Json&)> done) {
  if (checking || restarting) return;
  busy = true;
  problem.clear();
  core_.call(call, std::move(args), [this, &busy, done = std::move(done)](const Json& v, const string& why) {
    busy = false;
    problem = why;
    if (why.empty()) done(v);
    changed_();
  });
  changed_();
}

void AppUpdate::refresh() {
  core_.call("updates:get", {}, [this](const Json& v, const string& why) {
    if (why.empty()) state_ = v;
    changed_();
  });
}

void AppUpdate::check() {
  run("updates:check", {}, checking, [this](const Json& v) { state_ = v["state"]; });
}

void AppUpdate::setChannel(const string& channel) {
  run("updates:setChannel", {channel}, checking, [this](const Json& v) { state_ = v; });
}

void AppUpdate::restart() {
  run("updates:install", {}, restarting, [this](const Json& v) {
    restarting = v["ok"].boolean();  // the installer runs and the app is about to close
    problem = v["error"].string();
  });
}

}  // namespace app
