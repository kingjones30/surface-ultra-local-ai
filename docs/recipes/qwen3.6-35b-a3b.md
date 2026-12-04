# Qwen3.6-35B-A3B NVFP4 (NVIDIA experts, Q8_0 attention) with DFlash and MTP drafting

Qwen3.6-35B-A3B (Alibaba Qwen) is a hybrid mixture-of-experts model: 30 gated linear-attention layers plus 10 full-attention layers, 256 experts with 8 active, about 3B active parameters, vision, a built-in MTP layer and a 262,144-token native context. It is a hybrid thinking model (thinking on by default). You would pick it for fast general coding and chat with vision, in instruct mode (`-fast`) or with reasoning on (`-thinking`).

| Recipe | Drafting | Reasoning | Sampling (Qwen's) |
|---|---|---|---|
| `qwen3.6-35b-a3b-fast` | ggml-org's DFlash draft, 4 tokens | off | temperature 0.7, top-p 0.8, top-k 20 |
| `qwen3.6-35b-a3b-thinking` | ggml-org's MTP head, 2 tokens, plus n-gram | on | temperature 0.6, top-p 0.95, top-k 20 |

## Run it

```powershell
.\scripts\Get-Model.ps1 -Recipe qwen3.6-35b-a3b-fast
.\scripts\Start-Local-Models.ps1
.\scripts\Add-Copilot-Provider.ps1 -Recipe qwen3.6-35b-a3b-fast
```

For reasoning mode use `qwen3.6-35b-a3b-thinking` (same model file, plus the MTP head). `Add-Copilot-Provider.ps1` registers the recipe in the GitHub Copilot app with vision on (close Copilot first; the script backs up Copilot's database).

## Files

| File | Size | Hugging Face repo |
|---|---|---|
| `Qwen3.6-35B-A3B-NVFP4-Q8_0-it.gguf` | 20.48 GB (20,480,100,960 bytes) | [CompiledThoughts/Qwen3.6-35B-A3B-NVFP4-Q8_0-it](https://huggingface.co/CompiledThoughts/Qwen3.6-35B-A3B-NVFP4-Q8_0-it) |
| `mmproj-Qwen3.6-35B-A3B-Q8_0.gguf` | 0.61 GB (614,194,304 bytes, vision projector) | [ggml-org/Qwen3.6-35B-A3B-GGUF](https://huggingface.co/ggml-org/Qwen3.6-35B-A3B-GGUF) |
| `dflash-Qwen3.6-35B-A3B-Q8_0.gguf` | 0.42 GB (421,061,056 bytes, DFlash draft, `-fast`) | [ggml-org/Qwen3.6-35B-A3B-GGUF](https://huggingface.co/ggml-org/Qwen3.6-35B-A3B-GGUF) |
| `mtp-Qwen3.6-35B-A3B-Q8_0.gguf` | 1.99 GB (1,990,649,920 bytes, MTP head, `-thinking`) | [ggml-org/Qwen3.6-35B-A3B-GGUF](https://huggingface.co/ggml-org/Qwen3.6-35B-A3B-GGUF) |

The model file holds NVIDIA's calibrated NVFP4 routed experts from `nvidia/Qwen3.6-35B-A3B-NVFP4` unchanged (not re-quantized), with everything else (attention, linear attention, shared experts' gates, embeddings) at Q8_0.

## Settings that matter and why

- **Q8_0 attention, not BF16: +36-45%.** A conversion of the same NVIDIA checkpoint that keeps attention and linear attention in BF16 (neko-legends' `qwen3.6-35b-a3b-nvfp4-mtp.gguf`) read 2.11 GB of attention weights per token instead of 1.09 GB and ran 55.9 / 48.3 / 46.0 tok/s plain; this file runs 76.2 / 69.9 / 64.9.
- **Fast: DFlash, 4 drafted tokens.** Best overall: 87.9 tok/s prose and 146.3 on code edits (2.1x plain). Longer DFlash drafts copy code faster still (24 drafted tokens reached 265.5 tok/s on the BF16-attention file) but drop prose to plain speed.
- **Thinking: MTP head plus n-gram, 2 tokens.** Reasoning text reads like prose; this is the fastest on prose (88.4 tok/s) with 66% of drafts accepted.
- **ggml-org's MTP head, not the one bundled with the model file's repo.** CompiledThoughts' separate MTP file lacks metadata this llama.cpp build requires (`qwen35moe.context_length`); ggml-org's Q8_0 head works with this file.
- **N-gram drafting helps less than on Gemma.** On this hybrid model, n-gram alone reaches 119.6 tok/s on code edits with 41% acceptance (Gemma 4 reaches 260-300), and a shorter n-gram lookup (`spec-ngram-simple-size-n 6`) did not help.
- **Presence penalty left at 0.** Qwen suggests 1.5 for instruct chat, but Copilot work is mostly code, where a presence penalty fights exact copies (and draft acceptance); Qwen's own coding setting is 0.
- **Context: 256K (`ctx-size 262144`), micro-batch 1024, `fit off`.** Memory at 256K with the draft and vision projector: 31.3 GB of GPU memory plus 1.8 GB of shared memory (`-fast`; see Quality).

## Speed

Test conditions as in the Ornith recipe: llama-server timings over `/v1/chat/completions`, `cache_prompt: false`, 2 runs, router models unloaded, 256K context, reasoning off, temperature 0.7 / top-p 0.8 / top-k 20. Prompts: prose (150-word explanation), code edit (rewrite a 2,000-token file, 800 tokens), long-prompt summary (300-line log).

| File + drafting | Prose | Code edit | Long-prompt summary | Drafts accepted (prose) |
|---|---|---|---|---|
| BF16-attention conversion, plain | 55.9 | 48.3 | 46.0 | |
| BF16-attention + MTP 2 / DFlash 4 / n-gram + DFlash 4 | 63.7 / 72.6 / 77.4 | 86.5 / 128.4 / 115.7 | 66.1 / 53.0 / 62.4 | 65% / 39% / 36% |
| **Q8_0-attention (chosen file), plain** | **76.2** | **69.9** | **64.9** | |
| MTP 2 | 85.9 | 101.9 | 66.5 | 67% |
| **DFlash 4 (fast)** | **87.9** | **146.3** | **62.7** | 37% |
| n-gram + DFlash 4 | 79.1 | 110.5 | 75.9 | 38% |
| **n-gram + MTP 2 (thinking)** | **88.4** | **106.2** | **70.3** | 66% |

Prompt reading: about 2,400-3,000 tok/s on these prompts. DFlash2 (`draft-dflash2`) is refused with this draft file ("use draft-dflash").

## Quality

**Divergence from Q8_0** (the Gemma 4 recipe's method: ggml-org's Q8_0 answers 40 varied prompts at temperature 0 with thinking off, and the shipped file is scored on that text, 20 chunks x 512 tokens):

| Build | KLD (mean) | KLD (median) | KLD (99th percentile) | Same top token | Perplexity vs Q8_0 |
|---|---|---|---|---|---|
| NVIDIA NVFP4 experts + Q8_0 (shipped) | **0.031** | 0.006 | 0.29 | **94.0%** | +2.4% |

That is the closest 4-bit build to its Q8_0 of any router recipe (the shipped Gemma 4 26B scores 0.205 / 91.6%): NVIDIA's calibrated NVFP4 experts with everything else at Q8_0 lose very little.

**Checks through the router with the shipped drafting** (temperature 0; the checks of the Gemma 4 recipe, sent through the router the way Copilot sends them):

| Check | `-fast` | `-thinking` |
|---|---|---|
| 14:35 -> 17:10 trip length | 2 hours 35 minutes | same |
| 47 x 83 | 3901 | 3901 |
| Pens at 3 for $4, how many for $48 | 64 (wrong without thinking) | 36 |
| `is_palindrome` in Python | correct | correct |
| Vision: "HERON 6274" | read | read |
| Tool call, plain and streamed (the Copilot path) | `get_weather({"city":"Lisbon"})`, `get_weather({"city":"Paris"})` | same |
| 1,500-token answer | 93.8 tok/s, no crash | 86.4 tok/s |
| Prompt cache, turn 2 reuse | 2,213 of 2,236 tokens (PASS) | 2,173 of 2,200 (PASS) |
| GPU memory of the model process at 256K | 31.3 GB + 1.8 GB shared | 30.1 GB + 2.3 GB shared |

## 32 GB edition (`qwen3.6-35b-a3b-32gb`)

The `-fast` recipe needs 26.1 GB of GPU memory even at 32K, more than a 32 GB laptop can give a model (about 21 GB;
see [which models fit](../which-model-fits.md)). The 32 GB edition is the same model, draft and vision projector with
mudler's **APEX I-Mini** model file: MoE-aware mixed precision (attention, shared experts and the first and last layers
kept at higher precision, the middle layers' experts smaller), imatrix-calibrated. The app lists it under "Fits this PC"
only where the full recipe does not fit at its full context.

| File | Size | Hugging Face repo |
|---|---|---|
| `Qwen3.6-35B-A3B-APEX-I-Mini.gguf` | 14.32 GB (14,316,566,208 bytes) | [mudler/Qwen3.6-35B-A3B-APEX-GGUF](https://huggingface.co/mudler/Qwen3.6-35B-A3B-APEX-GGUF) |
| `mmproj-Qwen3.6-35B-A3B-Q8_0.gguf`, `dflash-Qwen3.6-35B-A3B-Q8_0.gguf` | as above | [ggml-org/Qwen3.6-35B-A3B-GGUF](https://huggingface.co/ggml-org/Qwen3.6-35B-A3B-GGUF) |

Settings are the `-fast` recipe's except **micro-batch 512**: 1.3-1.4 GB less GPU memory than 1024 at every context,
the same generation speed, prompt reading about 20% slower (about 2,000 tok/s against 2,500-2,760).

Speed at a 64K context with the DFlash draft (4 tokens), same method as above:

| Engine, micro-batch | Prose | Code edit | Long-prompt summary |
|---|---|---|---|
| **b12613 (released engine), 512 (shipped)** | **103.3** | **185.7** | **74.6** |
| b12613, 1024 | 99.3 | 183.7 | 80.5 |
| b12974, 1024 | 119.1 | 198.5 | 93.2 |
| b12974, 1024, no draft | 98.0 | 93.7 | 87.5 |

It generates faster than the full recipe (87.9 / 146.3 at 256K on b12613), because it reads fewer bytes per token.

- **GPU memory of the model process** (released engine; b12974 needs 0.2-0.3 GB less): 18.6 GB at 32K, 19.5 GB at
  64K, 25.0 GB at 256K, so a 32 GB laptop runs it at 64K.
- **Quality against the full recipe's file** (20 x 512 tokens of chat text): perplexity +3.4% (1.674 vs 1.619), KL
  divergence 0.080, same top token 91.5%. This is the closest of the three 32 GB editions to its full recipe.
- **Checks through the router** (test PC, b12974, 256K): 2 hours 35 minutes, 3901 and 36 all right; `is_palindrome`
  correct; vision read "heron 6274"; tool call plain and streamed (`get_weather` Lisbon, Paris); 1,500-token answer at
  120.6 tok/s; prompt cache turn 2 reused 2,216 of 2,239 tokens (PASS); load and first reply 11 s.

## Gotchas

- Thinking is on by default in Qwen's template. The `-fast` preset turns it off; the `-thinking` preset keeps it and returns the reasoning separately (`reasoning_content`).
- Only one chat model fits in memory at a time. Unload the router's model before benchmarking.
