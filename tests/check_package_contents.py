"""Check existing ZIPs against staging. Run through npm run test:packages."""
import json
import re
import sys
import zipfile
from pathlib import Path

from plugin_paths import ROOT, program_path, runtime_path

# Installs need no source, tooling, tests or runtime data (the build's allowlist rule).
FORBIDDEN = re.compile(r"(^|/)(src|runtime|__pycache__|node_modules|tests)(/|$)|\.sqlite|\.(py|pyc|pyo|bak|ts|tsx|map)$", re.I)

PROGRAMS = {"program-dirtyPlugins-darwin-amd64": b"\xcf\xfa\xed\xfe", "program-dirtyPlugins-darwin-arm64": b"\xcf\xfa\xed\xfe",
            "program-dirtyPlugins-linux-amd64": b"\x7fELF", "program-dirtyPlugins-linux-arm64": b"\x7fELF"}
# Stash stops a package download after 10 seconds, so every ZIP must stay small enough for a slow connection.
LARGEST_ZIP = 7_000_000


def check(directory):
    registry = json.loads((ROOT / "scripts/plugin-registry.json").read_text(encoding="utf-8"))
    packages = [(plugin["id"], runtime_path(plugin["directory"])) for plugin in registry]
    packages += [(package, program_path(package)) for package in PROGRAMS]
    for package, staged in packages:
        expected = {path.relative_to(staged).as_posix(): path for path in staged.rglob("*") if path.is_file()}
        assert (directory / (package + ".zip")).stat().st_size <= LARGEST_ZIP, "Too large for Stash's download limit: " + package
        with zipfile.ZipFile(directory / (package + ".zip")) as archive:
            files = [item.filename for item in archive.infolist() if not item.is_dir()]
            assert len(files) == len(set(files)), "Duplicate ZIP members: " + package
            assert set(files) == set(expected), "ZIP contents differ from staging: " + package
            # A program package has no manifest, so Stash does not take it for a plugin.
            assert [name for name in files if name.endswith(".yml")] == ([] if package in PROGRAMS else [package + ".yml"]), \
                "Only a plugin has a manifest, at its ZIP root: " + package
            assert not [name for name in files if FORBIDDEN.search(name)], "Source or runtime data in package: " + package
            modes = {item.filename: (item.create_system, item.external_attr >> 16 & 0o777) for item in archive.infolist()}
            for name in files:
                program = name in ("dirty-plugins-hub", "dirty-plugins-hub.exe")
                assert modes[name] == (3, 0o755 if program else 0o644), "Wrong file mode: " + name + " " + str(modes[name])
                assert archive.read(name) == expected[name].read_bytes(), "Different ZIP bytes: " + name
                # Packages ship release bundles; development maps stay local.
                assert not (name.endswith(".js") and b"sourceMappingURL" in archive.read(name)), "Source map in package: " + name
            if package == "dirtyPlugins":
                assert archive.read("dirty-plugins-hub").startswith(b"#!/bin/sh\n"), "The launcher needs LF line endings"
                assert archive.read("dirty-plugins-hub.exe").startswith(b"MZ"), "The hub ships the Windows program"
                version = archive.read("program-version")
            elif package in PROGRAMS:
                assert archive.read("dirty-plugins-hub").startswith(PROGRAMS[package]), "Wrong system's program: " + package
                assert archive.read("version") == version, "The hub would refuse its own program: " + package
                # Stash writes the files in order, so the launcher never runs a half-written program.
                assert files[-1] == "version", "The version must come last: " + package
        print(package + ": " + str(len(expected)) + " staged files verified")


if __name__ == "__main__":
    check(Path(sys.argv[1]).resolve())
