# Using local models from Hermes Agent

[Hermes Agent](https://github.com/NousResearch/hermes-agent) (Nous Research's agent: desktop app plus the `hermes` command) can talk to any OpenAI-compatible endpoint as a *named provider*. Pointing one provider at the local router makes every recipe usable from Hermes, and each model loads on demand, the same way as in the [Copilot setup](copilot.md).

This page records the setup done by hand on a 128 GB RTX Spark PC on 2026-12-12 and lists what Super Ultra needs to build it in. Nothing in this repo writes Hermes's config yet.

## The shape of it

One provider, one base URL, the router:

```text
http://127.0.0.1:9930/v1
```

Hermes keeps its settings in `config.yaml` in its home folder. On Windows that is `%LOCALAPPDATA%\hermes\config.yaml`, not `~/.hermes`. `hermes config path` prints the path on any OS. A provider goes under the top-level `providers:` key, and Hermes reads it on the next run (the CLI picked it up straight away).

Choosing the provider does not change Hermes's default model. The user picks it per chat, either in the desktop app's model picker or on the command line:

```powershell
hermes --provider super-ultra -m qwen4-35b-a3b-fast
hermes -z "What is 17 * 23? Reply with only the number." --provider super-ultra -m lfm2.5-24b-a2b-thinking
```

## What to write

The block that was added, generated from the router's `/v1/models` list:

```yaml
providers:
  super-ultra:
    name: Super Ultra (local llama.cpp router on this PC)
    base_url: http://127.0.0.1:9930/v1
    api_mode: chat_completions
    default_model: qwen4-35b-a3b-fast
    models:
      gemma-4-12b-fast:
        context_length: 131072
      lfm2.5-24b-a2b-thinking:
        context_length: 131072
      qwen4-35b-a3b-fast:
        context_length: 262144
      # ... one entry per recipe id
```

What each part does, and what was checked in Hermes v1.0.3's own code (`hermes_cli/config_providers.py`, `hermes_cli/runtime_provider.py`, `cli-config.yaml.example`):

- **`models:`** has one key per recipe id. `context_length` is the recipe's context size, the router's `--ctx-size` for that model. Hermes would try to detect it otherwise, and local servers can report it wrong.
- **No API key.** For a local endpoint Hermes supplies its own `no-key-required` placeholder, and the router has no key.
- **No timeout keys.** Hermes's defaults already suit a router that loads models on demand: 1,800 s per request, and its stale-call detector is off for local endpoints. Setting `stale_timeout_seconds` turns that detector back on, and `request_timeout_seconds: 900` would *lower* the limit. Both were tried first and then removed.
- **The config can't be written with `hermes config set`.** It takes dotted key paths, and most recipe ids contain dots (`lfm2.5-…`, `qwen3.8-…`, `nemotron-3.5-…`), so `providers.super-ultra.models.<id>` can't be addressed that way. Edit the YAML directly.

## Building it into Super Ultra

Mirror `scripts/copilot_provider.py` and `Add-Copilot-Provider.ps1`:

1. **Find the Hermes home.** Use `hermes config path`, then fall back to `HERMES_HOME`, then `%LOCALAPPDATA%\hermes` (Windows) or `~/.hermes`. If none exists, say Hermes is not installed and stop.
2. **Back up first.** Copy the file to a dated `config.yaml.backup-YYYYMMDD-HHMMSS` next to it.
3. **Write only `providers.super-ultra`.** Replace that one entry and keep every other key as it is. Take model ids and context sizes from `recipes\catalog.json` and `config\local-models.ini`. Accept only this PC's router as `base_url`, with the same check as `copilot_provider.valid_base_url`. A YAML library is the safe way to merge: Hermes's own Python ships PyYAML. The file Hermes generates has no comments to lose.
4. **Leave Hermes's default alone.** Don't touch `model.default` or `model.provider` unless the user asks (for example with a `-MakeDefault` switch).
5. **Offer `--list` and `--remove`**, like the Copilot script, and re-run whenever recipes are added or removed. Hermes's model list is static.
6. **Verify.** `hermes config get providers.super-ultra.base_url`, then the two checks in the next section, using whichever model is already loaded so the check doesn't swap models.
7. **Dashboard / tray.** Add a "Connect Hermes" switch next to Copilot's, stored like `copilotConnected` in settings.

**Undo:** restore the dated backup, or delete the `super-ultra:` entry under `providers:`.

## Measured

On a 128 GB RTX Spark PC, Hermes Agent v1.0.3, router with `lfm2.5-24b-a2b-thinking` already loaded:

| Check | Result | Time |
|---|---|---|
| `17 * 23`, one-shot (`hermes -z`) | `391` | 17 s |
| File tool: list a folder's contents | correct list | 5 min 44 s |

Every Hermes request carries about 12K tokens of fixed context (`hermes prompt-size`):

| Part | Size |
|---|---|
| System prompt | 11.5 KB |
| Tool definitions (20 tools) | 35.7 KB |

The cause of the slow tool turn hasn't been measured.

## Not checked yet

- **Prompt-cache reuse through Hermes.** The standards gate wants at least 0.9 reuse. `hermes prompt-size` shows a 6.6 KB "volatile" tier (memory, profile, timestamp) in the system prompt. If it changes every turn, llama.cpp's cache stops matching from that point on. Measure turn 2's cached tokens before shipping.
- Vision through Hermes.
- Whether the desktop app (not only the CLI) lists the provider's models while it is running.
- A recipe tuned for Hermes's long fixed context. Prompt speed matters more here than for Copilot.
