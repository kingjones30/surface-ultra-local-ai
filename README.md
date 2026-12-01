# Surface Laptop Ultra: Local AI Recipes

The Surface Laptop Ultra runs capable chat, vision and speech models entirely on the laptop: no account, no uploads, and nothing leaves the PC. Measured on this machine, a code edit generates at 126.4 tok/s (MiniCPM-V 4.7 with its DSpark draft) and prompts are read at up to 3,230 tok/s (Flint on the CUDA build), all through one local router that the GitHub Copilot app talks to like any other model provider.

Every speed and size below was measured on this hardware (RTX Spark N1X, driver 621.24) with llama.cpp's own timings. This page is the map; the detail lives in [docs/hardware.md](docs/hardware.md), [docs/copilot.md](docs/copilot.md) and [docs/npu.md](docs/npu.md).

## What runs on it

One chat model is loaded on the GPU at a time (25–35 GB each; see [docs/hardware.md](docs/hardware.md)). The router loads whichever model a request names and unloads the previous one. Speeds are generation speeds for the chosen configuration of each recipe.

| Model | Good at | Generation speed (measured) | Memory | Vision | Recipe |
|---|---|---|---|---|---|
| Flint NVFP4 | Copilot's built-in model, faster (runs in Copilot, not the router) | 87–102 tok/s (CUDA, 2048 batch; 3,435-token prompt test) | ~33 GB at 256K context | No | [Flint](docs/recipes/flint.md) |
| Qwen3.8-27B fast | Dense general chat and editing | short chat 46–52 tok/s (DFlash2 draft) | 35–36 GB at 128K | No | [Qwen3.8-27B](docs/recipes/qwen3.8-27b.md) |
| Nemotron 3.5 Lightning fast | Fastest plain generation (hybrid MoE, ~3B active) | code edit 117 tok/s (MTP, 2 drafted tokens) | 26.5 GB at 256K | No | [Nemotron 3.5 Lightning](docs/recipes/nemotron-3.5-lightning.md) |
| Muse Glimmer 30B fast | Vision plus fast prompt reading | code edit 56.9 tok/s (NVFP4 + DFlash, 15 tokens) | 28.1 GB at 128K | Yes | [Muse Glimmer 30B](docs/recipes/muse-glimmer-30b.md) |
| Inkling 2 Mini fast | Compact vision MoE, original NVFP4 experts kept | code edit 36.9 tok/s (n-gram drafting) | 35–36 GB at 128K | Yes | [Inkling 2 Mini](docs/recipes/inkling-2-mini.md) |
| Inkling 2 Mini lossless | Same model, near-lossless weights | code edit 26.1 tok/s (Q8_K_XL, no drafting) | 40–41 GB at 128K | Yes | [Inkling 2 Mini](docs/recipes/inkling-2-mini.md) |
| MiniCPM-V 4.7 fast | Vision, strong code-edit drafting, instruct mode | code edit 126.4 tok/s (DSpark, 3 drafted tokens) | ~34.5 GB at 256K with draft | Yes | [MiniCPM-V 4.7](docs/recipes/minicpm-v-4.7.md) |
| MiniCPM-V 4.7 thinking | Same file as fast, reasoning on | code edit 126.4 tok/s (DSpark, 3 drafted tokens) | ~34.5 GB at 256K with draft | Yes | [MiniCPM-V 4.7](docs/recipes/minicpm-v-4.7.md) |
| Gemma 4 26B-A4B fast | Best all-round quality of the Gemmas, vision | prose 87.3, code edit 285.8 tok/s (n-gram + MTP 2) | 24.4 GB at 256K | Yes | [Gemma 4](docs/recipes/gemma-4.md) |
| Gemma 4 12B fast | Dense mid-size, vision (build the file yourself for now) | prose 59.1, code edit 298.5 tok/s (n-gram + MTP 3) | 16.9 GB at 256K | Yes | [Gemma 4](docs/recipes/gemma-4.md) |
| Gemma 4 E4B fast | Small and fastest, vision (build the file yourself for now) | prose 107.3, code edit 475.8 tok/s (n-gram + MTP 3) | 8.6 GB at 128K | Yes | [Gemma 4](docs/recipes/gemma-4.md) |
| Gemma 4 31B fast | Strongest Gemma 4 (dense), vision | prose 31.7, code edit 136.8 tok/s (n-gram + MTP 3) | 38.1 GB at 256K | Yes | [Gemma 4 31B](docs/recipes/gemma-4-31b.md) |
| Qwen3.6-35B-A3B fast | General coding and chat, NVIDIA NVFP4 experts, vision | prose 87.9, code edit 146.3 tok/s (DFlash, 4 drafted tokens) | 31.3 GB at 256K | Yes | [Qwen3.6-35B-A3B](docs/recipes/qwen3.6-35b-a3b.md) |
| Qwen3.6-35B-A3B thinking | Same model file, reasoning on | prose 88.4, code edit 106.2 tok/s (MTP 2 + n-gram) | 30.1 GB at 256K | Yes | [Qwen3.6-35B-A3B](docs/recipes/qwen3.6-35b-a3b.md) |
| Ornith 1.5 35B fast | Reasoning coder (Qwen3.6-based MoE), thinking off, vision | prose 82.4, code edit 153.4 tok/s (DFlash, 4 drafted tokens) | 31.6 GB at 256K | Yes | [Ornith 1.5](docs/recipes/ornith-1.5.md) |
| Ornith 1.5 35B thinking | Same files, reasoning on | prose 87.7, code edit 109.3 tok/s (n-gram + DFlash 4) | 31.6 GB at 256K | Yes | [Ornith 1.5](docs/recipes/ornith-1.5.md) |
| Ornith 1.5 9B fast | Small dense coder at Q8_0, thinking off, vision | prose 47.9, code edit 122.0 tok/s (n-gram + DFlash 5) | 24.5 GB at 256K | Yes | [Ornith 1.5](docs/recipes/ornith-1.5.md) |
| Ornith 1.5 9B thinking | Same files, reasoning on | prose 47.9, code edit 122.0 tok/s (n-gram + DFlash 5) | 24.5 GB at 256K | Yes | [Ornith 1.5](docs/recipes/ornith-1.5.md) |
| GLM-4.7-Flash fast | Agentic coder at Q8_0, text only | prose 48.0, code edit 83.0 tok/s (n-gram drafting) | 38.3 GB at 200K | No | [GLM-4.7-Flash](docs/recipes/glm-4.7-flash.md) |
| GLM-4.7-Flash thinking | Same file, reasoning on | prose 48.0, code edit 83.0 tok/s (n-gram drafting) | 38.3 GB at 200K | No | [GLM-4.7-Flash](docs/recipes/glm-4.7-flash.md) |

