# Super Ultra (working name)

A friendly one-click installer and dashboard for the Surface Laptop Ultra local-AI recipes in this repository. It walks a non-technical owner from "installed the app" to chatting with a fast local model inside GitHub Copilot: check this PC, install the essentials, get the AI engine, download a model, connect it to Copilot, then start/stop the router and try a chat from the Home dashboard.

The app does not re-implement the repository tooling. The repo's `scripts\`, `recipes\` and `config\settings.example.json` ship inside the app as extra resources, the Electron main process runs those PowerShell scripts and streams their output to the log drawer, and the model downloader in the main process matches `scripts\Get-Model.ps1` (HTTP Range resume with `.part` files, SHA-256 check, shared files downloaded once). Settings are passed to the scripts with the `SURFACE_ULTRA_MODELSDIR`, `SURFACE_ULTRA_LLAMASERVER` and `SURFACE_ULTRA_ROUTERPORT` environment overrides.

**Build with Copilot** asks GitHub Copilot to set up a catalog recipe. The main process runs `builder/dist/cli.js` and reads one JSON event per stdout line. Copilot can only use the builder's safe tools. The app shows each measured gate and stops the build by the process id it started. Stderr progress goes to the log drawer. `npm run dist` compiles the builder, runs `npm ci --omit=dev` into `app/.builder-stage`, and packs `builder/dist`, `builder/package.json`, production `node_modules`, and `standards/` into the installer. Preview mode (`npm run dev:web`) does not run a build and does not invent results.

Safety: the app stops its own processes only by their saved PID (the router through `Stop-Local-Models.ps1`, the AI services through `Stop-AI-Services.ps1`). The GitHub Copilot app is closed only when you ask for it: the “Close Copilot for me” button, or an action that changes Copilot's settings (connecting, Add to Copilot, Repair all, Ice and Thaw, removing a provider or adding an MCP server), which Copilot would overwrite while it runs. Its windows are asked to close first; if it is still running after 8 seconds (it can run in the background with no window), the processes started from its own install folder are ended. After a settings change other than connecting, Copilot is opened again. The app needs no admin rights itself, stores no tokens or keys, sends no telemetry, and only talks to GitHub, Hugging Face and winget sources.

## Build

```powershell
cd app
npm install
npm run icons      # regenerate build\icon-*.png and build\icon.ico (needs Python + Pillow)
npm run build      # typecheck + build main process and renderer into dist\
npm run dist       # stage the builder, then arm64 NSIS installer under app\dist\
npm run dev:web    # renderer alone at http://localhost:5173 (preview mode: banner + honest empty states)
npm test           # unit tests for the resumable downloader
npm run typecheck
npm run lint
```

Do not run the installer, start llama-server, download models or run winget installs while building or testing — exercise those paths with the unit tests or by checking the commands the app would run.

## Rename the app

Edit `brand.json`: `productName`, `tagline`, the accent colours, `repoUrl`, `engineUrl` and `engineSha256`. Every visible product name in the app comes from this file. The name is a working name, not final. Then re-run `npm run icons` and `npm run dist` (also update `productName` in `electron-builder.config.cjs`, which electron-builder uses for the installer).

## Releases and updates

See [Releases and auto-update](../docs/releases.md) for the stable and nightly channels, what each GitHub Actions workflow does, how auto-update and live recipes work, and the one-time Azure Artifact Signing setup.

## Publish the engine zip

1. Build the engine with `scripts\Build-LlamaCpp.ps1` (repo root).
2. Zip it: `app\scripts\Package-Engine.ps1 -EngineDir <built engine folder>` — it packs `llama-server.exe`, `llama-bench.exe`, `llama-perplexity.exe` and all DLLs, and prints the SHA-256.
3. Upload the zip as a release asset, then set `engineUrl` to its download URL and `engineSha256` to the printed hash in `brand.json`. While `engineUrl` is empty, the app says plainly that the ready-made engine is not published yet and offers the folder-picker and build options.

Copyright (c) 2026 King Jones. MIT licensed as part of this repository.
