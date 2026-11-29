# Releases and auto-update

This page explains how the app and the AI engine are built, signed and delivered, and how an installed copy keeps itself and its recipes up to date.

## Channels

| Channel | Who gets it | Built by | Version shape |
|---|---|---|---|
| Stable (`latest`) | Everyone, by default | `weekly.yml` | `v<version>`, for example `v1.0.1` |
| Nightly | Owners who switch in Settings | `nightly.yml` | `<version>-nightly.<yyyymmdd>`, for example `1.0.1-nightly.20261129` |
| Engine (not an app channel) | Downloaded by the app's AI engine screen | `engine.yml` | Release tag `engine-<llama build>`, for example `engine-12613` |

Stable is the default. Nightly is fresher and may break; switching back to Stable keeps you on the last stable build until the next weekly release is newer.

## What each workflow does and when

All workflows run on GitHub's hosted Windows on Arm64 runner (`windows-11-arm`). Actions are pinned to major versions, and no secret value is ever printed to a log.

### `ci.yml` — every push and pull request

Installs dependencies, then runs typecheck, lint and tests, and finishes with an unsigned build. It publishes nothing.

### `engine.yml` — manual, engine changes, weekly

Runs when started by hand, when a push to `main` changes `scripts\Build-LlamaCpp.ps1`, and every Monday at 04:00 UTC.

1. Installs CMake and Ninja with pip.
2. Reads the CUDA 13.5 `windows-arm64` redistributable components the build script lists (among them `cuda_nvcc`, `cuda_cudart`, `cccl` and `libcublas`) from NVIDIA's `redistrib_13.5.*.json` manifest at run time, checks each SHA-256, and merges them into one CUDA folder.
3. Builds the pinned llama.cpp CUDA engine with `scripts\Build-LlamaCpp.ps1`.
4. Signs the engine: `llama-server.exe`, `llama-bench.exe`, `llama-perplexity.exe` and the `llama`, `ggml` and `mtmd` DLLs it builds, using the same Azure Artifact Signing account as the app and the `TrustedSigning` PowerShell module. NVIDIA's CUDA DLLs are already signed by NVIDIA and are left alone.
5. Zips the engine with `app\scripts\Package-Engine.ps1` and publishes a GitHub Release `engine-<llama build>` holding the zip and an `engine.json` with `url`, `sha256`, `build` and `commit`.

### `nightly.yml` — every night at 06:00 UTC, and manual

1. If nothing changed on `main` since the last nightly, the release is skipped.
2. Installs dependencies, then runs typecheck, lint and tests.
3. Downloads the latest `engine.json` release and writes its `url` and `sha256` into `brand.json` (`engineUrl`, `engineSha256`) — and the GitHub `owner/repo` into `repoUrl` — for this build only; nothing is committed back.
4. Sets the version to `<package version>-nightly.<yyyymmdd>`, builds on the `nightly` update channel, and signs when signing is configured.
5. Publishes a pre-release `nightly-<yyyymmdd>`. Only the last 7 nightlies are kept; older ones are deleted.

### `weekly.yml` — every Monday at 08:00 UTC, and manual

1. Installs dependencies, then runs typecheck, lint and tests.
2. Reads the latest `engine.json` into `brand.json` for this build, as the nightly does.
3. Bumps the patch version, commits that bump to `main`, and generates release notes from the commits since the last weekly tag.
4. Builds on the stable (`latest`) update channel, signs when signing is configured, and publishes a normal release `v<version>`.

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

The app build reads the three variables in `app\electron-builder.config.cjs` and only then sets `win.azureSignOptions` (publisher “King Jones”). The credentials in the secrets are read by Microsoft's signing module at signing time; they are never written into the repo, the config or any log. With the variables unset, local builds such as `npm run dist` stay unsigned and still succeed.

Copyright (c) 2026 King Jones. This project is not affiliated with or endorsed by Microsoft or NVIDIA.
