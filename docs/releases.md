# Releases and auto-update

This page explains how the app and the AI engine are built, signed and delivered, and how an installed copy keeps itself and its recipes up to date.

## Channels

| Channel | Who gets it | Built by | Release tag and version |
|---|---|---|---|
| Stable (`latest`) | Everyone, by default | `weekly.yml` | `v<x.y.z>`, for example `v1.0.6` |
| Nightly | Owners who switch in Settings | `nightly.yml` | `v<next x.y.z>-nightly.<yyyymmdd>.<run>`, for example `v1.0.6-nightly.20261130.57` |
| Native beta | Everyone who installs the native app (`native/`) while it is a beta | `native-beta.yml` | one fixed pre-release, `native-beta`; the version is in `native/VERSION`, for example `2.0.0-beta.1` |
| Engine (not an app channel) | Downloaded by the app's AI engine screen | `engine.yml` | `engine-<llama build>[-<revision>]`, for example `engine-12974-2` |

Stable is the default. Nightly is fresher and may break; switching back to Stable keeps you on the last stable build until the next weekly release is newer.

The version comes from the tags, not from a commit: the next stable version is the newest `v<x.y.z>` tag plus one patch (or `app/package.json`'s version when that is higher, for a manual minor or major bump). A nightly is a pre-release of that next stable version, so it always sorts above the stable build you have and below the next one. The tag is the version itself because the updater reads the channel (`nightly`) from it. `.github/scripts/Get-ReleaseVersion.ps1` does this and `.github/scripts/Test-ReleaseVersion.ps1` tests it.

## How the release builds are protected

- Every action is pinned to a full commit SHA (the version is in a comment); Dependabot proposes updates weekly.
- Each release workflow has two jobs. The **build** job (tests, build, signing) has a read-only token, and the checkout does not keep the token on disk. The **publish** job runs no project code: it downloads the built files and creates the release, and it is the only job that can write.
- The Azure signing credentials are only in the one step that packages and signs. `npm ci` and the app build run in earlier steps without them, and electron-builder does not rebuild native modules.
- Multi-command PowerShell steps stop on the first failing command (`$PSNativeCommandUseErrorActionPreference`), so a failing typecheck or lint cannot hide behind a passing test run.
- Release workflows never use the dependency cache, and each workflow runs one at a time (`concurrency`).
- CodeQL (`codeql.yml`) scans the TypeScript, Python and workflow code on every push to `main`, on pull requests and weekly.

## What each workflow does and when

All builds run on GitHub's hosted Windows on Arm64 runner (`windows-11-arm`). The publish jobs run on `ubuntu-latest`. No secret value is ever printed to a log.

### `ci.yml` — every push and pull request

Four jobs: the app (typecheck, lint, tests, then an unsigned installer build with Copilot Build Mode staged, checked to be inside the package), Copilot Build Mode (typecheck and tests), the scripts (every PowerShell file parses, every Python file compiles, the release version tests pass), and the AI services (the pinned `services/requirements.txt` installed, then the HTTP guard and error-answer tests, which need no model files). It publishes nothing.

### `engine.yml` — manual, or when the engine pin changes

Runs when started by hand, or when a push to `main` changes `scripts\Build-LlamaCpp.ps1`.

1. Reads the pinned llama.cpp build number and commit, and the engine revision, from the build script. The tag is `engine-<build>`, or `engine-<build>-<revision>` when `$engineRevision` is set. If that release already exists, it stops: **an engine release is never replaced**, because installed apps carry its SHA-256 and new bytes under the same tag would make their engine download fail its check. A new pin makes a new tag; a rebuild of the same pin (new build flags or patches) raises `$engineRevision`.
2. Installs pinned CMake and Ninja wheels with pip.
3. Reads the CUDA 13.5 `windows-arm64` redistributable components the build needs (among them `cuda_nvcc`, `cuda_cudart`, `cccl` and `libcublas`) from NVIDIA's `redistrib_13.5.*.json` manifest, checks each SHA-256, and merges them into one CUDA folder.
4. Builds the pinned llama.cpp CUDA engine with `scripts\Build-LlamaCpp.ps1 -Portable`, which copies NVIDIA's CUDA runtime DLLs (`cudart64_13.dll`, `cublas64_13.dll`, `cublasLt64_13.dll`, NVIDIA redistributables) and the Visual C++ runtime DLLs (Microsoft redistributables) next to the binaries and stops if they are missing: `ggml-cuda.dll` links cuBLAS, so a PC without a CUDA toolkit cannot start the engine without them. It then starts `llama-server --version` with only Windows' own folders on PATH and stops if a DLL is missing. From `engine-12974-2` on everything is in the zip (about 300 MB). `engine-12613` did not carry the CUDA DLLs, and `engine-12974` needed OpenSSL's DLLs (it was built with OpenSSL); do not use either on a PC without build tools.
5. Signs `llama-server.exe`, `llama-bench.exe`, `llama-perplexity.exe`, `llama-quantize.exe` and the `llama`, `ggml` and `mtmd` DLLs with the same Azure Artifact Signing account as the app, using a pinned version of the `TrustedSigning` PowerShell module. NVIDIA's CUDA DLLs are already signed by NVIDIA and are left alone.
6. Zips the engine with `app\scripts\Package-Engine.ps1` and publishes release `engine-<build>` with the zip and an `engine.json` holding `url`, `sha256`, `build` and `commit`.

### `nightly.yml` — every night at 06:00 UTC, and manual

1. If nothing changed on `main` since the last nightly, the scheduled run stops. A manual run always builds.
2. Installs dependencies, then runs typecheck, lint and tests.
3. Writes the newest engine release's `url` and `sha256` (checked: an HTTPS download from this repository's releases and 64 hex characters) and the GitHub `owner/repo` into `brand.json` for this build only; nothing is committed.
4. Sets the nightly version, stages Copilot Build Mode, builds on the `nightly` update channel, and signs when signing is configured.
5. Publishes the pre-release. Only the last 7 nightlies are kept; older ones are deleted.

