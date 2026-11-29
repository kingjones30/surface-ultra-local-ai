# Muse Glimmer 30B NVFP4 with DFlash

Muse Glimmer 30B is a dense vision-language model (27.8B text parameters) that reads images as well as text. You would pick it when you want vision in Copilot plus fast prompt reading (about 1.8x faster than its Q4_K_M form on the FP4 tensor cores), using NVFP4 weights with a DFlash draft.

## Run it

```powershell
.\scripts\Get-Model.ps1 -Recipe muse-glimmer-30b-fast
.\scripts\Start-Local-Models.ps1
.\scripts\Add-Copilot-Provider.ps1 -Recipe muse-glimmer-30b-fast
```

`Get-Model.ps1` downloads the files below with resume and a SHA-256 check. `Start-Local-Models.ps1` starts the router on `http://127.0.0.1:9930/v1`, which loads this recipe on the first request that names `muse-glimmer-30b-fast`. `Add-Copilot-Provider.ps1` registers it in the GitHub Copilot app with vision on (close Copilot first; the script backs up Copilot's database).

## Files

| File | Size | Hugging Face repo |
|---|---|---|
| `Muse-Glimmer-30B-NVFP4-MID-HIGH.gguf` | 15.86 GB (17,031,167,936 bytes) | [esatapedico/Muse-Glimmer-30B-NVFP4-GGUF](https://huggingface.co/esatapedico/Muse-Glimmer-30B-NVFP4-GGUF) (from RedHatAI's NVFP4 checkpoint; Q8_0 head tensors) |
| `dflash-Muse-Glimmer-30B-Q4_0.gguf` | 1.35 GB (1,451,097,504 bytes) | [ggml-org/Muse-Glimmer-30B-GGUF](https://huggingface.co/ggml-org/Muse-Glimmer-30B-GGUF) (DFlash v1, 16-token block) |
| `mmproj-Muse-Glimmer-30B-Q8_0.gguf` | 1.91 GB (2,051,685,312 bytes) | [ggml-org/Muse-Glimmer-30B-GGUF](https://huggingface.co/ggml-org/Muse-Glimmer-30B-GGUF) (vision projector) |

## Settings that matter and why

- **A patched build (or llama.cpp b12613 and later).** Stock llama.cpp b12532 cannot run this model's NVFP4 GGUFs: it passes `NULL` instead of the NVFP4 per-tensor scales for the attention gate and the three FFN projections, and a request on the stock build fails with HTTP 500. The fix is four lines in `src/models/muse-glimmer.cpp`. The router build applies NVFP4 scale tensors automatically, so no patch is needed there. See [building-llama-cpp.md](../building-llama-cpp.md).
- **NVFP4 over Q4_K_M.** On the same binary, NVFP4 generates 6-14% faster than Q4_K_M (a dense model is memory-bound, and the files are similar in size) and reads prompts about 1.8x faster on the FP4 tensor cores.
- **DFlash draft (`draft-dflash`), 15 drafted tokens.** Draft settings were chosen on Q4_K_M: 15 tokens beat 7, and the Q8_0 draft tied while using 1.2 GB more memory.
- **128K context (`ctx-size 131072`), batch 2048 / micro-batch 2048, `flash-attn on`.**
- **Sampling: temperature 1.0, top-p 0.95.**
- **Memory: 28.1 GB at 128K context. Loads in 29 seconds.**

## Speed

Test conditions: llama-server timings (`timings.prompt_per_second`, `timings.predicted_per_second`) over OpenAI-style `/v1/chat/completions` requests with `cache_prompt: false`, averaged over 2 runs. Prompts used across recipes: a plain explanation (about 32 prompt tokens, 300 generated), a code edit repeating a 1,633-token file with one rename (600-900 generated), and a 10,340-token log summary (120 generated). Sampled text changes draft acceptance between runs, so compare within one table: the same Q4_K_M + DFlash setup measured 38-59 tok/s in an earlier run.

| Setup (patched build) | Generation, plain / code edit / long (tok/s) | Prompt (tok/s) | Drafts accepted |
|---|---|---|---|
| NVFP4 plain | 16.4 / 15.9 / 16.1 | 1,342-1,528 | none |
| NVFP4 + DFlash, 15 tokens (chosen) | 35.5 / 56.9 / 42.2 | 1,419-1,514 | 15-27% |
| Q4_K_M + DFlash, 15 tokens | 31.1 / 50.9 / 39.9 | 802-804 | 13-27% |

For reference, plain Q4_K_M generated 14 tok/s.

## Quality notes

On two deterministic prompts (a time calculation and a Python function), NVFP4 and Q4_K_M gave identical, correct answers, and the GGUF's author reports perplexity of about 8.2 for this family. Live tests: a tool call at 63.6 tok/s, and the text "ORCA 7319" read from a generated image.

## Gotchas

- On llama.cpp b12532 or older without the scale fix, this model's NVFP4 GGUF repeats one token (or fails outright). Use the router build or a build from b12613 on, which attaches the scales automatically.
- If you ever fall back to the Q4_K_M weights, they run on the stock build but generate and read prompts more slowly (see the table above).
- Only one chat model fits in memory at a time. Stop other model servers before benchmarking so nothing else uses the GPU.
