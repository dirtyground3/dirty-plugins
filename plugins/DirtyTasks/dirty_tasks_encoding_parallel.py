"""Run-local resource accounting. One Stash worker owns the journal and all file workers."""
from __future__ import annotations

from collections import Counter
from contextlib import contextmanager
from contextvars import ContextVar
import os
from pathlib import Path
import shutil
import subprocess
import threading
import time

from dirty_tasks_encoding_rules import Cancelled, PERFORMANCE, PluginError, performance_settings

# The context is set only while preparing one operation. Nested quality workers get it explicitly.
current = ContextVar("encoding_work", default=None)


def limits_for(settings):
    options = performance_settings(settings.get("performance", {}))
    profile = options["profile"]
    custom = profile == "custom"
    preset = next(p for p in PERFORMANCE["profiles"] if p["value"] == ("balanced" if custom else profile))
    processors = max(1, os.cpu_count() or 1)
    limits = {key: preset[key] for key in PERFORMANCE["fields"] if key in preset}
    limits["cpu"] = max(1, processors * preset["percent"] // 100)
    if custom:
        limits.update({k: options[k] for k in limits if k in options})
    share = max(1, limits["cpu"] // min(limits["files"], limits["ffmpeg"]))
    limits["decode"] = share
    limits["threads"] = min(limits["cpu"], options.get("threads", share) if custom else share)
    limits.update(profile=profile, priority=options.get("priority", preset["priority"]) if custom else preset["priority"],
                  gpu=options.get("gpu") if custom else None,
                  fallback=options.get("fallback", PERFORMANCE["defaultFallback"]) if custom else PERFORMANCE["defaultFallback"],
                  space=options.get("space", 0) if custom else 0,
                  waitForSpace=custom and options.get("waitForSpace", False), folders=options.get("folders", []))
    return limits


def device(op):
    return op["identity"]["device"]


def file_keys(op, limits):
    """The filesystem limit and all enclosing folder limits apply together."""
    rule = op["rule"]
    yield ("rule", rule["id"]), rule.get("maxFiles", limits["files"])
    yield ("drive", device(op)), limits["perDrive"]
    for folder in limits["folders"]:
        if Path(folder["path"]) in Path(op["source"]).parents:
            yield ("folder", folder["path"]), folder["files"]


def space_needed(op):
    estimate = float(op.get("mbps") or 0) * 1e6 * op["media"]["duration"] / 8
    return max(op["identity"]["size"], int(estimate * 1.2))


def select_batch(operations, limits):
    """Reserve projected space together, without charging for already-written outputs twice."""
    selected, blocked = [], []
    counts, reserved, free = Counter(), Counter(), {}
    floor = max(64 * 1024 ** 2, limits["space"] * 1024 ** 3)
    for op in operations:
        if op["status"] != "ready":
            continue
        keys = list(file_keys(op, limits))
        if any(counts[key] >= cap for key, cap in keys):
            continue
        disk = device(op)
        try:
            if disk not in free:
                free[disk] = shutil.disk_usage(Path(op["source"]).parent).free
            size = space_needed(op)
            if free[disk] < size + floor:
                blocked.append(op)
                continue
            if free[disk] < reserved[disk] + size + floor:
                continue
        except OSError as error:
            op.update(status="failed", reason=str(error))
            continue
        selected.append(op)
        reserved[disk] += size
        counts.update(key for key, _ in keys)
        if len(selected) == limits["files"]:
            break
    return selected, blocked


class Budget:
    """Acquire each process's resources in one step. No waiting while holding another slot."""
    def __init__(self, limits):
        self.limits = limits
        self.condition = threading.Condition()
        self.used = Counter()
        self.active = {}
        self.stopped = threading.Event()
        self.error = None
        self.encoders = {}
        self.file_counts = Counter()

    @contextmanager
    def preview_file(self, op):
        keys = list(file_keys(op, self.limits))
        with self.condition:
            while any(self.file_counts[key] >= cap for key, cap in keys):
                self.check()
                self.condition.wait(0.25)
            self.file_counts.update(key for key, _ in keys)
        try:
            yield
        finally:
            with self.condition:
                self.file_counts.subtract(key for key, _ in keys)
                self.condition.notify_all()

    def abort(self, error):
        with self.condition:
            if self.error is None:
                self.error = error
            self.stopped.set()
            self.condition.notify_all()

    def check(self):
        if self.stopped.is_set():
            raise Cancelled("Run stopped")

    @contextmanager
    def slots(self, **requests):
        with self.condition:
            if any(amount > self.limits[key] for key, amount in requests.items()):
                raise PluginError("Media process exceeds the configured resource limit")
            while any(self.used[key] + amount > self.limits[key] for key, amount in requests.items()):
                self.check()
                self.condition.wait(0.25)
            self.check()
            self.used.update(requests)
        try:
            yield
        finally:
            with self.condition:
                self.used.subtract(requests)
                self.condition.notify_all()

    def snapshot(self):
        with self.condition:
            return {"active": list(self.active.values()), "used": dict(self.used),
                    "limits": {k: v for k, v in self.limits.items() if isinstance(v, int) and not isinstance(v, bool)}}


class Work:
    def __init__(self, budget, op, preview=False):
        self.budget = budget
        self.limits = budget.limits
        self.op = op
        self.preview = preview

    @contextmanager
    def bind(self):
        token = current.set(self)
        try:
            yield
        finally:
            current.reset(token)

    def report(self, stage, fraction=None):
        if self.preview:
            return
        with self.budget.condition:
            self.budget.active[self.op["id"]] = {"id": self.op["id"], "fileId": self.op["fileId"],
                "name": Path(self.op["source"]).name, "stage": stage, "progress": fraction, "encoder": self.op.get("encoder")}

    def stage(self, stage, **requests):
        self.report("Waiting · " + stage)
        return self.budget.slots(**requests)


def process_options(command):
    """Lower only the child priority. Never change Stash's or Python's priority."""
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    work = current.get()
    priority = work.limits["priority"] if work else "normal"
    if priority != "normal":
        if os.name == "nt":
            flags |= subprocess.IDLE_PRIORITY_CLASS if priority == "low" else subprocess.BELOW_NORMAL_PRIORITY_CLASS
        elif shutil.which("nice"):
            command = ["nice", "-n", "10" if priority == "low" else "5", *command]
    return command, flags


def gpu_args(encoder):
    work = current.get()
    gpu = work.limits["gpu"] if work else None
    return ["-gpu", str(gpu)] if gpu is not None and encoder.endswith("_nvenc") else []


def attempt_hardware(retry, stop):
    """Allow a busy device up to a minute to become available."""
    for attempt in range(13 if retry else 1):
        if attempt:
            for _ in range(20):
                stop()
                time.sleep(0.25)
        yield attempt
