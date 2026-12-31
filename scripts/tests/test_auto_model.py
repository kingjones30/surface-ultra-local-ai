"""The Auto model: its rules, and its server in front of a stand-in router (no engine, no model, no network)."""
from __future__ import annotations

import http.client
import json
import socket
import struct
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import auto_model as auto  # noqa: E402

IMAGE = {"type": "image_url", "image_url": {"url": "data:image/png;base64," + "A" * 400_000}}


def need(text="hello", **more) -> auto.Need:
    return auto.read_request({"messages": [{"role": "user", "content": text}], **more})


def model(mid: str, **more) -> auto.Model:
    return auto.Model(**{"id": mid, "vision": False, "context": 131072, "memory": 30, **more})


SMALL = model("small", memory=7, vision=True)
BIG = model("big", guided=19 / 23, agent=17 / 23, measured=True)
SEES = model("sees", vision=True, guided=16 / 23, measured=True)
WEAK = model("weak", guided=10 / 23, measured=True)


def live(m: auto.Model) -> auto.Model:
    return auto.dataclasses.replace(m, live=True)


class ReadRequest(unittest.TestCase):
    def test_kinds(self):
        for text, kind in (("What is the capital of France?", "general"), ("Fix the bug in main.py", "coding"),
                           ("Why?\n```\nx = 1\n```", "coding"), ("Compare rail with road and list the trade-offs", "reasoning"),
                           ("a class act of a movie", "coding"), ("x " * 100_000, "long")):
            self.assertEqual(need(text).kind, kind, text[:40])

    def test_image_data_is_not_counted_as_text(self):
        got = auto.read_request({"messages": [{"role": "user", "content": [{"type": "text", "text": "What is this?"}, IMAGE]}]})
        self.assertEqual((got.kind, got.vision, got.heavy), ("vision", True, False))
        self.assertLess(got.tokens, 4_000)

    def test_tools_make_it_heavy_and_count_as_text(self):
        got = need("hi", tools=[{"type": "function", "function": {"name": "read", "description": "d" * 70_000}}])
        self.assertTrue(got.heavy)
        self.assertGreater(got.tokens, 20_000)

    def test_only_the_last_question_says_what_kind_it_is(self):
        got = auto.read_request({"messages": [{"role": "user", "content": "Fix main.py"}, {"role": "assistant", "content": "Done."},
                                              {"role": "user", "content": "Thanks, and who won?"}]})
        self.assertEqual((got.kind, got.ongoing), ("general", True))

    def test_the_chat_mark_does_not_hold_the_text(self):
        self.assertNotIn("secret", need("secret").chat)
        self.assertNotEqual(auto.read_request({"messages": [{"role": "user", "content": "a"}]}, b"1").chat,
                            auto.read_request({"messages": [{"role": "user", "content": "a"}]}, b"2").chat)

    def test_odd_messages_do_not_break_it(self):
        for content in (None, 5, [None, {"type": "text"}, "x"], {"a": 1}, "\ud800"):
            auto.read_request({"messages": [{"role": "user", "content": content}, "text", None], "max_tokens": "many"})


