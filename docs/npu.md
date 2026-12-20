# The NPU: speech and search beside the GPU

The Surface Laptop Ultra's NVIDIA NPU runs the always-on local AI services — speech-to-text, text-to-speech, embeddings and re-ranking — so the GPU stays free for the chat model. This page covers what runs today, how well it measures, and how models are fitted onto the NPU at all.

## Set it up

The NPU runtime is in `npu\`, the HTTP service in `services\`, and both are driven from the repo root. The chat recipes do not need any of this — set it up only for the speech and search services.

```powershell
.\scripts\Setup-NPU.ps1 -TensorRtZip <path to the TensorRT zip you downloaded>   # checks, downloads, compiles (once)
.\scripts\Start-AI-Services.ps1                                                  # start on 127.0.0.1:9940
.\scripts\Test-AI-Services.ps1                                                   # health, embedding, re-rank, speech round trip
.\scripts\Stop-AI-Services.ps1                                                   # stop (saved PID only)
```

What `Setup-NPU.ps1` does, step by step (each step skips work already done). `-WhatIf` prints the plan and still runs the read-only checks (architecture, free disk, Python, and the NPU probe). A missing NPU is a warning on that pass. It does not download, unpack, install, or open a browser:

1. Checks Windows on Arm64, probes the NVIDIA NPU (`npu\cudla_probe.py`), and looks for Python 3.13 (Arm64) plus `uv` or `venv`. The probe opens CUDA through the display driver (`nvcuda.dll`), as the services do, so no CUDA toolkit is needed. Only if that fails does it look for a toolkit runtime (`cudart64_*.dll`): in `CUDA_PATH` and `CUDA_PATH_V*` (`bin\arm64` first), on `PATH`, and in the usual install folders (`Program Files\NVIDIA GPU Computing Toolkit\CUDA\v13*`, `%USERPROFILE%\cuda-13*`, `C:\cuda-13*`), skipping DLLs built for another architecture.
2. **TensorRT (you download it).** NVIDIA's TensorRT for Windows on Arm64 contains the NPU compiler (`nvdla_compiler.dll`) and is licence-gated, so the script cannot fetch it for you: it explains this and opens the TensorRT download page when no zip is given. After you accept NVIDIA's licence there and download the zip, only these are unpacked into `bin\tensorrt\`: `nvdla_compiler.dll`, `nvinfer_11.dll`, `nvinfer_plugin_11.dll`, `nvonnxparser_11.dll` and the Python wheel **with the builder**: the full `tensorrt-<version>-cp313-none-win_arm64.whl` (TensorRT Enterprise zips) or `tensorrt_cu13_bindings-…-cp313` (other zips). The `tensorrt_dispatch` and `tensorrt_lean` wheels in the same zip cannot compile and are never picked.
3. **cuDLA.** The runtime library is fetched from NVIDIA's public CUDA redistributables. The script takes the newest CUDA 13.5.x release from NVIDIA's list (or the one you name with `-CudaVersion 13.5.1`), reads the download URL and SHA-256 from that release's `redistrib_<version>.json` manifest at run time (no hash is baked in), verifies the file, and unpacks it into `bin\cudla\`. The version is a redistributable release (13.5.0, 13.5.1), not a component version such as cudart's 13.5.76.
4. Creates `services\.venv` (Python 3.13), installs `services\requirements.txt` and the TensorRT wheel from your zip (not from PyPI), then proves the compiler will work: it imports TensorRT and creates a Builder, a network and an ONNX parser. A wheel without the builder fails here, before any download or compile. The TensorRT DLLs are found from `bin\tensorrt\` by the Python process itself; nothing is added to the system `PATH`.
5. Downloads the model weights from Hugging Face into the services folder (default `ServicesDir`, `%USERPROFILE%\models\surface-ultra\services`): Granite Speech 5.0 470M TurboCTC, Supertonic-3, Nemotron-3-Embed-1B and bge-reranker-v2-m3. `-AllModels` adds Qwen3-Embedding-0.6B and Llama-Nemotron-Rerank-1B-v2. Interrupted downloads resume when you re-run the command.
6. Compiles the NPU files (`npu\build_service_models.py`) into the services folder's `cache\`: the two default models, or all four with `-AllModels` (the compiler's `--all`). Missing weights stop it before anything compiles, naming the model and folder. `cache\services.json` is saved after each model (written to a temporary file, then swapped in), keeps the models it already lists, and lists a model only when all its `.dla` files exist, so an interrupted or `--only` run never drops a model compiled earlier. It stores each model's weights folder relative to the services folder (`weights/<name>`; older absolute entries are read as that), so moving the services folder keeps the manifest valid. The step is skipped only when every selected model is listed and complete — all its `.dla` files and its weights (`config.json`, `model.safetensors`, `tokenizer.json`) present (`build_service_models.py --check`). This can take a while — every length bucket is compiled separately — and finished buckets are kept if you re-run. The speech models' loadables compile on first use (1–6 s per bucket, as measured below).

**First start.** `Start-AI-Services.ps1` waits while the services load. On the very first start Granite Speech compiles its NPU files, which takes a few minutes: the script shows the newest log line every 15 seconds and keeps waiting while the log grows. It stops waiting after 4 minutes with no new log output (or 30 minutes in all) and says so, leaving the process for `Stop-AI-Services.ps1`. `Test-AI-Services.ps1` fails if the NPU is ready but embedding, re-ranking or transcription answered from the CPU.

Where things live: weights, compiled NPU files (`*.dla`, never committed — see the licence section) and service logs are all under the services folder, so `config\settings.json` (`ServicesDir` / `ServicesPort`, or the `SURFACE_ULTRA_SERVICESDIR` / `SURFACE_ULTRA_SERVICESPORT` environment variables) moves everything at once. For disk space, budget for the weights plus about 0.66 GB per re-ranker bucket, 1.2–1.6 GB for the Qwen3 embedder and about 2 GB per bucket for each NVIDIA model (the loaded set uses about 4.9 GB, as measured below); the cuDLA download itself is small (89 KB).

**Without the NPU** the services still run on the CPU: `services\.venv\Scripts\python.exe services\download_models.py` fetches the INT8 CPU models (Qwen3 embeddings, bge re-ranking, Parakeet speech-to-text; add the two Kokoro files as that script describes), then start as above. Two differences: name `"model": "qwen3-embedding-0.6b"` for embeddings (the default embedder is NPU-only and answers 503 without the NPU — it never silently swaps in another model), and speech uses Parakeet (speech-to-text) and Kokoro or CPU Supertonic (text-to-speech). If the NPU fails to open, the services retry at most once a minute rather than on every request.

Text-to-speech voices: without a `model` (or with OpenAI's `tts-1` / `tts-1-hd`), a Kokoro voice name (`af_heart`, `bm_george`, …) goes to Kokoro, `M1`–`M5` / `F1`–`F5` and OpenAI's voice names (`alloy`, `ash`, `ballad`, `coral`, `echo`, `fable`, `nova`, `onyx`, `sage`, `shimmer`, `verse`, each mapped to a fixed Supertonic voice) go to Supertonic-3, and anything else to the default model, which answers 400 for a voice it doesn't have. Requests are checked before any model work: `steps` 1–100 (Supertonic's own bound; default 8), `speed` 0.7–2.0 for Supertonic and 0.5–2.0 for Kokoro, `response_format` wav or flac. Transcription takes audio from 10 ms up to 2 hours (checked from the file header before decoding).

## What runs today

All four services are reached over HTTP on this PC (`http://127.0.0.1:9940`) and report which device answered (`"backend": "npu"`, `"cpu"` or `"npu+cpu"`).

