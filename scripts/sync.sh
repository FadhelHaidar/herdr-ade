#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
exec python3 - "$root" "$@" <<'PY'
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path, PureWindowsPath
import platform
import shlex
import shutil
import subprocess
import sys
from tempfile import NamedTemporaryFile

root = Path(sys.argv[1]).resolve()
parser = argparse.ArgumentParser(
    prog="sync.sh",
    description="Install Herdr ADE into your primary Herdr app home (or a detached dev home with --dev).",
)
parser.add_argument("--dev", action="store_true", help="deploy to a detached dev app home instead of the primary app home")
parser.add_argument("--launch", action="store_true", help="start the detached dev app home in its own window once synced (requires --dev)")
args = parser.parse_args(sys.argv[2:])
if args.launch and not args.dev:
    parser.error("--launch requires --dev; launch the primary app directly")
wsl = "microsoft" in platform.release().lower() and bool(shutil.which("wslpath"))
windows = wsl or os.name == "nt"
exe = shutil.which("herdr-app.exe") if windows else None


def wslpath(flag, path):
    return subprocess.check_output(["wslpath", flag, str(path)], text=True).strip()


def host_path(value):
    if wsl and PureWindowsPath(value).is_absolute():
        value = wslpath("-u", value)
    return Path(value).expanduser()


profile = Path.home() if not windows else None
if windows and os.environ.get("USERPROFILE"):
    profile = host_path(os.environ["USERPROFILE"])
elif wsl and exe:
    install = Path(exe).resolve()
    if tuple(part.lower() for part in install.parts[-5:]) == (
        "appdata", "local", "programs", "herdr-app", "herdr-app.exe"
    ):
        profile = install.parents[4]
primary = profile / ".config" / "herdr-app" if profile else None

if args.dev:
    override = os.environ.get("HERDR_APP_HOME")
    if not override and not primary:
        parser.error("set HERDR_APP_HOME to a detached directory or set USERPROFILE")
    home = (host_path(override) if override else primary.with_name("herdr-app-dev")).resolve()
    if any(part.lower() == "herdr-app" for part in home.parts) or (
        primary and (home == primary.resolve() or primary.resolve() in home.parents)
    ):
        parser.error("refusing to write to the primary app home with --dev; omit --dev to install there")
else:
    if not primary or not primary.is_dir():
        parser.error("could not find the existing primary app home; check USERPROFILE")
    home = primary.resolve()
if home == root or root in home.parents:
    parser.error("app home must be outside the source checkout")


def read_keys(data):
    value = json.loads(data.decode("utf-8-sig"))
    if not isinstance(value, dict):
        raise ValueError("expected an object")
    return value


def put(path, contents):
    if path.is_file() and path.read_bytes() == contents:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, prefix=".herdr-ade-sync-", delete=False) as draft:
        try:
            draft.write(contents)
            draft.close()
            os.replace(draft.name, path)
        finally:
            Path(draft.name).unlink(missing_ok=True)


mods_dir = root / "mods"
assets = [p for p in sorted(mods_dir.rglob("*")) if p.is_file()
          and not any(part.startswith(".") for part in p.relative_to(mods_dir).parts)
          and not p.name.endswith((".d.ts", ".error"))]
assets += sorted((root / "themes").glob("herdr-ade-*.json"))
preview = root / "preview.png"
if preview.is_file():
    assets.append(preview)
assets.append(root / "layouts/herdr-ade.json")
keys = home / "keys.json"
def has_symlink_under(base, target):
    cur = target
    while cur != base and base in cur.parents:
        if cur.is_symlink():
            return True
        cur = cur.parent
    return False


for path in [*(home / p.relative_to(root) for p in assets), keys]:
    if has_symlink_under(home, path) or (path.exists() and not path.is_file()):
        parser.error(f"refusing to replace a symlink or non-file: {path}")

