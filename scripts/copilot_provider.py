# Adds, lists, or removes a GitHub Copilot app custom provider that points at the
# local model router. Close the Copilot app before a change; a dated backup of
# its database is written next to it before anything changes. --list is read-only.
#   python scripts\copilot_provider.py --name "MiniCPM-V 4.7 fast" --model minicpm-v-4.7-fast --display "MiniCPM-V 4.7 fast" --max-prompt 253952 --vision
#   python scripts\copilot_provider.py --list
#   python scripts\copilot_provider.py --remove --name "MiniCPM-V 4.7 fast" --model minicpm-v-4.7-fast
import argparse
import datetime as dt
import json
import shutil
import sqlite3
import subprocess
import sys
import uuid
from pathlib import Path


def copilot_running():
    """True while the GitHub Copilot app is open (it runs as github.exe from its "GitHub Copilot" install folder)."""
    ps = ("Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -like '*\\GitHub Copilot\\*' } "
          "| Measure-Object | Select-Object -ExpandProperty Count")
    try:
        out = subprocess.run(["powershell", "-NoProfile", "-Command", ps],
                             capture_output=True, text=True, timeout=30).stdout.strip()
        return int(out or "0") > 0
    except Exception:
        out = subprocess.run(["tasklist", "/FI", "IMAGENAME eq github.exe", "/FO", "CSV", "/NH"],
                             capture_output=True, text=True, timeout=15).stdout.lower()
        return '"github.exe"' in out


def list_providers(con):
    """Custom providers only. Read-only."""
    cur = con.cursor()
    rows = cur.execute(
        "select id, name, settings_json from model_providers where type=? order by name",
        ("custom",),
    ).fetchall()
    out = []
    for pid, name, settings_json in rows:
        base = None
        try:
            settings = json.loads(settings_json or "{}")
            if isinstance(settings, dict) and isinstance(settings.get("baseUrl"), str):
                base = settings["baseUrl"]
        except json.JSONDecodeError:
            base = None
        models = []
        for model_id, display, vision in cur.execute(
            "select model_id, display_name, supports_vision from provider_models where provider_id=? order by model_id",
            (pid,),
        ):
            models.append({
                "modelId": model_id,
                "displayName": display or model_id,
                "vision": bool(vision),
            })
        out.append({"id": pid, "name": name, "baseUrl": base, "models": models})
    return out


def matching_provider_ids(cur, provider_id, name, model):
    """Providers that match any filter that was passed. Empty filters match nothing."""
    ids = []

    def add(pid):
        if pid and pid not in ids:
            ids.append(pid)

    if provider_id:
        row = cur.execute("select id from model_providers where id=?", (provider_id,)).fetchone()
        if row:
            add(row[0])
    if name:
        for row in cur.execute("select id from model_providers where name=?", (name,)):
            add(row[0])
    if model:
        for row in cur.execute("select provider_id from provider_models where model_id=?", (model,)):
            add(row[0])
    return ids


