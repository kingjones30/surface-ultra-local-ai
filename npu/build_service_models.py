"""Compiles the AI-services models for the NPU (once; cached) and writes <services>/cache/services.json for
npu.services. Weights come from <services>/weights (SURFACE_ULTRA_SERVICESDIR, see npu.dla); compiled loadables
go to <services>/cache. Needs the build environment (TensorRT bindings + onnx). Each bucket is a separate set of
loadables, loaded by the service only when an input of that length (and that model) is first requested:
  bge-reranker-v2-m3 ~0.66 GB, Qwen3-Embedding-0.6B ~1.2 GB, Nemotron-3-Embed-1B ~2.0 GB, Llama-Nemotron-Rerank ~2.1 GB
Templates tell the service how to format inputs for each model ({text}, {instruction}, {query}, {doc}).
Only the default models (the ones Setup-NPU.ps1 downloads) are compiled unless --all or --only names others.
services.json is rewritten after each model (to a temporary file, then swapped in), keeps every model it already
lists, and a model is registered only when all its .dla files exist.
    python npu\\build_service_models.py              (default models)
    python npu\\build_service_models.py --all        (also the optional ones, as Setup-NPU.ps1 -AllModels)
    python npu\\build_service_models.py --only name ...
    python npu\\build_service_models.py --check [--all]   (exit 0 when every selected model is registered and complete)
"""
import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from npu.dla import SERVICES_DIR, weights_dir, weights_value  # noqa: E402

W = SERVICES_DIR / "weights"
CACHE = SERVICES_DIR / "cache"
WEIGHT_FILES = ("config.json", "model.safetensors")
RUNTIME_FILES = WEIGHT_FILES + ("tokenizer.json",)  # what npu.services opens for every registered model
MODELS = [
    {"kind": "reranker", "arch": "xlmr", "name": "bge-reranker-v2-m3", "weights": W / "BAAI--bge-reranker-v2-m3",
     "buckets": (128, 256, 512), "max_length": 1024, "default": True, "cpu_fallback": True},
    {"kind": "embedder", "arch": "llama", "name": "qwen3-embedding-0.6b", "weights": W / "Qwen--Qwen3-Embedding-0.6B",
     "buckets": (64, 128, 256, 512), "res_scale": 1 / 64, "max_length": 8192, "cpu_fallback": True,
     "query_template": "Instruct: {instruction}\nQuery:{text}", "doc_template": "{text}"},
    # default embedder since 2026-11-22: best on BEIR SciFact (nDCG@10 0.846 vs Qwen3 NPU 0.810, CPU INT8 0.767)
    {"kind": "embedder", "arch": "llama", "name": "nemotron-3-embed-1b", "weights": W / "nvidia--Nemotron-3-Embed-1B-BF16",
     "buckets": (128, 512), "res_scale": 1 / 16, "max_length": 512, "default": True, "matryoshka": True,
     "query_template": "query: {text}", "doc_template": "passage: {text}"},
    {"kind": "reranker", "arch": "llama", "name": "llama-nemotron-rerank-1b-v2", "weights": W / "nvidia--llama-nemotron-rerank-1b-v2",
     "buckets": (128, 512), "res_scale": 1 / 16, "max_length": 512, "pair_template": "question:{query} \n \n passage:{doc}"},
]


def select_models(argv: list[str], models: list[dict] | None = None) -> list[dict]:
    """--only names (unknown names are an error), else --all, else the default models."""
    models = MODELS if models is None else models
    if "--only" in argv:
        names = [a for a in argv[argv.index("--only") + 1:] if not a.startswith("--")]
        unknown = sorted(set(names) - {m["name"] for m in models})
        if unknown or not names:
            raise SystemExit(f"--only: unknown model {unknown or '(none given)'}; known: {[m['name'] for m in models]}")
        return [m for m in models if m["name"] in names]
    if "--all" in argv:
        return list(models)
    return [m for m in models if m.get("default")]


def missing_weights(m: dict) -> list[str]:
    return [f for f in WEIGHT_FILES if not (Path(m["weights"]) / f).is_file()]


def load_manifest(path: Path) -> dict:
    try:
        manifest = json.loads(path.read_text()) if path.exists() else {}
    except (OSError, ValueError) as e:
        print(f"{path} could not be read ({e}); starting a new one (compiled files are kept)", flush=True)
        manifest = {}
    manifest = {k: v for k, v in manifest.items() if k in ("embedders", "rerankers")}  # drop the old one-model format
    for entries in manifest.values():  # older manifests stored absolute weights paths; the next save makes them relative
        for e in entries.values() if isinstance(entries, dict) else ():
            if isinstance(e, dict) and e.get("weights") and Path(e["weights"]).is_absolute():
                e["weights"] = weights_value(e["weights"])
    return manifest


