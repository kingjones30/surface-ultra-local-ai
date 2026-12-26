# Liquid AI LFM: LFM2.5-24B-A2B, LFM3-1.7B and LFM3-VL-2B

Liquid AI's models use a hybrid of short convolutions and a few attention layers, which keeps them small and cheap per
token. Three of their newest run here:

- **LFM2.5-24B-A2B** (October 2026): the largest and last LFM2.5, a 24B mixture-of-experts model with about 2B active
  parameters per token. Text only, and a pure reasoning model: it always thinks before it answers.
- **LFM3-1.7B** (October 2026): the first LFM3, a 1.7B model for local agents, tool calls and structured output. Liquid
  says it is not meant for agentic coding.
- **LFM3-VL-2B** (October 2026): LFM3 with vision, for documents, charts, app screens and finding objects in images.

Liquid publishes its own GGUFs, including NVFP4 builds (Blackwell's 4-bit format) and QAD builds (quantization-aware
distilled 4-bit), so nothing here is re-quantized.

## Run it

```powershell
.\scripts\Get-Model.ps1 -Recipe lfm2.5-24b-a2b-thinking   # or lfm3-1.7b-fast, lfm3-vl-2b-fast
.\scripts\Start-Local-Models.ps1
.\scripts\Add-Copilot-Provider.ps1 -Recipe lfm2.5-24b-a2b-thinking
```

## Files

