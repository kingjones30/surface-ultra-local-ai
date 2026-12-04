# Building llama.cpp (CUDA, Windows on Arm64)

`.\scripts\Build-LlamaCpp.ps1` does everything on this page: it fetches exactly the pinned llama.cpp commit (master with the DSpark draft PR merged in), builds the CUDA Arm64 binaries into `bin\llama.cpp\`, and tells you what is missing if a prerequisite is not installed. Run it from the repo root. The notes below explain what it builds and why, so you know what you are getting.

## What build is used

The router runs **llama.cpp master at commit `e196c7593`, plus the DSpark speculative-decoding draft PR (#32218)**, built with CUDA 13.5 for Arm64 and reported as build number 12613 (`b12613-dspark`). An earlier build in the write-up is plain master at b12532 with a four-line Muse Glimmer NVFP4 scale patch; the pinned build supersedes it because upstream master now attaches NVFP4 scale tensors automatically (#32669).

## Why this build, and not a release binary

Each recipe model needs something a stock release does not have:

- **Muse Glimmer 30B NVFP4** needs the NVFP4 per-tensor scales attached for its architecture (four lines in `src/models/muse-glimmer.cpp` on b12532; automatic from b12613 on via #32669). Without them the model repeats one token or fails with HTTP 500.
- **Inkling 2 Mini** needs Inkling support (#32694, 2026-11-20) and the loop-scale fix (#32704, 2026-11-21). Without the fix, the second and third passes through the loop lose their NVFP4 scales and output turns to gibberish (perplexity about 130 instead of 7.65).
- **MiniCPM-V 4.7 and Inkling 2 Mini DSpark drafting** need the DSpark draft PR (#32218), which is not merged upstream. The pinned build is the test merge of that PR onto master.
- **All recipes** target the RTX Spark N1X (compute capability 12.1) with Blackwell FP4 tensor-core instructions, which the generic release binaries do not enable. On this GPU the CUDA build generated about 50% faster than the Vulkan one in `llama-bench` (Flint: 69 to 106 tok/s).

On the pinned build, Qwen, Nemotron and Muse matched their earlier speeds and loaded faster (11-25 s).

## Optional: Dory support (`-WithDory`)

NVIDIA Nemotron Labs Dory 1.0 (a looped reasoning model) needs NVIDIA's llama.cpp pull request
[#30306](https://github.com/ggml-org/llama.cpp/pull/30306), which is not merged upstream. `.\scripts\Build-LlamaCpp.ps1
-WithDory` applies [`patches/llama.cpp/dory-pr30306-on-e196c75.patch`](../patches/llama.cpp/dory-pr30306-on-e196c75.patch):
that pull request (head `ea9494b8`) adapted to the pinned commit. Three hunks were moved by hand, `build_attn` gets the
extra output-scale argument this commit has, and the one hunk that only affects quantizing Dory models is left out. The
build reports its commit as `e196c7593-dory`. Measured on the test PC, the other recipes run at the same speed on it
(Qwen3.6-35B-A3B fast: 85.9 / 138.9 tok/s prose / code edit, against 84.7 / 140.4 on the plain build the same day). The
released engine (`engine-12613`) is the plain build. See the [Dory recipe](recipes/dory-1.0.md).

## Newer engine: llama.cpp b12974 (Qwen 4)

Qwen4-35B-A3B needs llama.cpp b12974 or later (Qwen 4 support, #33626, 2026-12-03). The test PC's router moved to
b12974 plus the Dory patch on 2026-12-04 ([`patches/llama.cpp/dory-pr30306-on-b12974.patch`](../patches/llama.cpp/dory-pr30306-on-b12974.patch):
NVIDIA's pull request as published, which applies cleanly there; the DSpark pull request is already merged into
b12974). Same build flags as above, with `-DLLAMA_BUILD_NUMBER=12974`.

Measured on the same PC the same day, b12974 is faster on every recipe checked: Qwen3.6-35B-A3B fast 97.3 / 182.6 tok/s
prose / code edit (85.9 / 138.9 on b12613), Gemma 4 26B-A4B 93.8 / 307.3 (87.3 / 285.8), Nemotron 3.5 Bolt 74B 52.5 /
99.0 (47.9 / 92.5), Dory 1.0 4B 44.7 / 38.1 (39.3 / 40.0). All 24 router presets load and answer on it.

**One incompatibility:** b12974 requires an NVFP4 scale tensor (`<name>.scale`) for every NVFP4 weight and refuses files
without one ("requires a weight scale ... re-convert the model"); older engines used no scale (1.0) for those weights.
Four recipe files lack some scales: esatapedico's MiniCPM-V 4.7 and Gemma 4 31B MID-HIGH GGUFs, and the Gemma 4 12B and
E4B files built with this repo's older `llama-quantize`. [`scripts/add_unit_scales.py`](../scripts/add_unit_scales.py)
copies such a file and adds a scalar 1.0 scale for each NVFP4 weight that has none, changing no weight byte, so it
computes what the old engine did: perplexity on the same text matched within the error bars (MiniCPM-V 4.7 2.117 vs
2.132, Gemma 4 31B 3.198 vs 3.199, Gemma 4 12B 6.459 vs 6.595, Gemma 4 E4B 3.274 vs 3.294; old engine with the original
file vs b12974 with the scaled file). The released engine is still b12613, so the catalog keeps the original files.

```powershell
python .\scripts\add_unit_scales.py <llama.cpp>\gguf-py <in.gguf> <out.gguf>
```

## Prerequisites

- **Visual Studio 2022 Build Tools** with `Microsoft.VisualStudio.Workload.VCTools`, `Component.VC.Tools.ARM64` and a Windows 11 SDK. Build from a `vcvarsall.bat arm64` environment.
- **CUDA 13.5 for `windows-arm64`** from NVIDIA's redistributable index, unzipped into one folder: cuda_nvcc, cuda_crt, libnvvm, cuda_cudart, cccl, libcublas, cuda_nvrtc, libnvptxcompiler, libnvjitlink, libnvfatbin, cuda_profiler_api, cuda_nvml_dev. No installer is needed (the winget CUDA package is x64-only).
- **CMake and Ninja** (installed with pip into a tools environment).
- The **llama.cpp source** at the pinned commit, plus the four-line Muse patch if you build b12532 instead.

## Configure and build

The effective configure line (with your own paths):

```text
cmake -S . -B build-cuda -G Ninja -DCMAKE_BUILD_TYPE=Release -DGGML_CUDA=ON -DCMAKE_CUDA_ARCHITECTURES=121a-real -DCUDAToolkit_ROOT=<cuda folder> -DGGML_NATIVE=ON -DLLAMA_BUILD_NUMBER=12613 -DLLAMA_BUILD_COMMIT=e196c7593
cmake --build build-cuda --target llama-server llama-bench
```

Then copy `cudart64_13.dll`, `cublas64_13.dll` and `cublasLt64_13.dll` next to the binaries. The first build takes about 25 minutes; a rebuild on the same tree took 5 minutes.

Three build details matter:

- **MSVC on Arm requires `GGML_NATIVE=ON`.** ggml then probes the build machine's CPU. `-Portable` (used by the GitHub
  engine workflow) pins those probes to the RTX Spark N1X's features (dot product, int8 matrix multiply, FMA; no SVE or
  SME), so the released engine does not depend on the build machine; `GGML_NATIVE=OFF` is refused with MSVC on Arm.
- **`121a-real` enables Blackwell's FP4 tensor-core instructions.**
- **A source zip has no git history**, so pass the build number and commit explicitly; without them the web-UI download looks for a release called `b0` and fails.

## Checking the result

After `Build-LlamaCpp.ps1` finishes, the router (`Start-Local-Models.ps1`) uses the new binaries. Confirm with the prompt-cache check and the benchmark:

```powershell
.\scripts\Test-Prompt-Cache.ps1 -Model minicpm-v-4.7-fast
.\scripts\Bench-Model.ps1 -Model minicpm-v-4.7-fast
```

If a recipe misbehaves on a new build, see [troubleshooting.md](troubleshooting.md) (wrong-scale gibberish, oversized compute buffers) before assuming the model files are bad.