Notes: Flint is served by Copilot itself (play button in Copilot), not by the router. The two MiniCPM-V 4.7 presets share one model file and differ only in reasoning on/off; the two Inkling presets share one recipe page. Each `-thinking` preset (Qwen3.6, Ornith 1.5, GLM-4.7-Flash) uses the same model file as its `-fast` twin with reasoning on; the Qwen3.6 and Ornith 35B thinking presets add n-gram drafting, which is fastest on reasoning text.

## Quick start

From the repo root in PowerShell (the example uses MiniCPM-V 4.7 fast; swap the recipe id for any other):

```powershell
.\scripts\Setup.ps1                                       # check this PC and write config\settings.json
.\scripts\Build-LlamaCpp.ps1                              # build the pinned CUDA llama.cpp (first run takes a while)
.\scripts\Get-Model.ps1 -Recipe minicpm-v-4.7-fast        # download the model files (resumed, SHA-256 checked)
.\scripts\Start-Local-Models.ps1                          # start the router on 127.0.0.1:9930 (no model loaded yet)
.\scripts\Add-Copilot-Provider.ps1 -Recipe minicpm-v-4.7-fast  # register it in Copilot (close Copilot first)
# then pick "MiniCPM-V 4.7 fast" in the GitHub Copilot app
```

List the recipes with `.\scripts\Get-Model.ps1 -List`. Stop the router with `.\scripts\Stop-Local-Models.ps1` (it stops only the PID it saved). Full wiring detail: [docs/copilot.md](docs/copilot.md).

## How it fits together

```mermaid
flowchart LR
    A["GitHub Copilot app"] -->|"OpenAI-compatible requests"| B["Local router<br/>127.0.0.1:9930"]
    B -->|"loads one at a time"| C["RTX Spark GPU<br/>one chat model loaded"]
    D["NVIDIA NPU (DLA)"] --> E["Speech + search services<br/>run beside the GPU model"]
```

Copilot sends requests to one router. The router loads the named model on the GPU, unloads it when another is picked, and answers over an OpenAI-compatible API. Speech and search run on the NPU at the same time, so they never take GPU memory from the chat model.

## Copilot, supercharged

With a local provider added, Copilot's chat, edits and agent mode run on your own model: same interface, private by construction, and fast enough for agent loops because the prompt is cached between turns (turn 2 of a check reused 2,216 of 2,239 prompt tokens and answered in 0.63 s). [docs/copilot.md](docs/copilot.md) explains the router, what the setup script writes, vision and tool-call support, and how to undo it all.

Local models handle tool calls too (a live `get_weather` call, correct image reading), so the recommended MCP servers, skills and plugins in [docs/copilot-tools.md](docs/copilot-tools.md) work with the local router, not only with cloud models: document conversion, browser control, desktop control and current library docs, with no accounts needed for the starter set.

## Beyond the GPU: the NPU

The laptop's NVIDIA NPU (a Deep Learning Accelerator) runs speech and search while the GPU is busy chatting. Headlines: speech-to-text at 1.59% word error rate on LibriSpeech test-clean at 69× real time (IBM Granite Speech 5.0 470M, encoder on the NPU), text-to-speech with a 0.66% round-trip word error rate (Supertonic-3), and NVIDIA's Nemotron-3-Embed-1B retrieving best of the tested embedders on BEIR SciFact (nDCG@10 0.846). How each model was fitted onto the NPU, with the full tables: [docs/npu.md](docs/npu.md).

## Requirements

- **Hardware:** Surface Laptop Ultra with the NVIDIA RTX Spark N1X (Blackwell RTX GPU, 20-core Arm CPU, NVIDIA NPU). See [docs/hardware.md](docs/hardware.md).
- **OS:** Windows 11 on Arm64 (measured on Windows 11 Pro ARM64, build 28000).
- **Driver:** NVIDIA driver 621.24 — the version every number here was measured with.
- **Disk:** roughly 25–40 GB per recipe in use; `Setup.ps1` warns when free space drops below 45 GB. Download one recipe at a time if space is tight.
- **For the build:** Visual Studio 2022 Build Tools (Arm64), CUDA 13.5 for Windows on Arm64, CMake, Ninja and git — `Build-LlamaCpp.ps1` prints what is missing. Python 3 is needed only for `Add-Copilot-Provider.ps1`.
- **GitHub Copilot app** for the Copilot wiring (any plan; the local providers need no API key).

## Contributing and licence

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to add a recipe and the benchmark rules. This repository's scripts and docs are MIT licensed — see [LICENSE](LICENSE) (Copyright (c) 2026 King Jones).

---

An independent project by King Jones. Not affiliated with or endorsed by Microsoft or NVIDIA. Model weights belong to their publishers and are downloaded from them; none are included in this repository.
