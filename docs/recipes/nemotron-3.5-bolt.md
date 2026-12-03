# NVIDIA Nemotron 3.5 Bolt: 74B-A9B 24GB and E4B

NVIDIA's Nemotron 3.5 Bolt models (October 2026) are built for running everyday agentic work locally:

- **Bolt 74B-A9B 24GB**: a 74B-parameter Mamba-2/Transformer hybrid "LatentMoE" with 9B active parameters per token and
  a C-RADIO vision encoder, shipped by NVIDIA in a native 2-bit format (quantization-aware training) so it fits in about
  24 GB. NVIDIA's card puts it ahead of Qwen3.6-35B-A3B and Gemma 4 26B-A4B on agentic benchmarks (Terminal-Bench 2.1,
  BrowseComp, GPQA, WebArena with vision).
- **Bolt E4B**: a small agentic model built on Gemma 4 E4B, with vision, shipped as NVIDIA's own Q4_K_M ("4GB").

Both come with NVIDIA's own drafters for speculative decoding.

## Run it

```powershell
.\scripts\Get-Model.ps1 -Recipe nemotron-3.5-bolt-74b-fast    # or nemotron-3.5-bolt-e4b-fast
.\scripts\Start-Local-Models.ps1
.\scripts\Add-Copilot-Provider.ps1 -Recipe nemotron-3.5-bolt-74b-fast
```

## Files

| Recipe | File | Size | Hugging Face repo |
|---|---|---|---|
| 74B | `NVIDIA-Nemotron-3.5-Bolt-74B-A9B-24GB.gguf` | 22.02 GB (22,018,326,528 bytes) | [nvidia/NVIDIA-Nemotron-3.5-Bolt-74B-A9B-24GB-GGUF](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Bolt-74B-A9B-24GB-GGUF) |
| 74B | `mmproj-NVIDIA-Nemotron-3.5-Bolt-74B-A9B-24GB.gguf` (vision) | 1.73 GB (1,733,692,736 bytes) | same repo |
| 74B | `NVIDIA-Nemotron-3.5-Bolt-74B-A9B-24GB-LiLiCorr.gguf` (drafter) | 1.00 GB (998,242,560 bytes) | [nvidia/NVIDIA-Nemotron-3.5-Bolt-74B-A9B-24GB-LiLiCorr-GGUF](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Bolt-74B-A9B-24GB-LiLiCorr-GGUF) |
| E4B | `Nemotron-3.5-Bolt-E4B-Q4_K_M.gguf` | 6.18 GB (6,180,446,208 bytes) | [nvidia/NVIDIA-Nemotron-3.5-Bolt-E4B-4GB](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Bolt-E4B-4GB) |
| E4B | `Nemotron-3.5-Bolt-E4B-mmproj-BF16.gguf` (vision) | 0.99 GB (991,551,840 bytes) | same repo |
| E4B | `Nemotron-3.5-Bolt-E4B-DFlash-BF16.gguf` (DFlash draft) | 0.74 GB (736,812,096 bytes) | [nvidia/NVIDIA-Nemotron-3.5-Bolt-E4B-4GB-DFlash](https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Bolt-E4B-4GB-DFlash) |

## Settings that matter and why

- **74B: NVIDIA's "32GB recipe"** (256K context, f16 KV cache, micro-batch 2048, the LiLiCorr drafter with 7 tokens).
  The GPU here has 40 GB, so the larger recipe fits: about 30 GB for the whole GPU at 256K before the vision projector.
  The engine loads the drafter as its own speculative type (`draft-lilicorr`) when the preset says `draft-dflash`.
- **74B: no n-gram drafting.** Adding it to the drafter drops code edits from 92.5 to 50.3 tok/s.
- **E4B: NVIDIA's DFlash draft plus n-gram drafting, 7 tokens.** Code edits 190.3 tok/s against 141.2 with DFlash alone,
  for about 7% less on prose (67.3 vs 72.5).
- **Thinking off, NVIDIA's sampling** (temperature 1.0, top-p 0.95, no top-k). Both models also have a thinking mode
  (chat-template `enable_thinking`).
- **E4B context: 64K** (the model's maximum).

## Speed

Test conditions as in the [Ornith recipe](ornith-1.5.md): llama-server timings, `cache_prompt: false`, 2 runs, router
models unloaded, thinking off.

| Model, drafting | Prose | Code edit | Long-prompt summary | Prompt reading | Whole-GPU memory used (MiB) |
|---|---|---|---|---|---|
| 74B, plain | 35.2 | 33.4 | 32.4 | 900-1,100 tok/s | 26,758 |
| 74B, LiLiCorr 6 | 47.3 | 84.5 | 27.6 | 690-880 tok/s | 30,026 |
| **74B, LiLiCorr 7 (shipped)** | **47.9** | **92.5** | **27.0** | 740-880 tok/s | **30,194** |
| 74B, n-gram + LiLiCorr 7 | 46.5 | 50.3 | 29.3 | 740-880 tok/s | 30,194 |
| E4B, plain | 47.7 | 43.8 | 43.4 | 3,700-4,000 tok/s | 7,054 |
| E4B, n-gram | 48.8 | 170.0 | 44.0 | 3,800-4,200 tok/s | 7,060 |
| E4B, DFlash 4 / 7 | 66.8 / 72.5 | 111.5 / 141.2 | 62.1 / 64.3 | 2,600-2,900 tok/s | 9,986 |
| **E4B, n-gram + DFlash 7 (shipped)** | **67.3** | **190.3** | **59.8** | 2,550-2,630 tok/s | **9,994** |

The long-prompt answers are short (40-90 tokens), so that column is noisy. Whole-GPU memory includes the Windows
desktop's share (about 2.4 GB).

## Checks through the router

Temperature 0, thinking off, sent through the router the way Copilot sends them, with the shipped drafting:

| Check | 74B | E4B |
|---|---|---|
| 14:35 -> 17:10 trip length | 2 hours 35 minutes | 2 hours and 35 minutes |
| 47 x 83 | 3901 | 3901 |
| Pens at 3 for $4, how many for $48 | 36 | 16 (wrong without thinking) |
| `is_palindrome` in Python | correct | correct |
| Vision: "HERON 6274" | read | read |
| Tool call, plain and streamed | `get_weather` Lisbon, Paris | `get_weather` Lisbon, Paris |
| 1,500-token answer | 47.1 tok/s, no crash | 76.5 tok/s, no crash |
| Prompt cache, turn 2 reuse | 2,151 of 2,173 (PASS) | 2,208 of 2,227 (PASS) |
| Load + first reply through the router | 72 s | 17 s |
| GPU memory of the model process | 31.2 GB + 2.1 GB shared (256K) | 9.1 GB + 4.1 GB shared (64K) |

## Gotchas

- The E4B Q4_K_M decodes slower than this repo's own NVFP4 build of plain Gemma 4 E4B (47.7 vs 65.0 tok/s plain); it is
  NVIDIA's agent fine-tune, not a faster Gemma.
- Licence: 74B OpenMDW 1.1; E4B NVIDIA Open Model License (see the model cards).
