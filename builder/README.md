# super-ultra-build

Copilot Build Mode for a recipe in this repository. Deterministic steps run in this package. When a gate fails, GitHub Copilot CLI gets the failure report and may act only through the `super-ultra-builder` MCP server. The harness measures again with `runGates()`. Copilot cannot mark a run successful.

The Copilot CLI flags this package passes are recorded in `docs/build-with-copilot.md`.

## Commands

From `builder/` after `npm run build`:

```text
node dist/cli.js run --recipe <id> --model <copilot-model> [--max-attempts 5] [--time-budget 90] [--no-register] [--dry-run] [--local-agent]
node dist/cli.js run --recipe <id> --script [--time-budget 90] [--no-register] [--dry-run]
node dist/cli.js gates --recipe <id>
```

| Flag | Meaning |
|---|---|
| `--recipe` | Catalog recipe id. Required. |
| `--model` | Copilot model id. Required for `run`. See `/model` inside Copilot CLI. There is no `copilot models` command. |
| `--max-attempts` | Copilot attempts per failing gate set. Default 5. `0` gives up without calling Copilot. |
| `--time-budget` | Whole-build minutes. Default 90. The harness stops the Copilot process it started when the remaining time is gone. |
| `--no-register` | Skip `register_copilot` and the `copilot` gate. |
| `--dry-run` | Print the plan and the Copilot command. Writes nothing and starts nothing. Exit 0. |
| `--local-agent` | Use the router as the Copilot model. `--model` must be the same recipe id. The router loads one model at a time, so a different local model cannot be the agent while gates load this recipe. |
| `--script` | Script deploy: the same steps with no AI. No model is asked anything and no sign-in is needed; the first failed download, router start or gate ends the run. Cannot be combined with `--model`, `--builder-model`, `--local-agent`, `--max-attempts` or `--tune-speed`. |

`gates` accepts only `--recipe`. It runs `runGates` once and prints the report.

Exit codes: 0 when the build passes or the run is a dry run, 1 when gates fail or `runGates` throws, 2 for usage errors and an unknown recipe.

Stdout of `run` is one JSON `BuildEvent` per line (`step`, `gates`, `agent`, `rollback`, `done`). Progress text goes to stderr. The final `GateReport` is written to `builder/state/reports/<recipe>-<time>.json` (or `SURFACE_ULTRA_BUILDER_STATE/reports` when that variable is set). A dry run does not write that file.

## Loop

1. `check_pc`
2. If a catalog file is missing or its size does not match, `download_recipe`. The size check is in this package (`recipeFilesPresent`). It is not an MCP tool call.
3. `start_router`
4. `runGates()` for the standard's gates except `copilot`. That gate checks the Copilot app entry for this router, which does not exist until `register_copilot` runs, so including it here fails a run that is otherwise ready and sends the agent after a failure it cannot fix.
5. While that report fails, and attempts and time remain: one Copilot attempt, then this package calls `runGates()` again with the same gate list. A Copilot error or timeout is still remeasured. Copilot's own `run_gates` tool call is not the result the loop trusts.
6. When those gates pass and registration is on: `register_copilot`, then `runGates(recipe, { gates: ['copilot'] })`. That gate set has its own attempt budget and shares the same time budget. With `--no-register`, the `copilot` gate is not run, and the run passes when the other gates pass.
7. If either set is still failing when the attempts or the time run out: `rollback()` with no entry argument (the journal default), then a `done` event with `pass: false` and the last report. A failed `check_pc`, download, or router start also rolls back and does not call Copilot. Success and dry runs do not roll back. When the journal shows this build started the router, rollback runs `Stop-Local-Models.ps1` on the saved PID before it restores files. It does not delete `config/router.pid` while that process is still running. A PID file for a router this build did not start is left as it is.

## Where the other lanes plug in

This package calls lane B through `builder/src/gates/index.ts` (`runGates`). It calls the journal through `builder/src/journal.ts` (`rollback`).

Lane A tools are loaded at run time from `builder/src/tools/index.ts` (compiled to `builder/dist/tools/index.js`). The import is dynamic so this package typechecks before that module exists. Tests inject dependencies and do not load it. The module must export these names, camelCase or snake_case:

| Export | Called by the loop |
|---|---|
| `checkPc` or `check_pc` | Before anything else. Returns `PcInfo`. |
| `downloadRecipe` or `download_recipe` | When a catalog file is missing or the wrong size. |
| `startRouter` or `start_router` | After the files check. |
| `registerCopilot` or `register_copilot` | After the main gates pass, unless `--no-register`. |

The Copilot process is limited to the twelve `ToolName` tools on the `super-ultra-builder` server, including `get_preset`, `set_preset_value`, `run_gates`, and `rollback`. Those stay on the MCP server for the agent. The loop does not call them itself except for the four exports above, `runGates`, and `rollback`.

## Local agent

`--local-agent` writes `providers.json` in the agent directory (`type` `openai`, `baseUrl` the router `/v1`) and sets `COPILOT_PROVIDERS_CONFIG` to that file for the Copilot process. No API key is written. The shape is in `docs/build-with-copilot.md`.
