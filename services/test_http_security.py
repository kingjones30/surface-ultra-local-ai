"""HTTP guard checks. Imports the middleware only, so no model is loaded and nothing listens."""
from __future__ import annotations

import asyncio
import importlib.util
import os
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SERVICES = Path(__file__).resolve().parent


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


http_guard = _load("http_guard", SERVICES / "http_guard.py")


class _App:
    def __init__(self) -> None:
        self.called = False
        self.body = b""

    async def __call__(self, scope, receive, send):
        self.called = True
        message = await receive()
        self.body = message.get("body", b"")
        headers = [
            (b"content-type", b"application/json"),
            (b"access-control-allow-origin", b"*"),
            (b"access-control-allow-credentials", b"true"),
            (b"access-control-allow-origin", b"http://evil.example"),
            (b"access-control-allow-origin", b"http://127.0.0.1:9940"),
        ]
        await send({"type": "http.response.start", "status": 200, "headers": headers})
        await send({"type": "http.response.body", "body": b'{"ok":true}', "more_body": False})


def _run(headers, body=b"", port="9940"):
    os.environ["SURFACE_ULTRA_SERVICESPORT"] = port
    app = _App()
    middleware = http_guard.SecurityMiddleware(app)
    sent = []

    async def receive():
        return {"type": "http.request", "body": body, "more_body": False}

    async def send(message):
        sent.append(message)

    scope = {"type": "http", "method": "POST", "path": "/v1/embeddings", "headers": headers}
    asyncio.run(middleware(scope, receive, send))
    status = next(m["status"] for m in sent if m["type"] == "http.response.start")
    raw = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
    response_headers = []
    for message in sent:
        if message["type"] == "http.response.start":
            response_headers = message.get("headers") or []
    return status, raw, response_headers, app


def _names(headers) -> list[tuple[str, str]]:
    return [(k.decode("latin1").lower(), v.decode("latin1")) for k, v in headers]


