"""How many models may stay loaded at once, and which one goes when memory gets short.

A loaded model that nobody uses does no work and slows nothing down, but it keeps its memory. So models stay loaded for as
long as Windows really has the room, and the one unused for longest goes first. A model that is answering never goes.

Three readings count, because each of them can run out on its own (docs/model-swapping.md explains them):
  - graphics memory and Windows memory together: on these PCs both are the same chips,
  - Windows' commit limit: graphics memory is charged to it in full, and when it is used up every program fails.
The engine's own check (--models-memory-margin) sees neither the other programs nor the draft model and the image part.

Rules only, and the readings they need. auto_model.py talks to the router. Python's standard library only.
"""
from __future__ import annotations

import ctypes
import dataclasses
import json
import sys
from pathlib import Path

MODES = ("one", "auto", "pick")
MOST = (2, 8)               # how many models "auto" may keep: the least and the most a user can set
LEAST_FREE = 4.0            # GB that always stay free, whatever the settings say
LAST_FREE = 2.0             # GB that even a model on its own never takes
EXTRA = 1.5                 # GB a model takes from Windows beyond its measured need (engine, driver)


# --- Readings --------------------------------------------------------------------------------------------------------

@dataclasses.dataclass(frozen=True)
class Room:
    """What is free right now, in GB. gpu is None when no NVIDIA driver answers."""
    ram: float
    ram_total: float
    commit: float
    commit_total: float
    gpu: float | None = None
    gpu_total: float | None = None

    @property
    def chips(self) -> float:
        return self.ram + (self.gpu or 0)

    @property
    def left(self) -> float:
        """The reading that runs out first."""
        return min(self.chips, self.commit)


class _Status(ctypes.Structure):
    _fields_ = [("size", ctypes.c_uint32), ("load", ctypes.c_uint32)] + [
        (name, ctypes.c_uint64) for name in ("ram_total", "ram", "commit_total", "commit", "v_total", "v_free", "extra")]


class _Gpu(ctypes.Structure):
    _fields_ = [(name, ctypes.c_uint64) for name in ("total", "free", "used")]


_nvml = None


def _gpu_memory() -> tuple[float, float] | None:
    """Free and total memory of the first NVIDIA GPU, from the driver's own library in System32."""
    global _nvml
    try:
        if _nvml is None:
            library = ctypes.WinDLL("nvml.dll", winmode=0x800)  # System32 only
            handle = ctypes.c_void_p()
            if library.nvmlInit_v2() or library.nvmlDeviceGetHandleByIndex_v2(0, ctypes.byref(handle)):
                raise OSError
            _nvml = (library, handle)
        info = _Gpu()
        if _nvml[0].nvmlDeviceGetMemoryInfo(_nvml[1], ctypes.byref(info)) or not info.total:
            return None
        return info.free / 1e9, info.total / 1e9
    except (OSError, AttributeError):
        _nvml = None
        return None


def read_room() -> Room | None:
    if sys.platform != "win32":
        return None
    status = _Status()
    status.size = ctypes.sizeof(_Status)
    if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
        return None
    gpu = _gpu_memory()
    return Room(status.ram / 1e9, status.ram_total / 1e9, status.commit / 1e9, status.commit_total / 1e9, *(gpu or (None, None)))


# --- Settings --------------------------------------------------------------------------------------------------------

@dataclasses.dataclass(frozen=True)
class Keep:
    """config/ready-models.json. Missing or broken means one model at a time, as it always was."""
    mode: str = "one"
    most: int = 3
    leave: float | None = None   # GB to leave free for Windows and other programs; None: what suits this PC
    preload: bool = True


def advised_leave(ram_total: float) -> float:
    """What Windows and a user's programs need beside the models: a sixth of the memory, 6 to 12 GB."""
    return round(min(max(ram_total / 6, 6.0), 12.0), 1)


