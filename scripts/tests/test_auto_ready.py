"""Several models loaded at once: the memory rules, and the part that loads and unloads in front of a stand-in router."""
from __future__ import annotations

import dataclasses
import http.client
import json
import random
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import auto_memory as memory  # noqa: E402
import auto_ready as ready  # noqa: E402
from auto_memory import Held, Keep, Room, plan, relief  # noqa: E402


def room(chips=64.0, commit=64.0, total=64.0) -> Room:
    return Room(chips, total, commit, total)


class Plan(unittest.TestCase):
    def test_nothing_goes_while_there_is_room(self):
        self.assertEqual(plan(20, [Held("a", 10, 1)], room(40, 40), 8, 3).unload, ())

    def test_the_one_unused_for_longest_goes_first_and_only_as_many_as_needed(self):
        held = [Held("new", 10, 9), Held("old", 10, 1), Held("mid", 10, 5)]
        self.assertEqual(plan(20, held, room(20, 40), 8, 4).unload, ("old",))
        self.assertEqual(plan(30, held, room(20, 40), 8, 4).unload, ("old", "mid"))

    def test_the_number_of_models_counts_too(self):
        got = plan(1, [Held("a", 1, 1), Held("b", 1, 2)], room(), 8, 2)
        self.assertEqual((got.ok, got.unload, got.why), (True, ("a",), "number of models"))

    def test_the_commit_limit_counts_when_the_chips_are_free(self):
        self.assertEqual(plan(10, [Held("a", 9, 1)], room(chips=60, commit=15), 6, 4).unload, ("a",))

    def test_a_model_that_answers_never_goes(self):
        got = plan(20, [Held("a", 10, 1, busy=True), Held("b", 10, 2)], room(20, 40), 8, 4)
        self.assertEqual((got.unload, got.wait), (("b",), False))
        got = plan(20, [Held("a", 10, 1, busy=True)], room(20, 40), 8, 4)
        self.assertEqual((got.unload, got.wait), ((), True))

    def test_an_always_on_model_never_goes_for_another(self):
        got = plan(20, [Held("a", 10, 1, pinned=True)], room(20, 40), 8, 4)
        self.assertEqual((got.ok, got.unload), (False, ()))
        self.assertGreater(got.short, 0)

    def test_a_single_model_may_use_what_was_to_stay_free_but_not_the_last_of_it(self):
        self.assertTrue(plan(16, [Held("a", 5, 1)], room(15, 15), 8, 4).ok)
        self.assertFalse(plan(19, [Held("a", 5, 1)], room(15, 60), 8, 4).ok)
        self.assertFalse(plan(17, [Held("a", 5, 1)], room(60, 15), 8, 4).ok)     # Windows has promised the rest to others
        self.assertTrue(plan(17, [Held("a", 5, 1)], room(60, 16), 8, 4).ok)
        self.assertFalse(plan(25, [Held("a", 5, 1)], room(15, 15), 8, 4).ok)

    def test_relief_keeps_the_last_model_and_takes_always_on_ones_last(self):
        low = room(3, 30)
        self.assertIsNone(relief([Held("a", 9)], low, 8))
        self.assertIsNone(relief([Held("a", 9), Held("b", 9)], room(5, 30), 8))
        self.assertEqual(relief([Held("a", 9, 1, pinned=True), Held("b", 9, 2)], low, 8), "b")
        self.assertEqual(relief([Held("a", 9, 1, pinned=True), Held("b", 9, 2, busy=True)], low, 8), "a")
        self.assertIsNone(relief([Held("a", 9, 1, busy=True), Held("b", 9, 2, busy=True)], low, 8))


class Settings(unittest.TestCase):
    def read(self, text: str) -> Keep:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "ready-models.json"
            path.write_text(text, encoding="utf-8")
            return memory.read_keep(path)

    def test_missing_or_broken_means_one_at_a_time(self):
        self.assertEqual(memory.read_keep(None), Keep())
        for text in ("", "[]", "{", '{"mode":"all"}', '{"mode":5}'):
            self.assertEqual(self.read(text).mode, "one", text)

    def test_values_are_held_in_their_limits(self):
        got = self.read('{"mode":"auto","most":99,"leaveGB":0,"preload":false}')
        self.assertEqual((got.most, got.leave, got.preload), (8, memory.LEAST_FREE, False))
        got = self.read('{"mode":"auto","most":"x","leaveGB":true}')
        self.assertEqual((got.most, got.leave, got.preload), (3, None, True))

    def test_the_advice_grows_with_the_pc(self):
        self.assertEqual([memory.advised_leave(n) for n in (16, 32, 48, 64, 128)], [6.0, 6.0, 8.0, 10.7, 12.0])

    def test_need_follows_the_measured_points(self):
        row = {"fitGB": {"32768": 20.0, "131072": 26.0}, "memoryGB": 25}
        self.assertEqual([memory.need_at(row, c, 0) for c in (32768, 81920, 131072)], [20.0, 23.0, 26.0])
        self.assertEqual(memory.need_at({"memoryGB": 28}, 131072, 17), 28.0)
        self.assertEqual(memory.need_at(None, 131072, 10), 14.5)

    def test_the_readings_of_this_pc_make_sense(self):
        got = memory.read_room()
        if sys.platform != "win32":
            return self.assertIsNone(got)
        self.assertGreater(got.ram_total, 1)
        self.assertTrue(0 < got.ram <= got.ram_total and 0 < got.commit <= got.commit_total)


