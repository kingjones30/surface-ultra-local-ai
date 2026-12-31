<p align="center">
  <img src="docs/images/hero.svg" alt="Super Ultra: private local AI. Private chat, vision and speech models tuned and measured on the RTX Spark N1X and served to GitHub Copilot through one local router." width="100%">
</p>

<p align="center">
  <a href="https://github.com/kingjones30/surface-ultra-local-ai/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/kingjones30/surface-ultra-local-ai/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/kingjones30/surface-ultra-local-ai/actions/workflows/codeql.yml"><img alt="CodeQL" src="https://github.com/kingjones30/surface-ultra-local-ai/actions/workflows/codeql.yml/badge.svg"></a>
  <a href="https://github.com/kingjones30/surface-ultra-local-ai/actions/workflows/nightly.yml"><img alt="Nightly build" src="https://github.com/kingjones30/surface-ultra-local-ai/actions/workflows/nightly.yml/badge.svg"></a>
</p>

<p align="center">
  <a href="#watch-it"><b>Watch it</b></a> ·
  <a href="#quick-start"><b>Quick start</b></a> ·
  <a href="#how-model-swapping-works"><b>Model swapping</b></a> ·
  <a href="#what-runs-on-it"><b>Models and speeds</b></a> ·
  <a href="docs/copilot.md"><b>Copilot wiring</b></a> ·
  <a href="docs/hermes.md"><b>Hermes Agent</b></a> ·
  <a href="docs/npu.md"><b>NPU</b></a> ·
  <a href="https://github.com/kingjones30/surface-ultra-local-ai/releases/latest"><b>Download the app</b></a>
</p>

**Super Ultra** runs capable chat, vision and speech models entirely on your Surface Laptop Ultra: no account, no uploads, and nothing leaves the PC unless you turn on [outside models](docs/outside-models.md). Measured on this machine, a code edit generates at up to 285.8 tok/s with a ready-made recipe (Gemma 4 26B-A4B with n-gram and MTP drafting), and prompts are read at up to 3,230 tok/s (Flint on the CUDA build). Every model is served through one local router that the GitHub Copilot app talks to like any other model provider.

Every speed and size below was measured on this hardware (RTX Spark N1X, driver 621.24) with llama.cpp's own timings. This page is the map; the detail lives in [docs/model-swapping.md](docs/model-swapping.md), [docs/hardware.md](docs/hardware.md), [docs/copilot.md](docs/copilot.md) and [docs/npu.md](docs/npu.md).

## Install

