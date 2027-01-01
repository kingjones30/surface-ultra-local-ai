#!/usr/bin/env python3
"""A stand-in for the Auto model's server: GET /auto/ready and /auto/decisions on 127.0.0.1:PORT, with made-up models."""

import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

READY = {
    "freeGB": 21.4, "leaveGB": 11.4, "advisedGB": 11.4, "low": False, "second": "Second engine",
    "models": [
        {"id": "tiny-1", "gb": 9.6, "busy": True, "pinned": True, "engine": ""},
        {"id": "tiny-2", "gb": 5.9, "busy": False, "pinned": False, "engine": ""},
        {"id": "other-3", "gb": 20.9, "busy": False, "pinned": False, "engine": "Second engine"},
    ],
    "events": [{"at": "2026-12-31T10:02:00Z", "what": "unloaded", "model": "tiny-4", "why": "another model needed its room"}],
}
DECISIONS = {"decisions": [
    {"at": "2026-12-31T10:05:00Z", "kind": "reasoning", "model": "some/model-1", "where": "outside", "loads": False,
     "reason": "it fits your description", "usd": 0.0042, "tokens": [9561, 220, 9546]},
    {"at": "2026-12-31T10:04:00Z", "kind": "vision", "model": "tiny-1", "loads": True, "reason": "it can see images",
     "stays": "images may not go out"},
    {"at": "2026-12-31T10:02:00Z", "kind": "general", "model": "tiny-2", "loads": False, "reason": "it is loaded and good enough"},
]}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        body = {"/auto/ready": READY, "/auto/decisions": DECISIONS}.get(self.path)
        data = json.dumps(body or {"error": "not here"}).encode()
        self.send_response(200 if body else 404)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_):
        pass


ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
