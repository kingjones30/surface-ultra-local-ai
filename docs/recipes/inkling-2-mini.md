# Inkling 2 Mini NVFP4 (looped MoE) with n-gram drafting

Inkling 2 Mini (Thinking Machines, released 2026-11-20, Apache 2.0) is a looped mixture-of-experts vision model with 26.4B parameters and about 5.4B effective active per token. You would pick it when you want a compact vision model whose original NVFP4 experts are preserved exactly, with free n-gram drafting that is never slower than no drafting.

## Run it

```powershell
.\scripts\Get-Model.ps1 -Recipe inkling-2-mini-fast
.\scripts\Start-Local-Models.ps1
.\scripts\Add-Copilot-Provider.ps1 -Recipe inkling-2-mini-fast
```

For the near-lossless copy, replace the recipe id with `inkling-2-mini-lossless` in the first and third commands. `Get-Model.ps1` downloads the files below with resume and a SHA-256 check. `Start-Local-Models.ps1` starts the router on `http://127.0.0.1:9930/v1`, which loads the recipe on the first request that names it. `Add-Copilot-Provider.ps1` registers it in the GitHub Copilot app with vision on (close Copilot first; the script backs up Copilot's database).

## Files

No standalone NVFP4 GGUF exists, and ggml-org's conversion re-quantizes the NVFP4 experts to IQ4_NL. The files below keep the checkpoint's NVFP4 experts and their per-expert scales unchanged (confirmed by reading the tensor types from the GGUF headers). Use the copies in the `Mainline_Support` folder, renamed from `.gguf_file` to `.gguf` (same bytes, same SHA-256); the files at the repo root use a layout only unsloth's own llama.cpp fork reads.

| File | Experts, layers 0-19 | Experts, layers 20-23 | Other weights | Size (bytes) | Memory at 128K | Hugging Face repo |
|---|---|---|---|---|---|---|
| `Inkling-2-Mini-UD-Q4_K_XL.gguf` | NVFP4, original | Q8_0 | Q8_0 | 17,629,760,736 | 35-36 GB | [unsloth/Inkling-2-Mini-GGUF](https://huggingface.co/unsloth/Inkling-2-Mini-GGUF) (`Mainline_Support/`, fast preset) |
| `Inkling-2-Mini-UD-Q8_K_XL.gguf` | NVFP4, original | BF16 (exact copy of MXFP8) | BF16 | 22,867,452,896 | 40-41 GB | [unsloth/Inkling-2-Mini-GGUF](https://huggingface.co/unsloth/Inkling-2-Mini-GGUF) (`Mainline_Support/`, lossless preset) |
| `mmproj-Inkling-2-Mini-F16.gguf` | - | - | vision projector | 639,348,160 (saved locally under this name from `mmproj-F16.gguf`) | - | [unsloth/Inkling-2-Mini-GGUF](https://huggingface.co/unsloth/Inkling-2-Mini-GGUF) |
| DSpark draft (unsloth's conversion of `mtp.safetensors`) | - | - | 3-layer block drafter | not recorded in the write-up | - | [unsloth/Inkling-2-Mini-GGUF](https://huggingface.co/unsloth/Inkling-2-Mini-GGUF) |

Re-quantizing to NVFP4 yourself is not recommended: llama.cpp's converter unpacks Inkling's experts to full precision, and ggml's NVFP4 blocks carry no per-tensor scale. Re-quantizing would push small weights into the coarse subnormal range of the UE4M3 block scale (blocks whose largest weight is under about 0.006 would become zeros). Faithful NVFP4 needs the checkpoint's per-expert scales stored as separate `.scale` tensors, which these files have.

## Settings that matter and why

- **A build with Inkling 2 Mini support and the loop-scale fix.** The build needs Inkling 2 Mini support plus the loop-scale fix of 2026-11-21. Without that fix, the second and third passes through the loop lose their NVFP4 scales and output turns to gibberish (perplexity about 130 instead of 7.65). Only builds from 2026-11-21 or later work; the router build qualifies. See [building-llama-cpp.md](../building-llama-cpp.md).
- **Micro-batch 512.** Prompt reading (llama-bench, 4,096 tokens) ran at 508, 522, 464 and 338 tok/s with micro-batches of 256, 512, 1024 and 2048. At 128K context a 2048 micro-batch needs a 54 GB compute buffer and fails to load, so the presets set `ubatch-size = 512` while batch stays 2048.
- **n-gram drafting (`ngram-simple`, up to 64 drafted tokens).** n-gram drafting copies repeated text from the conversation, which costs almost nothing when there is no match; `ngram-simple` was never slower than no drafting, so it is the default.
- **DSpark was tested and rejected as the default.** The model's own 3-layer block drafter accepted 72-89% of drafts when copying code (+22%) but only 15-34% on reasoning prose, where it was 25-50% slower. It has no confidence head, so `--spec-draft-p-min` cannot skip unsure drafts. It needs the DSpark PR build; the router build has it.
- **Sampling: temperature 1.0 with no truncation (top-p 1.0, top-k 0, min-p 0.0)**, per Thinking Machines' generation config and unsloth's guide. The model thinks by default at effort 0.9.
- **128K context (`ctx-size 131072`), `flash-attn on`.** First load takes about 28 s (fast) or 35 s (lossless).

## Speed

Test conditions: llama-server timings at temperature 1.0, two runs per prompt, generation in tok/s. Prompts used across recipes: prose, a code edit, and a long (10K-token) prompt.

| Setup | Prose | Code edit | Long prompt (10K tokens) |
|---|---|---|---|
| Q4_K_XL, no drafting | 35.4 | 33.0 | 30.4 |
| **Q4_K_XL + ngram-simple (default)** | **36.2** | **36.9** | **32.8** |
| Q4_K_XL + ngram-mod | 33.8 | 32.9 | 32.3 |
| Q4_K_XL + DSpark, 3 tokens | 26.7 | 40.4 | 26.8 |
| Q4_K_XL + DSpark, 7 tokens | 18.7 | 40.1 | - |
| Q8_K_XL, no drafting | 27.1 | 26.1 | 24.5 |
| Q8_K_XL + ngram-mod | 28.1 | 31.2 | 26.1 |

## Quality notes

On 24 chunks of 512 tokens of llama.cpp's docs, Q4_K_XL against Q8_K_XL: perplexity 4.4506 vs 4.4533 (ratio 0.9994), mean KL divergence 0.0137, same top token 95.4%. Both gave the same correct answers to fixed questions, read "HERON 6274" from an image, and made a correct `get_weather` tool call.




## 32 GB edition (`inkling-2-mini-32gb`)

The `inkling-2-mini-fast` recipe needs about 35 GB of GPU memory at 128K, more than a 32 GB laptop can give a model
(about 21 GB; see [which models fit](../which-model-fits.md)). The 32 GB edition is the same model with the same
projector, n-gram drafting and sampling in a 3-bit file, unsloth's **UD-IQ3_XXS** (the `Mainline_Support` file,
imatrix-calibrated). The app lists it under "Fits this PC" where the full recipe does not fit at its full context, and
under "Small" on every PC it fits.

| File | Size | Hugging Face repo |
|---|---|---|
| `Inkling-2-Mini-UD-IQ3_XXS.gguf` | 11.66 GB (11,663,310,784 bytes; the full file is 17.63 GB) | [unsloth/Inkling-2-Mini-GGUF](https://huggingface.co/unsloth/Inkling-2-Mini-GGUF) |

Settings are the full recipe's. Speed (tok/s, the speed gate's prompts, two runs each, 128K context, engine b12974-3,
2026-12-26):

| Build | Prose | Code edit | Long prompt |
|---|---|---|---|
| **32 GB edition** | **51.0** | **49.5** | **41.0** |

- **GPU memory of the model process:** 14.4 GB at 32K, 15.7 GB at 64K, 18.3 GB at 128K.
- **Quality against the full recipe's file** (20 x 512 tokens of its own answers to 40 prompts): KL divergence 0.026
  (median 0.004), same top token 94.3%, perplexity +1.1% (1.715 vs 1.697).
- **Checks through the router:** the four fixed answers right; vision read "HERON 6274"; `get_weather` called for
  Lisbon; the 1,500-token answer completed; prompt cache turn 2 reused 2,014 of turn 1's 2,018 prompt tokens (PASS).
- **Long work at the shipped sampling**, asked with thinking off (a four-argument tool call plus a complete Python
  module with unit tests; a round passes with valid arguments, code that compiles, no repeated blocks and a clean
  stop): 3 of 3 rounds passed with room for 16,000 tokens (the full recipe also 3 of 3). It writes 8,000-9,000 tokens
  for this task, so a first run capped at 8,000 passed 2 of 3.

## Gotchas

- Generation is slower than 5.4B active parameters suggest, because each token takes 48 layer passes in llama.cpp's looped implementation; prompt reading is slow too (an open upstream issue). Expect roughly 30-37 tok/s, not hundreds.
- Use only the `Mainline_Support` files renamed to `.gguf`. The repo-root layout loads only in unsloth's fork.
- Do not re-quantize the experts to NVFP4 yourself (see Files above); small-weight blocks would quantize to zeros.
- Only one chat model fits in memory at a time. Stop other model servers before benchmarking so nothing else uses the GPU.
