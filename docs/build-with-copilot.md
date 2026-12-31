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

`--model` for Copilot is the provider and the id together, `surface-ultra-router/gemma-4-26b-a4b-fast` for the file above: Copilot CLI 1.0.129 does not find a model of your own by its bare id. The builder's own `--model` stays the recipe id. No API key is written.

## Deploy from the model card, or by script

Every model card on **Models** has a **Deploy** section that runs this same pipeline (download, start the engine, gates, add to Copilot) and then opens **Build** to show its progress. It offers three ways:

- **Script (no AI)** runs `super-ultra-build run --recipe <id> --script`. No model is asked anything and no sign-in is needed. The first failed download, router start or gate ends the deploy (attempts are 0), and the summary says which check failed.
- **A model on this PC** repairs a failed check with a downloaded model: tested builders for this PC first, never the recipe being deployed.
- **GitHub Copilot** repairs with any model the Copilot CLI lists (Auto, or Claude, GPT, Gemini and the rest), after the Build page sign-in.

The **Build** page offers the same three choices under **Build with**.

## What the builder runs

`builder/README.md` describes `super-ultra-build run` and `super-ultra-build gates`. A dry run prints the plan, the MXC policy, the broker URL with the bearer token redacted, and the Copilot command that would run inside the container. It does not write config, bind a port, start a container, start Copilot, or change the recipe.

The first `run_gates` used to include the `copilot` gate. That gate checks the Copilot app entry for this router's URL, which does not exist until `register_copilot` has run, and does not exist at all with `--no-register`. The loop then called the agent for a failure it could not fix and rolled the run back. The first gate set is now the standard's gates except `copilot`. After those pass, and only when registration is enabled, the loop runs `register_copilot` and then the `copilot` gate on its own. With `--no-register` that gate is never run, and the run passes when the other gates pass.

Rollback used to restore `config/router.pid` by deleting it when the build had created the file, while the router process was still running. `Stop-Local-Models.ps1` then had no PID to stop. When the journal shows this build started the router, rollback now runs `Stop-Local-Models.ps1` on the saved PID before it restores files, and it does not delete `config/router.pid` while that process is still running. A PID file for a router this build did not start is left as it is.

## Isolation: MXC

GitHub Copilot CLI runs inside a Microsoft Execution Container started with `@microsoft/mxc-sdk` 1.1.0 (`@microsoft/mxc-sdk/v1`, `spawn()`). The `super-ultra-builder` MCP server stays on the host. It is the only process with access to the repo scripts, the GPU, the models folder, and the Copilot state that lives outside the run. Stdio mode is unchanged and is what the unit tests use. An agent attempt uses streamable HTTP.

The SDK's own engines note requires Node.js 24 or later, and on Windows Node.js 24.21.0+ on the 24 line or Node.js 26.8.0+ for native stdio. This package still declares `engines.node` of `>=22` so the rest of the builder installs there. The smoke tests below ran on Node.js v26.13.1.

### Broker

For each build run the host binds `127.0.0.1` on a free port and requires a one-time bearer token (`crypto.randomBytes(32)`, base64url). The MCP path is `/mcp`. A missing or wrong token is HTTP 401. The token is not echoed. Copilot's MCP config for that run is:

```json
{
  "mcpServers": {
    "super-ultra-builder": {
      "type": "http",
      "url": "http://127.0.0.1:<port>/mcp",
      "headers": { "Authorization": "Bearer <redacted>" },
      "tools": ["*"],
      "deferTools": "never"
    }
  }
}
```

The file on disk has the real token. Dry-run text and captured logs replace it with `<redacted>`.

### Container policy

Containment is `processcontainer`. The working directory is this run's agent folder, `builder/state/agent/<run-id>/`. `timeoutMs` is the attempt limit (the build's time budget for that attempt).

Filesystem, default deny:

- Read-only: the Copilot CLI install directory, the Node.js install directory (an extra read-only path for smoke commands), and the read-only half of `getTemporaryFilesPolicy`. Directories from `getAvailableToolsPolicy` are not granted.
- Read-write: the agent folder and the read-write half of the temp policy. Nothing else is read-write.
- Enumerate (stat and list only, not file contents): the volume root of the agent folder, the Copilot install directory, the temp-policy paths, and any extra read-only path such as the Node install. A volume-root enumerate lets `fs.realpathSync` lstat the drive root. It does not grant read of the files on that drive.
- Every other path is denied.

`getAvailableToolsPolicy` drops directories under `%WINDIR%`, including System32. Those were not added back. `copilot --version` started without an explicit System32 grant. The temp policy grants the host temp directory, so a write under that directory is not a useful deny test. The smoke test wrote to a sibling of the agent folder under the builder state directory.

