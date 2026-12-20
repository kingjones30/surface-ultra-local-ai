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
from unittest import mock

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "services"))

from audio_check import audio_problem, speech_problem  # noqa: E402
from npu.granite_speech import GraniteSpeechNPU, _Bucket  # noqa: E402
from npu.safetensors_np import SafeTensors  # noqa: E402
from npu.services import NpuServices, _Buckets  # noqa: E402
from npu.supertonic_tts import SupertonicTTS, VocoderNPU  # noqa: E402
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


def _in_thread(fn, timeout: float = 2.0):
    """Runs fn on another thread; (True, result) when it finished within timeout, (False, None) when it is blocked."""
    out: list = []
    t = threading.Thread(target=lambda: out.append(fn()), daemon=True)
    t.start()
    t.join(timeout)
    return (True, out[0]) if out else (False, None)


class SupertonicVocoderFallbackTests(unittest.TestCase):
    def test_a_chunk_longer_than_the_largest_bucket_uses_onnx_runtime(self) -> None:
        # "latent length 330 > 320" used to be a ValueError and an HTTP 500 on the NPU
        calls: list = []
        made: list = []

        class Npu(VocoderNPU):  # the device part replaced; bucket selection is the real code
            def __call__(self, latent):
                calls.append(("npu", latent.shape[1]))
                return np.zeros(1, np.float32)

        class Session:
            def run(self, _names, feed):
                calls.append(("cpu", feed["latent"].shape[2]))
                return [np.zeros((1, 1), np.float32)]

        tts = SupertonicTTS.__new__(SupertonicTTS)
        tts.voc_npu, tts.voc_cpu, tts._voc_mu = Npu(None, None), None, threading.Lock()
        tts._sess = lambda f: (made.append(f), Session())[1]
        tts.vocode(np.zeros((144, 320), np.float32))
        self.assertEqual(made, [])  # not created while the NPU covers the input
        tts.vocode(np.zeros((144, 330), np.float32))
        tts.vocode(np.zeros((144, 900), np.float32))
        self.assertEqual(calls, [("npu", 320), ("cpu", 330), ("cpu", 900)])
        self.assertEqual(made, ["vocoder.onnx"])  # created once, on first need
        self.assertIsNone(Npu(None, None).pick(321))
        self.assertEqual(Npu(None, None).pick(65), 128)


class NpuOpenTests(unittest.TestCase):
    def test_a_failed_open_closes_the_device(self) -> None:
        import npu.services as svc
        closed: list = []

        class Dev:
            def close(self) -> None:
                closed.append(True)

        with tempfile.TemporaryDirectory() as tmp:
            manifest = Path(tmp) / "services.json"
            manifest.write_text(json.dumps({"embedders": {"x": {"weights": "weights/not-there", "res_scale": 1,
                                                                 "buckets": {"128": ["x.dla"]}}}}))
            with mock.patch.object(svc, "DlaDevice", Dev), mock.patch.object(svc, "LAB", Path(tmp)):
                with self.assertRaises(Exception):
                    svc.NpuServices(manifest)
        self.assertEqual(closed, [True])