### `weekly.yml` — every Monday at 08:00 UTC, and manual

1. Works out the next stable version from the tags. If nothing changed since the last stable release, the scheduled run stops.
2. Installs dependencies, then runs typecheck, lint and tests.
3. Writes the engine and repo into `brand.json` for this build, as the nightly does.
4. Stages Copilot Build Mode, builds on the stable (`latest`) update channel, signs when signing is configured, and publishes release `v<x.y.z>` with notes listing the commits since the last stable release. The release also carries a copy of the installer named `Super-Ultra-Setup.exe`, so `releases/latest/download/Super-Ultra-Setup.exe` always gets the newest stable installer, and its notes start with an Install section that links that file. The updater still uses the versioned file that `latest.yml` names.

### `native-beta.yml` — manual

Builds the native app in `native/`.

1. Reads the version from `native/VERSION` and stops when it is already published.
2. Compiles, runs the tests, signs the programs and then the installer, and looks into the finished installer (`native/tools/release.ps1`). Without the signing settings it stops: the native app accepts signed updates only. The sign-in is taken out of the environment before anything is built or tested, and only the signing call gets it.
3. Puts the installer and `native-update.json` into the pre-release `native-beta`, the installer first. The last 3 betas are kept.

The standard app never sees this release: Stable reads the release marked latest, and Nightly skips tags that are not a version.

If the signing secrets or variables are missing, the nightly and weekly workflows still build and publish — unsigned — and the release notes say “unsigned build: Windows may warn”.

## How auto-update works

The installed app uses `electron-updater` with the GitHub provider. The owner and repo come from `repoUrl` in `app\brand.json`, which the release workflows fill from `github.repository` for each build.

