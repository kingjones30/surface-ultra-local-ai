// The app's side of su_engine.h: picks the engine, and gives the screens C++ types.
#pragma once
#include <functional>
#include <memory>
#include <string>
#include <vector>
#include "json.h"
#include "su_engine.h"
struct EngineModel {
  std::string id, state, error;
  bool images = false;
  int context = 0;
};

struct EngineStats {
  double per_second = -1, requests = -1;
  std::string last_used;
};  // -1: not known

struct EngineState {
  bool running = false;
  int slots = 0;
  std::vector<EngineModel> models;
};

struct EngineInfo {
  std::string name, version;
  bool prompt_cache = false, images = false, tools = false, thinking = false, in_process = false;
};

struct EngineResult {
  su_status status = SU_FAILED;
  std::string error;
  explicit operator bool() const { return status == SU_OK; }
};

class Engine {
 public:
  using Events = std::function<bool(su_event, std::string_view)>;  // false cancels
  using Log = std::function<void(std::string_view)>;
  // dll empty: the built-in llama.cpp driver. Otherwise the full path of an engine DLL.
  static std::unique_ptr<Engine> open(const std::wstring& dll, const Json& config, Log log,
      std::string& error);
  // The driver of an engine that is built in or already loaded.
  static std::unique_ptr<Engine> with(const su_engine_api & api, const Json& config, Log log,
      std::string& error);
  ~Engine();
  EngineInfo describe();
  bool state(EngineState& out);
  // false: this engine keeps none, or not for this model
  bool stats(const std::string& id, EngineStats& out);
  EngineResult start(const Events& on = {});
  EngineResult stop();
  EngineResult load(const Json& model, const Events& on = {});
  EngineResult unload(const std::string& id);
  EngineResult chat(const Json& request, const Events& on, su_chat_result & result);
 private:
  EngineResult done(su_status s);
  const su_engine_api* api_ = nullptr;
  su_engine* e_ = nullptr;
  Log log_;
};
