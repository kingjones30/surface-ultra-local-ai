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

    def test_npu_model_lists_match_the_npu_build_script(self) -> None:
        text = (ROOT / "npu" / "build_service_models.py").read_text(encoding="utf-8")
        found = re.findall(r'"kind": "(embedder|reranker)", "arch": "\w+", "name": "([^"]+)"', text)
        self.assertEqual(sorted(n for k, n in found if k == "embedder"), sorted(server.NPU_EMBED_MODELS))
        self.assertEqual(sorted(n for k, n in found if k == "reranker"), sorted(server.NPU_RERANK_MODELS))


if __name__ == "__main__":
    unittest.main()
