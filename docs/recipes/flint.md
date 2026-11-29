# Flint NVFP4 inside GitHub Copilot

Flint NVFP4 is the model GitHub Copilot downloads through its Windows ML provider: a 21.3 GB GGUF (39.8B total parameters, 256 experts with 6 active, 49 layers, sliding-window plus full attention, no MTP layers). You would pick it when you want Copilot's built-in model running at its best, since switching its runner from Vulkan to CUDA and raising the batch size to 2048 makes prompt reading about 3.7x faster with no new model files.

## Run it

Flint has no router preset in `local-models.ini` yet. It runs as Copilot launches it, with two changes from its defaults:

1. Point Copilot at the CUDA build: set the user variable `LLAMACPP_SERVER_PATH` to the CUDA `llama-server.exe` (the one `.\scripts\Build-LlamaCpp.ps1` builds), then fully restart Copilot. Copilot looks for `llama-server` on PATH, or in `LLAMACPP_SERVER_PATH`.
2. In Copilot's Flint `llama-config.json` (beside the model file), change `--batch-size 512` and `--ubatch-size 512` to `2048`. Keep the file the same byte length (drop one indent space per changed line), because Copilot records that file's checksum: update `contentSha256` in `llama-config.json.verified.json` and the matching `files[].sha256` (plus `serveOptions.args`) in `manifest.json`. Back up all three files first.
3. Restart Copilot and press play on Flint in Settings > Model providers.

Resulting command (Copilot adds host, port and model path):

```text
llama-server --n-gpu-layers 999 --jinja --temp 1.0 --top-k 20 --top-p 0.95 --min-p 0.0 --flash-attn on --batch-size 2048 --ubatch-size 2048 -np 1 -c 262144
```

## Files

| File | Size | Source |
|---|---|---|
| `flint-nvfp4.gguf` | 21.3 GB | Downloaded by the GitHub Copilot app through its Windows ML provider (no separate download) |

## Settings that matter and why

- **The CUDA server build, not Vulkan.** On this GPU, CUDA generated about 50% faster than Vulkan in `llama-bench` (Flint: 69 to 106 tok/s).
- **Batch size 2048 (both batch and micro-batch).** In `llama-bench`, 2048 beat both 512 and 4096 for prompt speed (3,568 vs 2,470 and 3,408 tok/s).
- **256K context (`-c 262144`), full GPU offload (`--n-gpu-layers 999`), `flash-attn on`.** The model uses about 33 GB at 256K context.
- **Sampling: temperature 1.0, top-k 20, top-p 0.95, min-p 0.0.** These are Copilot's defaults for this model.

## Speed

Test conditions: server measurements over a 3,435-token prompt with 200 to 600 generated tokens.

| Setup | Prompt (tok/s) | Generation (tok/s) |
|---|---|---|
| Copilot default: Vulkan, 512 batch | 862 | 62 |
| CUDA, 2048 batch | 3,230 | 87-102 |

## Quality notes

The write-up records no quality spot-checks for this recipe beyond the speed figures above. GPU sampling (`-bs`) and n-gram speculation (`--spec-type ngram-mod`) gave no gain, because Flint reasons before it writes, so drafts were rarely accepted.

## Gotchas

- This recipe is not in the router yet: it runs only as Copilot's own Flint provider, not through `.\scripts\Start-Local-Models.ps1`.
- Smart App Control blocks the unsigned llama.cpp binaries (`llama-server.exe` exits with `0xC0E90002`). See [troubleshooting](../troubleshooting.md).
- Keep the edited `llama-config.json` the same byte length, and update the two checksum files, or Copilot will reject the edit. Back up all three files first.
- If Copilot later re-downloads or updates Flint, it may overwrite the edited config. Re-apply the batch-size change and checksum updates afterwards.
