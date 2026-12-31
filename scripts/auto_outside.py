"""Models outside this PC's own router: OpenRouter, OpenAI, DeepSeek, MiniMax, GLM, Ollama, or any address that speaks the
OpenAI chat format. This file holds what may leave this PC, what it may cost, and the keys. auto_model.py does the sending.

Off until the user turns it on, and closed when in doubt: a rule that cannot be read, a price that is not known or a key
that belongs to another address all mean that the chat stays here (docs/outside-models.md).

Keys are in Windows Credential Manager, encrypted for this Windows user, together with the address they belong to. They are
never written to a file, a log or a command line, and are sent to no other address.

  echo {"origin": "https://openrouter.ai", "key": "..."} | python -I scripts/auto_outside.py key-set openrouter
  python -I scripts/auto_outside.py keys openrouter openai
  python -I scripts/auto_outside.py key-delete openrouter
  python -I scripts/auto_outside.py models openrouter --base https://openrouter.ai/api/v1
"""
from __future__ import annotations

import argparse
import ctypes
import dataclasses
import datetime as dt
import http.client
import ipaddress
import json
import os
import re
import ssl
import sys
import threading
import unicodedata
import urllib.parse
from pathlib import Path
from typing import Callable, Iterator

KINDS = ("vision", "long", "coding", "reasoning", "general")
MAX_LINE = 8 * 1024 * 1024


@dataclasses.dataclass(frozen=True)
class Kind:
    """How a provider differs from the plain OpenAI format. From their documentation, December 2026."""
    title: str
    base: str
    key: bool = True
    limit: str = "max_tokens"               # the field for the longest reply
    usage: bool = True                      # ask for the token count at the end of a stream
    drop: frozenset[str] = frozenset()      # fields it refuses, or fixes itself


KNOWN = {
    "openrouter": Kind("OpenRouter", "https://openrouter.ai/api/v1", usage=False),
    "openai": Kind("OpenAI", "https://api.openai.com/v1", limit="max_completion_tokens", drop=frozenset({"temperature", "top_p", "stop"})),
    "deepseek": Kind("DeepSeek", "https://api.deepseek.com", drop=frozenset({"tool_choice"})),
    "minimax": Kind("MiniMax", "https://api.minimax.io/v1", limit="max_completion_tokens", drop=frozenset({"temperature", "top_p", "tool_choice"})),
    "glm": Kind("GLM (Z.ai)", "https://api.z.ai/api/paas/v4", usage=False, drop=frozenset({"tool_choice", "stop"})),
    "ollama": Kind("Ollama on this PC", "http://127.0.0.1:11434/v1", key=False, drop=frozenset({"tool_choice"})),
    "ollama-cloud": Kind("Ollama Cloud", "https://ollama.com/v1", drop=frozenset({"tool_choice"})),
}
OTHER = Kind("Another address", "")
# What a request may carry. Everything else stays here: settings of llama.cpp, and "user", which could name a person.
FIELDS = ("messages", "tools", "tool_choice", "parallel_tool_calls", "response_format", "temperature", "top_p", "stop",
          "reasoning_effort", "stream")


# --- Addresses -------------------------------------------------------------------------------------------------------

def origin_of(base: str) -> str:
    parts = urllib.parse.urlsplit(base)
    return f"{parts.scheme}://{(parts.hostname or '').lower()}:{parts.port or (443 if parts.scheme == 'https' else 80)}"


def on_this_pc(base: str) -> bool:
    host = (urllib.parse.urlsplit(base).hostname or "").lower()
    try:
        return host == "localhost" or ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def base_problem(base: object, plain: bool = False) -> str | None:
    """Why this address is not used, or None. http is for this PC, and for a home network only when the user said so."""
    if not isinstance(base, str) or len(base) > 300 or re.search(r"[\s\\\x00-\x1f]", base):
        return "The address is not valid."
    try:
        parts = urllib.parse.urlsplit(base)
        host, _ = parts.hostname, parts.port
    except ValueError:
        return "The address is not valid."
    if parts.scheme not in ("https", "http") or not host or parts.username is not None or parts.query or parts.fragment:
        return "The address must look like https://host/path, without a name, a password or a question mark in it."
    if parts.scheme == "https" or on_this_pc(base):
        return None
    try:
        near = ipaddress.ip_address(host)
        home = near.is_private or near in ipaddress.ip_network("100.64.0.0/10")
    except ValueError:
        home = False
    if home and plain:
        return None
    return ("This address is on your network without encryption. Anyone on it could read the key and the chats. Allow it only if you trust the network."
            if home else "The address must start with https, so that the key and the chats are encrypted.")


