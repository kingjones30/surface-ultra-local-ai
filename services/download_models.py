"""Downloads the CPU INT8 ONNX models used by the local AI services (no NPU needed) into <services>/cpu,
where <services> is SURFACE_ULTRA_SERVICESDIR (default %USERPROFILE%\\models\\surface-ultra\\services).

These give the services their CPU fallbacks: Qwen3-Embedding-0.6B and bge-reranker-v2-m3 (INT8) and
Parakeet TDT 0.6B v3 (INT8). Kokoro-82M is not downloaded here: put kokoro-v1.0.int8.onnx and voices-v1.0.bin
(the two files the kokoro-onnx package loads) in <services>/cpu\\kokoro\\ to enable the Kokoro voices.
With only these CPU models the services still run: name "model": "qwen3-embedding-0.6b" for embeddings
(the NPU-only default embedder returns 503 without the NPU) and expect Parakeet/Kokoro speech.
Supertonic-3 on the CPU uses the same weights folder Setup-NPU.ps1 downloads (<services>/weights).
    python services\\download_models.py

Files come from https://huggingface.co only. The hub client checks each file against the repository's
own LFS checksum. This repo does not pin a second SHA-256 for these CPU files. Nothing downloaded here
is executed.
"""
import os
import re
from pathlib import Path

ENDPOINT = "https://huggingface.co"
_REPO = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,80}/[A-Za-z0-9][A-Za-z0-9._-]{0,120}$")
_SEGMENT = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+-]*$")

ROOT = Path(os.path.expandvars(os.environ.get("SURFACE_ULTRA_SERVICESDIR") or os.environ.get("AI_SERVICES_ROOT")
                               or str(Path.home() / "models" / "surface-ultra" / "services"))) / "cpu"


def valid_repo(repo: str) -> bool:
    return bool(_REPO.fullmatch(repo))


def valid_relpath(path: str) -> bool:
    parts = path.split("/")
    return bool(parts) and all(_SEGMENT.fullmatch(part) for part in parts)


def path_inside(root: Path, path: Path) -> bool:
    root_r = root.resolve()
    full = path.resolve()
    return full == root_r or root_r in full.parents


def main() -> None:
    os.environ["HF_ENDPOINT"] = ENDPOINT
    from huggingface_hub import hf_hub_download, snapshot_download

    def get(repo, files, sub):
        if not valid_repo(repo) or any(not valid_relpath(f) for f in files):
            raise SystemExit(f"refusing download of {repo}")
        dest = ROOT / sub
        dest.mkdir(parents=True, exist_ok=True)
        for f in files:
            p = hf_hub_download(repo_id=repo, filename=f, local_dir=dest, endpoint=ENDPOINT)
            landed = Path(p)
            if not path_inside(dest, landed):
                raise SystemExit("download landed outside the services folder")
            print(f"{repo}/{f} -> {landed.stat().st_size / 1e6:,.1f} MB")

    get("onnx-community/Qwen3-Embedding-0.6B-ONNX",
        ["config.json", "tokenizer.json", "tokenizer_config.json", "onnx/model_int8.onnx"],
        "qwen3-embedding-0.6b")
    get("onnx-community/bge-reranker-v2-m3-ONNX",
        ["config.json", "tokenizer.json", "tokenizer_config.json", "onnx/model_int8.onnx"],
        "bge-reranker-v2-m3")
    if not valid_repo("istupakov/parakeet-tdt-0.6b-v3-onnx"):
        raise SystemExit("refusing parakeet repo")
    parakeet = ROOT / "parakeet-tdt-0.6b-v3"
    parakeet.mkdir(parents=True, exist_ok=True)
    p = snapshot_download("istupakov/parakeet-tdt-0.6b-v3-onnx", local_dir=parakeet,
                          allow_patterns=["config.json", "vocab.txt", "nemo128.onnx", "*.int8.onnx"],
                          endpoint=ENDPOINT)
    landed = Path(p)
    if not path_inside(ROOT, landed):
        raise SystemExit("download landed outside the services folder")
    print("parakeet ->", sorted(x.name for x in landed.iterdir()))
    print(f"CPU models are in {ROOT}. Kokoro: add kokoro-v1.0.int8.onnx and voices-v1.0.bin to {ROOT / 'kokoro'} for the Kokoro voices.")


if __name__ == "__main__":
    main()
