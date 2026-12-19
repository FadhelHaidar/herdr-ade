#!/usr/bin/env python3
"""Install, check, update, clean legacy folders, or uninstall Herdr ADE."""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path, PureWindowsPath
import platform
import shlex
import shutil
import stat
import subprocess
import sys
from tempfile import NamedTemporaryFile, TemporaryDirectory

LEGACY_MODS = (
    "better-sidebar",
    "live-ports",
    "my-menu",
    "my-new-menu",
    "my-pane",
    "my-status",
    "my-tabs",
    "my-worktree",
    "new-project",
    "new-worktree",
    "open-vscode",
    "open-zed",
    "project-settings",
    "t3-actions",
)
PRESERVED_NAMES = {"jsconfig.json", "runtime.json"}
KEY_SCOPES = ("layout:herdr-ade", "mod:herdr-ade")


def is_preserved(rel):
    parts = rel.parts
    return (
        any(part.startswith(".") for part in parts)
        or parts[-1] in PRESERVED_NAMES
        or parts[-1].endswith((".d.ts", ".error"))
    )


def has_symlink_under(base, target):
    cur = target
    while cur != base and base in cur.parents:
        if cur.is_symlink():
            return True
        cur = cur.parent
    return False


def remove_tree(path):
    def onerror(func, p, _exc):
        os.chmod(p, stat.S_IWRITE)
        func(p)

    if path.exists():
        shutil.rmtree(path, onerror=onerror)


def read_keys(data):
    value = json.loads(data.decode("utf-8-sig"))
    if not isinstance(value, dict):
        raise ValueError("expected an object")
    return value


def backup_keys(keys, previous):
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%fZ")
    backup = keys.with_name(f"keys.json.bak-{stamp}")
    with backup.open("xb") as f:
        f.write(previous)
    print(f"Keys backup: {backup}")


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


def wslpath(flag, path):
    return subprocess.check_output(["wslpath", flag, str(path)], text=True).strip()


def resolve_home(parser, root, args, wsl, windows, exe):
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
    return home


def build_migrations(defaults):
    ade = defaults["layout:herdr-ade"]
    return {
        "layout:herdr-ade": {
            "ctrl-shift-b": (("better-sidebar.toggle-panel",), ade["ctrl-shift-b"]),
            "cmd-shift-b": (("better-sidebar.toggle-panel",), ade["cmd-shift-b"]),
            "cmd-alt-]": (("better-sidebar.next-space", "my-tabs.next-space"), "ade-tabs.next-space"),
            "cmd-alt-[": (("better-sidebar.prev-space", "my-tabs.prev-space"), "ade-tabs.prev-space"),
            "ctrl-alt-]": (("better-sidebar.next-space", "my-tabs.next-space"), "ade-tabs.next-space"),
            "ctrl-alt-[": (("better-sidebar.prev-space", "my-tabs.prev-space"), "ade-tabs.prev-space"),
            "cmd-]": (("better-sidebar.next-agent", "my-tabs.next-agent"), "ade-tabs.next-agent"),
            "cmd-[": (("better-sidebar.prev-agent", "my-tabs.prev-agent"), "ade-tabs.prev-agent"),
            "ctrl-]": (("better-sidebar.next-agent", "my-tabs.next-agent"), "ade-tabs.next-agent"),
            "ctrl-[": (("better-sidebar.prev-agent", "my-tabs.prev-agent"), "ade-tabs.prev-agent"),
            "cmd-w": (("my-tabs.close-tab",), "ade-tabs.close-tab"),
            "cmd-shift-w": (("my-tabs.close-pane",), "ade-tabs.close-pane"),
            "cmd-n": (("mod.open:new-worktree",), "mod.open:ade-new-worktree"),
            "cmd-shift-n": (("mod.open:new-project",), "mod.open:ade-new-project"),
        }
    }


def collect_assets(root):
    mods_dir = root / "mods"
    owned_mods = sorted(p.name for p in mods_dir.iterdir() if p.is_dir() and not p.name.startswith("."))
    assets = [
        p for p in sorted(mods_dir.rglob("*"))
        if p.is_file()
        and not any(part.startswith(".") for part in p.relative_to(mods_dir).parts)
        and not p.name.endswith((".d.ts", ".error"))
    ]
    assets += sorted((root / "themes").glob("herdr-ade-*.json"))
    preview = root / "preview.png"
    if preview.is_file():
        assets.append(preview)
    assets.append(root / "layouts/herdr-ade.json")
    return owned_mods, assets


