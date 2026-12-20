# Adds, lists, or removes a GitHub Copilot app custom provider that points at the
# local model router. Close the Copilot app before a change; a dated backup of
# its database is written next to it before anything changes. --list is read-only.
#   python scripts\copilot_provider.py --name "MiniCPM-V 4.7 fast" --model minicpm-v-4.7-fast --display "MiniCPM-V 4.7 fast" --max-prompt 253952 --vision
#   python scripts\copilot_provider.py --list
#   python scripts\copilot_provider.py --remove --name "MiniCPM-V 4.7 fast" --model minicpm-v-4.7-fast
import argparse
import ctypes
import datetime as dt
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import time
import urllib.parse
import uuid
from pathlib import Path

_RECIPE_ID = re.compile(r"^[a-z0-9][a-z0-9._-]*$")
_PROVIDER_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,80}$")


def valid_label(text: str, limit: int) -> bool:
    if not text or len(text) > limit:
        return False
    return all(" " <= ch != "\x7f" and ch not in "\r\n" for ch in text)


def valid_base_url(url: str) -> bool:
    """Only this PC's router. A provider must not point Copilot at another host."""
    try:
        parts = urllib.parse.urlsplit(url)
        port = parts.port
    except ValueError:
        return False
    if parts.scheme != "http" or parts.username or parts.password or parts.query or parts.fragment:
        return False
    host = (parts.hostname or "").lower()
    if host not in ("127.0.0.1", "localhost") or port is None:
        return False
    if not 1 <= port <= 65535:
        return False
    return parts.path.rstrip("/") in ("", "/v1")


def valid_db_path(text: str) -> bool:
    return bool(text) and "\x00" not in text and "\r" not in text and "\n" not in text


def _dacl_pointer(path: Path):
    """Return (security descriptor, dacl pointer). The caller frees the descriptor."""
    adv = ctypes.WinDLL("advapi32", use_last_error=True)
    adv.GetNamedSecurityInfoW.argtypes = [
        ctypes.c_wchar_p, ctypes.c_int, ctypes.c_uint32,
        ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(ctypes.c_void_p),
    ]
    adv.GetNamedSecurityInfoW.restype = ctypes.c_uint32
    dacl_info = 0x4
    owner = ctypes.c_void_p()
    group = ctypes.c_void_p()
    dacl = ctypes.c_void_p()
    sacl = ctypes.c_void_p()
    descriptor = ctypes.c_void_p()
    rc = adv.GetNamedSecurityInfoW(
        str(path), 1, dacl_info,
        ctypes.byref(owner), ctypes.byref(group), ctypes.byref(dacl), ctypes.byref(sacl),
        ctypes.byref(descriptor),
    )
    if rc != 0:
        raise OSError(rc, "could not read file permissions")
    return descriptor, dacl


def copy_with_same_permissions(src: Path, dst: Path) -> None:
    """Copy the database and put the same DACL on the backup, so it is not more open than the original."""
    shutil.copy2(src, dst)
    if os.name != "nt":
        os.chmod(dst, src.stat().st_mode & 0o777)
        return
    descriptor, _dacl = _dacl_pointer(src)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    kernel.LocalFree.restype = ctypes.c_void_p
    try:
        adv = ctypes.WinDLL("advapi32", use_last_error=True)
        # Copy the DACL itself. A protected DACL would drop the inherited-ACE flags and no longer match.
        adv.SetFileSecurityW.argtypes = [ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_void_p]
        adv.SetFileSecurityW.restype = ctypes.c_int
        if not adv.SetFileSecurityW(str(dst), 0x4, descriptor):
            err = ctypes.get_last_error()
            dst.unlink(missing_ok=True)
            raise OSError(err, "could not keep the backup permissions")
    finally:
        kernel.LocalFree(descriptor)


_OWN_BACKUP = re.compile(r"^data\.db\.backup-\d{8}-\d{6}$")
KEEP_BACKUPS = 20