@dataclasses.dataclass
class Row:
    id: str
    needs: float
    live: bool = False
    settled: bool = True
    pinned: bool = False


class Pc:
    """A PC with a router: models that take memory while they are loaded, and a reading of what is free."""

    def __init__(self, rows: list[Row], total: float, load_seconds: float = 0.03):
        self.rows, self.total, self.load_seconds = {r.id: r for r in rows}, total, load_seconds
        self.lock = threading.Lock()
        self.other = 0.0            # what other programs take
        self.least = total
        self.answering: dict[str, int] = {r.id: 0 for r in rows}
        self.tokens: dict[str, int] = {r.id: 0 for r in rows}
        self.broken: set[str] = set()
        self.counters = 200         # how the router answers when it is asked for its counters
        self.cut = 0                # replies whose model was unloaded under them
        pc = self

        class Router(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_a):
                pass

            def reply(self, status, body: bytes):
                self.send_response(status)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                name = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)["model"][0]
                self.reply(pc.counters, f"llamacpp:prompt_tokens_total {pc.tokens[name]}\nllamacpp:requests_processing {pc.answering[name]}\n".encode())

            def do_POST(self):
                name = json.loads(self.rfile.read(int(self.headers["Content-Length"])))["model"]
                row = pc.rows[name]
                if self.path == "/models/load":
                    if name not in pc.broken:
                        with pc.lock:
                            row.live, row.settled = True, False
                            pc.least = min(pc.least, pc.free())
                        threading.Timer(pc.load_seconds, lambda: setattr(row, "settled", True)).start()
                else:
                    with pc.lock:
                        pc.cut += pc.answering[name]
                        row.live = False
                self.reply(200, b"{}")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Router)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, args=(0.02,), daemon=True).start()

    def free(self) -> float:
        return self.total - self.other - sum(r.needs for r in self.rows.values() if r.live)

    def room(self) -> Room:
        free = self.free()
        return Room(free, self.total, free + memory.EXTRA, self.total)

    def models(self) -> list[Row]:
        return [dataclasses.replace(r) for r in self.rows.values()]

    def loaded(self) -> set[str]:
        return {r.id for r in self.rows.values() if r.live}

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class Loading(unittest.TestCase):
    def pc(self, rows, total=60.0, keep=None, **more) -> tuple[Pc, ready.Ready]:
        pc = Pc(rows, total, **more)
        folder = tempfile.TemporaryDirectory()
        config = Path(folder.name) / "ready-models.json"
        config.write_text(json.dumps(keep or {"mode": "auto", "most": 4, "leaveGB": 6}), encoding="utf-8")
        self.addCleanup(folder.cleanup)
        self.addCleanup(pc.close)
        return pc, ready.Ready(("127.0.0.1", pc.server.server_address[1]), config, pc.models, pc.room, pause=0.005)

    def test_models_stay_until_the_room_is_needed(self):
        pc, r = self.pc([Row("a", 20), Row("b", 20), Row("c", 20)])
        for name in ("a", "b"):
            with r.using(name):
                self.assertTrue(r.prepare(name))
        self.assertEqual(pc.loaded(), {"a", "b"})
        self.assertTrue(r.prepare("c"))
        self.assertEqual(pc.loaded(), {"b", "c"})
        self.assertEqual([(e["what"], e["model"]) for e in reversed(r.events)], [("loaded", "a"), ("loaded", "b"), ("unloaded", "a"), ("loaded", "c")])

    def test_one_at_a_time_leaves_everything_to_the_router(self):
        pc, r = self.pc([Row("a", 20)], keep={"mode": "one"})
        self.assertTrue(r.prepare("a"))
        self.assertEqual((pc.loaded(), r.without_room(pc.models())), (set(), {}))

    def test_a_model_used_past_this_server_counts_as_used(self):
        pc, r = self.pc([Row("a", 20, live=True), Row("b", 20, live=True), Row("c", 20)])
        r.held()
        with r.using("b"):
            pass
        time.sleep(0.02)
        pc.tokens["a"] += 50
        r.held()
        r.prepare("c")
        self.assertEqual(pc.loaded(), {"a", "c"})

    def test_it_waits_for_a_reply_and_stops_when_the_client_leaves(self):
        pc, r = self.pc([Row("a", 40, live=True), Row("b", 40)])
        pc.answering["a"] = 1
        with self.assertRaises(ready.Gone):
            r.prepare("b", gone=lambda: True)
        threading.Timer(0.1, lambda: pc.answering.__setitem__("a", 0)).start()
        self.assertTrue(r.prepare("b"))
        self.assertEqual((pc.loaded(), pc.cut), ({"b"}, 0))

    def test_a_model_that_may_be_answering_is_left_alone(self):
        pc, r = self.pc([Row("a", 40, live=True), Row("b", 40)])
        pc.counters = 503       # nobody can say whether it is answering someone
        with self.assertRaises(ready.Gone):
            r.prepare("b", gone=lambda: True)
        self.assertEqual(pc.loaded(), {"a"})
        pc.counters = 501       # a router without counters: waiting would never end
        self.assertTrue(r.prepare("b"))
        self.assertEqual(pc.loaded(), {"b"})

    def test_too_large_is_said_and_a_broken_model_is_not_waited_for(self):
        pc, r = self.pc([Row("a", 80), Row("b", 10)])
        self.assertEqual(set(r.without_room(pc.models())), {"a"})
        with self.assertRaisesRegex(ready.NoRoom, "a needs about 80 GB, and 22 GB of memory are missing"):
            r.prepare("a")
        pc.broken.add("b")
        self.assertFalse(r.prepare("b"))

    def test_loading_ahead_never_unloads(self):
        pc, r = self.pc([Row("a", 30, live=True), Row("b", 30), Row("c", 10)])
        r.ahead(["b", "c", "nobody"])
        self.assertEqual(pc.loaded(), {"a", "c"})

    def test_another_program_takes_the_memory(self):
        pc, r = self.pc([Row("a", 10, live=True), Row("b", 10, live=True), Row("c", 10, live=True)])
        with r.using("a"):
            pass
        pc.answering["b"] = 1
        r.look()
        self.assertEqual(len(pc.loaded()), 3)
        pc.other = 28       # 2 GB left
        r.look()
        self.assertEqual(pc.loaded(), {"a", "b"})
        self.assertIn("memory got short", r.events[0]["why"])
        r.look()            # 12 GB are free again
        self.assertEqual(pc.loaded(), {"a", "b"})

    def test_a_model_that_leaves_while_the_list_is_read_is_not_there(self):
        pc, r = self.pc([Row("a", 20, live=True)])
        real = r.models

        def slow():
            rows, r.models = real(), real
            r.unload("a", "room for another one")
            return rows     # it was loaded when this was read
        r.models = slow
        self.assertFalse(r._there("a"))

    def test_many_requests_at_once_never_use_up_the_memory(self):
        rng = random.Random(7)
        rows = [Row(f"m{i}", gb) for i, gb in enumerate((8, 11, 15, 20, 26, 34))]
        pc, r = self.pc(rows, total=52.0, load_seconds=0.004)
        served, faults = [], []

        def user(seed: int) -> None:
            mine = random.Random(seed)
            for _ in range(8):
                name = f"m{mine.randrange(6)}"
                try:
                    with r.using(name):
                        self.assertTrue(r.prepare(name))
                        for _ in range(3):
                            self.assertTrue(pc.rows[name].live and pc.rows[name].settled, "unloaded under a request")
                            time.sleep(mine.random() * 0.002)
                    served.append(name)
                except Exception as problem:  # noqa: BLE001
                    faults.append(repr(problem))
        users = [threading.Thread(target=user, args=(rng.random(),)) for _ in range(8)]
        for u in users:
            u.start()
        for u in users:
            u.join(60)
        self.assertEqual(faults, [])
        self.assertEqual(len(served), 64)
        self.assertGreaterEqual(pc.least, 6 - 0.01)

    def test_what_the_app_is_told_holds_names_and_numbers(self):
        pc, r = self.pc([Row("a", 10, live=True, pinned=True), Row("b", 10)])
        got = r.state()
        self.assertEqual((got["mode"], got["leaveGB"], got["low"], [m["id"] for m in got["models"]]), ("auto", 6.0, False, ["a"]))
        json.dumps(got)

    def test_a_router_that_is_gone_is_an_error_the_server_knows(self):
        pc, r = self.pc([Row("a", 10)])
        pc.close()
        pc.close = lambda: None
        with self.assertRaises((OSError, http.client.HTTPException)):
            r.prepare("a")


if __name__ == "__main__":
    unittest.main()
