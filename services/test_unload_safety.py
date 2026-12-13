"""Unloading models while requests run. A model a request is using is never closed under it; get() never answers None
while another thread unloads; the NPU speech bucket unloader is one thread that follows reloads and keeps no old
model alive; NPU close paths skip pinned buckets and run under the NPU lock; the timed idle sweeper is off unless
asked for. Small stand-ins replace the NPU modules (they live in this file only): nothing here touches a device."""
from __future__ import annotations

import gc
import importlib.util
import os
import sys
import tempfile
import threading
import time
import unittest
import weakref
from pathlib import Path
from unittest import mock

SERVICES = Path(__file__).resolve().parent
ROOT = SERVICES.parent
_DATA = tempfile.TemporaryDirectory()
os.environ.update({"SURFACE_ULTRA_SERVICESDIR": _DATA.name, "AI_SERVICES_NPU": "0", "HF_HUB_OFFLINE": "1"})
os.environ.pop("AI_SERVICES_IDLE_UNLOAD_SECONDS", None)

_spec = importlib.util.spec_from_file_location("services_server_unload", SERVICES / "server.py")
server = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(server)

if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
import npu.granite_speech as granite_speech  # noqa: E402
from npu.supertonic_tts import VocoderNPU  # noqa: E402
from npu.supertonic_ve import VectorEstimatorNPU  # noqa: E402

THREAD_NAME = "npu-speech-idle-unload"


class StubCuda:
    def __init__(self) -> None:
        self.binds = 0

    def bind(self) -> None:
        self.binds += 1

    def sync(self, _stream) -> None:
        pass


class StubDev:
    def __init__(self) -> None:
        self.cuda = StubCuda()


class StubModule:
    """Records whether it was closed, and whether `lock` was held when it was."""

    def __init__(self, lock=None) -> None:
        self.lock, self.closed, self.closed_under_lock = lock, False, None

    def close(self) -> None:
        self.closed = True
        if self.lock is not None:
            self.closed_under_lock = self.lock.locked()


class StubNpu:
    def __init__(self) -> None:
        self.lock, self.dev = threading.Lock(), StubDev()

    def unload_idle(self, _idle) -> dict:
        return {}


class StubBucketOwner:
    """Stands in for a speech model: records unload_idle calls and whether the NPU lock was held."""

    def __init__(self, npu: StubNpu, calls: list) -> None:
        self.npu, self.calls = npu, calls

    def unload_idle(self, idle) -> list:
        self.calls.append((self, idle, self.npu.lock.locked()))
        return [1024]


class LazyTests(unittest.TestCase):
    def test_unload_leaves_a_model_in_use_alone(self) -> None:
        lazy = server.Lazy(StubModule)
        with lazy.use() as model:
            self.assertFalse(lazy.unload())
            self.assertFalse(lazy.unload_idle(0))
            self.assertFalse(model.closed)
            self.assertIs(lazy.get(), model)
            with lazy.use() as again:  # a second request shares it
                self.assertIs(again, model)
            self.assertFalse(lazy.unload())  # the first request still has it
        self.assertTrue(lazy.unload_idle(0))
        self.assertTrue(model.closed)
        self.assertFalse(lazy.loaded)

    def test_use_releases_the_model_when_the_request_fails(self) -> None:
        lazy = server.Lazy(StubModule)
        with self.assertRaises(ValueError):
            with lazy.use():
                raise ValueError("request failed")
        self.assertTrue(lazy.unload())

    def test_close_runs_under_the_close_lock(self) -> None:
        lock = threading.Lock()
        lazy = server.Lazy(lambda: StubModule(lock), close_lock=lambda: lock)
        model = lazy.get()
        self.assertTrue(lazy.unload())
        self.assertTrue(model.closed_under_lock)
        self.assertFalse(lock.locked())

    def test_get_never_answers_none_when_an_unload_lands_between_reads(self) -> None:
        class RacingLazy(server.Lazy):
            """When armed, another thread's unload lands right after the next read that sees the model."""

            @property
            def _obj(self):
                obj = self.__dict__.get("slot")
                if obj is not None and self.__dict__.pop("race", False):
                    self.__dict__["slot"] = None
                return obj

            @_obj.setter
            def _obj(self, value):
                self.__dict__["slot"] = value

        lazy = RacingLazy(StubModule)
        self.assertIsNotNone(lazy.get())
        for _ in range(3):
            lazy.__dict__["race"] = True
            self.assertIsNotNone(lazy.get())

    def test_get_never_answers_none_under_a_racing_unload_thread(self) -> None:
        lazy = server.Lazy(StubModule)
        stop, nones = threading.Event(), []

        def unloader() -> None:
            while not stop.is_set():
                lazy.unload()

        old = sys.getswitchinterval()
        sys.setswitchinterval(1e-6)
        thread = threading.Thread(target=unloader)
        thread.start()
        try:
            deadline = time.monotonic() + 0.5
            while time.monotonic() < deadline:
                if lazy.get() is None:
                    nones.append(1)
        finally:
            stop.set()
            thread.join()
            sys.setswitchinterval(old)
        self.assertEqual(nones, [])


