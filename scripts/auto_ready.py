"""Keeps several models loaded, as long as this PC really has the room. The rules are in auto_memory.py; this part asks the
router (llama.cpp) to load and unload, one model at a time, and watches the memory. Text of chats never comes through here.
"""
from __future__ import annotations

import collections
import contextlib
import http.client
import json
import re
import threading
import time
import urllib.parse
from pathlib import Path
from typing import Callable

import auto_memory as memory

LOAD_PATIENCE = 600     # seconds for one model to load; the largest recipes take under two minutes
WAIT_PATIENCE = 600     # seconds to wait for a reply that holds the memory
LOOK = 5                # seconds between two looks at the memory
SAMPLE = 30             # seconds between two looks at which models were used


class Gone(Exception):
    """The client went away while it waited."""


class NoRoom(Exception):
    """The model does not fit beside what has to stay. The text is for the user."""


class Ready:
    def __init__(self, router: tuple[str, int], config: Path | None, models: Callable[[], list],
                 room: Callable[[], memory.Room | None] = memory.read_room, pause: float = 0.25):
        self.router, self.config, self.models, self.room, self.pause = router, config, models, room, pause
        self.loading = threading.Lock()     # one load at a time, so that each one counts the memory of the one before
        self.lock = threading.Lock()
        self.used: dict[str, float] = {}
        self.going: collections.Counter[str] = collections.Counter()
        self.leaving: set[str] = set()
        self.departed: collections.Counter[str] = collections.Counter()     # how often each was unloaded here
        self.counts: dict[str, float] = {}
        self.events: collections.deque[dict] = collections.deque(maxlen=20)
        self._keep: tuple[int, memory.Keep] = (-1, memory.Keep())

    # --- What is set, loaded and busy ---

    def keep(self) -> memory.Keep:
        try:
            stamp = self.config.stat().st_mtime_ns if self.config else 0
        except OSError:
            stamp = 0
        if stamp != self._keep[0]:
            self._keep = (stamp, memory.read_keep(self.config) if stamp else memory.Keep())
        return self._keep[1]

    def call(self, method: str, path: str, body: dict | None = None, timeout: float = 30) -> tuple[int, bytes]:
        con = http.client.HTTPConnection(*self.router, timeout=timeout)
        try:
            con.request(method, path, json.dumps(body) if body is not None else None, {"Content-Type": "application/json"} if body is not None else {})
            reply = con.getresponse()
            return reply.status, reply.read()
        finally:
            con.close()

    def _counters(self, model: str) -> tuple[float, bool]:
        """Tokens the model has handled, and whether it is at work now. Requests that did not come through here count too."""
        try:
            status, body = self.call("GET", "/metrics?model=" + urllib.parse.quote(model, safe=""), timeout=5)
        except (OSError, http.client.HTTPException):
            return -1, True     # no answer: it may well be busy, so it is left alone
        if status != 200:
            return -1, status not in (404, 501)     # a router without counters cannot tell; any other error: it may be busy
        rows = dict(re.findall(rb"^llamacpp:(\w+) ([0-9.eE+-]+)$", body, re.M))
        number = lambda key: float(rows.get(key, 0))  # noqa: E731
        return number(b"prompt_tokens_total") + number(b"tokens_predicted_total"), number(b"requests_processing") + number(b"requests_deferred") > 0

    def held(self, models: list | None = None) -> list[memory.Held]:
        rows = []
        for model in models if models is not None else self.models():
            if not model.live:
                continue
            tokens, working = self._counters(model.id)
            with self.lock:
                if tokens >= 0 and self.counts.get(model.id) not in (None, tokens):
                    self.used[model.id] = time.time()
                if tokens >= 0:
                    self.counts[model.id] = tokens
                rows.append(memory.Held(model.id, model.needs, self.used.get(model.id, 0.0),
                                        working or self.going[model.id] > 0, model.pinned))
        return rows

    @contextlib.contextmanager
    def using(self, model: str):
        """From the moment a request wants a model until its reply is done, nothing here unloads that model. Put around
        prepare() too: otherwise the model could go between being ready and answering."""
        with self.lock:
            self.going[model] += 1
            self.used[model] = time.time()
        try:
            yield
        finally:
            with self.lock:
                self.going[model] -= 1
                self.used[model] = time.time()

    def say(self, what: str, model: str, why: str) -> None:
        with self.lock:
            self.events.appendleft({"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "what": what, "model": model, "why": why})

    # --- Making room and loading ---

    def without_room(self, models: list) -> dict[str, float]:
        """Models that would not fit now, whatever is unloaded, with the GB that are missing. Empty when nothing is limited."""
        keep, room = self.keep(), None
        if keep.mode != "auto" or all(m.live for m in models) or (room := self.room()) is None:
            return {}
        held, leave = self.held(models), memory.leave_of(keep, room)
        plans = {m.id: memory.plan(m.needs, held, room, leave, keep.most) for m in models if not m.live}
        return {name: plan.short for name, plan in plans.items() if not plan.ok}

    def prepare(self, name: str, gone: Callable[[], bool] = lambda: False, spare: bool = False) -> bool:
        """Make room for a model and load it; call it inside using(). True: it is loaded, or this is not ours to decide. False: it did not load.
        With spare, nothing is unloaded for it (loading ahead must not cost the user a model that is there)."""
        if self.keep().mode != "auto":
            return True
        end = time.monotonic() + WAIT_PATIENCE
        # Look first, and again while waiting for the lock: another request may have loaded the model, and the one that
        # holds the lock now may be waiting for this very request to be answered.
        while not self._there(name):
            if self.loading.acquire(timeout=self.pause):
                break
            if gone():
                raise Gone
        else:
            return True
        try:
            while True:
                models = self.models()
                target = next((m for m in models if m.id == name), None)
                if target is None or (target.live and target.settled):
                    return True
                if target.live:
                    return self._wait_loaded(name, gone)
                room = self.room()
                if room is None:
                    return True     # cannot be measured here: the router's own limit has to do
                keep = self.keep()
                leave = memory.leave_of(keep, room)
                plan = memory.plan(target.needs, self.held(models), room, leave, keep.most)
                if not plan.ok:
                    raise NoRoom(f"{name} needs about {target.needs:g} GB, and {plan.short:g} GB of memory are missing. "
                                 "Close other programs, or pick a smaller model.")
                if spare and (plan.unload or plan.wait):
                    return False
                gone_all = all([self.unload(old, f"room for {name}" if plan.why == "memory" else f"{name} takes its place") for old in plan.unload])
                if plan.wait or not gone_all:
                    if gone():
                        raise Gone
                    if time.monotonic() > end:
                        raise NoRoom(f"{name} has to wait for a reply of another model, and that took too long. Try again.")
                    time.sleep(self.pause)
                    continue
                if not plan.unload:
                    self.say("loaded", name, "loaded ahead" if spare else "asked for")
                    self.call("POST", "/models/load", {"model": name}, 60)
                    return self._wait_loaded(name, gone)
        finally:
            self.loading.release()

    def _there(self, name: str) -> bool:
        with self.lock:
            before = self.departed[name]
        found = next((m for m in self.models() if m.id == name), None)
        with self.lock:     # a model that left while the list was read is still in that list
            return bool(found and found.live and found.settled and name not in self.leaving and self.departed[name] == before)

    def _wait_loaded(self, name: str, gone: Callable[[], bool]) -> bool:
        end, started = time.monotonic() + LOAD_PATIENCE, time.monotonic()
        while time.monotonic() < end:
            state = next((m for m in self.models() if m.id == name), None)
            if state is None or (state.live and state.settled):
                return True
            if not state.live and time.monotonic() - started > 2:   # a moment for the router to list it as loading
                return False
            if gone():
                raise Gone      # it goes on loading; the next request finds it
            time.sleep(self.pause)
        return False

    def unload(self, name: str, why: str) -> bool:
        """False: a request took the model in the meantime, so it stays."""
        with self.lock:
            if self.going[name] > 0:
                return False
            self.leaving.add(name)
        try:
            self.say("unloaded", name, why)
            self.call("POST", "/models/unload", {"model": name}, 60)
            end = time.monotonic() + 60
            while time.monotonic() < end and any(m.id == name and m.live for m in self.models()):
                time.sleep(self.pause)
            return True
        finally:
            with self.lock:
                self.leaving.discard(name)
                self.departed[name] += 1
                self.counts.pop(name, None)

    # --- In the background ---

    def look(self) -> None:
        """One look at the memory: when another program needs it, the model unused for longest goes."""
        keep = self.keep()
        room = self.room() if keep.mode != "one" else None
        if room is None or room.left >= memory.leave_of(keep, room) / 2 or not self.loading.acquire(blocking=False):
            return
        try:
            name = memory.relief(self.held(), room, memory.leave_of(keep, room))
            if name:
                self.unload(name, f"memory got short: {room.left:.1f} GB were free")
        finally:
            self.loading.release()

    def ahead(self, wanted: list[str]) -> None:
        """Load the models that are likely to be asked for, while they fit without unloading any."""
        keep = self.keep()
        if keep.mode != "auto" or not keep.preload:
            return
        for name in wanted[:keep.most]:
            try:
                self.prepare(name, spare=True)
            except (NoRoom, Gone, OSError, http.client.HTTPException, ValueError):
                continue

    def watch(self, wanted: Callable[[], list[str]]) -> None:
        looked = 0.0
        begun = False
        while True:
            try:
                if not begun and self.keep().mode == "auto":
                    self.models()       # raises until the router answers
                    begun = True
                    self.ahead(wanted())
                begun = begun and self.keep().mode == "auto"
                self.look()
                if self.keep().mode != "one" and time.monotonic() - looked > SAMPLE:
                    looked = time.monotonic()
                    self.held()
            except (OSError, http.client.HTTPException, ValueError):
                pass    # the router is not there yet, or stopped
            time.sleep(LOOK)

    def state(self) -> dict:
        """For the app: what is loaded, what is free, what happened. Names and numbers only."""
        keep, room = self.keep(), self.room()
        now = time.time()
        with self.lock:
            events = list(self.events)
        return {
            "mode": keep.mode, "most": keep.most, "preload": keep.preload,
            "leaveGB": memory.leave_of(keep, room) if room else keep.leave,
            "advisedGB": memory.advised_leave(room.ram_total) if room else None,
            "freeGB": round(room.left, 1) if room else None,
            "low": bool(room and room.left < memory.leave_of(keep, room)),
            "models": [{"id": h.id, "gb": h.gb, "busy": h.busy, "pinned": h.pinned,
                        "idleSeconds": round(now - h.used) if h.used else None} for h in self.held()],
            "events": events,
        }
