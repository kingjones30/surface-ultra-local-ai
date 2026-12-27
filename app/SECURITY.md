# Security

Super Ultra is a local app. It runs models and scripts on this PC and shows their output in the window. This note is the threat model, what the app refuses, and how to report a vulnerability.

## Threat model

The app assumes:

- Model text, document passages, and recipe pages can contain hostile markup.
- The renderer can be compromised. Anything it can call through the preload bridge is attacker-controlled.
- A download, a zip, a model path, or a settings value can try to escape the folder the user chose.
- An update feed can offer an older build or a build signed by someone else.

The app does not try to stop the owner from running the allow-listed PowerShell scripts, installing the winget packages the Essentials screen offers, or opening a file they picked in a dialog. Those actions run as the user.

## Window

The window is created with context isolation on, the sandbox on, and Node integration off. `webviewTag` is off. The remote module is not loaded. There is no crash reporter.

`setWindowOpenHandler` always denies an in-app window. An https URL whose host is on the small allow-list (GitHub, Hugging Face, NVIDIA developer docs, and the GitHub release hosts the app already uses) is handed to the system browser with `shell.openExternal`. The scheme must be https, the URL must not carry a username or password, and the port must be empty or 443.

`will-navigate` and `will-redirect` allow only the app's own file when the app is packaged. An unpackaged dev session may also load the Vite origin on port 5173 and nothing else.

`setPermissionRequestHandler` and the permission check handler grant only `media`, and only when every requested media type is audio, and only when the requesting URL is the app's own origin (the packaged file origin, or the Vite origin while unpackaged). Camera, geolocation, and every other permission are denied.

## Content Security Policy

The packaged policy is `APP_CSP` in `electron/csp.ts`. It is also the meta policy in `index.html`. It has no `unsafe-eval`, no remote script origin, and `unsafe-inline` only on styles. `connect-src` is `'self'`. The renderer does not call the router or the local services; the main process does.

Unpackaged Electron loads Vite, and that page needs its own origin. `devCsp()` adds only that dev origin on port 5173 and its websocket. `cspFor` selects it only when the app is not packaged. The Vite plugin that swaps the meta policy is `apply: 'serve'`, so `vite build` keeps `APP_CSP`.

## Model text and documents

Chat renders model text through the markdown parser and `MarkdownView`. Raw HTML is escaped by React text nodes. The parser only recognizes a markdown link whose target is already http or https, and `safeHttpUrl` drops local hosts, numeric addresses, userinfo, `javascript:`, and `file:`. A link is a button. The click asks for confirmation, checks the URL again, then calls `shell:openExternal`. Docs and Voice put passages and replies through `SafeText`, which is a text node.

Recipe pages use the same confirmation path, and only after `externalOpenAllowed` accepts the GitHub URL.

## IPC

`channelAllowed` is an exact set of the channels the screens call, plus `local:event:` followed by one UUID. A channel that is not in that set never crosses the preload bridge, even if a main-process handler still exists. The registry wraps every handler and listener: a call is refused unless it comes from the app's own top-level page (`senderAllowed` in `ipcSender.ts`, checked against the same rule as navigation). A dropped HTML file or a frame would get the preload bridge but no answers. The window also ignores files dropped outside a drop zone, and `will-navigate` blocks any page that is not the app.

The local HTTP proxy accepts GET and POST only, only to the configured router port and services port, only on this PC's loopback interface, and only on the paths those two services document. `file:` and any other host or port are rejected. Headers are limited to content type and accept.

`script:run` accepts only the named scripts in `scriptArgs.ts`, and only the switches those scripts document. A TensorRT zip argument must be a `.zip` path that is not a forbidden folder.

File operations stay inside their own folders:

