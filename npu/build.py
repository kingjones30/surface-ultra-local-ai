"""Compiling with an on-disk cache: a loadable is reused while the ONNX graph, TensorRT version and driver are unchanged."""
from __future__ import annotations

import hashlib
import json
import os
import re
import time
from pathlib import Path
from typing import Callable

_CACHE_KEY = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._+-]{0,120}$")

from .dla import LAB, DlaBuildError, compile_loadable, confine, tensorrt

CACHE = LAB / "cache"


def _driver_version() -> str:
    try:
        import shutil  # noqa: PLC0415
        import subprocess  # noqa: PLC0415
        exe = shutil.which("nvidia-smi") or r"C:\Windows\System32\nvidia-smi.exe"
        out = subprocess.run([exe, "--query-gpu=driver_version", "--format=csv,noheader"],
                             capture_output=True, text=True, timeout=10).stdout.strip().splitlines()
        return out[0] if out else "unknown"
    except Exception:  # noqa: BLE001
        return "unknown"


def _replace_bytes(path, data: bytes) -> None:
    tmp = path.with_name(f"{path.name}.tmp-{os.getpid()}")
    try:
        tmp.write_bytes(data)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def compile_cached(key: str, make_onnx: Callable[[], bytes], log=print) -> bytes:
    """`key` names the artefact (e.g. 'bge-reranker-v2-m3_T256_L0-12'); the ONNX bytes' hash guards against stale files."""
    if not _CACHE_KEY.fullmatch(key):
        raise ValueError("cache key is not a file name")
    CACHE.mkdir(parents=True, exist_ok=True)
    onnx_bytes = make_onnx()
    tag = hashlib.sha256(onnx_bytes).hexdigest()[:16] + "_trt" + tensorrt().__version__ + "_drv" + _driver_version()
    blob, meta = CACHE / f"{key}.dla", CACHE / f"{key}.json"
    if blob.exists() and meta.exists() and json.loads(meta.read_text()).get("tag") == tag:
        return blob.read_bytes()
    t0 = time.perf_counter()
    loadable = compile_loadable(onnx_bytes)
    # Temp file and replace: another process (a second services start, a build script) reading the cache never sees a
    # half-written loadable, and a crash mid-write leaves the old file or none.
    _replace_bytes(blob, loadable)
    _replace_bytes(meta, json.dumps({"tag": tag, "compile_s": round(time.perf_counter() - t0, 1), "bytes": len(loadable)}).encode())
    log(f"  compiled {key} in {time.perf_counter() - t0:.1f}s ({len(loadable) / 1e6:.0f} MB)")
    return loadable


def load_or_compile(key: str, make_onnx: Callable[[], bytes], log=print) -> bytes:
    """Run time without the build tools (onnx, TensorRT): use CACHE/<key>.dla as built by the build scripts. With the
    build tools installed this is compile_cached (rebuilds when the graph, TensorRT or driver changed)."""
    try:
        import onnx  # noqa: F401, PLC0415
        tensorrt()
    except Exception:  # noqa: BLE001
        blob = confine(CACHE, f"{key}.dla")
        if not blob.exists():
            raise DlaBuildError(f"{blob} is missing; build it with .\\scripts\\Setup-NPU.ps1 (npu\\build_service_models.py)") from None
        return blob.read_bytes()
    return compile_cached(key, make_onnx, log)


def compile_layer_chunks(key_prefix: str, n_layers: int, make_chunk: Callable[[int, int], bytes],
                         sizes=(12, 8, 6, 4), log=print, with_keys: bool = False) -> list:
    """Splits n_layers into equal chunks, trying the biggest chunk size that the DLA compiler accepts.
    Returns the loadables, or (cache key, loadable) pairs with with_keys=True (files are CACHE/<key>.dla)."""
    last_err = None
    for size in sizes:
        if size > n_layers:
            continue
        bounds = [(a, min(a + size, n_layers)) for a in range(0, n_layers, size)]
        try:
            out = [(f"{key_prefix}_L{a}-{b}", compile_cached(f"{key_prefix}_L{a}-{b}", lambda a=a, b=b: make_chunk(a, b), log))
                   for a, b in bounds]
            return out if with_keys else [blob for _, blob in out]
        except DlaBuildError as e:
            last_err = e
            log(f"  {size} layers per loadable failed ({str(e)[:160]}); trying smaller chunks")
    raise DlaBuildError(f"no chunk size worked: {last_err}")
