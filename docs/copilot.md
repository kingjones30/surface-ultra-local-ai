# Wiring local models into the GitHub Copilot app

The GitHub Copilot app can chat with any OpenAI-compatible endpoint you give it. This repo points it at one local router, so every local model appears in Copilot's model picker and loads on demand. This page explains how that works, what the setup script changes, and how to undo it.

## The shape of it

Copilot knows about **custom model providers**: Settings › Model providers › Add provider › custom, Wire API `completions`, no API key, one provider per model. Each provider is just a base URL, a model id and two token limits. Every local provider in this repo uses the same base URL — the router:

```text
http://127.0.0.1:9930/v1
```

A request from Copilot names a model id (for example `minicpm-v-4.7-fast`). The router (one `llama-server` started by `Start-Local-Models.ps1` with `--models-preset config\local-models.ini --models-max 1`) loads that recipe, answers, and keeps it loaded until a different model is requested.

## Why one router

Copilot can connect to a custom provider, but it cannot start that provider's server. The obvious setup — one server per model, each on its own port — fails in practice for two reasons:

- Only one chat model fits in memory at a time (each needs 25–35 GB of the roughly 51.8 GB the GPU can use), so the other models' servers cannot stay running.
- Picking a model whose server was never started gives "Could not connect to local model provider", with no way for Copilot to fix it.

The router solves both: it is the only server, it loads whichever model a request names, and it unloads the previous one first (`--models-max 1`). Checked end to end: each model loaded on its first request in about 28 s, a request for one model while another was loaded swapped them automatically, and streaming worked throughout. The first reply after a switch starts about 28 s later; later replies run at the recipe's usual speed. [model-swapping.md](model-swapping.md) has the measured swap time of every recipe, what a swap does to replies in flight and to the prompt cache, and how to preload or unload a model by hand.

To let Super Ultra pick the model for each chat, add the **Auto** model: [auto-model.md](auto-model.md).

Two router details worth knowing:

- `--cors-origins localhost` stops web pages open in a browser from calling the router (it can load models). Copilot calls it from its own runtime, which CORS does not restrict.
- The router also lists GGUF models it finds in the Hugging Face cache; asking for one loads it with default settings.

## Add a provider: what the script writes

Close the GitHub Copilot app first — it keeps its database open and would overwrite the change. Then, per recipe:

```powershell
.\scripts\Add-Copilot-Provider.ps1 -Recipe minicpm-v-4.7-fast
```

The script refuses to run while Copilot is open, then calls `scripts\copilot_provider.py`, which:

1. **Backs up first.** It copies Copilot's database to a dated file next to it (`data.db.backup-YYYYMMDD-HHMMSS` in `%USERPROFILE%\.copilot\`) before changing anything.
2. **Writes one provider and one model.** In `%USERPROFILE%\.copilot\data.db` it inserts (or updates, matched by provider name) a row in `model_providers` with settings `{"baseUrl":"http://127.0.0.1:9930/v1","wireApi":"completions","authKind":"none"}` and one row in `provider_models`: the recipe id as both model id and wire model, the display name and title from `recipes\catalog.json`, the catalog's max prompt tokens, max output tokens 8192 (change with `-MaxOutput`), and the vision flag below.
3. **Prints what it did**, including the backup file name. Re-open Copilot and pick the model.

Run it once per recipe you want in the picker. `Get-Model.ps1 -List` shows the recipe ids.

**Undo.** Either remove the provider in Settings › Model providers, or restore the backup: close Copilot, copy the dated `data.db.backup-*` file over `data.db`, and re-open Copilot. Nothing else on the PC is changed by this script.

## Vision and tool calls

Vision is per recipe, taken from `recipes\catalog.json` and written as the provider's vision flag:

- **Vision on:** Muse Glimmer 30B fast, Inkling 2 Mini (fast and lossless), MiniCPM-V 4.7 (fast and thinking). Live checks read text from generated images correctly ("ORCA 7319", "HERON 6274").
- **Vision off:** Qwen3.8-27B fast and Nemotron 3.5 Lightning fast (text-only recipes).

Tool calls work through the router, streaming included. Measured live calls: Nemotron 3.5 Lightning returned `get_weather({"city":"Paris"})` at 123 tok/s, Muse Glimmer 30B made a tool call at 63.6 tok/s, Qwen3.8-27B at 42 tok/s, MiniCPM-V 4.7 streamed tool calls at 72–88 tok/s on prose, and Inkling 2 Mini made a correct `get_weather` call. Because tool calls work locally, the MCP servers and skills in [copilot-tools.md](copilot-tools.md) work with local models too.

## Prompt caching

Agent loops resend the same long context — system prompt, tool definitions, conversation history — on every turn. Without caching, each turn re-reads the whole prompt; with llama.cpp's prompt cache, turn 2 onwards only processes the new tokens. This is why some recipes trade prompt speed for generation speed (Nemotron's MTP draft costs about 20% of prompt speed but adds 28–33% to generation): once the prompt is cached, Copilot turns are dominated by generation.

Check it any time:

```powershell
.\scripts\Test-Prompt-Cache.ps1 -Model minicpm-v-4.7-fast
```

The script sends a fixed two-turn conversation and passes when turn 2 reuses at least 90% of turn 1's prompt tokens. Measured on MiniCPM-V 4.7 fast: turn 2 reused 2,216 of 2,239 prompt tokens and answered in 0.63 s (thinking preset: 2,173 of 2,206). Run this after changing a model, a build or a preset — a silent cache break is the most common cause of "Copilot got slow".

## Start the router at sign-in (optional)

```powershell
.\scripts\Install-Startup.ps1          # add the Startup-folder shortcut
.\scripts\Install-Startup.ps1 -Remove  # remove it again
```

This creates a hidden shortcut ("Super Ultra Model Router") that runs `Start-At-SignIn.ps1` at sign-in. The router starts with no model loaded, so sign-in costs no GPU memory; the first model loads on its first request, as usual.

The app hands scripts its engine folder, models folder and ports only while it runs, so `Install-Startup.ps1` saves them in `config\sign-in.json` and `Start-At-SignIn.ps1` sets them before it runs `Start-Local-Models.ps1`. It tries up to 4 times, 30 seconds apart, while drivers and disks finish starting. The last sign-in is in `logs\sign-in.log`, and its result (`logs\sign-in.json`) shows on **Home** under **Start with Windows**. The app rewrites the shortcut each time it starts and whenever the engine folder, models folder or router port changes. Shortcuts made by 1.0.4 and earlier ran `Start-Local-Models.ps1` without those values, looked for the engine in the wrong folder and never started the router; opening the app once fixes them.

Stop the router any time with `.\scripts\Stop-Local-Models.ps1`, which stops only the PID the starter saved (and checks it really is this router first). `Stop-Local-Models.ps1 -Model <id>` unloads one model and leaves the router running.

See also: [../README.md](../README.md) for the quick start, [troubleshooting.md](troubleshooting.md) if a provider will not connect.
