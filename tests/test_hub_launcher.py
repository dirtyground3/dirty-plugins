"""The hub's POSIX launcher: which program it runs, and what it asks the hub's page to install."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

from plugin_paths import ROOT, source_path

SHELL = shutil.which("sh")
LAUNCHER = ROOT / "native/dirtyplugins/launcher/dirty-plugins-hub"
# The hub's page looks for this in a failed call (plugins/DirtyPlugins/src/program.ts).
NEEDED = re.compile(re.search(r"^const NEEDED = /(.+)/;$", source_path("DirtyPlugins", "src/program.ts").read_text(encoding="utf-8"), re.M).group(1))


@unittest.skipUnless(SHELL, "needs a POSIX shell")
class HubLauncher(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.plugins = self.base / "plug ins ü"
        self.hub = self.plugins / "dirtyPlugins"
        self.hub.mkdir(parents=True)
        self.script(self.hub / "dirty-plugins-hub", LAUNCHER.read_text(encoding="utf-8"))
        self.write(self.hub / "dirtyPlugins.yml", "name: DirtyPlugins\n")
        self.write(self.hub / "program-version", "200\n")
        (self.plugins / "dirtyRank").mkdir()
        self.tools = self.base / "tools"
        self.tools.mkdir()
        self.system("Linux", "x86_64")

    def write(self, path, text):
        path.parent.mkdir(exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="\n")
        return path

    def script(self, path, text):
        self.write(path, text).chmod(0o755)

    def system(self, system, machine):
        self.script(self.tools / "uname", f'#!/bin/sh\n[ "$1" = -m ] && echo {machine} || echo {system}\n')

    def program(self, package, version="200\n"):
        self.script(self.plugins / package / "dirty-plugins-hub", f'#!/bin/sh\necho "{package} $# $(cat)"\n')
        if version is not None:
            self.write(self.plugins / package / "version", version)

    def launch(self, command="../dirtyPlugins/dirty-plugins-hub", folder=None):
        # As Stash runs a sibling: the command joined to the calling plugin's folder, the request on stdin.
        return subprocess.run([SHELL, "-c", 'PATH="$(cd "$1" && pwd):$PATH"; shift; exec "$@"', "sh", self.tools.as_posix(),
                               ((folder or self.plugins / "dirtyRank") / command).as_posix(), "one argument"],
                              input=b"request", capture_output=True, timeout=30)

    def refused(self, **options):
        result = self.launch(**options)
        self.assertEqual(result.returncode, 1, result)
        message = json.loads(result.stdout)["error"]
        self.assertIn(message.encode(), result.stderr)
        self.assertNotIn("plug ins", message)
        return message

    def test_each_system_runs_its_own_package(self):
        for system, machine, package in (("Linux", "x86_64", "linux-amd64"), ("Linux", "aarch64", "linux-arm64"),
                                         ("Darwin", "arm64", "darwin-arm64"), ("Darwin", "x86_64", "darwin-amd64")):
            with self.subTest(package):
                self.system(system, machine)
                self.assertEqual(NEEDED.search(self.refused()).group(1), "program-dirtyPlugins-" + package)
                self.program("program-dirtyPlugins-" + package)
                result = self.launch()
                self.assertEqual((result.returncode, result.stdout.decode().strip()), (0, f"program-dirtyPlugins-{package} 1 request"), result.stderr)
                self.assertEqual(self.launch("dirty-plugins-hub", self.hub).stdout, result.stdout)

    def test_an_older_or_unfinished_program_is_asked_for_again(self):
        for version in ("199\n", "", None):
            with self.subTest(version):
                shutil.rmtree(self.plugins / "program-dirtyPlugins-linux-amd64", ignore_errors=True)
                self.program("program-dirtyPlugins-linux-amd64", version)
                message = self.refused()
                self.assertIn("needs a newer program", message)
                self.assertEqual(NEEDED.search(message).group(1), "program-dirtyPlugins-linux-amd64")
        self.program("program-dirtyPlugins-linux-amd64", "201\n")
        self.assertEqual(self.launch().returncode, 0, "a newer program runs with an older hub")

    def test_problems_a_reinstall_cannot_fix_ask_for_no_program(self):
        self.program("program-dirtyPlugins-linux-amd64")
        self.system("Linux", "riscv64")
        message = self.refused()
        self.assertIn("Linux riscv64", message)
        self.assertIsNone(NEEDED.search(message))
        self.system("Linux", "x86_64")
        if os.name != "nt":  # Windows files have no execute permission.
            program = self.plugins / "program-dirtyPlugins-linux-amd64/dirty-plugins-hub"
            program.chmod(0o644)
            message = self.refused()
            self.assertIn("not executable", message)
            self.assertIsNone(NEEDED.search(message))
        stray = self.base / "work"
        self.script(stray / "dirty-plugins-hub", LAUNCHER.read_text(encoding="utf-8"))
        message = self.refused(command="dirty-plugins-hub", folder=stray)
        self.assertIn("stray dirty-plugins-hub", message)
        self.assertIsNone(NEEDED.search(message))


if __name__ == "__main__":
    unittest.main()
