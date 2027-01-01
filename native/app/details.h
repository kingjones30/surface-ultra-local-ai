#pragma once
#include "app.h"
namespace app {
// One model's details, in a drawer over the Models page: numbers, Deploy, files, and its own settings.
class DetailsPanel {
 public:
  explicit DetailsPanel(App& a) : a(a) {}
  void open(const Recipe& r);
 private:
  App& a;
  std::string id_;
  enum {script, local, copilot}
  method_ = script;
  std::string builder_ = "auto", copilotModel_ = "auto";
  std::string problem_, starting_;
  bool toBuild_ = false, deploying_ = false;
  struct Draft {
    Field text;
    std::string was;
  };
  std::map<std::string, Draft> drafts_;
  std::string busy_, fieldError_, notice_;
  bool noticeOk_ = true, custom_ = false, trying_ = false;
  Json tried_, props_;  // what the engine says about the model, asked when the catalog does not know its thinking
  float draw(const Recipe& r, Rect at);
  float deploy(const Recipe& r, float x, float y, float w);
  float tune(const Recipe& r, float x, float y, float w);
  void start(const Recipe& r);
  void save(const Recipe& r, const std::string& key, Json value);
  void saveDraft(const Recipe& r, const std::string& key);
};

}  // namespace app
