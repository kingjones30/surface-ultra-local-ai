"""Minimal safetensors reader (numpy, memory-mapped). Handles F32, F16 and BF16 (returned as float32)."""
from __future__ import annotations

import json
import struct
from pathlib import Path

import numpy as np

_DT = {"F32": np.float32, "F16": np.float16, "BF16": np.uint16, "I64": np.int64, "I32": np.int32}


class SafeTensors:
    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        with open(self.path, "rb") as f:
            n = struct.unpack("<Q", f.read(8))[0]
            self.header = json.loads(f.read(n))
        self.header.pop("__metadata__", None)
        self.base = 8 + n
        self.mm = np.memmap(self.path, dtype=np.uint8, mode="r")

    def close(self) -> None:
        mm = getattr(self, "mm", None)
        if mm is None:
            return
        mapped = getattr(mm, "_mmap", None)
        if mapped is not None:
            mapped.close()
        self.mm = None

    def __enter__(self) -> "SafeTensors":
        return self

    def __exit__(self, *args: object) -> None:
        self.close()

    def __del__(self) -> None:
        try:
            self.close()
        except Exception:
            return

    def keys(self):
        return self.header.keys()

    def get(self, name: str) -> np.ndarray:
        h = self.header[name]
        s, e = h["data_offsets"]
        raw = self.mm[self.base + s: self.base + e].view(_DT[h["dtype"]]).reshape(h["shape"])
        if h["dtype"] == "BF16":  # bf16 -> f32 by placing the 16 bits in the high half
            return (raw.astype(np.uint32) << 16).view(np.float32)
        return np.asarray(raw)

    __getitem__ = get

    def rows(self, name: str, idx) -> np.ndarray:
        """Selected rows of a 2-D tensor as float32, converting only those rows (for large embedding tables)."""
        h = self.header[name]
        s, e = h["data_offsets"]
        raw = self.mm[self.base + s: self.base + e].view(_DT[h["dtype"]]).reshape(h["shape"])[np.asarray(idx)]
        if h["dtype"] == "BF16":
            return (raw.astype(np.uint32) << 16).view(np.float32)
        return raw.astype(np.float32)
