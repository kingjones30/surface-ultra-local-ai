# Releases and auto-update

This page explains how the app and the AI engine are built, signed and delivered, and how an installed copy keeps itself and its recipes up to date.

## Channels

| Channel | Who gets it | Built by | Release tag and version |
|---|---|---|---|
| Stable (`latest`) | Everyone, by default | `weekly.yml` | `v<x.y.z>`, for example `v1.0.6` |
| Nightly | Owners who switch in Settings | `nightly.yml` | `v<next x.y.z>-nightly.<yyyymmdd>.<run>`, for example `v1.0.6-nightly.20261130.57` |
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
4. Stages Copilot Build Mode, builds on the stable (`latest`) update channel, signs when signing is configured, and publishes release `v<x.y.z>` with notes listing the commits since the last stable release. The release also carries a copy of the installer named `Super-Ultra-Setup.exe`, so `releases/latest/download/Super-Ultra-Setup.exe` (the README's download link) always gets the newest stable installer. The updater still uses the versioned file that `latest.yml` names.
5. Calls `release-download.yml`, which adds an Install section with the download link to the top of the notes.

### `release-download.yml` — called by the weekly release, and manual

For a stable release tag (`v<x.y.z>`, never a pre-release), it makes sure the release has `Super-Ultra-Setup.exe`, a byte-for-byte copy of `Super-Ultra-Setup-<x.y.z>.exe` (checked against the release's SHA-256), and an Install section at the top of its notes. Both steps are skipped when they are already done. Run it by hand to repair a release; it was first run on `v1.0.0`, which was published before the plain-named copy existed. Like the publish jobs it runs no project code, and it is the only job in the workflow that can write.

If the signing secrets or variables are missing, the nightly and weekly workflows still build and publish — unsigned — and the release notes say “unsigned build: Windows may warn”.

## How auto-update works

The installed app uses `electron-updater` with the GitHub provider. The owner and repo come from `repoUrl` in `app\brand.json`, which the release workflows fill from `github.repository` for each build.

- On start, and when you press **Check now** in Settings → Updates, the app checks the channel you picked: **Stable (weekly)** reads the `latest` channel file, **Nightly** reads the `nightly` channel file.
- Settings → Updates shows the channel switch, a **Check now** button, the last-checked time and the current version.
- A found update downloads in the background. When it is ready, a slide-in toast appears — “Update ready — restart to install” — and Settings offers the same restart. Nothing installs without you restarting.
- Once signing is on, only updates signed by publisher **King Jones** are accepted: the Windows signature check enforces the publisher recorded at build time. While builds are unsigned there is no publisher to check against, so the app says plainly in Settings that updates are unsigned.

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

The app build reads the three variables in `app\electron-builder.config.cjs` and only then sets `win.azureSignOptions` (publisher “King Jones”). The credentials in the secrets are read by Microsoft's signing module at signing time; they are never written into the repo, the config or any log. With the variables unset, local builds such as `npm run dist` stay unsigned and still succeed.

Copyright (c) 2026 King Jones. This project is not affiliated with or endorsed by Microsoft or NVIDIA.