# --- Keys ------------------------------------------------------------------------------------------------------------

class _Credential(ctypes.Structure):
    _fields_ = [("flags", ctypes.c_uint32), ("type", ctypes.c_uint32), ("target", ctypes.c_wchar_p), ("comment", ctypes.c_wchar_p),
                ("written", ctypes.c_uint64), ("size", ctypes.c_uint32), ("blob", ctypes.c_void_p), ("persist", ctypes.c_uint32),
                ("n_attributes", ctypes.c_uint32), ("attributes", ctypes.c_void_p), ("alias", ctypes.c_wchar_p), ("user", ctypes.c_wchar_p)]


class Keys:
    """Windows Credential Manager, generic credentials of this Windows user on this PC."""
    PREFIX = "Super Ultra/outside/"

    def _api(self):
        if sys.platform != "win32":
            raise OSError("keys need Windows")
        api = ctypes.WinDLL("advapi32.dll", use_last_error=True, winmode=0x800)
        api.CredFree.argtypes, api.CredFree.restype = [ctypes.c_void_p], None
        return api

    def save(self, provider: str, origin: str, key: str) -> None:
        data = json.dumps({"origin": origin, "key": key}).encode()
        if len(data) > 2560:
            raise ValueError("The key is too long for Windows Credential Manager.")
        held = ctypes.create_string_buffer(data, len(data))
        entry = _Credential(type=1, target=self.PREFIX + provider, comment="Written by Super Ultra", size=len(data),
                            blob=ctypes.cast(held, ctypes.c_void_p), persist=2, user=provider)
        if not self._api().CredWriteW(ctypes.byref(entry), 0):
            raise OSError(ctypes.get_last_error(), "Windows did not save the key")

    def _read(self, provider: str) -> dict:
        try:
            api = self._api()
            found = ctypes.POINTER(_Credential)()
            if not api.CredReadW(ctypes.c_wchar_p(self.PREFIX + provider), 1, 0, ctypes.byref(found)):
                return {}
            try:
                data = json.loads(ctypes.string_at(found.contents.blob, found.contents.size))
                return data if isinstance(data, dict) else {}
            finally:
                api.CredFree(found)
        except (OSError, ValueError):
            return {}

    def origin(self, provider: str) -> str | None:
        found = self._read(provider).get("origin")
        return found if isinstance(found, str) else None

    def key(self, provider: str, origin: str) -> str | None:
        """The key, only for the address it was saved for: a changed settings file cannot send it anywhere else."""
        data = self._read(provider)
        return data["key"] if data.get("origin") == origin and isinstance(data.get("key"), str) else None

    def delete(self, provider: str) -> None:
        self._api().CredDeleteW(ctypes.c_wchar_p(self.PREFIX + provider), 1, 0)


# --- Settings --------------------------------------------------------------------------------------------------------

@dataclasses.dataclass(frozen=True)
class Target:
    """One outside model the user added."""
    provider: str
    model: str
    base: str
    context: int = 0
    vision: bool = False
    cost_in: float | None = None    # US dollars a million tokens; None: not known
    cost_out: float | None = None
    own: bool = False               # the user said that the program behind this address runs its models on this PC

    @property
    def name(self) -> str:
        return f"{self.provider}/{self.model}"

    @property
    def here(self) -> bool:
        """Nothing leaves this PC. A local address alone does not prove that: Ollama passes its "cloud" models on to
        ollama.com, and other programs may do the like."""
        if not on_this_pc(self.base):
            return False
        return self.own or (self.provider == "ollama" and not re.search(r"[:-]cloud$", self.model))

    @property
    def kind(self) -> Kind:
        return KNOWN.get(self.provider, OTHER)

    def cost(self, tokens_in: float, tokens_out: float) -> float:
        return (tokens_in * (self.cost_in or 0) + tokens_out * (self.cost_out or 0)) / 1e6


@dataclasses.dataclass(frozen=True)
class Rules:
    kinds: frozenset[str] = frozenset()
    when_local_cannot: bool = False
    wish: str = ""                      # the user's own words on what may go
    never: tuple[str, ...] = ()
    images: bool = False
    check_secrets: bool = True
    no_training: bool = True
    day_usd: float = 1.0
    month_usd: float = 10.0
    day_requests: int = 50
    max_reply: int = 8192
    prefer: dict[str, str] = dataclasses.field(default_factory=dict)


