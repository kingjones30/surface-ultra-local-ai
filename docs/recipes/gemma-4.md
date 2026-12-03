# Gemma 4: 26B-A4B, 12B, E4B and E2B (NVFP4 + two kinds of drafting)

The dense 31B has its own recipe: [Gemma 4 31B](gemma-4-31b.md). The smallest size, E2B, is at the end of this page
([Gemma 4 E2B](#gemma-4-e2b)).

Google's Gemma 4 family reads images, uses sliding-window plus global attention and has a 262K-token vocabulary. Three
sizes run well on the Surface Laptop Ultra: the **26B-A4B** mixture-of-experts model (about 3.8B active parameters per
token) for the best quality, the dense **12B**, and the small, very fast **E4B**. All three run with thinking off and
Google's sampling (temperature 1.0, top-k 64, top-p 0.95).

The speed trick is **two kinds of drafting at once** (`spec-type = ngram-simple,draft-mtp`): Google's own MTP draft head
(the `gemma4-assistant` model in unsloth's GGUF repos) speeds up ordinary writing, and n-gram drafting copies repeated
text from the conversation, which makes code edits 3-5x faster.

## Run it

```powershell
.\scripts\Get-Model.ps1 -Recipe gemma-4-26b-a4b-fast
.\scripts\Start-Local-Models.ps1
.\scripts\Add-Copilot-Provider.ps1 -Recipe gemma-4-26b-a4b-fast
```

The 12B and E4B use NVFP4 files built for this machine (below); until those are published for download, build them
yourself with the commands under "Build the 12B and E4B files".

## Files

| Model | File | Size | Source |
|---|---|---|---|
| 26B-A4B | `Gemma4-26b-NVFP4Q8.gguf` | 14.4 GB | [catlilface/Gemma-4-26B-A4B-NVFP4-GGUF](https://huggingface.co/catlilface/Gemma-4-26B-A4B-NVFP4-GGUF): a GGUF of [nvidia/Gemma-4-26B-A4B-NVFP4](https://huggingface.co/nvidia/Gemma-4-26B-A4B-NVFP4) |
| 26B-A4B | `mtp-gemma-4-26B-A4B-it-Q8_0.gguf` (draft head), `mmproj-F16.gguf` (vision) | 0.46 GB, 1.19 GB | [unsloth/gemma-4-26B-A4B-it-GGUF](https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF) |
| 12B | `gemma-4-12b-it-NVFP4-Q8A.gguf` | 7.8 GB | built from [unsloth/gemma-4-12b-it-GGUF](https://huggingface.co/unsloth/gemma-4-12b-it-GGUF) BF16 (below); draft head and projector from the same repo |
| E4B | `gemma-4-E4B-it-NVFP4-Q8A.gguf` | 5.3 GB | built from [unsloth/gemma-4-E4B-it-GGUF](https://huggingface.co/unsloth/gemma-4-E4B-it-GGUF) BF16 (below); draft head and projector from the same repo |

## Why these builds

- **26B-A4B:** NVIDIA's Model Optimizer NVFP4 experts with calibrated scales, and Q8_0 attention and shared feed-forward.
  It tracks Q8_0 far better than the all-NVFP4 QAT conversion and is as fast once drafting is on.
- **12B and E4B:** no ready-made NVFP4 GGUF keeps calibration scales; they all quantize every linear layer, attention
  included, to NVFP4. ggml's NVFP4 has no per-tensor scale and Gemma's small weights land in the coarse range of the
  FP8 block scale, so attention suffers most. These builds keep attention at Q8_0 (the layout NVIDIA uses for the 26B)
  with NVFP4 feed-forward and Q6_K embeddings, which fixes most of it for about 17% more bytes.
- Google's QAT checkpoints were trained for Q4_0, not NVFP4, so their NVFP4 conversions do not keep the QAT advantage.

## Speed

tok/s, two runs each, other models unloaded, full context. Prompts: prose (about a 200-token answer), code edit (rewrite
a 2,000-token file, 800 tokens), long-prompt summary (4,000-token log, short answer; noisy because the answers are
short).

| Model | Plain (prose / code edit) | **Shipped: n-gram + MTP** (prose / code edit / long prompt) |
|---|---|---|
| 26B-A4B (MTP 2 drafted tokens) | 56.6 / 48.2 | **87.3 / 285.8 / 57.1** |
| 12B (MTP 3) | 28.7 / 24.8 | **59.1 / 298.5 / 50.6** |
| E4B (MTP 3) | 65.0 / 60.9 | **107.3 / 475.8 / 72.2** |

Other options measured on the 26B: MTP alone (2 tokens) 83.1 / 85.1; DSpark 3 drafted tokens on the QAT build 93.9 prose
but slow on long prompts and +12 GB of memory at 256K; DFlash 4 on the QAT build 68.5 / 111.9. Longer MTP drafts lose on
prose. Rank on measured tok/s, not draft acceptance: the most-accepted drafts were not the fastest.

Prompt reading: 26B about 1,900-2,800 tok/s, 12B about 1,500-2,200, E4B about 6,000-9,000. GPU memory at full context
with the draft head: 26B 24.4 GB, 12B 16.9 GB, E4B 8.6 GB.

## Quality

Divergence from each model's own Q8_0, measured on the Q8_0's answers to 40 varied prompts (code, maths, writing, two
other languages; 20 chunks x 512 tokens). Instruct models score perplexity around 130 on raw documentation, so raw-text
KLD mostly measures noise.

| Build | KLD (mean) | Same top token | Perplexity vs Q8_0 |
|---|---|---|---|
| 26B NVIDIA NVFP4Q8 (shipped) | 0.205 | 91.6% | +7% |
| 26B QAT all-NVFP4 | 0.589 | 79.4% | +27% |
| 12B NVFP4 FFN + Q8_0 attention (shipped) | 0.564 | 83.1% | +24% |
| 12B community all-NVFP4 | 0.846 | 77.1% | +59% |
| E4B NVFP4 FFN + Q8_0 attention (shipped) | 0.086 | 91.8% | +11% |
| E4B community all-NVFP4 | 0.214 | 86.0% | +26% |

Checks with the shipped drafting on (temperature 0, thinking off): all three get the trip length, 47 x 83 and the
`is_palindrome` code right, read "HERON 6274" from an image and make the `get_weather` tool call. A 1,500-token answer
with MTP on ran at 84 (26B), 55 (12B) and 105 (E4B) tok/s without a crash. On "pens at 3 for $4, how many for $48" the
12B answers 48 and the E4B 16 (wrong); their Q8_0 originals give the same answers, so that is the models answering
without thinking, not the quantization.

Prompt caching passes on all three (turn 2 reused 2,176 of 2,235, 2,176 of 2,234 and 2,212 of 2,231 prompt tokens),
with no extra flags for the sliding-window attention.

## Build the 12B and E4B files

Download the BF16 GGUF (`gemma-4-12b-it-BF16.gguf`, 23.8 GB, or `gemma-4-E4B-it-BF16.gguf`, 15.1 GB) from the unsloth
repos above, then run `llama-quantize` from the engine build (`.\scripts\Build-LlamaCpp.ps1` builds it into
`bin\llama.cpp\`). NVFP4 is set per tensor:

```powershell
.\bin\llama.cpp\llama-quantize.exe --token-embedding-type q6_K --tensor-type ffn_gate=nvfp4 --tensor-type ffn_up=nvfp4 --tensor-type ffn_down=nvfp4 gemma-4-12b-it-BF16.gguf gemma-4-12b-it-NVFP4-Q8A.gguf Q8_0 16
.\bin\llama.cpp\llama-quantize.exe --token-embedding-type q6_K --tensor-type per_layer_token_embd=q6_K --tensor-type ffn_gate=nvfp4 --tensor-type ffn_up=nvfp4 --tensor-type ffn_down=nvfp4 gemma-4-E4B-it-BF16.gguf gemma-4-E4B-it-NVFP4-Q8A.gguf Q8_0 16
```

Each takes under a minute. Router settings for both: `spec-type = ngram-simple,draft-mtp`, `spec-draft-n-max = 3`,
`spec-draft-ngl = all`, `fit = off` (MTP needs it), `ubatch-size = 1024`, `reasoning = off`, context 262144 (12B) or
131072 (E4B).

## Gemma 4 E2B

The smallest Gemma 4 (about 2B effective parameters, per-layer embeddings, vision), added 2026-12-02. It uses a
published file, unsloth's Q8_0, with Google's MTP draft head and n-gram drafting.

```powershell
.\scripts\Get-Model.ps1 -Recipe gemma-4-e2b-fast
.\scripts\Add-Copilot-Provider.ps1 -Recipe gemma-4-e2b-fast
```

| File | Size | Source |
|---|---|---|
| `gemma-4-E2B-it-Q8_0.gguf` | 5.05 GB (5,048,352,864 bytes) | [unsloth/gemma-4-E2B-it-GGUF](https://huggingface.co/unsloth/gemma-4-E2B-it-GGUF) |
| `MTP/mtp-gemma-4-E2B-it-Q8_0.gguf` (draft head), `mmproj-F16.gguf` saved as `mmproj-gemma-4-E2B-it-F16.gguf` (vision) | 0.10 GB, 0.99 GB | same repo |

Speed (same prompts and method as above, 128K context, thinking off):

| Drafting | Prose | Code edit | Long-prompt summary |
|---|---|---|---|
| plain | 73.3 | 65.1 | 64.9 |
| n-gram | 70.7 | 367.4 | 63.1 |
| MTP 3 | 93.8 | 166.4 | 81.1 |
| **n-gram + MTP 2 (shipped)** | **99.0** | **478.0** | **85.9** |
| n-gram + MTP 3 | 93.3 | 500.6 | 83.4 |

Two drafted tokens win on prose and long prompts; three only on code edits. Prompt reading: about 8,500-10,700 tok/s.
On this machine E2B is not faster than E4B (107.3 / 475.8 with the same drafting): models this small are limited by
fixed per-token overhead, not by their size, so pick E4B unless memory is tight.

Checks through the router (temperature 0, thinking off): trip length, 47 x 83 and `is_palindrome` correct; "pens at 3
for $4" answered 12 (wrong without thinking, like the E4B); "HERON 6274" read from an image; `get_weather` tool calls
plain and streamed; a 1,500-token answer at 101.1 tok/s; prompt cache turn 2 reused 2,211 of 2,230 tokens (PASS). The
model process uses 5.5 GB of GPU memory plus 3.7 GB shared at 128K; load and first reply took 13 s.

## Gotchas

- MTP drafting needs `fit = off`.
- The draft head files are separate downloads (`MTP/` folder in unsloth's repos); keep the projector and the draft head
  from the same repo as the model size you run.
- Licence: Gemma 4 is Apache 2.0 (see the model cards).
