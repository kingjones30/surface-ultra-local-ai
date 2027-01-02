"""Outside models: what may leave this PC, what it may cost, where a key goes. Against a stand-in provider on this PC."""
from __future__ import annotations

import datetime as dt
import http.client
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import unittest.mock
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import auto_model as auto  # noqa: E402
import auto_outside as outside  # noqa: E402

FAKE_KEY = "test-" + "k" * 24       # not a key of anything


def talk(text="Fix the bug in main.py", *before, **more) -> dict:
    return {"messages": [*before, {"role": "user", "content": text}], **more}


class FakeKeys(outside.Keys):
    def __init__(self, saved: dict[str, tuple[str, str]] | None = None):
        self.saved = saved or {}

    def _read(self, provider):
        origin, key = self.saved.get(provider, (None, None))
        return {"origin": origin, "key": key} if key else {}


class Addresses(unittest.TestCase):
    def test_which_addresses_are_allowed(self):
        for base in ("https://api.openai.com/v1", "http://127.0.0.1:11434/v1", "http://localhost:1234/v1", "http://[::1]:80/v1"):
            self.assertIsNone(outside.base_problem(base), base)
        for base in ("http://api.openai.com/v1", "http://192.168.1.5:4000/v1", "ftp://x", "https://", "https://me:pw@x.com/v1", "https://x.com/v1?key=1",
                     "https://x.com/v1#a", "https://x.com/\nHost: y", "https://x.com:99999/", "http://127.0.0.1.evil.com/v1", None, 5, "javascript:1"):
            self.assertIsNotNone(outside.base_problem(base), base)

    def test_a_home_network_without_encryption_only_when_allowed(self):
        for base in ("http://192.168.1.5:4000/v1", "http://10.0.0.2/v1", "http://100.100.1.1:8000/v1"):
            self.assertIsNone(outside.base_problem(base, plain=True), base)
        self.assertIsNotNone(outside.base_problem("http://8.8.8.8/v1", plain=True))
        self.assertIsNotNone(outside.base_problem("http://myserver/v1", plain=True))

    def test_a_local_address_alone_does_not_mean_that_nothing_leaves(self):
        local = "http://127.0.0.1:11434/v1"
        self.assertTrue(outside.Target("ollama", "llama4:8b", local).here)
        self.assertFalse(outside.Target("ollama", "gpt-oss:120b-cloud", local).here)
        self.assertFalse(outside.Target("ollama", "big:cloud", local).here)
        self.assertFalse(outside.Target("proxy", "x", local).here)
        self.assertTrue(outside.Target("proxy", "x", local, own=True).here)
        self.assertFalse(outside.Target("proxy", "x", "https://x.com/v1", own=True).here)


