"""Auto model: one extra model name, "super-ultra-auto", that picks which installed model answers.

A small server on this PC only (default http://127.0.0.1:9932/v1) in front of the model router. It reads a chat request,
picks a model by fixed rules, puts that model's id into the request and passes the reply through as it arrives. The
router (llama.cpp) still loads, unloads and runs the models. Python's standard library only; nothing leaves this PC.

The rules, in this order (docs/auto-model.md explains them):
  1. A model must be able to do the job: read images when there are any, and hold the whole chat in its context.
  2. A chat stays with its model, and a loaded model that is good enough is used. Loading another one takes about half a
     minute and the prompt cache starts empty, so a small gain is never worth it.
  3. Small models answer questions, not coding, reasoning, long texts or agent work, when a larger one is installed.
  4. When a model has to load, it is the one with the best measured builder score in recipes/catalog.json.

What was decided is in logs/auto-model.jsonl and at GET /auto/decisions: kind of task, model, reason, time. Never text.

  python scripts/auto_model.py --router http://127.0.0.1:9930 --port 9932
"""
from __future__ import annotations

import argparse
import collections
import dataclasses
import datetime as dt
import hashlib
import http.client
import json
import os
import re
import secrets
import select
import socket
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# Python runs this file with -I, which leaves its folder off the module path. Added last, so that nothing in it can take
# the place of a module of Python's own.
sys.path.append(str(Path(__file__).resolve().parent))
import auto_memory as memory  # noqa: E402
from auto_ready import Gone, NoRoom, Ready  # noqa: E402

AUTO_ID = "super-ultra-auto"
MAX_BODY = 64 * 1024 * 1024
MAX_LOG = 512 * 1024
GOOD_SCORE = 15 / 23        # a builder score from here on counts as good enough for coding and agent work
SMALL_GB = 10               # without a score: a model that needs less memory than this is a small one
LONG_TOKENS = 48_000
CHARS_A_TOKEN = 3.5
IMAGE_TOKENS = 1_500
PATIENCE = 3600             # seconds without a byte from the router: a model may load and read a very long chat first
REPLY_TOKENS = (1_024, 8_192)  # room kept for the reply: the least and the most
KINDS = ("vision", "long", "coding", "reasoning", "general")
KIND_WORDS = {"vision": "images", "long": "a long text", "coding": "coding", "reasoning": "reasoning", "general": "a question"}

_CODE = re.compile(
    r"```|\b(code|coding|function|method|class|bug|debug|refactor|compile|compiler|unit tests?|regex|sql|api|script|repo|"
    r"repository|commit|pull request|stack trace|traceback|exception|typescript|javascript|python|powershell|c\+\+|c#|rust|"
    r"java|html|css|json|yaml)\b|\b[\w-]+\.(py|ts|tsx|js|jsx|cs|cpp|h|rs|go|java|ps1|sh|sql|html|css|json|ya?ml)\b", re.I)
_REASON = re.compile(
    r"\b(architecture|trade-?offs?|step by step|prove|proof|derive|analy[sz]e|analysis|strategy|root cause|think hard|"
    r"think through|pros and cons|compare .{1,60} (with|and|to|versus|vs)|plan (for|to|the|a|an|out)|design (a|an|the))\b", re.I)


# --- The request -----------------------------------------------------------------------------------------------------

@dataclasses.dataclass(frozen=True)
class Need:
    kind: str       # one of KINDS
    vision: bool
    tokens: int     # context the chat needs, with room for the reply
    heavy: bool     # too much for a small model
    ongoing: bool   # the chat already has a reply
    chat: str       # what its first message hashes to; tells chats apart, says nothing about the text


def _parts(message: dict) -> tuple[str, int]:
    """The text of one message, and how many images it has. Image data is not text."""
    content = message.get("content")
    if isinstance(content, str):
        return content, 0
    text, images = [], 0
    for part in content if isinstance(content, list) else []:
        if not isinstance(part, dict):
            continue
        if part.get("type") in ("image_url", "input_image", "image"):
            images += 1
        elif isinstance(part.get("text"), str):
            text.append(part["text"])
    return "\n".join(text), images