def remove_providers(con, provider_id="", name="", model=""):
    cur = con.cursor()
    ids = matching_provider_ids(cur, provider_id, name, model)
    removed = []
    for pid in ids:
        row = cur.execute("select name from model_providers where id=?", (pid,)).fetchone()
        cur.execute("delete from provider_models where provider_id=?", (pid,))
        cur.execute("delete from model_providers where id=?", (pid,))
        removed.append({"id": pid, "name": row[0] if row else pid})
    return removed


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--name", help="provider name shown in Copilot")
    ap.add_argument("--model", help="model id the router knows (a recipe id)")
    ap.add_argument("--display", help="model display name")
    ap.add_argument("--base-url", default="http://127.0.0.1:9930/v1")
    ap.add_argument("--max-prompt", type=int, default=122880)
    ap.add_argument("--max-output", type=int, default=8192)
    ap.add_argument("--vision", action="store_true")
    ap.add_argument("--list", action="store_true", help="print custom providers as JSON and change nothing")
    ap.add_argument("--remove", action="store_true", help="remove providers matching --id, --name, or --model")
    ap.add_argument("--id", default="", help="provider id to remove")
    ap.add_argument("--db", default=str(Path.home() / ".copilot" / "data.db"),
                    help="path to the Copilot app database")
    a = ap.parse_args()

    db = Path(a.db)
    if a.list:
        if not db.exists():
            print("[]")
            return 0
        try:
            con = sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)
        except sqlite3.Error:
            try:
                con = sqlite3.connect(db)
                con.execute("PRAGMA query_only = ON")
            except sqlite3.Error as exc:
                print(f"Could not read the Copilot database: {exc}", file=sys.stderr)
                return 1
        try:
            print(json.dumps(list_providers(con), indent=2))
        except sqlite3.Error as exc:
            print(f"Could not read the Copilot provider list: {exc}", file=sys.stderr)
            return 1
        finally:
            con.close()
        return 0

    if copilot_running():
        print("The GitHub Copilot app is running. Close it first, then run this again.",
              file=sys.stderr)
        return 1

    if not db.exists():
        print(f"Copilot database not found: {db}", file=sys.stderr)
        return 1

    if a.remove:
        if not (a.id or a.name or a.model):
            print("Pass --id, --name, or --model to say which provider to remove.", file=sys.stderr)
            return 1
        con = sqlite3.connect(db)
        try:
            ids = matching_provider_ids(con.cursor(), a.id, a.name or "", a.model or "")
        finally:
            con.close()
        if not ids:
            print("No matching provider to remove.")
            return 0
        backup = db.with_name(f"data.db.backup-{dt.datetime.now():%Y%m%d-%H%M%S}")
        shutil.copy2(db, backup)
        con = sqlite3.connect(db)
        try:
            removed = remove_providers(con, a.id, a.name or "", a.model or "")
            con.commit()
        finally:
            con.close()
        names = ", ".join(item["name"] for item in removed)
        print(f"removed {len(removed)} provider(s): {names}; backup {backup.name}")
        return 0

    if not a.name or not a.model or not a.display:
        print("--name, --model, and --display are required to add a provider.", file=sys.stderr)
        return 1

    now_dt = dt.datetime.now(dt.timezone.utc)
    now = now_dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now_dt.microsecond // 1000:03d}Z"
    backup = db.with_name(f"data.db.backup-{dt.datetime.now():%Y%m%d-%H%M%S}")
    shutil.copy2(db, backup)

    con = sqlite3.connect(db)
    cur = con.cursor()
    settings = json.dumps(
        {"baseUrl": a.base_url, "wireApi": "completions", "authKind": "none", "headersJson": "{}"},
        separators=(",", ":"),
    )
    row = cur.execute("select id from model_providers where name=?", (a.name,)).fetchone()
    pid = row[0] if row else str(uuid.uuid4())
    if row:
        cur.execute("update model_providers set settings_json=?, updated_at=? where id=?",
                    (settings, now, pid))
    else:
        cur.execute(
            "insert into model_providers (id, name, created_at, updated_at, type, settings_json, account_id)"
            " values (?,?,?,?,?,?,NULL)",
            (pid, a.name, now, now, "custom", settings),
        )
    mid = f"{pid}::{a.model}"
    cur.execute("delete from provider_models where provider_id=?", (pid,))
    cur.execute(
        "insert into provider_models (id, provider_id, model_id, wire_model, display_name,"
        " max_prompt_tokens, max_output_tokens, wire_api_override, created_at, updated_at,"
        " supported_reasoning_efforts, supports_vision) values (?,?,?,?,?,?,?,NULL,?,?,NULL,?)",
        (mid, pid, a.model, a.model, a.display, a.max_prompt, a.max_output, now, now, int(a.vision)),
    )
    con.commit()
    con.close()
    print(f"{'updated' if row else 'added'} provider {a.name!r} ({pid}) -> {a.base_url} "
          f"model {a.model}; backup {backup.name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
