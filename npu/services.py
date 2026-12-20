"""NPU back ends for the AI services: embedding and re-ranking models compiled ahead of time by
npu/build_service_models.py and listed in <services>/cache/services.json (services folder: SURFACE_ULTRA_SERVICESDIR,
default %USERPROFILE%\\models\\surface-ultra\\services). Run time needs only numpy, tokenizers, the display
driver and cudla.dll. Length buckets load on first use; one NPU, so calls are serialised with a lock. Inputs longer
than a model's largest bucket return None (the service then uses its CPU fallback model, if that model has one).
"""
from __future__ import annotations

import json
import math
import os
import threading
import time
from pathlib import Path

import numpy as np

from .dla import LAB, DlaChain, DlaDevice, confine, keep_awake, weights_dir

MANIFEST = LAB / "cache" / "services.json"


class _Buckets:
    def __init__(self, dev: DlaDevice, files: dict) -> None:
        self.dev, self.files, self.chains = dev, {int(t): f for t, f in files.items()}, {}
        self.sizes = sorted(self.files)
        self.last_used: dict[int, float] = {}
        self.pins: dict[int, int] = {}
        self._mu = threading.Lock()

    def pick(self, n: int) -> int | None:
        return next((t for t in self.sizes if t >= n), None)

    def pin(self, T: int) -> None:
        """A request has this bucket checked out. Idle unload will not close it."""
        with self._mu:
            self.pins[T] = self.pins.get(T, 0) + 1

    def unpin(self, T: int) -> None:
        with self._mu:
            left = self.pins.get(T, 0) - 1
            if left <= 0:
                self.pins.pop(T, None)
            else:
                self.pins[T] = left
            self.last_used[T] = time.monotonic()

    def loaded_keys(self) -> list[int]:
        with self._mu:
            return sorted(self.chains)

    def chain(self, T: int) -> DlaChain:
        """Loads the bucket outside _mu: status() reads loaded_keys() under _mu and must not wait the minutes a load
        can take. Callers hold the NPU lock, so no other thread loads or frees a bucket meanwhile."""
        with self._mu:
            chain = self.chains.get(T)
            if chain is not None:
                self.last_used[T] = time.monotonic()
                return chain
        blobs = [confine(LAB / "cache", f).read_bytes() for f in self.files[T]]
        chain = DlaChain(self.dev, blobs, chain_input="x", shared=("mask",))
        with self._mu:
            self.chains[T] = chain
            self.last_used[T] = time.monotonic()
        return chain

    def unload_all(self) -> list[int]:
        """Frees every loaded bucket that no request has pinned. Buckets reload on next use."""
        with self._mu:
            freed = []
            for T in sorted(self.chains):
                if self.pins.get(T, 0) > 0:
                    continue
                self.dev.cuda.bind()
                self.chains.pop(T).close()
                freed.append(T)
            return freed

    def unload_idle(self, max_idle_s: float, keep_smallest: bool = False) -> list[int]:
        """Frees buckets unused for max_idle_s. A pinned bucket stays, even if its checkout was long ago."""
        with self._mu:
            freed = []
            loaded = sorted(self.chains)
            for T in loaded[1:] if keep_smallest else loaded:
                if self.pins.get(T, 0) > 0:
                    continue
                if time.monotonic() - self.last_used.get(T, 0) > max_idle_s:
                    self.dev.cuda.bind()
                    self.chains.pop(T).close()
                    freed.append(T)
            return freed