- Library delete and repair resolve the real path and refuse a symlink or junction. A target outside the models folder is deleted only when it is one of the known files (or that file plus `.part`).
- Import hashes the file the dialog returned only after the path walks back to a real file.
- Docs refuses a docs root or a collection folder that is a link, and refuses to delete a tree that contains one.
- Save-as names are a single path segment.
- `\\?\`, `\\.`, UNC, device names, alternate data streams, and control characters are rejected.
- Settings cannot point the models folder or the engine folder at the Windows directory, the app install directory, or a UNC share.
- `shell.openPath` is not used. The Copilot launcher starts only the two fixed executables under the per-user GitHub Copilot install, and only when each one is a regular file.

## Secrets and off-machine calls

Logs, the log drawer, doctor reports, the doctor clipboard, bench exports, Copilot install logs, chat export text, and service error bodies pass through `redactSecrets` before they are stored or shown. Settings have no token fields. The app does not start a crash reporter and does not write the process environment into those outputs. Programs the app starts never inherit tokens, keys or passwords from its environment (`childProcess.ts`): scripts, the router, the AI services and Doctor's file-hash check get none, and Copilot Build Mode gets only `COPILOT_GITHUB_TOKEN`. The builder applies the same rule to what it starts (`scriptEnv`): the repo scripts and the router they leave running get no token, and only Copilot gets `COPILOT_GITHUB_TOKEN`. `ELECTRON_RUN_AS_NODE`, which the app sets so its own binary runs the builder as Node, is passed on only to the contained Copilot launcher, which removes it before Copilot starts. Windows tools (PowerShell, taskkill, nvidia-smi) run by their full System32 path, and programs found on PATH run from the app's install folder, so a same-named program in the current folder can never run instead. PDFs are parsed with `isEvalSupported: false` and XFA off.

Main-process downloads accept https hosts under huggingface.co, hf.co, github.com, and githubusercontent.com. http is accepted only for loopback, which the download tests use. Redirects are checked again against that list. Catalog fetches and the engine download use the same check. Router, services, doctor, and monitor calls stay on loopback. winget is a local command. Update checks use the GitHub provider in electron-updater. The NVIDIA page is opened in the browser; the app does not fetch it.

## Updates and downloads

electron-updater is configured with `allowDowngrade` false and `autoDownload` false. A version that compares as older than the running app is refused before download and again before install. A version that does not parse is treated as a downgrade.

`azureSignOptions.publisherName` is Myron Jones, and it is set only when Azure Artifact Signing is configured: electron-builder writes it into the update config, and electron-updater then refuses any update whose Authenticode publisher is not Myron Jones. It is deliberately not set for unsigned builds (for example through `signtoolOptions.publisherName`), because electron-updater would then refuse every unsigned update. Versions are compared with full semver precedence, so a nightly of the version already installed counts as older. Once the running build's own signature is valid and its signer's common name is exactly `Myron Jones` (not "Not Myron Jones Inc"), install is refused unless the downloaded file has that same signer. While the running build is unsigned, Settings says updates are unsigned, and a downloaded-update toast says the same.

Engine and model downloads require a 64-character hex SHA-256 and are checked before the file is used. The engine zip is extracted by reading the central directory. Entries that are absolute, contain `..`, use a backslash, are encrypted, are symlinks, or write outside the destination are rejected.

## Dependencies

On 2026-12-01 `npm audit` in `app/` and in `builder/` reported 0 vulnerabilities, devDependencies included (the test runner and the packager), and `npm audit --omit=dev` reported 0 for what ships.

That took three changes to the tools, none of which is packaged:

| Package | Advisory | Fix |
| --- | --- | --- |
| tinypool, @vitest/mocker (via vitest 3) | [GHSA-5gmw-xhrv-c9v3](https://github.com/advisories/GHSA-5gmw-xhrv-c9v3), [GHSA-85c8-ppgw-ccpr](https://github.com/advisories/GHSA-85c8-ppgw-ccpr) (critical), [GHSA-82fw-gwwq-j7x9](https://github.com/advisories/GHSA-82fw-gwwq-j7x9), [GHSA-qxg6-89mg-rqv8](https://github.com/advisories/GHSA-qxg6-89mg-rqv8) | vitest 5.1.2 in `app/` and `builder/`. It no longer uses tinypool. |
| minimatch 9 and 10 (via electron-builder's app-builder-lib and @electron/universal), and 11.0.0 to 11.0.6 | [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249), [GHSA-cf2h-pxjq-68xw](https://github.com/advisories/GHSA-cf2h-pxjq-68xw) (quadratic compile time for long wildcard patterns, a regression in 11.0.0) | An npm override moves only the affected range (`>=7.0.0 <11.0.7`) to 11.0.10; no 10.x fix exists and electron-builder 26 still asks for 10.x. Each installer built with it was compared file by file with the one built before. |
| tar 7.5.22 to 7.x (via app-builder-lib and node-gyp) | [GHSA-25mm-r35j-6hgm](https://github.com/advisories/GHSA-25mm-r35j-6hgm) (sync extraction never completes after a failing entry) | An npm override moves `>=7.0.0 <8.0.5` to 8.0.5. No 7.x fix exists, and 7.5.21 and older carry 14 other advisories. tar 8 keeps the CommonJS build and the `create` / `extract` options the packager uses; a round trip through the copy app-builder-lib loads, and an installer compared file by file with the one before, both pass. |

vitest 3 had also been the only reason `esbuild` was installed, which `scripts/bundle-preload.mjs` needs to build the preload. It is now a declared devDependency, and `tests/buildPackaging.test.ts` fails if a build script imports a package `package.json` does not declare.

The packaged app also ships the builder CLI. Its production audit (`npm audit --omit=dev` in `builder/`) reports 0 vulnerabilities: zod is 4.6.7, past [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) (zod before 4.6.6 can exhaust memory while validating an oversized constrained collection).

Only what the main process loads ships in `app.asar`: `electron-updater`, `mammoth` and `pdfjs-dist` are the runtime dependencies. React, framer-motion, lucide-react and the font are compiled into the renderer bundle by Vite, so they are devDependencies and are not packed again (`tests/buildPackaging.test.ts` keeps `dependencies` equal to what `electron/` imports).

## Reporting a vulnerability

Use GitHub private vulnerability reporting on [kingjones30/surface-ultra-local-ai](https://github.com/kingjones30/surface-ultra-local-ai/security/advisories/new). Please include the app version, what you expected, and a way to reproduce the issue. Give the maintainer time to ship a fix before publishing the details.

## Packaging

Executables that ship inside third-party packages (Microsoft's MXC and ConPTY binaries, already signed by Microsoft, and the unsigned `winpty-agent.exe`) are excluded from signing by `win.signExts`, so nothing that is not the app is ever signed as Myron Jones. The staged Copilot Build Mode keeps only Windows Arm64 binaries and drops debug symbols (`.pdb`). A previous build in `dist/` is never packed into the next one. The repo folders the installer carries ship only files git would track (`repoFiles` mirrors `.gitignore`), so a local build never packs Python caches, which record the full path of the PC that compiled them, or logs, weights, `.env` files or keys. The built installer was diffed against `git ls-files`: nothing extra, nothing missing.

Electron fuses are set in the executable before it is signed (`electronFuses`). Measured on the packaged app:

| Fuse | Setting | Measured |
| --- | --- | --- |
| EnableEmbeddedAsarIntegrityValidation, OnlyLoadAppFromAsar | on | Changing one byte of `app.asar` stops the app at launch: `Integrity check failed for asar archive`. Authenticode does not cover `app.asar`, and a per-user install folder is writable by any program the user runs. |
| EnableNodeOptionsEnvironmentVariable | off | `NODE_OPTIONS=--require probe.cjs` is ignored (node.exe, the control, loads the probe). |
| EnableNodeCliInspectArguments | off | `Super Ultra.exe --inspect` starts the app with no debugger port. |
| EnableCookieEncryption | on | |
| RunAsNode | on | Required: Build Mode and Doctor run the builder CLI as this binary with `ELECTRON_RUN_AS_NODE=1`. In that mode the binary is a full Node runtime, `--inspect` included (measured), so any program running as the user can run a script with it. Turning this off needs a separate Node runtime for the builder and for the launcher it starts inside the container. |

Update failures reach Settings and the console as one line (`updateErrorText`). electron-updater's HTTP errors otherwise carry the whole response, headers and cookies included.
