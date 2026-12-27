# Qwen3.8-27B (NVIDIA NVFP4-QAD, DFlash2 draft, vision)

Qwen3.8-27B is a dense 27B-parameter chat model (64 layers, three linear-attention layers per full-attention layer) with
vision. You would pick it for strong general chat and editing quality from a dense model; being dense, every token reads
all of its weights, so it is the slowest family on the router and depends on drafting for speed.

Since 2026-12-02 the recipe uses **NVIDIA's NVFP4-QAD weights** (`nvidia/Qwen3.8-27B-NVFP4-QAD`, quantization-aware
distilled: NVIDIA trained the 4-bit weights to match the full model, rather than rounding them after the fact) in
waseigo's GGUF, which moves NVIDIA's 4-bit payload into llama.cpp's NVFP4 blocks bit for bit and completes the MTP head.
It replaced ggml-org's Q4_K_M: the same prose speed, prompts read about 65% faster, and vision.

## Run it

```powershell
.\scripts\Get-Model.ps1 -Recipe qwen3.8-27b-fast
.\scripts\Start-Local-Models.ps1
.\scripts\Add-Copilot-Provider.ps1 -Recipe qwen3.8-27b-fast
```

## Files

| File | Size | Hugging Face repo |
|---|---|---|
| `Qwen3.8-27B-NVFP4-QAD-MTP.gguf` | 19.23 GB (19,226,568,928 bytes) | [waseigo/Qwen3.8-27B-NVFP4-QAD-MTP-GGUF](https://huggingface.co/waseigo/Qwen3.8-27B-NVFP4-QAD-MTP-GGUF) |
| `mmproj-Qwen3.8-27B-QAD-BF16.gguf` (vision) | 0.93 GB (931,146,272 bytes) | same repo |
| `dflash-Qwen3.8-27B-Q4_0.gguf` (DFlash2 draft) | 1.09 GB (1,094,346,272 bytes) | [ggml-org/Qwen3.8-27B-GGUF](https://huggingface.co/ggml-org/Qwen3.8-27B-GGUF) |

## Settings that matter and why

- **ggml-org's DFlash2 draft, 7 tokens (`draft-dflash2`).** Prose 27.6 and code edits 59.8 tok/s against 14.6 / 14.2
  plain. The file's own MTP head is slower: 2 tokens 24.6 / 29.7, 3 tokens 24.9 / 34.5, with n-gram 23.6 / 56.6.
- **128K context (`ctx-size 131072`), micro-batch 1024, `fit off`.**
- **At least 1,024 tokens per image (`image-min-tokens 1024`).** With the model's own minimum, Build with Copilot's
  960x240 test label got about 300 image tokens and was read as "HERON 024" (twice, temperature 0); at 1,024 it read
  "HERON 6274" (Surface Laptop Ultra, 2026-12-11, engine b12974). Only images cost more prompt tokens.
- **Sampling: temperature 0.6, top-k 20, top-p 0.95, min-p 0.0.** Reasoning is left at the model's default (it reasons
  first), as before; the speed tests below ran with thinking off.

## Speed

Test conditions as in the [Ornith recipe](ornith-1.5.md): llama-server timings, `cache_prompt: false`, 2 runs, router
models unloaded, 128K context, thinking off. Both files were measured the same day on the same engine.

| File, drafting | Prose | Code edit | Long-prompt summary | Prompt reading | Whole-GPU memory used (MiB) |
|---|---|---|---|---|---|
| NVFP4-QAD, plain | 14.6 | 14.2 | 13.6 | 980-1,030 tok/s | 26,758 |
| NVFP4-QAD, MTP 2 / 3 | 24.6 / 24.9 | 29.7 / 34.5 | 22.1 / 20.8 | 930-990 tok/s | 28,781 / 28,924 |
| NVFP4-QAD, n-gram + MTP 3 | 23.6 | 56.6 | 23.6 | 920-980 tok/s | 28,924 |
| **NVFP4-QAD, DFlash2 7 (shipped)** | **27.6** | **59.8** | **17.7** | **950-1,020 tok/s** | **30,209** |
| Q4_K_M (the old recipe), DFlash2 7 | 28.1 | 71.5 | 29.2 | 570-620 tok/s | 32,744 |

The trade: the old Q4_K_M file decodes code edits about 16% faster, while the QAD file reads prompts about 65% faster
(a 50,000-token Copilot context: about 50 s against 85 s the first time) and keeps NVIDIA's distilled weights. The
long-prompt answers are short (57-73 tokens), so that column is noisy.

## Checks through the router

| Check | Result |
|---|---|
| 14:35 -> 17:10 trip length | 2 hours 35 minutes |
| 47 x 83 | 3901 |
| Pens at 3 for $4, how many for $48 | 36 |
| `is_palindrome` in Python | correct |
| Vision: "HERON 6274" | read (needs `image-min-tokens 1024` since engine b12974; see Settings) |
| Tool call, plain and streamed | `get_weather({"city":"Lisbon"})`, `get_weather({"city":"Paris"})` |
| 1,500-token answer (reasoning on) | 20.8 tok/s, no crash |
| Prompt cache, turn 2 reuse | 2,211 of 2,238 tokens (PASS) |
| GPU memory of the model process at 128K | 30.6 GB + 3.1 GB shared |




## 32 GB edition (`qwen3.8-27b-32gb`)

The `qwen3.8-27b-fast` recipe needs 26.8 GB of GPU memory even at 32K, more than a 32 GB laptop can give a model
(about 21 GB; see [which models fit](../which-model-fits.md)). The 32 GB edition is the same model with the same
draft, projector and sampling in a 3-bit file, unsloth's **UD-IQ3_XXS** (imatrix-calibrated, important layers kept
larger). The app lists it under "Fits this PC" where the full recipe does not fit at its full context, and under
"Small" on every PC it fits.