- On start, every few hours while it stays open (when the last check is 4 hours old, never during a download), and when you press **Check now** in Settings → Updates, the app checks the channel you picked: **Stable (weekly)** reads the `latest` channel file, **Nightly** reads the `nightly` channel file.
- Settings → Updates shows the channel switch, a **Check now** button, download progress, the last-checked time and the current version.
- A found update downloads in the background (only the changed blocks when the previous installer is still in the updater's cache). When it is ready, a toast offers **Restart now** or **Later**. Restart installs it silently, with no installer screens, and reopens the app on the new version. With Later, it installs silently the next time you close the app. You never run the installer again to update.
- Before either install, the update passes the same checks as when it downloaded: never an older version, and, once signing is on, signed by Myron Jones. electron-updater's own install-on-quit stays off, because it would also install a download the app refused.
- Once signing is on, only updates signed by publisher **Myron Jones** are accepted: the Windows signature check enforces the publisher recorded at build time. While builds are unsigned there is no publisher to check against, so the app says plainly in Settings that updates are unsigned.

### Engine updates

An app update does not replace the AI engine by itself. Each app build carries the newest engine release's `url` and `sha256` in `brand.json`. When the engine on the PC is one the app installed, and it is a different release, **Engine** and **Dashboard** offer **Update the engine**.

- **How the app knows the installed release.** The app writes `engine-source.json` next to the engine when it installs one. Engines installed before that file existed are identified by the SHA-256 of the `engine.zip` they left behind. An engine you built or brought yourself has neither, so it is never replaced.
- **The engine keeps running while the new one downloads.** The new release downloads, is checked (SHA-256) and unpacks into `.engine-update` inside the engine folder. The app then runs its `llama-server --version` there.
- **The stop.** Only after that check does the app stop the router, and only one these scripts started (`Stop-Local-Models.ps1` and its saved PID). It swaps the files and starts the router again. If a router on the port was started some other way, the update stops without changing anything.
- **What stays.** Each replaced file is kept as `<name>.old-update` until the new engine starts. If the new engine does not start, the previous files go back. Files in the folder that are not part of the engine are left alone.
- **Files still in use.** A replaced file that a running engine still holds open, from a benchmark for example, is removed by the next update check.
- **When it is refused.** A build in progress refuses the update.

## The installer

`Super-Ultra-Setup-<version>.exe` has three screens: Welcome (**Install**) → Installing → Finish (**Start Super Ultra now**). It installs for the current Windows account under `%LOCALAPPDATA%\Programs`, so it needs no administrator rights and asks neither who to install for nor where. A copy installed earlier for all users is updated in place instead. The screens use the app's logo and colours (`app/build/installerSidebar.bmp` and `installerHeader.bmp`, drawn by `app/scripts/make-installer-art.ps1`) and stay sharp at 125–200% display scaling. `app/build/installer.nsh` holds these additions to electron-builder's installer.

On the first start after an install or an update, the app brings its own copy of the bundled scripts, recipes and Copilot Build Mode (in its data folder, under `repo`) up to date. It copies only the files that changed: the small ones before the window opens, Build Mode's packages in the background once the window is on screen. A file that cannot be copied is tried again on the next start. What happened is in **Logs** and in `logs\repo-copy.log` in the app's data folder (`%APPDATA%\super-ultra`).

### Live recipes

On start, and on **Check now**, the app also fetches `recipes/catalog.json` from the repo's `main` branch (`raw.githubusercontent.com`). The reply is validated against the catalog shape the bundled copy uses. If it is newer than the bundled copy it is kept and used, and the Models screen says “Recipes updated <date>”. If the fetch fails or the shape is wrong, the bundled copy stays in use. Updates and this recipe fetch (plus GitHub, Hugging Face and winget sources used elsewhere) are the app's only network calls.

## The owner's one-time signing setup

Code signing uses Azure Artifact Signing (formerly Trusted Signing). Set this up once:

1. In the Azure portal, create an **Azure Artifact Signing account** on the **Basic** plan in a supported region.
2. Complete **Individual** identity validation for the account.
3. Create a **Public Trust** certificate profile on the account.
4. Register an app (Microsoft Entra ID app registration) and give its service principal the **Trusted Signing Certificate Profile Signer** role on the signing account.
5. In the GitHub repo, add three **secrets** (Settings → Secrets and variables → Actions → Secrets): `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` (from the app registration).
6. Add three **variables** (same page, Variables tab): `AZURE_SIGNING_ENDPOINT` (the account endpoint for its region), `AZURE_SIGNING_ACCOUNT` (the signing account name) and `AZURE_SIGNING_PROFILE` (the certificate profile name).
7. Recommended: in Settings → Environments, open the `release` environment (the release build jobs create it on their first run), limit its deployment branches to `main`, and move the three secrets from step 5 into it. Then only builds of `main` can sign. Give the app registration's service principal no role other than the signer role from step 4.

The app build reads the three variables in `app\electron-builder.config.cjs` and only then sets `win.azureSignOptions` (publisher “Myron Jones”). The credentials in the secrets are read by Microsoft's signing module at signing time; they are never written into the repo, the config or any log. With the variables unset, local builds such as `npm run dist` stay unsigned and still succeed.

Copyright (c) 2026 King Jones. This project is not affiliated with or endorsed by Microsoft or NVIDIA.
