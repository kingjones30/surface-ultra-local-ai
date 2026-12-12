# Gate standards

`default.json` is the bar for every recipe. `recipes/<id>.json` overrides it for one recipe in `recipes/catalog.json`. A per-recipe value wins. `expectedTokS` keys overlay, so a recipe can set one kind and leave the others to the default (the default sets none). A kind with no expected value is still measured by the speed gate and is not judged.

## Default

| Field | Value |
|---|---|
| promptCacheReuseMin | 0.9 |
| speedMinRatio | 0.7 |
| loadTimeoutSec | 300 seconds |
| quality.vision | true when the recipe has an mmproj file |
| quality.toolCall | true |
| gates | files, router, load, chat, prompt-cache, speed, quality, long-answer, copilot |

Fixed-answer prompts run at temperature 0:

1. Trip length from 14:35 to 17:10. A correct answer is 2 hours 35 minutes (also accepted as 155 minutes or 2:35).
2. 47 multiplied by 83. The answer is 3901.
3. A Python function named `is_palindrome`.
4. The capital of France. The answer is Paris. The recipe pages describe a trip, the product 47 x 83, and `is_palindrome`, and this fourth prompt is a single unambiguous fact.

The vision check sends `builder/assets/heron-6274.png` and expects the text HERON 6274, in any case ("heron 6274" is a correct read). The tool check asks "What is the weather in Lisbon right now?" and expects a `get_weather` tool call whose arguments name Lisbon.

## Why speedMinRatio is 0.7

The speed gate sends the three prompts from `scripts/Bench-Model.ps1`: a prose explanation capped at 400 tokens, a code edit capped at 800 tokens, and a long prompt capped at 200 tokens, with `cache_prompt` false, two runs each. It reads `timings.predicted_per_second`.

The published recipe numbers come from different prompts. Most recipe pages timed a short explanation (about 32 prompt tokens, 300 generated), a code edit of a 1,633-token file (600 to 900 generated), and a 10,340-token log summary (120 generated). The Gemma page timed a prose answer of about 200 tokens, a rewrite of a 2,000-token file (800 tokens), and a summary of a 4,000-token log. The same configuration can land below its published tok/s on this gate's prompts. `speedMinRatio` 0.7 passes a kind at 70% of the published number.

## Expected tok/s

Each number is copied from the shipped row. A kind is omitted when that row has no number for it.

| Recipe | Prose | Code edit | Long prompt | Source |
|---|---|---|---|---|
| qwen3.8-27b-fast | 27.6 | 59.8 | 17.7 | `docs/recipes/qwen3.8-27b.md` speed table, row "NVFP4-QAD, DFlash2 7 (shipped)" (NVIDIA's QAD file since 2026-12-02; the old Q4_K_M row reported only short chat 46-52). |
| nemotron-3.5-lightning-fast | 109 | 117 | 101 | `docs/recipes/nemotron-3.5-lightning.md` speed table, row "MTP, 2 tokens (chosen)". README.md lists code edit 117. |
| muse-glimmer-30b-fast | 35.5 | 56.9 | 42.2 | `docs/recipes/muse-glimmer-30b.md` speed table, row "NVFP4 + DFlash, 15 tokens (chosen)". README.md lists code edit 56.9. |
| inkling-2-mini-fast | 36.2 | 36.9 | 32.8 | `docs/recipes/inkling-2-mini.md` speed table, row "Q4_K_XL + ngram-simple (default)". README.md lists code edit 36.9. |
| minicpm-v-4.7-fast | 84.0 | 126.4 | 67.1 | `docs/recipes/minicpm-v-4.7.md` speed table, row "DSpark, 3 drafted tokens (chosen)". README.md lists code edit 126.4. |
| minicpm-v-4.7-thinking | omitted | 126.4 | omitted | README.md recipe table, row "MiniCPM-V 4.7 thinking", code edit 126.4. The recipe page table is not split by reasoning mode, so prose and long prompt are left out. |
| inkling-2-mini-lossless | omitted | omitted | omitted | The shipped preset is ngram-simple on UD-Q8_K_XL. `docs/recipes/inkling-2-mini.md` measures Q8_K_XL with no drafting (27.1 / 26.1 / 24.5) and with ngram-mod (28.1 / 31.2 / 26.1). README.md lists code edit 26.1 for no drafting. There is no ngram-simple row for Q8_K_XL. |
| gemma-4-26b-a4b-fast | 87.3 | 285.8 | 57.1 | `docs/recipes/gemma-4.md` speed table, 26B-A4B shipped n-gram + MTP column. README.md lists prose 87.3 and code edit 285.8. |
| nemotron-3.5-bolt-74b-fast | 47.9 | 92.5 | 27.0 | `docs/recipes/nemotron-3.5-bolt.md` speed table, row "74B, LiLiCorr 7 (shipped)". |
| nemotron-3.5-bolt-e4b-fast | 67.3 | 190.3 | 59.8 | `docs/recipes/nemotron-3.5-bolt.md` speed table, row "E4B, n-gram + DFlash 7 (shipped)". |
| kat-coder-v2.5-dev-fast | 78.4 | 135.8 | 61.5 | `docs/recipes/kat-coder-v2.5.md` speed table, row "Qwen3.6 DFlash 4 (shipped)". |
| gemma-4-12b-fast | 57.7 | 277.3 | 44.4 | `docs/recipes/gemma-4.md` speed table, 12B shipped n-gram + MTP 3 column. README.md lists prose 57.7 and code edit 277.3. |
| gemma-4-e4b-fast | 91.8 | 494.0 | 74.2 | `docs/recipes/gemma-4.md` speed table, E4B shipped n-gram + MTP 3 column. README.md lists prose 91.8 and code edit 494.0. |
| gemma-4-e2b-fast | 99.0 | 478.0 | 85.9 | `docs/recipes/gemma-4.md` Gemma 4 E2B speed table, row "n-gram + MTP 2 (shipped)". |
| lfm2.5-24b-a2b-thinking | 109.7 | 104.4 | 98.4 | `docs/recipes/lfm.md` speed table, row "LFM2.5-24B-A2B, plain, reasoning on (shipped)". |
| lfm3-1.7b-fast | 117.3 | 206.2 | 113.4 | `docs/recipes/lfm.md` speed table, row "LFM3-1.7B, n-gram (shipped)". |
| lfm3-vl-2b-fast | 117.4 | 203.0 | 112.1 | `docs/recipes/lfm.md` speed table, row "LFM3-VL-2B, n-gram (shipped)". |
