# Ornith 1.5 35B-A3B (NVFP4) and 9B (Q8_0), with DFlash and MTP drafting

Ornith 1.5 (ornith-ai, August 2026) is a family of reasoning coders post-trained on Qwen 3.5/3.6 with self-improving RL. The 35B-A3B is a Qwen3.6-style hybrid mixture-of-experts model (30 gated linear-attention layers plus 10 full-attention layers, 256 experts with 8 active, about 3B active parameters, vision, one built-in MTP layer); the 9B is dense (24 linear-attention plus 8 full-attention layers, vision). Both are reasoning models: they open every answer with a thinking block unless reasoning is turned off. 1.5 is the newest release; there is no Ornith 2 or 3.

| Recipe | Model file | Drafting | Context | Use it for |
|---|---|---|---|---|
| `ornith-1.5-35b-fast` | 35B-A3B, ornith-ai's NVFP4 experts + Q8_0 attention | ornith-ai's DFlash draft, 4 tokens | 256K | coding in Copilot, thinking off |
| `ornith-1.5-35b-thinking` | same files | n-gram + ornith-ai's DFlash draft, 4 tokens | 256K | the full reasoning model |
| `ornith-1.5-9b-fast` | 9B Q8_0 (ornith-ai) | n-gram + ornith-ai's DFlash draft, 5 tokens | 256K | a small, near-lossless coder, thinking off |
| `ornith-1.5-9b-thinking` | same file | same | 256K | the 9B reasoning model |

## Run it

```powershell
.\scripts\Get-Model.ps1 -Recipe ornith-1.5-35b-fast
.\scripts\Start-Local-Models.ps1
.\scripts\Add-Copilot-Provider.ps1 -Recipe ornith-1.5-35b-fast
```

