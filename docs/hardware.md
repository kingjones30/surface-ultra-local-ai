# The machine, as measured

This page describes the Surface Laptop Ultra hardware these recipes were measured on, and what that hardware means for choosing and running models. Everything here comes from the original measurements (2026-11-21/22); where something was not measured, it says so.

## The hardware

| Part | What it is |
|---|---|
| GPU | NVIDIA RTX Spark N1X: 6,144-core Blackwell RTX GPU, compute capability 12.1 |
| CPU | 20-core Arm CPU |
| NPU | NVIDIA NPU: a Deep Learning Accelerator (DLA), device version 2 (Jetson Orin generation), seen by Windows as a second adapter of the NVIDIA display driver (`ACPI\NVDA200A`) |
| Memory | Shared between CPU and GPU; the GPU can use about 51.8 GB of it |
| OS | Windows 11 on Arm64 (test machine: Windows 11 Pro ARM64, build 28000) |
| Driver | NVIDIA driver 621.24 (ships the NPU runtime: `nvcudla.dll`, `nvdla_runtime.dll`) |
| Chat software | llama.cpp CUDA build for Arm64 (see [building-llama-cpp.md](building-llama-cpp.md)) |
| Copilot | GitHub Copilot app (custom local providers; see [copilot.md](copilot.md)) |

The shared memory is the single most important fact on this page. There is no separate pool of video memory to budget against: the GPU's roughly 51.8 GB is also the machine's working memory, shared with Windows, the CPU services and anything else running.

## What that means for model choice

**One chat model at a time.** Each recipe's loaded footprint is 25–35 GB at its tested context (26.5 GB for Nemotron 3.5 Lightning at 256K, 28.1 GB for Muse Glimmer 30B at 128K, 35–36 GB for Qwen3.8-27B at 128K, about 34.5 GB for MiniCPM-V 4.7 with its draft at 256K, 35–36 GB for Inkling 2 Mini fast and 40–41 GB for the lossless preset). Two do not fit alongside Windows and the services, so the router loads one model, and picking another unloads the first (first reply after a switch: about 28 s). NPU and CPU services run beside whichever chat model is loaded; they do not take GPU memory, though NPU latency roughly doubles while the GPU is generating (shared memory bandwidth).

**Why NVFP4 matters on Blackwell.** Blackwell has FP4 tensor cores, and the build enables them (`121a-real`). Models that keep their original NVFP4 weights read prompts much faster on those cores: on the same binary, Muse Glimmer 30B in NVFP4 generated 6–14% faster than its Q4_K_M form and read prompts about 1.8× faster (1,419–1,514 vs 802–804 tok/s), at a similar file size. The catch is faithfulness: re-quantizing weights to NVFP4 yourself can zero small weights, so the recipes use files that keep the checkpoint's own NVFP4 weights and per-expert scales (see the [Inkling 2 Mini recipe](recipes/inkling-2-mini.md) for the full reasoning).

**MoE vs dense speed.** A mixture-of-experts model only activates a few billion parameters per token, so it generates fast for its size: Nemotron 3.5 Lightning (about 3B active of 30B total) reaches 109–117 tok/s with its MTP draft, and MiniCPM-V 4.7 (3B active) reaches 126.4 tok/s on a code edit with its DSpark draft. A dense model runs every parameter on every token, so generation is limited by memory bandwidth and a good draft matters more: dense Qwen3.8-27B goes from 12–13 tok/s with no draft to 42–52 tok/s with its DFlash2 draft, and dense Muse Glimmer 30B from 16.4 tok/s plain to 56.9 tok/s on a code edit with DFlash. Looped designs break the simple rule: Inkling 2 Mini has only about 5.4B effective active parameters per token, but each token takes 48 layer passes in llama.cpp's looped implementation, so it generates at 36.9 tok/s on a code edit rather than MoE headline speeds.

## Windows on Arm setup notes

Five setup steps turned a stock Windows-on-ARM PC into a fast llama.cpp host; skipping any one silently costs speed or breaks things.

1. **Allow the unsigned llama.cpp binaries.** Smart App Control blocks them (`llama-server.exe` exits with `0xC0E90002`). Fix: Windows Security › App & browser control › Smart App Control › Off. Binaries signed by a trusted publisher run with it on.
2. **Use the CUDA build, not Vulkan.** The winget llama.cpp package is the Vulkan Arm64 build; on this GPU CUDA generated about 50% faster (Flint in `llama-bench`: 69 → 106 tok/s). `Build-LlamaCpp.ps1` builds the pinned CUDA build; see [building-llama-cpp.md](building-llama-cpp.md).
3. **Point apps at the CUDA server.** Copilot looks for `llama-server` on PATH, or in the `LLAMACPP_SERVER_PATH` user variable. Set that variable to the CUDA `llama-server.exe`, then fully restart Copilot.
4. **Defuse the `python.exe` alias.** The WindowsApps `python.exe` stub silently installs the newest Python when anything calls `python`. Put a real Python (a uv venv) ahead of `WindowsApps` in the user PATH and set `UV_PYTHON_PREFERENCE=only-managed`.
5. **Keep tools out of AppData when installing from a packaged app.** Shells started by an MSIX app can have AppData writes redirected into the app's private storage, which other apps cannot see. Installing into non-AppData folders (and starting GUI apps outside the container) avoids the trap.

## Power and sleep

- **Modern Standby stalls NPU work.** With the default power plan the laptop enters Modern Standby after 5 idle minutes on AC (3 on battery). An NPU job in flight then freezes — one evaluation stalled for 41 minutes, and the driver logged `nvlddmkm` event 153 errors. On Modern Standby only a display-required power request blocks the idle transition, so the NPU runtime holds one for each NPU request. A PC already in standby wakes only on real input, and its NPU requests wait until then. For an always-available NPU service, set the screen timeout on AC power to Never: `powercfg /change monitor-timeout-ac 0`.
- **Hidden background processes are throttled.** Windows EcoQoS moves hidden background processes to efficiency cores at low clocks; the AI services opt their own process out at start, which took one text-to-speech request from 5.7 s to 0.89 s in testing. If a local service feels oddly slow, check whether it is running hidden in the background before blaming the model.
- **NPU power is not reported.** The driver does not expose NPU power draw (`nvidia-smi` shows 0.00 W for the NPU device), so no per-watt figures are claimed here. Sustained NPU load was measured at 91 BERT-base inferences per second at 78% NPU utilisation with the GPU at 1%.

## The NPU in one paragraph

The NPU is an NVIDIA DLA: FP16 compute, fixed (static) shapes, batch size 1, and every layer of a model must run on it — there is no GPU fallback. It is reached with NVIDIA's TensorRT for Windows on Arm compiler and the cuDLA runtime from the CUDA redistributable, not through Windows ML or DirectML (neither can use this NPU). What runs on it today — speech-to-text, text-to-speech, embeddings and re-ranking — is covered in [npu.md](npu.md).