previous = keys.read_bytes() if keys.exists() else None
try:
    merged = read_keys(previous) if previous is not None else {}
    defaults = read_keys((root / "keys.json").read_bytes())
    legacy_migrations = {
        "layout:herdr-ade": {
            "ctrl-shift-b": ("better-sidebar.toggle-panel", defaults["layout:herdr-ade"]["ctrl-shift-b"]),
            "cmd-shift-b": ("better-sidebar.toggle-panel", defaults["layout:herdr-ade"]["cmd-shift-b"]),
            "cmd-alt-]": ("better-sidebar.next-space", "my-tabs.next-space"),
            "cmd-alt-[": ("better-sidebar.prev-space", "my-tabs.prev-space"),
            "ctrl-alt-]": ("better-sidebar.next-space", "my-tabs.next-space"),
            "ctrl-alt-[": ("better-sidebar.prev-space", "my-tabs.prev-space"),
            "cmd-]": ("better-sidebar.next-agent", "my-tabs.next-agent"),
            "cmd-[": ("better-sidebar.prev-agent", "my-tabs.prev-agent"),
            "ctrl-]": ("better-sidebar.next-agent", "my-tabs.next-agent"),
            "ctrl-[": ("better-sidebar.prev-agent", "my-tabs.prev-agent"),
        }
    }
    added = 0
    migrated = 0
    for scope in ("layout:herdr-ade", "mod:herdr-ade"):
        bindings = merged.setdefault(scope, {})
        if not isinstance(bindings, dict):
            raise ValueError(f"{scope} must be an object")
        for key, (old_cmd, new_cmd) in legacy_migrations.get(scope, {}).items():
            if bindings.get(key) == old_cmd:
                bindings[key] = new_cmd
                migrated += 1
        for key, command in defaults[scope].items():
            if key not in bindings:
                bindings[key] = command
                added += 1
except (UnicodeError, ValueError) as error:
    parser.error(f"could not merge keys.json: {error}")

for source in assets:
    put(home / source.relative_to(root), source.read_bytes())
if added or migrated:
    if (keys.read_bytes() if keys.exists() else None) != previous:
        parser.error("keys.json changed during sync; rerun to merge the new bindings")
    if previous is not None:
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%fZ")
        backup = keys.with_name(f"keys.json.bak-{stamp}")
        with backup.open("xb") as f:
            f.write(previous)
        print(f"Keys backup: {backup}")
    put(keys, (json.dumps(merged, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
if migrated:
    print(f"Herdr ADE synced to {home} ({added} new bindings, {migrated} migrated)")
else:
    print(f"Herdr ADE synced to {home} ({added} new bindings)")
if args.launch:
    # A second app home is a second window; the core's spaces are shared, so the
    # point is a separate layout, keys and mod build to try things in.
    launch = os.environ.get("HERDR_APP_EXE") or exe
    if not launch:
        parser.error("could not find herdr-app; set HERDR_APP_EXE")
    inner = dict(os.environ)
    inner["HERDR_APP_HOME"] = wslpath("-w", home) if wsl else str(home)
    # WSL forwards a variable to a Win32 child only when WSLENV names it.
    if wsl:
        inner["WSLENV"] = ":".join(filter(None, [inner.get("WSLENV"), "HERDR_APP_HOME"]))
    subprocess.Popen([launch], env=inner, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    print(f"Launched {launch}")
    print(f"  HERDR_APP_HOME={inner['HERDR_APP_HOME']}")
    print("Switch that window to the ADE: Ctrl+Shift+L, then herdr-ade.")
elif not args.dev:
    print("Restart Herdr if needed, then switch to the ADE: Ctrl+Shift+L, then herdr-ade.")
elif windows:
    psquote = lambda s: "'" + str(s).replace("'", "''") + "'"
    app = wslpath("-w", exe) if wsl and exe else (exe or "herdr-app.exe")
    print("In Windows PowerShell:")
    print(f"$env:HERDR_APP_HOME = {psquote(wslpath('-w', home) if wsl else home)}")
    print(f"$app = {psquote(app)}")
    print("& $app check (Join-Path $env:HERDR_APP_HOME 'mods\\herdr-ade')")
    print("Start-Process -FilePath $app")
else:
    print(f"export HERDR_APP_HOME={shlex.quote(str(home))}")
    print('herdr-app check "$HERDR_APP_HOME/mods/herdr-ade"')
    print("herdr-app")
PY