Use any recipe id from the table. The `-thinking` recipes use the same files as their `-fast` twin, so downloading one gives you both. `Add-Copilot-Provider.ps1` registers the recipe in the GitHub Copilot app with vision on (close Copilot first; the script backs up Copilot's database).

## Files

| File | Size | Hugging Face repo |
|---|---|---|
| `Ornith-1.5-35B-A3B-NVFP4-Q8attn.gguf` | 22.65 GB (22,650,785,344 bytes) | [waseigo/Ornith-1.5-35B-A3B-NVFP4-Q8attn-GGUF](https://huggingface.co/waseigo/Ornith-1.5-35B-A3B-NVFP4-Q8attn-GGUF) |
| `mmproj-Ornith-1.5-35B-BF16.gguf` | 0.90 GB (902,822,240 bytes, vision projector) | [ornith-ai/Ornith-1.5-35B-A3B-GGUF](https://huggingface.co/ornith-ai/Ornith-1.5-35B-A3B-GGUF) |
| `Ornith-1.5-35B-A3B-DFlash-Q8_0.gguf` | 0.42 GB (421,060,960 bytes, DFlash draft) | [na0x2c6/Ornith-1.5-35B-A3B-DFlash-GGUF](https://huggingface.co/na0x2c6/Ornith-1.5-35B-A3B-DFlash-GGUF) |
| `Ornith-1.5-9B-Q8_0.gguf` | 9.79 GB (9,786,060,384 bytes) | [ornith-ai/Ornith-1.5-9B-GGUF](https://huggingface.co/ornith-ai/Ornith-1.5-9B-GGUF) |
| `mmproj-Ornith-1.5-9B-BF16.gguf` | 0.92 GB (921,704,672 bytes, vision projector) | [ornith-ai/Ornith-1.5-9B-GGUF](https://huggingface.co/ornith-ai/Ornith-1.5-9B-GGUF) |
| `Ornith-1.5-9B-DFlash-Q8_0.gguf` | 1.38 GB (1,383,768,320 bytes, DFlash draft) | [aminya/Ornith-1.5-9B-DFlash-GGUF](https://huggingface.co/aminya/Ornith-1.5-9B-DFlash-GGUF) |

The 35B file is waseigo's conversion of ornith-ai's own NVFP4 release (`ornith-ai/Ornith-1.5-35B-A3B-NVFP4`, ModelOpt): the expert weights are the checkpoint's native NVFP4 tensors, not re-quantized, and the FP8 attention and linear-attention projections are stored as Q8_0. The DFlash drafts are plain GGUF conversions of ornith-ai's `Ornith-1.5-35B-A3B-DFlash` and `Ornith-1.5-9B-DFlash` (a conversion made here with llama.cpp's converter gave the same speeds).

## Settings that matter and why

- **Q8_0 attention, not BF16.** The same expert weights decode 76.0 tok/s with Q8_0 attention; conversions that widen the FP8 attention to BF16 read twice the attention bytes per token (see the Qwen3.6 recipe, where the BF16-attention file ran 55.9 tok/s against 76.2).
- **35B fast: DFlash, 4 drafted tokens.** Best overall: code edits 153.4 tok/s (2.1x plain) with prose and long-prompt answers a little above plain. Five drafted tokens push code edits to 166.8 but cost 10-15% on prose and long prompts.
- **35B thinking: n-gram plus the DFlash draft, 4 tokens.** Reasoning text reads like prose, and this is the fastest setup on prose (87.7 tok/s). The model's own MTP layer with n-gram is close (85.1 prose, 77.8 on long prompts) and needs no draft file, but the project's tools expect a draft file for every `draft-*` setting, so the recipe uses DFlash.
- **jzinno's DFlash2 draft is not used.** It reaches 218.3 tok/s on code edits at 10 drafted tokens but drops prose to 60.4.
- **9B: n-gram + DFlash, 5 drafted tokens.** Plain Q8_0 decodes 28.8 tok/s, which is this GPU's memory bandwidth for a 9.8 GB file; the draft lifts prose to 47.9 and code edits to 122.0.
- **9B at Q8_0, not NVFP4.** An NVFP4 9B (Avifenesh's, quantized from BF16 without calibration) runs 67.8 / 176.1 / 50.7 tok/s with the same drafting, about 1.45x faster, but it is below this project's Q8 floor for models that fit at Q8, and ornith-ai's own NVFP4 9B needs a newer llama.cpp than the router's.
- **Sampling: temperature 0.6, top-p 0.95, top-k 20** (ornith-ai's settings for precise coding; presence penalty 0).
- **Context: 256K (`ctx-size 262144`), micro-batch 1024, `fit off`.** Memory at 256K with the draft and vision projector: 31.6 GB of GPU memory plus 2.2 GB shared (35B fast), 24.5 GB plus 2.4 GB shared (9B).
- **Thinking budget on this PC.** The router preset on the development PC adds `reasoning-budget = 4096` to the `-thinking` presets, so a single answer cannot think forever; the catalog's preset keys do not include it, so `Get-Model.ps1` writes the recipe without a cap.

## Speed

Test conditions: llama-server timings (`timings.predicted_per_second`) over `/v1/chat/completions` with `cache_prompt: false`, averaged over 2 runs, router models unloaded, full 256K context, reasoning off, the sampling above. Prompts: prose (a 150-word explanation, up to 400 tokens), code edit (rewrite a 2,000-token Python file with one rename, 800 tokens), long-prompt summary (a 300-line log, short answer). The prompts are the three in `scripts/Bench-Model.ps1`.

**35B-A3B (NVFP4 + Q8_0 attention)**

| Drafting | Prose | Code edit | Long-prompt summary | Drafts accepted (prose) |
|---|---|---|---|---|
| plain | 76.0 | 72.6 | 67.0 | |
| own MTP, 2 tokens | 83.5 | 104.9 | 70.8 | 59% |
| own MTP, 3 tokens | 73.3 | 110.3 | 67.4 | 42% |
| **DFlash, 4 tokens (fast)** | **82.4** | **153.4** | **72.1** | 33% |
| DFlash, 5 tokens | 76.0 | 166.8 | 61.7 | 27% |
| jzinno DFlash2, 6 / 10 tokens | 74.7 / 60.4 | 168.7 / 218.3 | 59.9 / 52.6 | 26% / 15% |
| **n-gram + DFlash 4 (thinking)** | **87.7** | **109.3** | **67.8** | 35% |
| n-gram + own MTP 2 | 85.1 | 109.1 | 77.8 | 58% |

**9B (Q8_0)**

| Drafting | Prose | Code edit | Long-prompt summary |
|---|---|---|---|
| plain | 28.8 | 28.4 | 27.1 |
| n-gram only | 28.6 | 107.8 | 26.8 |
| DFlash 4 / 8 | 46.3 / 37.3 | 95.5 / 78.3 | 36.9 / 39.8 |
| n-gram + DFlash 3 / 4 | 44.5 / 46.5 | 125.4 / 122.1 | 38.3 / 38.2 |
| **n-gram + DFlash 5 (chosen)** | **47.9** | **122.0** | **40.9** |
| NVFP4 9B (not shipped), plain / + n-gram + DFlash 4 | 45.0 / 67.8 | 45.0 / 176.1 | 43.6 / 50.7 |

Prompt reading: 35B about 2,100-2,500 tok/s and 9B about 1,900-2,300 tok/s on these prompts with drafting on. The MTP layer that Avifenesh retrained for the NVFP4 builds uses a trimmed 32,768-token vocabulary and does not load in stock llama.cpp.

## Quality

**Divergence from Q8_0** (the Gemma 4 recipe's method: ornith-ai's Q8_0 of each size answers 40 varied prompts at temperature 0 with thinking off, and each other build is scored on that text, 20 chunks x 512 tokens):

| Build | KLD (mean) | KLD (median) | KLD (99th percentile) | Same top token | Perplexity vs Q8_0 |
|---|---|---|---|---|---|
| 35B: ornith-ai NVFP4 + Q8_0 attention (shipped) | **0.045** | 0.005 | 0.52 | **93.4%** | +2.9% |
| 9B: Q8_0 (shipped) | reference | | | | |
| 9B: NVFP4 quantized from BF16 (Avifenesh, not shipped) | 0.125 | 0.018 | 1.31 | 88.7% | +10.2% |

The 35B build tracks its Q8_0 closely: ornith-ai's calibrated NVFP4 experts with Q8_0 attention lose very little. The uncalibrated NVFP4 9B drifts several times more, which is why the 9B ships at Q8_0.

**Checks through the router with the shipped drafting** (temperature 0; the checks of the Gemma 4 recipe, sent through the router the way Copilot sends them):

| Check | 35B fast | 35B thinking | 9B fast | 9B thinking |
|---|---|---|---|---|
| 14:35 -> 17:10 trip length | 2 h 35 min | same | same | same |
| 47 x 83 | 3901 | 3901 | 3901 | 3901 |
| Pens at 3 for $4, how many for $48 | 64 (wrong without thinking) | 36 | 48 (wrong without thinking) | 36 |
| `is_palindrome` in Python | correct | correct | correct | correct |
| Vision: "HERON 6274" | read | read | read | read |
| Tool call, plain and streamed (the Copilot path) | `get_weather` Lisbon / Paris | same | same | same |
| 1,500-token answer | 83.1 tok/s, no crash | 92.7 tok/s | 52.4 tok/s | 48.2 tok/s |
| Prompt cache, turn 2 reuse | 2,213 of 2,236 (PASS) | 2,173 of 2,211 (PASS) | 2,214 of 2,236 (PASS) | 2,173 of 2,236 (PASS) |
| GPU memory of the model process at 256K | 31.6 GB + 2.2 GB shared | 31.6 + 2.2 | 24.5 + 2.4 | 24.5 + 2.4 |

With reasoning on, the 35B thought for 75-580 characters on these short questions and the 9B for 70-500; both answered all four correctly.

## 35B 32 GB edition (`ornith-1.5-35b-32gb`)

The 35B fast recipe needs 26.8 GB of GPU memory even at 32K, more than a 32 GB laptop can give a model (about 21 GB;
see [which models fit](../which-model-fits.md)). The 32 GB edition is the same model, draft and vision projector with
mudler's **APEX I-Mini** model file: MoE-aware mixed precision (attention, shared experts and the first and last layers
kept at higher precision, the middle layers' experts smaller), imatrix-calibrated. The app lists it under "Fits this PC"
only where the full recipe does not fit at its full context. The larger APEX I-Compact file (16.54 GB) would need about
3 GB more, which a 32 GB laptop does not have.

| File | Size | Hugging Face repo |
|---|---|---|
| `Ornith-1.5-35B-A3B-APEX-I-Mini.gguf` | 13.47 GB (13,467,210,976 bytes) | [mudler/Ornith-1.5-35B-A3B-APEX-GGUF](https://huggingface.co/mudler/Ornith-1.5-35B-A3B-APEX-GGUF) |
| `mmproj-Ornith-1.5-35B-BF16.gguf`, `Ornith-1.5-35B-A3B-DFlash-Q8_0.gguf` | as above | as above |

Settings are the 35B fast recipe's except **micro-batch 512**: 1.3-1.4 GB less GPU memory than 1024 at every context,
about the same generation speed, prompt reading about 20% slower (about 1,700-1,970 tok/s against 2,290-2,480).

Speed at a 64K context with the DFlash draft (4 tokens), same method as above:

| Engine, micro-batch | Prose | Code edit | Long-prompt summary |
|---|---|---|---|
| **b12613 (previous engine), 512 (shipped)** | **88.7** | **172.5** | **84.6** |
| b12613, 1024 | 94.4 | 178.9 | 73.3 |
| b12974, 1024 | 108.0 | 199.2 | 76.0 |
| b12974, 1024, no draft | 100.3 | 96.4 | 87.4 |

It generates faster than the full recipe (82.4 / 153.4 at 256K on b12613), because it reads fewer bytes per token.

- **GPU memory of the model process** (engine b12613; b12974 needs 0.2-0.3 GB less): 18.1 GB at 32K, 19.0 GB at
  64K, 24.4 GB at 256K, so a 32 GB laptop runs it at 128K where a model gets 20.8 GB or more, else at 64K.
- **Quality against the full recipe's file** (20 x 512 tokens of chat text): perplexity +11.3% (1.795 vs 1.614), KL
  divergence 0.191, same top token 87.5%. It drifts more than the Qwen3.6 (0.080) and KAT-Coder (0.103) editions; on a
  32 GB laptop pick it for Ornith's style, and the Qwen3.6 edition when you want the closest to its full recipe.
- **Checks through the router** (test PC, b12974, 256K): 2 h 35 min and 3901 right; pens at 3 for $4 answered 48
  (wrong without thinking, like the full recipe's 64); `is_palindrome` correct; vision read "HERON 6274"; tool call plain
  and streamed (`get_weather` Lisbon, Paris); 1,500-token answer at 99.0 tok/s; prompt cache turn 2 reused 2,214 of 2,237
  tokens (PASS); load and first reply 13 s.


## 9B 24 GB edition (`ornith-1.5-9b-24gb`)

The `ornith-1.5-9b-fast` recipe needs 17.0 GB of GPU memory even at 32K, more than a 24 GB laptop can give a model
(about 13.5 GB; see [which models fit](../which-model-fits.md)). The 24 GB edition is the same model with the same
draft, projector and sampling in a smaller file, ornith-ai's own **Q4_K_M**. A 3-bit file (bartowski's IQ3_XXS, 4.28
GB) was tried first and is not used: it answered 47 x 83 with 3941 instead of 3901 at every context. The app lists it
under "Fits this PC" where the full recipe does not fit at its full context, and under "Small" on every PC it fits.

| File | Size | Hugging Face repo |
|---|---|---|
| `Ornith-1.5-9B-Q4_K_M.gguf` | 5.78 GB (5,780,090,816 bytes; the full file is 9.79 GB) | [ornith-ai/Ornith-1.5-9B-GGUF](https://huggingface.co/ornith-ai/Ornith-1.5-9B-GGUF) |

Settings are the full recipe's except **micro-batch 512** (it uses 1024), which needs less GPU memory. Speed (tok/s,
the speed gate's prompts, two runs each, 256K context, engine b12974-3, 2026-12-26):

| Build | Prose | Code edit | Long prompt |
|---|---|---|---|
| **24 GB edition** | **67.4** | **132.4** | **56.6** |
| Full recipe, same prompts | 48.8 | 123.0 | 40.5 |

- **GPU memory of the model process:** 11.4 GB at 32K, 12.8 GB at 64K, 20.6 GB at 256K.
- **Quality against the full recipe's file** (20 x 512 tokens of its own answers to 40 prompts): KL divergence 0.024
  (median 0.001), same top token 95.8%, perplexity +2.3% (1.589 vs 1.553).
- **Checks through the router:** the four fixed answers right; vision read "HERON 6274"; `get_weather` called for
  Lisbon; the 1,500-token answer completed; prompt cache turn 2 reused 2,214 tokens (turn 1's 2,179-token prompt and
  part of its answer) (PASS).
- **Long work at the shipped sampling**, asked with thinking off (a four-argument tool call plus a complete Python
  module with unit tests; a round passes with valid arguments, code that compiles, no repeated blocks and a clean
  stop): 7 of 8 rounds passed, the same as the full recipe (7 of 8). The one miss was a syntax error; the full
  recipe's was an answer without tests. Both often put the tests in a second code block.

## Gotchas

- These are reasoning models. With reasoning on, give them room: the 35B can think for a few thousand tokens before answering, so small `max_tokens` values return an empty answer.
- With a draft type that does not match the draft file, llama-server logs the error and serves without drafting. Check the log for `adding speculative implementation`.
- Only one chat model fits in memory at a time. Unload the router's model before benchmarking.