| Service | Model | Runs where | Headline result |
|---|---|---|---|
| Speech-to-text | IBM Granite Speech 5.0 470M TurboCTC (Apache-2.0) | Encoder on the NPU; log-mel front end, one softmax and CTC decode on the CPU | WER 1.59% test-clean at 69× real time |
| Text-to-speech | Supertone Supertonic-3 (OpenRAIL-M; 31 languages, 10 voices, 44.1 kHz) | Vector estimator and vocoder on the NPU; text handling on the CPU | Round-trip WER 0.66–0.83%; 21 s of speech in 0.61 s |
| Embeddings | NVIDIA Nemotron-3-Embed-1B (default); Qwen3-Embedding-0.6B by name | FP16 on the NPU | Best retrieval of the tested embedders (SciFact nDCG@10 0.846) |
| Re-ranking | bge-reranker-v2-m3 (default); NVIDIA Llama-Nemotron-Rerank-1B-v2 by name | FP16 on the NPU, CPU fallback past 512 tokens | bge: 20 passages in 950 ms; Nemotron re-ranker most accurate (nDCG@10 0.889) |

While a chat model generates on the GPU these services keep working: a query embedding rose from about 75 ms to 115 ms and re-ranking 20 passages from 950 ms to 1,321 ms, and the chat model did not slow down. NPU latency roughly doubles under GPU load (shared memory bandwidth) — budget for that, not for failure.