| Recipe | File | Size | Hugging Face repo |
|---|---|---|---|
| lfm2.5-24b-a2b-thinking | `LFM2.5-24B-A2B-QAD-Q4_0.gguf` | 13.58 GB (13,578,190,880 bytes) | [LiquidAI/LFM2.5-24B-A2B-GGUF](https://huggingface.co/LiquidAI/LFM2.5-24B-A2B-GGUF) |
| lfm3-1.7b-fast | `LFM3-1.7B-NVFP4.gguf` | 1.28 GB (1,280,019,776 bytes) | [LiquidAI/LFM3-1.7B-GGUF](https://huggingface.co/LiquidAI/LFM3-1.7B-GGUF) |
| lfm3-vl-2b-fast | `LFM3-VL-2B-NVFP4.gguf` | 1.28 GB (1,280,020,064 bytes) | [LiquidAI/LFM3-VL-2B-GGUF](https://huggingface.co/LiquidAI/LFM3-VL-2B-GGUF) |
| lfm3-vl-2b-fast | `mmproj-LFM3-VL-2B-F16.gguf` (vision) | 0.38 GB (378,996,032 bytes) | [LiquidAI/LFM3-VL-2B-GGUF](https://huggingface.co/LiquidAI/LFM3-VL-2B-GGUF) |

## Settings that matter and why

- **LFM2.5-24B-A2B: no drafting.** Liquid's DSpark draft (`LiquidAI/LFM2.5-24B-A2B-DSpark-GGUF`) is slower here at every
  setting: 4 tokens 88.4 / 97.7 / 95.7, 9 tokens 79.5 / 97.9 / 71.3 (prose / code edit / long prompt) against
  109.7 / 104.4 / 98.4 plain. N-gram drafting does not help either (107.7 / 99.4 / 96.8), because almost every token is
  reasoning, which does not repeat the prompt. Reasoning stays on (the model always reasons).
- **LFM3: n-gram drafting.** It nearly doubles code edits (206 vs 118 tok/s) and costs a few percent on prose.
- **Thinking off for LFM3** (`reasoning = off`). Liquid notes that turning thinking off can be inconsistent on hard
  reasoning tasks; see the checks below.
- **Sampling (Liquid's):** LFM2.5 temperature 0.1, top-k 50, repetition penalty 1.05; LFM3 temperature 0.1, top-k 50,
  top-p 1.0, repetition penalty 1.1.
- **Context:** LFM2.5-24B 128K (its maximum), LFM3-1.7B 256K, LFM3-VL-2B 128K (their GGUFs' maximums).

## Speed

Test conditions as in the [Ornith recipe](ornith-1.5.md): llama-server timings, `cache_prompt: false`, 2 runs, router
models unloaded.

| Recipe, drafting | Prose | Code edit | Long-prompt summary | Prompt reading | Whole-GPU memory used (MiB) |
|---|---|---|---|---|---|
| LFM2.5-24B-A2B, plain, reasoning on (shipped) | **109.7** | **104.4** | **98.4** | 3,200 tok/s | 18,533 |
| LFM3-1.7B, plain | 128.4 | 118.5 | 112.1 | 7,000-8,000 tok/s | 5,827 |
| LFM3-1.7B, n-gram (shipped) | **117.3** | **206.2** | **113.4** | 9,000-10,000 tok/s | 5,822 |
| LFM3-VL-2B, plain | 120.6 | 116.2 | 112.9 | 7,300-8,300 tok/s | 6,518 |
| LFM3-VL-2B, n-gram (shipped) | **117.4** | **203.0** | **112.1** | 8,900-11,900 tok/s | 6,527 |

Whole-GPU memory includes the Windows desktop's share (about 2.4 GB). The two small models are limited by fixed
per-token overhead on this machine rather than by their size: a 1.7B model decodes at about the same speed as Gemma 4
E4B.

## Checks through the router

Temperature 0, with the shipped drafting and reasoning setting:

| Check | LFM2.5-24B-A2B (reasoning) | LFM3-1.7B | LFM3-VL-2B |
|---|---|---|---|
| 14:35 -> 17:10 trip length | 2 hours 35 minutes | correct (worked through) | correct (worked through) |
| 47 x 83 | 3901 | correct (worked through) | 3901 |
| Pens at 3 for $4, how many for $48 | 36 | correct (worked through) | 12 (wrong) |
| `is_palindrome` in Python | correct | correct | correct |
| Vision: "HERON 6274" | n/a | n/a | read |
| Tool call, plain and streamed | `get_weather` Lisbon, Paris | `get_weather` Lisbon, Paris | **none**: it answers in text |
| 1,500-token answer | 102.3 tok/s | 112.0 tok/s | 115.0 tok/s (stopped at 1,155) |
| Prompt cache, turn 2 reuse | 1,951 of 1,973 (PASS) | 2,022 of 2,042 (PASS) | 1,952 of 2,012 (PASS) |
| Load + first reply through the router | 18 s | 3 s | 6 s |
| GPU memory of the model process | 16.9 GB + 0.6 GB shared | 5.4 GB + 0.9 GB shared | 4.3 GB + 0.7 GB shared |

With thinking off, LFM3-1.7B still works the arithmetic through in its answer, so its replies are longer than the
question needs.


## LFM2.5-24B 24 GB edition (`lfm2.5-24b-a2b-24gb`)

The `lfm2.5-24b-a2b-thinking` recipe needs 15.0 GB of GPU memory even at 32K, more than a 24 GB laptop can give a
model (about 13.5 GB; see [which models fit](../which-model-fits.md)). The 24 GB edition is the same model with the
same sampling in a 3-bit file, unsloth's **UD-IQ3_XXS** (imatrix-calibrated, important layers kept larger). The app
lists it under "Fits this PC" where the full recipe does not fit at its full context, and under "Small" on every PC it
fits.

| File | Size | Hugging Face repo |
|---|---|---|
| `LFM2.5-24B-A2B-UD-IQ3_XXS.gguf` | 8.96 GB (8,959,328,480 bytes; the full file is 13.58 GB) | [unsloth/LFM2.5-24B-A2B-GGUF](https://huggingface.co/unsloth/LFM2.5-24B-A2B-GGUF) |

Settings are the full recipe's except **micro-batch 512** (it uses 1024), which needs less GPU memory. Speed (tok/s,
the speed gate's prompts, two runs each, 128K context, engine b12974-3, 2026-12-26):

| Build | Prose | Code edit | Long prompt |
|---|---|---|---|
| **24 GB edition** | **133.2** | **126.9** | **113.1** |
| Full recipe, same prompts | 124.0 | 115.9 | 111.6 |

- **GPU memory of the model process:** 10.4 GB at 32K, 11.1 GB at 64K, 12.6 GB at 128K.
- **Quality against the full recipe's file** (20 x 512 tokens of its own answers to 40 prompts): KL divergence 0.107
  (median 0.037), same top token 87.0%, perplexity +7.2% (2.535 vs 2.364).
- **Checks through the router:** the four fixed answers right; `get_weather` called for Lisbon; the 1,500-token answer
  completed; prompt cache turn 2 reused 1,951 of turn 1's 1,955 prompt tokens (PASS).
- **Long work at the shipped sampling**, asked with thinking off (a four-argument tool call plus a complete Python
  module with unit tests; a round passes with valid arguments, code that compiles, no repeated blocks and a clean
  stop): 3 of 3 rounds passed with room for 16,000 tokens (the full recipe also 3 of 3). It always reasons and can
  write 10,000 tokens for this task, so a first run capped at 8,000 passed 2 of 3.

## Gotchas

- **LFM3-VL-2B does not make tool calls**, so it cannot drive Copilot's agent mode; use it for questions about images.
- LFM2.5-24B-A2B always reasons, so short questions still produce a reasoning trace first; its answer arrives as
  `reasoning_content` plus `content`.
- LFM3-1.7B is a small model: good for tool calls and structured output, not for writing large amounts of code.
- Licence: LFM Open License (see the model cards).