`copilot help environment` names `COPILOT_HOME` (configuration and state; default `$HOME/.copilot`) and `COPILOT_CACHE_HOME` (cache; not moved by `COPILOT_HOME`; on Windows the default is `%LOCALAPPDATA%\copilot`). The container points both at per-run directories inside the agent folder (`copilot-home` and `copilot-cache`). Those directories start empty: nothing is copied from your own Copilot home, which can hold gigabytes of models and plugins plus your chat history and tool sign-ins. The agent signs in with `COPILOT_GITHUB_TOKEN` only, read from the builder's environment and handed to the container on its stdin (Copilot CLI gives it precedence over stored credentials). The app sets it from **Sign in with GitHub** on the Build page: the Copilot CLI's own device sign-in (`copilot login --device-code`) in a private Copilot home, moved at once into the app's store (encrypted for the Windows user) and the home deleted. That is the access Copilot CLI has on the PC anyway. For less, set `COPILOT_GITHUB_TOKEN` to a fine-grained token with only the Copilot Requests permission. `GH_TOKEN` and `GITHUB_TOKEN` are deliberately ignored: they are often broad personal tokens that an agent must never hold, and the app strips them from the builder's environment. The token never touches disk and is redacted from logs, and the per-run directories and the MCP config holding the broker token are deleted when the attempt ends. `LOCALAPPDATA`, `APPDATA`, `USERPROFILE`, `HOME`, `TEMP`, and `TMP` also point inside that folder, so a write the CLI aims at the user profile stays in the run directory. `copilot --version` completed with that environment and wrote a package cache under the per-run `LOCALAPPDATA`.

Network:

- Egress default deny. The MXC 1.0 contract has no hostname rule, so names are resolved on the host when the attempt starts and allowed as `/32` and `/128` peers on tcp/443. A name that fails to resolve is recorded and skipped. The other names are still allowed. There is no fall-back to allow-all.
- Hosts: `github.com`, `api.github.com`, `github.githubassets.com`, `avatars.githubusercontent.com`, `collector.github.com`, `copilot-telemetry.githubusercontent.com`, `copilot-proxy.githubusercontent.com`, `origin-tracker.githubusercontent.com`, `default.exp-tas.com`, `api.githubcopilot.com`, `api.individual.githubcopilot.com`, `api.business.githubcopilot.com`, `api.enterprise.githubcopilot.com`.
- Loopback `127.0.0.1/32` and `::1/128` are allowed only to the broker port. With `--local-agent`, the router port is allowed on loopback as well.
- Ingress default deny (no inbound connections to the container). `hostLoopback` is `allow` so the container can open the host broker. On this Windows backend that control is not per-port: it opens host loopback in both directions. The broker still accepts only `127.0.0.1`, and only with the bearer token.

UI: clipboard is `none` and input injection is denied. `ui.disable` is `false`. `true` is `DisallowWin32kSystemCalls`. Measured on this PC, that flag makes both `node.exe` and `copilot.exe` exit `0xC0000142` (`STATUS_DLL_INIT_FAILED`) before main, with empty output, with or without a System32 grant. Leaving the GUI subsystem available is what allows the CLI to load. No window is requested.

If `getPlatformSupport().isSupported` is false, an agent attempt is refused unless `--allow-unsandboxed` was passed. Gates and the other deterministic steps still run. The flag does not turn the container off when MXC is supported. When the host is unsupported and the flag is set, Copilot is started on the host with the stdio MCP server, which is the previous path.

A Node script file used as the container command fails before the script runs: the loader's `realpath` calls `lstat` on the drive root, and a policy with no enumerate grant returns `EPERM`. `node -e` does not walk there. The filesystem, broker, and egress probes use `node -e`.

`copilot --version` exits before that walk, so it succeeded on the old policy. `copilot -p` does not. It extracts the CLI package and loads it as ESM. That loader calls `fs.realpathSync`, which `lstat`s the volume root. On a real prompt the contained process stopped with `EPERM`, `syscall: 'lstat'`, path the drive root. `NODE_OPTIONS=--preserve-symlinks --preserve-symlinks-main` did not change that error.

The fix is `filesystem.enumeratePaths` on those volume roots, passed on the process-container config. A read-only grant of the same root was measured on this PC and not used: with that grant, a file outside the agent folder was readable, and so was a file whose inherited ACL had been removed. The same two reads stayed `EPERM` when the only extra grant was the volume-root enumerate. `C:\Windows\win.ini` was readable on the baseline policy as well, so that read is not evidence either grant opened the drive.

