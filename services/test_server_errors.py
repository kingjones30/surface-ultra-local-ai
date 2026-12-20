"""Error answers of the services app with an empty services folder and the NPU turned off: a model that isn't
downloaded is a 503 that names it, an unknown model name is a 400, nothing is downloaded, and no answer carries a
path. Runs the real app in process (FastAPI's test client): nothing listens and no model is loaded."""
from __future__ import annotations

import importlib.util
import io
import os
import re
import tempfile
import unittest
from pathlib import Path

SERVICES = Path(__file__).resolve().parent
ROOT = SERVICES.parent
_DATA = tempfile.TemporaryDirectory()  # an empty services folder: no model files at all
os.environ.update({"SURFACE_ULTRA_SERVICESDIR": _DATA.name, "AI_SERVICES_NPU": "0", "SURFACE_ULTRA_SERVICESPORT": "9940",
                   "HF_HUB_OFFLINE": "1"})  # a download attempt fails here instead of reaching the network

_spec = importlib.util.spec_from_file_location("services_server", SERVICES / "server.py")
server = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(server)

from fastapi.testclient import TestClient  # noqa: E402
import numpy as np  # noqa: E402
import soundfile as sf  # noqa: E402


def _wav() -> bytes:
    buf = io.BytesIO()
    sf.write(buf, np.zeros(16000, np.float32), 16000, format="WAV")
    return buf.getvalue()


class ServerErrorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.client = TestClient(server.app, base_url="http://127.0.0.1:9940", raise_server_exceptions=False)

    def answer(self, method: str, path: str, **kw) -> tuple[int, str]:
        r = self.client.request(method, path, **kw)
        detail = r.json().get("detail", "") if r.headers.get("content-type", "").startswith("application/json") else ""
        self.assertNotIn(_DATA.name, detail)
        self.assertNotIn(":\\", detail)
        return r.status_code, detail

    def assert_answer(self, got: tuple[int, str], status: int, *words: str) -> None:
        self.assertEqual(got[0], status, got[1])
        for w in words:
            self.assertIn(w, got[1])

    def test_unknown_model_names_are_400(self) -> None:
        self.assert_answer(self.answer("POST", "/v1/embeddings", json={"input": "hi", "model": "nope"}),
                           400, "unknown embedding model", "nope")
        self.assert_answer(self.answer("POST", "/v1/rerank", json={"query": "q", "documents": ["d"], "model": "nope"}),
                           400, "unknown re-ranking model", "nope")
        self.assert_answer(self.answer("POST", "/v1/audio/speech", json={"input": "hi", "model": "nope"}),
                           400, "unknown text-to-speech model")
        self.assert_answer(self.answer("POST", "/v1/audio/transcriptions", files={"file": ("a.wav", _wav(), "audio/wav")},
                                       data={"model": "nope"}), 400, "unknown speech-to-text model")

    def test_npu_models_without_the_npu_are_503(self) -> None:
        for body in ({"input": "hi"}, {"input": "hi", "model": ""}, {"input": "hi", "model": "nemotron-3-embed-1b"}):
            self.assert_answer(self.answer("POST", "/v1/embeddings", json=body),
                               503, "nemotron-3-embed-1b runs only on the NPU", "qwen3-embedding-0.6b")
        self.assert_answer(self.answer("POST", "/v1/rerank",
                                       json={"query": "q", "documents": ["d"], "model": "llama-nemotron-rerank-1b-v2"}),
                           503, "runs only on the NPU")

    def test_models_that_are_not_downloaded_are_503(self) -> None:
        cpu = "services\\download_models.py"
        self.assert_answer(self.answer("POST", "/v1/embeddings", json={"input": "hi", "model": "qwen3-embedding-0.6b"}),
                           503, "qwen3-embedding-0.6b is not downloaded", cpu)
        for body in ({"query": "q", "documents": ["d"]}, {"query": "q", "documents": ["d"], "model": ""},
                     {"query": "q", "documents": ["d"], "model": "bge-reranker-v2-m3"}):
            self.assert_answer(self.answer("POST", "/v1/rerank", json=body), 503, "bge-reranker-v2-m3 is not downloaded", cpu)
        self.assert_answer(self.answer("POST", "/v1/audio/transcriptions", files={"file": ("a.wav", _wav(), "audio/wav")}),
                           503, "parakeet-tdt-0.6b-v3 is not downloaded", cpu)
        self.assert_answer(self.answer("POST", "/v1/audio/speech", json={"input": "hi"}),
                           503, "supertonic-3 is not downloaded", "Setup-NPU.ps1")
        self.assert_answer(self.answer("POST", "/v1/audio/speech", json={"input": "hi", "voice": "af_heart"}),
                           503, "kokoro-82m is not downloaded", "kokoro-v1.0.int8.onnx")
        self.assert_answer(self.answer("GET", "/v1/audio/voices"), 503, "supertonic-3 is not downloaded")
        self.assert_answer(self.answer("GET", "/v1/audio/voices?model=kokoro-82m"), 503, "kokoro-82m is not downloaded")
        # nothing was fetched or written: onnx-asr used to download Parakeet into an empty folder by itself
        self.assertEqual([p.name for p in Path(_DATA.name).rglob("*")], [])
        status, _ = self.answer("GET", "/health")
        self.assertEqual(status, 200)
        self.assertFalse(any(self.client.get("/health").json()["cpu_models_loaded"].values()))

    def test_unload_idle_endpoint(self) -> None:
        r = self.client.post("/admin/unload-idle", json={"idle_seconds": 0})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json(), {"unloaded": [], "idle_seconds": 0})
        r = self.client.post("/admin/unload-idle", json={"idle_seconds": -1})
        self.assertEqual(r.status_code, 400)
        r = self.client.post("/admin/unload-idle", json={})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["idle_seconds"], server.IDLE_UNLOAD_SECONDS)

    def test_lazy_unload_reloads_on_next_use(self) -> None:
        made = []

        class Fake:
            def __init__(self) -> None:
                self.closed = False

            def close(self) -> None:
                self.closed = True

        def load() -> Fake:
            fake = Fake()
            made.append(fake)
            return fake

        lazy = server.Lazy(load)
        first = lazy.get()
        self.assertTrue(lazy.loaded)
        self.assertFalse(lazy.unload_idle(3600))  # just used: stays
        self.assertTrue(lazy.unload_idle(0))
        self.assertTrue(first.closed)
        self.assertFalse(lazy.loaded)
        second = lazy.get()
        self.assertIsNot(second, first)
        self.assertEqual(len(made), 2)

    def test_voice_decides_the_tts_model(self) -> None:
        pick = server.tts_model_for
        for voice in ("af_heart", "am_adam", "bf_emma", "bm_george", "zm_yunjian"):
            self.assertEqual(pick(None, voice), "kokoro-82m", voice)
        for voice in ("M1", "F5", *server.OPENAI_VOICES):
            self.assertEqual(pick(None, voice), "supertonic-3", voice)
            self.assertEqual(pick("tts-1", voice), "supertonic-3", voice)
        self.assertEqual(pick(None, None), server.TTS_DEFAULT)
        self.assertEqual(pick(None, "nobody"), server.TTS_DEFAULT)
        self.assertEqual(pick("kokoro-82m", "alloy"), "kokoro-82m")  # a named model is never overridden
        self.assertEqual(set(server.OPENAI_VOICES), {"alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx",
                                                      "sage", "shimmer", "verse"})
        self.assertTrue(set(server.OPENAI_VOICES.values()) <= server.SUPERTONIC_VOICES)

    def test_openai_voice_goes_to_supertonic_not_kokoro(self) -> None:
        # a default NPU install has no Kokoro: "alloy" used to end in "kokoro-82m is not downloaded"
        for body in ({"input": "hi", "voice": "alloy"}, {"input": "hi", "model": "tts-1", "voice": "nova"},
                     {"input": "hi", "voice": "F2"}):
            self.assert_answer(self.answer("POST", "/v1/audio/speech", json=body), 503, "supertonic-3 is not downloaded")

    def test_voices_rejects_an_unknown_model(self) -> None:
        self.assert_answer(self.answer("GET", "/v1/audio/voices?model=nope"), 400, "unknown text-to-speech model")
        self.assert_answer(self.answer("GET", "/v1/audio/voices?model=tts-1"), 503, "is not downloaded")

    def test_speech_options_are_checked_before_any_model_work(self) -> None:
        # each would otherwise reach a model load (503 here, with nothing downloaded) or a 500 inside the model
        cases = [({"input": "hi", "steps": 1000}, "steps must be at most 100"),
                 ({"input": "hi", "voice": "af_heart", "speed": 3.0}, "between 0.5 and 2.0"),
                 ({"input": "hi", "voice": "af_heart", "speed": 0.3}, "between 0.5 and 2.0"),
                 ({"input": "hi", "voice": "M1", "speed": 0.6}, "between 0.7 and 2.0"),
                 ({"input": "hi", "response_format": "mp3"}, "response_format must be wav or flac"),
                 ({"input": "hi", "voice": "af_heart", "response_format": "ogg"}, "response_format must be wav or flac")]
        for body, words in cases:
            self.assert_answer(self.answer("POST", "/v1/audio/speech", json=body), 400, words)
        self.assert_answer(self.answer("POST", "/v1/audio/speech", json={"input": "hi", "steps": 100}),
                           503, "supertonic-3 is not downloaded")
        self.assert_answer(self.answer("POST", "/v1/audio/speech", json={"input": "hi", "voice": "af_heart", "speed": 0.6}),
                           503, "kokoro-82m is not downloaded")

    def test_kokoro_input_errors_are_400(self) -> None:
        class Kokoro:  # stands in for kokoro_onnx.Kokoro, which raises ValueError for text with no phonemes
            def get_voices(self) -> list[str]:
                return ["af_heart"]

            def create(self, text, voice, speed, lang):
                raise ValueError(f"Nothing to synthesize, {text!r} produced no phonemes")

        saved = server.TTS
        server.TTS = server.Lazy(Kokoro)
        try:
            self.assert_answer(self.answer("POST", "/v1/audio/speech", json={"input": "...", "voice": "af_heart"}),
                               400, "kokoro-82m could not speak this input", "no phonemes")
            self.assert_answer(self.answer("POST", "/v1/audio/speech", json={"input": "." * 300, "voice": "af_heart"}),
                               400, "kokoro-82m could not speak this input")
        finally:
            server.TTS = saved

    def test_too_short_audio_is_400(self) -> None:
        def wav(n: int, sr: int) -> bytes:
            buf = io.BytesIO()
            sf.write(buf, np.zeros(n, np.float32), sr, format="WAV")
            return buf.getvalue()
        # under 10 ms at 16 kHz: Granite took the maximum of an empty log-mel and crashed (500)
        self.assert_answer(self.answer("POST", "/v1/audio/transcriptions", files={"file": ("a.wav", wav(100, 16000), "audio/wav")}),
                           400, "shorter than 10 ms")
        # 100 samples at 8 kHz is 12.5 ms: allowed (the model is what's missing here)
        self.assert_answer(self.answer("POST", "/v1/audio/transcriptions", files={"file": ("a.wav", wav(100, 8000), "audio/wav")}),
                           503, "parakeet-tdt-0.6b-v3 is not downloaded")

    def test_too_long_audio_is_400_before_decoding(self) -> None:
        from audio_check import MAX_AUDIO_SECONDS, audio_length_problem
        buf = io.BytesIO()  # 8-bit 1 kHz: just over two hours in about 7 MB, under the 25 MiB upload cap
        sf.write(buf, np.zeros((MAX_AUDIO_SECONDS + 1) * 1000, np.float32), 1000, format="WAV", subtype="PCM_U8")
        self.assert_answer(self.answer("POST", "/v1/audio/transcriptions", files={"file": ("a.wav", buf.getvalue(), "audio/wav")}),
                           400, "longer than 2 hours")
        self.assertIsNone(audio_length_problem(MAX_AUDIO_SECONDS * 48000, 48000, 2))
        self.assertIsNotNone(audio_length_problem(MAX_AUDIO_SECONDS * 48000, 48000, 8))  # too many channels
        self.assertIsNotNone(audio_length_problem(MAX_AUDIO_SECONDS * 48000 + 48000, 48000, 1))

    def test_failed_npu_open_waits_before_retrying(self) -> None:
        calls: list[str] = []

        def fail():
            calls.append("fail")
            raise RuntimeError("no device")

        saved = (server.NPU_ENABLED, server._open_npu, server.NPU_ERROR, server._npu_failed_at)
        try:
            server.NPU_ENABLED, server._open_npu = True, fail
            self.assertIsNone(server._load_npu())
            self.assertIsNone(server._load_npu())  # within the retry time: not opened again
            self.assertEqual(calls, ["fail"])
            self.assertEqual(server.NPU_ERROR, "unavailable")
            server._npu_failed_at -= server.NPU_RETRY_SECONDS + 1
            opened = object()
            server._open_npu = lambda: (calls.append("ok"), opened)[1]
            self.assertIs(server._load_npu(), opened)
            self.assertEqual(calls, ["fail", "ok"])
            self.assertIsNone(server.NPU_ERROR)  # the retry worked: /health must not still say unavailable
        finally:
            server.NPU_ENABLED, server._open_npu, server.NPU_ERROR, server._npu_failed_at = saved

    def test_npu_model_lists_match_the_npu_build_script(self) -> None:
        text = (ROOT / "npu" / "build_service_models.py").read_text(encoding="utf-8")
        found = re.findall(r'"kind": "(embedder|reranker)", "arch": "\w+", "name": "([^"]+)"', text)
        self.assertEqual(sorted(n for k, n in found if k == "embedder"), sorted(server.NPU_EMBED_MODELS))
        self.assertEqual(sorted(n for k, n in found if k == "reranker"), sorted(server.NPU_RERANK_MODELS))


if __name__ == "__main__":
    unittest.main()