class NeverLeaves(unittest.TestCase):
    def test_keys_and_passwords_are_found(self):
        jwt = "eyJhbGciOiJIUzI1NiJ9" + ".eyJzdWIiOiIxMjM0NTYifQ" + ".abcdefghijkl"
        for text in ("-----BEGIN RSA PRIVATE " + "KEY-----", "AKIA" + "ABCDEFGHIJKLMNOP", "ghp_" + "a" * 36, "sk-" + "proj-" + "a1" * 12, jwt,
                     'password = "hunter2hunter2"', "'api_key': 'abcdef123456'", '{\\"client_secret\\": \\"abcdef123456\\"}', "X=1\nDB_PASSWORD=correcthorse\nY=2",
                     "postgres://admin:s3cretpw@db.local/x", "AccountKey=" + "A" * 44, "my card is 4111 1111 1111 1111", "SSN 123-45-6789"):
            self.assertIsNotNone(outside.looks_secret([text]), text)

    def test_ordinary_code_is_not_a_secret(self):
        for text in ("password = getpass()", "const token = req.headers.authorization", 'api_key = os.environ["API_KEY"]', "id 1798734623711 and 4111111111111112",
                     "How do I reset my password?", "2026-12-31", "sk-learn is a library", "TOKEN=$TOKEN", "https://example.com:8080/a@b", "max_tokens: 8192"):
            self.assertIsNone(outside.looks_secret([text]), text)

    def test_the_never_list(self):
        never = ("Contoso", "C:\\Users\\me\\Taxes", "project x")
        for text in ("mail to CONTOSO.", '{"path": "c:\\\\users\\\\me\\\\taxes\\\\2026.pdf"}', "c:/users/me/taxes/a", "project\n  X"):
            self.assertTrue(outside.on_never_list([text], never), text)
        for text in ("contoso_invoice.xlsx", "getContosoData", "Contoso2026", "Con\u200btoso", "\uff23ontoso", "data: Contoso"):
            self.assertTrue(outside.on_never_list(list(outside.strings(text)), never), text)
        for text in ("conto so", "c:\\users\\me\\photos", "projects"):
            self.assertFalse(outside.on_never_list([text], never), text)
        self.assertFalse(outside.on_never_list(["a channel, annual"], ("Ann",)))
        self.assertTrue(outside.on_never_list(["ask Ann_2 now"], ("Ann",)))
        self.assertFalse(outside.on_never_list(["anything"], ("", "  ")))

    def test_it_is_found_wherever_it_is_in_the_chat(self):
        call = {"role": "assistant", "content": None, "tool_calls": [{"function": {"name": "read", "arguments": '{"path":"C:\\\\Taxes\\\\a"}'}}]}
        parts = {"role": "user", "content": [{"type": "text", "text": "about Contoso"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,Contoso"}}]}
        escaped = {"role": "assistant", "tool_calls": [{"function": {"arguments": '{"to":"Cont\\u006fso"}'}}]}
        for message in (call, parts, escaped, {"role": "tool", "content": "Contoso"}, {"role": "system", "content": "contoso"}):
            self.assertTrue(outside.on_never_list(list(outside.strings([message])), ("Contoso", "C:\\Taxes")), message)


    def test_only_text_and_images_can_be_checked(self):
        for content in ([{"type": "file", "file": {"file_data": "data:application/pdf;base64,AAAA"}}], [{"type": "input_audio"}], [{"text": "x"}], ["x"], {"a": 1}, 5):
            self.assertTrue(outside.unreadable([{"role": "user", "content": content}]), content)
        for content in ("x", None, [], [{"type": "text", "text": "x"}, {"type": "image_url", "image_url": {"url": "x"}}]):
            self.assertFalse(outside.unreadable([{"role": "user", "content": content}]), content)
        self.assertTrue(outside.unreadable(["x"]))


class Settings(unittest.TestCase):
    def read(self, data) -> outside.Setup:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "outside.json"
            path.write_text(data if isinstance(data, str) else json.dumps(data), encoding="utf-8")
            return outside.read_setup(path)

    def test_off_without_a_file(self):
        self.assertEqual(outside.read_setup(None), outside.Setup())
        self.assertFalse(outside.read_setup(Path("none.json")).on)

    def test_a_rule_that_cannot_be_read_turns_it_off(self):
        good = {"on": True, "providers": {}, "rules": {}}
        self.assertTrue(self.read(good).on)
        for bad in ("{", "[]", {**good, "rules": {"never": "Contoso"}}, {**good, "rules": {"never": [5]}}, {**good, "rules": {"wish": 5}},
                    {**good, "rules": {"kinds": "coding"}}, {**good, "rules": [1]}, {**good, "providers": [1]}):
            got = self.read(bad)
            self.assertEqual((got.on, bool(got.problem)), (False, True), bad)

    def test_careful_values_where_nothing_is_said(self):
        rules = self.read({"on": True}).rules
        self.assertEqual((rules.kinds, rules.images, rules.check_secrets, rules.no_training, rules.day_usd, rules.month_usd, rules.day_requests),
                         (frozenset(), False, True, True, 1.0, 10.0, 50))
        rules = self.read({"on": True, "rules": {"dayUSD": "lots", "monthUSD": -5, "dayRequests": True, "maxReply": 1}}).rules
        self.assertEqual((rules.day_usd, rules.month_usd, rules.day_requests, rules.max_reply), (1.0, 0.0, 50, 256))

    def test_models_with_a_bad_address_or_name_are_left_out(self):
        got = self.read({"on": True, "providers": {
            "a": {"base": "http://api.x.com", "models": [{"id": "m"}]}, "b": {"base": "https://x.com/v1/", "models": [{"id": "m", "in": 1, "out": -1}, {"id": "a b"}, 5]},
            "C!": {"base": "https://x.com", "models": [{"id": "m"}]}}})
        self.assertEqual([(t.name, t.base, t.cost_in, t.cost_out) for t in got.targets], [("b/m", "https://x.com/v1", 1.0, None)])


class Money(unittest.TestCase):
    def spent(self, day=dt.date(2026, 12, 30)):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.now = day
        return outside.Spent(Path(folder.name) / "outside-spent.json", lambda: self.now)

    def test_limits_hold_and_start_again(self):
        s, rules = self.spent(), outside.Rules(day_usd=1, month_usd=1.5, day_requests=3)
        self.assertIsNone(s.reserve(0.7, rules))
        self.assertIn("$0.30 of today's $1.00 are left", s.reserve(0.4, rules))
        s.settle(0.7, 0.2)
        self.assertIsNone(s.reserve(0.4, rules))
        self.assertAlmostEqual(s.state()["dayUSD"], 0.6)
        self.assertIsNone(s.reserve(0.1, rules))
        self.assertIn("limit of 3 requests", s.reserve(0, rules))
        self.now = dt.date(2026, 12, 31)
        self.assertIn("of this month's $1.50", s.reserve(0.9, rules))
        self.now = dt.date(2027, 1, 1)
        self.assertIsNone(s.reserve(0.9, rules))

    def test_midnight_between_question_and_answer(self):
        s, rules = self.spent(), outside.Rules(day_usd=1, month_usd=10)
        s.reserve(0.8, rules)
        self.now = dt.date(2026, 12, 31)
        self.assertIsNone(s.reserve(0.9, rules))
        s.settle(0.8, 0.1, dt.date(2026, 12, 30))
        self.assertEqual((s.state()["dayUSD"], s.state()["monthUSD"]), (0.9, 1.0))
        self.now = dt.date(2027, 1, 1)
        s.reserve(0.5, rules)
        s.settle(0.9, 0.1, dt.date(2026, 12, 31))
        self.assertEqual((s.state()["dayUSD"], s.state()["monthUSD"]), (0.5, 0.5))

    def test_other_scripts_and_thinking_count_in_full(self):
        there = outside.Outside(None)
        target = outside.Target("openai", "m", "https://api.openai.com/v1", cost_in=1.0, cost_out=0.0)
        for text in ("\u4f60\u597d\u4e16\u754c" * 5000, "\U0001f600" * 5000, "word " * 5000):
            body = talk(text)
            _, usd = there.most(target, body, auto.read_request(body), outside.Rules())
            self.assertGreater(usd * 1e6, len(text) * (1 if not text.isascii() else 0.3), text[:4])

    def test_many_at_once_never_pass_the_limit(self):
        s, rules, passed = self.spent(), outside.Rules(day_usd=1, month_usd=10, day_requests=1000), []
        users = [threading.Thread(target=lambda: [passed.append(1) for _ in range(5) if s.reserve(0.1, rules) is None]) for _ in range(8)]
        [u.start() for u in users]
        [u.join() for u in users]
        self.assertEqual(len(passed), 10 if s.state()["dayUSD"] <= 1 else 0)

    def test_a_record_that_cannot_be_read_stops_everything(self):
        s = self.spent()
        for text in ("{", "[]", '{"day": 5}', '{"day":"2026-12-30","dayUSD":"0","dayRequests":0,"month":"2026-12","monthUSD":0}'):
            s.path.write_text(text, encoding="utf-8")
            self.assertIn("cannot be read", s.reserve(0, outside.Rules()), text)


@unittest.skipUnless(sys.platform == "win32", "Windows Credential Manager")
class CredentialManager(unittest.TestCase):
    def run_it(self, *words, text="") -> dict:
        done = subprocess.run([sys.executable, "-I", "-B", str(ROOT / "scripts" / "auto_outside.py"), *words], input=text, capture_output=True, text=True, timeout=30)
        self.assertNotIn(FAKE_KEY, done.stdout + done.stderr)
        return json.loads(done.stdout)

    def test_a_key_is_kept_with_its_address_and_never_shown(self):
        name = f"selftest-{os.getpid()}"
        keys = outside.Keys()
        self.addCleanup(keys.delete, name)
        self.assertEqual(self.run_it("key-set", name, text=json.dumps({"origin": "https://API.example.com/v1", "key": f" {FAKE_KEY}\n"})), {"ok": True})
        self.assertEqual(self.run_it("keys", name, "nobody"), {name: "https://api.example.com:443", "nobody": None})
        self.assertEqual(keys.key(name, "https://api.example.com:443"), FAKE_KEY)
        for other in ("https://evil.example.com:443", "http://api.example.com:80", "https://api.example.com:444", ""):
            self.assertIsNone(keys.key(name, other), other)
        self.assertEqual(self.run_it("key-delete", name), {"ok": True})
        self.assertIsNone(keys.origin(name))

    def test_what_is_not_a_key_is_refused(self):
        for data in ({"origin": "https://x.com", "key": "short"}, {"origin": "https://x.com", "key": "two words here"}, {"origin": "http://x.com", "key": FAKE_KEY}, {}):
            self.assertFalse(self.run_it("key-set", "selftest-bad", text=json.dumps(data))["ok"], data)


class Provider(BaseHTTPRequestHandler):
    """A stand-in outside provider, and with another port the router of this PC."""
    protocol_version = "HTTP/1.1"
    seen: list
    mode: dict

    def log_message(self, *_a):
        pass

    def reply(self, status, data, kind="application/json", **headers):
        body = data if isinstance(data, bytes) else json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        for k, v in headers.items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/models":
            args = ["llama-server.exe", "--ctx-size", str(self.mode.get("context", 8192)), "--model", "C:\\none.gguf"]
            return self.reply(200, {"data": [{"id": "small", "status": {"value": self.mode.get("small", "loaded"), "args": args}}]})
        self.reply(200, {"data": [{"id": "m1", "context_length": 1000, "pricing": {"prompt": "0.000001", "completion": "-1"}}, {"id": "bad id"}]})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.seen.append((self.path, dict(self.headers), body))
        if "grammar" in body:
            return self.reply(200, {"choices": [{"message": {"content": self.mode.get("judge", "yes")}}]})
        if self.mode.get("status"):
            return self.reply(self.mode["status"], {"error": {"message": f"bad key {self.headers.get('Authorization', '').split(' ')[-1]}"}}, Location="http://127.0.0.1:1/")
        usage = {"prompt_tokens": 1000, "completion_tokens": 100, "prompt_tokens_details": {"cached_tokens": 900}}
        if not body.get("stream"):
            return self.reply(200, {"model": body["model"], "choices": [{"message": {"content": self.mode["name"]}}], "usage": usage})
        events = [{"choices": [{"delta": {"content": self.mode["name"]}}], "usage": None}, {"choices": [], "usage": usage}]
        if self.mode.get("cut"):
            return self.reply(200, b"data: " + json.dumps(events[0]).encode() + b"\n\n", "text/event-stream")
        self.reply(200, b"".join(b"data: " + json.dumps(e).encode() + b"\n\n" for e in events) + b"data: [DONE]\n\n", "text/event-stream")


def start(name: str) -> tuple[ThreadingHTTPServer, list, dict]:
    seen, mode = [], {"name": name}
    server = ThreadingHTTPServer(("127.0.0.1", 0), type("P", (Provider,), {"seen": seen, "mode": mode}))
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True).start()
    return server, seen, mode


class ThroughTheServer(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.far, self.sent, self.mode = start("outside")
        self.near, self.local, self.here = start("here")
        self.base = f"http://127.0.0.1:{self.far.server_address[1]}/v1"
        self.rules(kinds=["coding"])
        self.auto = auto.Auto(f"http://127.0.0.1:{self.near.server_address[1]}", [], self.root / "auto-model.json", self.root / "log.jsonl")
        self.auto.outside.keys = FakeKeys({"openai": (outside.origin_of(self.base), FAKE_KEY)})
        self.server = auto.serve(self.auto, 0)
        self.server.daemon_threads = False  # closing waits for the last request, which still writes into the folder
        threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True).start()
        tested = unittest.mock.patch.dict(auto.JUDGES, {"small": 2})
        tested.start()
        self.addCleanup(tested.stop)
        for s in (self.server, self.far, self.near):
            self.addCleanup(s.server_close)
            self.addCleanup(s.shutdown)

    def rules(self, on=True, models=None, **rules):
        rules = {"dayUSD": 5, **rules}
        data = {"on": on, "providers": {"openai": {"base": self.base, "models": models or [{"id": "big", "context": 200000, "in": 2, "out": 10}]}}, "rules": rules}
        path = self.root / "outside.json"
        path.write_text(json.dumps(data), encoding="utf-8")
        os.utime(path, ns=(time.time_ns(), time.time_ns()))

    def ask(self, body: dict, path="/v1/chat/completions") -> tuple[int, str, dict]:
        con = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=20)
        try:
            con.request("POST", path, json.dumps(body), {"Content-Type": "application/json"})
            reply = con.getresponse()
            return reply.status, reply.read().decode(), dict(reply.getheaders())
        finally:
            con.close()

    def who(self, body: dict) -> str:
        status, text, _ = self.ask(body)
        self.assertEqual(status, 200, text)
        return json.loads(text)["choices"][0]["message"]["content"]

    def row(self) -> dict:
        """The latest entry. It is written just after the client has its answer."""
        end = time.monotonic() + 5
        while not self.auto.recent and time.monotonic() < end:
            time.sleep(0.01)
        return self.auto.recent[0]

    def stays(self) -> str:
        end = time.monotonic() + 2
        while not self.row().get("stays") and time.monotonic() < end:
            time.sleep(0.01)
        return self.row().get("stays") or ""

    def test_the_rules_send_it_out_with_the_key_and_without_the_rest(self):
        self.assertEqual(self.who(talk(user="King", min_p=0.1, temperature=0.3, cache_prompt=True, max_tokens=500)), "outside")
        path, headers, body = self.sent[0]
        self.assertEqual((path, headers["Authorization"], body["model"], body["max_completion_tokens"]), ("/v1/chat/completions", f"Bearer {FAKE_KEY}", "big", 500))
        self.assertEqual(set(body), {"messages", "model", "max_completion_tokens"})
        row = self.row()
        self.assertEqual((row["where"], row["model"], row["tokens"], row["usd"]), ("outside", "openai/big", (1000, 100, 900), 0.003))
        self.assertAlmostEqual(self.auto.outside.spent.state()["dayUSD"], 0.003)
        log = (self.root / "log.jsonl").read_text(encoding="utf-8")
        self.assertNotIn("main.py", log)
        self.assertNotIn(FAKE_KEY, log + (self.root / "outside-spent.json").read_text(encoding="utf-8"))

    def test_other_tasks_stay(self):
        self.assertEqual(self.who(talk("Who won the cup?")), "here")
        self.rules(on=False, kinds=["coding"])
        self.assertEqual(self.who(talk()), "here")
        self.assertEqual(self.sent, [])

    def test_what_must_not_leave_stays(self):
        self.rules(kinds=["coding"], never=["Contoso"])
        image = [{"type": "text", "text": "Fix the bug in main.py"}, {"type": "image_url", "image_url": {"url": "data:,x"}}]
        self.here["context"] = 65536
        for body, why in ((talk("Fix the bug in contoso.py for Contoso"), "never list"), (talk('Fix main.py: password = "hunter2hunter2"'), "password")):
            self.assertEqual(self.who(body), "here")
            self.assertIn(why, self.stays())
        self.rules(kinds=["coding", "vision"])
        self.assertEqual(self.ask({"messages": [{"role": "user", "content": image}]})[0], 400)
        self.rules(kinds=["coding"], dayUSD=0.0001)
        self.assertEqual(self.who(talk()), "here")
        self.assertIn("could cost up to", self.stays())
        self.rules(kinds=["coding"], models=[{"id": "big", "in": 2}])
        self.assertEqual(self.who(talk()), "here")
        self.assertIn("no price", self.stays())
        self.auto.outside.keys = FakeKeys({"openai": ("https://api.openai.com:443", FAKE_KEY)})
        self.rules(kinds=["coding"])
        self.assertEqual(self.who(talk()), "here")
        self.assertIn("no key is saved", self.stays())
        self.assertEqual(self.sent, [])

    def test_a_model_picked_by_name_follows_the_same_rules(self):
        self.assertEqual(self.who(talk("Who won the cup?", model="openai/big")), "outside")
        status, text, _ = self.ask(talk("my key is ghp_" + "a" * 36, model="openai/big"))
        self.assertEqual((status, "was not sent" in text), (400, True))
        self.assertEqual(self.ask(talk(model="openai/other"))[0], 400)
        self.rules(on=False)
        self.assertEqual(self.ask(talk(model="openai/big"))[0], 400)
        self.assertEqual((len(self.sent), self.local), (1, []))

    def test_a_chat_that_began_here_stays_and_one_that_went_out_goes_on_there(self):
        hello, answer = {"role": "user", "content": "hello"}, {"role": "assistant", "content": "hi"}
        self.assertEqual(self.who(talk("Fix main.py", hello, answer)), "here")
        self.assertIn("began on this PC", self.stays())
        self.assertEqual(self.who(talk()), "outside")
        first = {"role": "user", "content": "Fix the bug in main.py"}
        self.assertEqual(self.who(talk("Thanks! Who won?", first, answer)), "outside")
        other = {"role": "user", "content": "Fix the bug in main.py", "x": 1}
        self.assertEqual(self.who(talk("Now main.py again", {"role": "user", "content": "private"}, answer, other)), "here")

    def test_the_users_description_is_asked_of_a_model_here(self):
        self.rules(wish="Only hard questions about physics")
        self.assertEqual(self.who(talk("Explain entropy")), "outside")
        asked = self.local[0][2]
        self.assertIn("Only hard questions about physics", asked["messages"][1]["content"])
        self.here["judge"] = "no"
        self.assertEqual(self.who(talk("My diary")), "here")
        self.assertIn("does not match your description", self.stays())
        for odd in ("", "Yes, because", "maybe", None):
            self.here["judge"] = odd
            self.assertEqual(self.who(talk(f"A question {odd}")), "here", odd)
        self.here["judge"] = "yes"
        self.assertEqual(self.who(talk("entropy " * 3100)), "here")
        self.assertIn("too long", self.stays())
        self.assertEqual(len(self.sent), 1)

    def test_a_model_that_was_not_tested_for_it_is_never_asked(self):
        self.rules(wish="Only hard questions about physics")
        with unittest.mock.patch.dict(auto.JUDGES, clear=True):
            self.assertEqual(self.who(talk("Explain entropy")), "here")
        self.assertIn("models tested for it", self.stays())
        self.assertFalse([body for _, _, body in self.local if "grammar" in body])
        self.here["small"] = "unloaded"     # with nothing loaded the tested one is loaded for it
        self.assertEqual(self.who(talk("Explain entropy")), "outside")

    def test_the_whole_chat_is_compared_not_only_its_last_question(self):
        self.rules(wish="Only physics", whenLocalCannot=True)
        self.here["context"] = 16
        self.ask(talk("Explain entropy", {"role": "user", "content": "My divorce diary"}, {"role": "assistant", "content": "ok"}))
        self.assertTrue(self.local and all("divorce diary" in q[2]["messages"][1]["content"] for q in self.local))

    def test_when_no_model_here_can(self):
        long = talk("word " * 40_000)
        self.assertEqual(self.ask(long)[0], 400)
        self.rules(whenLocalCannot=True)
        self.assertEqual(self.who(long), "outside")
        self.assertEqual(self.who(talk("Who won?")), "here")

    def test_an_error_out_there_is_answered_here_and_the_key_is_not_repeated(self):
        for status in (401, 429, 500, 302):
            self.mode["status"] = status
            self.assertEqual(self.who(talk(f"Fix main.py {status}")), "here")
            self.assertIn(f"({status})", self.stays())
        got = self.ask(talk(model="openai/big"))
        self.assertEqual(got[0], 502)
        self.assertNotIn(FAKE_KEY, got[1])
        end = time.monotonic() + 5      # what was held back is given back just after the answer
        while self.auto.outside.spent.state()["dayUSD"] and time.monotonic() < end:
            time.sleep(0.01)
        self.assertAlmostEqual(self.auto.outside.spent.state()["dayUSD"], 0)
        self.far.shutdown()
        self.far.server_close()
        self.assertEqual(self.who(talk("Fix main.py now")), "here")
        self.assertIn("does not answer", self.stays())

    def test_a_stream_passes_and_its_count_only_when_asked_for(self):
        status, text, headers = self.ask(talk(stream=True))
        self.assertEqual((status, headers["X-Super-Ultra-Model"], self.sent[0][2]["stream_options"]), (200, "openai/big", {"include_usage": True}))
        self.assertIn("[DONE]", text)
        self.assertNotIn("prompt_tokens", text)
        self.assertEqual(self.row()["tokens"], (1000, 100, 900))
        self.assertIn("prompt_tokens", self.ask(talk("Fix a.py", stream=True, stream_options={"include_usage": True}))[1])

    def test_a_stopped_answer_counts_in_full(self):
        self.mode["cut"] = True
        self.ask(talk(stream=True))
        row = self.row()
        self.assertGreater(row["usd"], 0.08)        # 8,192 tokens at $10 a million, not the few that arrived
        self.assertIsNone(row["tokens"])

    def test_tools_that_cost_extra_and_files_do_not_go(self):
        tools = [{"type": "function", "function": {"name": "f"}}, {"type": "web_search"}]
        self.rules(kinds=["coding", "general"])
        self.assertEqual(self.who(talk(tools=tools)), "outside")
        self.assertEqual(self.sent[0][2]["tools"], tools[:1])
        self.assertTrue(self.row()["where"])     # its entry is there before the next question
        self.assertEqual(self.who(talk([{"type": "text", "text": "Fix main.py"}, {"type": "file", "file": {"file_data": "x"}}])), "here")
        self.assertIn("only text and images", self.stays())

    def test_the_router_of_openrouter_gets_the_price_limit(self):
        target = outside.Target("openrouter", "a/b", "https://openrouter.ai/api/v1", cost_in=1.0, cost_out=2.0)
        self.assertEqual(self.auto.outside.request(target, talk(), 9)["provider"], {"max_price": {"prompt": 1.0, "completion": 2.0}, "data_collection": "deny"})

    def test_explain_sends_nothing(self):
        status, text, _ = self.ask(talk(), "/auto/explain")
        got = json.loads(text)
        self.assertEqual((status, got["where"], got["model"]), (200, "outside", "openai/big"))
        self.assertGreater(got["mostUSD"], 0)
        self.assertEqual(json.loads(self.ask(talk("Who won?"), "/auto/explain")[1])["where"], "here")
        self.assertEqual((self.sent, self.local, len(self.auto.recent)), ([], [], 0))

    def test_the_load_button_goes_through_the_guard(self):
        self.assertEqual(self.ask({"model": "small"}, "/auto/load")[:2], (200, '{"ok": false}'))     # one at a time: not the guard's job
        for body in ({"model": "none"}, {"model": 5}, {}):
            self.assertEqual(self.ask(body, "/auto/load")[0], 400)
        (self.root / "ready-models.json").write_text('{"mode": "auto"}', encoding="utf-8")
        self.assertEqual(self.ask({"model": "small"}, "/auto/load")[:2], (200, '{"ok": true}'))

    def test_the_list_names_outside_models_only_while_they_are_on(self):
        def names():
            con = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=10)
            self.addCleanup(con.close)
            con.request("GET", "/v1/models")
            return [m["id"] for m in json.loads(con.getresponse().read())["data"]]
        self.assertEqual(names(), ["super-ultra-auto", "openai/big"])
        self.rules(on=False)
        self.assertEqual(names(), ["super-ultra-auto"])

    def test_the_list_of_a_provider(self):
        self.assertEqual(outside.list_models(self.base, None), [{"id": "m1", "context": 1000, "vision": False, "in": 1.0, "out": None}])


if __name__ == "__main__":
    unittest.main()