@dataclasses.dataclass(frozen=True)
class Setup:
    on: bool = False
    targets: tuple[Target, ...] = ()
    rules: Rules = Rules()
    problem: str | None = None


def _amount(value: object, default: float, most: float) -> float:
    return min(max(float(value), 0.0), most) if isinstance(value, (int, float)) and not isinstance(value, bool) and value == value else default


def read_setup(path: Path | None) -> Setup:
    """config/outside.json. Anything that cannot be read turns outside models off; it never widens what may leave."""
    if not path or not path.exists():
        return Setup()
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        if not isinstance(data, dict):
            raise ValueError
        rules = data.get("rules") or {}
        never = rules.get("never", [])
        kinds = rules.get("kinds", [])
        if not isinstance(never, list) or not all(isinstance(n, str) for n in never) or not isinstance(kinds, list):
            raise ValueError
        wish = rules.get("wish", "")
        if not isinstance(wish, str):
            raise ValueError
        targets = []
        for name, entry in (data.get("providers") or {}).items():
            if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,40}", name) or base_problem(entry.get("base"), entry.get("allowPlain") is True):
                continue
            for row in entry.get("models") or []:
                if not isinstance(row, dict) or not isinstance(row.get("id"), str) or not re.fullmatch(r"[\w./:@+-]{1,200}", row["id"]):
                    continue
                price = lambda v: float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and 0 <= v < 1e5 else None  # noqa: E731
                context = row.get("context")
                targets.append(Target(name, row["id"], entry["base"].rstrip("/"), context if isinstance(context, int) and context > 0 else 0,
                                      row.get("vision") is True, price(row.get("in")), price(row.get("out")), entry.get("onThisPC") is True))
        prefer = {k: v for k, v in (rules.get("prefer") or {}).items() if k in (*KINDS, "any") and isinstance(v, str)}
        return Setup(data.get("on") is True, tuple(targets), Rules(
            frozenset(k for k in kinds if k in KINDS), rules.get("whenLocalCannot") is True, wish.strip()[:2000],
            tuple(n.strip() for n in never if n.strip())[:500], rules.get("images") is True, rules.get("checkSecrets") is not False,
            rules.get("noTraining") is not False, _amount(rules.get("dayUSD"), 1.0, 10_000), _amount(rules.get("monthUSD"), 10.0, 100_000),
            int(_amount(rules.get("dayRequests"), 50, 100_000)), int(min(max(_amount(rules.get("maxReply"), 8192, 200_000), 256), 200_000)), prefer))
    except (OSError, ValueError, AttributeError, TypeError):
        return Setup(problem="config\\outside.json cannot be read, so nothing leaves this PC.")


# --- What must not leave ---------------------------------------------------------------------------------------------

_SECRETS = re.compile(
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\bgh[pousr]_\w{30,}|\bgithub_pat_\w{30,}|\bglpat-[\w-]{18,}"
    r"|\bsk-[A-Za-z0-9_-]{16,}|\bxox[abeprs]-[\w-]{10,}|\bAIza[\w-]{35}|\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]+|\bhf_[A-Za-z0-9]{30,}"
    r"|AccountKey=[A-Za-z0-9+/=]{40,}|\b[a-z][a-z0-9+.-]{1,20}://[^\s/:@\"'<>]{1,80}:[^\s/@\"'<>]{3,}@"
    r"|(?:password|passwd|pwd|passphrase|secret|api[_-]?key|access[_-]?key|auth[_-]?token|access[_-]?token|client[_-]?secret)\\?[\"']?\s*(?:[:=]|=>)\s*\\?[\"'][^\"'\s\\]{8,}\\?[\"']"
    r"|^\s*(?:export\s+|set\s+)?\w*(?:PASSWORD|SECRET|TOKEN|API_?KEY|ACCESS_?KEY)\w*\s*=\s*[^\s\"'$%<{(]{8,}\s*$", re.I | re.M)
_CARD = re.compile(r"(?<![\d.])(?:4\d{3}|5[1-5]\d\d|2[2-7]\d\d|6(?:011|5\d\d)|3[47]\d\d)(?:[ -]?\d){11,12}(?![\d.])")
_SSN = re.compile(r"(?<![\d-])(?!000|666|9\d\d)\d{3}-(?!00)\d\d-(?!0000)\d{4}(?![\d-])")