| File | Size | Hugging Face repo |
|---|---|---|
| `Qwen3.8-27B-UD-IQ3_XXS.gguf` | 10.93 GB (10,934,860,704 bytes; the full file is 19.23 GB) | [unsloth/Qwen3.8-27B-GGUF](https://huggingface.co/unsloth/Qwen3.8-27B-GGUF) |

Settings are the full recipe's except **micro-batch 512** (it uses 1024), which needs less GPU memory. Speed (tok/s,
the speed gate's prompts, two runs each, 128K context, engine b12974-3, 2026-12-26):

| Build | Prose | Code edit | Long prompt |
|---|---|---|---|
| **32 GB edition** | **49.2** | **75.6** | **46.6** |
| Full recipe, same prompts | 42.6 | 62.6 | 35.1 |

- **GPU memory of the model process:** 17.0 GB at 32K, 19.2 GB at 64K, 23.7 GB at 128K.
- **Quality against the full recipe's file** (20 x 512 tokens of its own answers to 40 prompts): KL divergence 0.066
  (median 0.005), same top token 92.5%, perplexity +4.5% (1.459 vs 1.397).
- **Checks through the router:** the four fixed answers right; vision read "HERON 6274"; `get_weather` called for
  Lisbon; the 1,500-token answer completed; prompt cache turn 2 reused 2,211 of turn 1's 2,215 prompt tokens (PASS).
- **Long work at the shipped sampling**, asked with thinking off (a four-argument tool call plus a complete Python
  module with unit tests; a round passes with valid arguments, code that compiles, no repeated blocks and a clean
  stop): 3 of 3 rounds passed (the full recipe also 3 of 3).

## Gotchas

- Qwen reasons before it answers, and the reasoning counts toward `max_tokens`; raise the limit if answers get cut off.
- Dense 27B: loading takes about 40 s and prompt reading is about 1,000 tok/s, so a long first Copilot turn takes a while
  (prompt caching makes later turns fast).
