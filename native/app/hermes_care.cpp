#include "hermes_care.h"

#include "assets.h"
#include "hermes_rules.h"

using std::string;

namespace app {

void HermesCare::run(const std::vector<string>& args, bool& flag, Done done) {
  flag = true;
  Json list = Json::array();
  for (const string& a : args) list.push(a);
  core_.call("script:run", {"Add-Hermes-Provider.ps1", list}, [this, &flag, done](const Json& code, const string& error)
  {
    flag = false;
    if (done) done(!error.empty() ? error : code.integer(1) != 0 ? copy::hermes::publishFailed : string());
    changed_();
  });
  changed_();
}

void HermesCare::publish(const string& defaultModel, Done done) {
  if (busy()) return;
  const string target = now_;
  run(hermes_rules::hermesPublishArgs(defaultModel, !defaultModel.empty()), publishing,
      [this, target, done](const string& error) {
    if (error.empty()) published = target;
    if (done) done(error);
  });
}

void HermesCare::remove(Done done) {
  if (busy()) return;
  run({"-Remove"}, removing, [this, done](const string& error) {
    if (error.empty()) published.reset();
    if (done) done(error);
  });
}

// A list that Hermes refused is not tried again until the models change once more.
void HermesCare::downloaded(const std::vector<string>& ids) {
  now_ = hermes_rules::downloadedKey(ids);
  if (busy() || now_ == failed_) return;
  if (!hermes_rules::hermesNeedsRepublish(keep, published.value_or(string()), published.has_value(), now_)) return;
  publish({}, [this, target = now_](const string& error) { failed_ = error.empty() ? string() : target; });
}

}  // namespace app
