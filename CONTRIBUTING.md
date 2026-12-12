# Contributing

## How to add a recipe

A recipe has three parts, and a contribution should include all three:

1. **Catalog entry** in `recipes\catalog.json` (the single source of truth): the preset id, the model / draft / projector files, the llama-server options, and the Copilot display name. Run `.\scripts\Start-Local-Models.ps1` afterwards to confirm the router picks it up.
2. **Recipe page** in `docs\recipes\<family>.md`, in the same order as the existing pages: title and a two-sentence "what it is and why you'd pick it"; "Run it" with the exact `Get-Model.ps1` / `Start-Local-Models.ps1` / `Add-Copilot-Provider.ps1` commands and preset ids; files table (file, size, Hugging Face repo); settings that matter and why; speed tables with the test conditions in one line; quality notes including misses; gotchas.
3. **Benchmark numbers** measured with the method below. Every number on the page must come from a run you did, unchanged: never round up, estimate or invent a figure. If something is unknown, leave it out or say it is not measured.

Catalog rules that keep downloads working:

- **Move `updatedAt` forward** whenever you change `recipes\catalog.json`. Installed apps fetch the catalog from main at start-up and use it only when its `updatedAt` is newer than their own copy.
- **Prefer files from `trustedPublishers`.** `node scripts/check-catalog.mjs` checks every file against Hugging Face; the Recipe files workflow runs it every 6 hours and follows trusted publishers' re-uploads and renamed repos on its own. A community file it cannot follow fails the run.
- **A split model** (`name-00001-of-00003.gguf` ...) lists part 1 with role `model` and the others with role `part`, all saved under their own names; llama.cpp opens the other parts from the same folder.

## Benchmark method

All speed numbers come from llama.cpp's own timings on one machine:

- **Server timings.** Start each variant as a fresh `llama-server`, then send OpenAI-style `/v1/chat/completions` requests with `cache_prompt: false` (or use `.\scripts\Bench-Model.ps1 -Model <id>`, which does this through the router). Report the server's `timings.prompt_per_second` and `timings.predicted_per_second`, averaged over 2 runs. Speculative runs also report `draft_n` and `draft_n_accepted`.
- **Three prompts per variant.** A plain explanation (about 32 prompt tokens, 300 generated), a code edit that repeats a 1,633-token file with one rename (600-900 generated, the best case for drafting), and a 10,340-token log summary (120 generated, mostly prompt reading).
- **Sampling as the recipe specifies** (temperature 0.6-1.0 depending on the model). Greedy decoding would raise draft acceptance, so sampled numbers are closer to real chat use.
- **`llama-bench`** (`-p 4096 -n 128 -r 2`, plus `-d 16384` for depth) for backend and batch-size comparisons.

## Rules for benchmark runs

- **Real measurements only.** Ship only numbers you measured. Sampled text changes draft acceptance between runs, so compare variants within one table measured in the same session.
- **Stop other models before benchmarking.** Only one chat model fits in memory at a time; anything else on the GPU invalidates the numbers.
- **Run the prompt-cache check** (`.\scripts\Test-Prompt-Cache.ps1 -Model <id>`): turn 2 must reuse the cached prompt. Report the reused-token counts.
- **Include quality checks.** At minimum: identical answers with and without the draft (at temperature 0), the fixed-question checks in the recipe pages (arithmetic, time, code, reading text from an image), and a tool-call test. Record misses honestly (for example, a wrong "most moons" answer that is a knowledge gap, not a quantization effect).
- **Note what you did not test.** Quality beyond spot checks, multi-user concurrency (`--parallel 1` throughout), and long sessions over hours were not tested for the existing recipes either. Speeds differ on other GPUs: MTP and DFlash gains depend on how memory-bound the GPU is.

## How to report a problem

Open an issue with: what you ran (the exact commands and preset id), what you expected, what happened (the exact error text or the wrong output), and your setup (Windows build, driver version, llama.cpp build, GPU memory). If you edited a Copilot or config file, say so: most "it worked yesterday" cases trace back to an edited file or a server that had not released the GPU. Do not paste keys, tokens, paths with your username, or database contents into the issue.