def entry_complete(entry: dict | None, cache: Path) -> bool:
    """True when a manifest entry lists buckets, every .dla file it names exists in the cache folder, and its weights
    folder (under the services folder, the cache's parent) has the files the service opens. Without the weights the
    service cannot open the model, so --check must not call it complete."""
    if not entry or not entry.get("buckets") or not entry.get("weights"):
        return False
    try:
        weights = weights_dir(cache.parent, entry["weights"])
    except ValueError:
        return False
    if not all((weights / f).is_file() for f in RUNTIME_FILES):
        return False
    return all(files and all((cache / f).is_file() for f in files) for files in entry["buckets"].values())


def registered(manifest: dict, m: dict, cache: Path) -> bool:
    return entry_complete(manifest.get(m["kind"] + "s", {}).get(m["name"]), cache)


def save_manifest(path: Path, manifest: dict) -> None:
    """Write to a temporary file in the same folder, then swap it in, so a crash never leaves half a file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(manifest, indent=2))
    os.replace(tmp, path)


def register(manifest: dict, m: dict, files: dict, cache: Path) -> dict:
    entry = {k: (str(v) if isinstance(v, Path) else v) for k, v in m.items() if k not in ("buckets", "kind")}
    entry["weights"] = weights_value(m["weights"])  # relative: moving the services folder must not break the manifest
    entry["buckets"] = files
    if not entry_complete(entry, cache):
        raise RuntimeError(f"{m['name']}: a compiled .dla file or a weights file is missing; not registered")
    manifest.setdefault(m["kind"] + "s", {})[m["name"]] = entry
    return manifest


def compile_model(m: dict) -> dict:
    from npu.build import compile_layer_chunks  # noqa: PLC0415  (TensorRT is needed only from here on)
    if m["arch"] == "xlmr":
        from npu.xlmr import XlmrWeights  # noqa: PLC0415
        from npu.xlmr import build_chunk as xlmr_chunk  # noqa: PLC0415
        w = XlmrWeights(m["weights"])
        make = lambda a, b, T, w=w: xlmr_chunk(w, a, b, T)  # noqa: E731
        prefix = m["name"]
        sizes = (12, 8, 6, 4)
    else:
        from npu.llama_family import LlamaWeights  # noqa: PLC0415
        from npu.llama_family import build_chunk as llama_chunk  # noqa: PLC0415
        w = LlamaWeights(m["weights"])
        s = m["res_scale"]
        make = lambda a, b, T, w=w, s=s: llama_chunk(w, a, b, T, s)  # noqa: E731
        prefix = f"{m['name']}_s{int(round(1 / s))}"
        sizes = (12, 8, 6, 4) if w.D <= 1024 else (4, 2, 1)
    files = {}
    for T in m["buckets"]:
        pairs = compile_layer_chunks(f"{prefix}_T{T}", w.L, lambda a, b, T=T: make(a, b, T), sizes=sizes, with_keys=True)
        files[T] = [f"{k}.dla" for k, _ in pairs]
    return files


def main(argv: list[str]) -> int:
    selected = select_models(argv)
    path = CACHE / "services.json"
    manifest = load_manifest(path)
    if "--check" in argv:
        todo = [m["name"] for m in selected if not registered(manifest, m, CACHE)]
        print("all selected models are compiled and registered" if not todo else f"not compiled or incomplete: {todo}")
        return 1 if todo else 0
    missing = {m["name"]: (m["weights"], missing_weights(m)) for m in selected if missing_weights(m)}
    if missing:
        for name, (where, files) in missing.items():
            print(f"{name}: weights missing ({', '.join(files)}) in {where}", flush=True)
        print("Nothing was compiled. Download those weights (scripts\\Setup-NPU.ps1 downloads the default models; "
              "-AllModels adds the optional ones), or leave the model out with --only.", flush=True)
        return 2
    t0 = time.perf_counter()
    for m in selected:
        files = compile_model(m)
        save_manifest(path, register(manifest, m, files, CACHE))
        print(f"{m['name']}: buckets {list(files)} (registered in {path})", flush=True)
    print(f"compiled {[m['name'] for m in selected]} in {time.perf_counter() - t0:.0f}s; {path} lists "
          f"{sorted(manifest.get('embedders', {}))} + {sorted(manifest.get('rerankers', {}))}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
