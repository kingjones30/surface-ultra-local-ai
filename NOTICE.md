# Third-party software and model licences

This repository's own scripts and docs are MIT licensed (see [LICENSE](LICENSE)). Everything below belongs to its publisher and keeps its own licence.

## Software

- **llama.cpp** (MIT): [ggml-org/llama.cpp](https://github.com/ggml-org/llama.cpp). The CUDA Arm64 binaries are built from source by `.\scripts\Build-LlamaCpp.ps1` (see [docs/building-llama-cpp.md](docs/building-llama-cpp.md)) and are never committed to this repository.

## Models

Model weights are downloaded from their publishers by `.\scripts\Get-Model.ps1` (or by the GitHub Copilot app, for Flint) and are **not part of this repository**.

| Model | Files from | Licence |
|---|---|---|
| Flint NVFP4 | Ships with the GitHub Copilot app (Windows ML provider); no separate download | Not stated in the source material; see the Copilot terms |
| Qwen3.8-27B | [ggml-org/Qwen3.8-27B-GGUF](https://huggingface.co/ggml-org/Qwen3.8-27B-GGUF) | See the model card |
| Nemotron 3.5 Lightning 30B-A3B | [tngtech/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-NVFP4-GGUF](https://huggingface.co/tngtech/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-NVFP4-GGUF) | See the model card |
| Muse Glimmer 30B | [esatapedico/Muse-Glimmer-30B-NVFP4-GGUF](https://huggingface.co/esatapedico/Muse-Glimmer-30B-NVFP4-GGUF) (model), [ggml-org/Muse-Glimmer-30B-GGUF](https://huggingface.co/ggml-org/Muse-Glimmer-30B-GGUF) (draft and vision projector) | See the model card |
| Inkling 2 Mini | [unsloth/Inkling-2-Mini-GGUF](https://huggingface.co/unsloth/Inkling-2-Mini-GGUF) | Apache 2.0 (per Thinking Machines' release) |
| Gemma 4 26B-A4B, 12B, E4B | [nvidia/Gemma-4-26B-A4B-NVFP4](https://huggingface.co/nvidia/Gemma-4-26B-A4B-NVFP4) via [catlilface/Gemma-4-26B-A4B-NVFP4-GGUF](https://huggingface.co/catlilface/Gemma-4-26B-A4B-NVFP4-GGUF); [unsloth/gemma-4-26B-A4B-it-GGUF](https://huggingface.co/unsloth/gemma-4-26B-A4B-it-GGUF), [unsloth/gemma-4-12b-it-GGUF](https://huggingface.co/unsloth/gemma-4-12b-it-GGUF), [unsloth/gemma-4-E4B-it-GGUF](https://huggingface.co/unsloth/gemma-4-E4B-it-GGUF) (BF16 sources, MTP draft heads, vision projectors) | Apache 2.0 (per the model cards) |
| MiniCPM-V 4.7 35B-A3B | [esatapedico/MiniCPM-V-4.7-35B-A3B-NVFP4-GGUF](https://huggingface.co/esatapedico/MiniCPM-V-4.7-35B-A3B-NVFP4-GGUF) (model and vision projector), [openbmb/MiniCPM-V-4.7-35B-A3B-DSpark-gguf](https://huggingface.co/openbmb/MiniCPM-V-4.7-35B-A3B-DSpark-gguf) (draft) | See the model card |

Where the table says "see the model card", the source write-up does not state a licence: open the linked model page and read its licence before downloading.

### Speech and search service models (NPU + CPU)

Downloaded by `.\scripts\Setup-NPU.ps1` (NPU weights) or `services\download_models.py` (CPU INT8 models) into the services folder; none are part of this repository.

| Model | Files from | Licence |
|---|---|---|
| IBM Granite Speech 5.0 470M TurboCTC (speech-to-text) | [ibm-granite/granite-speech-5.0-470m-turboctc](https://huggingface.co/ibm-granite/granite-speech-5.0-470m-turboctc) | Apache 2.0 |
| Supertone Supertonic-3 (text-to-speech) | [Supertone/supertonic-3](https://huggingface.co/Supertone/supertonic-3) | OpenRAIL — use restrictions travel with the model; read them before use |
| Nemotron-3-Embed-1B (embeddings, default) | [nvidia/Nemotron-3-Embed-1B-BF16](https://huggingface.co/nvidia/Nemotron-3-Embed-1B-BF16) | See the model card |
| Qwen3-Embedding-0.6B (embeddings) | [Qwen/Qwen3-Embedding-0.6B](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B) (NPU weights), [onnx-community/Qwen3-Embedding-0.6B-ONNX](https://huggingface.co/onnx-community/Qwen3-Embedding-0.6B-ONNX) (CPU INT8) | See the model card |
| bge-reranker-v2-m3 (re-ranking, default) | [BAAI/bge-reranker-v2-m3](https://huggingface.co/BAAI/bge-reranker-v2-m3) (NPU weights), [onnx-community/bge-reranker-v2-m3-ONNX](https://huggingface.co/onnx-community/bge-reranker-v2-m3-ONNX) (CPU INT8) | See the model card |
| Llama-Nemotron-Rerank-1B-v2 (re-ranking, by name) | [nvidia/llama-nemotron-rerank-1b-v2](https://huggingface.co/nvidia/llama-nemotron-rerank-1b-v2) | See the model card |
| Parakeet TDT 0.6B v3 (CPU speech-to-text) | [istupakov/parakeet-tdt-0.6b-v3-onnx](https://huggingface.co/istupakov/parakeet-tdt-0.6b-v3-onnx) | See the model card |
| Kokoro-82M (CPU text-to-speech) | [hexgrad/Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) | See the model card |

## Other downloads

- **NVIDIA TensorRT and cuDLA** are downloaded by the user under NVIDIA's terms: TensorRT for Windows on Arm64 (with the NPU compiler) from NVIDIA's developer site after accepting NVIDIA's licence, and cuDLA from NVIDIA's public CUDA redistributables (URL and SHA-256 read from NVIDIA's manifest by `.\scripts\Setup-NPU.ps1`). Licence-gated or third-party binaries are never committed to this repository.
- **Compiled NPU files (`*.dla`)** are NVIDIA compiler output produced on your own PC by `.\scripts\Setup-NPU.ps1`. They are never committed to or shipped by this repository.