class StatusDoesNotWaitTests(unittest.TestCase):
    def test_status_does_not_take_the_npu_lock(self) -> None:
        service = NpuServices.__new__(NpuServices)
        service.lock = threading.Lock()
        model = type("Model", (), {})()
        model.b = _Buckets(_Dev(), {})
        service.embedders, service.rerankers = {"embed": model}, {}
        service.info = {"embedders": {"embed": {"loaded_buckets": []}}, "rerankers": {}}
        with service.lock:  # a long transcription or embedding holds it
            done, snap = _in_thread(service.status)
        self.assertTrue(done, "status() waited for the NPU lock")
        self.assertEqual(snap["embedders"]["embed"]["loaded_buckets"], [])

    def test_loaded_keys_answers_while_a_bucket_loads(self) -> None:
        import npu.services as svc
        loading, release = threading.Event(), threading.Event()

        class SlowChain:
            def __init__(self, *_a, **_k) -> None:
                loading.set()
                release.wait(5)

        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "cache").mkdir()
            (Path(tmp) / "cache" / "a.dla").write_bytes(b"x")
            with mock.patch.object(svc, "DlaChain", SlowChain), mock.patch.object(svc, "LAB", Path(tmp)):
                b = _Buckets(_Dev(), {"128": ["a.dla"]})
                worker = threading.Thread(target=b.chain, args=(128,), daemon=True)
                worker.start()
                self.assertTrue(loading.wait(2))
                done, keys = _in_thread(b.loaded_keys, 1.0)
                release.set()
                worker.join(5)
        self.assertTrue(done, "loaded_keys() waited for the bucket load")
        self.assertEqual(keys, [])
        self.assertEqual(b.loaded_keys(), [128])

    def test_granite_loaded_keys_answers_while_a_bucket_loads(self) -> None:
        import npu.granite_speech as gs
        loading, release = threading.Event(), threading.Event()

        class SlowBucket:
            def __init__(self, *_a, **_k) -> None:
                loading.set()
                release.wait(5)

        asr = GraniteSpeechNPU.__new__(GraniteSpeechNPU)
        asr.dev, asr.w, asr._mu = _Dev(), None, threading.Lock()
        asr.loaded, asr.last_used, asr.pins = {}, {}, {}
        asr.blobs = lambda T0: {}
        with mock.patch.object(gs, "_Bucket", SlowBucket):
            worker = threading.Thread(target=asr.bucket, args=(512,), daemon=True)
            worker.start()
            self.assertTrue(loading.wait(2))
            done, keys = _in_thread(asr.loaded_keys, 1.0)
            release.set()
            worker.join(5)
        self.assertTrue(done, "Granite loaded_keys() waited for the bucket load")
        self.assertEqual(keys, [])
        self.assertEqual(asr.loaded_keys(), [512])


class GraniteShortAudioTests(unittest.TestCase):
    def test_under_one_frame_is_a_value_error(self) -> None:
        from npu.granite_speech import features
        for n in (0, 1, 159):
            with self.assertRaises(ValueError):
                features(np.zeros(n, np.float32))
        feats, valid = features(np.zeros(160, np.float32))
        self.assertEqual((feats.shape, valid), ((1, 320), 1))


class BranchSerialTests(unittest.TestCase):
    def test_serials_are_unique_across_threads(self) -> None:
        from npu.supertonic_ve import BranchContext
        got: list = []

        def take() -> None:
            got.extend(next(BranchContext._serial) for _ in range(2000))

        threads = [threading.Thread(target=take) for _ in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(5)
        self.assertEqual(len(got), len(set(got)))


class StreamOwnershipTests(unittest.TestCase):
    """cuStreamDestroy_v2 was declared but never called: every bucket load leaked a CUDA stream."""

    def dev(self):
        from npu.dla import DlaDevice

        class Cuda:
            def __init__(self) -> None:
                self.made, self.destroyed = [], []

            def bind(self) -> None:
                pass

            def stream(self):
                s = object()
                self.made.append(s)
                return s

            def destroy_stream(self, s) -> None:
                self.destroyed.append(s)

            def sync(self, _s=None) -> None:
                pass

        class Cudla:  # a loadable with no tensors: every call succeeds
            def cudlaModuleLoadFromMemory(self, *_a):
                return 0

            def cudlaModuleGetAttributes(self, *_a):
                return 0

            def cudlaModuleUnload(self, *_a):
                return 0

        dev = type("Dev", (), {})()
        dev.cuda, dev.cudla, dev.handle, dev.check = Cuda(), Cudla(), None, DlaDevice.check
        return dev

    def test_module_destroys_only_a_stream_it_created(self) -> None:
        from npu.dla import DlaModule
        dev = self.dev()
        own = DlaModule(dev, b"x")
        own.close()
        self.assertEqual(dev.cuda.destroyed, [own.stream])
        borrowed = object()
        DlaModule(dev, b"x", None, borrowed).close()
        self.assertEqual(dev.cuda.destroyed, [own.stream])

    def test_chain_and_granite_bucket_destroy_their_stream_once(self) -> None:
        from npu.dla import DlaChain
        dev = self.dev()
        chain = DlaChain(dev, [b"x"])
        chain.close()
        self.assertEqual(dev.cuda.destroyed, [chain.stream])
        dev = self.dev()
        bk = _Bucket.__new__(_Bucket)
        bk.dev, bk.stream = dev, dev.cuda.stream()
        bk.first, bk.second = [_Chain()], []
        bk.head_a, bk.mid, bk.head_b = _Chain(), _Chain(), _Chain()
        bk.close()
        self.assertEqual(dev.cuda.destroyed, [bk.stream])
        self.assertTrue(bk.first[0].closed and bk.head_b.closed)


if __name__ == "__main__":
    unittest.main()
