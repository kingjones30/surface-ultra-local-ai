#include "engine_care.h"

#include "assets.h"
#include "logic.h"

using std::string;

namespace app {

namespace text = copy::engine;

void EngineCare::refresh() {
  core_.call("engine:status", {}, [this](const Json& v, const string& why) {
    if (!why.empty()) return;  // the last known state stays
    known = true;
    present = v["present"].boolean();
    byApp = v["installedByApp"].boolean(true);
    dir = v["engineDir"].string();
    recommended = v["recommendedDir"].string();
    tag = v["installedTag"].string();
    newer = v["update"].is(Json::Object);
    newerTag = v["update"]["tag"].string();
    changed_();
  });
}

void EngineCare::run(const char* call, core::Args args, std::function<void(const Json&)> done) {
  if (installing) return;
  installing = true;
  step = text::starting;
  percent = -1;
  said.clear();
  error.clear();
  core_.call(call, std::move(args), [this, done](const Json& v, const string& why) {
    installing = false;
    done(why.empty() ? v : Json::object({{"ok", false}, {"error", why}}));
    refresh();
    changed_();
  });
  changed_();
}

static string failed(const Json& v) {
  const string why = v["error"].string();
  if (why == "not-published") return text::unpublished;
  return why.empty() ? string(text::downloadFailed) : text::downloadFailedWhy(why);
}

void EngineCare::download() {
  run("engine:download", {}, [this](const Json& v) { v["ok"].boolean() ? said = text::downloaded : error = failed(v);
      });
}
void EngineCare::useRecommended() {
  run("engine:use-recommended", {}, [this](const Json& v) {
    if (v["ok"].boolean()) {
      said = text::using_(recommended);
    } else {
      error = failed(v);
    }
  });
}
void EngineCare::useFolder(const string& folder) {
  run("engine:use-folder", {folder}, [this](const Json& v) {
    if (v["ok"].boolean()) {
      said = text::using_(v["engineDir"].string());
    } else {
      error = v["error"].string(text::noFolder);
    }
  });
}
void EngineCare::update() {
  run("engine:update", {}, [this](const Json& v) {
    const string why = v["error"].string(), to = v["tag"].string();
    const string named = string("Engine updated") + (to.empty() ? "" : " to " + to);
    if (!v["ok"].boolean()) {
      error = why == "not-published" ? string(text::unpublished) : why.empty() ? string(text::updateFailed)
          : text::updateFailedWhy(why);
    } else if (v["current"].boolean()) { said = text::current; } else if (v["restartFailed"].boolean()) {
      said = named + ", but it did not start again. Start it from the Dashboard; Logs says why.";
    } else {
      said = named + (v["routerRestarted"].boolean() ? " and started again." : ".");
    }
  });
}

void EngineCare::progress(const Json& p) {
  const string phase = p["phase"].string();
  percent = -1;
  if (phase == "done" || phase == "failed") {
    step.clear();
  } else if (phase == "download") {
    installing = true;
    percent = p["percent"].number(-1);
    const double all = p["totalMB"].number(0);
    const string size = all > 0 ? " of " + std::to_string(static_cast<int>(all)) + " MB" : "";
    step = percent < 0 ? string(text::downloadingUnknown) : "Downloading the AI engine" + size;
  } else {
    step = phase == "check" ? text::checking : phase == "unpack" ? text::unpacking : text::switching;
  }
  changed_();
}

}  // namespace app