**[Download Super Ultra (Windows 11 on Arm64)](https://github.com/kingjones30/surface-ultra-local-ai/releases/latest)**: the newest stable release. The download link for the installer is at the top of its notes.

Run the installer, then let the app set the PC up: it checks the PC, installs the essentials and the AI engine, downloads a model that fits your memory, and connects GitHub Copilot. You click one button per step, or let Copilot do the setup. If you would rather not sign in to anything, pick **Use a local model instead of Copilot**: one button downloads a builder model that fits the PC and does that work in Copilot's place, and can list your models in [Hermes Agent](docs/hermes.md) too. The nightly test builds are on [Releases](https://github.com/kingjones30/surface-ultra-local-ai/releases).

The installer is signed: Windows shows **Myron Jones** as the publisher. While the signature is new, SmartScreen may still ask before the first run. If it does, check that the publisher is Myron Jones, then choose **More info** and **Run anyway**. If it shows no publisher or another one, do not run the file.

## Two apps: which one?

Super Ultra comes as two apps. They have the same pages and features, and they use the same models, AI engine, chats and documents on your PC. A model answers equally fast in both, because the same engine runs it. What differs is the program around it.

| | Standard app (Electron) | Native app (beta) |
|---|---|---|
| Pick it if | you want the proven one | you want the light, fast one and will tell us when something is wrong |
| How far it is | Stable, with a release for everybody | New, tried on few PCs so far |
| What it is made of | A web page in its own copy of the Chromium browser | One Windows program, no browser inside |
| Opens in | 0.63 s | 0.16 s |
| Knows what is running after | 0.92 s | 0.21 s |
| Memory of the app itself | 159 MB in 4 processes | 19 MB in 1 process |
| Size of the download | 156 MB | 4 MB |
| Space on the disk | 506 MB | about 8 MB |
| PDF, Word files and pictures from outside | Read inside the app | Read by a separate process that has no rights on your PC |
| Skins | Dark and light | 17, and your own from a colour picker |
| Models from the icon beside the clock | A menu | A small panel: what is running and how much memory is free, with swap, keep loaded, unload and ice on every model |
| Get it | [Newest stable release](https://github.com/kingjones30/surface-ultra-local-ai/releases/latest) | [Native beta](https://github.com/kingjones30/surface-ultra-local-ai/releases/tag/native-beta) |

**Not sure? Take the standard app.** You can install the native one beside it at any time: nothing is downloaded twice, and removing one leaves the other alone. The memory it saves is small next to a model, which takes 7 GB and more. What you notice is how fast it opens and reacts.

Measured on 2026-12-31 on a Surface Laptop Ultra with 128 GB: middle of five starts of each app, in turn, while another job kept the graphics chip busy. On a quiet PC both open faster. The models and the engine need the same space with either app and are not counted.

## Watch it

Two short recordings from this laptop. Model loading is shown faster than real time, and the caption under the picture gives the real time.

**GitHub Copilot with local models (54 s).** Pick Qwen3.6-35B-A3B in Copilot's model picker and ask a question; then switch to Ornith 1.5 35B mid-chat, and the router swaps them on the GPU.

<p align="center"><img src="docs/videos/copilot-local-models.gif" alt="Animated recording: in GitHub Copilot, Qwen3.6-35B-A3B fast is picked from Other providers, answers after the router loads it, then Ornith 1.5 35B fast is picked mid-chat and answers after the swap." width="100%"></p>
<p align="center"><sub><a href="docs/videos/copilot-local-models.mp4">Download the full-quality MP4 (3.3 MB)</a></sub></p>

**A tour of the Super Ultra app (60 s).** The setup wizard, the fold-out sidebar, Models with slide-out details, a chat that swaps models, and the live monitor.

<p align="center"><img src="docs/videos/super-ultra-tour.gif" alt="Animated recording of the Super Ultra app: the setup wizard's four paths, the sidebar folding to icons with a flyout menu, the Models page with search and a details panel, a chat that waits for a model swap and then answers at 73.5 tokens per second, and the live Monitor." width="100%"></p>
<p align="center"><sub><a href="docs/videos/super-ultra-tour.mp4">Download the full-quality MP4 (13 MB)</a></sub></p>

## In GitHub Copilot

Once connected, every local recipe sits in the GitHub Copilot app's model picker under **Other providers**, next to the cloud models. Pick one and chat as usual: the first request loads it, and picking another mid-chat swaps it.

<table>
  <tr>
    <td width="33%" valign="top"><img src="docs/images/screens/copilot-picker.png" alt="GitHub Copilot model picker listing the local recipes under Other providers: Gemma 4, GLM-4.7-Flash, Inkling 2 Mini, MiniCPM-V 4.7, Muse Glimmer, Nemotron 3.5 Lightning, Ornith 1.5, Qwen3.8 and Qwen3.6."><br><sub><b>The picker.</b> Every local model under Other providers.</sub></td>
    <td width="33%" valign="top"><img src="docs/images/screens/copilot-swap.png" alt="GitHub Copilot chat: after an answer from Qwen3.6-35B-A3B fast, a note says the model changed to Ornith 1.5 35B fast while the next reply waits."><br><sub><b>A swap mid-chat.</b> Copilot notes the model change while the router loads Ornith.</sub></td>
    <td width="33%" valign="top"><img src="docs/images/screens/copilot-swapped.png" alt="GitHub Copilot chat with answers from Qwen3.6-35B-A3B fast and, after the swap, Ornith 1.5 35B fast."><br><sub><b>After the swap.</b> Two local models answered in one conversation.</sub></td>
  </tr>
</table>

## See it

The **Super Ultra** app does everything on this page with buttons: a setup wizard, measured model recipes, the router, Copilot wiring, chat and a live monitor. These are screenshots of the real app on this laptop.

<table>
  <tr>
    <td width="50%" valign="top"><img src="docs/images/screens/setup.png" alt="Super Ultra setup wizard: four ways to set up (let GitHub Copilot set it up, guided step by step, manual in PowerShell, use models already on this PC) above the real setup progress."><br><sub><b>Setup wizard.</b> Let GitHub Copilot do it, go step by step, run the scripts yourself, or bring your own models.</sub></td>
    <td width="50%" valign="top"><img src="docs/images/screens/home.png" alt="Super Ultra Home: model router running with gemma-4-e4b-fast loaded, Voice and Search running with the NPU ready, Start with Windows, and quick links."><br><sub><b>Home.</b> Router and NPU status at a glance, start with Windows, and quick links.</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/images/screens/models.png" alt="Super Ultra Models: search, filters and recipe cards with measured speed, download size, memory and max prompt."><br><sub><b>Models.</b> Every recipe with its measured speed, size and memory. Search, filter, sort, download.</sub></td>
    <td width="50%" valign="top"><img src="docs/images/screens/model-details.png" alt="Super Ultra model details panel for Gemma 4 26B-A4B fast: 285.8 tok/s code edit, download and memory size, its GitHub Copilot name and its files."><br><sub><b>Model details.</b> A slide-out panel with the measured speed, sizes, the Copilot name and every file.</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/images/screens/swap.png" alt="Super Ultra Chat while the router swaps models: qwen3.6-35b-a3b-fast shows Loading, and the reply says the first reply waits while this model loads."><br><sub><b>A swap in progress.</b> Pick another model and the router swaps it in; the first reply waits for the load.</sub></td>
    <td width="50%" valign="top"><img src="docs/images/screens/chat.png" alt="Super Ultra Chat: a streamed reply from qwen3.6-35b-a3b-fast at 71.3 tokens per second, with prompt speed, token counts and accepted drafts."><br><sub><b>Chat.</b> The reply 32 s later, after the swap: 71.3 tok/s, with the drafts the model accepted.</sub></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/images/screens/copilot.png" alt="Super Ultra Connect to Copilot: Connect my models, and three steps to pick the local model in GitHub Copilot."><br><sub><b>Connect to Copilot.</b> One button registers every downloaded model in the GitHub Copilot app.</sub></td>
    <td width="50%" valign="top"><img src="docs/images/screens/monitor.png" alt="Super Ultra Monitor: live GPU utilization, GPU memory, temperature, power, the loaded router model and the NPU speech and search models."><br><sub><b>Monitor.</b> Live GPU load, memory (as the driver reports it), temperature and power, plus the router and NPU.</sub></td>
  </tr>
</table>

[Download the app](https://github.com/kingjones30/surface-ultra-local-ai/releases/latest) (the newest stable release, Windows on Arm64). Every release and the nightly test builds are on the [Releases](https://github.com/kingjones30/surface-ultra-local-ai/releases) page. Installers from v1.0.11 on are signed (publisher: Myron Jones); each release's notes say whether that build is signed. How builds are made, protected and updated: [docs/releases.md](docs/releases.md).

## How model swapping works

<p align="center"><img src="docs/images/model-swapping.svg" alt="Apps send requests that name a model to one local router on 127.0.0.1:9930. The router keeps one model loaded on the GPU; when a request names a different model it stops the loaded model's server, starts the named one, and streams the reply." width="100%"></p>

One chat model fits on the GPU at a time (4.3–41 GB each of the 55 GB of GPU memory on the 64 GB test PC), so a single router serves them all and swaps on demand:

- **You pick, it swaps.** Choose a model in GitHub Copilot's model picker or the app's chat. The request carries the model id; if a different model is loaded, the router stops it, frees its memory and loads yours. Measured here, a swap takes 8.4–114.1 s (median 29.5 s over 28 timed swaps; most take 20–40 s); after that every reply runs at full speed.
- **Nothing is cut off.** A reply that is still streaming finishes before the router swaps; the request for the other model waits its turn.
- **Nothing to start per model.** The router (`llama-server` in router mode on `127.0.0.1:9930`) is the only server Copilot ever talks to. It starts with no model loaded, so it costs no GPU memory until the first request.
- **Turn it on in four steps:** download a recipe, start the router, register the model in Copilot, pick it. In the app that is **Models**, **Home › Start**, **Connect to Copilot › Connect my models**, then the Copilot picker.

The full guide covers what happens inside a swap, the measured swap time of every recipe, what a swap costs (the prompt cache, replies in flight), swapping by hand and over HTTP, and fixes: **[docs/model-swapping.md](docs/model-swapping.md)**.

**Or let Super Ultra pick.** Turn on **Auto** in the app's Copilot Center and choose “Auto” in Copilot: it stays on the loaded model whenever that one is good enough, and loads another only for an image, a longer chat, or coding that a small model should not do. How it decides, and what it costs (20 to 30 ms a request): [docs/auto-model.md](docs/auto-model.md).

**Or keep several models ready.** On the app's **Router** page, choose how many models may stay loaded. Changing between them then needs no load, and Super Ultra measures the free memory before each load so that Windows and your other programs keep theirs: [how it works, with a caution](docs/model-swapping.md#keep-several-models-ready).

**Or send some questions out.** The same page can pass questions to OpenRouter, OpenAI, DeepSeek, MiniMax, GLM or Ollama with your own key, only what your rules allow and within your spending limits. Off by default, because it leaves this PC and costs money: [docs/outside-models.md](docs/outside-models.md).

## Which models fit your PC

The tool sizes every model to the laptop it runs on. The router reads the PC's GPU memory and gives each model the largest context that fits (full, 128K, 64K or 32K). It leaves out any model that would not load. The app's **Models** page opens on **Fits this PC**. Nobody on a team has to tune anything.

| PC memory | GPU memory per model | What runs (fastest recipes first) |
|---|---|---|
| 24 GB | about 13.5 GB | LFM3-1.7B, LFM3-VL-2B, Gemma 4 E2B, E4B and 12B (32K), Nemotron 3.5 Bolt E4B, and the 24 GB editions of LFM2.5-24B-A2B (128K) and Ornith 1.5 9B (64K) |
| 32 GB | about 21 GB | the above, plus LFM2.5-24B-A2B, Ornith 1.5 9B (64K), Gemma 4 26B-A4B (32K), and the 32 GB editions of Qwen3.6-35B-A3B (64K), Ornith 1.5 35B, KAT-Coder-V2.5-Dev, Inkling 2 Mini, Muse Glimmer 30B (128K), Qwen3.8-27B and MiniCPM-V 4.7 (64K) |
| 64 GB | about 48 GB (52 GB on the test PC) | every recipe at its full context |
| 128 GB | about 117 GB | every recipe at its full context |

Every recipe at every size, what you can change, and how to check a laptop (`.\scripts\Test-Fit.ps1`): **[docs/which-model-fits.md](docs/which-model-fits.md)**.
## What runs on it

<p align="center"><img src="docs/images/speed-chart.svg" alt="Code-edit generation speed in tokens per second, fastest recipe per model plus the 24 and 32 GB editions: Gemma 4 E4B 494.0, Gemma 4 E2B 478.0, Gemma 4 26B-A4B 285.8, Gemma 4 12B 277.3, LFM3-1.7B 206.2, LFM3-VL-2B 203.0, Nemotron 3.5 Bolt E4B 190.3, Qwen3.6-35B-A3B 32 GB edition 185.7, KAT-Coder-V2.5 32 GB edition 175.3, Ornith 1.5 35B 32 GB edition 172.5, Ornith 1.5 35B 153.4, MiniCPM-V 4.7 32 GB edition 148.6, Qwen3.6-35B-A3B 146.3, Gemma 4 31B 136.8, KAT-Coder-V2.5-Dev 135.8, Ornith 1.5 9B 24 GB edition 132.4, LFM2.5-24B-A2B 24 GB edition 126.9, MiniCPM-V 4.7 126.4, Ornith 1.5 9B 122.0, Nemotron 3.5 Lightning 117.0, LFM2.5-24B-A2B 104.4, Nemotron 3.5 Bolt 74B 92.5, Qwen4-35B-A3B 87.6, GLM-4.7-Flash 83.0, Qwen3.8-27B 32 GB edition 75.6, Muse Glimmer 30B 32 GB edition 75.5, Qwen3.8-27B 59.8, Muse Glimmer 30B 56.9, Inkling 2 Mini 32 GB edition 49.5, Inkling 2 Mini 36.9." width="100%"></p>

Speeds are generation speeds for the chosen configuration of each recipe.

| Model | Good at | Generation speed (measured) | Memory | Vision | Recipe |
|---|---|---|---|---|---|
| Flint NVFP4 | Copilot's built-in model, faster (runs in Copilot, not the router) | 87–102 tok/s (CUDA, 2048 batch; 3,435-token prompt test) | ~33 GB at 256K context | No | [Flint](docs/recipes/flint.md) |
| Qwen3.8-27B fast | Dense general chat and editing, NVIDIA's NVFP4-QAD weights | prose 27.6, code edit 59.8 tok/s (DFlash2, 7 drafted tokens) | 30.6 GB at 128K | Yes | [Qwen3.8-27B](docs/recipes/qwen3.8-27b.md) |
| Qwen3.8-27B fast (32 GB edition) | The dense 27B for 32 GB laptops (3-bit UD-IQ3_XXS) | prose 49.2, code edit 75.6 tok/s (DFlash2 7) | 19.2 GB at 64K | Yes | [Qwen3.8-27B](docs/recipes/qwen3.8-27b.md#32-gb-edition-qwen38-27b-32gb) |
| Nemotron 3.5 Lightning fast | Fastest plain generation (hybrid MoE, ~3B active) | code edit 117 tok/s (MTP, 2 drafted tokens) | 26.5 GB at 256K | No | [Nemotron 3.5 Lightning](docs/recipes/nemotron-3.5-lightning.md) |
| Muse Glimmer 30B fast | Vision plus fast prompt reading | code edit 56.9 tok/s (NVFP4 + DFlash, 15 tokens) | 28.1 GB at 128K | Yes | [Muse Glimmer 30B](docs/recipes/muse-glimmer-30b.md) |
| Muse Glimmer 30B fast (32 GB edition) | Dense vision model for 32 GB laptops (3-bit UD-IQ3_XXS) | prose 32.5, code edit 75.5 tok/s (DFlash 15) | 20.8 GB at 128K | Yes | [Muse Glimmer 30B](docs/recipes/muse-glimmer-30b.md#32-gb-edition-muse-glimmer-30b-32gb) |
| Inkling 2 Mini fast | Compact vision MoE, original NVFP4 experts kept | code edit 36.9 tok/s (n-gram drafting) | 35–36 GB at 128K | Yes | [Inkling 2 Mini](docs/recipes/inkling-2-mini.md) |
| Inkling 2 Mini fast (32 GB edition) | The vision MoE for 32 GB laptops (3-bit UD-IQ3_XXS) | prose 51.0, code edit 49.5 tok/s (n-gram drafting) | 18.3 GB at 128K | Yes | [Inkling 2 Mini](docs/recipes/inkling-2-mini.md#32-gb-edition-inkling-2-mini-32gb) |
| Inkling 2 Mini lossless | Same model, near-lossless weights | code edit 26.1 tok/s (Q8_K_XL, no drafting) | 40–41 GB at 128K | Yes | [Inkling 2 Mini](docs/recipes/inkling-2-mini.md) |
| MiniCPM-V 4.7 fast | Vision, strong code-edit drafting, instruct mode | code edit 126.4 tok/s (DSpark, 3 drafted tokens) | ~34.5 GB at 256K with draft | Yes | [MiniCPM-V 4.7](docs/recipes/minicpm-v-4.7.md) |
| MiniCPM-V 4.7 fast (32 GB edition) | Vision MoE for 32 GB laptops (openbmb's 3-bit mix) | prose 107.1, code edit 148.6 tok/s (DSpark 3) | 20.3 GB at 64K | Yes | [MiniCPM-V 4.7](docs/recipes/minicpm-v-4.7.md#32-gb-edition-minicpm-v-47-32gb) |
| MiniCPM-V 4.7 thinking | Same file as fast, reasoning on | code edit 126.4 tok/s (DSpark, 3 drafted tokens) | ~34.5 GB at 256K with draft | Yes | [MiniCPM-V 4.7](docs/recipes/minicpm-v-4.7.md) |
| Gemma 4 26B-A4B fast | Best all-round quality of the Gemmas, vision | prose 87.3, code edit 285.8 tok/s (n-gram + MTP 2) | 24.4 GB at 256K | Yes | [Gemma 4](docs/recipes/gemma-4.md) |
| Gemma 4 12B fast | Dense mid-size, vision, calibrated NVFP4 | prose 57.7, code edit 277.3 tok/s (n-gram + MTP 3) | 13.1 GB at 128K | Yes | [Gemma 4](docs/recipes/gemma-4.md) |
| Gemma 4 E4B fast | Small and fastest, vision, NVFP4 | prose 91.8, code edit 494.0 tok/s (n-gram + MTP 3) | 7.3 GB at 128K | Yes | [Gemma 4](docs/recipes/gemma-4.md) |
| Gemma 4 31B fast | Strongest Gemma 4 (dense), vision | prose 31.7, code edit 136.8 tok/s (n-gram + MTP 3) | 38.1 GB at 256K | Yes | [Gemma 4 31B](docs/recipes/gemma-4-31b.md) |
| Qwen3.6-35B-A3B fast | General coding and chat, NVIDIA NVFP4 experts, vision | prose 87.9, code edit 146.3 tok/s (DFlash, 4 drafted tokens) | 31.3 GB at 256K | Yes | [Qwen3.6-35B-A3B](docs/recipes/qwen3.6-35b-a3b.md) |
| Qwen3.6-35B-A3B thinking | Same model file, reasoning on | prose 88.4, code edit 106.2 tok/s (MTP 2 + n-gram) | 30.1 GB at 256K | Yes | [Qwen3.6-35B-A3B](docs/recipes/qwen3.6-35b-a3b.md) |
| Qwen3.6-35B-A3B fast (32 GB edition) | The fast recipe for 32 GB laptops (APEX I-Mini file) | prose 103.3, code edit 185.7 tok/s (DFlash 4, at 64K) | 19.5 GB at 64K | Yes | [Qwen3.6-35B-A3B](docs/recipes/qwen3.6-35b-a3b.md#32-gb-edition-qwen36-35b-a3b-32gb) |
| Qwen4-35B-A3B fast | Qwen's newest MoE (3B active, 20B n-gram memory read from disk), vision, short thinking | prose 66.5, code edit 87.6 tok/s (MTP, 2 drafted tokens) | 34.4 GB at 256K | Yes | [Qwen4-35B-A3B](docs/recipes/qwen4-35b-a3b.md) |
| Qwen4-35B-A3B thinking | Same files, Qwen4's default (high) reasoning effort | prose 66.5, code edit 87.6 tok/s (MTP, 2 drafted tokens) | 34.4 GB at 256K | Yes | [Qwen4-35B-A3B](docs/recipes/qwen4-35b-a3b.md) |
| Ornith 1.5 35B fast | Reasoning coder (Qwen3.6-based MoE), thinking off, vision | prose 82.4, code edit 153.4 tok/s (DFlash, 4 drafted tokens) | 31.6 GB at 256K | Yes | [Ornith 1.5](docs/recipes/ornith-1.5.md) |
| Ornith 1.5 35B thinking | Same files, reasoning on | prose 87.7, code edit 109.3 tok/s (n-gram + DFlash 4) | 31.6 GB at 256K | Yes | [Ornith 1.5](docs/recipes/ornith-1.5.md) |
| Ornith 1.5 35B fast (32 GB edition) | The 35B fast recipe for 32 GB laptops (APEX I-Mini file) | prose 88.7, code edit 172.5 tok/s (DFlash 4, at 64K) | 19.0 GB at 64K | Yes | [Ornith 1.5](docs/recipes/ornith-1.5.md#35b-32-gb-edition-ornith-15-35b-32gb) |
| Ornith 1.5 9B fast | Small dense coder at Q8_0, thinking off, vision | prose 47.9, code edit 122.0 tok/s (n-gram + DFlash 5) | 24.5 GB at 256K | Yes | [Ornith 1.5](docs/recipes/ornith-1.5.md) |
| Ornith 1.5 9B fast (24 GB edition) | Reasoning coder with vision for 24 GB laptops (Q4_K_M) | prose 67.4, code edit 132.4 tok/s (n-gram + DFlash 5) | 12.8 GB at 64K | Yes | [Ornith 1.5 9B](docs/recipes/ornith-1.5.md#9b-24-gb-edition-ornith-15-9b-24gb) |
| Ornith 1.5 9B thinking | Same files, reasoning on | prose 47.9, code edit 122.0 tok/s (n-gram + DFlash 5) | 24.5 GB at 256K | Yes | [Ornith 1.5](docs/recipes/ornith-1.5.md) |
| GLM-4.7-Flash fast | Agentic coder at Q8_0, text only | prose 48.0, code edit 83.0 tok/s (n-gram drafting) | 38.3 GB at 200K | No | [GLM-4.7-Flash](docs/recipes/glm-4.7-flash.md) |
| GLM-4.7-Flash thinking | Same file, reasoning on | prose 45.1, code edit 44.4 tok/s (thinking text is not drafted) | 38.3 GB at 200K | No | [GLM-4.7-Flash](docs/recipes/glm-4.7-flash.md) |
| Nemotron 3.5 Bolt 74B fast | NVIDIA's agentic 74B MoE (9B active) in 24 GB, native 2-bit, vision | prose 47.9, code edit 92.5 tok/s (LiLiCorr drafter, 7 tokens) | 31.2 GB at 256K | Yes | [Nemotron 3.5 Bolt](docs/recipes/nemotron-3.5-bolt.md) |
| Nemotron 3.5 Bolt E4B fast | NVIDIA's small agent model (Gemma 4 E4B base), vision | prose 67.3, code edit 190.3 tok/s (DFlash 7 + n-gram) | 9.1 GB at 64K | Yes | [Nemotron 3.5 Bolt](docs/recipes/nemotron-3.5-bolt.md) |
| KAT-Coder-V2.5-Dev fast | Kwaipilot's agentic coder (Qwen3.6-based MoE) | prose 78.4, code edit 135.8 tok/s (Qwen3.6 DFlash, 4 tokens) | 30.3 GB at 256K | No | [KAT-Coder-V2.5](docs/recipes/kat-coder-v2.5.md) |
| KAT-Coder-V2.5-Dev fast (32 GB edition) | The fast recipe for 32 GB laptops (APEX I-Mini file) | prose 97.6, code edit 175.3 tok/s (Qwen3.6 DFlash 4, at 64K) | 17.8 GB at 64K | No | [KAT-Coder-V2.5](docs/recipes/kat-coder-v2.5.md#32-gb-edition-kat-coder-v25-dev-32gb) |
| Gemma 4 E2B fast | Smallest Gemma 4, vision | prose 99.0, code edit 478.0 tok/s (n-gram + MTP 2) | 5.5 GB at 128K | Yes | [Gemma 4](docs/recipes/gemma-4.md#gemma-4-e2b) |
| LFM2.5-24B-A2B thinking | Liquid AI's largest LFM2.5 (2B active), always reasons, text | prose 109.7, code edit 104.4 tok/s (no drafting) | 16.9 GB at 128K | No | [LFM](docs/recipes/lfm.md) |
| LFM2.5-24B-A2B thinking (24 GB edition) | Fast reasoning MoE for 24 GB laptops (3-bit UD-IQ3_XXS) | prose 133.2, code edit 126.9 tok/s (no drafting) | 12.6 GB at 128K | No | [LFM2.5-24B-A2B](docs/recipes/lfm.md#lfm25-24b-24-gb-edition-lfm25-24b-a2b-24gb) |
| LFM3-1.7B fast | Liquid AI's newest small model, tool calls | prose 117.3, code edit 206.2 tok/s (n-gram) | 5.4 GB at 256K | No | [LFM](docs/recipes/lfm.md) |
| LFM3-VL-2B fast | Liquid AI's newest small vision model (no tool calls) | prose 117.4, code edit 203.0 tok/s (n-gram) | 4.3 GB at 128K | Yes | [LFM](docs/recipes/lfm.md) |

NVIDIA Nemotron Labs Dory 1.0 4B (a looped reasoning model, about 40 tok/s) also runs on the router, but only with the engine built with `.\scripts\Build-LlamaCpp.ps1 -WithDory`, so it is not in the app's recipe list: see [Dory 1.0](docs/recipes/dory-1.0.md).

Notes: Flint is served by Copilot itself (play button in Copilot), not by the router. The two MiniCPM-V 4.7 presets share one model file and differ only in reasoning on/off; the two Inkling presets share one recipe page. Each `-thinking` preset (Qwen3.6, Ornith 1.5, GLM-4.7-Flash) uses the same model file as its `-fast` twin with reasoning on; the Qwen3.6 and Ornith 35B thinking presets add n-gram drafting, which is fastest on reasoning text. Both Qwen4 presets reason: fast uses Qwen4's low reasoning effort (a short think, then the answer), because with thinking fully off Qwen4 skips tool calls; it needs engine 12974 or later. The three 32 GB editions keep their full recipe's draft and settings with a smaller model file (mudler's APEX I-Mini) and micro-batch 512; the app's "Fits this PC" shows them only where the full recipe does not fit, and their speeds are at the 64K context a 32 GB laptop gives them.

## Quick start

The easiest way is the app: [Install](#install) it and follow its setup. The app runs these same scripts, one button per step. To do it by hand instead, from the repo root in PowerShell (the example uses MiniCPM-V 4.7 fast; swap the recipe id for any other):

```powershell
.\scripts\Setup.ps1                                       # check this PC and write config\settings.json
.\scripts\Build-LlamaCpp.ps1                              # build the pinned CUDA llama.cpp (first run takes a while)
.\scripts\Get-Model.ps1 -List                             # every recipe and the context it gets on this PC ("Fits")
.\scripts\Get-Model.ps1 -Recipe minicpm-v-4.7-fast        # download the model files (resumed, SHA-256 checked)
.\scripts\Start-Local-Models.ps1                          # start the router on 127.0.0.1:9930 (no model loaded yet)
.\scripts\Add-Copilot-Provider.ps1 -Recipe minicpm-v-4.7-fast  # register it in Copilot (close Copilot first)
# then pick "MiniCPM-V 4.7 fast" in the GitHub Copilot app
```

List the recipes with `.\scripts\Get-Model.ps1 -List`. Stop the router with `.\scripts\Stop-Local-Models.ps1` (it stops only the PID it saved). Full wiring detail: [docs/copilot.md](docs/copilot.md); swapping, preloading and unloading: [docs/model-swapping.md](docs/model-swapping.md).

## Copilot, supercharged

With a local provider added, Copilot's chat, edits and agent mode run on your own model: same interface, private by construction, and fast enough for agent loops because the prompt is cached between turns (turn 2 of a check reused 2,216 of 2,239 prompt tokens and answered in 0.63 s). [docs/copilot.md](docs/copilot.md) explains the router, what the setup script writes, vision and tool-call support, and how to undo it all.

Local models handle tool calls too (a live `get_weather` call, correct image reading), so the recommended MCP servers, skills and plugins in [docs/copilot-tools.md](docs/copilot-tools.md) work with the local router, not only with cloud models: document conversion, browser control, desktop control and current library docs, with no accounts needed for the starter set.

## Hermes Agent too

The same router serves Hermes Agent, Nous Research's agent app. **Publish to Hermes** (the app's Build › Hermes Agent page, or `.\scripts\Add-Hermes-Provider.ps1`) lists every downloaded model that runs here with at least the 64K context Hermes needs, under one provider, **Super Ultra**, with no key. Measured: 31 models published in about 20 s, and Hermes' second turn reused the 11,085-token prompt from the cache. The setup wizard asks about it too, on its no-sign-in path that uses a local model instead of Copilot. Details: [docs/hermes.md](docs/hermes.md).

## Beyond the GPU: the NPU

The laptop's NVIDIA NPU (a Deep Learning Accelerator) runs speech and search while the GPU is busy chatting, so they never take memory from the chat model. Headlines: speech-to-text at 1.59% word error rate on LibriSpeech test-clean at 69× real time (IBM Granite Speech 5.0 470M, encoder on the NPU), text-to-speech with a 0.66% round-trip word error rate (Supertonic-3), and NVIDIA's Nemotron-3-Embed-1B retrieving best of the tested embedders on BEIR SciFact (nDCG@10 0.846). How each model was fitted onto the NPU, with the full tables: [docs/npu.md](docs/npu.md).

## Requirements

- **Hardware:** Surface Laptop Ultra with the NVIDIA RTX Spark N1X (Blackwell RTX GPU, 20-core Arm CPU, NVIDIA NPU). See [docs/hardware.md](docs/hardware.md). Measured on a 64 GB PC; 24 GB and 32 GB laptops (18-core N1X) and 128 GB PCs run the recipes that fit their memory, sized automatically ([which-model-fits.md](docs/which-model-fits.md)).
- **OS:** Windows 11 on Arm64 (measured on Windows 11 Pro ARM64, build 28000).
- **Driver:** NVIDIA driver 621.24 — the version every number here was measured with.
- **Disk:** roughly 25–40 GB per recipe in use; `Setup.ps1` warns when free space drops below 45 GB. Download one recipe at a time if space is tight.
- **For the build:** Visual Studio 2022 Build Tools (Arm64), CUDA 13.5 for Windows on Arm64, CMake, Ninja and git — `Build-LlamaCpp.ps1` prints what is missing. Python 3 is needed only for `Add-Copilot-Provider.ps1`.
- **GitHub Copilot app** for the Copilot wiring (any plan; the local providers need no API key).

## Contributing and licence

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to add a recipe and the benchmark rules. This repository's scripts and docs are MIT licensed — see [LICENSE](LICENSE) (Copyright (c) 2026 King Jones).

---

An independent project by King Jones. Not affiliated with or endorsed by Microsoft or NVIDIA. Model weights belong to their publishers and are downloaded from them; none are included in this repository.