## Speech-to-text: Granite Speech on the NPU

IBM Granite Speech 5.0 470M TurboCTC was picked from a survey of recent open speech models for an architecture the NPU can run whole: no LSTMs and no token-by-token decoding. The input projection, all 16 Conformer blocks and both 16,384-vocabulary projections run on the NPU; the CPU does the log-mel front end, one vocabulary softmax and greedy CTC decoding.

Measured on the first 200 clips of each LibriSpeech test set, normalised word error rate:

| Model | Where | test-clean WER | test-other WER | Speed |
|---|---|---|---|---|
| Granite Speech 5.0 470M TurboCTC | NPU FP16 | 1.59% | 2.52% | 69× real time, 90 ms per clip |
| Granite Speech 5.0 470M TurboCTC | CPU, PyTorch FP32 (reference) | 1.59% | 2.57% | reference only |
| Parakeet TDT 0.6B v3 INT8 (previous service) | CPU | 1.78% | 5.04% | 194 ms per clip |

The NPU transcript matched the FP32 reference on 196 of 200 clips (logit cosine 0.9947–1.0). Over HTTP, warm: a 3.5 s clip transcribes in 147 ms and a 28 s clip in 469 ms. The model serves English, French, German, Spanish, Portuguese, Italian and Japanese. Languages beyond those seven were not measured.

## Text-to-speech: Supertonic-3 on the NPU

Supertone's Supertonic-3 synthesises speech with a flow-matching vector estimator and a vocoder; both run on the NPU (every flow step, both guidance branches). The CPU handles text normalisation, the duration predictor and text encoder, and everything that does not depend on the noisy latent is computed once per utterance.

Measured by synthesising 30 LibriSpeech sentences and transcribing them back with Granite:

| Voice / setup | Round-trip WER | Real-time factor |
|---|---|---|
| Supertonic-3 F1, 8 steps, NPU | 0.66% | 0.044 |
| Supertonic-3 M1, 8 steps, NPU | 0.83% | 0.060 |
| Supertonic-3 M1, 4 steps, NPU | 1.32% | 0.028 |
| Kokoro-82M af_heart, CPU INT8 (previous service) | 1.66% | 0.148 |

Against its own ONNX Runtime CPU pipeline, one vector-estimator step agrees to cosine 0.99999 (17.6 ms for both branches vs 92 ms), and 21.2 s of speech takes 0.61 s on the NPU vs 3.08 s on the CPU (vocoder alone: 37 ms vs 187 ms). Over HTTP, speaking 6.4 s of audio takes 0.27 s. Ten voices (M1–M5, F1–F5) and 31 languages are supported by the model; the round-trip figures above cover the two voices listed.