def read_request(body: dict, salt: bytes = b"") -> Need:
    messages = [m for m in body.get("messages") or [] if isinstance(m, dict)]
    chars = images = 0
    first = last = ""
    ongoing = False
    for message in messages:
        text, count = _parts(message)
        chars += len(text) + len(json.dumps(message.get("tool_calls") or ""))
        images += count
        if message.get("role") == "user":
            first, last = first or text, text
        ongoing = ongoing or message.get("role") == "assistant"
    tools = body.get("tools") or []
    chars += len(json.dumps(tools)) if tools else 0
    asked = body.get("max_completion_tokens") or body.get("max_tokens") or 0
    reply = min(max(asked if isinstance(asked, int) else 0, REPLY_TOKENS[0]), REPLY_TOKENS[1])
    prompt = int(chars / CHARS_A_TOKEN) + images * IMAGE_TOKENS
    if images:
        kind = "vision"
    elif prompt > LONG_TOKENS:
        kind = "long"
    elif _CODE.search(last):
        kind = "coding"
    elif _REASON.search(last):
        kind = "reasoning"
    else:
        kind = "general"
    return Need(kind, images > 0, prompt + reply, bool(tools) or kind in ("long", "coding", "reasoning"), ongoing,
                hashlib.sha256(salt + first.encode("utf-8", "surrogatepass")).hexdigest()[:16])


# --- The models ------------------------------------------------------------------------------------------------------

@dataclasses.dataclass(frozen=True)
class Model:
    id: str
    vision: bool
    context: int
    live: bool = False      # loaded, or loading right now
    failed: bool = False    # its last load failed
    thinks: bool = False
    memory: float = 0       # GB
    guided: float | None = None  # measured builder scores, 0 to 1
    agent: float | None = None
    measured: bool = False       # the scores are its own, not those of its other edition
    pinned: bool = False         # always on: loaded with the router
    needs: float = 0             # GB it takes at the context it runs with
    settled: bool = True         # not in the middle of loading
    short: float = 0             # GB that are missing for it now, whatever is unloaded

    @property
    def tier(self) -> int:
        """3 measured and good, 2 not measured but full size, 1 measured and weak, 0 small."""
        if self.guided is not None:
            return 3 if self.guided >= GOOD_SCORE else 1
        return 2 if self.memory >= SMALL_GB else 0


def _score(entry: object) -> float | None:
    found = re.fullmatch(r"(\d+) of (\d+)", str(entry.get("score", ""))) if isinstance(entry, dict) else None
    return int(found[1]) / int(found[2]) if found and int(found[2]) else None