### Smoke tests on this PC (2026-11-29)

`npm run test:live` runs `builder/tests/mxc.live.test.ts`. `npm test` does not.

| Check | Result |
|---|---|
| `getPlatformSupport()` | `isSupported` true, reason empty, methods `processcontainer` and `isolation_session`, tier `base-container` |
| Write outside the read-write folder | Denied (`EPERM`). The file was not created |
| Write inside the agent folder | Succeeded. A command-line argument that contained a newline was preserved |
| Broker `POST /mcp` initialize | With the bearer token: HTTP 200 and the `super-ultra-builder` name in the body. Without the token: HTTP 401 |
| `copilot --version` inside the container | Exit 0. Stdout: `GitHub Copilot CLI 1.0.114.` and `Run 'copilot update' to check for updates.` |
| `copilot -p "say hi" --model gpt-4.1` inside the container, same policy, environment, and arguments the driver uses (MCP config written, broker bound) | Exit 1, not timed out. No `lstat` and no `EPERM`. The CLI printed a JSON `result` with `exitCode` 1, `premiumRequests` 0, `totalApiDurationMs` 0, `sessionDurationMs` 81, then `Error: No authentication information found` and the three sign-in methods (`/login`, `COPILOT_GITHUB_TOKEN` / `GH_TOKEN` / `GITHUB_TOKEN`, `gh auth login`). No GitHub token was set in the builder environment |
| Egress to a host that is not allowed | `https://example.com/` did not connect (`fetch failed`, code `EACCES`). `https://api.github.com/` returned HTTP 200. The address allow list is enforced |

`ui.disable: true` was measured separately from that file, on the same policy otherwise: `node -e` and `copilot --version` both exited `0xC0000142` with empty stdout and stderr. The same commands exited 0 with `ui.disable: false`.

## Security review

Reviewed on 2026-11-29 against one bar: the container is proper, there are no security flaws, and nothing leaks. Every "measured" row was run with real MXC containers on this PC using the exact production policy (`builder/tests/mxc.live.test.ts`, 9 live tests), with fake marker tokens for the GitHub token and the broker token.

