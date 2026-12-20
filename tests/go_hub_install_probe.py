"""Opt-in installation prototype for the Go hub (docs/dirtyplugins-go-migration.md, step 1).

python -B tests/go_hub_install_probe.py --binary <stash.exe>                Windows, this machine
python -B tests/go_hub_install_probe.py --binary ./stash-macos              macOS or Linux, natively
python -B tests/go_hub_install_probe.py --docker linux/amd64                Stash's Alpine image
python -B tests/go_hub_install_probe.py --docker linux/arm64 --user 65534:65534

Run after `npm run build`; needs Go (and Docker for --docker). Never touches port 9999 or the
installed plugins: each run starts a disposable Stash with its plugins under a path containing a
space and non-ASCII letters, and a local package source serving the hub and two independent sibling probes.
It installs DirtyStats and DirtyMultiscreen from staging and exercises their hub
operations, including reopening grids saved before the Go upgrade.

The run installs today's Python hub, then updates the same package to a Go build whose manifest
runs `./dirty-plugins-hub`: Windows must resolve dirty-plugins-hub.exe beside the
manifest, Unix a POSIX launcher that execs bin/dirty-plugins-hub-<os>-<arch>. Python is made
unavailable for every Go call. The run then checks updates, reload, restart, lookalikes in Stash's
working directory and on its PATH, missing, denied and unsupported binaries, an update while the
executable runs, and recovery with saved settings intact.
With FFmpeg available to Stash, it also scans and identifies synthetic videos with no browser open:
the DirtyTasks probe's scene hooks must queue one job per Scan or Identify for exactly the changed
scenes, and a due schedule must create one backup. The probe records plans and runs their backup actions.
Each check prints PASS, FAIL or INFO; the exit status is 1 if any check failed.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from functools import partial
import hashlib
import http.server
import io
import json
import os
from pathlib import Path
import platform
import re
import shutil
import socket
import statistics
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import zipfile

from plugin_paths import ROOT, runtime_path

MODULE = ROOT / "native" / "dirtyplugins"
LAUNCHER = MODULE / "launcher" / "dirty-plugins-hub"
TARGETS = ("windows/amd64", "linux/amd64", "linux/arm64", "darwin/amd64", "darwin/arm64")
PYTHON_EXEC = 'exec:\n  - python\n  - "{pluginDir}/dirty_plugins.py"\n'
GO_EXEC = 'exec:\n  - ./dirty-plugins-hub\n'
PLUGIN_DIRECTORY = "plug ins \u00fc"
RESULTS = []
# The DirtyTasks probe's hooks, as the Go DirtyTasks manifest will declare them.
TASKS_HOOKS = """hooks:
  - name: Queue automation after Scan or Identify
    description: Records each scene a running Scan or Identify changes and queues one DirtyTasks job.
    triggeredBy:
      - Scene.Create.Post
      - Scene.Update.Post
    defaultArgs:
      mode: sceneHook
"""
SCRAPER = """name: Dirty probe
sceneByFragment:
  action: scrapeJson
  queryURL: {url}/scene.json
  scraper: probe
jsonScrapers:
  probe:
    scene:
      Title: title
