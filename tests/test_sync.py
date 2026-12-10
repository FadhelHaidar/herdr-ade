import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
from tempfile import TemporaryDirectory
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]


class SyncTest(unittest.TestCase):
    def setUp(self):
        profile = TemporaryDirectory(prefix="ade profile ")
        self.addCleanup(profile.cleanup)
        self.user = Path(profile.name)
        self.primary = self.user / ".config/herdr-app"
        self.dev = self.primary.with_name("herdr-app-dev")
        self.env = {**os.environ, "HOME": str(self.user), "USERPROFILE": str(self.user)}
        self.env.pop("HERDR_APP_HOME", None)

    def sync(self, *args, home=None, succeed=True):
        env = dict(self.env)
        if home is not None:
            env["HERDR_APP_HOME"] = str(home)
        run = subprocess.run(["sh", ROOT / "scripts/sync.sh", *args], env=env,
                             capture_output=True, text=True, timeout=20)
        self.assertEqual(run.returncode == 0, succeed, run.stdout + run.stderr)
        return run

    def expected_assets(self):
        names = ["layouts/herdr-ade.json", "mods/herdr-ade/main.js",
                 "mods/herdr-ade/NOTICE", "mods/better-sidebar/main.js", "mods/my-tabs/main.js",
                 "mods/my-pane/main.js", "themes/herdr-ade-dark.json", "themes/herdr-ade-light.json",
                 "themes/herdr-ade-modern-dark.json", "themes/herdr-ade-modern-light.json"]
        if (ROOT / "preview.png").is_file():
            names.append("preview.png")
        return names

    def test_default_installs_to_existing_primary(self):
        run = self.sync(succeed=False)
        self.assertIn("could not find the existing primary app home", run.stderr)
        self.primary.mkdir(parents=True)
        run = self.sync()
        for name in self.expected_assets():
            self.assertEqual((self.primary / name).read_bytes(), (ROOT / name).read_bytes())
        self.assertEqual(json.loads((self.primary / "keys.json").read_bytes()),
                         json.loads((ROOT / "keys.json").read_bytes()))
        self.assertIn("Ctrl+Shift+L", run.stdout)
        self.assertNotIn("HERDR_APP_HOME", run.stdout)
        self.assertFalse(self.dev.exists())

    def test_fresh_detached_dev_deployment(self):
        self.sync("--dev")
        for name in self.expected_assets():
            self.assertEqual((self.dev / name).read_bytes(), (ROOT / name).read_bytes())
        self.assertEqual(json.loads((self.dev / "keys.json").read_bytes()),
                         json.loads((ROOT / "keys.json").read_bytes()))
        self.assertFalse(self.primary.exists())

    def test_merges_keys_without_overwriting_or_rebacking_up(self):
        self.dev.mkdir(parents=True)
        keys = self.dev / "keys.json"
        old = {"global": {"alt-k": "terminal"}, "layout:2code": {"ctrl-shift-k": "2code.find"},
               "layout:herdr-ade": {"ctrl-shift-k": "terminal"}}
        original = json.dumps(old).encode("utf-8-sig")
        keys.write_bytes(original)
        cached = self.dev / "mods/herdr-ade/.cache/recovery/draft.txt"
        cached.parent.mkdir(parents=True)
        cached.write_text("unsaved work")
        self.sync("--dev", home=self.dev)
        deployed = keys.read_bytes()
        merged = json.loads(deployed)
        for scope, bindings in old.items():
            for key, command in bindings.items():
                self.assertEqual(merged[scope][key], command)
        self.assertEqual(merged["mod:herdr-ade"]["ctrl-s"], "herdr-ade.save")
        self.sync("--dev")
        self.assertEqual(keys.read_bytes(), deployed)
        self.assertEqual(cached.read_text(), "unsaved work")
        self.assertEqual([p.read_bytes() for p in self.dev.glob("keys.json.bak-*")], [original])

    def test_migrates_legacy_better_sidebar_bindings_preserving_custom_overrides(self):
        self.dev.mkdir(parents=True)
        keys = self.dev / "keys.json"
        old = {
            "layout:herdr-ade": {
                "ctrl-shift-b": "my-custom.panel-toggle",
                "cmd-shift-b": "better-sidebar.toggle-panel",
                "ctrl-alt-]": "better-sidebar.next-space",
                "ctrl-alt-[": "better-sidebar.prev-space",
                "ctrl-]": "better-sidebar.next-agent",
                "ctrl-[": "better-sidebar.prev-agent",
            }
        }
        original = json.dumps(old).encode("utf-8")
        keys.write_bytes(original)
        run = self.sync("--dev")
        self.assertIn("migrated", run.stdout)
        deployed = keys.read_bytes()
        merged = json.loads(deployed)
        ade = merged["layout:herdr-ade"]
        self.assertEqual(ade["ctrl-shift-b"], "my-custom.panel-toggle")
        self.assertEqual(ade["cmd-shift-b"], {"command": "layout.toggle", "args": {"id": "panel"}})
        self.assertEqual(ade["ctrl-alt-]"], "my-tabs.next-space")
        self.assertEqual(ade["ctrl-alt-["], "my-tabs.prev-space")
        self.assertEqual(ade["ctrl-]"], "my-tabs.next-agent")
        self.assertEqual(ade["ctrl-["], "my-tabs.prev-agent")
        self.assertEqual([p.read_bytes() for p in self.dev.glob("keys.json.bak-*")], [original])
        # Second sync is idempotent and creates no extra backup.
        self.sync("--dev")
        self.assertEqual(keys.read_bytes(), deployed)
        self.assertEqual(len(list(self.dev.glob("keys.json.bak-*"))), 1)

    def test_dev_refuses_primary_and_default_ignores_herdr_app_home(self):
        self.primary.mkdir(parents=True)
        run = self.sync("--dev", home=self.primary, succeed=False)
        self.assertIn("with --dev", run.stderr)
        self.assertEqual(list(self.primary.iterdir()), [])
        self.sync(home=self.dev)
        self.assertTrue((self.primary / "mods/herdr-ade/main.js").exists())
        self.assertFalse(self.dev.exists())

    def test_malformed_keys_stops_before_installing(self):
        self.dev.mkdir(parents=True)
        (self.dev / "keys.json").write_text("{ ")
        run = self.sync("--dev", succeed=False)
        self.assertIn("could not merge keys.json", run.stderr)
        self.assertEqual((self.dev / "keys.json").read_text(), "{ ")
        self.assertFalse((self.dev / "mods").exists())

    def test_refuses_symlink_into_primary(self):
        target = self.primary / "layouts"
        target.mkdir(parents=True)
        self.dev.mkdir()
        (self.dev / "layouts").symlink_to(target, target_is_directory=True)
        run = self.sync("--dev", succeed=False)
        self.assertIn("refusing to replace a symlink", run.stderr)
        self.assertEqual(list(target.iterdir()), [])
        self.assertFalse((self.dev / "mods").exists())

    def test_refuses_checkout_containment(self):
        for bad in (ROOT, ROOT / "nested-dev-home"):
            run = self.sync("--dev", home=bad, succeed=False)
            self.assertIn("outside the source checkout", run.stderr)
            self.assertFalse((ROOT / "nested-dev-home").exists())

    def test_allows_symlinked_parent_above_home(self):
        alias_dir = TemporaryDirectory(prefix="ade alias ")
        self.addCleanup(alias_dir.cleanup)
        link = Path(alias_dir.name) / "profile-link"
        link.symlink_to(self.user, target_is_directory=True)
        dev_via_link = link / ".config/herdr-app-dev"
        self.sync("--dev", home=dev_via_link)
        self.assertTrue((self.dev / "mods/herdr-ade/main.js").is_file())

    def test_launch_requires_dev(self):
        self.primary.mkdir(parents=True)
        stub = self.user / "app stub"
        marker = self.user / "ran.txt"
        stub.write_text('#!/bin/sh\necho ran > "$ADE_MARKER"\n')
        stub.chmod(0o755)
        env = {**self.env, "HERDR_APP_EXE": str(stub), "ADE_MARKER": str(marker)}
        run = subprocess.run(["sh", ROOT / "scripts/sync.sh", "--launch"], env=env,
                             capture_output=True, text=True, timeout=20)
        self.assertNotEqual(run.returncode, 0)
        self.assertIn("--launch requires --dev", run.stderr)
        self.assertFalse(marker.exists())
        self.assertEqual(list(self.primary.iterdir()), [])

    def test_launch_starts_one_window_on_that_app_home(self):
        # The stub stands in for herdr-app: what matters is the environment the
        # window gets, since that is what separates it from the daily one.
        stub = self.user / "app stub"
        report = self.user / "launch.txt"
        stub.write_text('#!/bin/sh\nprintf "%s\\n%s\\n" "$HERDR_APP_HOME" "$WSLENV" > "$ADE_REPORT"\n')
        stub.chmod(0o755)
        env = {**self.env, "HERDR_APP_EXE": str(stub), "ADE_REPORT": str(report)}
        run = subprocess.run(["sh", ROOT / "scripts/sync.sh", "--dev", "--launch"], env=env,
                             capture_output=True, text=True, timeout=20)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertIn("Launched", run.stdout)
        self.assertNotIn("In Windows PowerShell", run.stdout)
        for _ in range(50):
            if report.exists() and report.read_text().strip():
                break
            time.sleep(0.1)
        lines = report.read_text().splitlines()
        home = lines[0]
        wslenv = lines[1] if len(lines) > 1 else ""
        wsl = "microsoft" in platform.release().lower() and bool(shutil.which("wslpath"))
        expected = (
            subprocess.check_output(["wslpath", "-w", str(self.dev.resolve())], text=True).strip()
            if wsl else str(self.dev.resolve())
        )
        self.assertEqual(home, expected)
        if wsl:
            self.assertIn("HERDR_APP_HOME", wslenv.split(":"))

    def test_launch_without_an_app_says_which_variable_to_set(self):
        # Provide a minimal PATH that has sh/python3 (and wslpath if present)
        # so herdr-app is guaranteed absent even if installed on the host.
        minimal = self.user / "bin"
        minimal.mkdir()
        for tool in ("sh", "dirname", "python3", "wslpath"):
            found = shutil.which(tool)
            if found:
                (minimal / tool).symlink_to(found)
        env = {**self.env, "PATH": str(minimal)}
        env.pop("HERDR_APP_EXE", None)
        run = subprocess.run(["sh", ROOT / "scripts/sync.sh", "--dev", "--launch"], env=env,
                             capture_output=True, text=True, timeout=20)
        self.assertNotEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertIn("HERDR_APP_EXE", run.stderr)