| Severity | Finding (before) | Fix | Proof |
|---|---|---|---|
| High | In the installed app the contained Copilot step crashed at start (exit `0x80000003`, "Copilot exited with no assistant message"). The app runs the builder as `Super Ultra.exe` with `ELECTRON_RUN_AS_NODE=1`, so `process.execPath` is the app binary, and the container launched it without that variable: the desktop app started instead of the launcher. Every earlier test and end-to-end run used `node.exe` and could not see it. | The container gets `ELECTRON_RUN_AS_NODE=1` only when the builder runs on Electron (`nodeModeEnvironment` in `mxc/home.ts`). The launcher removes it before it starts Copilot, so Copilot and what it runs are never in Node mode. | Measured: the 9 live tests run with the packaged `Super Ultra.exe` as the runtime. Before the fix `copilot -p` crashed; after it all 9 pass and `copilot -p` reaches GitHub sign-in. `tests/child-env.test.ts` runs the launcher as a real process. |
| Medium | Everything the builder started inherited its whole environment: the repo scripts, the router `Start-Local-Models.ps1` leaves running (so it held `COPILOT_GITHUB_TOKEN` for as long as it ran), and unsandboxed Copilot (every token, including `GH_TOKEN`). They also inherited `ELECTRON_RUN_AS_NODE`, which starts any Electron program as plain Node. | `scriptEnv` (`tools/system-tools.ts`): no tokens or keys and no Node mode, `SURFACE_ULTRA_*` kept. Unsandboxed Copilot gets `COPILOT_GITHUB_TOKEN` only, like the contained run. The builder's own environment is left alone, because node-pty forks a helper through `process.execPath` and needs Node mode. | `tests/child-env.test.ts`: a real PowerShell child sees neither the token nor Node mode. |
| High | The container could connect to **every** loopback port: Windows' `hostLoopback: allow` is not per-port, so the router (9930) and the AI services (9940) were reachable from inside. | MXC `networkProxy` with egress default deny: direct TCP from the container fails with `EACCES`, including every loopback port and IPv6. A per-run filter proxy (`mxc/filter-proxy.ts`) on 127.0.0.1 is the only way out. It forwards plain HTTP only to the broker (and to the router when the local model is the agent) and opens HTTPS tunnels only to port 443 of the Copilot hosts, dialled at the addresses resolved when the attempt starts. | Measured: 9930, 9940, a closed port, the broker port directly, and `::1` all `EACCES`. Broker through the proxy 200, a decoy port through the proxy 403. example.com 403. `copilot -p` still reaches GitHub sign-in through the proxy. |
| High | The host `%TEMP%` was read-write inside the container (the SDK's temp-files policy). A planted file there could be picked up by a host script later. | Read-write is the per-run agent folder only. The container's `TEMP`/`TMP` point inside it, and the host temp folder is explicitly denied. | Measured: a write to host temp is `EPERM`. |
| High | `cmd.exe` and `powershell.exe` ran inside the container. | Both (and `pwsh.exe`) are denied by path. | Measured: neither runs, by name or by full path. |
| Medium | `%APPDATA%`, other user profiles and `C:\Users\All Users` (a junction to `C:\ProgramData`) could be listed. | Deny the AppData parent, every other entry under `C:\Users` including junctions, and ProgramData. | Measured: AppData `EPERM`, no other user folder listable. |
| Medium | The broker token was written to `mcp-config.json` in the agent folder, and the GitHub token was part of the container request (which the MXC runtime can write to disk). | Both travel on the container's stdin to a small launcher that starts Copilot. They are never in the container request, an environment file or the agent folder. | Measured: after a run, the marker tokens are found nowhere: not in the agent folder (scanned every 250 ms during the run and after cleanup), `builder/state`, `%TEMP%`, the MXC SDK's own folders under `%LOCALAPPDATA%`, or the Application and System event logs. |
| Medium | The agent token fell back to `GH_TOKEN` / `GITHUB_TOKEN`, which are often broad personal tokens. | `COPILOT_GITHUB_TOKEN` only: the app's Copilot sign-in, or a fine-grained token with only the Copilot Requests permission. The app also strips every other token from the builder's environment. | `tests/security.test.ts` |
| Medium | A failed build rolled back **every** journal entry ever recorded, including earlier successful builds and a Copilot database restore from the oldest backup. The agent's `rollback` tool could do the same, and a second rollback replayed entries already restored. | Each build records the journal head when it starts, and nothing at or below it is undone, by the loop or by the agent's tool. Entries an earlier rollback restored are never replayed. | `tests/journal.test.ts` (rollback scope) |
| Medium | A crafted journal could aim a restore at alternate data streams, device names (`CON`, `NUL`), `\\.\` paths, junctions or huge payloads. | Those paths are refused before any file call, reparse points are refused, undo text is capped at 20 MB, and the Copilot database can only be restored to `%USERPROFILE%\.copilot\data.db` from a `data.db.backup-*` next to it. | `tests/journal.test.ts`, `tests/security.test.ts` |
| Low | `read_log` followed links and read whole files. | `lstat`, links refused, at most the last 1 MB is read. | `tests/security.test.ts` |
| Low | Recipe ids were only "non-empty". | `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$` in the tool schemas, served to Copilot as a JSON-schema `pattern`. | `tests/tools-server.test.ts` |
| Low | The bearer compare returned early on a length mismatch. | SHA-256 of both sides, then `timingSafeEqual`. | code review |
| Low | Hostile text in a PowerShell `-File` argument (`$(...)`, backticks, `;`) could be parsed as script. | Windows quoting for `-File`, which PowerShell 5.1 passes through as literals. | `tests/security.test.ts` (hostile inputs) |
| Low | Tool output could echo a token. | Tool results and errors pass through `redactToolOutput`. | `tests/security.test.ts` |
| Low | zod below 4.6.6 (GHSA-mrhx-c7xc-m3w5, memory exhaustion on oversized collections). | zod 4.6.7. `npm audit --omit=dev` in `builder/`: 0 vulnerabilities. | `tests/tools-server.test.ts` checks the served schemas still carry the limits |
| Low | Windows tools were started by bare name. | `powershell.exe`, `taskkill.exe` and `nvidia-smi.exe` run by their full System32 path. | code review |
| Info | Can the host connect into a port the container listens on? | No, even though the proxy requires `ingress.default: allow`. | Measured: connect times out. |

What stays true by design:

- **GitHub is reachable.** The agent must talk to GitHub and Copilot, so the proxy allows HTTPS to those hosts. Some share addresses with other GitHub content hosts, so a request could be steered to one of them inside the tunnel. The agent holds the Copilot sign-in, with the access Copilot CLI has on the PC. With a fine-grained token that only has the Copilot Requests permission (`COPILOT_GITHUB_TOKEN`), it cannot write anything to GitHub.
- **The broker config is a Copilot argument inside the container.** Another process running as you could read it while the run is alive. The token is random per run, dies with the run, and only reaches the broker's own tools.
- **The GUI subsystem stays on.** Win32k lockdown makes `node.exe` and `copilot.exe` exit with `0xC0000142` before they start. The clipboard is off and input injection is denied.