class _LlamaCore:
    """Shared by Llama-family embedders and re-rankers: CPU embedding lookup -> NPU layers -> CPU final norm + pooling."""

    def __init__(self, entry: dict, dev: DlaDevice, lock: threading.Lock) -> None:
        from tokenizers import Tokenizer  # noqa: PLC0415
        from .llama_family import MASK_NEG, LlamaWeights, _rms  # noqa: PLC0415
        self.entry, self.lock, self._rms, self.neg = entry, lock, _rms, MASK_NEG
        weights = weights_dir(LAB, entry["weights"])
        self.w = LlamaWeights(weights)
        self.res_scale = entry["res_scale"]
        self.pooling = entry.get("pooling") or ("last" if self.w.causal else "mean")
        self.b = _Buckets(dev, entry["buckets"])
        self.tok = Tokenizer.from_file(str(weights / "tokenizer.json"))
        self.tok.enable_truncation(max_length=entry.get("max_length", self.b.sizes[-1]))
        self.norm = self.w.t("norm.weight")
        self.max_tokens = self.b.sizes[-1]
        self._masks = {}

    def _mask(self, n: int, T: int) -> np.ndarray:
        key = (T, None if self.w.causal else n)
        if key not in self._masks:
            m = np.zeros((1, self.w.H, T, T), np.float16)
            if self.w.causal:  # right padding is never attended to by real tokens
                iu = np.triu_indices(T, 1)
                m[..., iu[0], iu[1]] = self.neg
            else:
                m[..., n:] = self.neg
            if len(self._masks) > 64:
                self._masks.clear()
            self._masks[key] = m
        return self._masks[key]

    def pooled(self, ids: list[int]) -> np.ndarray | None:
        n = len(ids)
        T = self.b.pick(n)
        if T is None:
            return None
        x = np.zeros((T, self.w.D), np.float32)
        x[:n] = self.w.st.rows(self.w.table, ids) * self.res_scale
        with self.lock, keep_awake():  # covers loading a bucket too: in Modern Standby that takes minutes
            chain = self.b.chain(T)
            self.b.pin(T)
            try:
                chain.write("x", x.T.reshape(1, self.w.D, 1, T))
                chain.write("mask", self._mask(n, T))
                y = chain.run()
            finally:
                self.b.unpin(T)
        h = self._rms(y.astype(np.float32).reshape(self.w.D, T).T[:n], self.norm, self.w.eps * self.res_scale ** 2)
        return h[-1] if self.pooling == "last" else h.mean(0)


class NpuEmbedder(_LlamaCore):
    def format(self, texts: list[str], input_type: str, instruction: str) -> list[str]:
        tpl = self.entry.get("query_template" if input_type == "query" else "doc_template") or "{text}"
        return [tpl.format(text=t, instruction=instruction) for t in texts]

    def embed(self, texts: list[str]) -> list[np.ndarray | None]:
        out = []
        for e in self.tok.encode_batch(texts):
            v = self.pooled(e.ids)
            out.append(None if v is None else v / np.linalg.norm(v))
        return out


class NpuLlamaReranker(_LlamaCore):
    """Llama-Nemotron re-ranker: one prompt per pair, mean pooling, linear score head (raw logit)."""

    def __init__(self, entry: dict, dev: DlaDevice, lock: threading.Lock) -> None:
        super().__init__(entry, dev, lock)
        self.W = self.w.st[self.w.head].astype(np.float32)
        bias = self.w.head.replace(".weight", ".bias")
        self.bias = self.w.st[bias].astype(np.float32) if bias in self.w.st.header else 0.0

    def scores(self, query: str, docs: list[str]) -> list[float | None]:
        tpl = self.entry["pair_template"]
        out = []
        for e in self.tok.encode_batch([tpl.format(query=query, doc=d) for d in docs]):
            v = self.pooled(e.ids)
            out.append(None if v is None else 1.0 / (1.0 + math.exp(-float((self.W @ v + self.bias).ravel()[0]))))
        return out


class NpuXlmrReranker:
    """bge-reranker-v2-m3 (XLM-RoBERTa cross-encoder): tokenizer pair encoding, <s>-token classifier head."""

    def __init__(self, entry: dict, dev: DlaDevice, lock: threading.Lock) -> None:
        from tokenizers import Tokenizer  # noqa: PLC0415
        from .xlmr import CpuParts, XlmrWeights, additive_mask  # noqa: PLC0415
        self.entry, self.lock = entry, lock
        weights = weights_dir(LAB, entry["weights"])
        self.w = XlmrWeights(weights)
        self.cpu, self.additive_mask = CpuParts(self.w), additive_mask
        self.b = _Buckets(dev, entry["buckets"])
        self.tok = Tokenizer.from_file(str(weights / "tokenizer.json"))
        self.tok.enable_truncation(max_length=entry.get("max_length", 1024))
        self.max_tokens = self.b.sizes[-1]

    def logit(self, ids: list[int]) -> float | None:
        n = len(ids)
        T = self.b.pick(n)
        if T is None:
            return None
        padded = np.full(T, self.w.pad, np.int64)
        padded[:n] = ids
        x = self.cpu.embed(padded).T.reshape(1, self.w.D, 1, T)
        with self.lock, keep_awake():
            chain = self.b.chain(T)
            self.b.pin(T)
            try:
                chain.write("x", x)
                chain.write("mask", self.additive_mask(n, T, self.w.H))
                y = chain.run()
            finally:
                self.b.unpin(T)
        return self.cpu.head(y.astype(np.float32).reshape(self.w.D, T)[:, 0])

    def scores(self, query: str, docs: list[str]) -> list[float | None]:
        out = []
        for e in self.tok.encode_batch([(query, d) for d in docs]):
            z = self.logit(e.ids)
            out.append(None if z is None else 1.0 / (1.0 + math.exp(-z)))
        return out


