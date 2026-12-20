"""Finds a CUDA runtime DLL (cudart64_*.dll) that this Python process can load.

Windows on Arm64 CUDA installs keep the Arm64 DLLs in <CUDA>\\bin\\arm64 (bin\\ holds only the x64 ones or nothing),
and the toolkit is often installed somewhere other than Program Files with no CUDA_PATH set. The search order is:
  1. CUDA_PATH and every CUDA_PATH_V<major>_<minor> variable: bin\\arm64 first on an Arm64 Python, then bin
  2. each folder on PATH (and its arm64 subfolder)
  3. the usual install places: %ProgramFiles%\\NVIDIA GPU Computing Toolkit\\CUDA\\v13*, %USERPROFILE%\\cuda-13*, C:\\cuda-13*
Each candidate's PE header is checked against this Python's architecture before it is loaded, so an x64 DLL on an
Arm64 Python (which LoadLibrary would refuse with a vague error) is skipped with a reason.
    from npu.cuda_find import find_cudart
    path, tried = find_cudart()
"""
from __future__ import annotations

import glob
import os
import platform
import struct
from pathlib import Path

NAMES = ("cudart64_13.dll", "cudart64_12.dll")
_MACHINE = {0xAA64: "arm64", 0x8664: "x64", 0x14C: "x86"}


def python_arch() -> str:
    m = platform.machine().lower()
    return "arm64" if m in ("arm64", "aarch64") else "x64" if m in ("amd64", "x86_64") else m


def dll_arch(path: str | Path) -> str | None:
    """The machine type in a PE file's header ('arm64', 'x64', 'x86'), or None when it is not a readable PE file."""
    try:
        with open(path, "rb") as f:
            head = f.read(64)
            if len(head) < 64 or head[:2] != b"MZ":
                return None
            f.seek(struct.unpack_from("<I", head, 0x3C)[0])
            pe = f.read(6)
            if pe[:4] != b"PE\0\0":
                return None
            return _MACHINE.get(struct.unpack_from("<H", pe, 4)[0], "unknown")
    except OSError:
        return None


def candidate_dirs(env: dict | None = None, arch: str | None = None) -> list[Path]:
    env = os.environ if env is None else env
    arch = arch or python_arch()
    subdirs = ("bin/arm64", "bin") if arch == "arm64" else ("bin", "bin/x64")
    roots: list[str] = []
    if env.get("CUDA_PATH"):
        roots.append(env["CUDA_PATH"])
    roots += [v for k, v in sorted(env.items(), reverse=True) if k.upper().startswith("CUDA_PATH_V") and v]
    dirs: list[Path] = [Path(r) / s for r in roots for s in subdirs]
    for p in (env.get("PATH") or "").split(os.pathsep):
        if p.strip():
            dirs += [Path(p.strip()) / "arm64", Path(p.strip())] if arch == "arm64" else [Path(p.strip())]
    pf = env.get("ProgramFiles") or env.get("PROGRAMFILES") or r"C:\Program Files"
    home = env.get("USERPROFILE") or str(Path.home())
    for pattern in (os.path.join(pf, "NVIDIA GPU Computing Toolkit", "CUDA", "v1[23]*"),
                    os.path.join(home, "cuda-1[23]*"), r"C:\cuda-1[23]*"):
        for r in sorted(glob.glob(pattern), reverse=True):
            dirs += [Path(r) / s for s in subdirs]
    seen, out = set(), []
    for d in dirs:
        key = os.path.normcase(str(d))
        if key not in seen:
            seen.add(key)
            out.append(d)
    return out


def find_cudart(env: dict | None = None, arch: str | None = None, load=None) -> tuple[str | None, list[str]]:
    """-> (path of the first loadable cudart64_*.dll for this architecture or None, what was tried and why it failed).
    `load` (default ctypes.CDLL) is called on a candidate to prove it loads; tests pass a stub."""
    arch = arch or python_arch()
    if load is None:
        import ctypes  # noqa: PLC0415
        load = ctypes.CDLL
    tried: list[str] = []
    for d in candidate_dirs(env, arch):
        for name in NAMES:
            p = d / name
            if not p.is_file():
                continue
            got = dll_arch(p)
            if got != arch:
                tried.append(f"{p}: {got or 'not a DLL'} build, this Python is {arch}")
                continue
            try:
                load(str(p))
            except OSError as e:
                tried.append(f"{p}: would not load ({e})")
                continue
            return str(p), tried
    return None, tried


def explain_missing(tried: list[str], env: dict | None = None) -> str:
    env = os.environ if env is None else env
    lines = ["cudart64_*.dll (CUDA runtime) not found for this " + python_arch() + " Python."]
    lines += ["  skipped " + t for t in tried]
    lines.append("  CUDA_PATH is " + (env.get("CUDA_PATH") or "not set") + ".")
    lines.append("  Fix: install the CUDA 13 toolkit for Windows on Arm64, or set CUDA_PATH to its folder"
                 " (the one holding bin\\arm64\\cudart64_13.dll), then run this again.")
    return "\n".join(lines)
