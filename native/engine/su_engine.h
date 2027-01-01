/* Super Ultra engine interface, version 1.
 *
 * The app talks to an engine through this header and nothing else. An engine is a DLL that exports su_engine_get(),
 * or a driver built into the app that speaks to a separate process (llama_router.cpp). CONTRACT.md explains every rule,
 * and engine_check.exe tests them on a real engine.
 *
 * Plain C, so an engine can be written in any language. Text is UTF-8. Structured data is JSON text. */
#ifndef SU_ENGINE_H
#define SU_ENGINE_H
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif

#define SU_ENGINE_ABI 1u

typedef enum su_status {
  SU_OK = 0,
  SU_NOT_RUNNING = 1,   /* start() first */
  SU_NOT_FOUND = 2,     /* no such model */
  SU_BUSY = 3,          /* try again later */
  SU_NO_MEMORY = 4,     /* the model or the context does not fit */
  SU_UNSUPPORTED = 5,   /* the model or this engine cannot do that */
  SU_BAD_REQUEST = 6,   /* the caller's JSON is wrong */
  SU_CANCELLED = 7,     /* the caller's callback asked to stop */
  SU_TIMEOUT = 8,
  SU_FAILED = 9         /* anything else: last_error() says what */
} su_status;

typedef struct su_engine su_engine;

/* Receives one whole piece of UTF-8 text. The text is only valid during the call. */
typedef void (*su_sink)(void* user, const char* text, size_t length);

typedef enum su_event {
  SU_EVENT_TEXT = 1,       /* a piece of the answer */
  SU_EVENT_THINKING = 2,   /* a piece of the reasoning before the answer */
  SU_EVENT_TOOL_CALL = 3,  /* one complete call: {"id","name","arguments":"<json text>"} */
  SU_EVENT_PROGRESS = 4    /* {"stage":"load"|"prompt"|"write"|"wait","done":n,"total":n,"per_second":x}; numbers only
                            * when known. "write", a few times a second, is the live speed: tokens written, and per second */
} su_event;

/* Called on the thread that made the call. Return 0 to go on, anything else to cancel. An engine calls it at least
 * every 500 ms while it works (SU_EVENT_PROGRESS when there is nothing else to say), so that cancelling is always
 * quick. */
typedef int (*su_events)(void* user, su_event kind, const char* text, size_t length);

/* What one chat() did. -1 means the engine does not know. */
typedef struct su_chat_result {
  uint32_t size;             /* the caller sets sizeof(su_chat_result) */
  int32_t prompt_tokens;     /* the whole prompt, reused part included */
  int32_t cached_tokens;     /* the part of it reused from an earlier turn */
  int32_t generated_tokens;
  int32_t draft_tokens;      /* speculative decoding: drafted, and accepted */
  int32_t draft_accepted;
  double prompt_ms;          /* time spent on the part that was not reused */
  double generate_ms;
  char finish[16];           /* "stop", "length", "tool_calls" */
} su_chat_result;

typedef struct su_engine_api {
  uint32_t size;             /* sizeof(su_engine_api) of the engine's build */
  uint32_t abi;              /* SU_ENGINE_ABI */

  /* config: {"models_dir","engine_dir","data_dir","port",...}. log may be called from any thread until destroy(). */
  su_status (*create)(const char* config, su_sink log, void* log_user, su_engine** out);
  void (*destroy)(su_engine* e);

  /* Also answers while the engine is stopped. version is for people; a "build <number>" in it is compared with the lowest
   * build that a setting needs.
   * {"name","version","capabilities":{"prompt_cache":true,"images":b,"tools":b,"thinking":b,"in_process":b}} */
  su_status (*describe)(su_engine* e, su_sink out, void* user);

  /* Get ready to serve, and stop. Both may take a while and return when done. Calling one twice is not an error. */
  su_status (*start)(su_engine* e, su_events events, void* user);
  su_status (*stop)(su_engine* e);

  /* {"running":b,"slots":n,"models":[{"id","state":"unloaded"|"loading"|"loaded"|"failed","images":b,"context":n,"error"}]}
   * "error", only for "failed": one sentence about why, when the engine knows.
   * Quick (under a second), and allowed at any moment from any thread, also while load() or chat() runs. */
  su_status (*state)(su_engine* e, su_sink out, void* user);

  /* model: {"id","files":[{"role":"model"|"mmproj"|"draft","path":"C:\\..."}],"settings":{...}}. Returns when loaded. */
  su_status (*load)(su_engine* e, const char* model, su_events events, void* user);
  su_status (*unload)(su_engine* e, const char* id);

  /* request: {"model","messages":[...],"tools":[...],"temperature","top_p","seed","max_tokens","stop","thinking"}.
   * Messages and tools have the OpenAI chat shape. Loads the model when it is not loaded. */
  su_status (*chat)(su_engine* e, const char* request, su_events events, void* user, su_chat_result* result);

  /* {"need_gb":n,"context":n} for a load() model at its settings, without loading it. May be NULL: the app then uses the
   * numbers measured in the recipe. */
  su_status (*fit)(su_engine* e, const char* model, su_sink out, void* user);

  /* A sentence for the user about this thread's last failed call. Valid until this thread's next call. Never NULL. */
  const char* (*last_error)(su_engine* e);

  /* {"per_second":n,"requests":n,"last_used":"2026-12-27T08:30:00Z"} for a loaded model; a number that is not known is
   * left out. Must not load the model. The Dashboard asks every few seconds. May be NULL, and an engine built before
   * this line was added has a smaller size: the app then shows "not available". */
  su_status (*stats)(su_engine* e, const char* id, su_sink out, void* user);
} su_engine_api;

/* The one export. Returns NULL when the engine cannot offer that version. */
#ifdef SU_ENGINE_BUILD
__declspec(dllexport)
#endif
const su_engine_api* su_engine_get(uint32_t abi);
typedef const su_engine_api* (*su_engine_get_fn)(uint32_t abi);

#ifdef __cplusplus
}
#endif
#endif
