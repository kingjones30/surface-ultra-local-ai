# Building llama.cpp (CUDA, Windows on Arm64)

`.\scripts\Build-LlamaCpp.ps1` does everything on this page: it fetches exactly the pinned llama.cpp release, applies the NVFP4 unit-scale patch, builds the CUDA Arm64 binaries into `bin\llama.cpp\`, and tells you what is missing if a prerequisite is not installed. Run it from the repo root. The notes below explain what it builds and why, so you know what you are getting.

## What build is used

The released engine (`engine-12974-4`) and the router run **llama.cpp release b12974 (commit `72a780e`, 2026-12-04)
plus three small patches** ([`patches/llama.cpp/nvfp4-unit-scales-b12974.patch`](../patches/llama.cpp/nvfp4-unit-scales-b12974.patch),
[`patches/llama.cpp/thinking-fixes-b12974.patch`](../patches/llama.cpp/thinking-fixes-b12974.patch) and
[`patches/llama.cpp/router-always-on-b12974.patch`](../patches/llama.cpp/router-always-on-b12974.patch), all below),
built with CUDA 13.5 for Arm64 and reported as build 12974, commit `72a780e-units-think-pin`. b12974 has Qwen 4 support
(#33626) and the DSpark speculative-decoding draft PR (#32218) merged.

The previous engine (`engine-12613`) was master at commit `e196c7593` plus the DSpark PR. Measured on the same PC the
same day, b12974 is faster on every recipe checked: Qwen3.6-35B-A3B fast 97.3 / 182.6 tok/s prose / code edit (85.9 /
138.9 on b12613), Gemma 4 26B-A4B 93.8 / 307.3 (87.3 / 285.8), Nemotron 3.5 Bolt 74B 52.5 / 99.0 (47.9 / 92.5).

### The NVFP4 unit-scale patch

b12974 requires an NVFP4 scale tensor (`<name>.scale`) for every NVFP4 weight and refuses files without one ("requires a
weight scale ... re-convert the model"). Older engines used no scale (1.0) for those weights, and two recipe files were
made that way: esatapedico's MiniCPM-V 4.7 and Gemma 4 31B MID-HIGH GGUFs. The patch (4 files, about 100 lines) gives
each NVFP4 weight that has no scale in its file a scalar 1.0 scale when the model loads, including in the memory-fit
pass, and still refuses a weight whose architecture takes no scale at all. Files that carry their scales are unchanged.
The engine logs, for example, `load_tensors_unit_scales: 160 weight(s) need a scale that the file does not have`.

Perplexity on the same text (20 x 512 tokens), original files:

| File | Old engine (b12613) | b12974 + patch | b12974, file with scales added |
|---|---|---|---|
| MiniCPM-V 4.7 MID-HIGH | 2.1172 | 2.1318 | 2.1318 |
| Gemma 4 31B MID-HIGH | 3.1982 | 3.1994 | 3.1994 |

The patch computes exactly what a file with 1.0 scales added computes, and both match the old engine within the error
bars (±0.08 and ±0.15). For a stock b12974 or later build without the patch,
[`scripts/add_unit_scales.py`](../scripts/add_unit_scales.py) writes such a copy of a file, changing no weight byte:

```powershell
python .\scripts\add_unit_scales.py <llama.cpp>\gguf-py <in.gguf> <out.gguf>
```

### The thinking fixes patch

Some chat templates open a thinking block for the model before it says anything (MiniCPM-V 4.7 with thinking on).
When the model then gives a short answer and stops without closing that block, b12974 files the whole answer as
thinking and the reply comes back empty, so a thinking recipe failed its chat check. The patch returns that text as
the reply when the model stopped on its own, streamed or not. A reply cut off by the token limit keeps its text as
thinking, as before.

The same patch (12 files, about 860 lines with tests) also makes thinking settings safe on every model:

- **Thinking off beats a preset effort.** A request (or the model card) that turns thinking off while the recipe sets
  an effort (Qwen 4 fast: `reasoning-effort = low`) made the Qwen 4 template refuse every request ("Conflicting
  thinking settings", HTTP 500). The engine now drops that effort, or uses the template's own off level when it has
  one.
- **Effort `none` or `off` means thinking off**, unless the template lists `none` as a real level of its own (Inkling 2
  Mini and Muse Glimmer do). Before, 12 of the 20 recipes measured ignored `none` and thought anyway. Asking for
  thinking on and effort `none` together answers 400.
- **Thinking off works on templates with no off switch.** LFM2.5, Inkling 2 Mini and Muse Glimmer ignore
  `enable_thinking`; for them the engine closes thinking with a limit of 0 instead, so off is really off.
- **Thinking limits work on every thinking recipe.** Inkling 2 Mini with a limit of 0 used to think until the token cap
  and never answer: a shorter end tag cut the forced closing text short. Nemotron 3.5 Lightning and Bolt 74B ignored a
  limit of 0, because their prompt opens the thinking block and that prompt text used up the limit. Muse Glimmer
  ignored every limit: its thinking block had no tags for the limit to use.
- **A template that refuses a setting answers 400 with its message**, not 500: the request asked for something the
  model does not take.
- **A model load a client gave up on** no longer leaves the next request with "model is not running": that request
  starts the load again. A model that failed to load still reports the failure.
- **Reloading the presets while a model answers** no longer stops it mid-answer. A busy model keeps its old settings
  until it is idle; the next reload applies the new ones.

Prompt caching is unchanged: on all 20 recipes measured, the second turn of a conversation reuses 96-99% of the prompt.

Thinking characters before the answer, 20 recipes on Jones 2 ("What is 17 times 3?", temperature 0; every answer was
51 on both engines):

| Request | b12974 + unit-scale patch + first thinking fixes | + all thinking fixes |
|---|---|---|
| Effort `none` (recipes without a `none` level) | 12 of 18 still thought (99-559 characters) | 0 on all 18 |
| `enable_thinking` false: LFM2.5, Inkling 2 Mini, Muse Glimmer | 274, 119, 110 | 0, 0, 0 |
| Limit 0: Inkling 2 Mini | no answer (thought to the token cap) | 0, answered |
| Limit 0: Nemotron Lightning, Bolt 74B, Muse Glimmer | 401, 99, 386 | 0, 0, 0 |
| Limit 64 tokens: Muse Glimmer | 386 (ignored) | 260 (cut at the limit) |

Measured on Jones 2 with MiniCPM-V 4.7 thinking, same prompts on both engines:

| Prompt | b12974 + unit-scale patch | + thinking fixes |
|---|---|---|
| "Reply with the single word pong." (3 runs) | empty reply, "pong" in thinking | "pong", "Pong", "Pong" |
| Same, streamed | empty reply | "Pong" |
| "What is 17 times 3? Answer with the number only." | empty reply, "51" in thinking | "51" |
| A long question cut at 24 tokens | thinking only | thinking only |

### The always-on patch

The Dashboard and the tray can set a model to **Always on**: it loads when the router starts and stays loaded while
other models come and go. The scripts give the router one slot per always-on model plus one slot that the other models
share (`--models-max`), and mark each always-on model with `load-on-startup = true` in the presets file. A stock router
still unloads its least recently used idle model when every slot is taken, and that can be an always-on model. The
patch (one file, 6 lines in `server_models_sched::pick_victim`) skips models whose preset has `load-on-startup` set, so
the model that came and went before is the one replaced. With every slot held by always-on models, a request for
another model waits for a slot instead of pushing one out; the scripts' slot count never lets that happen.

Measured on a 64 GB N1X PC with `gemma-4-e4b-fast` and `lfm3-1.7b-fast` always on (`--models-max 3`), then a request
for `lfm3-vl-2b-fast` followed by one for `gemma-4-12b-fast`:

| Engine | Loaded after the second request |
|---|---|
| revision 3 (no patch) | `gemma-4-12b-fast`, `lfm3-1.7b-fast`, `lfm3-vl-2b-fast`: the always-on `gemma-4-e4b-fast` was unloaded |
| revision 4 (patch) | `gemma-4-12b-fast`, `gemma-4-e4b-fast`, `lfm3-1.7b-fast`: both always-on models stayed |

## Why this build, and not a release binary

Each recipe model needs something a stock release does not have:

- **Muse Glimmer 30B NVFP4** needs the NVFP4 per-tensor scales attached for its architecture (four lines in `src/models/muse-glimmer.cpp` on b12532; automatic from b12613 on via #32669). Without them the model repeats one token or fails with HTTP 500.
- **Inkling 2 Mini** needs Inkling support (#32694, 2026-11-20) and the loop-scale fix (#32704, 2026-11-21). Without the fix, the second and third passes through the loop lose their NVFP4 scales and output turns to gibberish (perplexity about 130 instead of 7.65).
- **MiniCPM-V 4.7 and Inkling 2 Mini DSpark drafting** need the DSpark draft PR (#32218), merged by b12974.
- **Qwen4-35B-A3B** needs Qwen 4 support (#33626, in b12974).
- **MiniCPM-V 4.7 and Gemma 4 31B** need the unit-scale patch above on b12974.
- **All recipes** target the RTX Spark N1X (compute capability 12.1) with Blackwell FP4 tensor-core instructions, which the generic release binaries do not enable. On this GPU the CUDA build generated about 50% faster than the Vulkan one in `llama-bench` (Flint: 69 to 106 tok/s).

## Optional: Dory support (`-WithDory`)

NVIDIA Nemotron Labs Dory 1.0 (a looped reasoning model) needs NVIDIA's llama.cpp pull request
[#30306](https://github.com/ggml-org/llama.cpp/pull/30306), which is not merged upstream. `.\scripts\Build-LlamaCpp.ps1
-WithDory` also applies [`patches/llama.cpp/dory-pr30306-on-b12974.patch`](../patches/llama.cpp/dory-pr30306-on-b12974.patch):
that pull request as published, which applies cleanly to b12974 together with the unit-scale patch. The build reports
its commit as `72a780e-units-dory`. Measured on the test PC, the other recipes run at the same speed on it, and Dory 1.0
4B runs at 44.7 / 38.1 tok/s prose / code edit. The released engine is the build without it. See the
[Dory recipe](recipes/dory-1.0.md).

## Prerequisites

- **Visual Studio 2022 Build Tools** with `Microsoft.VisualStudio.Workload.VCTools`, `Component.VC.Tools.ARM64` and a Windows 11 SDK. Build from a `vcvarsall.bat arm64` environment.
- **CUDA 13.5 for `windows-arm64`** from NVIDIA's redistributable index, unzipped into one folder: cuda_nvcc, cuda_crt, libnvvm, cuda_cudart, cccl, libcublas, cuda_nvrtc, libnvptxcompiler, libnvjitlink, libnvfatbin, cuda_profiler_api, cuda_nvml_dev. No installer is needed (the winget CUDA package is x64-only).
- **CMake and Ninja** (installed with pip into a tools environment).
- The **llama.cpp source** at the pinned commit, plus the unit-scale patch.

## Configure and build

The effective configure line (with your own paths):

```text
cmake -S . -B build-cuda -G Ninja -DCMAKE_BUILD_TYPE=Release -DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=121a-real -DCUDAToolkit_ROOT=<cuda folder> -DGGML_NATIVE=ON -DLLAMA_CURL=OFF -DLLAMA_OPENSSL=OFF -DLLAMA_BUILD_NUMBER=12974 -DLLAMA_BUILD_COMMIT=72a780e-units
cmake --build build-cuda --target llama-server llama-bench
```

Then copy `cudart64_13.dll`, `cublas64_13.dll` and `cublasLt64_13.dll` (in the CUDA folder's `bin\arm64`) and the
Visual C++ runtime DLLs (`msvcp140.dll`, `vcruntime140.dll` and the rest of Visual Studio's
`VC\Redist\MSVC\<version>\arm64\Microsoft.VC143.CRT`, plus `vcomp140.dll` from `Microsoft.VC143.OpenMP`) next to the
binaries; `Build-LlamaCpp.ps1` does this. `ggml-cuda.dll` links cuBLAS, so without them the engine does not start on a
PC with no CUDA toolkit or Visual C++ Redistributable. With `-Portable` the script then starts `llama-server
--version` with only Windows' own folders on PATH and stops if a DLL is missing. The first build takes about 25
minutes; a rebuild on the same tree took 5 minutes, and the script's build from a fresh fetch took 6.6 minutes on the
test PC (the whole engine workflow takes about 40 minutes on GitHub's Arm64 runner).

Three build details matter:

- **MSVC on Arm requires `GGML_NATIVE=ON`.** ggml then probes the build machine's CPU. `-Portable` (used by the GitHub
  engine workflow) pins those probes to the RTX Spark N1X's features (dot product, int8 matrix multiply, FMA; no SVE or
  SME), so the released engine does not depend on the build machine; `GGML_NATIVE=OFF` is refused with MSVC on Arm.
- **`121a-real` enables Blackwell's FP4 tensor-core instructions.**
- **`LLAMA_OPENSSL=OFF`.** It defaults to on: a build machine with OpenSSL installed (GitHub's runner has it) links
  `libssl-3-arm64.dll` and `libcrypto-3-arm64.dll`, which a laptop does not have. The router needs no HTTPS, since the
  app downloads the model files itself. `engine-12974` was built that way and does not start without them;
  `engine-12974-2` is the same llama.cpp commit built without OpenSSL.
- **A source zip has no git history**, so pass the build number and commit explicitly; without them the web-UI download looks for a release called `b0` and fails.

## Checking the result

After `Build-LlamaCpp.ps1` finishes, the router (`Start-Local-Models.ps1`) uses the new binaries. Confirm with the prompt-cache check and the benchmark:

```powershell
.\scripts\Test-Prompt-Cache.ps1 -Model minicpm-v-4.7-fast
.\scripts\Bench-Model.ps1 -Model minicpm-v-4.7-fast
```

If a recipe misbehaves on a new build, see [troubleshooting.md](troubleshooting.md) (wrong-scale gibberish, oversized compute buffers) before assuming the model files are bad.
