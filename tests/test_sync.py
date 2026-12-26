import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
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

    def sync(self, *args, home=None, succeed=True, env_extra=None):
        env = dict(self.env)
        if home is not None:
            env["HERDR_APP_HOME"] = str(home)
        if env_extra:
            env.update(env_extra)
        run = subprocess.run([sys.executable, str(ROOT / "scripts/sync.py"), *args], env=env,
                             capture_output=True, text=True, timeout=20)
        self.assertEqual(run.returncode == 0, succeed, run.stdout + run.stderr)
        return run

    def expected_assets(self):
        names = [
            "layouts/herdr-ade.json",
            "mods/herdr-ade/main.js",
            "mods/herdr-ade/NOTICE",
            "mods/ade-sidebar/main.js",
            "mods/ade-tabs/main.js",
            "mods/ade-pane/main.js",
            "mods/ade-status/main.js",
            "themes/herdr-ade-dark.json",
            "themes/herdr-ade-light.json",
            "themes/herdr-ade-modern-dark.json",
            "themes/herdr-ade-modern-light.json",
        ]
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
               "layout:herdr-ade": {"ctrl-shift-k": "terminal",
                                     "ctrl-alt-pageup": {"command": "user.move", "args": {"by": -1}}}}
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
        self.assertEqual(merged["layout:herdr-ade"]["ctrl-alt-pageup"], {"command": "user.move", "args": {"by": -1}})
        self.sync("--dev")
        self.assertEqual(keys.read_bytes(), deployed)
        self.assertEqual(cached.read_text(), "unsaved work")
        self.assertEqual([p.read_bytes() for p in self.dev.glob("keys.json.bak-*")], [original])

    def test_prunes_stale_files_while_preserving_generated_and_cache(self):
        stale = self.dev / "mods/ade-pane/obsolete/old.js"
        stale.parent.mkdir(parents=True)
        stale.write_text("export default 1;\n")
        dts = self.dev / "mods/herdr-ade/herdr.d.ts"
        dts.parent.mkdir(parents=True)
        dts.write_text("declare module 'herdr' {}\n")
        runtime = self.dev / "mods/herdr-ade/runtime.json"
        runtime.write_text("{}\n")
        cache = self.dev / "mods/herdr-ade/.cache/state.json"
        cache.parent.mkdir(parents=True)
        cache.write_text("{}\n")

        run = self.sync("--dev")
        self.assertIn("1 stale removed", run.stdout)
        self.assertFalse(stale.exists())
        self.assertFalse(stale.parent.exists())
        self.assertTrue(dts.exists())
        self.assertTrue(runtime.exists())
        self.assertTrue(cache.exists())

    def test_check_flag_stages_all_mods_and_aborts_before_writing_on_failure(self):
        if os.name == "nt":
            self.skipTest("POSIX stub script")
        stub = self.user / "herdr-app-stub"
        log = self.user / "checked.txt"
        stub.write_text('#!/bin/sh\nprintf "%s\\n" "$2" >> "$ADE_CHECK_LOG"\n')
        stub.chmod(0o755)
        self.sync("--dev", "--check", env_extra={"HERDR_APP_EXE": str(stub), "ADE_CHECK_LOG": str(log)})
        checked = [Path(line).name for line in log.read_text().splitlines()]
        self.assertIn("herdr-ade", checked)
        self.assertIn("ade-sidebar", checked)
        self.assertEqual(len(checked), 15)

        bad_home = self.user / "bad-dev"
        fail_stub = self.user / "herdr-app-fail"
        fail_stub.write_text('#!/bin/sh\necho "boom" >&2\nexit 1\n')
        fail_stub.chmod(0o755)
        run = self.sync("--dev", "--check", home=bad_home, succeed=False, env_extra={"HERDR_APP_EXE": str(fail_stub)})
        self.assertIn("herdr-app check failed", run.stderr)
        self.assertFalse(bad_home.exists())

    def test_uninstall_removes_owned_assets_and_default_keys_only(self):
        self.sync("--dev")
        unrelated = self.dev / "mods/user-custom/main.js"
        unrelated.parent.mkdir(parents=True)
        unrelated.write_text("// keep\n")
        keys = self.dev / "keys.json"
        data = json.loads(keys.read_text())
        data["global"] = {"alt-x": "custom.cmd"}
        data["layout:herdr-ade"]["ctrl-shift-k"] = "user.find"
        keys.write_text(json.dumps(data, indent=2) + "\n")

        self.sync("--dev", "--uninstall")
        self.assertFalse((self.dev / "mods/herdr-ade").exists())
        self.assertFalse((self.dev / "mods/ade-sidebar").exists())
        self.assertFalse((self.dev / "layouts/herdr-ade.json").exists())
        self.assertEqual(list((self.dev / "themes").glob("herdr-ade-*.json")), [])
        self.assertFalse((self.dev / "preview.png").exists())
        self.assertTrue(unrelated.exists())
        remaining = json.loads(keys.read_text())
        self.assertEqual(remaining["global"], {"alt-x": "custom.cmd"})
        self.assertEqual(remaining["layout:herdr-ade"], {"ctrl-shift-k": "user.find"})
        self.assertNotIn("mod:herdr-ade", remaining)

        # Non-matching preview.png (owned by another layout) is preserved.
        self.sync("--dev")
        (self.dev / "preview.png").write_bytes(b"different-preview")
        self.sync("--dev", "--uninstall")
        self.assertEqual((self.dev / "preview.png").read_bytes(), b"different-preview")

    def test_sync_sh_wrapper_delegates_to_sync_py(self):
        if os.name == "nt" or not shutil.which("sh"):
            self.skipTest("POSIX sh wrapper test")
        run = subprocess.run(["sh", str(ROOT / "scripts/sync.sh"), "--dev"], env=self.env,
                             capture_output=True, text=True, timeout=20)
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertTrue((self.dev / "mods/herdr-ade/main.js").is_file())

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
        if os.name == "nt":
            self.skipTest("POSIX stub script")
        self.primary.mkdir(parents=True)
        stub = self.user / "app stub"
        marker = self.user / "ran.txt"
        stub.write_text('#!/bin/sh\necho ran > "$ADE_MARKER"\n')
        stub.chmod(0o755)
        env = {**self.env, "HERDR_APP_EXE": str(stub), "ADE_MARKER": str(marker)}
        run = subprocess.run([sys.executable, str(ROOT / "scripts/sync.py"), "--launch"], env=env,
                             capture_output=True, text=True, timeout=20)
        self.assertNotEqual(run.returncode, 0)
        self.assertIn("--launch requires --dev", run.stderr)
        self.assertFalse(marker.exists())
        self.assertEqual(list(self.primary.iterdir()), [])

    def test_launch_starts_one_window_on_that_app_home(self):
        if os.name == "nt":
            self.skipTest("POSIX stub script")
        stub = self.user / "app stub"
        report = self.user / "launch.txt"
        stub.write_text('#!/bin/sh\nprintf "%s\\n%s\\n" "$HERDR_APP_HOME" "$WSLENV" > "$ADE_REPORT"\n')
        stub.chmod(0o755)
        env = {**self.env, "HERDR_APP_EXE": str(stub), "ADE_REPORT": str(report)}
        run = subprocess.run([sys.executable, str(ROOT / "scripts/sync.py"), "--dev", "--launch"], env=env,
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
        if os.name == "nt":
            self.skipTest("POSIX minimal PATH check")
        minimal = self.user / "bin"
        minimal.mkdir()
        for tool in ("sh", "dirname", "python3", "wslpath"):
            found = shutil.which(tool)
            if found:
                (minimal / tool).symlink_to(found)
        env = {**self.env, "PATH": str(minimal)}
        env.pop("HERDR_APP_EXE", None)
        run = subprocess.run([sys.executable, str(ROOT / "scripts/sync.py"), "--dev", "--launch"], env=env,
                             capture_output=True, text=True, timeout=20)
        self.assertNotEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertIn("HERDR_APP_EXE", run.stderr)

    def test_migrates_unmodified_retired_keys_and_preserves_overrides(self):
        self.dev.mkdir(parents=True)
        keys = self.dev / "keys.json"
        old = {
            "layout:herdr-ade": {
                "ctrl-[": "my-tabs.prev-agent",
                "ctrl-]": "user.custom-next-agent",
                "shift-delete": "herdr-ade.deleteSelected",
                "alt-[": "herdr-ade.navBack",
                "alt-]": "user.custom-next-tab",
                "ctrl-shift-e": {"command": "layout.toggle", "args": {"id": "panel"}},
                "cmd-shift-e": "herdr-ade.focusSidebar",
                "cmd-e": {"command": "layout.toggle", "args": {"id": "panel"}},
                "ctrl-shift-j": "herdr-ade.focusSidebar",
                "ctrl-shift-g": {"command": "layout.toggle", "args": {"id": "drawer"}},
                "cmd-shift-g": {"command": "user.custom-g", "args": {}},
                "ctrl-alt-[": "my-tabs.prev-space",
                "cmd-w": "my-tabs.close-tab",
                "cmd-n": "mod.open:new-worktree",
                "ctrl-shift-a": "herdr-ade.agents",
            }
        }
        original = json.dumps(old).encode("utf-8")
        keys.write_bytes(original)
        run = self.sync("--dev")
        self.assertIn("12 retired removed", run.stdout)
        merged = json.loads(keys.read_text())
        self.assertNotIn("ctrl-[", merged["layout:herdr-ade"])
        self.assertNotIn("shift-delete", merged["layout:herdr-ade"])
        self.assertNotIn("cmd-e", merged["layout:herdr-ade"])
        self.assertNotIn("ctrl-shift-j", merged["layout:herdr-ade"])
        self.assertNotIn("ctrl-shift-a", merged["layout:herdr-ade"])
        self.assertEqual(merged["layout:herdr-ade"]["ctrl-]"], "user.custom-next-agent")
        self.assertEqual(merged["layout:herdr-ade"]["ctrl-alt-up"], "ade-tabs.prev-agent")
        self.assertEqual(merged["layout:herdr-ade"]["ctrl-alt-down"], "ade-tabs.next-agent")
        self.assertEqual(merged["layout:herdr-ade"]["ctrl-alt-["], "ade-tabs.prev-space")
        self.assertEqual(merged["layout:herdr-ade"]["cmd-w"], "ade-tabs.close-tab")
        self.assertEqual(merged["layout:herdr-ade"]["cmd-n"], "mod.open:ade-new-worktree")
        self.assertEqual(merged["layout:herdr-ade"]["alt-["], "tab.prev")
        self.assertEqual(merged["layout:herdr-ade"]["alt-]"], "user.custom-next-tab")
        self.assertEqual(merged["layout:herdr-ade"]["ctrl-shift-e"], "herdr-ade.files")
        self.assertEqual(merged["layout:herdr-ade"]["cmd-shift-e"], "herdr-ade.files")
        self.assertEqual(merged["layout:herdr-ade"]["ctrl-shift-g"], "herdr-ade.scm")
        self.assertEqual(merged["layout:herdr-ade"]["cmd-shift-g"], {"command": "user.custom-g", "args": {}})
        self.assertEqual([p.read_bytes() for p in self.dev.glob("keys.json.bak-*")], [original])

        # Uninstall cleans any unmodified retired default while preserving the override.
        keys.write_text(json.dumps({"layout:herdr-ade": {
            "ctrl-[": "ade-tabs.prev-agent",
            "ctrl-]": "user.custom-next-agent",
            "alt-[": "herdr-ade.navBack",
            "ctrl-shift-e": {"command": "layout.toggle", "args": {"id": "panel"}},
            "cmd-shift-e": "herdr-ade.focusSidebar",
            "cmd-e": {"command": "layout.toggle", "args": {"id": "panel"}},
            "ctrl-shift-j": "herdr-ade.focusSidebar",
            "ctrl-shift-g": {"command": "layout.toggle", "args": {"id": "drawer"}},
        }}, indent=2) + "\n")
        self.sync("--dev", "--uninstall")
        remaining = json.loads(keys.read_text())
        self.assertEqual(remaining["layout:herdr-ade"], {"ctrl-]": "user.custom-next-agent"})
