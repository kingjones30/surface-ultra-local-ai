# How model swapping works

The laptop's GPU holds one chat model at a time, so every local model in this repo is served by **one router** that swaps models on demand. You never start or stop a model server yourself: pick a model in GitHub Copilot's model picker (or in the Super Ultra app's chat), and the router unloads whatever is loaded, loads the model you picked, and answers. This page explains how that works, how to turn it on, what a swap costs, and how to control it by hand.

<p align="center"><img src="images/model-swapping.svg" alt="Apps send requests that name a model to one local router on 127.0.0.1:9930. The router keeps one model loaded on the GPU; when a request names a different model it stops the loaded model's server, starts the named one, and streams the reply." width="100%"></p>

## The short version

- **One router serves every recipe.** It is a single `llama-server` in router mode, listening on `http://127.0.0.1:9930/v1`, the only address Copilot and the app ever talk to.
- **The request picks the model.** Every OpenAI-style request carries a `model` id, such as `qwen3.6-35b-a3b-fast`. If that model is loaded, the router answers at once.
- **A different id triggers a swap.** The router stops the loaded model's server, which frees its GPU memory, starts the requested model, and then answers. Measured on this PC, a swap takes 8.4–114.1 s (median 29.5 s over 28 timed swaps; most take 20–40 s), and the first reply follows within about 2 s.
- **After the swap, full speed.** Later requests for the same model go straight to it, at the speeds in the [README](../README.md#what-runs-on-it).

## Turn it on

You need a recipe's files on disk, the router running, and (for Copilot) the model registered as a provider. The router starts with no model loaded, so it costs no GPU memory until the first request.

### With the Super Ultra app

1. **Models:** press **Download** on a recipe. Files are resumed if interrupted and checked against their SHA-256.
2. **Home:** under **Model router**, press **Start**. The card then reads "Running · no local model loaded yet". Turn on **Start with Windows** to have the router start at sign-in.
3. **Connect to Copilot:** press **Connect my models**. GitHub Copilot must be closed while this runs ("Close Copilot for me" asks it to close), and Copilot's database is backed up first.
4. **In GitHub Copilot:** open the model picker at the top of a new chat and pick your local model by name. To swap, pick a different one. That is all a swap takes.

You can also chat without Copilot: the app's **Chat** screen lists the router's models, and choosing one there swaps the same way. Chat starts the load as soon as you pick the model, so the swap runs while you type, and its status line shows how much of each prompt the router reused from its cache. While a model loads, the chat shows "The first reply waits while this model loads."

<p align="center"><img src="images/screens/copilot-swap.png" alt="GitHub Copilot chat: after an answer from Qwen3.6-35B-A3B fast, a note says the model changed to Ornith 1.5 35B fast while the next reply waits for the router." width="100%"></p>

A swap in the GitHub Copilot app: Qwen3.6-35B-A3B answered, then Ornith 1.5 35B fast was picked mid-chat. Copilot notes the change and the reply waits while the router loads Ornith (32 s here, then it read Copilot's prompt). The whole sequence is in the [54-second recording](videos/copilot-local-models.gif) ([MP4](videos/copilot-local-models.mp4)).

### Why the first reply in Copilot takes longer than the load

On top of the swap, the first request in a Copilot chat also reads Copilot's own system prompt and tool definitions, which are long. In the recording above, Qwen3.6 took 54 s to start answering: 29 s to load and the rest to read that prompt. Later turns with the same model reuse the prompt cache (in the two-turn cache check, turn 2 answered in 0.63 s), so they start far sooner.

### With PowerShell

From the repo root:

```powershell
.\scripts\Get-Model.ps1 -Recipe qwen3.6-35b-a3b-fast            # download the files (resumed, SHA-256 checked)
.\scripts\Get-Model.ps1 -Recipe ornith-1.5-35b-fast             # download as many recipes as you have disk for
.\scripts\Start-Local-Models.ps1                                # write the presets and start the router (no model loaded)
.\scripts\Add-Copilot-Provider.ps1 -Recipe qwen3.6-35b-a3b-fast # register each one in Copilot (close Copilot first)
.\scripts\Add-Copilot-Provider.ps1 -Recipe ornith-1.5-35b-fast
```

Then pick either model in Copilot; switching between them in the picker swaps them. `.\scripts\Install-Startup.ps1` starts the router at sign-in (`-Remove` undoes it).

> The router reads its presets when it starts. After downloading a new recipe, run `.\scripts\Stop-Local-Models.ps1` and then `.\scripts\Start-Local-Models.ps1` so the new model appears.

## What happens during a swap

1. **Presets.** `Start-Local-Models.ps1` writes `config\local-models.ini` with one section per recipe whose files are all on disk. It builds them from `recipes\catalog.json`, your own `config\custom-recipes.json` and `config\overrides.json`. Each section holds that recipe's full `llama-server` settings: model file, draft model, context size, KV cache type, sampling and reasoning on or off.
2. **The router.** It starts one `llama-server` with `--models-preset config\local-models.ini --models-max 1`. It has no model of its own: it lists the presets at `GET /models` (each `unloaded`, `loading`, `loaded` or `failed`) and passes `/v1/...` requests on to the model they name. Loading on request is on by default.
3. **A request for a model that is not loaded.** `--models-max 1` allows one loaded model, so the router first stops the loaded model's server, which frees its GPU memory. If that model is still streaming a reply, the router waits for the reply to finish first. It then starts a new `llama-server` for the requested preset, as its own process on a private loopback port, and waits until it is ready.
4. **The reply.** The router forwards the request to the new server and streams the reply back. Every later request for that model goes straight through.

**Why one model at a time:** the GPU on the 64 GB test PC can use about 55 GB (40 GiB dedicated plus 11.4 GiB shared; other PC sizes: [which-model-fits.md](which-model-fits.md)), and each recipe needs 4.3–41 GB with its full context (the Memory column in the [README](../README.md#what-runs-on-it)). Two of the larger models cannot fit together, and a model that does not fit would fail to load or crowd the other out.

## Model settings

Every downloaded model's card has a Settings section: thinking on/off (only where the
template can switch it), effort, thinking limit, temperature, top-p, top-k, min-p, repeat
penalty, and context size (only sizes that fit this PC). Each field starts at our
recommendation (the catalog preset, or the engine default) and can be reset. A change is
saved to `config/overrides.json`, the presets file is rewritten the normal way, and the
router reloads; a loaded model reloads with the new setting. If a build gate fails while
your settings differ from the recommendation, the gate says so (for example "your
settings differ: temp 1.4"). Registered Copilot providers keep the router's defaults; if
you change the context size, register the model again so Copilot's prompt cap follows it.

### Turning thinking off

Measured on engine 12974-3 on Jones 2, 2026-12-12: each model started with its
recipe's reasoning setting (or with `--reasoning on` for recipes whose preset is
off), asked "What is 17 times 3?" at temperature 0. Every model answered 51
correctly in every case except the Inkling budget-0 loop; turn-2 prompt cache
reuse was 96-99% on every model.

| Model (recipes) | Effort levels the template accepts | Thinking switch off | Budget 0 | Budget 64 |
|---|---|---|---|---|
| MiniCPM-V 4.7 (fast, thinking) | none | works | works | works |
| Ornith 1.5 35B (fast, 32gb, thinking), Ornith 1.5 9B (fast, thinking) | none | works | works | works |
| Qwen3.6 35B-A3B (fast, 32gb, thinking) | none | works | works | works (559 -> 179 chars) |
| Qwen4 35B-A3B (fast, thinking) | low, high, xhigh (minimal, medium, max rejected) | works (was HTTP 500 on the old engine) | works | works |
| Qwen3.8 27B (fast) | low, medium, xhigh (minimal, high, max rejected) | works | works | works |
| GLM 4.7 Flash (fast, thinking) | none | works | works | works |
| LFM2.5 24B-A2B (thinking) | none | ignored | works | works |
| Nemotron 3.5 Lightning (fast), Bolt 74B (fast) | none | works | ignored | Lightning works, Bolt ignored |
| Nemotron 3.5 Bolt E4B (fast) | never thinks | — | — | — |
| Muse Glimmer 30B (fast) | none, minimal, low, medium, high, xhigh, max | only shortens it (328 -> 110 chars) | ignored | ignored |
| Inkling 2 Mini (fast, lossless) | none, minimal, low, medium, high, max | only shortens it (146 -> 119 chars) | LOOPS: 1500 tokens, no answer | works (32 also works) |
| Gemma 4 26B-A4B, 31B, E2B (fast) | none | works | works | works |
| KAT-Coder v2.5 dev (fast, 32gb) | none | works | works | works |
| LFM3 1.7B, LFM3-VL 2B (fast) | none | works | works | works |

Where a model always thinks (Muse Glimmer 30B, Inkling 2 Mini), its card shows
Always on instead of a Thinking switch, and no zero thinking limit is offered
(a 0-token limit is ignored or, on Inkling, loops forever). Nemotron Lightning
and Bolt 74B likewise offer no zero limit: the card hides the "at once" choice
and refuses a custom limit below 32 tokens. The engine lane is fixing the
Inkling loop, the ignored budgets and the ignored switch for a later engine
revision; the list above describes the engine that ships now (revision 3).

## Measured swap times

Each swap below was timed on this PC with the router's own load endpoint: `POST /models/load` and then polling `GET /models` until the model read `loaded`. Each time includes unloading the model in the "Swapped from" column. "First reply" is a short request sent right after the swap.

| Preset | Swapped from | Swap time | First reply |
|---|---|---|---|
| `gemma-4-12b-fast` | `gemma-4-31b-fast` | 13.5 s | 0.44 s |
| `gemma-4-26b-a4b-fast` | `gemma-4-12b-fast` | 25.2 s | 0.53 s |
| `gemma-4-31b-fast` | `qwen3.8-27b-fast` | 31.8 s | 0.71 s |
| `gemma-4-e4b-fast` | `gemma-4-26b-a4b-fast` | 12.8 s | 0.38 s |
| `glm-4.7-flash-fast` | `gemma-4-e4b-fast` | 30.1 s | 0.27 s |
| `glm-4.7-flash-thinking` | `glm-4.7-flash-fast` | 36.8 s | 0.57 s |
| `inkling-2-mini-fast` | `glm-4.7-flash-thinking` | 25.0 s | 2.23 s |
| `inkling-2-mini-lossless` | `inkling-2-mini-fast` | 34.7 s | 1.88 s |
| `minicpm-v-4.7-fast` | `inkling-2-mini-lossless` | 39.6 s | 1.59 s |
| `minicpm-v-4.7-thinking` | `minicpm-v-4.7-fast` | 54.0 s | 1.25 s |
| `muse-glimmer-30b-fast` | `minicpm-v-4.7-thinking` | 45.9 s | 1.04 s |
| `nemotron-3.5-lightning-fast` | `muse-glimmer-30b-fast` | 21.4 s | 0.85 s |
| `ornith-1.5-35b-fast` | `nemotron-3.5-lightning-fast` | 30.2 s | 1.55 s |
| `ornith-1.5-35b-thinking` | `ornith-1.5-35b-fast` | 31.2 s | 0.96 s |
| `ornith-1.5-9b-fast` | `ornith-1.5-35b-thinking` | 21.2 s | 0.61 s |
| `ornith-1.5-9b-thinking` | `ornith-1.5-9b-fast` | 22.6 s | 0.68 s |
| `qwen3.6-35b-a3b-fast` | `ornith-1.5-9b-thinking` | 27.7 s | 1.06 s |
| `qwen3.6-35b-a3b-thinking` | `qwen3.6-35b-a3b-fast` | 28.9 s | 1.21 s |
| `qwen3.8-27b-fast` | `qwen3.6-35b-a3b-thinking` | 27.1 s | 1.77 s |

Measured on 2026-12-02 with the pinned router build (b12613), one run per preset, so expect a few seconds either way.
The `qwen3.8-27b-fast` row is the old Q4_K_M file; the recipe now uses NVIDIA's NVFP4-QAD file (below).

Presets added later on 2026-12-02, timed the same way on the test PC's router (the pinned build plus the Dory patch,
see [building-llama-cpp.md](building-llama-cpp.md)):

| Preset | Swapped from | Swap time | First reply |
|---|---|---|---|
| `gemma-4-e2b-fast` | `gemma-4-e4b-fast` | 32.4 s | 0.56 s |
| `lfm3-1.7b-fast` | `gemma-4-e2b-fast` | 8.4 s | 0.44 s |
| `lfm3-vl-2b-fast` | `lfm3-1.7b-fast` | 9.9 s | 0.38 s |
| `nemotron-3.5-bolt-e4b-fast` | `lfm3-vl-2b-fast` | 31.6 s | 0.92 s |
| `dory-1.0-4b-thinking` | `nemotron-3.5-bolt-e4b-fast` | 14.1 s | 1.30 s |
| `lfm2.5-24b-a2b-thinking` | `dory-1.0-4b-thinking` | 26.9 s | 0.52 s |
| `kat-coder-v2.5-dev-fast` | `lfm2.5-24b-a2b-thinking` | 42.7 s | 1.81 s |
| `qwen3.8-27b-fast` (NVFP4-QAD) | `kat-coder-v2.5-dev-fast` | 68.4 s | 2.65 s |
| `nemotron-3.5-bolt-74b-fast` | `qwen3.8-27b-fast` | 114.1 s | 2.57 s |

In this run Gemma 4 E4B took 29.1 s from nothing loaded, against 12.8 s in the first table, so load times on this PC
vary with what Windows still has cached; one run per preset. Nemotron 3.5 Bolt 74B is the slowest to load on the router
(72-114 s in two runs).

What the numbers show:

- **Small models swap fastest.** Gemma 4 E4B and 12B took 12.8 and 13.5 s. Most of the 24–38 GB presets took 21–37 s. MiniCPM-V 4.7 and Muse Glimmer 30B were the slowest, at 40–54 s.
- **A twin is no quicker.** Switching between a `-fast` preset and its `-thinking` twin reloads the same file, because each preset is its own server: GLM-4.7-Flash took 30.1 s and then 36.8 s, Qwen3.6 27.7 s and then 28.9 s.
- **The first reply is quick once loaded.** A short reply right after each swap took 0.27–2.23 s.
- The 4 model ids with a `/` that the router also lists (for example `ggml-org/gemma-4-26B-A4B-it-GGUF:Q4_0`) are GGUF files it found in the Hugging Face cache. Asking for one loads it with default settings rather than a recipe, so they are not in the table.

## What a swap costs you

- **The wait.** The first reply after a switch waits for the load (the table above). Every reply after that runs at the recipe's normal speed.
- **The prompt cache.** The cache that makes agent turns fast lives in the model's own server, so a swap drops it. The first turn after switching back re-reads the whole conversation, at the recipe's prompt speed (about 900–3,200 tok/s here). From turn 2 the cache is warm again; `.\scripts\Test-Prompt-Cache.ps1 -Model <id>` checks it.
- **A reply that is still streaming finishes first.** Tested here: Gemma 4 31B was 6 s into a long streamed answer when a request for Gemma 4 E4B arrived. The router let the answer finish (all 1,002 chunks, normal stop at 49.8 s), then swapped, and E4B answered 14 s after that. The second request waits; nothing is cut off.
- **Two apps on two models.** If Copilot uses one local model and another app uses a different one, every request swaps the GPU back and forth. Point both at the same model, or use Copilot's own Flint for one of them (it runs inside Copilot, not the router). Or set the model one of them uses to Always on (below).

## Always on, on demand, iced

The app's **Dashboard** and its **tray icon** set a mode for each downloaded model:

| Mode | What the router does |
|---|---|
| **On demand** (the default) | Loads the model when a request names it, and replaces it when a request names another on-demand model. |
| **Always on** | Loads the model when the router starts and keeps it loaded. Requests for it never wait for a swap. |
| **Iced** | Leaves the model out: the router does not serve it and Copilot's model list does not show it. Thaw it to bring it back. |

Every always-on model gets a slot of its own, and the on-demand models share one more slot (`--models-max` = always-on
models + 1, or the number on the [Router page](#keep-several-models-ready)). Engine revision 4 never unloads an always-on model to make room, so the on-demand models only replace
each other ([the always-on patch](building-llama-cpp.md#the-always-on-patch)). Always on is offered only when the
always-on models and the largest on-demand model fit this PC's GPU memory together. Changing how many models are always
on restarts the router, so the models it had loaded load again. Changing a mode while the engine is stopped keeps it
stopped; the new mode applies when it starts.

Before a model loads, the Dashboard asks the voice and search services to unload their idle models when the model
needs more GPU memory than is free. The GPU and the NPU share one memory pool on these PCs, and those models load
again on their next request.

## Keep several models ready

A swap costs time because the new model has to load. If this PC has the memory, several models can stay loaded, and
changing between them costs nothing. Choose it on the app's **Router** page:

| Choice | What stays loaded |
|---|---|
| **One at a time** (the default) | One on-demand model, as described above. The safest choice, and the usual one for 16 and 32 GB. |
| **Super Ultra decides** | As many as fit, up to the number you set (2 to 8). |
| **I pick** | The models you set to **Always on**, and one more place for the others. |

> [!CAUTION]
> A model that waits does no work and does not slow the others, but it **keeps its memory** the whole time. If you leave too
> little free, Windows and other programs run short: the PC becomes slow, and programs can close without saving. Two models
> that answer at the same moment share the speed.

**How the memory is guarded.** Before a load, Super Ultra measures what is really free: Windows memory, what Windows can
still promise to programs (graphics memory counts against it on these PCs), and the graphics memory itself. The smallest
of the three counts. From it, the reserve for your other programs stays free: a sixth of the memory, 6 to 12 GB, or the
amount you set (at least 4 GB). If a model needs more than the rest, the one unused for longest is unloaded first, never
one that is answering. If it still does not fit, it is not loaded, and you get a text that says how much is missing. (One
model on its own may use part of the reserve, as with one at a time, but never the last 2 GB.) While
the models wait, the memory is checked every five seconds. When another program takes more than half of the reserve,
waiting models are unloaded, always-on ones last.

This works for the **Auto** model, for the app's Chat and Load button, and for apps that use `http://127.0.0.1:9932/v1`.
Models you pick by name in Copilot go straight to the router on port 9930. There the engine's own limit
(`--models-memory-margin`), the number of models and the check every five seconds apply.

The settings are in `config\ready-models.json`: `{ "mode": "auto", "most": 3, "leaveGB": null, "preload": true }`. With several models
ready, each keeps less Windows memory for earlier chats (`cache-ram`: 2 GB on PCs up to 32 GB, 4 GB up to 64 GB, else 8 GB).
The prompt cache itself stays on for every model.

**Measured** on the test PC (69 GB of the 128 GB belong to Windows), 31 December 2026, engine b12974, Gemma 4 E4B and
Gemma 4 12B at 32K context, their files already in Windows' file cache:

| | One at a time | Both kept ready |
|---|---|---|
| First word after changing to the other model (4 changes) | 3.8 to 4.2 s | 0.11 to 0.25 s |
| Memory that both keep while they wait | one model's | about 24 GB |
| Speed when one answers, E4B and 12B (mean of 3) | 113 and 59 tok/s | 113 and 58 tok/s: a waiting model costs memory, not speed |
| Speed when both answer at the same moment (mean of 2) | not possible | 39 and 31 tok/s |

Turn 2 of a chat with a 7,550-token first question still came from the prompt cache after the other model had answered in
between: 7,555 and 7,545 tokens reused, first word after 0.15 and 0.51 s. With room for only one of the two, both models were
asked at the same time, three times each: they took turns, all six answers came, and 28 GB or more stayed free (24 GB was
the reserve set for this test).

## Swap by hand

Most of the time you just pick a model. To preload one before a session, free the GPU, or script it:

| Task | PowerShell | In the app |
|---|---|---|
| Preload a model (waits up to 5 minutes, prints the load time) | `.\scripts\Start-Local-Models.ps1 -Model gemma-4-31b-fast` | Pick it in **Chat** and send a message |
| See what is loaded | `Invoke-RestMethod http://127.0.0.1:9930/models` | **Home** shows "Running · loaded: …"; **Monitor** shows GPU memory |
| Unload the model, keep the router running | `.\scripts\Stop-Local-Models.ps1 -Model gemma-4-31b-fast` | — |
| Stop the router and its model | `.\scripts\Stop-Local-Models.ps1` | **Home**, **Stop** |

The same endpoints work from any HTTP client on this PC:

```powershell
# What the router has, and the state of each model (unloaded / loading / loaded / failed)
(Invoke-RestMethod http://127.0.0.1:9930/models).data | Select-Object id, @{ n = 'state'; e = { $_.status.value } }

# Load one model (the router unloads the current one first), then unload it
Invoke-RestMethod http://127.0.0.1:9930/models/load   -Method Post -ContentType 'application/json' -Body '{"model":"gemma-4-31b-fast"}'
Invoke-RestMethod http://127.0.0.1:9930/models/unload -Method Post -ContentType 'application/json' -Body '{"model":"gemma-4-31b-fast"}'
```

`Stop-Local-Models.ps1` stops only the router whose PID it saved, and only after checking that the process really is this repo's router with this repo's presets file. It never stops other `llama-server` processes.

## Safety

- **Loopback only.** The router listens on `127.0.0.1`, so other machines cannot reach it. Setting `ListenAddress` to `0.0.0.0` in `config\settings.json` prints a warning first, because anyone on the network could then load models.
- **No browser access.** `--cors-origins localhost` stops web pages open in a browser from calling the router. Desktop apps call it directly, which CORS does not affect.
- **No conversation listing.** `--no-slots` turns off `/slots`, which would show the text of the conversation in each slot.

## When a swap goes wrong

| Symptom | Cause | Fix |
|---|---|---|
| Copilot: "Could not connect to local model provider" | The router is not running | Start it (**Home**, **Start**, or `Start-Local-Models.ps1`), or turn on start at sign-in |
| A model shows `failed` | Usually another `llama-server` (started by hand or by another tool) holding the GPU memory the model needs | The reason is in `logs\local-models.log`. Stop the other server yourself (`Start-Local-Models.ps1` lists their PIDs when it starts) and pick the model again |
| A downloaded model is missing from the picker | The router was started before the files finished, or the model was never registered in Copilot | Restart the router, then run `Add-Copilot-Provider.ps1 -Recipe <id>` (or **Connect my models**) |
| Every first reply is slow | Two apps are using two different local models | Use the same model in both |

See also: [copilot.md](copilot.md) for exactly what the Copilot setup writes and how to undo it, and [troubleshooting.md](troubleshooting.md) for install and download problems.
