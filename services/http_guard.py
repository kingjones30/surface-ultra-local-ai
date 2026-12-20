"""Loopback guard for the local AI services.

The service listens on 127.0.0.1. This middleware is what stops a browser page
from driving it:

- The Host header must be 127.0.0.1 or localhost with the service port. A DNS
  rebinding name that resolves to 127.0.0.1 is rejected.
- A foreign Origin, or a browser cross-site fetch, is rejected. Non-browser
  clients send neither header and still work.
- No response is allowed to grant CORS to every origin or to send credentials.
- The body is capped (1 MiB of JSON, 25 MiB of audio) so one request cannot
  grow without a bound.

Request-shape limits (how many texts, how long each text) live here too so the
HTTP handlers can refuse before a model is loaded.
"""
from __future__ import annotations

import os

MAX_JSON_BYTES = 1_048_576
MAX_AUDIO_BYTES = 25 * 1024 * 1024
MAX_TEXTS = 32
MAX_TEXT_CHARS = 32_000
MAX_INSTRUCTION_CHARS = 2_000

_HOP_BY_HOP = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailers",
    "transfer-encoding",
    "upgrade",
}


def configured_port() -> int:
    raw = os.environ.get("SURFACE_ULTRA_SERVICESPORT") or os.environ.get("AI_SERVICES_PORT") or "9940"
    try:
        port = int(str(raw).strip())
    except (TypeError, ValueError):
        return 9940
    if 1 <= port <= 65535:
        return port
    return 9940


def host_allowed(value: str | None, port: int) -> bool:
    if value is None:
        return False
    text = value.strip().lower()
    if any(ch in text for ch in " \t\r\n\\/@#?"):
        return False
    return text in {f"127.0.0.1:{port}", f"localhost:{port}"}


def origin_allowed(value: str | None, port: int) -> bool:
    """Missing Origin is a non-browser client. A present Origin must be this service."""
    if value is None or value == "":
        return True
    text = value.strip().rstrip("/")
    return text in {f"http://127.0.0.1:{port}", f"http://localhost:{port}"}


def fetch_site_allowed(value: str | None) -> bool:
    if value is None or value == "":
        return True
    return value.strip().lower() != "cross-site"


def body_limit(content_type: str | None) -> int:
    """The media type itself must be multipart/form-data: a substring match let
    "application/json; x=multipart/form-data" send 25 MiB of JSON."""
    media_type = (content_type or "").split(";", 1)[0].strip().lower()
    return MAX_AUDIO_BYTES if media_type == "multipart/form-data" else MAX_JSON_BYTES


def texts_problem(items: list, what: str = "input") -> str | None:
    if len(items) > MAX_TEXTS:
        return f"{what} has too many items"
    for item in items:
        if not isinstance(item, str):
            return f"{what} must be text"
        if len(item) > MAX_TEXT_CHARS:
            return f"{what} is too long"
    return None


def safe_detail(detail: object) -> str:
    """HTTP error text. Exception strings and filesystem paths stay off the wire."""
    if not isinstance(detail, str) or not detail or len(detail) > 300:
        return "request failed"
    if "\n" in detail or "\r" in detail or "traceback" in detail.lower():
        return "request failed"
    if ":\\" in detail or detail.startswith("/") or detail.startswith("\\\\"):
        return "request failed"
    return detail


def _header_map(scope: dict) -> dict[str, list[str]]:
    found: dict[str, list[str]] = {}
    for key, value in scope.get("headers") or []:
        name = key.decode("latin1").lower()
        found.setdefault(name, []).append(value.decode("latin1"))
    return found


def _single(headers: dict[str, list[str]], name: str) -> str | None:
    values = headers.get(name)
    if not values:
        return None
    return values[0]


async def _reject(send, status: int, detail: str) -> None:
    body = ('{"detail":"' + detail.replace('"', "") + '"}').encode("ascii")
    await send({
        "type": "http.response.start",
        "status": status,
        "headers": [
            (b"content-type", b"application/json"),
            (b"content-length", str(len(body)).encode("ascii")),
            (b"cache-control", b"no-store"),
        ],
    })
    await send({"type": "http.response.body", "body": body, "more_body": False})


class SecurityMiddleware:
    """ASGI middleware. Starlette mounts it with add_middleware."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        headers = _header_map(scope)
        port = configured_port()
        if not host_allowed(_single(headers, "host"), port):
            await _reject(send, 421, "host not allowed")
            return
        if not origin_allowed(_single(headers, "origin"), port):
            await _reject(send, 403, "origin not allowed")
            return
        if not fetch_site_allowed(_single(headers, "sec-fetch-site")):
            await _reject(send, 403, "cross-site request rejected")
            return
        lengths = headers.get("content-length") or []
        if len(lengths) > 1 and len(set(lengths)) > 1:
            await _reject(send, 400, "bad content-length")
            return
        limit = body_limit(_single(headers, "content-type"))
        if lengths:
            try:
                declared = int(lengths[0])
            except ValueError:
                await _reject(send, 400, "bad content-length")
                return
            if declared < 0 or declared > limit:
                await _reject(send, 413, "request is too large")
                return
        chunks: list[bytes] = []
        total = 0
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            if message["type"] != "http.request":
                continue
            piece = message.get("body", b"") or b""
            total += len(piece)
            if total > limit:
                await _reject(send, 413, "request is too large")
                return
            chunks.append(piece)
            if not message.get("more_body", False):
                break
        payload = b"".join(chunks)
        delivered = False

        async def replay():
            nonlocal delivered
            if not delivered:
                delivered = True
                return {"type": "http.request", "body": payload, "more_body": False}
            return await receive()

        async def send_guard(message):
            if message["type"] == "http.response.start":
                cleaned = []
                for key, value in message.get("headers") or []:
                    name = key.decode("latin1").lower()
                    if name in _HOP_BY_HOP:
                        continue
                    if name == "access-control-allow-credentials":
                        continue
                    if name == "access-control-allow-origin":
                        text = value.decode("latin1").strip()
                        if text == "*" or text == "null":
                            continue
                        # Only this service's own origin may be reflected, and never with credentials.
                        if text.rstrip("/") not in {f"http://127.0.0.1:{port}", f"http://localhost:{port}"}:
                            continue
                    cleaned.append((key, value))
                message = {**message, "headers": cleaned}
            await send(message)

        await self.app(scope, replay, send_guard)
