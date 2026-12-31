// Check this PC: what the app reads about the computer. A value that cannot be read shows as —, never as a guess.
#include "app.h"
#include "flow.h"

using std::string;

namespace app {
namespace {

namespace text = copy::check;
using ui::Flow;
using ui::Tone;

class CheckPage : public Page {
 public:
  using Page::Page;
  void open() override;
  float draw(float x, float y, float w) override;

 private:
  struct Row {
    const char* name;
    string value;  // empty: not known
  };
  std::vector<Row> rows() const;

  Json info_;
  bool asking_ = false;
  string problem_;
};

void CheckPage::open() {
  if (asking_) return;
  asking_ = true;
  problem_.clear();
  a.s.core->call("system", {}, [this](const Json& v, const string& error) {
    asking_ = false;
    problem_ = error;
    if (error.empty()) {
      info_ = v;
      a.s.pcChecked = true;
      a.s.saveState();
    }
    a.u.again();
  });
}

std::vector<CheckPage::Row> CheckPage::rows() const {
  const auto gb = [&](const char* key) { return info_[key].is(Json::Number) ? info_[key].dump() : string(); };
  const bool arm = info_["arch"].string() == "arm64" || info_["osArch"].string() == "arm64";
  const string all = gb("totalMemGB"), free = gb("freeMemGB"), disk = gb("freeDiskGB");
  return {
      {text::arm, arm ? text::yes : ""},
      {text::gpu, info_["gpuName"].string()},
      {text::driver, info_["driver"].string()},
      {text::memory, all.empty() ? "" : text::memoryValue(all, free)},
      {text::disk, disk.empty() ? "" : text::diskValue(disk)},
  };
}

float CheckPage::draw(float x, float y, float w) {
  a.header(y, x, w, text::eyebrow, text::title, text::desc);
  Flow f(a.u, x, y, w);
  if (!problem_.empty()) f.notice(Tone::warn, Icon::info, problem_);
  if (asking_ && !info_) f.progress(-1, text::title);
  for (const Row& r : rows()) {
    const bool known = !r.value.empty();
    f.entry(hash("check", r.name), known ? Icon::checkmark : Icon::search, known ? Tone::ok : Tone::muted, r.name,
            known ? r.value : text::unknown);
  }
  ButtonStyle next;
  next.look = Look::primary;
  next.after = Icon::arrow;
  ButtonStyle again;
  again.busy = again.disabled = asking_;
  switch (f.foot({{hash("check-again"), "Check again", again}, {hash("check-next"), text::continue_, next}})) {
    case 0: open(); break;
    case 1: a.go("essentials"); break;
  }
  return f.bottom();
}

}  // namespace

std::unique_ptr<Page> makeCheck(App& a) { return std::make_unique<CheckPage>(a); }

}  // namespace app
