"""Authored sources and staged installs."""
import json
import os
import platform
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# -B on discovery is not inherited by child processes.
sys.dont_write_bytecode = True
os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
_registry = json.loads((ROOT / "scripts/plugin-registry.json").read_text(encoding="utf-8"))
_directories = {item["directory"] for item in _registry}


def require_build():
    missing = [item["directory"] for item in _registry
               if not (ROOT / ".build/plugins" / item["directory"] / (item["id"] + ".yml")).exists()]
    if missing:
        raise RuntimeError("Missing staged plugins (" + ", ".join(missing) + "). Run `npm run build` first.")


def _path(base, plugin, file):
    if plugin not in _directories:
        raise ValueError("Unknown plugin directory: " + plugin)
    return base / plugin / file


def source_path(plugin, file=""):
    return _path(ROOT / "plugins", plugin, file)


def runtime_path(plugin, file=""):
    require_build()
    path = _path(ROOT / ".build/plugins", plugin, file)
    if not path.exists():
        raise RuntimeError("Missing staged runtime file: " + str(path) + ". Run `npm run build`.")
    return path


def program_package():
    """The package that holds this system's Go program, or None on Windows, where the hub ships it."""
    if os.name == "nt":
        return None
    arch = {"x86_64": "amd64", "aarch64": "arm64"}.get(platform.machine(), platform.machine())
    return "program-dirtyPlugins-" + sys.platform + "-" + arch


def program_path(package):
    """A staged program package."""
    require_build()
    path = ROOT / ".build/plugins" / package
    if not path.is_dir():
        raise RuntimeError("Missing staged program: " + str(path) + ". Run `npm run build`.")
    return path


def install_program(plugins):
    """Copy this system's staged Go program where its package belongs in a plugins folder."""
    package = program_package()
    source = program_path(package) / "dirty-plugins-hub" if package else runtime_path("DirtyPlugins", "dirty-plugins-hub.exe")
    target = plugins / (package or "dirtyPlugins") / source.name
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy(source, target)
    return target