def _luhn(text: str) -> bool:
    digits = [int(c) for c in text if c.isdigit()][::-1]
    return len(digits) in (15, 16) and sum(d if i % 2 == 0 else sum(divmod(d * 2, 10)) for i, d in enumerate(digits)) % 10 == 0


_IMAGE = re.compile(r"data:image/[\w.+-]+;base64,[A-Za-z0-9+/=\s]*")
TEXT_PARTS, IMAGE_PARTS = ("text", "input_text", "output_text", "refusal"), ("image_url", "input_image", "image")


def strings(value: object) -> Iterator[str]:
    """Every text in a request: also tool results, file contents, and what a tool was called with, which is JSON inside a
    text and can spell a letter as \\u00e4. Not image data."""
    stack = [value]
    while stack:
        item = stack.pop()
        if isinstance(item, str):
            if _IMAGE.fullmatch(item):
                continue
            yield item
            if item.lstrip()[:1] in ("{", "[") and "\\" in item:
                try:
                    stack.append(json.loads(item))
                except (ValueError, RecursionError):
                    pass
        elif isinstance(item, dict):
            stack.extend(item.values())
            stack.extend(k for k in item if isinstance(k, str))
        elif isinstance(item, list):
            stack.extend(item)
        elif isinstance(item, (int, float)):
            yield str(item)


def unreadable(messages: object) -> bool:
    """A part that is neither text nor an image, such as a PDF or a recording. Nothing here can check what is in it."""
    for message in messages if isinstance(messages, list) else [None]:
        content = message.get("content") if isinstance(message, dict) else 0
        if isinstance(content, list):
            if not all(isinstance(p, dict) and p.get("type") in (*TEXT_PARTS, *IMAGE_PARTS) for p in content):
                return True
        elif content is not None and not isinstance(content, str):
            return True
    return False


def looks_secret(texts: list[str]) -> str | None:
    for text in texts:
        if _SECRETS.search(text):
            return "it seems to hold a password or a key"
        if _SSN.search(text) or any(_luhn(m[0]) for m in _CARD.finditer(text)):
            return "it seems to hold a card or social security number"
    return None


_UNSEEN = re.compile("[\u00ad\u200b-\u200f\u2060\ufeff]")      # soft hyphens and signs without width


def _flat(text: str) -> str:
    text = _UNSEEN.sub("", unicodedata.normalize("NFKC", text))
    return re.sub(r"\s+", " ", re.sub(r"[\\/]+", "/", text)).casefold()


def on_never_list(texts: list[str], never: tuple[str, ...]) -> bool:
    """Words, names or folders, also inside a longer word such as contoso_invoice; up to three letters only as a word of
    their own. Upper and lower case, the kind of slash and line breaks make no difference."""
    terms = [t for t in (_flat(n).strip() for n in never) if t]
    if not terms:
        return False
    letter = r"[^\W\d_]"
    found = re.compile("|".join(re.escape(t) if len(t) > 3 else f"(?<!{letter}){re.escape(t)}(?!{letter})" for t in terms))
    return any(found.search(_flat(text)) for text in texts)


# --- What it costs ---------------------------------------------------------------------------------------------------

