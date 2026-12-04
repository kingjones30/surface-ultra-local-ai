# NVIDIA Nemotron Labs Dory 1.0 4B (looped reasoning, needs the Dory engine)

Dory 1.0 4B (NVIDIA, October 2026) is a **looped** reasoning model: a block of middle layers runs more than once per
token, so a 4B model spends extra compute "thinking in latent space" instead of writing longer answers. NVIDIA's card
recommends 2 loops with a per-loop KV cache for coding agents, reasoning on. It is small (3.4 GB file) but not fast
on this GPU: every token runs the looped layers twice, so it decodes at about 40 tok/s, closer to an 8B than a 4B.

**It needs an engine with Dory support.** llama.cpp does not support the architecture yet (NVIDIA's pull request
[#30306](https://github.com/ggml-org/llama.cpp/pull/30306) is open). This repo carries that pull request for the
pinned engine (b12974) as [`patches/llama.cpp/dory-pr30306-on-b12974.patch`](../../patches/llama.cpp/dory-pr30306-on-b12974.patch)
(`.\scripts\Build-LlamaCpp.ps1 -WithDory` applies it); the released engine is built without it, so Dory is not in the
app's recipe list.

## Run it

```powershell
.\scripts\Build-LlamaCpp.ps1 -WithDory     # the pinned engine plus the Dory patch (about 15 minutes)
```

Download `NVIDIA-Nemotron-Labs-Dory1.0-4B-Q5_K_M.gguf` (3.67 GB, 3,673,288,864 bytes, SHA-256
`96080be49ffd67b916018b7bdef8c484762576fb52780e10ab98ac4978a660e0`) from
[nvidia/NVIDIA-Nemotron-Labs-Dory1.0-4B-GGUF](https://huggingface.co/nvidia/NVIDIA-Nemotron-Labs-Dory1.0-4B-GGUF).

The scripts' preset writer does not handle this model yet: it needs the `override-kv` key, which `Start-Local-Models.ps1`
does not write, and `Start-Local-Models.ps1` rewrites `config\local-models.ini` from the catalog on every start. On our
test PC Dory runs from a hand-kept preset file that the router is started with (`llama-server --models-preset <file>
--models-max 1 --port 9930`, using the `-WithDory` engine). The section:

```ini
[dory-1.0-4b-thinking]
model = <models folder>/NVIDIA-Nemotron-Labs-Dory1.0-4B-Q5_K_M.gguf
override-kv = dory.num_loops=int:2,dory.recurrent_kv_cache_mode=str:per_loop
chat-template-kwargs = {"force_nonempty_content":true}
spec-type = ngram-simple
spec-draft-n-max = 64
ctx-size = 131072
ubatch-size = 1024
reasoning = on
temp = 1.0
top-k = 0
top-p = 0.95
min-p = 0.0
repeat-penalty = 1.0
```

Register it in Copilot with `python .\scripts\copilot_provider.py --name "Dory 4B thinking" --model dory-1.0-4b-thinking
--display "Nemotron Labs Dory 1.0 4B (local)" --max-prompt 122880` (close Copilot first).

## Settings that matter and why

- **2 loops, per-loop KV cache (`override-kv`).** Both of NVIDIA's GGUFs default to 4 loops in their metadata; 2 loops is
  NVIDIA's coding-agent setting and about twice as fast.
- **`force_nonempty_content`** (chat template option, NVIDIA's coding-agent setting) keeps an answer after the reasoning.
- **Reasoning on, temperature 1.0, top-p 0.95, no top-k or min-p, no repetition penalty** (NVIDIA's card).
- **N-gram drafting.** It costs nothing when nothing repeats and helps once an answer copies code from the prompt.
- **128K context** (the model supports 256K; 128K keeps the per-loop cache at about 11 GB).

## Speed

Test conditions as in the [Ornith recipe](ornith-1.5.md), reasoning on (so the measured tokens are mostly reasoning):

| Drafting | Prose | Code edit | Long-prompt summary | Prompt reading |
|---|---|---|---|---|
| plain | 39.9 | 36.7 | 33.7 | 1,200-1,400 tok/s |
| **n-gram (shipped)** | **39.3** | **40.0** | **32.1** | 1,270-1,440 tok/s |

## Checks through the router

Temperature 0, reasoning on, 2 loops, n-gram drafting:

| Check | Result |
|---|---|
| 14:35 -> 17:10 trip length | 2 hours 35 minutes (1,146 tokens with reasoning) |
| 47 x 83 | 3901 |
| Pens at 3 for $4, how many for $48 | 36 |
| `is_palindrome` in Python | correct |
| Tool call, plain and streamed | `get_weather({"city":"Lisbon"})`, `get_weather({"city":"Paris"})` |
| 1,500-token answer | 37.8 tok/s, no crash |
| Prompt cache, turn 2 reuse | 2,117 of 2,140 tokens (PASS) |
| Load + first reply through the router | 8 s |
| GPU memory of the model process at 128K | 11.4 GB + 1.1 GB shared |

## Gotchas

- An engine without the patch fails to load the file (`unknown model architecture: 'dory'`).
- The patch is NVIDIA's draft pull request, adapted by hand to the pinned commit (three hunks moved, one quantizer-only
  hunk left out); when it is merged upstream the patch goes away.
