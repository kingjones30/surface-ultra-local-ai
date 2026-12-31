#include "engine.h"
#include <windows.h>
#include <cstddef>
#include "llama_router.h"
namespace {
int relay(void* user, su_event kind, const char* text, size_t n) {
  auto& f = *static_cast<const Engine::Events*>(user);
  return f && !f(kind, {text, n});
}

void keep(void* user, const char* text, size_t n) { static_cast<std::string*>(user)->assign(text, n); }
}  // namespace

std::unique_ptr<Engine> Engine::open(const std::wstring& dll, const Json& config, Log log, std::string& error) {
  const su_engine_api* api = nullptr;
  if (dll.empty()) api = llama_router_api();
  else {
    HMODULE m = LoadLibraryExW(dll.c_str(), nullptr,
        LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);  // stays loaded
    if (!m) {
      error = "The engine file could not be opened (Windows error " + std::to_string(GetLastError()) + ").";
      return nullptr;
    }
    auto get = reinterpret_cast<su_engine_get_fn>(GetProcAddress(m, "su_engine_get"));
    api = get ? get(SU_ENGINE_ABI) : nullptr;
    if (!api) {
      error = get ? "The engine needs a different version of Super Ultra."
          : "That file is not a Super Ultra engine.";
      return nullptr;
    }
  }
  return with(*api, config, std::move(log), error);
}

std::unique_ptr<Engine> Engine::with(const su_engine_api & api, const Json& config, Log log,
    std::string& error) {
  const bool whole = api.create && api.destroy && api.describe && api.start && api.stop && api.state
      && api.load && api.unload && api.chat && api.last_error;
  if (api.abi != SU_ENGINE_ABI || api.size < offsetof(su_engine_api, stats) || !whole) {
    error = "The engine does not offer everything Super Ultra needs.";
    return nullptr;
  }
  std::unique_ptr<Engine> e(new Engine);
  e->api_ = &api;
  e->log_ = std::move(log);
  auto s = api.create(config.dump().c_str(), [](void* u, const char* t, size_t n) {
    auto& l = static_cast<Engine*>(u)->log_;
    if (l) l({t, n});
  }, e.get(), &e->e_);
  if (s != SU_OK || !e->e_) {
    error = api.last_error(nullptr);
    return nullptr;
  }
  return e;
}

Engine::~Engine() { if (e_) api_->destroy(e_); }
EngineResult Engine::done(su_status s) {
  EngineResult r{s, {}};
  if (s != SU_OK) {
    r.error = api_->last_error(e_);
    if (r.error.empty()) r.error = "The engine reported a problem without details.";
  }
  return r;
}

EngineInfo Engine::describe() {
  std::string t;
  Json j;
  EngineInfo i;
  if (api_->describe(e_, keep, &t) != SU_OK || !Json::parse(t, j)) return i;
  auto& c = j["capabilities"];
  return {j["name"].string(), j["version"].string(), c["prompt_cache"].boolean(), c["images"].boolean(),
      c["tools"].boolean(), c["thinking"].boolean(), c["in_process"].boolean()};
}

bool Engine::state(EngineState& out) {
  std::string t;
  Json j;
  if (api_->state(e_, keep, &t) != SU_OK || !Json::parse(t, j)) return false;
  out = {j["running"].boolean(), j["slots"].integer(), {}};
  for (auto& m : j["models"].items())
    out.models.push_back({m["id"].string(), m["state"].string(), m["error"].string(), m["images"].boolean(),
        m["context"].integer()});
  return true;
}

bool Engine::stats(const std::string& id, EngineStats& out) {
  std::string t;
  Json j;
  if (api_->size < sizeof (su_engine_api) || !api_->stats || api_->stats(e_, id.c_str(), keep, &t) != SU_OK
      || !Json::parse(t, j))
    return false;
  out = {j["per_second"].number(-1), j["requests"].number(-1), j["last_used"].string()};
  return true;
}

EngineResult Engine::start(const Events& on) {
  return done(api_->start(e_, relay, const_cast<Events*>(&on)));
}

EngineResult Engine::stop() { return done(api_->stop(e_)); }
EngineResult Engine::load(const Json& model, const Events& on) {
  return done(api_->load(e_, model.dump().c_str(), relay, const_cast<Events*>(&on)));
}

EngineResult Engine::unload(const std::string& id) { return done(api_->unload(e_, id.c_str())); }
EngineResult Engine::chat(const Json& request, const Events& on, su_chat_result & result) {
  result.size = sizeof result;
  return done(api_->chat(e_, request.dump().c_str(), relay, const_cast<Events*>(&on), &result));
}