class Choose(unittest.TestCase):
    def pick(self, models, n, **more) -> str:
        return auto.choose(models, n, **more).model.id

    def test_a_loaded_model_that_is_good_enough_stays(self):
        plain = live(model("plain"))
        self.assertEqual(self.pick([plain, BIG], need("Fix the bug in main.py")), "plain")
        self.assertEqual(self.pick([live(SMALL), BIG], need("Who won?")), "small")

    def test_a_small_loaded_model_gives_way_for_coding_and_tools(self):
        self.assertEqual(self.pick([live(SMALL), WEAK, BIG], need("Fix the bug in main.py")), "big")
        self.assertEqual(self.pick([live(SMALL), WEAK, BIG], need("hi", tools=[{}])), "big")
        self.assertEqual(self.pick([live(SMALL), WEAK], need("Fix the bug in main.py")), "small", "nothing better to load")

    def test_a_chat_under_way_does_not_swap_for_quality(self):
        going = auto.dataclasses.replace(need("Fix the bug in main.py"), ongoing=True)
        self.assertEqual(self.pick([live(SMALL), BIG], going), "small")

    def test_a_chat_keeps_its_model(self):
        self.assertEqual(self.pick([live(SMALL), live(BIG)], need("Fix main.py"), bound="small"), "small")
        self.assertEqual(self.pick([live(SEES), BIG], need("Fix main.py"), bound="big"), "sees", "another good one is loaded: no swap")
        self.assertEqual(self.pick([live(SMALL), SEES, BIG], need("Fix main.py"), bound="sees"), "sees", "a swap is needed: back to its own")
        self.assertEqual(self.pick([SMALL, BIG], need("Fix main.py"), bound="small"), "big", "a small one is not loaded again for this")

    def test_an_image_needs_a_model_that_sees(self):
        look = auto.read_request({"messages": [{"role": "user", "content": [IMAGE]}]})
        got = auto.choose([live(BIG), SMALL, SEES], look)
        self.assertEqual(got.model.id, "sees")
        self.assertIn("cannot read images", got.reason)
        with self.assertRaisesRegex(auto.NoModel, "image"):
            auto.choose([live(BIG)], look)

    def test_a_long_chat_needs_the_room(self):
        n = need("x " * 100_000)
        self.assertEqual(self.pick([live(model("short", context=32768)), BIG], n), "big")
        with self.assertRaisesRegex(auto.NoModel, "32,768"):
            auto.choose([live(model("short", context=32768))], n)

    def test_nothing_loaded_takes_the_best_measured(self):
        self.assertEqual(self.pick([SMALL, model("plain"), SEES, BIG, WEAK], need()), "big")

    def test_a_twin_without_its_own_score_comes_second(self):
        twin = auto.dataclasses.replace(BIG, id="big-thinking", measured=False, thinks=True)
        self.assertEqual(self.pick([BIG, twin], need("Fix main.py")), "big")
        self.assertEqual(self.pick([BIG, twin], need("Prove it step by step")), "big-thinking")

    def test_a_failed_model_is_the_last_resort(self):
        broken = auto.dataclasses.replace(BIG, failed=True)
        self.assertEqual(self.pick([broken, WEAK], need()), "weak")
        self.assertEqual(self.pick([broken], need()), "big")

    def test_the_users_own_choice_wins_when_a_model_has_to_load(self):
        self.assertEqual(self.pick([BIG, SEES], need("Fix main.py"), prefer={"coding": "sees"}), "sees")

    def test_no_model(self):
        with self.assertRaisesRegex(auto.NoModel, "Download"):
            auto.choose([], need())


class Catalog(unittest.TestCase):
    def test_the_real_catalog(self):
        known = auto.read_recipes([ROOT / "recipes" / "catalog.json", ROOT / "missing.json"])
        self.assertLessEqual(set(auto.JUDGES), set(known))
        self.assertGreater(len(known), 30)
        full, small = known["kat-coder-v2.5-dev-fast"], known["qwen3.6-35b-a3b-fast"]
        self.assertAlmostEqual(full["guided"], 21 / 23)
        self.assertAlmostEqual(small["guided"], 19 / 23, msg="from its measured 32 GB edition")
        self.assertEqual((full["measured"], small["measured"]), (True, False))
        self.assertAlmostEqual(known["ornith-1.5-35b-thinking"]["guided"], 19 / 23, msg="the same file as its original")

    def test_models_come_from_the_routers_list(self):
        row = {"id": "a", "status": {"value": "loaded", "args": ["llama-server.exe", "--ctx-size", "65536", "--mmproj", "x", "--reasoning",
                                                                "off", "--model", "C:\\none.gguf"]}}
        cached = {"id": "owner/name", "status": {"value": "unloaded", "args": ["llama-server.exe", "--hf-repo", "owner/name"]}}
        got = auto.read_models({"data": [row, cached, {"id": "b"}, None]}, {"a": {"memory": 12.0, "guided": None, "agent": None}})
        self.assertEqual(got, [auto.Model("a", True, 65536, True, False, False, 12.0, needs=3.0)])


class Router(BaseHTTPRequestHandler):
    """Lists three models and answers a chat with the id it was asked for."""
    protocol_version = "HTTP/1.1"
    state: dict = {}

    def log_message(self, *_args):
        pass

    def send(self, status, data):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        rows = []
        for mid, context in (("big", "131072"), ("short", "16384"), ("other", "65536")):
            rows.append({"id": mid, "status": {"value": "loaded" if mid in self.state["loaded"] else "unloaded",
                                               "args": ["x", "--model", "none.gguf", "--ctx-size", context]}})
        self.send(200, {"data": rows})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.state["asked"].append((self.path, body))
        mid = body["model"]
        if mid in self.state["broken"]:
            return self.send(500, {"error": {"message": f"model {mid} failed to load"}})
        if mid in self.state["full"]:
            return self.send(400, {"error": {"type": "exceed_context_size_error", "message": "too long"}})
        if not body.get("stream"):
            return self.send(200, {"model": mid})
        if self.state["slow"]:
            try:  # reading a long prompt: nothing to write yet, so only the closed connection says that the user left
                self.connection.settimeout(10)
                self.state["left"] = self.connection.recv(1) == b""
            except OSError:
                self.state["left"] = True
            self.state["over"].set()
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        for piece in (b"data: 1\n\n", b"data: 2\n\n"):
            self.wfile.write(b"%x\r\n%s\r\n" % (len(piece), piece))
            self.wfile.flush()
            if piece.startswith(b"data: 1"):
                self.state["go"].wait(10)
        self.wfile.write(b"0\r\n\r\n")


