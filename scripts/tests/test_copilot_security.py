"""Copilot database edits: parameterized SQL, a read-only list, and a backup with the same DACL."""
from __future__ import annotations

import importlib.util
import sqlite3
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "scripts" / "copilot_provider.py"

SCHEMA = """
create table model_providers (
    id text primary key, name text, created_at text, updated_at text,
    type text, settings_json text, account_id text)
"""
MODELS = """
create table provider_models (
    id text primary key, provider_id text, model_id text, wire_model text,
    display_name text, max_prompt_tokens integer, max_output_tokens integer,
    wire_api_override text, created_at text, updated_at text,
    supported_reasoning_efforts text, supports_vision integer)
"""


def load():
    spec = importlib.util.spec_from_file_location("copilot_provider", SRC)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    mod.copilot_running = lambda: False
    return mod


def make_db(path: Path) -> None:
    con = sqlite3.connect(path)
    con.execute(SCHEMA)
    con.execute(MODELS)
    con.commit()
    con.close()


class CopilotSecurityTests(unittest.TestCase):
    def test_quote_in_the_name_does_not_drop_the_table(self) -> None:
        mod = load()
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "data.db"
            make_db(db)
            name = '''O'Brien"); drop table model_providers; --'''
            self.assertTrue(mod.valid_label(name, 80))
            import sys
            sys.argv = [
                str(SRC), "--name", name, "--model", "tiny", "--display", "Tiny",
                "--base-url", "http://127.0.0.1:9930/v1", "--db", str(db),
            ]
            self.assertEqual(mod.main(), 0)
            con = sqlite3.connect(db)
            try:
                row = con.execute("select name from model_providers").fetchone()
                self.assertEqual(row[0], name)
                self.assertIsNotNone(con.execute(
                    "select name from sqlite_master where type='table' and name='model_providers'"
                ).fetchone())
            finally:
                con.close()
            backups = list(Path(tmp).glob("data.db.backup-*"))
            self.assertEqual(len(backups), 1)
            self.assertEqual(mod.dacl_sddl(db), mod.dacl_sddl(backups[0]))
            before = db.read_bytes()
            sys.argv = [str(SRC), "--list", "--db", str(db)]
            self.assertEqual(mod.main(), 0)
            self.assertEqual(db.read_bytes(), before)
            self.assertEqual(len(list(Path(tmp).glob("data.db.backup-*"))), 1)
            ro = mod.open_readonly(db)
            try:
                with self.assertRaises(sqlite3.OperationalError):
                    ro.execute("delete from model_providers")
            finally:
                ro.close()

    def test_bad_inputs_are_refused(self) -> None:
        mod = load()
        self.assertFalse(mod.valid_base_url("http://example.com:9930/v1"))
        self.assertFalse(mod.valid_base_url("https://127.0.0.1:9930/v1"))
        self.assertFalse(mod.valid_base_url("http://127.0.0.1:9930@evil/v1"))
        self.assertTrue(mod.valid_base_url("http://127.0.0.1:9930/v1"))
        self.assertTrue(mod.valid_base_url("http://localhost:9930/v1"))
        self.assertIsNone(mod._RECIPE_ID.fullmatch("../evil"))
        self.assertIsNone(mod._RECIPE_ID.fullmatch("Not A Model"))
        self.assertIsNotNone(mod._RECIPE_ID.fullmatch("minicpm-v-4.7-fast"))
        import tempfile
        import sys
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "data.db"
            make_db(db)
            before = db.read_bytes()
            sys.argv = [
                str(SRC), "--name", "Tiny", "--model", "../evil", "--display", "Tiny",
                "--db", str(db),
            ]
            self.assertEqual(mod.main(), 1)
            sys.argv = [
                str(SRC), "--name", "Tiny", "--model", "tiny", "--display", "Tiny",
                "--base-url", "http://example.com:9930/v1", "--db", str(db),
            ]
            self.assertEqual(mod.main(), 1)
            self.assertEqual(db.read_bytes(), before)
            self.assertEqual(list(Path(tmp).glob("data.db.backup-*")), [])
            folder = Path(tmp) / "not-a-db"
            folder.mkdir()
            sys.argv = [str(SRC), "--list", "--db", str(folder)]
            self.assertEqual(mod.main(), 1)


if __name__ == "__main__":
    unittest.main()
