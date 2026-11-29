# Qwen3.8-27B with DFlash2

Qwen3.8-27B is a dense 27B-parameter chat model. You would pick it when you want strong general chat and editing quality on a single GPU, with generation about 4x faster than without speculative decoding thanks to the DFlash2 draft that ships beside the model.

## Run it

```powershell
.\scripts\Get-Model.ps1 -Recipe qwen3.8-27b-fast
.\scripts\Start-Local-Models.ps1
.\scripts\Add-Copilot-Provider.ps1 -Recipe qwen3.8-27b-fast
```

`Get-Model.ps1` downloads the files below with resume and a SHA-256 check. `Start-Local-Models.ps1` starts the router on `http://127.0.0.1:9930/v1`, which loads this recipe on the first request that names `qwen3.8-27b-fast`. `Add-Copilot-Provider.ps1` registers it in the GitHub Copilot app (close Copilot first; the script backs up Copilot's database).

## Files

| File | Size | Hugging Face repo |
|---|---|---|
| `Qwen3.8-27B-Q4_K_M.gguf` | 18.1 GB (19,403,684,480 bytes) | [ggml-org/Qwen3.8-27B-GGUF](https://huggingface.co/ggml-org/Qwen3.8-27B-GGUF) |
| `dflash-Qwen3.8-27B-Q4_0.gguf` | 1.0 GB (1,094,346,272 bytes) | [ggml-org/Qwen3.8-27B-GGUF](https://huggingface.co/ggml-org/Qwen3.8-27B-GGUF) |

## Settings that matter and why

- **DFlash2 draft (`draft-dflash2`, up to 7 drafted tokens).** Qwen3.8-27B is dense (64 layers, 3 linear-attention layers per full-attention layer) with no MTP layers, so generation is limited by memory bandwidth. That is the case where a good draft helps most: the 1.9B draft tagged `dflash2` with an 8-token block takes generation from 12-13 tok/s to 42-52 tok/s.
- **`--spec-draft-n-max 7`.** This follows the llama.cpp DFlash2 example: block size 8 minus the anchor token.
- **128K context (`ctx-size 131072`), batch 2048 / micro-batch 2048, `flash-attn on`.** Prompt reading is fast at these settings.
- **Sampling: temperature 0.6, top-k 20, top-p 0.95, min-p 0.0.** These are the recipe's tested settings.
- **Memory: 35-36 GB at 128K context.** That is more than the roughly 29 GB estimate, because the draft adds about 6 GB, so this recipe cannot share the machine with Flint. Only one chat model fits in memory at a time.

Note: Qwen reasons first, and that reasoning counts toward `max_tokens`, so leave headroom in the requested token limit.

## Speed

Test conditions: llama-server timings (`timings.prompt_per_second`, `timings.predicted_per_second`) over OpenAI-style `/v1/chat/completions` requests with `cache_prompt: false`, averaged over 2 runs. Prompts used across recipes: a plain explanation (about 32 prompt tokens, 300 generated), a code edit repeating a 1,633-token file with one rename (600-900 generated), and a 10,340-token log summary (120 generated).

| Test | Generation (tok/s) | Drafts accepted |
|---|---|---|
| Short chat | 46-52 | 59-75% |
| Tool call | 42 | 49% |
| 5.5K-token prompt | 52 | 68% |
| Same prompt, no draft | 12-13 | none |

## Quality notes

The write-up reports a completed live tool call at 42 tok/s with 49% draft acceptance. No other quality spot-checks are recorded for this recipe beyond the draft-acceptance figures above.

## Gotchas

- The server uses 35-36 GB, not the estimated 29 GB, because the draft adds about 6 GB. Start this recipe with other model servers stopped so nothing else uses the GPU.
- Qwen reasons before it answers, and the reasoning tokens count toward `max_tokens`. If answers get cut off, raise the token limit rather than changing the sampling settings.