class Spent:
    """What went out today and this month. A request is written down at its highest possible cost before it is sent, and
    corrected afterwards: a crash can only count too much."""

    def __init__(self, path: Path | None, today: Callable[[], dt.date] = dt.date.today):
        self.path, self.today, self.lock = path, today, threading.Lock()

    def _read(self) -> dict:
        now = self.today().isoformat()
        fresh = {"day": now, "dayUSD": 0.0, "dayRequests": 0, "month": now[:7], "monthUSD": 0.0}
        if not self.path or not self.path.exists():
            return fresh
        data = json.loads(self.path.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or not all(isinstance(data.get(k), type(v)) or (isinstance(v, float) and isinstance(data.get(k), int)) for k, v in fresh.items()):
            raise ValueError
        if data["month"] != fresh["month"]:
            return fresh
        return data if data["day"] == now else {**fresh, "monthUSD": data["monthUSD"]}

    def _write(self, data: dict) -> None:
        if not self.path:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        new = self.path.with_suffix(".tmp")
        new.write_text(json.dumps(data), encoding="utf-8")
        os.replace(new, self.path)

    def state(self) -> dict:
        with self.lock:
            try:
                return self._read()
            except (OSError, ValueError):
                return {"problem": True}

    def reserve(self, usd: float, rules: Rules) -> str | None:
        """Write down a request. A text says why it must not be sent."""
        with self.lock:
            try:
                data = self._read()
                if data["dayRequests"] >= rules.day_requests:
                    return f"today's limit of {rules.day_requests} requests is reached"
                if data["dayUSD"] + usd > rules.day_usd:
                    return f"it could cost up to ${usd:.2f}, and ${max(rules.day_usd - data['dayUSD'], 0):.2f} of today's ${rules.day_usd:.2f} are left"
                if data["monthUSD"] + usd > rules.month_usd:
                    return f"it could cost up to ${usd:.2f}, and ${max(rules.month_usd - data['monthUSD'], 0):.2f} of this month's ${rules.month_usd:.2f} are left"
                self._write({**data, "dayUSD": round(data["dayUSD"] + usd, 6), "monthUSD": round(data["monthUSD"] + usd, 6), "dayRequests": data["dayRequests"] + 1})
                return None
            except (OSError, ValueError):
                return "the record of what was spent (config\\outside-spent.json) cannot be read or written"

    def settle(self, reserved: float, real: float, day: dt.date | None = None) -> None:
        """day: when it was written down. After midnight it is no longer part of the day's sum, nor of a new month's."""
        with self.lock:
            try:
                data, day = self._read(), (day or self.today()).isoformat()
                if data["day"] == day:
                    data["dayUSD"] = round(max(data["dayUSD"] - reserved + real, 0), 6)
                if data["month"] == day[:7]:
                    data["monthUSD"] = round(max(data["monthUSD"] - reserved + real, 0), 6)
                self._write(data)
            except (OSError, ValueError):
                pass    # it stays written down at its highest cost


# --- The decision ----------------------------------------------------------------------------------------------------

@dataclasses.dataclass(frozen=True)
class Verdict:
    target: Target | None
    why: str


class Outside:
    def __init__(self, config: Path | None, keys: Keys | None = None, spent: Spent | None = None):
        self.config = config
        self.keys = keys or Keys()
        self.spent = spent or Spent(config.with_name("outside-spent.json") if config else None)
        self._setup: tuple[int, Setup] = (-1, Setup())

    def setup(self) -> Setup:
        try:
            stamp = self.config.stat().st_mtime_ns if self.config else 0
        except OSError:
            stamp = 0
        if stamp != self._setup[0]:
            self._setup = (stamp, read_setup(self.config) if stamp else Setup())
        return self._setup[1]

    def named(self, name: str) -> Target | None:
        setup = self.setup()
        return next((t for t in setup.targets if t.name == name), None) if setup.on else None

    def _best(self, setup: Setup, need) -> tuple[Target | None, str]:
        able = [t for t in setup.targets if (t.vision or not need.vision) and (not t.context or t.context >= need.tokens)]
        if not able:
            return None, "none of your outside models can take it"
        for wish in (setup.rules.prefer.get(need.kind), setup.rules.prefer.get("any")):
            if found := next((t for t in able if t.name == wish), None):
                return found, ""
        return able[0], ""

    def closed(self, target: Target, body: dict, need, rules: Rules) -> str | None:
        """The rules that hold for every request, also for a model the user picked by name. A text says why it stays here."""
        if target.provider in KNOWN and target.kind.key and self.keys.key(target.provider, origin_of(target.base)) is None:
            return f"no key is saved for {target.kind.title} at this address"
        if target.here:
            return None
        if need.vision and not rules.images:
            return "images may not leave this PC"
        if unreadable(body.get("messages")):
            return "it holds a file or a recording, and only text and images can be checked"
        texts = list(strings({k: body.get(k) for k in FIELDS}))     # everything that would be sent
        if on_never_list(texts, rules.never):
            return "it holds something from your never list"
        if rules.check_secrets and (found := looks_secret(texts)):
            return found
        if target.cost_in is None or target.cost_out is None:
            return f"no price is set for {target.name}, so your limits cannot be kept"
        return None

    def decide(self, body: dict, need, bound: str | None, local_can: Callable[[], bool], ask: Callable[[str], bool | None]) -> Verdict | None:
        """For Auto. None: outside models are not in play. A verdict without a target says why the chat stays here.
        bound: the outside model this chat is with already."""
        setup = self.setup()
        if not setup.on or not setup.targets:
            return Verdict(None, setup.problem) if setup.problem else None
        rules = setup.rules
        there = next((t for t in setup.targets if t.name == bound), None)
        by_kind = need.kind in rules.kinds
        by_wish = bool(rules.wish) and not rules.kinds
        by_need = rules.when_local_cannot and not (by_kind or by_wish and not need.ongoing or there) and not local_can()
        if not (by_kind or by_need or by_wish or there):
            return None
        if need.ongoing and not there and not by_need and not (rules.when_local_cannot and not local_can()):
            return Verdict(None, "a chat that began on this PC stays on it")
        target, why = self._best(setup, need)
        if there and (there.vision or not need.vision) and (not there.context or there.context >= need.tokens):
            target = there      # the same model as before: the provider has this chat in its cache
        if not target:
            return Verdict(None, why)
        if why := self.closed(target, body, need, rules):
            return Verdict(None, why)
        if rules.wish and not target.here:
            answer = ask(rules.wish)
            if answer is None:
                return Verdict(None, "it could not be compared with your description (that needs one of the models tested for it, such as Gemma 4 12B, and a chat that is not too long)")
            if not answer:
                return Verdict(None, "it does not match your description of what may go")
        how = ("this chat's model" if target is there else "your description allows it" if by_wish
               else "your rule for this kind of task" if by_kind else "no model on this PC can do it")
        return Verdict(target, how)

    def most(self, target: Target, body: dict, need, rules: Rules) -> tuple[int, float]:
        """The longest reply this request may get, and the most it can cost."""
        asked = next((body[k] for k in ("max_completion_tokens", "max_tokens") if isinstance(body.get(k), int) and body[k] > 0), rules.max_reply)
        reply = min(asked, rules.max_reply)
        # A quarter more than the estimate: how many tokens a text has differs between models. Letters outside ASCII can
        # take a token for each byte. Room for the reply is in need.tokens too; that errs on the safe side.
        wide = sum(len(t.encode("utf-8", "surrogatepass")) - len(t) for t in strings({k: body.get(k) for k in FIELDS}) if not t.isascii())
        return reply, target.cost(need.tokens * 1.25 + wide * 1.5, reply)

    def request(self, target: Target, body: dict, reply: int) -> dict:
        """The request as this provider wants it, with nothing in it that it does not need."""
        out = {k: body[k] for k in FIELDS if body.get(k) is not None and k not in target.kind.drop}
        if isinstance(out.get("tools"), list):      # other kinds, such as a provider's web search, cost extra
            out["tools"] = [t for t in out["tools"] if isinstance(t, dict) and t.get("type") == "function"]
            if not out["tools"]:
                for k in ("tools", "tool_choice", "parallel_tool_calls"):
                    out.pop(k, None)
        out["model"] = target.model
        out[target.kind.limit] = reply
        if target.provider == "glm" and isinstance(out.get("temperature"), (int, float)):
            out["temperature"] = min(max(out["temperature"], 0), 1)
        if out.get("stream") and target.kind.usage:
            out["stream_options"] = {"include_usage": True}
        if target.provider == "openrouter":     # it picks who runs the model: nobody dearer than the prices the limits count with
            out["provider"] = {"max_price": {"prompt": target.cost_in, "completion": target.cost_out}}
            if self.setup().rules.no_training:
                out["provider"]["data_collection"] = "deny"
        return out

    def headers(self, target: Target) -> dict[str, str]:
        out = {"Content-Type": "application/json", "Accept": "*/*", "User-Agent": "SuperUltra"}
        key = self.keys.key(target.provider, origin_of(target.base))
        if key:
            out["Authorization"] = f"Bearer {key}"
        elif not target.kind.key:
            out["Authorization"] = "Bearer none"    # Ollama wants one, and ignores it
        return out


def connection(base: str, timeout: float) -> http.client.HTTPConnection:
    """Encrypted, with the certificate checked. http.client follows no redirect, so a key is not carried to another place."""
    parts = urllib.parse.urlsplit(base)
    if parts.scheme == "https":
        return http.client.HTTPSConnection(parts.hostname, parts.port, timeout=timeout, context=ssl.create_default_context())
    return http.client.HTTPConnection(parts.hostname, parts.port, timeout=timeout)


def usage_of(data: object) -> tuple[int, int, int] | None:
    """Tokens in, tokens out, and how many of those in came from the provider's cache."""
    usage = data.get("usage") if isinstance(data, dict) else None
    if not isinstance(usage, dict) or not isinstance(usage.get("prompt_tokens"), int) or not isinstance(usage.get("completion_tokens"), int):
        return None
    details = usage.get("prompt_tokens_details")
    cached = details.get("cached_tokens") if isinstance(details, dict) else None
    return usage["prompt_tokens"], usage["completion_tokens"], cached if isinstance(cached, int) else 0


def list_models(base: str, key: str | None) -> list[dict]:
    """What a provider offers. Context and price only where it says so (OpenRouter does)."""
    con = connection(base, 30)
    try:
        path = urllib.parse.urlsplit(base).path.rstrip("/")
        con.request("GET", f"{path}/models", headers={"Accept": "application/json", "User-Agent": "SuperUltra", **({"Authorization": f"Bearer {key}"} if key else {})})
        reply = con.getresponse()
        body = reply.read(32 * 1024 * 1024)
        if reply.status != 200:
            raise ValueError({401: "The key was not accepted.", 403: "The key may not do this.", 404: "This address has no list of models."}
                             .get(reply.status, f"The address answered with an error ({reply.status})."))
        rows = json.loads(body).get("data")
    finally:
        con.close()
    out = []
    for row in rows if isinstance(rows, list) else []:
        if not isinstance(row, dict) or not isinstance(row.get("id"), str) or not re.fullmatch(r"[\w./:@+-]{1,200}", row["id"]):
            continue
        price = row.get("pricing") if isinstance(row.get("pricing"), dict) else {}
        kinds = (row.get("architecture") or {}).get("input_modalities") if isinstance(row.get("architecture"), dict) else row.get("input_modalities")

        def million(key: str) -> float | None:
            try:
                value = float(price[key]) * 1e6
            except (KeyError, TypeError, ValueError):
                return None
            return round(value, 4) if value >= 0 else None      # -1: the price depends on where it is sent
        context = row.get("context_length") or row.get("context_window")
        out.append({"id": row["id"], "context": context if isinstance(context, int) else 0,
                    "vision": isinstance(kinds, list) and "image" in kinds, "in": million("prompt"), "out": million("completion")})
    return sorted(out, key=lambda r: r["id"])


def main() -> int:
    ap = argparse.ArgumentParser(description="Keys and model lists of outside providers.")
    ap.add_argument("what", choices=("key-set", "key-delete", "keys", "models"))
    ap.add_argument("provider", nargs="+")
    ap.add_argument("--base", default="")
    ap.add_argument("--plain", action="store_true", help="the user allowed an address on the home network without encryption")
    a = ap.parse_args()
    keys = Keys()
    try:
        if any(not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,40}", p) for p in a.provider):
            raise ValueError("That provider name is not valid.")
        name = a.provider[0]
        if a.what == "keys":
            print(json.dumps({p: keys.origin(p) for p in a.provider}))
        elif a.what == "key-delete":
            keys.delete(name)
            print(json.dumps({"ok": keys.origin(name) is None}))
        elif a.what == "key-set":
            data = json.loads(sys.stdin.buffer.read(16384))
            key, origin = data.get("key"), data.get("origin")
            if not isinstance(key, str) or not re.fullmatch(r"[\x21-\x7e]{8,2000}", key.strip()):
                raise ValueError("That does not look like a key.")
            if problem := base_problem(origin, a.plain):
                raise ValueError(problem)
            keys.save(name, origin_of(origin), key.strip())
            print(json.dumps({"ok": True}))
        else:
            if problem := base_problem(a.base, a.plain):
                raise ValueError(problem)
            print(json.dumps({"ok": True, "models": list_models(a.base.rstrip("/"), keys.key(name, origin_of(a.base)))}))
        return 0
    except ssl.SSLError:
        problem = "The address could not prove who it is (its certificate was refused), so nothing was sent."
    except (OSError, http.client.HTTPException):
        problem = "The address does not answer."
    except ValueError as error:
        problem = "The answer could not be read." if isinstance(error, json.JSONDecodeError) else str(error)
    print(json.dumps({"ok": False, "error": problem}))
    return 1


if __name__ == "__main__":
    sys.exit(main())