def read_keep(path: Path | None) -> Keep:
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig")) if path else None
    except (OSError, ValueError):
        data = None
    if not isinstance(data, dict) or data.get("mode") not in MODES:
        return Keep()
    most, leave = data.get("most"), data.get("leaveGB")
    good = lambda n: isinstance(n, (int, float)) and not isinstance(n, bool)  # noqa: E731
    return Keep(data["mode"], min(max(int(most), MOST[0]), MOST[1]) if good(most) else Keep.most,
                min(max(float(leave), LEAST_FREE), 512.0) if good(leave) else None, data.get("preload") is not False)


def leave_of(keep: Keep, room: Room) -> float:
    return max(LEAST_FREE, keep.leave if keep.leave is not None else advised_leave(room.ram_total))


# --- What a model needs ----------------------------------------------------------------------------------------------

def need_at(recipe: dict | None, context: int, file_gb: float) -> float:
    """GB a model takes at this context: a straight line between the catalog's measured points, as Get-RecipeMemoryAt in
    common.ps1 does it. A model nobody measured counts with its file and room for the rest, rounded up."""
    points = []
    for key, value in ((recipe or {}).get("fitGB") or {}).items():
        if str(key).isdigit() and isinstance(value, (int, float)) and value > 0:
            points.append((int(key), float(value)))
    points.sort()
    if len(points) >= 2:
        at = next((i for i in range(len(points) - 1) if context <= points[i + 1][0]), len(points) - 2)
        (c0, g0), (c1, g1) = points[at], points[at + 1]
        return round(max(g0 + (g1 - g0) / (c1 - c0) * (context - c0), 0.5), 1)
    known = (recipe or {}).get("memoryGB")
    if isinstance(known, (int, float)) and known > 0:
        return round(max(float(known), points[0][1] if points else 0), 1)
    return round(file_gb * 1.15 + 3, 1)


# --- The decision ----------------------------------------------------------------------------------------------------

@dataclasses.dataclass(frozen=True)
class Held:
    """A loaded model."""
    id: str
    gb: float
    used: float = 0.0       # when it last answered; larger is later
    busy: bool = False
    pinned: bool = False    # "always on"


@dataclasses.dataclass(frozen=True)
class Plan:
    """What has to go before a model loads. ok False: it would not fit even then."""
    ok: bool
    unload: tuple[str, ...] = ()
    wait: bool = False      # something that would have to go is still answering
    short: float = 0.0      # GB missing when ok is False
    why: str = ""


def plan(need: float, held: list[Held], room: Room, leave: float, most: int) -> Plan:
    """Which models to unload so that one that needs `need` GB can load and `leave` GB stay free."""
    def missing(freed: float) -> float:
        return max(need + leave - room.chips - freed, need + EXTRA + leave - room.commit - freed)

    order = sorted((h for h in held if not h.pinned), key=lambda h: (h.used, h.id))
    count, freed, out, wait = len(held), 0.0, [], False
    short_at_start = missing(0.0)
    for model in [h for h in order if not h.busy] + [h for h in order if h.busy]:
        if count < most and missing(freed) <= 0:
            break
        if model.busy:
            wait = True
            break
        out.append(model.id)
        freed += model.gb
        count -= 1
    if wait:
        return Plan(True, tuple(out), True, why="waits for a reply to finish")
    if missing(freed) > 0:
        # Nothing else can go. One model on its own is what this PC could always do, so it may use the reserve, but not
        # the last of the memory: then Windows would have to refuse memory to every other program.
        alone = max(need + LAST_FREE - room.chips - freed, need + EXTRA + LAST_FREE - room.commit - freed)
        if count == 0 and alone <= 0:
            return Plan(True, tuple(out), why="needs nearly all of the memory")
        return Plan(False, tuple(out), short=round(max(alone if count == 0 else missing(freed), 0.1), 1))
    if not out:
        return Plan(True)
    return Plan(True, tuple(out), why="memory" if short_at_start > 0 else "number of models")


def relief(held: list[Held], room: Room, leave: float) -> str | None:
    """Another program took memory: which model should go now, or None. The last model always stays."""
    if room.left >= leave / 2 or len(held) < 2:
        return None
    idle = [h for h in held if not h.busy]
    pool = [h for h in idle if not h.pinned] or idle
    return min(pool, key=lambda h: (h.used, h.id)).id if pool else None
