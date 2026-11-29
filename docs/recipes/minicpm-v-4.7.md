# MiniCPM-V 4.7 35B-A3B NVFP4 (DSpark draft, 256K, vision)

MiniCPM-V 4.7 (OpenBMB, October 2026) is a 35B mixture-of-experts vision-language model with 3B active parameters. Its text backbone is in the Qwen3.5-MoE style: 30 gated linear-attention layers plus 10 full-attention layers, 256 experts with 8 of them active. You would pick it when you want vision plus the strongest code-edit drafting of the router recipes (126 tok/s with the DSpark draft), with instruct and thinking modes on the same file.

## Run it

```powershell
.\scripts\Get-Model.ps1 -Recipe minicpm-v-4.7-fast
.\scripts\Start-Local-Models.ps1
.\scripts\Add-Copilot-Provider.ps1 -Recipe minicpm-v-4.7-fast
```

For thinking mode, replace the recipe id with `minicpm-v-4.7-thinking` in the first and third commands (same file, reasoning on). `Get-Model.ps1` downloads the files below with resume and a SHA-256 check. `Start-Local-Models.ps1` starts the router on `http://127.0.0.1:9930/v1`, which loads the recipe on the first request that names it. `Add-Copilot-Provider.ps1` registers it in the GitHub Copilot app with vision on (close Copilot first; the script backs up Copilot's database).

## Files

The NVFP4 build is esatapedico's MID-HIGH tier GGUF (20.1 GB). It keeps native GGML NVFP4 experts and attention/SSM projections, with a Q8_0 head and embeddings. The six tiers share one NVFP4 backbone and differ only in head precision; their published MMLU is within noise of each other (80.9-82.3%), and MID-HIGH decodes about 15% faster than the BF16-head tiers.

| File | Size | Hugging Face repo |
|---|---|---|
| `MiniCPM-V-4.7-35B-A3B-NVFP4-MID-HIGH.gguf` | 20.1 GB (20,098,628,640 bytes) | [esatapedico/MiniCPM-V-4.7-35B-A3B-NVFP4-GGUF](https://huggingface.co/esatapedico/MiniCPM-V-4.7-35B-A3B-NVFP4-GGUF) |
| `mmproj-MiniCPM-V-4.7-35B-A3B.gguf` | 1.12 GB (1,119,575,968 bytes, vision projector) | [esatapedico/MiniCPM-V-4.7-35B-A3B-NVFP4-GGUF](https://huggingface.co/esatapedico/MiniCPM-V-4.7-35B-A3B-NVFP4-GGUF) |
| `dspark-MiniCPM-V-4_7-35B-A3B-Q8_0.gguf` | 0.42 GB (424,572,928 bytes, DSpark draft) | [openbmb/MiniCPM-V-4.7-35B-A3B-DSpark-gguf](https://huggingface.co/openbmb/MiniCPM-V-4.7-35B-A3B-DSpark-gguf) |

## Settings that matter and why

- **DSpark draft (`draft-dspark`), 3 drafted tokens.** Prose acceptance is only 26-51%, so longer drafts pay off only on copy-heavy output. Three tokens give +62% on code edits and about even on prose; 5 or 7 drafted tokens, or a draft probability cut-off (p-min), halve prose speed (see the table).
- **256K context (`ctx-size 262144`), batch 2048 / micro-batch 2048, `flash-attn on`.**
- **Sampling: temperature 0.7, top-p 0.95, top-k 100, min-p 0, repeat penalty 1.03.** OpenBMB recommends instruct mode, so the `minicpm-v-4.7-fast` preset runs with reasoning off and `minicpm-v-4.7-thinking` with reasoning on, on the same file.
- **Memory: about 34.5 GB with the draft at 256K context versus about 27 GB plain.** The DSpark target-feature buffer grows with context. Start a server only after the previous one has released its GPU memory; the benchmark waits for the GPU to be free first.

## Speed

Test conditions: llama-server timings (`timings.prompt_per_second`, `timings.predicted_per_second`) over OpenAI-style `/v1/chat/completions` requests with `cache_prompt: false`, averaged over 2 runs. Prompts used across recipes: a plain explanation (about 32 prompt tokens, 300 generated), a code edit repeating a 1,633-token file with one rename (600-900 generated), and a 10,340-token log summary (120 generated).

| Variant (256K context) | Prose tok/s | Code edit tok/s | Long-prompt summary tok/s |
|---|---|---|---|
| plain | 79.8 | 78.0 | 70.2 |
| **DSpark, 3 drafted tokens (chosen)** | **84.0** | **126.4** | 67.1 |
| DSpark 5 | 79.2 | 151.8 | 50.6 |
| DSpark 7 | 72.4 | 174.0 | 52.2 |
| DSpark 5-10 with spec-draft-p-min 0.5-0.7 | 34-38 | 153-198 | 30-33 |
| n-gram (ngram-simple 64) | 80.2 | 96.5 | 71.0 |

Streaming tool calls through the router measured 72-88 tok/s on prose.

## Quality notes

At temperature 0, answers are identical with and without the draft. Arithmetic, time and code checks pass, it reads the test image ("HERON 6274") and it emits the `get_weather` tool call. It misses "most moons" (it answers Jupiter, which is a knowledge gap, not a quantization effect).

Prompt caching passes the two-turn check: turn 2 reused 2,216 of 2,239 prompt tokens and answered in 0.63 s. The thinking preset reused 2,173 of 2,206.

## Gotchas

- At 256K context the draft configurations use about 34.5 GB versus about 27 GB plain. If a server fails to start with an out-of-memory error right after another one stopped, wait for the GPU memory to be released first.
- Do not raise the drafted-token count or add a draft probability cut-off to speed up prose: both lose 25-55% on prose (see the table). They only help copy-heavy code output.
- Only one chat model fits in memory at a time. Stop other model servers before benchmarking so nothing else uses the GPU.