def read_recipes(paths: list[Path]) -> dict[str, dict]:
    """What the catalog knows about each recipe: memory and builder scores. An edition, or a recipe with the same model
    file, that was not measured itself takes the scores of the one that was."""
    recipes: dict[str, dict] = {}
    for path in paths:
        try:
            data = json.loads(path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            continue
        rows = data.get("recipes") if isinstance(data, dict) else data
        for row in rows if isinstance(rows, list) else []:
            if isinstance(row, dict) and isinstance(row.get("id"), str):
                recipes.setdefault(row["id"], row)
    known: dict[str, dict] = {}
    for rid, row in recipes.items():
        builder = row.get("builder") if isinstance(row.get("builder"), dict) else {}
        file = next((f.get("sha256") for f in row.get("files") or [] if isinstance(f, dict) and f.get("role") == "model"), None)
        memory = row.get("memoryGB")
        known[rid] = {"memory": float(memory) if isinstance(memory, (int, float)) else 0.0, "file": file,
                      "of": row.get("editionOf"), "row": {k: row.get(k) for k in ("fitGB", "memoryGB")}, "guided": _score(builder.get("guided")), "agent": _score(builder.get("agent"))}
        known[rid]["measured"] = known[rid]["guided"] is not None
    for _ in range(2):  # twice: from an edition to its original, and from there to a twin with the same file
        scored = [(rid, row) for rid, row in known.items() if row["guided"] is not None]
        by_file = {row["file"]: row for _, row in scored if row["file"]}
        by_edition = {row["of"]: row for _, row in scored if row["of"]}
        for rid, row in known.items():
            source = by_file.get(row["file"]) or known.get(row["of"]) or by_edition.get(rid)
            if row["guided"] is None and source:
                row["guided"], row["agent"] = source["guided"], source["agent"]
    return known


def _file_gb(path: str) -> float:
    """Size of a model file, with every part of a split one."""
    try:
        file = Path(path)
        split = re.fullmatch(r"(.+-)00001(-of-\d{5}\.gguf)", file.name)
        files = file.parent.glob(f"{split[1]}?????{split[2]}") if split else [file]
        return sum(f.stat().st_size for f in files) / 1e9
    except OSError:
        return 0.0


def read_models(listing: dict, recipes: dict[str, dict]) -> list[Model]:
    """The router's own list (GET /models) says which models are ready, how they run and which are loaded."""
    models = []
    for row in listing.get("data") or []:
        status = row.get("status") if isinstance(row, dict) else None
        args = status.get("args") if isinstance(status, dict) else None
        if not isinstance(args, list) or not isinstance(row.get("id"), str):
            continue
        flags = {str(a): str(b) for a, b in zip(args, args[1:]) if str(a).startswith("--")}
        context = flags.get("--ctx-size", "")
        if "--model" not in flags or not context.isdigit() or int(context) == 0:
            continue  # not a recipe: something the engine found in its own download folder
        known = recipes.get(row["id"], {})
        size = _file_gb(flags["--model"])
        models.append(Model(
            row["id"], "--mmproj" in flags, int(context), status.get("value") in ("loaded", "loading", "sleeping"),
            bool(status.get("failed")), flags.get("--reasoning", "") != "off", known.get("memory") or size,
            known.get("guided"), known.get("agent"), bool(known.get("measured")),
            "load-on-startup = true" in str(status.get("preset")), memory.need_at(known.get("row"), int(context), size),
            status.get("value") != "loading"))
    return models


# --- The choice ------------------------------------------------------------------------------------------------------

@dataclasses.dataclass(frozen=True)
class Choice:
    model: Model
    reason: str


class NoModel(Exception):
    """No installed model can do this. The text is for the user."""


def choose(models: list[Model], need: Need, bound: str | None = None, prefer: dict[str, str] | None = None) -> Choice:
    if not models:
        raise NoModel("No model is ready. Download one on the Models page of Super Ultra, then try again.")
    able = [m for m in models if (m.vision or not need.vision) and m.context >= need.tokens]
    able = [m for m in able if not m.failed] or able
    fits = [m for m in able if m.live or not m.short]
    if able and not fits:
        least = min(able, key=lambda m: m.short)
        raise NoModel(f"There is not enough free memory to load a model for this: {least.id} needs about {least.needs:g} GB, and "
                      f"{least.short:g} GB are missing. Close other programs, then try again.")
    able = fits
    if not able:
        if need.vision and not any(m.vision for m in models):
            raise NoModel("This chat has an image, and none of your downloaded models can read images.")
        most = max(m.context for m in models if m.vision or not need.vision)
        raise NoModel(f"This chat needs room for about {need.tokens:,} tokens, and the most a downloaded model"
                      f"{' that reads images' if need.vision else ''} has here is {most:,}. Start a new chat or shorten it.")
    wish = (prefer or {}).get(need.kind)
    task = KIND_WORDS[need.kind] if need.kind != "general" or not need.heavy else "work with tools"

    def rank(m: Model) -> tuple:
        deep = need.kind == "reasoning"
        return (m.id == wish, m.tier, deep and m.thinks, m.guided or 0, m.agent or 0, m.measured, m.thinks == deep, m.memory, m.id)

    def enough(m: Model) -> bool:
        return not need.heavy or m.tier >= 2 or m.id == wish

    live = [m for m in able if m.live]
    mine = next((m for m in able if m.id == bound), None)
    if mine and mine.live:
        return Choice(mine, "this chat's model, still loaded")
    good = [m for m in live if enough(m)]
    if good:
        return Choice(max(good, key=rank), f"already loaded and good enough for {task}")
    if live and (need.ongoing or not any(enough(m) for m in able)):
        why = "a chat under way does not change to a larger model" if need.ongoing else "no larger model is downloaded"
        return Choice(max(live, key=rank), f"already loaded; {why}")
    if mine and enough(mine):
        return Choice(mine, "this chat's model; it has to load again")
    pick = max(able, key=rank)
    how = ("your choice for this" if pick.id == wish
           else f"best builder score of your models that can do it ({round(pick.guided * 23)} of 23)" if pick.guided is not None
           else "largest of your models that can do it")
    loaded = [m for m in models if m.live]
    if live:
        why = f"{max(live, key=rank).id} is loaded but small for {task}"
    elif loaded and need.vision and not any(m.vision for m in loaded):
        why = "the loaded model cannot read images"
    elif loaded:
        why = "the chat is too long for the loaded model"
    else:
        why = "no model was loaded"
    return Choice(pick, f"{why}; {how}")


# --- The server ------------------------------------------------------------------------------------------------------

class Auto:
    """What the server knows between requests."""

    def __init__(self, router: str, catalogs: list[Path], config: Path | None, log: Path | None):
        parts = urllib.parse.urlsplit(router)
        if parts.scheme != "http" or parts.hostname not in ("127.0.0.1", "localhost") or not parts.port:
            raise ValueError("the router must be http://127.0.0.1:<port>")
        self.router = ("127.0.0.1", parts.port)
        self.catalogs, self.config, self.log = catalogs, config, log
        self.salt = secrets.token_bytes(16)
        self.lock, self.log_lock = threading.Lock(), threading.Lock()
        self.chats: collections.OrderedDict[str, str] = collections.OrderedDict()
        self.recent: collections.deque[dict] = collections.deque(maxlen=50)
        self.coming: tuple[str, float] = ("", 0.0)  # a model this server just asked for, before the router lists it as loading
        self._files: dict = {}
        self.ready = Ready(self.router, config.with_name("ready-models.json") if config else None, self.models)

    def _cached(self, name: str, paths: list[Path], read):
        """Read again only when a file changed, so a downloaded recipe or a new preference counts at once."""
        stamp = []
        for path in paths:
            try:
                stamp.append(path.stat().st_mtime_ns)
            except OSError:
                stamp.append(0)
        kept = self._files.get(name)
        if not kept or kept[0] != stamp:
            kept = self._files[name] = (stamp, read(paths))
        return kept[1]

    def prefer(self) -> dict[str, str]:
        def read(paths: list[Path]) -> dict[str, str]:
            try:
                wishes = json.loads(paths[0].read_text(encoding="utf-8-sig")).get("prefer")
            except (OSError, ValueError, AttributeError):
                return {}
            return {k: v for k, v in wishes.items() if k in KINDS and isinstance(v, str)} if isinstance(wishes, dict) else {}
        return self._cached("prefer", [self.config], read) if self.config else {}

    def listing(self) -> dict:
        con = http.client.HTTPConnection(*self.router, timeout=30)
        try:
            con.request("GET", "/models")
            data = json.loads(con.getresponse().read())
            return data if isinstance(data, dict) else {}
        finally:
            con.close()

    def models(self) -> list[Model]:
        return read_models(self.listing(), self._cached("recipes", self.catalogs, read_recipes))

    def likely(self) -> list[str]:
        """Models worth loading ahead: those used most lately, then the best builder and the smallest one for questions."""
        models = {m.id: m for m in self.models() if not m.failed}
        used: collections.Counter[str] = collections.Counter()
        try:
            for line in (self.log.read_text(encoding="utf-8").splitlines() if self.log else [])[-300:]:
                used[json.loads(line).get("model")] += 1
        except (OSError, ValueError, AttributeError):
            pass
        often = [name for name, count in used.most_common() if name in models and count >= 3]
        best = sorted(models.values(), key=lambda m: (m.tier, m.guided or 0, m.agent or 0, m.measured, not m.thinks, m.memory), reverse=True)[:1]
        quick = sorted((m for m in models.values() if not m.thinks), key=lambda m: m.needs)[:1]
        return list(dict.fromkeys([*often, *(m.id for m in best + quick)]))

    def pick(self, need: Need, without: frozenset[str] = frozenset()) -> Choice:
        models = self.models()
        short = self.ready.without_room(models)
        models = [dataclasses.replace(m, short=short.get(m.id, 0)) for m in models]
        with self.lock:
            name, when = self.coming
            if time.monotonic() - when < 5:
                models = [dataclasses.replace(m, live=True) if m.id == name else m for m in models]
            choice = choose([m for m in models if m.id not in without], need, self.chats.get(need.chat), self.prefer())
            if not choice.model.live:
                self.coming = (choice.model.id, time.monotonic())
            self.chats[need.chat] = choice.model.id
            self.chats.move_to_end(need.chat)
            while len(self.chats) > 500:
                self.chats.popitem(last=False)
        return choice

    def not_coming(self) -> None:
        with self.lock:
            self.coming = ("", 0.0)

    def note(self, need: Need, choice: Choice, ms: float, instead_of: str | None) -> None:
        row = {"at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "kind": need.kind, "model": choice.model.id,
               "reason": choice.reason, "loads": not choice.model.live, "ms": round(ms, 1), "insteadOf": instead_of}
        with self.lock:
            self.recent.appendleft(row)
        if not self.log:
            return
        with self.log_lock:
            try:
                if self.log.exists() and self.log.stat().st_size > MAX_LOG:
                    os.replace(self.log, self.log.with_suffix(".old.jsonl"))
                with self.log.open("a", encoding="utf-8") as out:
                    out.write(json.dumps(row) + "\n")
            except OSError:
                pass  # a full or locked disk must not cost the user the reply


def _too_long(status: int, body: bytes) -> bool:
    return status == 400 and b"exceed_context_size" in body


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "SuperUltraAuto"
    sys_version = ""
    timeout = 120  # a client that stops sending in the middle of a request; a reply may take as long as it needs
    unread = False  # the body of this request is still on its way
    auto: Auto
    port: int

    def log_message(self, *_args) -> None:
        pass

    def answer(self, status: int, data: dict) -> None:
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def refuse(self, status: int, text: str) -> None:
        self.close_connection = True
        self.answer(status, {"error": {"message": text, "type": "invalid_request_error" if status < 500 else "server_error", "code": status}})
        if not self.unread:
            return
        # Closing with bytes of the request still waiting makes Windows cut the connection, and the client can lose the
        # answer. So say that nothing more comes, and let the client finish, for two seconds at most.
        try:
            self.connection.shutdown(socket.SHUT_WR)
            end = time.monotonic() + 2
            while (left := end - time.monotonic()) > 0:
                self.connection.settimeout(left)
                if not self.connection.recv(65536):
                    return
        except OSError:
            pass

    def allowed(self) -> bool:
        """Programs on this PC only. A web page is refused: by its Origin, or by the name it used to get here."""
        hosts = self.headers.get_all("Host") or []
        here = {f"127.0.0.1:{self.port}", f"localhost:{self.port}"}
        if len(hosts) != 1 or hosts[0].strip().lower() not in here:
            self.refuse(421, "host not allowed")
            return False
        origin = self.headers.get("Origin")
        if origin is not None and origin.strip().lower().rstrip("/") not in {f"http://{h}" for h in here}:
            self.refuse(403, "origin not allowed")
            return False
        if (self.headers.get("Sec-Fetch-Site") or "").strip().lower() in ("cross-site", "same-site"):
            self.refuse(403, "cross-site request rejected")
            return False
        return True

    def do_GET(self) -> None:
        if not self.allowed():
            return
        path = urllib.parse.urlsplit(self.path).path
        if path == "/health":
            self.answer(200, {"status": "ok", "model": AUTO_ID})
        elif path in ("/v1/models", "/models"):
            self.answer(200, {"object": "list", "data": [{"id": AUTO_ID, "object": "model", "owned_by": "super-ultra"}]})
        elif path == "/auto/decisions":
            with self.auto.lock:
                rows = list(self.auto.recent)
            self.answer(200, {"decisions": rows})
        elif path == "/auto/ready":
            try:
                self.answer(200, self.auto.ready.state())
            except (http.client.HTTPException, OSError, ValueError):
                self.refuse(503, "The model router does not answer.")
        else:
            self.refuse(404, "not found")

    def do_POST(self) -> None:
        self.unread = True
        self.began = False  # set once the reply's first line is out; a connection can carry several requests
        if not self.allowed():
            return
        if urllib.parse.urlsplit(self.path).path not in ("/v1/chat/completions", "/chat/completions"):
            return self.refuse(404, "not found")
        lengths = self.headers.get_all("Content-Length") or []
        if self.headers.get("Transfer-Encoding") or len(lengths) != 1 or not re.fullmatch(r"\d{1,12}", lengths[0]):
            return self.refuse(411, "send the request with one Content-Length")
        if int(lengths[0]) > MAX_BODY:
            return self.refuse(413, "request is too large")
        raw = self.rfile.read(int(lengths[0]))
        self.unread = False
        if len(raw) != int(lengths[0]):
            self.close_connection = True
            return
        try:
            body = json.loads(raw)
            if not isinstance(body, dict) or not isinstance(body.get("messages"), list):
                raise ValueError
            need = read_request(body, self.auto.salt)
        except (ValueError, TypeError, RecursionError):
            return self.refuse(400, "the request is not a chat request")
        try:
            if body.get("model") in (None, "", AUTO_ID):
                self.route(body, need)
            else:  # a model asked for by name is that model
                with self.auto.ready.using(str(body["model"])):
                    self.auto.ready.prepare(str(body["model"]), self.left)
                    self.relay(raw, None)
        except (NoModel, NoRoom) as problem:
            self.refuse(400, str(problem))
        except Gone:
            self.close_connection = True
        except (http.client.HTTPException, OSError, ValueError):
            self.close_connection = True
            if not self.began:
                try:
                    self.refuse(503, "The model router does not answer. Start it on the Home page of Super Ultra.")
                except OSError:
                    pass  # the client left

    def route(self, body: dict, need: Need) -> None:
        """At most two tries: a second one only when the first model did not load or the chat was too long for it."""
        tried: str | None = None
        for last in (False, True):
            start = time.perf_counter()
            try:
                choice = self.auto.pick(need, frozenset([tried]) if tried else frozenset())
            except NoModel:
                if tried is None or self.kept[2]:
                    raise
                return self.pass_on(*self.kept)
            self.auto.note(need, choice, (time.perf_counter() - start) * 1000, tried)
            body["model"] = tried = choice.model.id
            with self.auto.ready.using(tried):
                if self.auto.ready.prepare(tried, self.left):
                    if self.relay(json.dumps(body).encode(), choice, last):
                        return
                else:
                    text = f"{tried} did not load. Its last lines in logs\\local-models.log say why."
                    self.kept = (503, json.dumps({"error": {"message": text, "type": "server_error", "code": 503}}).encode(), False, "application/json")
                    if last:
                        return self.pass_on(*self.kept)
            self.auto.not_coming()
            if self.kept[2]:
                need = dataclasses.replace(need, tokens=max(need.tokens, choice.model.context + 1))

    def pass_on(self, status: int, data: bytes, _too_long: bool, kind: str) -> None:
        self.began = True
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def relay(self, data: bytes, choice: Choice | None, last: bool = True) -> bool:
        """Send the request to the router and the reply back as it comes. False: another model should try."""
        con = http.client.HTTPConnection(*self.auto.router, timeout=30)
        done = threading.Event()
        try:
            con.connect()
            con.sock.settimeout(PATIENCE)
            threading.Thread(target=self.watch, args=(con.sock, done), daemon=True).start()
            con.request("POST", "/v1/chat/completions", data, {"Content-Type": "application/json", "Accept": self.headers.get("Accept") or "*/*"})
            reply = con.getresponse()
            kind = reply.getheader("Content-Type") or "application/json"
            if reply.status >= 400:
                self.kept = (reply.status, reply.read(1 << 20), False, kind)
                long = _too_long(*self.kept[:2])
                self.kept = (*self.kept[:2], long, kind)
                if not last and (long or (reply.status >= 500 and choice and not choice.model.live)):
                    return False
                self.pass_on(*self.kept)
                return True
            self.began = True
            self.send_response(reply.status)
            self.send_header("Content-Type", kind)
            self.send_header("Cache-Control", "no-store")
            if choice:
                self.send_header("X-Super-Ultra-Model", choice.model.id)
            chunked = self.request_version != "HTTP/1.0"  # an old client reads until the connection closes instead
            if chunked:
                self.send_header("Transfer-Encoding", "chunked")
            else:
                self.send_header("Connection", "close")
            self.end_headers()
            while piece := reply.read1(65536):
                self.wfile.write(b"%x\r\n%s\r\n" % (len(piece), piece) if chunked else piece)
            if chunked:
                self.wfile.write(b"0\r\n\r\n")
            return True
        finally:
            done.set()
            con.close()

    def left(self) -> bool:
        """The client went away."""
        try:
            return bool(select.select([self.connection], [], [], 0)[0]) and not self.connection.recv(1, socket.MSG_PEEK)
        except (OSError, ValueError):
            return True

    def watch(self, upstream: socket.socket, done: threading.Event) -> None:
        """When the user presses Stop the client goes away. Then the router must stop too, also before the first word."""
        client = self.connection
        try:
            while not done.is_set():
                if select.select([client], [], [], 0.25)[0]:
                    if client.recv(1, socket.MSG_PEEK):
                        return  # the next request on this connection; it waits its turn
                    break
        except (OSError, ValueError):
            pass  # gone without a goodbye
        if not done.is_set():
            try:
                upstream.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False  # on Windows, reuse would let a second copy take the port from the first

    def handle_error(self, request, client_address) -> None:
        pass  # a client that left; its address and request stay out of the log


def serve(auto: Auto, port: int) -> Server:
    handler = type("BoundHandler", (Handler,), {"auto": auto})
    server = Server(("127.0.0.1", port), handler)
    handler.port = server.server_address[1]
    return server


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    ap = argparse.ArgumentParser(description="Picks an installed model for each chat request.")
    ap.add_argument("--router", default="http://127.0.0.1:9930")
    ap.add_argument("--port", type=int, default=9932)
    ap.add_argument("--root", type=Path, default=root, help="folder with recipes, config and logs")
    a = ap.parse_args()
    if not 1 <= a.port <= 65535:
        print("The port must be from 1 to 65535.", file=sys.stderr)
        return 1
    logs = a.root / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    try:
        auto = Auto(a.router, [a.root / "recipes" / "catalog.json", a.root / "config" / "custom-recipes.json"],
                    a.root / "config" / "auto-model.json", logs / "auto-model.jsonl")
        server = serve(auto, a.port)
    except (OSError, ValueError) as problem:
        print(f"The Auto model did not start: {problem}", file=sys.stderr)
        return 1
    print(f"Auto model ready: http://127.0.0.1:{a.port}/v1", flush=True)
    threading.Thread(target=auto.ready.watch, args=(auto.likely,), daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
