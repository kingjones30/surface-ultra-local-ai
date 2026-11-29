"""Compiles the AI-services models for the NPU (once; cached) and writes <services>/cache/services.json for
npu.services. Weights come from <services>/weights (SURFACE_ULTRA_SERVICESDIR, see npu.dla); compiled loadables
go to <services>/cache. Needs the build environment (TensorRT bindings + onnx). Each bucket is a separate set of
loadables, loaded by the service only when an input of that length (and that model) is first requested:
  bge-reranker-v2-m3 ~0.66 GB, Qwen3-Embedding-0.6B ~1.2 GB, Nemotron-3-Embed-1B ~2.0 GB, Llama-Nemotron-Rerank ~2.1 GB
Templates tell the service how to format inputs for each model ({text}, {instruction}, {query}, {doc}).
    python npu\\build_service_models.py [--only name ...]
"""
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from npu.build import CACHE, compile_layer_chunks  # noqa: E402
from npu.dla import SERVICES_DIR  # noqa: E402
from npu.llama_family import LlamaWeights  # noqa: E402
from npu.llama_family import build_chunk as llama_chunk  # noqa: E402
from npu.xlmr import XlmrWeights  # noqa: E402
from npu.xlmr import build_chunk as xlmr_chunk  # noqa: E402

W = SERVICES_DIR / "weights"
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
only = sys.argv[sys.argv.index("--only") + 1:] if "--only" in sys.argv else None

path = CACHE / "services.json"
manifest = json.loads(path.read_text()) if path.exists() else {}
manifest = {k: v for k, v in manifest.items() if k in ("embedders", "rerankers")}  # drop the old one-model format
t0 = time.perf_counter()
for m in MODELS:
    if only and m["name"] not in only:
        continue
    if m["arch"] == "xlmr":
        w = XlmrWeights(m["weights"])
        make = lambda a, b, T, w=w: xlmr_chunk(w, a, b, T)  # noqa: E731
        prefix = m["name"]
        sizes = (12, 8, 6, 4)
    else:
        w = LlamaWeights(m["weights"])
        s = m["res_scale"]
        make = lambda a, b, T, w=w, s=s: llama_chunk(w, a, b, T, s)  # noqa: E731
        prefix = f"{m['name']}_s{int(round(1 / s))}"
        sizes = (12, 8, 6, 4) if w.D <= 1024 else (4, 2, 1)
    files = {}
    for T in m["buckets"]:
        pairs = compile_layer_chunks(f"{prefix}_T{T}", w.L, lambda a, b, T=T: make(a, b, T), sizes=sizes, with_keys=True)
        files[T] = [f"{k}.dla" for k, _ in pairs]
    entry = {k: (str(v) if isinstance(v, Path) else v) for k, v in m.items() if k not in ("buckets", "kind")}
    entry["buckets"] = files
    manifest.setdefault(m["kind"] + "s", {})[m["name"]] = entry
    print(f"{m['name']}: buckets {list(files)}", flush=True)

path.write_text(json.dumps(manifest, indent=2))
print(f"wrote {path} in {time.perf_counter() - t0:.0f}s")
