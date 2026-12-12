# Qwen4-35B-A3B (Q4_K_M, MTP draft, 256K)

Qwen4-35B-A3B (Qwen, released 2026-12-03) is a new architecture, not a Qwen3.6 refresh: a 40-layer hybrid mixture of
experts (35B total, 3B active per token; three Gated DeltaNet linear-attention layers per Qwen Sparse Attention layer;
256 experts, 8 active, plus a shared expert; 4-branch hyper-connection residuals) with a **20B per-layer n-gram
embedding table**, a 1-layer MTP head, vision, and a native 1,048,576-token context. Its card leads with token
efficiency: shorter thinking at every effort level.

**It needs llama.cpp b12974 or later** (Qwen 4 support, pull request #33626, merged 2026-12-03): the app's engine
`engine-12974-2` or later runs it; older engines cannot load it.

| Recipe | Drafting | Reasoning | Sampling (Qwen's) |
|---|---|---|---|
| `qwen4-35b-a3b-fast` | ggml-org's MTP head, 2 tokens | on, low effort | temperature 1.0, top-p 0.95, top-k 20 |
| `qwen4-35b-a3b-thinking` | ggml-org's MTP head, 2 tokens | on, default (high) effort | temperature 1.0, top-p 0.95, top-k 20 |

## Run it

```powershell
.\scripts\Get-Model.ps1 -Recipe qwen4-35b-a3b-fast
.\scripts\Start-Local-Models.ps1
.\scripts\Add-Copilot-Provider.ps1 -Recipe qwen4-35b-a3b-fast
```

For the default reasoning effort use `qwen4-35b-a3b-thinking` (same files). It needs a PC with 64 GB or more: 26.6 GB
of GPU memory at 32K, 34.9 GB at 256K ([which model fits](../which-model-fits.md)).

## Files

| File | Size | Hugging Face repo |
|---|---|---|
| `Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf` (metadata) | 0.01 GB | [ggml-org/Qwen4-35B-A3B-GGUF](https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF) |
| `Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf` | 28.0 GB | same repo |
| `Qwen4-35B-A3B-Q4_K_M-00003-of-00003.gguf` | 4.9 GB | same repo |
| `mtp-Qwen4-35B-A3B-Q8_0.gguf` (MTP head) | 2.0 GB | same repo |
| `mmproj-Qwen4-35B-A3B-bf16.gguf` (vision, BF16) | 0.9 GB | [bartowski/Qwen4-35B-A3B-GGUF](https://huggingface.co/bartowski/Qwen4-35B-A3B-GGUF) |

The router is given the first part; llama.cpp opens the other two from the same folder.

**File history.** The speed and quality numbers below were measured on ggml-org's first upload (one 36.0 GB imatrix
`Q4_K_M`). On 2026-12-04 ggml-org moved it to `ggml-org/Qwen4-35B-A3B-GGUF-old`, and by 2026-12-11 that repo was gone, so
downloads failed with HTTP 401. The recipe now uses ggml-org's current files (converted 2026-12-07): the same 882 tensors
with the same shapes (checked header to header), no imatrix, the small non-expert tensors at Q8_0 and the n-gram table at
IQ4_NL. ggml-org no longer ships a BF16 projector, so the vision file is bartowski's BF16 one, whose tensors and types
match the measured file exactly. Checksums are in `recipes/catalog.json`.

## Settings that matter and why

- **`load-mode = mmap` and `no-host = true` (required on RTX Spark).** The n-gram table is 13.4 GB in this file. llama.cpp
  reads it row by row from the memory-mapped file ("lazy mode", on by default for tensors over 4 GiB), so it never needs
  to sit in memory. The default load mode copies it into pinned host memory instead, which fails on a PC whose system
  RAM is what is left after the GPU carve-out (about 23 GB on the 64 GB test PC): `CUDA error: out of memory` at load.
  With both settings the GPU holds about 23 GB of weights at 32K and the model process 34.4 GB at 256K.
- **MTP head, 2 drafted tokens.** Better than 3 on prose and long prompts in both modes (below).
- **Two presets, both reasoning:**
  - `qwen4-35b-a3b-fast` uses Qwen4's own **low reasoning effort** (`reasoning-effort = low`):
    a few tokens of thinking, then the answer. Thinking fully off was tested and dropped: Qwen4 then skips tool calls
    (it answered 3 of 6 weather questions from thin air instead of calling `get_weather`, and ignored the tool with an
    agent system prompt), which breaks Copilot's agent mode. Low effort called the tool 6 of 6 times, 0.7 s each.
  - `qwen4-35b-a3b-thinking` uses Qwen4's default high effort.
  - Sampling: Qwen's thinking settings, temperature 1.0, top-p 0.95, top-k 20.
- **Context: 256K** (`ctx-size 262144`), micro-batch 1024, `fit off`. The model supports 1M.

## Speed

Test conditions as in the [Ornith recipe](ornith-1.5.md): llama-server timings, `cache_prompt: false`, 2 runs, router
models unloaded, 256K context.

| File, mode, drafting | Prose | Code edit | Long-prompt summary | Whole-GPU memory used (MiB) |
|---|---|---|---|---|
| Q4_K_M, thinking off, plain | 67.5 | 66.7 | 59.0 | 29,537 |
| Q4_K_M, thinking off, MTP 2 / 3 | 71.8 / 62.2 | 86.3 / 92.6 | 59.6 / 51.6 | 32,684 |
| Q4_K_M, thinking off, n-gram + MTP 3 | 62.8 | 84.8 | 59.4 | 32,683 |
| **Q4_K_M, thinking on, MTP 2 (both presets)** | **66.5** | **87.6** | **72.0** | **32,857** |
| Q4_K_M, thinking on, MTP 3 / n-gram + MTP 3 | 61.2 / 63.2 | 84.7 / 78.6 | 64.4 / 63.3 | 32,683 |
| Q6_K, thinking off, plain / MTP 3 | 58.7 / 57.9 | 58.4 / 82.1 | 53.2 / 48.0 | 36,398 / 39,541 |

Q6_K is slower and fills the 40 GB GPU at 256K, so the recipe uses Q4_K_M. Prompt reading: about 1,400-1,800 tok/s.

## Quality

Q4_K_M against Q6_K on 20 x 512 tokens of chat text: perplexity +1.0% (1.903 vs 1.884), KL divergence 0.042, same top
token 93.8%.

## Checks through the router

| Check | fast (low effort) | thinking (high effort) |
|---|---|---|
| 14:35 -> 17:10 trip length, 47 x 83, pens at 3 for $4 | 2 hours 35 minutes, 3901, 36 | same |
| `is_palindrome` in Python | correct | correct |
| Vision: "HERON 6274" | read | read |
| Tool call, plain and streamed | `get_weather` Lisbon, Paris; 6 of 6 weather prompts | `get_weather` Lisbon, Paris; 6 of 6 |
| 1,500-token answer | 61.0 tok/s | 62.4 tok/s |
| Prompt cache, turn 2 reuse | 2,185 of 2,245 (PASS) | 2,185 of 2,245 (PASS) |
| Load + first reply through the router | 30 s | 30 s |
| GPU memory of the model process at 256K | 34.4 GB + 0.5 GB shared | 34.4 GB + 0.5 GB shared |

## Gotchas

- Without `load-mode = mmap` and `no-host = true` the load fails with a CUDA out-of-memory error even though the GPU
  has room: it is the pinned host copy of the n-gram table that does not fit.
- The n-gram table is read from disk on demand: keep the model on an SSD.
- Licence: Apache 2.0.