class ServerUnloadTests(unittest.TestCase):
    def setUp(self) -> None:
        self.npu = StubNpu()
        server.NPU._obj = self.npu
        self.release = threading.Event()
        patches = [mock.patch.object(server, "_speech_unload_loop", self.release.wait),
                   mock.patch.object(server, "NPU_IDLE_UNLOAD_SECONDS", 600.0)]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(self._reset)

    def _reset(self) -> None:
        self.release.set()
        thread = server._speech_unloader
        if thread is not None:
            thread.join(5)
        server._speech_unloader = None
        server.NPU._obj = server.ASR_NPU._obj = server.TTS_ST._obj = None

    def test_unload_idle_skips_a_speech_model_in_use_and_closes_it_under_the_npu_lock(self) -> None:
        model = StubModule(self.npu.lock)
        server.ASR_NPU._obj = model
        with server.ASR_NPU.use() as asr:
            self.assertIs(asr, model)
            self.assertNotIn(server.GRANITE_MODEL, server.unload_idle_models(0))
            self.assertFalse(model.closed)
        self.assertIn(server.GRANITE_MODEL, server.unload_idle_models(0))
        self.assertTrue(model.closed)
        self.assertTrue(model.closed_under_lock)
        self.assertFalse(self.npu.lock.locked())

    def test_bucket_unloader_reads_the_current_models(self) -> None:
        calls: list = []
        first = StubBucketOwner(self.npu, calls)
        server.ASR_NPU._obj = first
        self.assertEqual(server.unload_idle_speech_buckets(600), {server.GRANITE_MODEL: [1024]})
        second = StubBucketOwner(self.npu, calls)  # the model was unloaded and loaded again
        server.ASR_NPU._obj = second
        tts = type("Tts", (), {})()
        tts.ve_npu = StubBucketOwner(self.npu, calls)
        server.TTS_ST._obj = tts
        self.assertEqual(server.unload_idle_speech_buckets(600),
                         {server.GRANITE_MODEL: [1024], server.SUPERTONIC_MODEL: [1024]})
        self.assertEqual([c[0] for c in calls], [first, second, tts.ve_npu])
        self.assertTrue(all(c[2] for c in calls))  # each ran under the NPU lock

    def test_reloads_start_one_unloader_and_keep_no_old_model_alive(self) -> None:
        os.makedirs(server.GRANITE_DIR, exist_ok=True)

        class StubGranite:
            def __init__(self, *_args, **_kwargs) -> None:
                self.closed = False

            def close(self) -> None:
                self.closed = True

        with mock.patch.object(granite_speech, "GraniteSpeechNPU", StubGranite):
            refs = []
            for _ in range(3):
                model = server.ASR_NPU.get()
                self.assertIsInstance(model, StubGranite)
                refs.append(weakref.ref(model))
                del model
                self.assertTrue(server.ASR_NPU.unload())
        gc.collect()
        self.assertEqual([r() for r in refs], [None, None, None])
        self.assertEqual(sum(t.name == THREAD_NAME for t in threading.enumerate()), 1)

    def test_timed_idle_unload_is_off_by_default(self) -> None:
        self.assertEqual(server.IDLE_UNLOAD_SECONDS, 0)


class NpuCloseTests(unittest.TestCase):
    def test_granite_close_skips_pinned_buckets_under_its_lock(self) -> None:
        asr = object.__new__(granite_speech.GraniteSpeechNPU)
        asr.dev, asr._mu, asr.last_used = StubDev(), threading.Lock(), {}
        free, busy = StubModule(asr._mu), StubModule(asr._mu)
        asr.loaded, asr.pins = {512: free, 1024: busy}, {1024: 1}
        asr.close()
        self.assertTrue(free.closed)
        self.assertTrue(free.closed_under_lock)
        self.assertFalse(busy.closed)
        self.assertEqual(asr.loaded_keys(), [1024])
        self.assertGreater(asr.dev.cuda.binds, 0)
        asr.unpin(1024)
        asr.close()
        self.assertTrue(busy.closed)
        self.assertEqual(asr.loaded_keys(), [])

    def test_vector_estimator_close_skips_pinned_buckets(self) -> None:
        ve = VectorEstimatorNPU(w=None, dev=StubDev())
        free, busy = (StubModule(ve._mu), StubModule(ve._mu)), (StubModule(), StubModule())
        ve.mods = {(64, 96): free, (128, 160): busy}
        ve.pins = {(128, 160): 1}
        ve._ctx_id = (64, 96, 1, 2)
        ve.close()
        self.assertTrue(all(m.closed and m.closed_under_lock for m in free))
        self.assertFalse(any(m.closed for m in busy))
        self.assertEqual(list(ve.mods), [(128, 160)])
        self.assertIsNone(ve._ctx_id)  # a reloaded module gets its context written again
        self.assertGreater(ve.dev.cuda.binds, 0)

    def test_vocoder_close_binds_the_device_and_frees_every_module(self) -> None:
        voc = VocoderNPU(assets=None, dev=StubDev())
        mods = [StubModule(), StubModule()]
        voc.mods = {64: mods[0], 128: mods[1]}
        voc.close()
        self.assertTrue(all(m.closed for m in mods))
        self.assertEqual(voc.mods, {})
        self.assertGreater(voc.dev.cuda.binds, 0)


if __name__ == "__main__":
    unittest.main()