"""
IDENTIFIED = "Identified by the probe"


def report(status, name, detail=""):
    RESULTS.append(status)
    print(status + ": " + name + (" -- " + detail if detail else ""), flush=True)


def check(name, condition, detail=""):
    report("PASS" if condition else "FAIL", name, detail)
    return condition


def wait_for(function, timeout=180, abort=None):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        reason = abort() if abort else None
        if reason:
            raise RuntimeError(reason)
        try:
            result = function()
            if result:
                return result
        except Exception as error:
            last = error
        time.sleep(.5)
    raise RuntimeError("Timed out: " + str(last))


class Binaries:
    """Probe builds per target and label; the label is the version the probe reports."""

    def __init__(self, go, root):
        self.go, self.root, self.built = go, root, {}

    def path(self, target, label):
        key = (target, label)
        if key not in self.built:
            goos, goarch = target.split("/")
            output = self.root / label / ("dirty-plugins-hub-" + goos + "-" + goarch + (".exe" if goos == "windows" else ""))
            environment = dict(os.environ, CGO_ENABLED="0", GOOS=goos, GOARCH=goarch)
            subprocess.run([self.go, "build", "-tags", "hubprobe", "-trimpath", "-ldflags", "-s -w -buildid= -X main.Version=" + label,
                            "-o", str(output), "./cmd/dirty-plugins-hub"], cwd=MODULE, env=environment, check=True)
            self.built[key] = output
        return self.built[key]


class Source:
    """A local package source with a fixed-name hub and a separately installed test caller."""

    def __init__(self, root, binaries):
        self.root, self.binaries, self.step = root, binaries, 0
        self.hub = "dirty-plugins-hub"
        self.root.mkdir()
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(root)))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.port = self.server.server_address[1]
        self.sizes = {}
        (self.root / "scene.json").write_text(json.dumps({"title": IDENTIFIED}), encoding="utf-8")
        # The sibling has no executable of its own. Its manifest never changes.
        self.sibling = ""
        for plugin in ("dirtyRank", "dirtyTasks"):
            sibling = self.root / (plugin + ".zip")
            with zipfile.ZipFile(sibling, "w") as archive:
                archive.writestr(plugin + ".yml", "name: Sibling probe " + plugin + "\nversion: 1.0.0\ninterface: raw\n"
                                 "exec:\n  - ../dirtyPlugins/dirty-plugins-hub\n" + (TASKS_HOOKS if plugin == "dirtyTasks" else ""))
            self.sibling += (f"- id: {plugin}\n  name: Sibling probe {plugin}\n  version: '1.0.0'\n"
                             f"  date: '2026-01-01 00:00:00'\n  path: '{plugin}.zip'\n"
                             f"  sha256: '{hashlib.sha256(sibling.read_bytes()).hexdigest()}'\n")
        for plugin, directory in (("dirtyStats", "DirtyStats"), ("multiscreen", "DirtyMultiscreen")):
            staged = runtime_path(directory)
            manifest = (staged / (plugin + ".yml")).read_text(encoding="utf-8")
            assert not re.search(r"^exec:", manifest, re.M), manifest
            version = re.search(r"^version:\s+(\S+)", manifest, re.M).group(1)
            package = self.root / (plugin + ".zip")
            with zipfile.ZipFile(package, "w", zipfile.ZIP_DEFLATED) as archive:
                for file in sorted(staged.rglob("*")):
                    if file.is_file():
                        assert file.suffix not in (".py", ".pyc"), file
                        archive.write(file, file.relative_to(staged).as_posix())
            self.sibling += (f"- id: {plugin}\n  name: {directory}\n  version: '{version}'\n"
                             f"  date: '2026-01-01 00:00:00'\n  path: '{plugin}.zip'\n"
                             f"  sha256: '{hashlib.sha256(package.read_bytes()).hexdigest()}'\n")

    def publish(self, kind, label):
        staged = runtime_path("DirtyPlugins")
        manifest = (staged / "dirtyPlugins.yml").read_text(encoding="utf-8")
        assert PYTHON_EXEC in manifest, "the staged hub manifest no longer runs dirty_plugins.py"
        files = {path.relative_to(staged).as_posix(): (path.read_bytes(), 0o644) for path in staged.rglob("*") if path.is_file()}
        if kind == "go":
            files = {name: entry for name, entry in files.items() if not name.endswith((".py", ".pyc"))}
            files["dirtyPlugins.yml"] = (manifest.replace(PYTHON_EXEC, GO_EXEC).encode(), 0o644)
            for license_file in (MODULE / "licenses").glob("*.txt"):
                files["licenses/" + license_file.name] = (license_file.read_bytes(), 0o644)
            launcher = LAUNCHER.read_bytes()
            assert b"\r" not in launcher, "the launcher must keep LF line endings"
            files[self.hub] = (launcher, 0o755)
            for target in TARGETS:
                binary = self.binaries.path(target, label)
                name = self.hub + ".exe" if target.startswith("windows") else "bin/" + binary.name
                files[name] = (binary.read_bytes(), 0o755)
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
            for name, (data, mode) in sorted(files.items()):
                info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
                info.create_system, info.external_attr, info.compress_type = 3, (0o100000 | mode) << 16, zipfile.ZIP_DEFLATED
                archive.writestr(info, data)
        data = buffer.getvalue()
        self.sizes[kind] = len(data)
        (self.root / (label + ".zip")).write_bytes(data)
        self.step += 1
        index = self.root / "index.yml"
        index.write_text("- id: dirtyPlugins\n  name: DirtyPlugins\n  version: '" + label + "'\n"
                         "  date: '2026-01-01 00:00:%02d'\n  path: '%s.zip'\n  sha256: '%s'\n" % (self.step, label, hashlib.sha256(data).hexdigest()) + self.sibling,
                         encoding="utf-8")
        # Stash caches the source by Last-Modified, which has one-second resolution.
        stamp = time.time() + self.step * 10
        os.utime(index, (stamp, stamp))
        return files


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


class Stash:
    """Common GraphQL helpers; subclasses start Stash and reach its files."""

    url = ""

    def gql(self, query, variables=None, timeout=120):
        request = urllib.request.Request(self.url + "/graphql", json.dumps({"query": query, "variables": variables or {}}).encode(),
                                         {"Content-Type": "application/json"})
        with urllib.request.urlopen(request, timeout=timeout) as response:
            result = json.load(response)
        if result.get("errors"):
            raise RuntimeError("; ".join(error.get("message", str(error)) for error in result["errors"]))
        return result["data"]

    def op(self, mode, caller="dirtyPlugins", **args):
        value = self.gql("mutation($caller:ID!,$args:Map!){runPluginOperation(plugin_id:$caller,args:$args)}",
                         {"caller": caller, "args": dict(args, mode=mode)})["runPluginOperation"]
        for _ in range(4):
            if isinstance(value, str):
                value = json.loads(value)
            elif isinstance(value, dict) and value.get("error"):
                raise RuntimeError(value["error"])
            elif isinstance(value, dict) and "output" in value:
                value = value["output"]
            else:
                break
        return value

    def failure(self, mode, **args):
        try:
            return "unexpected success: " + json.dumps(self.op(mode, **args))
        except Exception as error:
            return str(error)

    def timed(self, mode, count=7, **args):
        durations = []
        for _ in range(count):
            started = time.perf_counter()
            self.op(mode, **args)
            durations.append((time.perf_counter() - started) * 1000)
        return statistics.median(durations)

    def add_source(self):
        self.gql("mutation($sources:[PackageSourceInput!]){configureGeneral(input:{pluginPackageSources:$sources}){pluginPackageSources{url}}}",
                 {"sources": [{"name": "Go hub probe", "url": self.source_url, "local_path": ""}]})

    def install(self, mutation="installPackages", package="dirtyPlugins"):
        self.gql("mutation($packages:[PackageSpecInput!]!){" + mutation + "(type:Plugin,packages:$packages)}",
                 {"packages": [{"id": package, "sourceURL": self.source_url}]})
        wait_for(lambda: not self.gql("{jobQueue{id}}")["jobQueue"])
        self.gql("mutation{reloadPlugins}")
        return {item["package_id"]: item["version"] for item in self.gql("{installedPackages(type:Plugin){package_id version}}")["installedPackages"]}

    def wait_started(self):
        wait_for(lambda: self.gql("{version{version}}"))


class LocalStash(Stash):
    """Stash run natively from --binary on Windows; UnixStash adapts it to macOS and Linux."""

    platform = ("windows", "amd64")

    def __init__(self, binary, source, binaries):
        # Stash starts in the fixture folder, so a relative --binary must be resolved first.
        self.binary, self.source, self.binaries, self.process, self.log = Path(binary).resolve(), source, binaries, None, None
        self.root = Path(tempfile.mkdtemp(prefix="dirty go hub \u00fc-"))
        self.plugin_dir = self.root / PLUGIN_DIRECTORY / "dirtyPlugins"
        self.source_url = "http://127.0.0.1:" + str(source.port) + "/index.yml"
        self.lookalike_dir = self.root / "path lookalikes"
        for name in ("media", "generated", "metadata", "cache", "blobs", PLUGIN_DIRECTORY, "scrapers", "path lookalikes"):
            (self.root / name).mkdir()
        config = {"database": str(self.root / "stash.sqlite"), "generated": str(self.root / "generated"),
                  "metadata": str(self.root / "metadata"), "cache": str(self.root / "cache"),
                  "blobs_path": str(self.root / "blobs"), "plugins_path": str(self.root / PLUGIN_DIRECTORY),
                  "scrapers_path": str(self.root / "scrapers"), "python_path": sys.executable}
        lines = [key + ": " + json.dumps(value) for key, value in config.items()]
        lines += ["stash:", "  - path: " + json.dumps(str(self.root / "media"))]
        (self.root / "config.yml").write_text("\n".join(lines), encoding="utf-8")
        self.environment = dict(os.environ, PATH=os.pathsep.join([str(self.lookalike_dir)] + self.search_path()))
        self.environment.pop("DIRTY_PLUGINS_DATABASE_PATH", None)
        try:
            self.start()
        except BaseException:
            print(self.log_tail(), flush=True)
            self.close()
            raise

    def search_path(self):
        # Stash only reaches Python through python_path: PATH keeps no interpreter or Store alias.
        return [entry for entry in os.environ.get("PATH", "").split(os.pathsep)
                if entry and not any((Path(entry) / name).exists() for name in ("python.exe", "python3.exe"))]

    def norm(self, path):
        return os.path.normcase(path)

    def start(self):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        assert port != 9999
        self.url = "http://127.0.0.1:" + str(port)
        self.log = (self.root / "stash.log").open("ab")
        self.process = subprocess.Popen([str(self.binary), "--config", str(self.root / "config.yml"), "--host", "127.0.0.1",
                                         "--port", str(port), "--nobrowser"], cwd=self.root, env=self.environment,
                                        stdout=self.log, stderr=self.log, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        process = self.process
        wait_for(lambda: self.gql("{version{version}}"),
                 abort=lambda: process.poll() is not None and "Stash exited with code %s" % process.returncode)

    def stop(self):
        if self.process:
            self.process.terminate()
            try:
                self.process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
            self.process = None
        if self.log:
            self.log.close()
            self.log = None

    def restart(self):
        self.stop()
        self.start()

    def close(self):
        self.stop()
        assert self.root.name.startswith("dirty go hub")
        shutil.rmtree(self.root, ignore_errors=True)

    def log_tail(self):
        return (self.root / "stash.log").read_text(encoding="utf-8", errors="replace")[-3000:]

    def set_python(self, available):
        self.gql("mutation($path:String){configureGeneral(input:{pythonPath:$path}){pythonPath}}",
                 {"path": sys.executable if available else ""})

    def put(self, relative, data):
        (self.root / relative).write_bytes(data)

    def media_tools(self):
        return all(shutil.which(name, path=self.environment["PATH"]) for name in ("ffmpeg", "ffprobe"))

    def executable(self):
        return str(self.plugin_dir / (self.source.hub + ".exe"))

    def modes(self):
        return {}

    def files(self):
        return sorted(path.relative_to(self.plugin_dir).as_posix() for path in self.plugin_dir.rglob("*") if path.is_file())

    def exists(self, name):
        return (self.plugin_dir / name).exists()

    def lookalike(self, place, label):
        target = (self.root if place == "working directory" else self.lookalike_dir) / (self.source.hub + ".exe")
        if label:
            shutil.copy(self.binaries.path("windows/amd64", label), target)
        else:
            target.unlink()

    def failure_modes(self):
        exe = Path(self.executable())
        exe.rename(exe.with_suffix(".off"))
        try:
            message = self.failure("probe")
            check("a missing executable fails the call and Stash does not run the POSIX launcher instead", "unexpected" not in message, message)
        finally:
            exe.with_suffix(".off").rename(exe)
        subprocess.run(["icacls", str(exe), "/deny", "*S-1-1-0:(X)"], check=True, stdout=subprocess.DEVNULL)
        try:
            message = self.failure("probe")
            check("denied execution fails the call", "unexpected" not in message, message)
        finally:
            subprocess.run(["icacls", str(exe), "/remove:d", "*S-1-1-0"], check=True, stdout=subprocess.DEVNULL)


class UnixStash(LocalStash):
    """Native macOS or Linux. macOS keeps python3 in /usr/bin beside the tools the launcher
    needs, so Stash's PATH holds only links to those tools."""

    TOOLS = ("uname", "dirname", "tr")

    def __init__(self, binary, source, binaries):
        machine = {"x86_64": "amd64", "amd64": "amd64", "arm64": "arm64", "aarch64": "arm64"}[platform.machine().lower()]
        self.platform = ("darwin" if sys.platform == "darwin" else "linux", machine)
        super().__init__(binary, source, binaries)

    def search_path(self):
        tools = self.root / "tools"
        tools.mkdir()
        for name in self.TOOLS:
            found = shutil.which(name)
            assert found, "the launcher needs " + name + " on PATH"
            os.symlink(found, tools / name)
        # Stash scans the synthetic videos with FFmpeg when the machine has it.
        for name in ("ffmpeg", "ffprobe"):
            if shutil.which(name):
                os.symlink(shutil.which(name), tools / name)
        return [str(tools)]

    def norm(self, path):
        return os.path.realpath(path)

    def executable(self):
        return str(self.plugin_dir / "bin" / ("dirty-plugins-hub-" + "-".join(self.platform)))

    def modes(self):
        return {name: oct((self.plugin_dir / name).stat().st_mode & 0o777)[2:] for name in self.files()}

    def lookalike(self, place, label):
        # Unix runs the launcher under the command's name, so the stray copy is a launcher.
        target = (self.root if place == "working directory" else self.lookalike_dir) / self.source.hub
        if label:
            shutil.copy(LAUNCHER, target)
            target.chmod(0o755)
        else:
            target.unlink()

    def failure_modes(self):
        binary, launcher = Path(self.executable()), self.plugin_dir / self.source.hub
        uname = self.root / "tools" / "uname"
        real_uname = os.path.realpath(uname)

        def fake_uname():
            uname.unlink()
            uname.write_text('#!/bin/sh\n[ "$1" = -m ] && echo riscv64 || exec "%s" "$@"\n' % real_uname, encoding="utf-8")
            uname.chmod(0o755)

        def real():
            uname.unlink()
            os.symlink(real_uname, uname)

        cases = [
            ("a missing binary gets the launcher's reinstall guidance", lambda: binary.rename(str(binary) + ".off"),
             lambda: Path(str(binary) + ".off").rename(binary), "is missing"),
            ("a binary without execute permission gets chmod guidance", lambda: binary.chmod(0o644), lambda: binary.chmod(0o755),
             "not executable"),
            ("an unsupported CPU names the system and the supported list", fake_uname, real, " riscv64"),
            ("a launcher without execute permission fails the call", lambda: launcher.chmod(0o644), lambda: launcher.chmod(0o755), ""),
        ]
        for name, breaks, repairs, expected in cases:
            breaks()
            try:
                message = self.failure("probe")
                check(name, "unexpected" not in message and expected in message, message)
            finally:
                repairs()


