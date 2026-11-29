# Adding a feature

Each feature owns its own files. Do not edit another feature's folder, and do not add a screen by editing `src/App.tsx` or `electron/main.ts`.

A feature is three files, plus one allowlist line:

1. `src/features/<id>/index.ts` exports `feature`: `{ id, title, icon, group, component, order }`. `component` is a function with no props. Read shared app state with `useShell()` from `src/features/shell.tsx`. Groups are `start` (Get started), `use` (Use), `build` (Build), and `manage` (Manage). The sidebar and the page router render `src/features/registry.ts`, which imports each feature.
2. `electron/features/<id>/index.ts` exports `prefixes` and `register(ipcMain, ctx)`. Register only this feature's IPC handlers. Call methods on `ctx` from `electron/host.ts`. Do not spawn processes or read files from the renderer.
3. Add every channel prefix to `electron/features/ids.ts`, and import the module from both registries (`src/features/registry.ts` and `electron/features/registry.ts`). `registerAll` throws if a prefix is missing or registered twice.

Put screen copy in `src/copy/<id>.ts`. Keep measured numbers exactly as they are in the docs and the catalog.

## Channels

The preload bridge exposes `invoke(channel, payload)` and `on(channel, cb)`. A channel is allowed only when it equals a registered prefix, or starts with `<prefix>:` or `<prefix>-`. Existing names stay as they are: `brand`, `settings:get`, `catalog-updated`, `download-progress`, `build-stream`, `update-status`, `log`, `window`.

`script:run` is shared. Engine, Home, Copilot, and Voice all call it. It lives in `electron/features/script`, not in those screens. The allowlist of script names stays in the host.

Guide and Logs are shell chrome. They are not features. Model details stay inside the models feature.

## Screen files

`src/screens/*.tsx` re-exports the feature screens so older imports keep working. New code should import from `src/features/<id>`.