class NpuServices:
    """Opens the NPU once and creates every model in the manifest (weights memory-mapped, buckets loaded lazily)."""

    def __init__(self, manifest: Path = MANIFEST) -> None:
        cfg = json.loads(Path(manifest).read_text())
        self.dev, self.lock = DlaDevice(), threading.Lock()
        try:
            self.embedders = {n: NpuEmbedder(e, self.dev, self.lock) for n, e in cfg.get("embedders", {}).items()}
            self.rerankers = {n: (NpuXlmrReranker if e["arch"] == "xlmr" else NpuLlamaReranker)(e, self.dev, self.lock)
                              for n, e in cfg.get("rerankers", {}).items()}
        except BaseException:
            self.dev.close()  # nothing else holds the device: without this every failed open leaked one
            raise
        pick = lambda d: next((n for n, m in d.items() if m.entry.get("default")), next(iter(d), None))  # noqa: E731
        self.default_embedder, self.default_reranker = pick(self.embedders), pick(self.rerankers)
        self.info = {kind: {n: {"buckets": m.b.sizes, "default": n == dflt, "cpu_fallback": bool(m.entry.get("cpu_fallback")),
                                "max_tokens": m.entry.get("max_length"), "loaded_buckets": sorted(m.b.chains),
                                **({"dimensions": m.w.D, "matryoshka": bool(m.entry.get("matryoshka"))} if kind == "embedders" else {})}
                            for n, m in models.items()}
                     for kind, models, dflt in (("embedders", self.embedders, self.default_embedder),
                                                ("rerankers", self.rerankers, self.default_reranker))}
        # Buckets are big (about 2 GB each for the NVIDIA models): free them after NPU_IDLE_UNLOAD_SECONDS without use
        # (default 600; 0 keeps everything loaded). Default models keep their smallest loaded bucket warm, so short
        # queries never pay a reload; their larger buckets and every bucket of a non-default model can be freed.
        self.idle_s = float(os.environ.get("NPU_IDLE_UNLOAD_SECONDS", "600"))
        if self.idle_s > 0:
            threading.Thread(target=self._unloader, daemon=True, name="npu-idle-unload").start()

    def _unloader(self) -> None:
        models = [(m, n == self.default_embedder) for n, m in self.embedders.items()] + \
                 [(m, n == self.default_reranker) for n, m in self.rerankers.items()]
        while True:
            time.sleep(min(60.0, max(5.0, self.idle_s / 4)))
            for m, is_default in models:
                if len(m.b.chains) > (1 if is_default else 0):
                    with self.lock:
                        freed = m.b.unload_idle(self.idle_s, keep_smallest=is_default)
                    if freed:
                        print(f"NPU: unloaded idle {Path(m.entry['weights']).name} buckets {freed}", flush=True)

    def unload_idle(self, max_idle_s: float) -> dict[str, list[int]]:
        """Frees buckets idle for max_idle_s (0 frees every unpinned bucket). Returns freed buckets per model."""
        out: dict[str, list[int]] = {}
        with self.lock:
            for models in (self.embedders, self.rerankers):
                for name, m in models.items():
                    freed = m.b.unload_idle(max_idle_s) if max_idle_s > 0 else m.b.unload_all()
                    if freed:
                        out[name] = freed
        return out

    def status(self) -> dict:
        """Copies bucket keys under each model's _mu (iterating the live dict races the idle-unload thread). Not
        under the NPU lock: /health and /v1/models would then wait for a whole transcription or bucket load, and the
        app's few-second health check would call the services unreachable. self.info never changes after __init__."""
        snapshot: dict = {}
        for kind, models in (("embedders", self.embedders), ("rerankers", self.rerankers)):
            snapshot[kind] = {}
            for n, m in models.items():
                info = dict(self.info[kind][n])
                info["loaded_buckets"] = m.b.loaded_keys()
                snapshot[kind][n] = info
        return snapshot