class DockerStash(Stash):
    def __init__(self, platform, user, source, binaries):
        self.source, self.binaries, self.user = source, binaries, user
        self.platform = tuple(platform.split("/"))
        self.image = "dirty-probe-stash:" + self.platform[1]
        suffix = str(os.getpid()) + "-" + self.platform[1]
        self.name, self.volume = "dirty-go-hub-probe-" + suffix, "dirty-go-hub-probe-" + suffix
        self.plugins = "/data/" + PLUGIN_DIRECTORY
        self.plugin_dir = self.plugins + "/dirtyPlugins"
        self.source_url = "http://host.docker.internal:" + str(source.port) + "/index.yml"
        config = "\n".join(["database: /data/stash.sqlite", "generated: /data/generated", "metadata: /data/metadata",
                            "cache: /data/cache", "blobs_path: /data/blobs", "plugins_path: " + json.dumps(self.plugins),
                            "scrapers_path: /data/scrapers", "stash:", "  - path: /data/media", ""])
        prepare = "mkdir -p /data/media /data/generated /data/metadata /data/cache /data/blobs /data/scrapers \"" + self.plugins + \
                  "\" && cat > /data/config.yml" + (" && chown -R " + user + " /data" if user else "")
        subprocess.run(["docker", "run", "--rm", "-i", "--platform", platform, "-v", self.volume + ":/data", "--entrypoint", "sh",
                        self.image, "-c", prepare], input=config.encode(), check=True)
        command = ["docker", "run", "-d", "--name", self.name, "--platform", platform, "-v", self.volume + ":/data",
                   "-e", "STASH_CONFIG_FILE=/data/config.yml",
                   "-e", "PATH=/opt/probe/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "-p", "127.0.0.1::9999"]
        # Stash calls user.Current(), so the account needs a passwd entry: use the image's nobody (65534).
        subprocess.run(command + (["--user", user] if user else []) + [self.image], check=True, stdout=subprocess.DEVNULL)
        try:
            self.root_sh("mkdir -p /opt/probe/bin")
            self.connect()
        except BaseException:
            print(self.log_tail(), flush=True)
            self.close()
            raise

    def connect(self):
        port = subprocess.run(["docker", "port", self.name, "9999/tcp"], check=True, capture_output=True, text=True).stdout
        self.url = "http://127.0.0.1:" + port.split()[0].rsplit(":", 1)[1]
        self.wait_started()

    def root_sh(self, script):
        # BusyBox runs the script even while a check hides /bin/sh.
        return subprocess.run(["docker", "exec", "-u", "0", self.name, "/bin/busybox", "sh", "-c", script],
                              check=True, capture_output=True, encoding="utf-8").stdout

    def restart(self):
        subprocess.run(["docker", "restart", self.name], check=True, stdout=subprocess.DEVNULL)
        self.connect()

    def close(self):
        subprocess.run(["docker", "rm", "-f", self.name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["docker", "volume", "rm", self.volume], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def log_tail(self):
        return subprocess.run(["docker", "logs", "--tail", "40", self.name], capture_output=True, text=True, errors="replace").stdout

    def put(self, relative, data):
        owner = self.user or "0:0"
        subprocess.run(["docker", "exec", "-i", "-u", "0", self.name, "/bin/busybox", "sh", "-c",
                        'cat > "$1" && chown ' + owner + ' "$1"', "sh", "/data/" + relative], input=data, check=True)

    def media_tools(self):
        return True

    def set_python(self, available):
        source, target = ("{}.off", "{}") if available else ("{}", "{}.off")
        for path in ("/usr/bin/python3", "/usr/bin/python"):
            self.root_sh("mv " + source.format(path) + " " + target.format(path))

    def executable(self):
        return self.plugin_dir + "/bin/dirty-plugins-hub-" + "-".join(self.platform)

    def norm(self, path):
        return path

    def modes(self):
        listing = self.root_sh("find \"" + self.plugin_dir + "\" -type f -exec stat -c '%a %n' {} +")
        return {line.split(" ", 1)[1][len(self.plugin_dir) + 1:]: line.split(" ", 1)[0] for line in listing.splitlines()}

    def files(self):
        return sorted(self.modes())

    def exists(self, name):
        return self.root_sh("[ -e \"" + self.plugin_dir + "/" + name + "\" ] && echo yes || echo no").strip() == "yes"

    def lookalike(self, place, label):
        # Stash's image runs in /; the container's PATH starts with /opt/probe/bin. Unix runs the
        # launcher under the command's name, so the stray copy is a launcher.
        target = ("/" if place == "working directory" else "/opt/probe/bin/") + self.source.hub
        if label:
            subprocess.run(["docker", "cp", str(LAUNCHER), self.name + ":" + target], check=True, stdout=subprocess.DEVNULL)
            self.root_sh("chmod 755 " + target)
        else:
            self.root_sh("rm " + target)

    def failure_modes(self):
        binary, launcher = self.executable(), self.plugin_dir + "/" + self.source.hub
        cases = [
            ("a missing binary gets the launcher's reinstall guidance", "mv '{b}' '{b}.off'", "mv '{b}.off' '{b}'", "is missing"),
            ("a binary without execute permission gets chmod guidance", "chmod -x '{b}'", "chmod +x '{b}'", "not executable"),
            ("an unsupported CPU names the system and the supported list",
             "printf '#!/bin/sh\\n[ \"$1\" = -m ] && echo riscv64 || /bin/uname \"$@\"\\n' > /opt/probe/bin/uname && chmod 755 /opt/probe/bin/uname",
             "rm /opt/probe/bin/uname", "Linux riscv64"),
            ("a launcher without execute permission fails the call", "chmod -x '{l}'", "chmod +x '{l}'", ""),
            ("a missing /bin/sh fails the call", "mv /bin/sh /bin/sh.off", "mv /bin/sh.off /bin/sh", ""),
        ]
        for name, breaks, repairs, expected in cases:
            self.root_sh(breaks.format(b=binary, l=launcher))
            try:
                message = self.failure("probe")
                check(name, "unexpected" not in message and expected in message, message)
            finally:
                self.root_sh(repairs.format(b=binary, l=launcher))


def scenario(stash, source):
    expected_platform = stash.platform
    stash.add_source()
    source.publish("python", "py-1")
    installed = stash.install()
    check("today's Python hub installs from the package source", installed.get("dirtyPlugins") == "py-1", str(installed))
    snapshot = stash.op("getAllSettings")
    check("the Python hub answers getAllSettings", isinstance(snapshot.get("settings"), dict))
    saved = stash.op("setSettings", pluginId="dirtyPlugins", settings={"probe": "saved by Python \u00fc"})
    python_ms = stash.timed("getSettings", pluginId="dirtyPlugins")
    grid_data = '{"session": {"seed": 9007199254740993}, "label": "ü &<>"}'
    grid = stash.op("gridSave", rows=2, columns=3, name="Saved by Python", data=grid_data, backendVersion=2)
    layout = stash.op("layoutSave", screens=1, name="Layout saved by Python", data='{"layout": {}}', backendVersion=2)

    stash.set_python(False)
    message = stash.failure("getSettings", pluginId="dirtyPlugins")
    check("with Python unavailable the Python hub fails", "unexpected" not in message, message)

    norm = stash.norm

    def probe(label, name, caller="dirtyPlugins"):
        result = stash.op("probe", caller=caller)
        expected_dir = str(stash.plugin_dir)[:-len("dirtyPlugins")] + caller
        same = norm(result.get("executable", "")) == norm(stash.executable())
        return check(name, result.get("version") == label and (result["goos"], result["goarch"]) == expected_platform and same
                     and result["arguments"] == [] and result["caller"] == caller
                     and norm(result["pluginDir"]) == norm(expected_dir)
                     and norm(result["hubRoot"]) == norm(str(stash.plugin_dir)),
                     json.dumps(result, ensure_ascii=False))

    started = time.perf_counter()
    go_files = source.publish("go", "go-1")
    build_seconds = time.perf_counter() - started
    started = time.perf_counter()
    installed = stash.install("updatePackages")
    install_seconds = time.perf_counter() - started
    check("the Go package updates the Python install in place", installed.get("dirtyPlugins") == "go-1", str(installed))
    probe("go-1", "Stash launches the packaged Go hub without Python (" + "/".join(expected_platform) + ")")
    check("the installed Go package contains no Python modules", not any(name.endswith(".py") for name in stash.files()))
    installed = stash.install(package="dirtyTasks")
    check("a sibling installs independently", "dirtyTasks" in installed, str(installed))
    probe("go-1", "the sibling reaches the same executable with its own identity", "dirtyTasks")
    stash.gql("mutation{setPluginsEnabled(enabledMap:{dirtyPlugins:false,dirtyTasks:true})}")
    try:
        states = {p["id"]: p["enabled"] for p in stash.gql("{plugins{id enabled}}")["plugins"]}
        check("the hub and sibling have independent enable switches", states == {"dirtyPlugins": False, "dirtyTasks": True}, str(states))
        report("INFO", "Stash response with the hub disabled", stash.failure("probe"))
        probe("go-1", "an enabled sibling can still use the installed executable", "dirtyTasks")
    finally:
        stash.gql("mutation{setPluginsEnabled(enabledMap:{dirtyPlugins:true,dirtyTasks:true})}")
    failure = stash.failure("setSettings", caller="dirtyTasks", pluginId="dirtyPlugins", settings={"wrong": True})
    check("a sibling cannot dispatch a hub write", "Unsupported DirtyTasks operation mode" in failure, failure)
    go_ms = stash.timed("getSettings", pluginId="dirtyPlugins")
    report("INFO", "median getSettings through Stash: Python %.0f ms, Go %.0f ms" % (python_ms, go_ms))
    report("INFO", "ZIP size: Python hub %.0f KB, Go hub with five binaries %.1f MB; update job %.1f s (builds %.0f s)"
           % (source.sizes["python"] / 1024, source.sizes["go"] / 1048576, install_seconds, build_seconds))
    report("INFO", "installed hub size %.1f MiB" % (sum(len(data) for data, _ in go_files.values()) / 1048576))
    check("the database saved by Python survives the update", stash.exists("dirty_plugins.sqlite3"))
    check("Go reads the setting written by Python", stash.op("getSettings", pluginId="dirtyPlugins") == saved)
    snapshot = stash.op("getAllSettings")
    check("Go reads the installed settings definition", "dirtyPlugins" in snapshot["settingsDefinitions"])
    check("the hub advertises its backend version", snapshot["backendVersions"]["dirtyPlugins"] == 2)
    for plugin in ("dirtyStats", "multiscreen"):
        installed = stash.install(package=plugin)
        check(plugin + " installs from staging as a frontend package", plugin in installed, str(installed))
    reopened = stash.op("gridGet", id=grid["id"], backendVersion=2)
    layouts = stash.op("layoutList", backendVersion=2)["layouts"]
    check("Go reopens saved grids and layouts without converting the stored JSON",
          reopened["data"] == grid_data and reopened["name"] == grid["name"] and layouts == [layout])
    recent = stash.op("gridRecent", rows=1, columns=2, name="Go autosave", data=grid_data, keep=1, backendVersion=2)["grid"]
    check("the shared hub saves recent Multiscreen grids without Python",
          stash.op("gridList", backendVersion=2)["grids"] == [recent, grid])
    sources = [str(stash.plugin_dir), str(stash.plugin_dir)[:-len("dirtyPlugins")] + "dirtyStats"]
    capacity = stash.op("capacity", paths=sources, backendVersion=2)
    check("the shared hub reports one volume for both Stats sources",
          capacity["total"] > 0 and len(capacity["volumes"]) == 1 and capacity["volumes"][0]["sources"] == sources)
    saved = stash.op("setSettings", pluginId="dirtyPlugins", settings={"probe": "saved by Go ü"},
                     expectedRevision=saved["revision"])
    check("Go updates the Python revision", saved["revision"] == 2)
    backup = stash.op("backupDatabase")["path"]
    check("Go creates an online backup beside the database", stash.exists(Path(backup).name))
    backup_settings = stash.op("getTaskSettings", caller="dirtyTasks", section="backup")
    saved_backup = stash.op("saveTaskSettings", caller="dirtyTasks", section="backup",
                            settings=dict(backup_settings["settings"], folder=str(stash.plugin_dir)),
                            expectedRevision=backup_settings["revision"])
    check("DirtyTasks saves backup options through Go", saved_backup["revision"] == backup_settings["revision"] + 1)
    stash.gql("mutation{runPluginTask(plugin_id:\"dirtyTasks\",description:\"DirtyTasks: backup: install probe\",args_map:{task:\"backup\"})}")
    wait_for(lambda: not stash.gql("{jobQueue{id}}")["jobQueue"])
    backup_status = stash.op("backupStatus", caller="dirtyTasks")
    archive = backup_status.get("success", {})
    check("the DirtyTasks Stash job creates a backup without Python",
          archive.get("size", 0) > 0 and archive.get("files", 0) >= 2 and stash.exists(Path(archive["path"]).name),
          json.dumps(backup_status, ensure_ascii=False))

    def executable_bits(step):
        modes = stash.modes()
        if modes:
            wanted = [name for name, (_, mode) in go_files.items() if mode == 0o755 and not name.endswith(".exe")]
            check("launcher and binaries are executable after " + step, all(int(modes.get(name, "0"), 8) & 0o111 == 0o111 for name in wanted),
                  ", ".join(modes.get(name, "missing") + " " + name for name in wanted))

    executable_bits("install")
    installed = stash.install(package="dirtyRank")
    check("another sibling installs independently", "dirtyRank" in installed, str(installed))
    pair = dict(caller="dirtyRank", categoryId="appearance", cohort="FEMALE", leftId="2", rightId="1",
                verdictId="go-install", backendVersion=1)
    recorded = stash.op("record", **pair, score=2, leftLevel=4)
    check("DirtyRank fits a levelled verdict in Stash without Python", recorded["verdict"] == ["1", "2", -2, 0]
          and recorded["left"]["pool"]["rating"] > recorded["right"]["pool"]["rating"])
    go_files = source.publish("go", "go-2")
    installed = stash.install("updatePackages")
    check("Stash replaced the idle executable without a reinstall", installed.get("dirtyPlugins") == "go-2", str(installed))
    probe("go-2", "a Go to Go update replaces the installed build")
    probe("go-2", "the unchanged sibling uses the updated hub", "dirtyTasks")
    undone = stash.op("undo", **pair)
    check("DirtyRank can undo a verdict written before the hub update", undone["undone"] and undone["left"]["pool"] is None
          and undone["right"]["pool"] is None)
    executable_bits("update")
    automation(stash, source)
    stash.gql("mutation{reloadPlugins}")
    probe("go-2", "the Go hub runs after reloadPlugins")
    stash.restart()
    probe("go-2", "the Go hub runs after a Stash restart")

    for place in ("working directory", "PATH"):
        # The realistic stray copy is a hub left behind: a probe build on Windows, a launcher on Unix.
        stash.lookalike(place, "lookalike")
        try:
            try:
                answered = stash.op("probe")
                outcome = "the packaged hub answered" if answered.get("version") == "go-2" else "the stray copy answered: " + json.dumps(answered)
            except Exception as error:
                outcome = "the stray copy refused" if "stray dirty-plugins-hub" in str(error) or "package is incomplete" in str(error) else "error: " + str(error)
            report("INFO", "Stash resolves ./dirty-plugins-hub in its " + place + " first: " + str(outcome != "the packaged hub answered").lower())
            check("a stray hub in Stash's " + place + " never answers for the package", outcome in ("the packaged hub answered", "the stray copy refused"), outcome)
        finally:
            stash.lookalike(place, None)
    stash.failure_modes()
    probe("go-2", "the Go hub runs again after the failure checks")

    # Update while the executable runs: Windows cannot replace an open .exe.
    # Publish before the call starts: compressing the binaries takes seconds on a slow runner.
    source.publish("go", "go-3")
    holder = threading.Thread(target=lambda: stash.failure("sleep", seconds=20), daemon=True)
    holder.start()
    time.sleep(3)
    try:
        installed = stash.install("updatePackages")
    except Exception as error:
        installed = {"error": str(error)}
    check("the busy update finished while the old executable still ran", holder.is_alive())
    holder.join()
    try:
        active = stash.op("probe").get("version")
    except Exception as error:
        active = str(error)
    if active != "go-3" and expected_platform[0] == "windows":
        report("INFO", "Stash response with the hub missing", active)
        check("a blocked Windows update leaves the hub uninstalled", "dirtyPlugins" not in installed and "error" not in installed,
              json.dumps(installed))
        installed = stash.install()
    check("the new build is installed after the busy update or Windows reinstall", installed.get("dirtyPlugins") == "go-3", str(installed))
    probe("go-3", "the updated hub answers")
    probe("go-3", "the sibling still works without reinstalling it", "dirtyTasks")
    read = stash.op("getSettings", pluginId="dirtyPlugins")
    check("busy update recovery preserves settings and revision", read == saved, json.dumps(read, ensure_ascii=False))
    write = stash.op("setSettings", pluginId="dirtyPlugins", settings={"probe": "after recovery"}, expectedRevision=read["revision"])
    check("and saves again", write["revision"] == read["revision"] + 1)


def synthetic(color):
    with tempfile.TemporaryDirectory(prefix="dirty-go-hub-media-") as folder:
        path = Path(folder) / "video.mp4"
        subprocess.run([shutil.which("ffmpeg"), "-v", "error", "-f", "lavfi", "-i", "color=c=" + color + ":size=160x90:rate=25",
                        "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(path)], check=True)
        return path.read_bytes()


def automation(stash, source):
    """DirtyTasks without a browser or background process: scene hooks during a Scan or Identify
    queue one job each, and every DirtyPlugins call checks the schedules."""
    if not (stash.media_tools() and shutil.which("ffmpeg")):
        report("INFO", "Scan, Identify and schedule checks skipped: FFmpeg is not available to Stash")
        return

    def runs():
        return stash.op("automationRuns", caller="dirtyTasks")

    def settle():
        wait_for(lambda: not stash.gql("{jobQueue{id}}")["jobQueue"])

    def configure(schedules, backup_trigger="manual"):
        execution = {"move": "scan", "rename": "identify", "backup": "schedule" if schedules else backup_trigger,
                     "encoding": {}, "schedules": schedules}
        current = stash.op("getTaskSettings", caller="dirtyTasks", section="execution")
        stash.op("saveTaskSettings", caller="dirtyTasks", section="execution",
                 settings=execution, expectedRevision=current["revision"])

    def backup_success():
        return stash.op("backupStatus", caller="dirtyTasks").get("success", {})

    existing = stash.op("getSettings", pluginId="dirtyTasks")["settings"]
    stash.op("setSettings", pluginId="dirtyTasks",
             settings=dict(existing, organization={"moveEnabled": True, "renameEnabled": True}))
    backup_before = backup_success()
    configure({}, "scan")
    for name, color in (("first", "red"), ("second", "blue")):
        stash.put("media/" + name + ".mp4", synthetic(color))
    stash.put("scrapers/dirtyProbe.yml", SCRAPER.format(url=stash.source_url.rsplit("/", 1)[0]).encode())
    stash.gql("mutation{reloadScrapers}")
    scan_input = {key: False for key in ("scanGenerateCovers", "scanGeneratePreviews", "scanGenerateImagePreviews",
                                         "scanGenerateSprites", "scanGeneratePhashes", "scanGenerateThumbnails")}

    def scan():
        job = stash.gql("mutation($input:ScanMetadataInput!){metadataScan(input:$input)}", {"input": scan_input})["metadataScan"]
        settle()
        return job

    def summary(items):
        return [(item["trigger"], item.get("jobId"), item["scenes"], item["actions"]) for item in items]

    job = scan()
    scenes = sorted(int(item["id"]) for item in stash.gql("{findScenes(filter:{per_page:-1}){scenes{id}}}")["findScenes"]["scenes"])
    found = runs()
    check("with no browser open, a Scan queues one DirtyTasks job for exactly its new scenes",
          len(scenes) == 2 and summary(found) == [("scan", str(job), scenes, ["move", "backup"])], json.dumps(found))
    after_scan = backup_success()
    check("the Scan automation job creates a backup", after_scan.get("time", 0) > backup_before.get("time", 0), json.dumps(after_scan))
    scan()
    check("a Scan that changes nothing queues nothing", len(runs()) == 1, json.dumps(runs()))
    stash.gql("mutation($id:ID!){sceneUpdate(input:{id:$id,details:\"Edited by hand\"}){id}}", {"id": str(scenes[0])})
    settle()
    check("a manual edit queues nothing", len(runs()) == 1, json.dumps(runs()))
    identify = {"sources": [{"source": {"scraper_id": "dirtyProbe"}}], "sceneIDs": [str(scenes[1])],
                "options": {"fieldOptions": [{"field": "title", "strategy": "OVERWRITE"}]}}
    job = stash.gql("mutation($input:IdentifyMetadataInput!){metadataIdentify(input:$input)}", {"input": identify})["metadataIdentify"]
    settle()
    title = stash.gql("query($id:ID!){findScene(id:$id){title}}", {"id": str(scenes[1])})["findScene"]["title"]
    found = runs()
    check("an Identify queues one DirtyTasks job for exactly the scene it changed",
          title == IDENTIFIED and summary(found[1:]) == [("identify", str(job), [scenes[1]], ["rename"])], title + " " + json.dumps(found))

    # Schedules: the next whole minute of Stash's own clock, all week.
    clock = datetime.fromisoformat(stash.op("probe")["localTime"])
    slot = (clock + timedelta(minutes=2 if clock.second > 40 else 1)).replace(second=0)
    configure({"backup": {"time": slot.strftime("%H:%M"), "days": list(range(7))}})
    stash.op("probe", caller="dirtyRank")  # The first call after the change starts the schedule from now.
    time.sleep((slot - clock).total_seconds() + 2)
    with ThreadPoolExecutor(max_workers=5) as pool:
        list(pool.map(lambda caller: stash.op("probe", caller=caller), ["dirtyRank", "dirtyPlugins"] * 3))
    settle()
    stash.op("getSettings", pluginId="dirtyPlugins")
    settle()
    found = [item for item in runs() if item["trigger"] == "schedule"]
    check("a due schedule runs once across simultaneous calls from any plugin",
          [item["actions"] for item in found] == [["backup"]] and abs(time.time() - found[0]["slot"]) < 300, json.dumps(found))
    after_schedule = backup_success()
    check("the scheduled job creates a backup", after_schedule.get("time", 0) > after_scan.get("time", 0), json.dumps(after_schedule))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--binary", help="Stash executable for Windows checks")
    target.add_argument("--docker", choices=("linux/amd64", "linux/arm64"), help="Run Stash's image (tagged dirty-probe-stash:<arch>)")
    parser.add_argument("--user", help="Docker uid:gid with a passwd entry in the image, as on a NAS (65534:65534)")
    parser.add_argument("--go", default=shutil.which("go") or r"C:\Program Files\Go\bin\go.exe")
    args = parser.parse_args()
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="backslashreplace")
    with tempfile.TemporaryDirectory(prefix="dirty-go-hub-probe-") as scratch:
        binaries = Binaries(args.go, Path(scratch) / "binaries")
        source = Source(Path(scratch) / "site", binaries)
        if args.binary:
            stash = (LocalStash if os.name == "nt" else UnixStash)(args.binary, source, binaries)
        else:
            stash = DockerStash(args.docker, args.user, source, binaries)
        try:
            scenario(stash, source)
        except Exception:
            print(stash.log_tail(), flush=True)
            raise
        finally:
            stash.close()
            source.server.shutdown()
            source.server.server_close()
    failed = RESULTS.count("FAIL")
    print("%d passed, %d failed, %d informational" % (RESULTS.count("PASS"), failed, RESULTS.count("INFO")), flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
