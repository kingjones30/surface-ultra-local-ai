# GLM-4.7-Flash Q8_0 (n-gram drafting, 200K context)

GLM-4.7-Flash (Z.ai) is a 30B-total mixture-of-experts model with about 3.2B active parameters: 47 layers with DeepSeek-style multi-head latent attention, 64 experts with 4 active, text only, 202,752-token native context. It is a thinking model (interleaved thinking on by default). You would pick it for an agentic coder at Q8_0 quality with a small KV cache, in instruct mode (`-fast`) or with reasoning on (`-thinking`).

| Recipe | Reasoning | Sampling (Z.ai's defaults) |
|---|---|---|
| `glm-4.7-flash-fast` | off | temperature 1.0, top-p 0.95 |
| `glm-4.7-flash-thinking` | on | temperature 1.0, top-p 0.95 |

## Run it

```powershell
.\scripts\Get-Model.ps1 -Recipe glm-4.7-flash-fast
.\scripts\Start-Local-Models.ps1
.\scripts\Add-Copilot-Provider.ps1 -Recipe glm-4.7-flash-fast
```

For reasoning mode use `glm-4.7-flash-thinking` (same file). There is no vision projector: the model is text only.

## Files

| File | Size | Hugging Face repo |
|---|---|---|
| `GLM-4.7-Flash-Q8_0.gguf` | 31.84 GB (31,842,799,968 bytes) | [unsloth/GLM-4.7-Flash-GGUF](https://huggingface.co/unsloth/GLM-4.7-Flash-GGUF) |

## Settings that matter and why

- **Q8_0, not a 4-bit file.** Z.ai publishes no FP4 checkpoint, so the 4-bit files are community quantizations. Unsloth's MXFP4_MOE (17.0 GB) is about 20% faster (58.6 vs 48.3 tok/s on prose) but drifts further from the original (see Quality); Q8_0 fits with the full context, so it is the shipped file.
- **KV cache at q8_0 (`cache-type-k q8_0`, `cache-type-v q8_0`).** At the full 202,752-token context the f16 cache fills the GPU to 40,317 of its 40,960 MiB, leaving almost nothing for the desktop or other programs; q8_0 frees about 1.7 GB (38,600 MiB) at the same speed (48.3 vs 48.8 tok/s on prose).
- **N-gram drafting only, 64 tokens.** Code edits go from 43.9 to 83.0 tok/s; prose is unchanged. GLM-4.7-Flash has no MTP weights in any release (its config declares one MTP layer, but the checkpoint and every GGUF ship none), and thoughtworks' EAGLE3 draft (`GLM-4.7-Flash-Eagle3`, converted with llama.cpp's converter) crashes this llama.cpp build on the first request (`layer input tensor is null`: the build does not capture the hidden states EAGLE3 needs from this architecture).
- **Context: 200K (`ctx-size 202752`), micro-batch 1024.**

## Speed

Test conditions as in the Ornith recipe: llama-server timings over `/v1/chat/completions`, `cache_prompt: false`, 2 runs, router models unloaded, full context, reasoning off, temperature 1.0 / top-p 0.95. Prompts: prose (150-word explanation), code edit (rewrite a 2,000-token file, 800 tokens), long-prompt summary (300-line log).

| File + drafting | Prose | Code edit | Long-prompt summary | Whole-GPU memory used (MiB of 40,960) |
|---|---|---|---|---|
| MXFP4_MOE, plain | 58.6 | 52.3 | 43.7 | 30,062 |
| MXFP4_MOE + n-gram | 58.9 | 104.0 | 45.6 | 30,070 |
| Q8_0, f16 cache, plain / + n-gram | 48.8 / 48.8 | 45.5 / 84.0 | 38.5 / 38.0 | 40,317 |
| Q8_0, q8_0 cache, plain | 48.3 | 43.9 | 36.6 | 38,600 |
| **Q8_0, q8_0 cache + n-gram (chosen)** | **48.0** | **83.0** | **35.2** | 38,610 |

With reasoning on (`glm-4.7-flash-thinking`), the recipe check on AC measured prose 45.1, code edit 44.4 and long prompt
36.1 tok/s (Jones 2, 2026-12-12, engine b12974). Code edits lose the n-gram gain because the model writes new thinking
text before the code, and drafting only speeds up text it can copy. The thinking recipe's speed target is therefore its
prose figure, not the 83.0 code-edit figure of `-fast`.

Whole-GPU memory includes the Windows desktop's share. Through the router, the shipped preset's model process uses 38.3 GB of GPU memory plus 0.9 GB of shared (system) memory. Prompt reading: about 1,600-2,200 tok/s on these prompts.

## Quality

**Divergence from Q8_0** (the method of the Gemma 4 recipe: the Q8_0 file answers 40 varied prompts at temperature 0 with thinking off, and each other build is scored on that text, 20 chunks x 512 tokens): the shipped file is the Q8_0 reference itself. Unsloth's MXFP4_MOE, the fastest 4-bit option, drifts a lot:

| Build | KLD (mean) | KLD (median) | KLD (99th percentile) | Same top token |
|---|---|---|---|---|
| Q8_0 (shipped) | reference | | | |
| MXFP4_MOE | 0.719 | 0.028 | 17.6 | 85.6% |

For scale, the shipped Gemma 4 26B NVFP4 build scores 0.205 / 91.6% against its Q8_0, and the rejected community all-NVFP4 12B 0.846 / 77.1%.

**Checks through the router with the shipped drafting** (temperature 0; the checks of the Gemma 4 recipe, sent through the router the way Copilot sends them):

| Check | `-fast` | `-thinking` |
|---|---|---|
| 14:35 -> 17:10 trip length | 2 hours 35 minutes | same |
| 47 x 83 | 3901 | 3901 |
| Pens at 3 for $4, how many for $48 | 36 | 36 |
| `is_palindrome` in Python | correct | correct |
| Tool call, plain and streamed (the Copilot path) | `get_weather({"city":"Lisbon"})`, `get_weather({"city":"Paris"})` | same |
| 1,500-token answer | 45.1 tok/s, no crash | 45.3 tok/s |
| Prompt cache, turn 2 reuse | 1,981 of 1,992 tokens (PASS) | 1,945 of 1,957 (PASS) |
| GPU memory of the model process at 200K | 38.3 GB + 0.9 GB shared | same |

## Gotchas

- Thinking is on by default in GLM's template; the `-fast` preset turns it off.
- Only one chat model fits in memory at a time, and this one uses about 38 GB of the GPU's memory, so close other GPU-heavy programs before loading it.
