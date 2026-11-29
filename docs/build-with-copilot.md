# Build mode: driving GitHub Copilot CLI

`super-ultra-build run` measures a recipe with this repository's gates. When a gate fails, it starts GitHub Copilot CLI on that failure report. Copilot may act only through the `super-ultra-builder` MCP server. The harness then measures again. Copilot cannot mark a run successful. Only `runGates()` can.

This page records the Copilot CLI interface checked on this PC, and how the builder uses it. No `copilot -p` prompt was sent to a GitHub model while checking this.

## What was run

| Command | What it showed |
|---|---|
| `copilot --version` | `GitHub Copilot CLI 1.0.115-7.` |
| `copilot --help` | Root options, including `-p`, `--model`, `--additional-mcp-config`, `--available-tools`, `--disable-builtin-mcps`, `--deny-tool`, `--output-format` |
| `copilot help` | Same root help, plus the topic list |
| `copilot help permissions` | Permission patterns and the difference between visibility flags and permission flags |
| `copilot help providers` | `/model` is how you see the models on your plan. There is no `copilot models` command |
| `copilot help providers-local` | Local and self-hosted models, `providers.json`, `COPILOT_PROVIDERS_CONFIG` |
| `copilot help providers-env` | Legacy `COPILOT_PROVIDER_*` variables, and that `COPILOT_PROVIDERS_CONFIG` wins over them |
| `copilot help config` | `copilot config` and the settings file layout |
| `copilot help mcp` | MCP config shape, `--additional-mcp-config`, built-in servers |
| `copilot help limits` | AI-credit and rate limits. No wall-clock timeout flag |
| `copilot help environment` | Environment variables (long). Used for provider and home-directory facts |

The installed `copilot.exe` file version is 1.0.114. `copilot --version` printed 1.0.115-7, which is the runtime that process launched. The notes below are from that process's help text. The MCP wire-name pattern is from the `copilot-sdk` type declarations shipped in that 1.0.115-7 package (`toolSet.d.ts` and `types.d.ts`), plus the public docs linked below.

Public docs read while checking this:

- [Running GitHub Copilot CLI programmatically](https://docs.github.com/en/copilot/how-tos/copilot-cli/automate-copilot-cli/run-cli-programmatically)
- [GitHub Copilot CLI programmatic reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference)
- [GitHub Copilot CLI command reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference) (tool availability values and permission patterns)
- [Allowing and denying tool use](https://docs.github.com/en/copilot/how-tos/copilot-cli/allowing-tools)
- [Adding MCP servers](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers)
- [Adding LLM models](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/use-byok-models)
- [Loading tools on demand](https://docs.github.com/en/copilot/concepts/agents/copilot-cli/tool-search)

## One headless prompt

```text
copilot -p "PROMPT"
```

`-p` / `--prompt` runs one prompt and exits. A non-interactive run cannot ask for permission: a tool request that no allow rule covers is denied. Piped stdin is ignored when `-p` is also set.

There is no wall-clock limit flag. `copilot help limits` covers AI credits (`--max-ai-credits`, minimum 30), account rate limits, and the plan budget. The builder enforces its own time budget and kills the Copilot process it started when that budget runs out.

## Model

```text
copilot --model MODEL
```

`--model` sets the model for that run. `auto` lets Copilot choose. The help examples include `copilot --model gpt-5.6-sol`.

There is no command that prints the models this login can use. `copilot help providers` says to run `/model` inside an interactive `copilot` session, and `/config model` to change the default. The builder accepts any model id and passes it to `--model`. Find an id with `/model`.

`COPILOT_MODEL` is the environment form of the same choice (`copilot help providers-env`).

## MCP config for one session

`copilot help mcp` and `--help`:

```text
--additional-mcp-config <json>
```

The value is a JSON string, or a file path prefixed with `@`. It is repeatable. It augments `~/.copilot/mcp-config.json` for that session only (it does not replace that file). A relative `@` path resolves against the session working directory (`-C` / `--resume` / `--worktree`), and a leading `~/` expands to the home directory.

The file is strict JSON (no comments, no trailing commas). Top-level key `mcpServers`:

```json
{
  "mcpServers": {
    "super-ultra-builder": {
      "type": "local",
      "command": "node",
      "args": ["<repo>/builder/dist/server.js"],
      "cwd": "<repo>",
      "tools": ["*"],
      "deferTools": "never"
    }
  }
}
```

Checked facts for that shape:

- Local servers use `"type": "local"` (or `"stdio"`) with `command`, `args`, and optional `env` and `cwd`.
- `tools` lists which of the server's tools to expose. Default is `["*"]`.
- `deferTools: "never"` keeps that server's tools in the model's tool list when tool search is active. Tool search stays off under roughly 30 tools. The field is documented in GitHub's tool-search article.

The builder writes this JSON under `builder/state/agent/<run>/mcp-config.json` and passes `--additional-mcp-config @mcp-config.json` with `-C` set to that directory.

## Hiding every other tool

Two different layers, from `copilot help permissions`:

- `--available-tools` and `--excluded-tools` decide which tools the model can see.
- `--allow-tool` and `--deny-tool` decide which of those it may run without a prompt. Deny wins over every allow, including `--allow-all-tools`.

`--available-tools` is an allowlist: every tool not listed is unavailable. The command reference's availability names for built-ins are `bash` / `powershell`, `list_bash` / `list_powershell`, `read_bash` / `read_powershell`, `stop_bash` / `stop_powershell`, `write_bash` / `write_powershell`, `apply_patch`, `create`, `edit`, `view`, `list_agents`, `read_agent`, `task`, `write_agent`, `ask_user`, `glob`, `grep` (or `rg`), `skill`, and `web_fetch`. Multiple tools are one quoted comma-separated list.

The SDK declarations in this CLI build add source prefixes the runtime accepts on that same list: `builtin:<name>`, `builtin:*`, `mcp:<wire-name>`, `mcp:*`, `custom:<name>`, `custom:*`. A bare name is an exact match on any source. `mcp:*` matches every MCP tool from every server, which is too wide for this builder.

The canonical MCP wire name in `toolSet.d.ts` is `<server>-<tool>`, for example `github-list_issues`. The filter string is `mcp:` plus that wire name, for example `mcp:super-ultra-builder-check_pc`. The builder passes one comma-separated `--available-tools` value, one entry per tool the MCP server exposes:

```text
mcp:super-ultra-builder-check_pc,mcp:super-ultra-builder-list_recipes,mcp:super-ultra-builder-download_recipe,mcp:super-ultra-builder-start_router,mcp:super-ultra-builder-stop_router,mcp:super-ultra-builder-load_model,mcp:super-ultra-builder-get_preset,mcp:super-ultra-builder-set_preset_value,mcp:super-ultra-builder-run_gates,mcp:super-ultra-builder-register_copilot,mcp:super-ultra-builder-read_log,mcp:super-ultra-builder-rollback
```

Permission patterns (`--allow-tool` / `--deny-tool`) use a different form, `kind(argument)`:

| Kind | Example |
|---|---|
| `shell` | `shell(git:*)`, `shell` |
| `write` | `write`, `write(.env)` |
| `read` | `read` |
| `url` | `url(github.com)` |
| `memory` | `memory` |
| MCP server name | `MyMCP(my_tool)`, or `MyMCP` for every tool on that server |

The help example is `copilot --deny-tool='MyMCP(denied_tool)' --allow-tool='MyMCP'`.

`--disable-builtin-mcps` turns off the built-in MCP servers. The help text names them: `github-mcp-server` and `githubiq`.

Other servers already listed in `~/.copilot/mcp-config.json` are still started, because `--additional-mcp-config` augments that file. Their tools are not on the `--available-tools` allowlist, so the model cannot see them. A `-p` run also skips workspace MCP servers (`.mcp.json`, `.github/mcp.json`) unless the folder is trusted or `GITHUB_COPILOT_PROMPT_MODE_WORKSPACE_MCP=true`. The builder does not pass `--trust-folder`. It does pass `--no-custom-instructions` so `AGENTS.md` and the other instruction files are not added to the prompt.

The builder's Copilot process is started with:

```text
copilot -C <agent-dir> --model <id> --additional-mcp-config @mcp-config.json --disable-builtin-mcps --available-tools <list above> --allow-tool super-ultra-builder --deny-tool shell,write,read,url,memory --no-ask-user --no-custom-instructions --no-auto-update --output-format json -p <prompt>
```

`--allow-tool super-ultra-builder` lets that server's tools run unattended. `--deny-tool shell,write,read,url,memory` blocks shell, file writes, file reads, URL fetches, and memory writes even if a built-in were visible. `--no-ask-user` disables the `ask_user` tool. `--no-auto-update` keeps this launch on the current runtime instead of a newly downloaded one.

## Machine-readable output

```text
--output-format json
```

`text` is the default. `json` writes JSONL to stdout: one JSON object per line. `--help` states that and nothing finer about the record schema. Session events in this build include `tool.execution_start` (with `data.toolName` and `data.toolCallId`) and `assistant.message`. The builder counts `tool.execution_start` records when they appear, and takes the last `assistant.message` text as the attempt summary. A line that is not one of those records is kept in the captured output and does not increment the count.

`-s` / `--silent` is for plain text with the decoration removed. The builder does not pass `-s` together with `--output-format json`, so the JSONL events stay on stdout.

## Local model as the agent

The router loads one chat model at a time (`--models-max 1`). A local model cannot be the Copilot agent while the gates are loading a different recipe. v1 uses a Copilot-hosted model id from `/model` for the agent.

A local model is allowed only when it is the same recipe the gates are tuning. `super-ultra-build run --local-agent` requires `--model` to be that recipe id.

`copilot help providers-local`:

- Copilot discovers Ollama at `http://127.0.0.1:11434` only. It does not discover llama-server.
- Add any other OpenAI-compatible server, including this repo's router, in `providers.json`: provider `type` `openai`, `baseUrl` ending in `/v1`. An API key is optional. Set the model's `maxPromptTokens` to the server context.
- Copilot stores that file in the Copilot home directory. `COPILOT_PROVIDERS_CONFIG` points at a different file. `copilot help providers-env` says a file named there wins over the legacy `COPILOT_PROVIDER_*` variables.

For `--local-agent` the builder writes a temporary `providers.json` and sets `COPILOT_PROVIDERS_CONFIG` to it. The file below is the one it would write for recipe `gemma-4-26b-a4b-fast`. The id, display name, `maxPromptTokens` 253952, and `vision` true are that recipe's `copilot` fields in `recipes/catalog.json`. A different recipe uses its own catalog fields.

```json
{
  "providers": [
    {
      "name": "surface-ultra-router",
      "type": "openai",
      "baseUrl": "http://127.0.0.1:9930/v1"
    }
  ],
  "models": [
    {
      "id": "gemma-4-26b-a4b-fast",
      "provider": "surface-ultra-router",
      "name": "Gemma 4 26B fast",
      "maxPromptTokens": 253952,
      "maxOutputTokens": 8192,
      "capabilities": { "supports": { "vision": true, "toolCalls": true } }
    }
  ]
}
```

`baseUrl` is the router base from settings plus `/v1` (default `http://127.0.0.1:9930/v1`, the same URL documented in `docs/copilot.md`). `maxOutputTokens` is 8192, the value `scripts/Add-Copilot-Provider.ps1` writes unless `-MaxOutput` is passed. `toolCalls` is set so the CLI will send tool calls to the local model. The router in this repo accepts them; see `docs/copilot.md`.

`--model` is the recipe id, which is the `models[].id` above. No API key is written.

## What the builder runs

`builder/README.md` describes `super-ultra-build run` and `super-ultra-build gates`. A dry run prints the plan and this Copilot command and does not write config, start Copilot, or change the recipe.
