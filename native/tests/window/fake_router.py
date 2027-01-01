#!/usr/bin/env python3
"""A small fake of the llama-server router for the Chat window test.

Serves on 127.0.0.1:9991 what engine/llama_router.cpp reads: /health, /models
(and /v1/models), /props, /metrics, POST /models/load and /models/unload, and a
streamed POST /v1/chat/completions with thinking, text, timings and usage.

The reply depends on the last user message: "[slow]" streams for half a minute so
the test can press Stop, "[boom]" answers 500, "[cut]" breaks the connection
mid-answer, anything else answers at once.
"""

import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MODELS = {
    "tiny-1": {"state": "loaded", "vision": True},
    "tiny-2": {"state": "unloaded", "vision": False},
}
LOCK = threading.Lock()


def model_entry(model_id, info):
    modalities = ["text", "image"] if info["vision"] else ["text"]
    return {
        "id": model_id,
        "created": 1,
        "status": {"value": info["state"], "args": ["--ctx-size", "2048"]},
        "architecture": {"input_modalities": modalities},
    }


def models_body():
    with LOCK:
        data = [model_entry(i, m) for i, m in MODELS.items()]
    return json.dumps({"object": "list", "data": data})


def sse(chunk):
    return ("data: " + json.dumps(chunk) + "\n\n").encode()


def answer_chunks():
    yield sse({"prompt_progress": {"processed": 5, "total": 10}})
    yield sse({"choices": [{"delta": {"reasoning_content": "Let me think this over. "}}]})
    yield sse({"choices": [{"delta": {"reasoning_content": "Yes, hello."}}]})
    for word in ["Hello ", "from ", "the ", "fake ", "router."]:
        yield sse({"choices": [{"delta": {"content": word}}]})
    yield sse(
        {
            "timings": {
                "cache_n": 4,
                "prompt_n": 12,
                "predicted_n": 9,
                "draft_n": 6,
                "draft_n_accepted": 5,
                "prompt_ms": 200,
                "predicted_ms": 450,
            },
            "usage": {
                "prompt_tokens": 12,
                "prompt_tokens_details": {"cached_tokens": 4},
                "completion_tokens": 9,
            },
            "choices": [{"delta": {}, "finish_reason": "stop"}],
        }
    )
    yield b"data: [DONE]\n\n"


class Handler(BaseHTTPRequestHandler):
    server_version = "FakeRouter/1"

    def log_message(self, *args):
        pass

    def _send(self, status, body, content="application/json"):
        data = body if isinstance(body, bytes) else body.encode()
        self.send_response(status)
        self.send_header("Content-Type", content)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/health":
            self._send(200, '{"status":"ok"}')
        elif path in ("/models", "/v1/models"):
            self._send(200, models_body())
        elif path == "/props":
            self._send(200, '{"build_info":"fake-router 1","max_instances":2}')
        elif path == "/metrics":
            self._send(
                200,
                "# HELP llamacpp:tokens_predicted_total Total\n"
                "llamacpp:tokens_predicted_total 90\n"
                "llamacpp:tokens_predicted_seconds_total 4.5\n",
                "text/plain",
            )
        else:
            self._send(404, '{"error":"no such path"}')

    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0) or 0)
        raw = self.rfile.read(length) if length else b""
        try:
            body = json.loads(raw.decode() or "{}")
        except ValueError:
            body = {}
        path = self.path.split("?")[0]
        if path == "/models/load":
            wanted = body.get("model", "")
            with LOCK:
                if wanted in MODELS:
                    MODELS[wanted]["state"] = "loading"
            threading.Timer(1.0, flip, args=(wanted, "loaded")).start()
            self._send(200, '{"ok":true}')
        elif path == "/models/unload":
            wanted = body.get("model", "")
            with LOCK:
                if wanted in MODELS:
                    MODELS[wanted]["state"] = "unloaded"
            self._send(200, '{"ok":true}')
        elif path == "/v1/chat/completions":
            text = ""
            for message in body.get("messages", []):
                if message.get("role") == "user":
                    content = message.get("content", "")
                    text = content if isinstance(content, str) else text
            if "[boom]" in text:
                self._send(500, '{"error":{"message":"fake router failure"}}')
            elif "[cut]" in text:
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                chunks = list(answer_chunks())
                self.wfile.write(chunks[0])
                self.wfile.write(chunks[2])
                self.wfile.flush()
                self.connection.close()
            else:
                slow = "[slow]" in text
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                for chunk in answer_chunks():
                    self.wfile.write(chunk)
                    self.wfile.flush()
                    if slow:
                        time.sleep(4)
        else:
            self._send(404, '{"error":"no such path"}')


def flip(model_id, state):
    with LOCK:
        if model_id in MODELS and MODELS[model_id]["state"] != state:
            MODELS[model_id]["state"] = state


if __name__ == "__main__":
    # fake_router.py [PORT MODEL ...]: the first of these models is loaded
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 9991
    if len(sys.argv) > 2:
        MODELS.clear()
        for place, name in enumerate(sys.argv[2:]):
            MODELS[name] = {"state": "unloaded" if place else "loaded", "vision": False}
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    print(f"fake router on 127.0.0.1:{port}", flush=True)
    server.serve_forever()
