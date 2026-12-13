# Native NVFP4 / IQ2 checkpoints through vLLM in WSL (on hold)

**Status: on hold since 2026-12-12.** Work stopped by choice, not because it was proven impossible. This page records what was built and learned on a 128 GB RTX Spark PC, so the work can resume or become a product feature.

## Why vLLM

Some NVIDIA checkpoints ship only as safetensors, in formats llama.cpp doesn't read, and their model cards name vLLM as the engine:

| Model | Format | What the card asks for |
|---|---|---|
| `nvidia/Qwen3.8-Flash-Next-FP4-Local` | modelopt mixed: NVFP4 experts with CSF-compressed scales, MXFP8 elsewhere, NVFP4 n-gram table read from disk | `eugr/spark-vllm-b12x` container (DGX Spark section) |
| `nvidia/NVIDIA-Nemotron-3.5-Bolt-74B-A9B-24GB` | IQ2_XXS experts, NVFP4 Mamba layers, Q8_0 embedding and head, plus the LiLiCorr DFlash drafter | `vllm/vllm-openai:nightly-77154ca…` + `pip install b12x` |
| `nvidia/NVIDIA-Nemotron-3.5-Super-VL-120B-A12B-NVFP4` | NVFP4 + FP8, plus the LiLiCorr drafter | `vllm/vllm-openai:nightly-cf5cea2…` (DGX Spark section) |

Windows has no vLLM, so these run in WSL2. The RTX Spark's N1X is compute capability 12.1, the same as DGX Spark's GB10 (`sm_121a`).

## What was built (no Docker)

- **WSL2:** WSL 3.0.5.0, kernel 6.18.58.1. Installed with `wsl --install --no-distribution`, which needs one admin prompt and a reboot.
- **Image pull without Docker:** each image is pulled from Docker Hub by digest, the manifest and every layer are sha256-checked, and the layers are flattened into one rootfs tar (whiteouts and opaque directories handled). The image's `ENV` becomes a profile script, with `/usr/lib/wsl/lib` first in `LD_LIBRARY_PATH` so the Windows GPU driver's `libcuda` is used.
- **Engine 1:** `eugr/spark-vllm-b12x:nightly-20261102` @ `sha256:19ab778dd57f019c44caf5df91a671cf688923d1ca9fa8ce92be0c9acb46d215`, imported as WSL distro `spark-vllm`. It has vLLM 0.1.dev21830 (local-inference-lab `dev/karmic-kraken`), torch 2.13 cu130 and flashinfer 0.7.1 with b12x.
- **Engine 2:** `vllm/vllm-openai:v0.35.0` arm64 @ `sha256:4f8ede6850009b356bbc25ef0844dbde8fe2583d2b754968ce9776eb4b16e55b` (11.51 GB), unpacked to `/opt/vllm-0.35.0` inside the same distro and run with `chroot`. The binds give it the GPU, `/models` and `C:`, so models aren't copied twice. v0.35.0 contains both nightlies the Nemotron cards name (77154ca: 3,609 commits ahead, 0 behind; cf5cea2: 1,748 ahead, 0 behind). The exact nightly tags are gone from Docker Hub.
- **GPU check in WSL:** CUDA reports 109.7 GiB total, a 109 GiB allocation succeeded, and bf16 matmul ran at 18.1 TFLOPS.
- **Models:** downloaded straight onto the distro's ext4 disk at pinned revisions, and every LFS file sha256-checked: Qwen FP4-Local (b9ce18a6, 23/23), Bolt 24GB (e0590ed2, 92/92) with its LiLiCorr drafter (449d2414, 1/1), Super VL NVFP4 (ae136832, 92/92) with its LiLiCorr drafter (292bf1ef, 1/1).
- **Port forwarding (not yet tested with a running server):** WSL's default localhost forwarding should make a server on `0.0.0.0:<port>` inside WSL answer on Windows `127.0.0.1:<port>`. `copilot_provider.py` already accepts any `http://127.0.0.1:<port>/v1`, so such a server could be added to Copilot like the router.

## What was learned

| Finding | Fix or state |
|---|---|
| b12x's loader `read_mode: auto` picks GPUDirect Storage, which WSL lacks (`cuFile error 5027`) | `--model-loader-extra-config '{"read_mode":"bounce"}'` |
| Copying a model through `/mnt/c` runs at about 41 MB/s | piping through `wsl.exe` stdin is faster; downloading inside WSL is best |
| Qwen FP4-Local loads its weights (71.74 GB in 200 s), then runs out of GPU memory in the CSF expert preparation (`prepare_csf_block_weights`), at 62.5 GB dedicated + 48 GB shared with Windows down to 0.6 GB free | open. Next try was `PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True` (from NVIDIA's RTX PRO 6000 recipe), never finished |
| The spark-vllm build supports Bolt's model and IQ2 formats but not the `LiLiCorrDraftModel` drafter | needs upstream vLLM (engine 2) |
| `.wslconfig` `autoMemoryReclaim` is ignored under `[wsl2]` on WSL 3.0.5 | put it under `[experimental]` |
| GPU memory is shared with Windows | Super Ultra's router models must be unloaded while a large vLLM model runs; Bolt (24 GB) and Super VL (76 GB) fit one at a time, not together |

## To resume

Install `b12x==1.5.1` in engine 2, then serve Bolt with NVIDIA's recipe plus these changes:

- `--block-size 4544`: lines up the Mamba and DFlash cache blocks so prefix-cache hits land, as found on DGX Spark.
- `--enable-prompt-tokens-details`.
- `--gpu-memory-utilization` about 0.35.
- Drop `--allowed-local-media-path /`: it lets any API caller read local files.

Then run the gates (answers, tok/s, two-turn prompt cache), and do Super VL the same way with its card's DGX Spark recipe. Product work would add a vLLM engine kind to `recipes/catalog.json`. Today the catalog only describes llama.cpp recipes.