def backup_database(db: Path) -> Path:
    """A consistent copy of the database, including changes still in data.db-wal, with the same permissions.

    The Copilot app keeps data.db in WAL mode: committed changes can sit in data.db-wal until a checkpoint, so a plain
    file copy of data.db can miss them. SQLite's backup API reads through the WAL and writes one self-contained file.
    Only this tool's own timestamped backups are pruned (the newest KEEP_BACKUPS stay); any other file is left alone.
    """
    while True:
        backup = db.with_name(f"data.db.backup-{dt.datetime.now():%Y%m%d-%H%M%S}")
        if not backup.exists():
            break
        time.sleep(0.25)
    src = sqlite3.connect(f"{db.resolve().as_uri()}?mode=ro", uri=True)
    try:
        dst = sqlite3.connect(backup)
        try:
            src.backup(dst)
            # One self-contained file: the copy inherits WAL mode from the source, which would leave a -wal beside it.
            dst.execute("pragma journal_mode=delete")
        finally:
            dst.close()
    finally:
        src.close()
    try:
        _copy_permissions(db, backup)
    except OSError:
        backup.unlink(missing_ok=True)
        raise
    own = sorted((p for p in db.parent.iterdir() if p.is_file() and not p.is_symlink() and _OWN_BACKUP.match(p.name)), key=lambda p: p.name)
    for old in own[:-KEEP_BACKUPS]:
        old.unlink(missing_ok=True)
    return backup


def _copy_permissions(src: Path, dst: Path) -> None:
    if os.name != "nt":
        os.chmod(dst, src.stat().st_mode & 0o777)
        return
    descriptor, _dacl = _dacl_pointer(src)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    kernel.LocalFree.restype = ctypes.c_void_p
    try:
        adv = ctypes.WinDLL("advapi32", use_last_error=True)
        adv.SetFileSecurityW.argtypes = [ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_void_p]
        adv.SetFileSecurityW.restype = ctypes.c_int
        if not adv.SetFileSecurityW(str(dst), 0x4, descriptor):
            raise OSError(ctypes.get_last_error(), "could not keep the backup permissions")
    finally:
        kernel.LocalFree(descriptor)


def dacl_sddl(path: Path) -> str:
    """DACL as text, for tests. Empty when the platform cannot read it."""
    if os.name != "nt":
        return oct(path.stat().st_mode & 0o777)
    descriptor, _dacl = _dacl_pointer(path)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    kernel.LocalFree.restype = ctypes.c_void_p
    adv = ctypes.WinDLL("advapi32", use_last_error=True)
    adv.ConvertSecurityDescriptorToStringSecurityDescriptorW.argtypes = [
        ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32,
        ctypes.POINTER(ctypes.c_wchar_p), ctypes.POINTER(ctypes.c_uint32),
    ]
    adv.ConvertSecurityDescriptorToStringSecurityDescriptorW.restype = ctypes.c_int
    text = ctypes.c_wchar_p()
    try:
        ok = adv.ConvertSecurityDescriptorToStringSecurityDescriptorW(
            descriptor, 1, 0x4, ctypes.byref(text), None,
        )
        if not ok:
            return ""
        return text.value or ""
    finally:
        if text:
            kernel.LocalFree(text)
        kernel.LocalFree(descriptor)


def open_readonly(db: Path) -> sqlite3.Connection:
    uri = db.resolve().as_uri() + "?mode=ro"
    return sqlite3.connect(uri, uri=True)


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


DEFAULT_ROUTER_PORT = 9930


