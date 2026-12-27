# Which models fit your PC

The tool sizes every model to the laptop it runs on, so nobody has to tune anything. When the router starts (the app's
**Home › Start**, or `.\scripts\Start-Local-Models.ps1`), it reads the PC's GPU memory and:

- gives each downloaded model the largest context that fits: its full context, or 128K, 64K or 32K;
- leaves out a model that does not fit even at 32K, so Copilot never offers one that would fail to load;
- caps what Copilot may send to that context when you register the model (`Add-Copilot-Provider.ps1`).

The app's **Models** page uses the same rule. It opens on **Fits this PC** and marks each model "Fits this PC · 256K",
"Fits at 64K" or "Too big for this PC", with the memory and prompt size it gets on that PC.

<p align="center"><img src="images/screens/models-fit-32gb.png" alt="The Models page as a 32 GB laptop sees it: Fits this PC 8 of 24; Gemma 4 E2B fits at 128K, Gemma 4 26B-A4B fits at 32K with 20.4 GB and a 24K prompt, LFM3-1.7B at 256K, LFM3-VL-2B at 125K, Nemotron 3.5 Bolt E4B at 64K, Ornith 1.5 9B at 64K." width="90%"></p>

At a 32K context Copilot has about 24K tokens for its prompt, which is tight for agent mode (its instructions and tools
alone take a large share); prefer a model that fits with 64K or more for agent work.

## How much memory a model can use

RTX Spark PCs share one pool of memory between the CPU and the GPU. Windows shows part of it as **Dedicated GPU memory**
(a carve-out the PC maker sets) and lets the GPU borrow **Shared GPU memory** from the rest. NVIDIA's porting guide sets
the shared size to what is left after the carve-out minus 16 GB, kept between 50% and 80% of it. A model can use the two
together, minus about 3 GB for the Windows desktop.

| PC memory | N1X chip | Dedicated GPU memory (default carve-out) | Shared GPU memory | A model can use |
|---|---|---|---|---|
| 24 GB | 18-core, 5,120 GPU cores | 8 GiB | 7.9 GB | about 13.5 GB |
| 32 GB | 18-core, 5,120 GPU cores | 14 GiB | 9.0 GB | about 21.0 GB |
| 64 GB | 20-core, 6,144 GPU cores | 30 GiB (40 GiB on the test PC) | 19.1 GB (12.2 GB on the test PC) | about 48.3 GB (52.2 GB on the test PC, measured) |
| 128 GB | 20-core, 6,144 GPU cores | 62 GiB | 53.5 GB | about 117 GB |

The 24, 32 and 128 GB rows are worked out from the published defaults below; a PC maker can set a different carve-out
(the 64 GB test PC has 40 GiB), and the tool always reads the PC it is on. `Test-Fit.ps1` reports the real values.

## Every recipe, by PC size

Context each recipe gets, by PC size ("no" = left out: too big even at 32K). GPU memory is the model's own, measured.

