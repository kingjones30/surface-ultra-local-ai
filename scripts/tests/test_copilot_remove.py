"""Removing a recipe from Copilot (ice) touches only this app's own registration: the custom provider at this PC's
router. The user's own providers for other servers keep every model, even one with the same model id or name."""
from __future__ import annotations

import json
import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_copilot_security import SRC, load, make_db  # noqa: E402

ROUTER = "http://127.0.0.1:9930/v1"


def add_provider(con, pid, name, base_url, models, kind="custom"):
    con.execute("insert into model_providers (id, name, created_at, updated_at, type, settings_json, account_id)"
                " values (?,?,'t','t',?,?,NULL)", (pid, name, kind, json.dumps({"baseUrl": base_url})))
    for model in models:
        con.execute("insert into provider_models (id, provider_id, model_id, wire_model, display_name,"
                    " max_prompt_tokens, max_output_tokens, created_at, updated_at, supports_vision)"
                    " values (?,?,?,?,?,8192,1024,'t','t',0)", (f"{pid}::{model}", pid, model, model, model))


def models_of(db: Path) -> dict:
    con = sqlite3.connect(db)
    try:
        out = {pid: [] for (pid,) in con.execute("select id from model_providers")}
        for pid, model in con.execute("select provider_id, model_id from provider_models order by model_id"):
            out.setdefault(pid, []).append(model)
        return out
    finally:
        con.close()


class CopilotRemoveTests(unittest.TestCase):
    def setUp(self) -> None:
        self.mod = load()
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.db = Path(self._tmp.name) / "data.db"
        make_db(self.db)
        env = mock.patch.dict(os.environ, {"SURFACE_ULTRA_ROUTERPORT": "9930"})
        env.start()
        self.addCleanup(env.stop)

    def run_main(self, *args: str) -> int:
        with mock.patch.object(sys, "argv", [str(SRC), *args, "--db", str(self.db)]):
            return self.mod.main()

    def register(self, name: str, model: str, *extra: str) -> str:
        self.assertEqual(self.run_main("--name", name, "--model", model, "--display", name, *extra), 0)
        con = sqlite3.connect(self.db)
        try:
            return con.execute("select id from model_providers where name=?", (name,)).fetchone()[0]
        finally:
            con.close()

    def test_ice_leaves_other_servers_alone_and_drops_only_that_model(self) -> None:
        own = self.register("Qwen3 8B", "qwen3-8b", "--base-url", ROUTER)
        con = sqlite3.connect(self.db)
        add_provider(con, "ollama", "Ollama", "http://localhost:11434/v1", ["qwen3-8b", "llama3"])
        add_provider(con, "byok", "My key", "https://api.example.com/v1", ["qwen3-8b"])
        add_provider(con, "same-name", "Qwen3 8B", "http://127.0.0.1:11434/v1", ["qwen3-8b"])
        add_provider(con, "builtin", "Built in", ROUTER, ["qwen3-8b"], kind="builtin")
        con.execute("insert into provider_models (id, provider_id, model_id, wire_model, display_name, created_at,"
                    " updated_at, supports_vision) values (?,?,?,?,?,'t','t',0)",
                    (f"{own}::other", own, "other", "other", "Other"))
        con.commit()
        con.close()
        before = models_of(self.db)

        # what Add-Copilot-Provider.ps1 -Remove runs: --name and --model, no --base-url
        self.assertEqual(self.run_main("--remove", "--name", "Qwen3 8B", "--model", "qwen3-8b"), 0)
        after = models_of(self.db)
        self.assertEqual(after[own], ["other"])
        for pid in ("ollama", "byok", "same-name", "builtin"):
            self.assertEqual(after[pid], before[pid], pid)

        # the last model goes, and the empty provider with it
        con = sqlite3.connect(self.db)
        try:
            removed = self.mod.remove_providers(con, name="Qwen3 8B", model="other")
            con.commit()
        finally:
            con.close()
        self.assertEqual([(r["id"], r["provider"]) for r in removed], [(own, True)])
        after = models_of(self.db)
        self.assertNotIn(own, after)
        for pid in ("ollama", "byok", "same-name", "builtin"):
            self.assertEqual(after[pid], before[pid], pid)

    def test_model_only_removal_never_reaches_another_server(self) -> None:
        con = sqlite3.connect(self.db)
        add_provider(con, "ollama", "Ollama", "http://localhost:11434/v1", ["qwen3-8b", "llama3"])
        con.commit()
        con.close()
        before = self.db.read_bytes()
        self.assertEqual(self.run_main("--remove", "--model", "qwen3-8b"), 0)
        self.assertEqual(self.db.read_bytes(), before)
        self.assertEqual(list(Path(self._tmp.name).glob("data.db.backup-*")), [])

    def test_remove_follows_the_router_port_from_the_settings(self) -> None:
        with mock.patch.dict(os.environ, {"SURFACE_ULTRA_ROUTERPORT": "9931"}):
            self.assertEqual(self.mod.router_base_url(), "http://127.0.0.1:9931/v1")
            own = self.register("Tiny", "tiny")  # no --base-url: the router from the settings
            con = sqlite3.connect(self.db)
            add_provider(con, "old-port", "Tiny", ROUTER, ["tiny"])
            con.commit()
            con.close()
            self.assertEqual(self.run_main("--remove", "--name", "Tiny", "--model", "tiny"), 0)
        after = models_of(self.db)
        self.assertNotIn(own, after)
        self.assertEqual(after["old-port"], ["tiny"])

    def test_remove_by_id_still_removes_the_chosen_provider(self) -> None:
        con = sqlite3.connect(self.db)
        add_provider(con, "ollama", "Ollama", "http://localhost:11434/v1", ["qwen3-8b", "llama3"])
        con.commit()
        con.close()
        self.assertEqual(self.run_main("--remove", "--id", "ollama"), 0)
        self.assertEqual(models_of(self.db), {})

    def test_a_bad_router_port_setting_falls_back_to_9930(self) -> None:
        with mock.patch.dict(os.environ, {"SURFACE_ULTRA_ROUTERPORT": "not-a-port"}):
            self.assertEqual(self.mod.router_base_url(), ROUTER)
        self.assertFalse(self.mod.valid_base_url("http://127.0.0.1:abc/v1"))

    def test_add_leaves_a_same_named_provider_for_another_server_alone(self) -> None:
        con = sqlite3.connect(self.db)
        add_provider(con, "theirs", "Super Ultra", "https://example.invalid/v1", ["their-model"])
        con.commit(); con.close()
        self.assertEqual(self.run_main("--name", "Super Ultra", "--model", "qwen", "--display", "Super Ultra"), 1)
        self.assertEqual(models_of(self.db), {"theirs": ["their-model"]})

    def test_add_updates_its_own_registration_after_a_port_change(self) -> None:
        pid = self.register("Super Ultra", "qwen")
        with mock.patch.dict(os.environ, {"SURFACE_ULTRA_ROUTERPORT": "9931"}):
            self.assertEqual(self.run_main("--name", "Super Ultra", "--model", "gemma", "--display", "Super Ultra"), 0)
        self.assertEqual(models_of(self.db), {pid: ["gemma"]})


if __name__ == "__main__":
    unittest.main()
