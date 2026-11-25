import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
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

    def test_fresh_detached_deployment(self):
        self.sync()
        for name in ("layouts/herdr-ade.json", "layouts/herdr-ade.png", "mods/herdr-ade/main.js",
                     "mods/herdr-ade/NOTICE", "themes/herdr-ade-dark.json", "themes/herdr-ade-light.json"):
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
        self.sync(home=self.dev)
        deployed = keys.read_bytes()
        merged = json.loads(deployed)
        for scope, bindings in old.items():
            for key, command in bindings.items():
                self.assertEqual(merged[scope][key], command)
        self.assertEqual(merged["mod:herdr-ade"]["ctrl-s"], "herdr-ade.save")
        self.sync()
        self.assertEqual(keys.read_bytes(), deployed)
        self.assertEqual(cached.read_text(), "unsaved work")
        self.assertEqual([p.read_bytes() for p in self.dev.glob("keys.json.bak-*")], [original])

    def test_primary_requires_explicit_opt_in(self):
        self.primary.mkdir(parents=True)
        run = self.sync(home=self.primary, succeed=False)
        self.assertIn("without --main", run.stderr)
        self.assertEqual(list(self.primary.iterdir()), [])
        self.sync("--main", home=self.dev)
        self.assertTrue((self.primary / "mods/herdr-ade/main.js").exists())
        self.assertFalse(self.dev.exists())

    def test_malformed_keys_stops_before_installing(self):
        self.dev.mkdir(parents=True)
        (self.dev / "keys.json").write_text("{ ")
        run = self.sync(succeed=False)
        self.assertIn("could not merge keys.json", run.stderr)
        self.assertEqual((self.dev / "keys.json").read_text(), "{ ")
        self.assertFalse((self.dev / "mods").exists())

    def test_refuses_symlink_into_primary(self):
        target = self.primary / "layouts"
        target.mkdir(parents=True)
        self.dev.mkdir()
        (self.dev / "layouts").symlink_to(target, target_is_directory=True)
        run = self.sync(succeed=False)
        self.assertIn("refusing to replace a symlink", run.stderr)
        self.assertEqual(list(target.iterdir()), [])
        self.assertFalse((self.dev / "mods").exists())