class HttpGuardTests(unittest.TestCase):
    def tearDown(self) -> None:
        os.environ.pop("SURFACE_ULTRA_SERVICESPORT", None)

    def test_rebinding_origin_and_size(self) -> None:
        status, raw, _, app = _run([(b"host", b"evil.example:9940")])
        self.assertEqual(status, 421)
        self.assertIn(b"host not allowed", raw)
        self.assertFalse(app.called)

        status, raw, headers, app = _run([
            (b"host", b"127.0.0.1:9940"),
            (b"origin", b"http://evil.example"),
        ])
        self.assertEqual(status, 403)
        self.assertIn(b"origin not allowed", raw)
        self.assertFalse(app.called)

        status, _, _, app = _run([
            (b"host", b"localhost:9940"),
            (b"sec-fetch-site", b"cross-site"),
        ])
        self.assertEqual(status, 403)
        self.assertFalse(app.called)

        status, _, headers, app = _run([(b"host", b"127.0.0.1:9940")], b'{"input":"hi"}')
        self.assertEqual(status, 200)
        self.assertTrue(app.called)
        self.assertEqual(app.body, b'{"input":"hi"}')
        names = _names(headers)
        self.assertNotIn(("access-control-allow-credentials", "true"), names)
        origins = [v for k, v in names if k == "access-control-allow-origin"]
        self.assertEqual(origins, ["http://127.0.0.1:9940"])

        status, raw, _, app = _run([
            (b"host", b"127.0.0.1:9940"),
            (b"content-length", str(http_guard.MAX_JSON_BYTES + 1).encode("ascii")),
        ])
        self.assertEqual(status, 413)
        self.assertIn(b"request is too large", raw)
        self.assertFalse(app.called)

        status, _, _, app = _run(
            [(b"host", b"127.0.0.1:9940")],
            b"x" * (http_guard.MAX_JSON_BYTES + 1),
        )
        self.assertEqual(status, 413)
        self.assertFalse(app.called)

        status, raw, _, _ = _run([
            (b"host", b"127.0.0.1:9940"),
            (b"content-length", b"1"),
            (b"content-length", b"2"),
        ])
        self.assertEqual(status, 400)
        self.assertIn(b"bad content-length", raw)

    def test_body_limit_uses_the_media_type_itself(self) -> None:
        audio, json_cap = http_guard.MAX_AUDIO_BYTES, http_guard.MAX_JSON_BYTES
        self.assertEqual(http_guard.body_limit("multipart/form-data; boundary=x"), audio)
        self.assertEqual(http_guard.body_limit(" Multipart/Form-Data ;boundary=x"), audio)
        self.assertEqual(http_guard.body_limit("multipart/form-data"), audio)
        # a parameter or a longer type that only contains the words used to get the 25 MiB audio cap
        self.assertEqual(http_guard.body_limit("application/json; x=multipart/form-data"), json_cap)
        self.assertEqual(http_guard.body_limit("application/json;multipart/form-data"), json_cap)
        self.assertEqual(http_guard.body_limit("multipart/form-data-x"), json_cap)
        self.assertEqual(http_guard.body_limit("text/plain, multipart/form-data"), json_cap)
        self.assertEqual(http_guard.body_limit(None), json_cap)
        self.assertEqual(http_guard.body_limit(""), json_cap)
        status, _, _, app = _run([(b"host", b"127.0.0.1:9940"),
                                  (b"content-type", b"application/json; x=multipart/form-data")],
                                 b"x" * (json_cap + 1))
        self.assertEqual(status, 413)
        self.assertFalse(app.called)

    def test_limits_and_error_text(self) -> None:
        self.assertIsNone(http_guard.texts_problem(["hello"]))
        self.assertIsNotNone(http_guard.texts_problem(["x"] * (http_guard.MAX_TEXTS + 1)))
        self.assertIsNotNone(http_guard.texts_problem(["y" * (http_guard.MAX_TEXT_CHARS + 1)]))
        self.assertIsNotNone(http_guard.texts_problem([1]))
        self.assertEqual(http_guard.safe_detail("Traceback (most recent call last):\nFile"), "request failed")
        self.assertEqual(http_guard.safe_detail(r"C:\models\secret.gguf"), "request failed")
        self.assertEqual(http_guard.safe_detail("audio is too large"), "audio is too large")

    def test_server_source_binds_loopback_only(self) -> None:
        text = (SERVICES / "server.py").read_text(encoding="utf-8")
        self.assertIn('host="127.0.0.1"', text)
        self.assertIn("SecurityMiddleware", text)
        self.assertIn('NPU_ERROR = "unavailable"', text)
        self.assertNotIn('host="0.0.0.0"', text)
        self.assertIn("await file.close()", text)


class DownloadGuardTests(unittest.TestCase):
    def test_validators_and_no_import_download(self) -> None:
        mod = _load("download_models", SERVICES / "download_models.py")
        self.assertTrue(mod.valid_repo("ggml-org/Qwen3.8-27B-GGUF"))
        self.assertFalse(mod.valid_repo("../etc"))
        self.assertFalse(mod.valid_repo("https://evil.example/x"))
        self.assertTrue(mod.valid_relpath("MTP/mtp-gemma-4-26B-A4B-it-Q8_0.gguf"))
        self.assertFalse(mod.valid_relpath("../notepad.exe"))
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            inside = root / "a.bin"
            inside.write_bytes(b"x")
            self.assertTrue(mod.path_inside(root, inside))
            self.assertFalse(mod.path_inside(root, root.parent / "nope"))
        self.assertEqual(mod.ENDPOINT, "https://huggingface.co")


class ConfineTests(unittest.TestCase):
    def test_services_paths_stay_inside_the_folder(self) -> None:
        import sys
        sys.path.insert(0, str(ROOT))
        from npu.build import _CACHE_KEY
        from npu.dla import confine

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            kept = root / "model.dla"
            kept.write_bytes(b"dla")
            self.assertEqual(confine(root, "model.dla"), kept.resolve())
            with self.assertRaises(ValueError):
                confine(root, "../secret.dla")
            with self.assertRaises(ValueError):
                confine(root, root.parent / "outside.bin")
        self.assertIsNone(_CACHE_KEY.fullmatch("../secret"))
        self.assertIsNotNone(_CACHE_KEY.fullmatch("bge-reranker-v2-m3_T256_L0-12"))


if __name__ == "__main__":
    unittest.main()
