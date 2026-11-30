"""Lane L checks that do not load a model or open the NPU."""
from __future__ import annotations

import json
import struct
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "services"))

from audio_check import audio_problem, speech_problem  # noqa: E402
from npu.granite_speech import GraniteSpeechNPU  # noqa: E402
from npu.safetensors_np import SafeTensors  # noqa: E402
from npu.services import NpuServices, _Buckets  # noqa: E402
from npu.supertonic_ve import VectorEstimatorNPU  # noqa: E402


class _Cuda:
    def bind(self) -> None:
        return None


class _Dev:
    def __init__(self) -> None:
        self.cuda = _Cuda()


class _Chain:
    def __init__(self) -> None:
        self.closed = False

    def close(self) -> None:
        self.closed = True


class AudioCheckTests(unittest.TestCase):
    def test_empty_audio_and_bad_rate_are_rejected(self) -> None:
        self.assertEqual(audio_problem(0, 16000), "audio is empty")
        self.assertEqual(audio_problem(16, 0), "sample rate must be at least 1")
        self.assertIsNone(audio_problem(16, 16000))

    def test_speed_and_steps_are_rejected_before_a_model_load(self) -> None:
        self.assertEqual(speech_problem(0, None), "speed must be greater than 0")
        self.assertEqual(speech_problem(-1, None), "speed must be greater than 0")
        self.assertEqual(speech_problem(None, 0), "steps must be a whole number of 1 or more")
        self.assertEqual(speech_problem(None, True), "steps must be a whole number of 1 or more")
        self.assertIsNone(speech_problem(None, None))
        self.assertIsNone(speech_problem(1.0, 8))


class SafeTensorsTests(unittest.TestCase):
    def test_close_releases_the_file(self) -> None:
        header = {"w": {"dtype": "F32", "shape": [2], "data_offsets": [0, 8]}}
        raw = json.dumps(header).encode("utf-8")
        blob = struct.pack("<Q", len(raw)) + raw + struct.pack("<ff", 1.25, 2.5)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "tiny.safetensors"
            path.write_bytes(blob)
            weights = SafeTensors(path)
            self.assertEqual(weights.get("w").tolist(), [1.25, 2.5])
            weights.close()
            path.unlink()
            self.assertFalse(path.exists())


class ConfineTests(unittest.TestCase):
    def test_cache_names_cannot_leave_the_services_folder(self) -> None:
        from npu.dla import confine
        from npu.build import _CACHE_KEY

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cache = root / "cache"
            cache.mkdir()
            kept = cache / "model.dla"
            kept.write_bytes(b"dla")
            self.assertEqual(confine(cache, "model.dla"), kept.resolve())
            with self.assertRaises(ValueError):
                confine(cache, "../secret.dla")
            with self.assertRaises(ValueError):
                confine(root, root.parent / "outside.bin")
        self.assertIsNone(_CACHE_KEY.fullmatch("../secret"))
        self.assertIsNotNone(_CACHE_KEY.fullmatch("bge-reranker-v2-m3_T256_L0-12"))


class BucketTests(unittest.TestCase):
    def test_pinned_bucket_is_not_unloaded(self) -> None:
        buckets = _Buckets(_Dev(), {})
        chain = _Chain()
        buckets.chains[4] = chain
        buckets.last_used[4] = 0
        buckets.pin(4)
        self.assertEqual(buckets.unload_idle(1), [])
        self.assertFalse(chain.closed)
        buckets.unpin(4)
        buckets.last_used[4] = 0
        self.assertEqual(buckets.unload_idle(1), [4])
        self.assertTrue(chain.closed)

    def test_unload_waits_until_the_request_unpins(self) -> None:
        buckets = _Buckets(_Dev(), {})
        chain = _Chain()
        buckets.chains[8] = chain
        buckets.last_used[8] = 0
        started = threading.Event()
        still_open: list[bool] = []

        def request() -> None:
            buckets.pin(8)
            started.set()
            time.sleep(0.2)
            still_open.append(8 in buckets.chains and not chain.closed)
            buckets.unpin(8)
            buckets.last_used[8] = 0

        worker = threading.Thread(target=request)
        worker.start()
        self.assertTrue(started.wait(2))
        self.assertEqual(buckets.unload_idle(0), [])
        worker.join(2)
        self.assertEqual(still_open, [True])
        self.assertEqual(buckets.unload_idle(0), [8])
        self.assertTrue(chain.closed)

    def test_status_can_run_beside_unload(self) -> None:
        model = type("Model", (), {})()
        model.b = _Buckets(_Dev(), {})
        for index in range(10):
            model.b.chains[index] = _Chain()
            model.b.last_used[index] = 0
        service = NpuServices.__new__(NpuServices)
        service.lock = threading.Lock()
        service.embedders = {"embed": model}
        service.rerankers = {}
        service.info = {"embedders": {"embed": {"loaded_buckets": []}}, "rerankers": {}}
        errors: list[BaseException] = []
        stop = threading.Event()

        def reader() -> None:
            while not stop.is_set():
                try:
                    service.status()
                except RuntimeError as exc:
                    errors.append(exc)

        def writer() -> None:
            while not stop.is_set():
                model.b.chains[3] = _Chain()
                model.b.last_used[3] = 0
                model.b.unload_idle(0)

        threads = [threading.Thread(target=reader), threading.Thread(target=writer)]
        for thread in threads:
            thread.start()
        time.sleep(0.25)
        stop.set()
        for thread in threads:
            thread.join(2)
        self.assertEqual(errors, [])


class SpeechBucketTests(unittest.TestCase):
    def test_granite_skips_a_pinned_bucket(self) -> None:
        asr = GraniteSpeechNPU.__new__(GraniteSpeechNPU)
        asr.dev = _Dev()
        asr.loaded = {512: _Chain(), 1024: _Chain()}
        asr.last_used = {512: 0, 1024: 0}
        asr.pins = {1024: 1}
        asr._mu = threading.Lock()
        self.assertEqual(asr.unload_idle(1, keep_smallest=True), [])
        self.assertFalse(asr.loaded[1024].closed)
        asr.pins.pop(1024)
        self.assertEqual(asr.unload_idle(1, keep_smallest=True), [1024])
        self.assertNotIn(1024, asr.loaded)
        self.assertIn(512, asr.loaded)

    def test_vector_estimator_skips_a_pinned_bucket(self) -> None:
        ve = VectorEstimatorNPU.__new__(VectorEstimatorNPU)
        ve.dev = _Dev()
        key = (64, 96)
        ve.mods = {key: (_Chain(), _Chain())}
        ve.last_used = {key: 0}
        ve.pins = {key: 1}
        ve._mu = threading.Lock()
        ve._ctx_id = key
        self.assertEqual(ve.unload_idle(0), [])
        self.assertFalse(ve.mods[key][0].closed)
        ve.pins.pop(key)
        self.assertEqual(ve.unload_idle(0), [key])
        self.assertNotIn(key, ve.mods)


if __name__ == "__main__":
    unittest.main()
