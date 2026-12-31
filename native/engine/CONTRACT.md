# Engine contract, version 1

Super Ultra talks to its AI engine only through [su_engine.h](su_engine.h). Any engine that follows this page can take
the place of llama.cpp, without changes to the screens.

| Piece | What it is |
|---|---|
| `su_engine.h` | The interface: 12 functions and one export, in plain C |
| `llama_router.cpp` | The first engine behind it: a running llama.cpp router, a program of its own. The core starts and stops it with checked scripts (`core/router.cpp`), so this driver starts nothing |
| `engine.h` | What the screens use; opens a built-in driver or an engine DLL |
| `engine_check.exe` | Tests every rule below on a real engine with a real model |

## Two ways to fit in

- **In the app's process.** A DLL that exports `su_engine_get()`. No web server and no copying of tokens between
  programs. If the engine crashes, the window goes with it.
- **In its own process.** A small driver passes requests on, as `llama_router.cpp` does. A
  crash ends only the engine, and other programs (GitHub Copilot, Hermes) can use the same loaded model.

Both look the same to the app. An engine can start with one and move to the other later.

## Rules

1. **Prompt caching is required.** The second turn of a conversation reuses the first. `cached_tokens` reports how much.
   The check asks for at least 80% of the first turn's prompt.
2. **Every wait can be cancelled.** While `start`, `load` or `chat` works, it calls the callback at least every 500 ms.
   When the callback returns non-zero, the call ends within a second with `SU_CANCELLED`, and the engine still answers
   the next request.
3. **`state()` is always quick.** It answers within a second from any thread, also while a model loads or writes.
4. **Text is whole.** Every piece is valid UTF-8 by itself. An emoji is never split between two pieces.
5. **`load()` gets everything it needs**: the model's id, the full path of each file, and its settings. An engine may
   ignore the paths when it keeps its own list, as the llama.cpp router does.
6. **`chat()` loads the model** when it is not loaded yet.
7. **Tool calls arrive whole**, once each, with their arguments as JSON text.
8. **Calling twice is fine.** Starting a running engine, stopping a stopped one, loading a loaded model and unloading an
   unloaded one all return `SU_OK`.
9. **Errors are for people.** `last_error()` gives one plain sentence, without secrets. A model in the state `failed`
   can say why in `error`.
10. **Nothing leaves the PC.** An engine that listens on the network listens on 127.0.0.1 only.
11. **Unknown fields are ignored**, in both directions, so either side can add some. A function that changes means a new
    `SU_ENGINE_ABI`; the app refuses an engine that it does not understand.
12. **`stats()` is optional.** It gives a loaded model's speed, number of requests and last use, for the Dashboard. It never
    loads a model, and leaves out what the engine does not know. An engine built before it existed still works.
13. **`describe()` works while the engine is stopped**, so its version can always be shown.

Messages and tools have the OpenAI chat shape. Images are `data:` addresses inside `image_url`. `thinking` is `off`, `on`
or a level's name.

## Checking an engine

```powershell
engine_check.exe --dll my_engine.dll --config config.json --describe-model model.json --image red.png --lifecycle
```

`config.json` is what the app passes to `create()`, and `model.json` what it passes to `load()`. The picture has to be
plain red. Leave out `--lifecycle` for an engine that others are using: it starts, unloads and stops it.

Results for the llama.cpp driver (engine b12974, Gemma 4 E4B fast, 27 December 2026):

| Run | Passed |
|---|---|
| Built in, on a router that was already running | 28 of 28 |
| As a DLL, with start, load, unload and stop | 35 of 35 |

## Not decided yet

These depend on the new engine. Nothing in the app assumes an answer.

1. Its language, and so whether it starts as a DLL or as its own process.
2. Its model files: GGUF, safetensors or its own format. Recipes name GGUF files today.
3. Whether GitHub Copilot and Hermes should use it. They need a local web address in the OpenAI shape, so an engine
   inside the app would also need a small server.
4. How many models it holds at once, and who decides what is unloaded. Today the router has a fixed number of places.
5. Whether it can work out memory use before loading (`fit`). Without it, the app uses the recipes' measured numbers.
6. How it is installed and updated. The llama.cpp engine is a checked download into its own folder.
