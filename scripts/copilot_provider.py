# Adds or updates a GitHub Copilot app custom provider that points at the local
# model router. Close the Copilot app first; a dated backup of its database is
# written next to it before anything changes.
#   python scripts\copilot_provider.py --name "MiniCPM-V 4.7 fast" --model minicpm-v-4.7-fast --display "MiniCPM-V 4.7 fast" --max-prompt 253952 --vision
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


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--name", required=True, help="provider name shown in Copilot")
    ap.add_argument("--model", required=True, help="model id the router knows (a recipe id)")
    ap.add_argument("--display", required=True, help="model display name")
    ap.add_argument("--base-url", default="http://127.0.0.1:9930/v1")
    ap.add_argument("--max-prompt", type=int, default=122880)
    ap.add_argument("--max-output", type=int, default=8192)
    ap.add_argument("--vision", action="store_true")
    ap.add_argument("--db", default=str(Path.home() / ".copilot" / "data.db"),
                    help="path to the Copilot app database")
    a = ap.parse_args()

    if copilot_running():
        print("The GitHub Copilot app is running. Close it first, then run this again.",
              file=sys.stderr)
        return 1

    db = Path(a.db)
    if not db.exists():
        print(f"Copilot database not found: {db}", file=sys.stderr)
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