def router_base_url():
    """The router these registrations point at, found as scripts\\common.ps1 finds it: RouterPort from
    config\\settings.example.json, then config\\settings.json, then SURFACE_ULTRA_ROUTERPORT (the app sets it for the
    scripts it runs). 9930 when none of them is a port."""
    value = DEFAULT_ROUTER_PORT
    config = Path(__file__).resolve().parent.parent / "config"
    for file in ("settings.example.json", "settings.json"):
        try:
            data = json.loads((config / file).read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            continue
        if isinstance(data, dict):
            for key, v in data.items():
                if isinstance(key, str) and key.lower() == "routerport":
                    value = v
    env = os.environ.get("SURFACE_ULTRA_ROUTERPORT", "").strip()
    if env:
        value = env
    try:
        port = int(str(value).strip())
    except ValueError:
        port = 0
    if not 1 <= port <= 65535:
        port = DEFAULT_ROUTER_PORT
    return f"http://127.0.0.1:{port}/v1"


def _router_port(url):
    """The port of a base URL this script would write (this PC, http, /v1), else None."""
    return urllib.parse.urlsplit(url).port if isinstance(url, str) and valid_base_url(url) else None


def _provider_port(settings_json):
    try:
        settings = json.loads(settings_json or "{}")
    except (TypeError, ValueError):
        return None
    return _router_port(settings.get("baseUrl")) if isinstance(settings, dict) else None


def matching_provider_ids(cur, provider_id, name, model, base_url=None):
    """Providers a removal changes. Empty filters match nothing.

    --id is one provider the user picked by id (the Copilot page lists every custom provider). --name and --model
    match only this app's own registrations: custom providers whose base URL is the router at base_url (default
    router_base_url()), with every filter passed matching. A provider the user added for another server is never
    matched, even when it lists the same model id.
    """
    ids = []
    if provider_id:
        row = cur.execute("select id from model_providers where id=?", (provider_id,)).fetchone()
        if row:
            ids.append(row[0])
    if name or model:
        port = _router_port(base_url or router_base_url())
        rows = cur.execute("select id, name, settings_json from model_providers where type=?", ("custom",)).fetchall()
        for pid, pname, settings_json in rows:
            if pid in ids or port is None or _provider_port(settings_json) != port:
                continue
            if name and pname != name:
                continue
            if model and cur.execute("select 1 from provider_models where provider_id=? and model_id=?",
                                     (pid, model)).fetchone() is None:
                continue
            ids.append(pid)
    return ids


def remove_providers(con, provider_id="", name="", model="", base_url=None):
    """Removes what matching_provider_ids matches. With a model, only that model's row goes from this app's own
    provider, and the provider goes too once it has no model left. --id, or --name alone, removes the whole
    provider."""
    cur = con.cursor()
    ids = matching_provider_ids(cur, provider_id, name, model, base_url)
    removed = []
    for pid in ids:
        row = cur.execute("select name from model_providers where id=?", (pid,)).fetchone()
        label = row[0] if row else pid
        if model and pid != provider_id:
            cur.execute("delete from provider_models where provider_id=? and model_id=?", (pid, model))
            if cur.execute("select 1 from provider_models where provider_id=?", (pid,)).fetchone() is not None:
                removed.append({"id": pid, "name": label, "model": model, "provider": False})
                continue
        cur.execute("delete from provider_models where provider_id=?", (pid,))
        cur.execute("delete from model_providers where id=?", (pid,))
        removed.append({"id": pid, "name": label, "provider": True})
    return removed


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--name", help="provider name shown in Copilot")
    ap.add_argument("--model", help="model id the router knows (a recipe id)")
    ap.add_argument("--display", help="model display name")
    ap.add_argument("--base-url", default=None,
                    help="the router, http://127.0.0.1:<port>/v1 (default: RouterPort from the settings, else 9930)")
    ap.add_argument("--max-prompt", type=int, default=122880)
    ap.add_argument("--max-output", type=int, default=8192)
    ap.add_argument("--vision", action="store_true")
    ap.add_argument("--list", action="store_true", help="print custom providers as JSON and change nothing")
    ap.add_argument("--remove", action="store_true",
                    help="remove the provider --id, or this app's own registration matching --name and --model")
    ap.add_argument("--id", default="", help="provider id to remove")
    ap.add_argument("--db", default=str(Path.home() / ".copilot" / "data.db"),
                    help="path to the Copilot app database")
    a = ap.parse_args()
    base_url = a.base_url or router_base_url()

    db = Path(a.db)
    if not valid_db_path(str(db)):
        print("The database path is not valid.", file=sys.stderr)
        return 1
    if a.list:
        if not db.exists():
            print("[]")
            return 0
        try:
            con = open_readonly(db)
        except sqlite3.Error:
            print("Could not read the Copilot database.", file=sys.stderr)
            return 1
        try:
            print(json.dumps(list_providers(con), indent=2))
        except sqlite3.Error:
            print("Could not read the Copilot provider list.", file=sys.stderr)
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
        if a.id and not _PROVIDER_ID.fullmatch(a.id):
            print("The provider id is not valid.", file=sys.stderr)
            return 1
        if a.name and not valid_label(a.name, 80):
            print("The provider name is not valid.", file=sys.stderr)
            return 1
        if a.model and not _RECIPE_ID.fullmatch(a.model):
            print("The model id is not valid.", file=sys.stderr)
            return 1
        if not valid_base_url(base_url):
            print("The base URL must be http://127.0.0.1:<port>/v1 or http://localhost:<port>/v1.", file=sys.stderr)
            return 1
        con = sqlite3.connect(db)
        try:
            ids = matching_provider_ids(con.cursor(), a.id, a.name or "", a.model or "", base_url)
        finally:
            con.close()
        if not ids:
            print("No matching provider to remove.")
            return 0
        backup = backup_database(db)
        con = sqlite3.connect(db)
        try:
            removed = remove_providers(con, a.id, a.name or "", a.model or "", base_url)
            con.commit()
        finally:
            con.close()
        gone = [item["name"] for item in removed if item["provider"]]
        kept = [item["name"] for item in removed if not item["provider"]]
        parts = [f"removed {len(gone)} provider(s): {', '.join(gone)}"] if gone else []
        if kept:
            parts.append(f"removed model {a.model} from {', '.join(kept)}")
        print(f"{'; '.join(parts)}; backup {backup.name}")
        return 0

    if not a.name or not a.model or not a.display:
        print("--name, --model, and --display are required to add a provider.", file=sys.stderr)
        return 1
    if not valid_label(a.name, 80) or not valid_label(a.display, 120):
        print("The provider name or display name is not valid.", file=sys.stderr)
        return 1
    if not _RECIPE_ID.fullmatch(a.model):
        print("The model id is not valid.", file=sys.stderr)
        return 1
    if not valid_base_url(base_url):
        print("The base URL must be http://127.0.0.1:<port>/v1 or http://localhost:<port>/v1.", file=sys.stderr)
        return 1
    if not 1 <= a.max_prompt <= 1_048_576 or not 1 <= a.max_output <= 131_072:
        print("The token limits are out of range.", file=sys.stderr)
        return 1

    now_dt = dt.datetime.now(dt.timezone.utc)
    now = now_dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now_dt.microsecond // 1000:03d}Z"
    backup = backup_database(db)

    con = sqlite3.connect(db)
    cur = con.cursor()
    settings = json.dumps(
        {"baseUrl": base_url, "wireApi": "completions", "authKind": "none", "headersJson": "{}"},
        separators=(",", ":"),
    )
    # Only this app's own registration is updated: a custom provider pointing at a router on this PC (any port, so a
    # changed router port still updates it). A provider the user added for another server under the same name keeps
    # its URL and models.
    same_name = cur.execute("select id, type, settings_json from model_providers where name=?", (a.name,)).fetchall()
    ours = [r for r in same_name if r[1] == "custom" and _provider_port(r[2]) is not None]
    if same_name and not ours:
        con.close()
        print(f"A provider named {a.name!r} already exists for another server, so it was left alone. "
              "Rename that provider in Copilot, or register this one under another name.", file=sys.stderr)
        return 1
    row = ours[0] if ours else None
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
    print(f"{'updated' if row else 'added'} provider {a.name!r} ({pid}) -> {base_url} "
          f"model {a.model}; backup {backup.name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