| Recipe | GPU memory at 32K | GPU memory at full context | 24 GB PC | 32 GB PC | 64 GB PC | 128 GB PC |
|---|---|---|---|---|---|---|
| lfm3-1.7b-fast | 2.6 GB | 6.3 GB at 256K | 256K | 256K | 256K | 256K |
| lfm3-vl-2b-fast | 3.4 GB | 4.9 GB at 125K | 125K | 125K | 125K | 125K |
| gemma-4-e2b-fast | 7.8 GB | 9.2 GB at 128K | 128K | 128K | 128K | 128K |
| gemma-4-e4b-fast | 8.6 GB | 11.0 GB at 128K | 128K | 128K | 128K | 128K |
| lfm2.5-24b-a2b-24gb | 10.4 GB | 12.6 GB at 128K | 128K | 128K | 128K | 128K |
| ornith-1.5-9b-24gb | 11.4 GB | 20.6 GB at 256K | 64K | 256K | 256K | 256K |
| nemotron-3.5-bolt-e4b-fast | 12.5 GB | 13.2 GB at 64K | 64K | 64K | 64K | 64K |
| gemma-4-12b-fast | 12.8 GB | 15.2 GB at 128K | 32K | 128K | 128K | 128K |
| inkling-2-mini-32gb | 14.4 GB | 18.3 GB at 128K | no | 128K | 128K | 128K |
| lfm2.5-24b-a2b-thinking | 15.0 GB | 17.5 GB at 128K | no | 128K | 128K | 128K |
| kat-coder-v2.5-dev-32gb | 16.9 GB | 23.2 GB at 256K | no | 128K | 256K | 256K |
| ornith-1.5-9b-fast / -thinking | 17.0 GB | 26.8 GB at 256K | no | 64K | 256K | 256K |
| qwen3.8-27b-32gb | 17.0 GB | 23.7 GB at 128K | no | 64K | 128K | 128K |
| ornith-1.5-35b-32gb | 18.1 GB | 24.4 GB at 256K | no | 128K | 256K | 256K |
| qwen3.6-35b-a3b-32gb | 18.6 GB | 25.0 GB at 256K | no | 64K | 256K | 256K |
| minicpm-v-4.7-32gb | 19.2 GB | 26.6 GB at 256K | no | 64K | 256K | 256K |
| muse-glimmer-30b-32gb | 19.2 GB | 20.8 GB at 128K | no | 128K | 128K | 128K |
| gemma-4-26b-a4b-fast | 20.4 GB | 27.0 GB at 256K | no | 32K | 256K | 256K |
| nemotron-3.5-lightning-fast | 22.4 GB | 27.8 GB at 256K | no | no | 256K | 256K |
| kat-coder-v2.5-dev-fast | 24.9 GB | 32.0 GB at 256K | no | no | 256K | 256K |
| gemma-4-31b-fast | 25.6 GB | 41.2 GB at 256K | no | no | 256K | 256K |
| qwen3.6-35b-a3b-fast / -thinking | 26.1 GB | 33.1 GB at 256K | no | no | 256K | 256K |
| qwen4-35b-a3b-fast / -thinking | 26.6 GB | 34.9 GB at 256K | no | no | 256K | 256K |
| qwen3.8-27b-fast | 26.8 GB | 33.7 GB at 128K | no | no | 128K | 128K |
| ornith-1.5-35b-fast / -thinking | 26.8 GB | 33.9 GB at 256K | no | no | 256K | 256K |
| minicpm-v-4.7-fast / -thinking | 28.4 GB | 38.3 GB at 256K | no | no | 256K | 256K |
| nemotron-3.5-bolt-74b-fast | 29.6 GB | 33.4 GB at 256K | no | no | 256K | 256K |
| muse-glimmer-30b-fast | not measured | 28 GB at 128K | no | no | 128K | 128K |
| inkling-2-mini-fast | not measured | 35 GB at 128K | no | no | 128K | 128K |
| inkling-2-mini-lossless | not measured | 40 GB at 128K | no | no | 128K | 128K |
| glm-4.7-flash-fast / -thinking | not measured | 38.3 GB at 198K | no | no | 198K | 198K |

Outside the app's list: **Dory 1.0 4B** (needs the `-WithDory` engine, [recipe](recipes/dory-1.0.md)) uses 6.4 GB at 32K
and 12.5 GB at 128K, so it fits every size. **Gemma 4 E4B and 12B** (build the files yourself, [recipe](recipes/gemma-4.md))
use 8.9 / 11.3 GB (E4B at 32K / 128K) and 12.3 / 18.0 GB (12B at 32K / 256K): E4B fits every size at 128K, and the 12B
fits a 24 GB PC at 32K and a 32 GB PC at 256K.

**32 GB editions.** Qwen3.6, Ornith 35B and KAT-Coder need 25-27 GB even at 32K in their full recipes, so each has a
32 GB edition (`-32gb`): the same model, draft and settings in mudler's APEX I-Mini file (13.5-14.3 GB, MoE-aware mixed
precision) with micro-batch 512. They fit a 32 GB laptop at 64K (Qwen3.6) and 128K (Ornith, KAT-Coder), generate
faster than the full recipes (code edits 172.5-185.7 tok/s on engine b12613) and score KL divergence 0.080
(Qwen3.6), 0.103 (KAT-Coder) and 0.191 (Ornith) against their full recipes' files.

