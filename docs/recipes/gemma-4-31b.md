# Gemma 4 31B (NVIDIA NVFP4, MTP + n-gram drafting, 256K)

Gemma 4 31B (Google) is the dense flagship of the Gemma 4 family: 60 layers with sliding-window plus global attention, vision, a 262,144-token native context and a 262K vocabulary. Being dense, every token reads all 31B weights, so on this GPU drafting matters more than for the mixture-of-experts models: plain decoding is bandwidth-bound at about 14 tok/s and Google's MTP draft head more than doubles it. You would pick it when you want the strongest Gemma 4 and can live with about 30 tok/s on prose.

The other Gemma 4 sizes (26B-A4B, 12B, E4B) are in [Gemma 4](gemma-4.md).

## Run it

```powershell
.\scripts\Get-Model.ps1 -Recipe gemma-4-31b-fast
.\scripts\Start-Local-Models.ps1
.\scripts\Add-Copilot-Provider.ps1 -Recipe gemma-4-31b-fast
```

`Add-Copilot-Provider.ps1` registers it in the GitHub Copilot app with vision on (close Copilot first; the script backs up Copilot's database).

## Files

| File | Size | Hugging Face repo |
|---|---|---|
| `Gemma-4-31B-IT-NVFP4-MID-HIGH.gguf` | 17.99 GB (17,992,342,944 bytes) | [esatapedico/Gemma-4-31B-IT-NVFP4-GGUF](https://huggingface.co/esatapedico/Gemma-4-31B-IT-NVFP4-GGUF) |
| `mtp-gemma-4-31B-it-Q8_0.gguf` | 0.51 GB (514,687,104 bytes, MTP draft head) | [ggml-org/gemma-4-31B-it-GGUF](https://huggingface.co/ggml-org/gemma-4-31B-it-GGUF) |
| `mmproj-F16.gguf`, saved as `mmproj-gemma-4-31B-it-F16.gguf` | 1.20 GB (1,198,957,024 bytes, vision projector) | [unsloth/gemma-4-31B-it-GGUF](https://huggingface.co/unsloth/gemma-4-31B-it-GGUF) |

The model file is esatapedico's GGUF of `nvidia/Gemma-4-31B-IT-NVFP4`: NVIDIA's calibrated NVFP4 weights for the feed-forward and attention projections (410 tensors, not re-quantized) with a Q8_0 embedding head. The HIGHEST tier of the same repo keeps attention at higher precision; it was slower and is not used (see Speed and Quality).

## Settings that matter and why

- **Google's MTP draft head plus n-gram drafting, 3 drafted tokens (`spec-type ngram-simple,draft-mtp`).** MTP lifts prose from 13.7 to about 31 tok/s (58% of drafts accepted); n-gram drafting adds code edits at 136.8 tok/s (11x plain).
- **3 tokens, not 5.** Five MTP tokens tie on prose (31.2) and long prompts (21.4) and are worse once n-gram is added (30.3 / 147.5).
- **No DFlash.** ggml-org's DFlash draft for 31B is slower than MTP on every prompt (28.1 / 41.2 / 16.1 tok/s).
- **KV cache at q8_0 (`cache-type-k q8_0`, `cache-type-v q8_0`).** With the f16 cache the GPU is full at 256K before the vision projector is even loaded (40,331 of 40,960 MiB; the 1.5 GB DFlash draft no longer fit), so the shipped preset with vision would not load; q8_0 brings it to 36,641 MiB for 2-9% less speed (31.7 vs 32.5 tok/s on prose).
- **Sampling: temperature 1.0, top-k 64, top-p 0.95** (Google's), thinking off.
- **Context: 256K (`ctx-size 262144`), micro-batch 1024, `fit off`** (MTP needs `fit off`).

## Speed

Test conditions as in the [Ornith recipe](ornith-1.5.md): llama-server timings over `/v1/chat/completions`, `cache_prompt: false`, 2 runs, router models unloaded, 256K context, thinking off, Google's sampling. Prompts: prose (150-word explanation), code edit (rewrite a 2,000-token file, 800 tokens), long-prompt summary (300-line log).

| File, KV cache + drafting | Prose | Code edit | Long-prompt summary | Whole-GPU memory used (MiB of 40,960) |
|---|---|---|---|---|
| MID-HIGH, f16, plain | 13.7 | 12.2 | 11.9 | 40,238 |
| MID-HIGH, f16, MTP 3 / MTP 5 | 31.0 / 31.2 | 39.6 / 51.3 | 21.6 / 21.4 | 40,331 |
| MID-HIGH, f16, n-gram + MTP 3 / 5 | 32.5 / 30.3 | 151.1 / 147.5 | 21.2 / n/a | 40,347 |
| MID-HIGH, f16, DFlash 4 | out of GPU memory at 256K | | | |
| **MID-HIGH, q8_0, n-gram + MTP 3 (chosen)** | **31.7** | **136.8** | **19.6** | **36,641** |
| MID-HIGH, q8_0, DFlash 4 | 28.1 | 41.2 | 16.1 | 38,543 |
| HIGHEST, q8_0, n-gram + MTP 3 | 26.2 | 112.2 | 18.4 | 40,339 |

These runs had no vision projector loaded; whole-GPU memory includes the Windows desktop's share. Through the router with the vision projector, the shipped preset's model process uses 38.1 GB of GPU memory plus 3.1 GB of shared (system) memory. Prompt reading: about 820-1,050 tok/s (dense 31B).

## Quality

**Divergence from Q8_0** (the method of the [Gemma 4 recipe](gemma-4.md): ggml-org's Q8_0 answers 40 varied prompts at temperature 0 with thinking off, and each build is scored on that text, 20 chunks x 512 tokens):

| Build | KLD (mean) | KLD (median) | KLD (99th percentile) | Same top token | Perplexity vs Q8_0 |
|---|---|---|---|---|---|
| NVIDIA NVFP4, MID-HIGH (shipped) | **0.269** | 0.001 | 4.98 | **90.2%** | +5.9% |
| NVIDIA NVFP4, HIGHEST (higher-precision attention) | 0.165 | 0.001 | 3.18 | 93.0% | +7.1% |

MID-HIGH lands next to the shipped Gemma 4 26B build (0.205 / 91.6%). HIGHEST tracks Q8_0 more closely but decodes 17-21% slower and fills the GPU at 256K even with the q8_0 cache, so it is the choice only if fidelity matters more than speed.

**Checks through the router with the shipped drafting** (temperature 0, thinking off; the checks of the Gemma 4 recipe, sent through the router the way Copilot sends them):

| Check | Result |
|---|---|
| 14:35 -> 17:10 trip length | 2 hours 35 minutes |
| 47 x 83 | 3901 |
| Pens at 3 for $4, how many for $48 | 36 |
| `is_palindrome` in Python | correct |
| Vision: "HERON 6274" | read (MTP and the vision projector together, no crash) |
| Tool call, plain and streamed (the Copilot path) | `get_weather({"city":"Lisbon"})`, `get_weather({"city":"Paris"})` |
| 1,500-token answer with MTP on | 27.6 tok/s, no crash |
| Prompt cache, turn 2 reuse | 2,176 of 2,241 tokens (PASS) |
| GPU memory of the model process at 256K | 38.1 GB + 3.1 GB shared |

## Gotchas

- Dense 31B is the slowest model on the router: prompt reading is about 1,000 tok/s, so a 50,000-token Copilot context takes about a minute the first time (prompt caching makes later turns fast).
- Only one chat model fits in memory at a time, and this one uses about 38 GB of the GPU's memory at 256K.
