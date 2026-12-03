# KAT-Coder-V2.5-Dev (35B-A3B agentic coder, Qwen3.6 DFlash draft, 256K)

KAT-Coder-V2.5-Dev (Kwaipilot, July 2026) is the open "Dev" tier of Kwaipilot's KAT-Coder line: a 35B mixture-of-experts
model with about 3B active parameters per token, trained with reinforcement learning for agentic coding (SWE-bench,
Terminal-Bench, tool use) on top of **Qwen3.6-35B-A3B**. Because it keeps Qwen3.6's architecture and hidden states,
ggml-org's DFlash draft for Qwen3.6 drafts for it well, and that is what makes it fast here.

## Run it

```powershell
.\scripts\Get-Model.ps1 -Recipe kat-coder-v2.5-dev-fast
.\scripts\Start-Local-Models.ps1
.\scripts\Add-Copilot-Provider.ps1 -Recipe kat-coder-v2.5-dev-fast
```

## Files

| File | Size | Hugging Face repo |
|---|---|---|
| `KAT-Coder-V2.5-Dev-MTP-APEX-i-quality-v2.gguf` | 20.67 GB (20,666,451,296 bytes) | [Myric/KAT-Coder-V2.5-Dev-MTP-APEX-GGUF](https://huggingface.co/Myric/KAT-Coder-V2.5-Dev-MTP-APEX-GGUF) |
| `dflash-Qwen3.6-35B-A3B-Q8_0.gguf` | 0.42 GB (421,061,056 bytes, DFlash draft) | [ggml-org/Qwen3.6-35B-A3B-GGUF](https://huggingface.co/ggml-org/Qwen3.6-35B-A3B-GGUF) |

The model file is the most-used published GGUF of KAT-Coder (an importance-weighted mixed 4/5/6-bit quant, the
repo's recommended "i-quality-v2"). It also carries a transplanted copy of Qwen3.6's MTP head, which this recipe does not
use because the DFlash draft is faster (below). No vision projector is published for KAT-Coder, so the preset is text
only. The draft file is the same one the [Qwen3.6-35B-A3B recipe](qwen3.6-35b-a3b.md) uses.

## Settings that matter and why

- **Qwen3.6's DFlash draft, 4 tokens (`spec-type draft-dflash`).** Code edits 135.8 tok/s against 68.5 plain (every draft
  accepted on the edit), prose 78.4 against 73.1.
- **Not the bundled MTP head.** 2 tokens: 78.9 / 78.9; 3 tokens: prose 76.1, code edit 83.9; with n-gram 73.3 / 81.3.
- **Sampling: temperature 0.7, top-k 20, top-p 0.8** (Qwen's instruct settings, which the card lists for non-thinking
  mode), thinking off.
- **Context: 256K (`ctx-size 262144`), micro-batch 1024, `fit off`.**

## Speed

Test conditions as in the [Ornith recipe](ornith-1.5.md): llama-server timings over `/v1/chat/completions`,
`cache_prompt: false`, 2 runs, router models unloaded, 256K context, thinking off.

| Drafting | Prose | Code edit | Long-prompt summary | Whole-GPU memory used (MiB) |
|---|---|---|---|---|
| plain | 73.1 | 68.5 | 62.1 | 27,350 |
| bundled MTP 2 / 3 | 78.9 / 76.1 | 78.9 / 83.9 | 60.2 / 51.4 | 29,057 / 29,118 |
| n-gram + bundled MTP 3 | 73.3 | 81.3 | 58.0 | 29,118 |
| **Qwen3.6 DFlash 4 (shipped)** | **78.4** | **135.8** | **61.5** | **31,196** |

Prompt reading: about 1,900-2,000 tok/s. Whole-GPU memory includes the Windows desktop's share.

## Checks through the router

| Check | Result |
|---|---|
| 14:35 -> 17:10 trip length, 47 x 83, pens at 3 for $4 | 2 hours 35 minutes, 3901, 36 |
| `is_palindrome` in Python | correct |
| Tool call, plain and streamed | `get_weather({"city":"Lisbon"})`, `get_weather({"city":"Paris"})` |
| 1,500-token answer | 82.7 tok/s, no crash |
| Prompt cache, turn 2 reuse | 2,215 of 2,238 tokens (PASS) |
| Load + first reply through the router | 23 s |
| GPU memory of the model process at 256K | 30.3 GB + 1.6 GB shared |

## Gotchas

- The draft is Qwen3.6's, not KAT-Coder's own; it works because the fine-tune kept Qwen3.6's hidden-state layout. Rank
  on measured tok/s if you swap in another draft.
- Licence: Apache 2.0 (Kwaipilot's card).