Four more models have a 32 GB edition in a 3-bit file, and two have a **24 GB edition** (`-24gb`): LFM2.5-24B in 3-bit
and Ornith 1.5 9B in Q4_K_M. Each one had to pass the same checks before it was added: KL divergence of at most 0.205
against the full recipe's file (what the Gemma 4 26B recipe itself scores against Q8_0), every router check, and long
work at the shipped settings (a tool call plus a complete Python module with tests) without missing more rounds than
the full recipe. All measured 2026-12-26 on engine b12974-3.

| Edition | File | Size (full recipe) | KL divergence | Same top token | Code edit |
|---|---|---|---|---|---|
| [qwen3.8-27b-32gb](recipes/qwen3.8-27b.md#32-gb-edition-qwen38-27b-32gb) | UD-IQ3_XXS | 10.9 GB (19.2 GB) | 0.066 | 92.5% | 75.6 tok/s |
| [inkling-2-mini-32gb](recipes/inkling-2-mini.md#32-gb-edition-inkling-2-mini-32gb) | UD-IQ3_XXS | 11.7 GB (17.6 GB) | 0.026 | 94.3% | 49.5 tok/s |
| [minicpm-v-4.7-32gb](recipes/minicpm-v-4.7.md#32-gb-edition-minicpm-v-47-32gb) | mix_q3gud_im | 15.5 GB (20.1 GB) | 0.148 | 91.9% | 148.6 tok/s |
| [muse-glimmer-30b-32gb](recipes/muse-glimmer-30b.md#32-gb-edition-muse-glimmer-30b-32gb) | UD-IQ3_XXS | 13.1 GB (17.0 GB) | 0.133 | 86.3% | 75.5 tok/s |
| [lfm2.5-24b-a2b-24gb](recipes/lfm.md#lfm25-24b-24-gb-edition-lfm25-24b-a2b-24gb) | UD-IQ3_XXS | 9.0 GB (13.6 GB) | 0.107 | 87.0% | 126.9 tok/s |
| [ornith-1.5-9b-24gb](recipes/ornith-1.5.md#9b-24-gb-edition-ornith-15-9b-24gb) | Q4_K_M | 5.8 GB (9.8 GB) | 0.024 | 95.8% | 132.4 tok/s |

Tried and left out, because the small file answered too differently from the full recipe: Gemma 4 26B (KL divergence
0.599 in UD-IQ3_XXS, 0.905 in APEX I-Mini), Gemma 4 31B (0.628 in UD-IQ3_XXS), GLM-4.7-Flash (0.555 in UD-IQ3_XXS,
0.259 in UD-Q3_K_XL), and Ornith 1.5 9B in 3-bit (0.138, but it got 47 x 83 wrong), which is why its edition is
Q4_K_M.

"Fits this PC" shows an edition only where its full recipe does not fit at full context, so a 64 GB PC sees the full
recipes and a 32 GB laptop the editions. The **Small** filter lists every edition that runs on the PC, for a 64 GB or
128 GB PC that should keep memory free for other apps. Details are in each recipe page
([Qwen3.6](recipes/qwen3.6-35b-a3b.md#32-gb-edition-qwen36-35b-a3b-32gb), [Ornith
1.5](recipes/ornith-1.5.md#35b-32-gb-edition-ornith-15-35b-32gb),
[KAT-Coder](recipes/kat-coder-v2.5.md#32-gb-edition-kat-coder-v25-dev-32gb)).

## What you can change

- **Turn auto-fit off:** `"AutoFit": "false"` in `config\settings.json` writes every preset at its catalog context.
- **Set the GPU memory by hand:** `"GpuMemoryGB": "23"` in `config\settings.json` (dedicated plus shared, as Task
  Manager's GPU page shows them) when the measured value is wrong for a PC.
- **Pick a context yourself:** a `ctx-size` in `config\overrides.json` wins over auto-fit, for example
  `{ "gemma-4-26b-a4b-fast": { "ctx-size": 65536 } }`. Copilot Build Mode's `set_preset_value` tool writes the same file.
- After any change, start the router again and re-run `.\scripts\Add-Copilot-Provider.ps1 -Recipe <id>` (Copilot
  closed) so Copilot's prompt limit matches.

## Check a laptop

```powershell
.\scripts\Test-Fit.ps1            # this PC's GPU memory and the context every recipe gets here
.\scripts\Test-Fit.ps1 -Measure   # also load each downloaded recipe through the router and check it
```

`-Measure` loads every downloaded recipe that fits, reads its real GPU memory, checks an answer (47 x 83) and runs the
two-turn prompt-cache test. It writes `logs\fit-report-<date>.md` (no user or computer names in it), which is how the
32 GB and 128 GB rows above get confirmed.

## Recommended builder for each Surface size

The Auto builder on the Build page and on each model card is the top `recommendBuilders` pick for that PC's
measured budget, never the recipe being deployed. The same function gives this table from
`recipes/catalog.json` for each Surface size. Scores are the measured `builder` scores in the catalog.

| Surface | Per-model budget | Recommended builder | Score | Runner-up | Score |
|---|---|---|---|---|---|
| 32 GB | about 21 GB | ornith-1.5-35b-32gb (Ornith 1.5 35B fast (32 GB edition)) | 20 of 23 (agent) | kat-coder-v2.5-dev-32gb (KAT-Coder-V2.5-Dev fast (32 GB edition)) | 19 of 23 (agent) |
| 64 GB | about 48 GB | kat-coder-v2.5-dev-fast (KAT-Coder-V2.5-Dev fast) | 21 of 23 (guided) | nemotron-3.5-lightning-fast (Nemotron 3.5 Lightning fast) | 19 of 23 (guided) |
| 128 GB | about 116 GB | kat-coder-v2.5-dev-fast (KAT-Coder-V2.5-Dev fast) | 21 of 23 (guided) | nemotron-3.5-lightning-fast (Nemotron 3.5 Lightning fast) | 19 of 23 (guided) |

The budgets are the measured per-model budgets below (about 21, 48 and 116 GB). A PC whose maker set a different
carve-out gets its own budget, and Auto ranks for that. 64 GB and 128 GB get the same pick because the ranking is by
measured builder score, and every measured builder already fits in 48 GB: a bigger PC adds no measured candidate.
A larger model takes the top spot only once it scores higher in `builder-eval`.

Auto downloads nothing when you start. The builder model is downloaded only if a check fails and a repair needs to
ask it. It is shown as its own step, **Download the builder model**. It is refused before any byte moves when it does
not fit this PC even at its smallest context, or when the models drive lacks its size plus 5 GB.

## Build with a local model

Build with Copilot can also run with a model on this PC instead of Copilot: pick **A model on this PC (no account
needed)** on the Build page. When the builder model is not on the PC yet, the build downloads it only when a repair
needs to ask it, and shows the bytes on the Download bar. It stops with a clear message when the download fails,
or the model does not fit this PC or the disk. The builder model must pass its own checks. Two
protocols: **agent** (the builder model gets the same tools Copilot gets and does the whole job) and **guided** (the
model answers one small question at a time, for smaller models). **Auto** picks the protocol with the better measured
score in the builder recipe's catalog record (agent on a tie).

A 32 GB PC cannot hold the builder and the target together, so the build unloads one before loading the other and the
progress bars say "Switching models". When both fit together, both stay loaded with no swaps.

Model budgets: a 32 GB laptop gives a model about **21 GB**, a 64 GB PC about **48 GB**, a 128 GB PC about **116 GB**
(all three measured). A 48 GB PC gives about **33 GB, estimated with the formula until measured on a real 48 GB PC** —
no 48 GB laptop has been measured yet, so treat that row as planning, not fact.

Builder candidates (`builder-eval` scores, 23 scenarios each, engine b12974-3 on the Jones 2 64 GB PC, 2026-12-12;
always-pick-1 baseline 9 of 23). Where both protocols were measured, the cell shows the one Auto runs first and the
other in brackets. The agent turns reused about 4,000-4,300 prompt tokens from the cache on turn 2 for every model:

| Builder candidate | 32 GB PC | 48 GB PC | 64 GB PC | 128 GB PC |
|---|---|---|---|---|
| qwen3.6-35b-a3b-32gb | 19 of 23 agent (guided 19) | 19 of 23 agent (guided 19) | 19 of 23 agent (guided 19) | 19 of 23 agent (guided 19) |
| kat-coder-v2.5-dev-32gb | 19 of 23 agent (guided 19) | 19 of 23 agent (guided 19) | 19 of 23 agent (guided 19) | 19 of 23 agent (guided 19) |
| ornith-1.5-35b-32gb | 20 of 23 agent (guided 19) | 20 of 23 agent (guided 19) | 20 of 23 agent (guided 19) | 20 of 23 agent (guided 19) |
| gemma-4-26b-a4b-fast | 18 of 23 guided | 18 of 23 guided | 18 of 23 guided | 18 of 23 guided |
| lfm2.5-24b-a2b-thinking | 10 of 23 guided | 10 of 23 guided | 10 of 23 guided | 10 of 23 guided |
| nemotron-3.5-bolt-e4b-fast | 14 of 23 guided | 14 of 23 guided | 14 of 23 guided | 14 of 23 guided |
| ornith-1.5-9b-fast | 19 of 23 guided (agent 18) | 19 of 23 guided (agent 18) | 19 of 23 guided (agent 18) | 19 of 23 guided (agent 18) |
| qwen4-35b-a3b-fast | — | 19 of 23 guided (agent 17) | 19 of 23 guided (agent 17) | 19 of 23 guided (agent 17) |
| qwen3.8-27b-fast | — | 16 of 23 guided | 16 of 23 guided | 16 of 23 guided |
| nemotron-3.5-lightning-fast | — | 19 of 23 guided (agent 16) | 19 of 23 guided (agent 16) | 19 of 23 guided (agent 16) |
| gemma-4-31b-fast | — | 18 of 23 guided | 18 of 23 guided | 18 of 23 guided |
| kat-coder-v2.5-dev-fast | — | 21 of 23 guided (agent 19) | 21 of 23 guided (agent 19) | 21 of 23 guided (agent 19) |
| nemotron-3.5-bolt-74b-fast | — | 17 of 23 guided | 17 of 23 guided | 17 of 23 guided |
| inkling-2-mini-fast | — | 16 of 23 guided | 16 of 23 guided | 16 of 23 guided |
| minicpm-v-4.7-fast | — | 18 of 23 guided | 18 of 23 guided | 18 of 23 guided |

## How the numbers were measured

Each recipe's `fitGB` in `recipes\catalog.json` is the GPU memory of its `llama-server` process (Windows' dedicated
plus shared GPU memory counters for that process) with its draft model and vision projector loaded, after one reply,
at a 32K context and at its full context, measured on the 64 GB test PC on 2026-12-02 (the 32 GB editions on
2026-12-04, also at 64K; llama.cpp b12974 needs 0.2-0.3 GB less than the previous engine, b12613, for them; Qwen4-35B-A3B
on 2026-12-04 on engine 12974, at 32K, 64K, 128K and 256K). Between the points, memory is estimated on a straight line, because the KV cache grows in step with the context. Recipes whose files are no longer on
the test PC (GLM-4.7-Flash, Muse Glimmer 30B, Inkling 2 Mini) have only their older full-context figure, so they are
offered only where that fits.

The 24, 32 and 128 GB budgets are worked out from the published carve-out defaults
([ServeTheHome](https://www.servethehome.com/nvidia-rtx-spark-n1x-launch-overview-nvidia-arms-windows/2/)) and NVIDIA's
shared-memory formula ([RTX Spark porting guide](https://docs.nvidia.com/rtx-spark/rtx-spark-porting-guide/0.1.0/uma/index.html));
on the 64 GB test PC (its maker set a 40 GiB carve-out) the formula gives 55.1 GB, exactly what Windows reports there
(dxdiag: 40,946 MB dedicated plus 11,638 MB shared). Speeds in the recipe pages were measured on the 20-core N1X (6,144 GPU cores); the 18-core N1X in 24 and 32
GB laptops has 5,120, so expect it to be somewhat slower.