def check_mods(parser, root, owned_mods, assets, wsl, exe):
    checker = os.environ.get("HERDR_APP_EXE") or exe or shutil.which("herdr-app")
    if not checker:
        parser.error("could not find herdr-app for --check; set HERDR_APP_EXE")
    mods_dir = root / "mods"
    with TemporaryDirectory(prefix="herdr-ade-check-") as staging:
        stage_root = Path(staging)
        for src in assets:
            if mods_dir in src.parents:
                dst = stage_root / src.relative_to(root)
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dst)
        for name in owned_mods:
            mod_path = stage_root / "mods" / name
            arg = wslpath("-w", mod_path) if wsl and str(checker).lower().endswith(".exe") else str(mod_path)
            res = subprocess.run([checker, "check", arg], capture_output=True, text=True)
            if res.returncode != 0:
                detail = (res.stdout + res.stderr).strip()
                parser.error(f"herdr-app check failed for {name}: {detail}")
    print(f"Checked {len(owned_mods)} mods with {checker}")


def prune_mod(home, mod_name, expected_rels):
    mod_dir = home / "mods" / mod_name
    if not mod_dir.is_dir():
        return 0
    removed = 0
    for cur, dirs, files in os.walk(mod_dir, topdown=False):
        cur_path = Path(cur)
        for fname in files:
            fpath = cur_path / fname
            rel = fpath.relative_to(mod_dir)
            if is_preserved(rel):
                continue
            if rel not in expected_rels:
                if fpath.is_symlink():
                    continue
                fpath.unlink()
                removed += 1
        for dname in dirs:
            if dname.startswith("."):
                continue
            dpath = cur_path / dname
            if not dpath.is_symlink() and dpath.is_dir() and not any(dpath.iterdir()):
                dpath.rmdir()
    return removed


def clean_legacy(parser, home):
    found = [name for name in LEGACY_MODS if (home / "mods" / name).exists() or (home / "mods" / name).is_symlink()]
    if not found:
        return 0
    for name in found:
        target = home / "mods" / name
        if target.is_symlink() or has_symlink_under(home, target):
            parser.error(f"refusing to remove a symlink: {target}")
        if not target.is_dir():
            parser.error(f"refusing to remove non-directory legacy path: {target}")
    for name in found:
        remove_tree(home / "mods" / name)
    return len(found)


