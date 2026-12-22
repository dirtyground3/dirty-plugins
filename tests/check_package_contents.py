"""Check existing ZIPs against staging. Run through npm run test:packages."""
import json
import re
import sys
import zipfile
from pathlib import Path

from plugin_paths import ROOT, runtime_path

# Installs need no source, tooling, tests or runtime data (the build's allowlist rule).
FORBIDDEN = re.compile(r"(^|/)(src|runtime|__pycache__|node_modules|tests)(/|$)|\.sqlite|\.(py|pyc|pyo|bak|ts|tsx|map)$", re.I)

PROGRAMS = ["bin/dirty-plugins-hub-darwin-amd64", "bin/dirty-plugins-hub-darwin-arm64", "bin/dirty-plugins-hub-linux-amd64",
            "bin/dirty-plugins-hub-linux-arm64", "dirty-plugins-hub", "dirty-plugins-hub.exe"]


def check(directory):
    registry = json.loads((ROOT / "scripts/plugin-registry.json").read_text(encoding="utf-8"))
    for plugin in registry:
        staged = runtime_path(plugin["directory"])
        expected = {path.relative_to(staged).as_posix(): path for path in staged.rglob("*") if path.is_file()}
        with zipfile.ZipFile(directory / (plugin["id"] + ".zip")) as archive:
            files = [item.filename for item in archive.infolist() if not item.is_dir()]
            assert len(files) == len(set(files)), "Duplicate ZIP members: " + plugin["id"]
            assert set(files) == set(expected), "ZIP contents differ from staging: " + plugin["id"]
            assert plugin["id"] + ".yml" in files, "Manifest must be at the ZIP root"
            assert not [name for name in files if FORBIDDEN.search(name)], "Source or runtime data in package: " + plugin["id"]
            modes = {item.filename: (item.create_system, item.external_attr >> 16 & 0o777) for item in archive.infolist()}
            for name in files:
                program = re.fullmatch(r"(bin/)?dirty-plugins-hub[^/]*", name)
                assert modes[name] == (3, 0o755 if program else 0o644), "Wrong file mode: " + name + " " + str(modes[name])
                assert archive.read(name) == expected[name].read_bytes(), "Different ZIP bytes: " + name
                # Packages ship release bundles; development maps stay local.
                assert not (name.endswith(".js") and b"sourceMappingURL" in archive.read(name)), "Source map in package: " + name
            if plugin["id"] == "dirtyPlugins":
                programs = sorted(name for name in files if "dirty-plugins-hub" in name)
                assert programs == PROGRAMS, "The hub must ship every system's program: " + str(programs)
                assert archive.read("dirty-plugins-hub").startswith(b"#!/bin/sh\n"), "The launcher needs LF line endings"
        print(plugin["id"] + ": " + str(len(expected)) + " staged files verified")


if __name__ == "__main__":
    check(Path(sys.argv[1]).resolve())
