"""Downloads the CPU INT8 ONNX models used by the local AI services (no NPU needed) into <services>/cpu,
where <services> is SURFACE_ULTRA_SERVICESDIR (default %USERPROFILE%\\models\\surface-ultra\\services).

These give the services their CPU fallbacks: Qwen3-Embedding-0.6B and bge-reranker-v2-m3 (INT8) and
Parakeet TDT 0.6B v3 (INT8). Kokoro-82M is not downloaded here: put kokoro-v1.0.int8.onnx and voices-v1.0.bin
(the two files the kokoro-onnx package loads) in <services>/cpu\\kokoro\\ to enable the Kokoro voices.
With only these CPU models the services still run: name "model": "qwen3-embedding-0.6b" for embeddings
(the NPU-only default embedder returns 503 without the NPU) and expect Parakeet/Kokoro speech.
Supertonic-3 on the CPU uses the same weights folder Setup-NPU.ps1 downloads (<services>/weights).
    python services\\download_models.py
"""
import os
from pathlib import Path

from huggingface_hub import hf_hub_download, snapshot_download

ROOT = Path(os.path.expandvars(os.environ.get("SURFACE_ULTRA_SERVICESDIR") or os.environ.get("AI_SERVICES_ROOT")
                               or str(Path.home() / "models" / "surface-ultra" / "services"))) / "cpu"


def get(repo, files, sub):
    dest = ROOT / sub
    for f in files:
        p = hf_hub_download(repo_id=repo, filename=f, local_dir=dest)
        print(f"{repo}/{f} -> {Path(p).stat().st_size / 1e6:,.1f} MB")


get("onnx-community/Qwen3-Embedding-0.6B-ONNX", ["config.json", "tokenizer.json", "tokenizer_config.json", "onnx/model_int8.onnx"], "qwen3-embedding-0.6b")
get("onnx-community/bge-reranker-v2-m3-ONNX", ["config.json", "tokenizer.json", "tokenizer_config.json", "onnx/model_int8.onnx"], "bge-reranker-v2-m3")
p = snapshot_download("istupakov/parakeet-tdt-0.6b-v3-onnx", local_dir=ROOT / "parakeet-tdt-0.6b-v3",
                      allow_patterns=["config.json", "vocab.txt", "nemo128.onnx", "*.int8.onnx"])
print("parakeet ->", sorted(x.name for x in Path(p).iterdir()))
print(f"CPU models are in {ROOT}. Kokoro: add kokoro-v1.0.int8.onnx and voices-v1.0.bin to {ROOT / 'kokoro'} for the Kokoro voices.")


