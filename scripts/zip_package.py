"""Write one staged plugin as a ZIP: python scripts/zip_package.py <staged folder> <zip>.

Equal contents give an equal ZIP on every system. Stash keeps the Unix modes, so the hub's launcher
and programs stay executable on Linux and macOS even when the package was built on Windows.
"""
import re
import sys
import zipfile
from pathlib import Path

PROGRAM = re.compile(r"(bin/)?dirty-plugins-hub[^/]*")


def write(staged, target):
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name, path in sorted((path.relative_to(staged).as_posix(), path) for path in staged.rglob("*") if path.is_file()):
            info = zipfile.ZipInfo(name)
            info.create_system, info.compress_type = 3, zipfile.ZIP_DEFLATED
            info.external_attr = (0o100000 | (0o755 if PROGRAM.fullmatch(name) else 0o644)) << 16
            archive.writestr(info, path.read_bytes(), compresslevel=9)


if __name__ == "__main__":
    write(Path(sys.argv[1]), Path(sys.argv[2]))