## Embeddings: near-exact FP16 instead of fast INT8

Both embedders were rebuilt from their original weights into NPU-native graphs. The point of the NPU here is not raw speed — it is about as fast as the 20-core CPU running INT8 (a 128-token embedding: 97.5 ms NPU vs 67.8 ms CPU) — but it computes in FP16, so results are near-exact, and it leaves the CPU free. INT8 measurably hurts the Qwen3 embedder, whose activations are very large.

| Model | Accuracy vs exact FP32 | Speed (128 tokens) | Notes |
|---|---|---|---|
| Nemotron-3-Embed-1B (default) | cosine 0.99994–0.99998 | 133 ms | 2048-dim vectors, trimmable via `dimensions`; `query: …` / `passage: …` prompts |
| Qwen3-Embedding-0.6B | cosine 0.9993–0.9998 (CPU INT8: 0.867–0.888) | 97.5 ms | CPU INT8 fallback for inputs over 512 tokens |

Over HTTP, a Nemotron-3-Embed-1B query embedding takes 149–161 ms; four passages take 560–600 ms. Changing embedders changes the vector space: rebuild any index made with the previous default.

## Re-ranking: speed by default, accuracy on request

| Model | Accuracy vs exact FP32 | Speed | Notes |
|---|---|---|---|
| bge-reranker-v2-m3 (default) | logits within 0.07 (CPU INT8: off by up to 0.8) | 37 / 75 / 195 ms per pair at 128 / 256 / 512 tokens | 4 passages 222 ms, 20 passages 950 ms over HTTP |
| Llama-Nemotron-Rerank-1B-v2 (by name) | logits within 0.11 | 125 ms per pair at 128 tokens | Separates harder: "capital of France?" scores an Eiffel Tower passage 0.17 vs bge's 0.47, Paris passage 1.0 |

Per request you can name the re-ranker you want; the default stays bge because it is about 3× faster per pair.

## Retrieval quality: BEIR SciFact

300 test queries over a 1,500-abstract pool (every relevant abstract plus random distractors), inputs truncated to 512 tokens. The reduced pool raises absolute scores, so compare the models with each other.

| Embedder (300 queries) | nDCG@10 | Recall@10 | MRR@10 |
|---|---|---|---|
| Qwen3-Embedding-0.6B, CPU INT8 (old service) | 0.767 | 0.861 | 0.741 |
| Qwen3-Embedding-0.6B, NPU FP16 | 0.810 | 0.908 | 0.780 |
| Nemotron-3-Embed-1B, NPU FP16 | 0.846 | 0.937 | 0.821 |

| Re-ranker (100 queries, top 20 from the Qwen3 NPU embedder) | nDCG@10 | MRR@10 | NPU time per pair (512 tokens) |
|---|---|---|---|
| None | 0.814 | 0.784 | – |
| bge-reranker-v2-m3, CPU INT8 | 0.854 | 0.829 | – |
| bge-reranker-v2-m3, NPU FP16 | 0.846 | 0.820 | 0.19 s |
| Llama-Nemotron-Rerank-1B-v2, NPU FP16 | 0.889 | 0.878 | 0.6 s |

Takeaways: INT8 costs the Qwen3 embedder real retrieval quality (0.767 vs 0.810 nDCG@10); for bge, INT8 and FP16 are within noise. NVIDIA's models rank best in both roles, at about 1.6× (embedder) and 3.3× (re-ranker) the NPU time — which is why the embedder default switched and the re-ranker default did not.

Early proof the path works at all (random weights, real model shapes, chat models unloaded): a 12-layer BERT-base encoder compiled in 14.4 s and ran at 11.4 ms on the NPU vs 33.8 ms on CPU (3.0×, cosine 0.999946); sustained throughput was 91 inferences per second at 78% NPU utilisation with the GPU at 1%.

## How it works, in plain words