def uninstall(parser, root, home, owned_mods):
    keys = home / "keys.json"
    themes = sorted((home / "themes").glob("herdr-ade-*.json")) if (home / "themes").is_dir() else []
    layout_path = home / "layouts" / "herdr-ade.json"
    preview_src = root / "preview.png"
    preview_dst = home / "preview.png"

    targets = [*(home / "mods" / name for name in owned_mods), *themes, layout_path]
    for path in [*targets, keys]:
        if has_symlink_under(home, path):
            parser.error(f"refusing to touch a symlink: {path}")
    if preview_dst.exists() and has_symlink_under(home, preview_dst):
        parser.error(f"refusing to touch a symlink: {preview_dst}")

    previous = keys.read_bytes() if keys.exists() else None
    defaults = read_keys((root / "keys.json").read_bytes())
    removed_keys = 0
    merged = None
    if previous is not None:
        try:
            merged = read_keys(previous)
        except (UnicodeError, ValueError) as error:
            parser.error(f"could not update keys.json: {error}")
        for scope in KEY_SCOPES:
            bindings = merged.get(scope)
            if not isinstance(bindings, dict):
                continue
            for key, command in defaults[scope].items():
                if key in bindings and bindings[key] == command:
                    del bindings[key]
                    removed_keys += 1
            if not bindings:
                del merged[scope]

    removed_mods = 0
    for name in owned_mods:
        path = home / "mods" / name
        if path.is_dir():
            remove_tree(path)
            removed_mods += 1
    removed_files = 0
    for path in [*themes, layout_path]:
        if path.is_file():
            path.unlink()
            removed_files += 1
    if preview_dst.is_file() and preview_src.is_file() and preview_dst.read_bytes() == preview_src.read_bytes():
        preview_dst.unlink()
        removed_files += 1

    if removed_keys:
        if (keys.read_bytes() if keys.exists() else None) != previous:
            parser.error("keys.json changed during uninstall; rerun to remove default bindings")
        backup_keys(keys, previous)
        put(keys, (json.dumps(merged, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))

    print(
        f"Herdr ADE uninstalled from {home} "
        f"({removed_mods} mods, {removed_files} files, {removed_keys} default bindings)"
    )


def main():
    root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(
        prog="sync.py",
        description="Install Herdr ADE into your primary Herdr app home (or a detached dev home with --dev).",
    )
    parser.add_argument("--dev", action="store_true", help="deploy to a detached dev app home instead of the primary app home")
    parser.add_argument("--launch", action="store_true", help="start the detached dev app home in its own window once synced (requires --dev)")
    parser.add_argument("--check", action="store_true", help="run `herdr-app check` on all staged mods before writing")
    parser.add_argument("--clean-legacy", action="store_true", help="remove old unprefixed Orca/ADE mod folders from the target home")
    parser.add_argument("--uninstall", action="store_true", help="remove Herdr ADE mods, layout, themes, and unmodified default bindings")
    args = parser.parse_args()

    if args.launch and not args.dev:
        parser.error("--launch requires --dev; launch the primary app directly")
    if args.uninstall and (args.launch or args.check):
        parser.error("--uninstall cannot be combined with --launch or --check")

    wsl = "microsoft" in platform.release().lower() and bool(shutil.which("wslpath"))
    windows = wsl or os.name == "nt"
    exe = shutil.which("herdr-app.exe") if windows else shutil.which("herdr-app")
    home = resolve_home(parser, root, args, wsl, windows, exe)
    owned_mods, assets = collect_assets(root)

    if args.uninstall:
        uninstall(parser, root, home, owned_mods)
        if args.clean_legacy:
            cleaned = clean_legacy(parser, home)
            if cleaned:
                print(f"Removed {cleaned} legacy mod folder(s)")
        return

    keys = home / "keys.json"
    for path in [*(home / p.relative_to(root) for p in assets), keys]:
        if has_symlink_under(home, path) or (path.exists() and not path.is_file()):
            parser.error(f"refusing to replace a symlink or non-file: {path}")

    previous = keys.read_bytes() if keys.exists() else None
    try:
        merged = read_keys(previous) if previous is not None else {}
        defaults = read_keys((root / "keys.json").read_bytes())
        legacy_migrations = build_migrations(defaults)
        added = 0
        migrated = 0
        for scope in KEY_SCOPES:
            bindings = merged.setdefault(scope, {})
            if not isinstance(bindings, dict):
                raise ValueError(f"{scope} must be an object")
            for key, (old_cmds, new_cmd) in legacy_migrations.get(scope, {}).items():
                if bindings.get(key) in old_cmds:
                    bindings[key] = new_cmd
                    migrated += 1
            for key, command in defaults[scope].items():
                if key not in bindings:
                    bindings[key] = command
                    added += 1
    except (UnicodeError, ValueError) as error:
        parser.error(f"could not merge keys.json: {error}")

    if args.check:
        check_mods(parser, root, owned_mods, assets, wsl, exe)

    if args.clean_legacy:
        cleaned = clean_legacy(parser, home)
    else:
        cleaned = 0

    for source in assets:
        put(home / source.relative_to(root), source.read_bytes())

    mods_dir = root / "mods"
    expected_by_mod = {name: set() for name in owned_mods}
    for source in assets:
        if mods_dir in source.parents:
            rel = source.relative_to(mods_dir)
            expected_by_mod[rel.parts[0]].add(Path(*rel.parts[1:]))
    pruned = sum(prune_mod(home, name, expected_by_mod[name]) for name in owned_mods)

    if added or migrated:
        if (keys.read_bytes() if keys.exists() else None) != previous:
            parser.error("keys.json changed during sync; rerun to merge the new bindings")
        if previous is not None:
            backup_keys(keys, previous)
        put(keys, (json.dumps(merged, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))

    details = [f"{added} new bindings"]
    if migrated:
        details.append(f"{migrated} migrated")
    if pruned:
        details.append(f"{pruned} stale removed")
    if cleaned:
        details.append(f"{cleaned} legacy removed")
    print(f"Herdr ADE synced to {home} ({', '.join(details)})")

    if not args.clean_legacy:
        leftover = [name for name in LEGACY_MODS if (home / "mods" / name).exists()]
        if leftover:
            print(
                f"Note: found {len(leftover)} legacy unprefixed mod folder(s) ({', '.join(leftover)}). "
                "Kept untouched (safe if you also use herdr-orca); rerun with --clean-legacy to remove them."
            )

    if args.launch:
        launch = os.environ.get("HERDR_APP_EXE") or exe
        if not launch:
            parser.error("could not find herdr-app; set HERDR_APP_EXE")
        inner = dict(os.environ)
        inner["HERDR_APP_HOME"] = wslpath("-w", home) if wsl else str(home)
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


if __name__ == "__main__":
    main()