class Server(unittest.TestCase):
    def setUp(self):
        self.state = {"loaded": {"short"}, "asked": [], "broken": set(), "full": set(), "slow": False,
                      "go": threading.Event(), "over": threading.Event(), "left": False}
        self.router = ThreadingHTTPServer(("127.0.0.1", 0), type("R", (Router,), {"state": self.state}))
        self.router.daemon_threads = True
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        folder = Path(self.tmp.name)
        catalog = folder / "catalog.json"
        catalog.write_text(json.dumps({"recipes": [
            {"id": "big", "memoryGB": 30, "builder": {"guided": {"score": "19 of 23"}}}, {"id": "short", "memoryGB": 20},
            {"id": "other", "memoryGB": 25}]}), encoding="utf-8")
        self.log = folder / "auto-model.jsonl"
        self.config = folder / "auto-model.json"
        self.auto = auto.Auto(f"http://127.0.0.1:{self.router.server_address[1]}", [catalog], self.config, self.log)
        self.server = auto.serve(self.auto, 0)
        self.port = self.server.server_address[1]
        for server in (self.router, self.server):
            threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
            self.addCleanup(server.server_close)
            self.addCleanup(server.shutdown)

    def ask(self, body=None, method="POST", path="/v1/chat/completions", headers=None, raw=None):
        con = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        self.addCleanup(con.close)
        data = raw if raw is not None else json.dumps(body).encode() if body is not None else None
        con.request(method, path, data, headers or {})
        reply = con.getresponse()
        text = reply.read()
        return reply.status, json.loads(text) if text else None, reply

    def chat(self, text="hello", **more):
        return {"model": auto.AUTO_ID, "messages": [{"role": "user", "content": text}], **more}

    def test_the_loaded_model_answers_and_the_rest_of_the_request_is_untouched(self):
        body = self.chat("Say \u00e9 and \U0001f600", temperature=0.25, tools=[{"type": "function"}], reasoning_effort="low")
        status, answer, reply = self.ask(body)
        self.assertEqual((status, answer["model"], reply.getheader("X-Super-Ultra-Model")), (200, "short", "short"))
        path, sent = self.state["asked"][0]
        self.assertEqual((path, sent), ("/v1/chat/completions", {**body, "model": "short"}))
        self.assertEqual(list(sent), list(body), "the order stays, so the prompt cache does too")

    def test_a_model_asked_for_by_name_is_passed_through(self):
        self.assertEqual(self.ask({**self.chat(), "model": "other"})[1]["model"], "other")
        self.assertEqual(self.ask(method="GET", path="/auto/decisions")[1], {"decisions": []})

    def test_a_reply_arrives_piece_by_piece(self):
        con = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        self.addCleanup(con.close)
        con.request("POST", "/v1/chat/completions", json.dumps(self.chat(stream=True)))
        reply = con.getresponse()
        self.assertEqual(reply.getheader("Content-Type"), "text/event-stream")
        self.assertEqual(reply.read1(100), b"data: 1\n\n")  # the router holds the second piece back until this one is here
        self.state["go"].set()
        self.assertEqual(reply.read(), b"data: 2\n\n")
        con.request("GET", "/health")  # the same connection serves the next request
        self.assertEqual(json.loads(con.getresponse().read())["status"], "ok")

    def test_stop_before_the_first_word_stops_the_router_too(self):
        self.state["slow"] = True
        for reset in (False, True):
            self.state["asked"].clear()
            self.state["over"].clear()
            self.state["left"] = False
            con = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
            con.request("POST", "/v1/chat/completions", json.dumps(self.chat(stream=True)))
            while not self.state["asked"]:
                time.sleep(0.01)
            if reset:  # a program that ends in the middle: Windows cuts the connection without a goodbye
                con.sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("hh", 1, 0))
            con.close()
            self.assertTrue(self.state["over"].wait(5), f"reset={reset}")
            self.assertTrue(self.state["left"])

    def test_an_old_client_gets_a_plain_reply(self):
        self.state["go"].set()
        with socket.create_connection(("127.0.0.1", self.port), timeout=10) as raw:
            body = json.dumps(self.chat(stream=True)).encode()
            raw.sendall(b"POST /v1/chat/completions HTTP/1.0\r\nHost: 127.0.0.1:%d\r\nContent-Length: %d\r\n\r\n" % (self.port, len(body)) + body)
            reply = b""
            while piece := raw.recv(65536):
                reply += piece
        head, _, text = reply.partition(b"\r\n\r\n")
        self.assertNotIn(b"chunked", head)
        self.assertEqual(text, b"data: 1\n\ndata: 2\n\n")

    def test_a_chat_too_long_for_the_loaded_model_goes_to_a_larger_one_once(self):
        self.state["full"] = {"short"}
        status, answer, _ = self.ask(self.chat())
        self.assertEqual((status, answer["model"]), (200, "big"))
        self.assertEqual(self.ask(method="GET", path="/auto/decisions")[1]["decisions"][0]["insteadOf"], "short")
        self.state["full"] = {"short", "big", "other"}
        self.auto.not_coming()
        self.state["asked"].clear()
        status, answer, _ = self.ask(self.chat("another"))
        self.assertEqual((status, len(self.state["asked"])), (400, 2), "two tries, never more")
        self.state["asked"].clear()
        self.auto.not_coming()
        self.state["loaded"] = {"big"}
        status, answer, _ = self.ask(self.chat("a third"))
        self.assertEqual((status, len(self.state["asked"])), (400, 1), "no model has more room than this one")
        self.assertIn("Start a new chat", answer["error"]["message"])

    def test_a_model_that_does_not_load_is_replaced_once(self):
        self.state["loaded"], self.state["broken"] = set(), {"big"}
        self.assertEqual(self.ask(self.chat())[1]["model"], "other")
        self.state["broken"] = {"big", "other", "short"}
        self.auto.not_coming()  # as after the few seconds in which "other" would show up as loaded
        self.state["asked"].clear()
        status, answer, _ = self.ask(self.chat("another"))
        self.assertEqual((status, len(self.state["asked"])), (500, 2))
        self.assertIn("failed to load", answer["error"]["message"])

    def test_two_requests_at_once_wait_for_the_same_model(self):
        self.state["loaded"] = set()
        first = self.auto.pick(auto.read_request(self.chat("Fix main.py")))
        self.config.write_text(json.dumps({"prefer": {"general": "other"}}), encoding="utf-8")
        second = self.auto.pick(auto.read_request(self.chat("a title for this chat")))
        self.assertEqual((first.model.id, second.model.id), ("big", "big"))

    def test_the_log_says_why_but_never_what(self):
        self.ask(self.chat("my secret plan for main.py"))
        text = self.log.read_text(encoding="utf-8")
        self.assertNotIn("secret", text)
        row = json.loads(text)
        self.assertEqual((row["kind"], row["model"], row["loads"]), ("coding", "short", False))
        self.assertLess(row["ms"], 2000)

    def test_the_log_stays_small(self):
        self.log.write_bytes(b"x" * (auto.MAX_LOG + 1))
        self.ask(self.chat())
        self.assertLess(self.log.stat().st_size, 1000)

    def test_a_router_that_is_off(self):
        self.router.shutdown()
        self.router.server_close()
        status, answer, _ = self.ask(self.chat())
        self.assertEqual(status, 503)
        self.assertIn("Home page", answer["error"]["message"])

    def test_web_pages_are_refused(self):
        for headers, status in (({"Host": "evil.example"}, 421), ({"Host": f"evil.example:{self.port}"}, 421),
                                ({"Origin": "https://evil.example"}, 403), ({"Origin": "null"}, 403),
                                ({"Sec-Fetch-Site": "cross-site"}, 403), ({"Sec-Fetch-Site": "same-site"}, 403)):
            got, _, reply = self.ask(self.chat(), headers=headers)
            self.assertEqual(got, status, headers)
            self.assertIsNone(reply.getheader("Access-Control-Allow-Origin"))
            self.assertEqual(self.ask(method="GET", path="/auto/decisions", headers=headers)[0], status, headers)
        self.assertEqual(self.state["asked"], [])

    def test_a_refused_request_gets_its_answer_even_with_a_large_body(self):
        for _ in range(20):
            self.assertEqual(self.ask(raw=b"x" * 3_000_000, path="/v1/other")[0], 404)

    def test_bad_requests(self):
        for raw in (b"", b"{", b"[]", b'{"messages": 5}', b"[" * 200_000, b"\xff\xfe"):
            self.assertEqual(self.ask(raw=raw)[0], 400, raw[:20])
        self.assertEqual(self.ask(self.chat(), path="/v1/other")[0], 404)
        self.assertEqual(self.ask(self.chat(), headers={"Content-Length": str(auto.MAX_BODY + 1)})[0], 413)
        self.assertEqual(self.ask(raw=b"", headers={"Content-Length": "-1"})[0], 411)
        self.assertEqual(self.ask(raw=b"", headers={"Transfer-Encoding": "chunked"})[0], 411)
        self.assertEqual(self.state["asked"], [])

    def test_only_a_router_on_this_pc(self):
        for url in ("http://192.168.0.2:9930", "https://127.0.0.1:9930", "http://127.0.0.1", "file:///c:/x"):
            with self.assertRaises(ValueError):
                auto.Auto(url, [], None, None)


if __name__ == "__main__":
    unittest.main()
