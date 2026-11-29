# Nemotron 3.5 Lightning 30B-A3B NVFP4 with MTP

Nemotron 3.5 Lightning is a hybrid mixture-of-experts model with about 3B active parameters, so it generates over 100 tok/s in about 26.5 GB of memory. You would pick it when you want the fastest plain generation of the router recipes, using the model's own MTP head to draft 2 tokens per step.

## Run it

```powershell
.\scripts\Get-Model.ps1 -Recipe nemotron-3.5-lightning-fast
.\scripts\Start-Local-Models.ps1
.\scripts\Add-Copilot-Provider.ps1 -Recipe nemotron-3.5-lightning-fast
```

`Get-Model.ps1` downloads the files below with resume and a SHA-256 check. `Start-Local-Models.ps1` starts the router on `http://127.0.0.1:9930/v1`, which loads this recipe on the first request that names `nemotron-3.5-lightning-fast`. `Add-Copilot-Provider.ps1` registers it in the GitHub Copilot app (close Copilot first; the script backs up Copilot's database).

## Files

| File | Size | Hugging Face repo |
|---|---|---|
| `Nemotron-3.5-Lightning-30B-A3B-NVFP4.gguf` | 17.22 GB (18,492,469,952 bytes) | [tngtech/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-NVFP4-GGUF](https://huggingface.co/tngtech/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-NVFP4-GGUF) |
| `mtp-Nemotron-3.5-Lightning-30B-A3B-NVFP4.gguf` | 1.86 GB (1,999,229,408 bytes) | [tngtech/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-NVFP4-GGUF](https://huggingface.co/tngtech/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-NVFP4-GGUF) |

NVIDIA's NVFP4 checkpoint is ModelOpt safetensors for TensorRT-LLM and vLLM, so this recipe uses a community GGUF conversion that keeps those NVFP4 weights.

## Settings that matter and why

- **The model's own MTP head (`draft-mtp`), 2 drafted tokens.** Nemotron is a hybrid model: Mamba2, mixture-of-experts and a few attention layers (52 layers, 128 experts with 6 active, about 3B active parameters, one MTP layer). Its own MTP head is accepted 72-83% of the time and adds 28-33% to generation.
- **2 tokens, not 3.** Drafting 3 tokens barely changes generation (110 / 104 / 94 tok/s) while acceptance drops to 60-62%, so 2 is the chosen setting.
- **No DFlash draft.** The DFlash draft was accepted only 9-13% of the time and slowed the model down (51 / 65 / 56 tok/s).
- **256K context (`ctx-size 262144`), batch 2048 / micro-batch 2048, `flash-attn on`.** MTP costs about 20% of prompt speed, but Copilot turns are dominated by generation once the prompt is cached, so the trade is worth it.
- **Sampling: temperature 1.0, top-p 0.95.** These are NVIDIA's `generation_config.json` defaults.
- **Memory: about 26.5 GB at 256K context.**

## Speed

Test conditions: llama-server timings (`timings.prompt_per_second`, `timings.predicted_per_second`) over OpenAI-style `/v1/chat/completions` requests with `cache_prompt: false`, averaged over 2 runs. Prompts used across recipes: a plain explanation (about 32 prompt tokens, 300 generated), a code edit repeating a 1,633-token file with one rename (600-900 generated), and a 10,340-token log summary (120 generated). Prompt speed measured on a 10K-token prompt.

| Setup | Generation, plain / code edit / long (tok/s) | Prompt, 10K tokens (tok/s) | Drafts accepted |
|---|---|---|---|
| Plain | 85 / 88 / 86 | 3,797 | none |
| MTP, 2 tokens (chosen) | 109 / 117 / 101 | 3,011 | 72-83% |
| MTP, 3 tokens | 110 / 104 / 94 | 3,014 | 60-62% |
| DFlash draft, 15 tokens | 51 / 65 / 56 | 2,942 | 9-13% |

## Quality notes

A live tool-call test returned `get_weather({"city":"Paris"})` at 123 tok/s. No other quality spot-checks are recorded for this recipe beyond the draft-acceptance figures above.

## Gotchas

- Only one chat model fits in memory at a time. Stop other model servers before benchmarking so nothing else uses the GPU.
- The DFlash draft looks tempting at 15 drafted tokens but is accepted so rarely on this model that it slows generation down. Keep the MTP draft.
- Sampling settings are NVIDIA's defaults (temperature 1.0, top-p 0.95); changing them changes draft acceptance, so re-benchmark if you tune them.