1. **Compile once.** NVIDIA's TensorRT 11.5 for Windows on Arm (beta) contains a DLA compiler (`nvdla_compiler.dll`). It takes an ONNX graph and produces a compiled NPU program (a "loadable") for one fixed input shape. Compilation happens per sequence-length bucket (for example 128 / 256 / 512 tokens); the services load the compiled programs at startup (0.8 s for the common set) and pick the bucket that fits.
2. **Run with cuDLA.** The cuDLA runtime (from NVIDIA's CUDA redistributable for Windows on Arm) runs a loadable in hybrid mode on a CUDA stream — standalone mode returns "unsupported operation". Models too big for one program (one loadable tops out around 500 MB) are split into chained programs that hand data to each other on the device.
3. **Static shapes only.** FP16, batch size 1, fixed shapes, and every layer must run on the DLA — there is no GPU fallback. Windows ML and DirectML cannot reach this NPU; NVIDIA's TensorRT + cuDLA route is the way in.

Writing a model "the DLA way" means reshaping it to the accelerator's rules: activations as 4-D tensors (`[1, D, T, 1]`), linear layers as 1×1 convolutions, the attention scale folded into the query weights, and full-size attention masks. The familiar `[1, T, D]` transformer form does not compile.

## Limits found, and how they were worked around

- **Size limits.** A 24-layer, 1024-wide encoder (the re-ranker's size) does not compile as one program, and no dimension may reach 65,536. Workaround: split into chained programs per length bucket (the re-ranker is 2 × 12 layers per bucket; the 2048-wide NVIDIA models compile 4 layers per program at 128 tokens, 2 at 512).
- **Width limits.** A softmax over 16,384 channels and a convolution with 16,384 input channels fail to compile; 4,096 works. Workaround: Granite's vocabulary softmax runs on the CPU and the projection back is four 4,096-channel convolutions summed.
- **Kernel span limit.** A depthwise convolution whose span `(k-1)·d+1` exceeds 32 fails. Workaround: fold time into phases so a dilated convolution becomes a plain small convolution.
- **Compiler quirks.** A constant shared by several layers either fails to compile or silently gives wrong results from the second layer on; a concat may not list the same tensor twice; a concat along the head axis gives wrong attention output. Workarounds: per-layer copies of constants, `x` and `x*1` as distinct inputs, and reshapes instead of head-axis concats.
- **Shapes that do not fit at all.** LSTMs, token-by-token (autoregressive) decoders and dynamic shapes cannot run on this DLA. That is why the speech models were chosen for non-autoregressive architectures, and why the chat models stay on the GPU.
- **Standby.** The laptop's Modern Standby (5 idle minutes on AC, 3 on battery) stalls NPU work mid-request; the runtime holds a display-required power request during each request. See [hardware.md](hardware.md) for the power details.

Memory: each length bucket is its own set of programs (re-ranker about 0.66 GB per bucket, Qwen3 embedder 1.2–1.6 GB, NVIDIA models about 2 GB each). With the common buckets loaded the services use about 4.9 GB, up from 2.9 GB for the old CPU-only build; the NVIDIA models add about 4 GB while loaded and are freed after 10 idle minutes.

## Licence and availability

NVIDIA's compiler output is licence-gated and is **not redistributed** in this repository — no compiled NPU files, no TensorRT download, no cuDLA binaries. To build the NPU programs you download TensorRT from NVIDIA under NVIDIA's terms and compile them on your own PC (see "Set it up" above); the chat recipes in this repo do not need the NPU at all. The NVIDIA retrieval models above are published by NVIDIA under OpenMDW-1.1, which allows commercial use; Granite Speech is Apache-2.0 and Supertonic-3 is OpenRAIL-M — check the model cards before commercial use. Full list: [NOTICE.md](../NOTICE.md).

See also: [hardware.md](hardware.md) for the machine and power notes, [../README.md](../README.md) for the GPU recipes.
