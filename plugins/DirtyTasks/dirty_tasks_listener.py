"""One optional background subscription per DirtyTasks installation.

Only a random ownership token and health are stored. Stash supplies the connection
over a private pipe. All dispatch goes back through the installed plugin, so an
old worker cannot run tasks after a mode change or bypass approvals.

The running worker holds an exclusive lock on a file beside the database. The
operating system releases it the moment the process ends, including a crash or a
container restart, so a stored "connected" never outlives the worker and process
IDs, which a restart can reuse, are never compared.
"""
from __future__ import annotations

import errno
from functools import lru_cache
import json
import os
from pathlib import Path
import sys
import time
import uuid

if __name__ == "__main__":
    import dirty_tasks  # Install the same shared runtime paths as the plugin entry.

import dirty_plugins_storage as storage
import dirty_tasks_settings as settings

KEY = "listener"
EXPIRES = 50
# A launched worker takes the lock within moments; it waits longer only for a replaced one to exit.
STARTING = 30
_BUSY = {errno.EAGAIN, errno.EACCES, errno.EWOULDBLOCK, getattr(errno, "EDEADLOCK", errno.EAGAIN)}


def _lock_path():
    database = storage.database_path()
    return database.with_name(database.name + ".dirtytasks-listener.lock")


def _try_lock(fd):
    """Return True once this descriptor holds the lock and False while another holder has it.

    Other errors mean the filesystem has no locks; callers then rely on heartbeats.
    """
    try:
        if os.name == "nt":
            import msvcrt
            os.lseek(fd, 0, os.SEEK_SET)
            msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except OSError as error:
        if error.errno in _BUSY:
            return False
        raise


def _unlock(fd):
    if os.name == "nt":
        import msvcrt
        os.lseek(fd, 0, os.SEEK_SET)
        msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
    else:
        import fcntl
        fcntl.flock(fd, fcntl.LOCK_UN)


def _held():
    """Whether a worker holds the lock. Another probe holds it only for an instant, so retry briefly."""
    try:
        fd = os.open(_lock_path(), os.O_RDWR | os.O_CREAT, 0o600)
    except OSError:
        return True
    try:
        for _ in range(4):
            if _try_lock(fd):
                _unlock(fd)
                return False
            time.sleep(.02)
        return True
    except OSError:
        return True
    finally:
        os.close(fd)


def _running(state):
    """Fresh heartbeat, plus the lock when the worker reported holding one."""
    if not state.get("token"):
        return False
    age = time.time() - state.get("updated", 0)
    if state.get("state") == "starting" and not state.get("locked"):
        return 0 <= age < STARTING
    return 0 <= age < EXPIRES and (not state.get("locked") or _held())


@lru_cache(maxsize=1)
def _build():
    # Keep the fingerprint of the code this long-lived process started with.
    import hashlib
    digest = hashlib.sha256()
    for source in (Path(__file__), Path(__file__).with_name("dirty_tasks_subscription.py")):
        digest.update(source.read_bytes())
    return digest.hexdigest()


def _state(connection=None):
    return json.loads(storage.get_metadata(settings.NAMESPACE, KEY, connection=connection) or "{}")


def _fresh(state):
    return bool(state.get("token")) and 0 <= time.time() - state.get("updated", 0) < EXPIRES


def status():
    state = _state()
    if not state and settings.get_section("execution").get("listener") != "python":
        return {"state": "browser"}
    if not _running(state):
        return {"state": "offline", "failed": False}
    return _health(state)


def _health(state):
    result = {"state": state["state"], "failed": bool(state.get("failed"))}
    if state.get("issue"):
        result["issue"] = state["issue"]
    return result


def accepts(token):
    state = _state()
    if token is not None:
        return bool(token) and state.get("token") == token and _fresh(state)
    # A browser can take over during startup, disconnection or as soon as the worker ends.
    return state.get("state") != "connected" or state.get("failed") or not _running(state)


def _publish(token, state, failed=False, issue=None, locked=False):
    def update(current):
        if current.get("token") != token:
            return current
        return {"token": token, "updated": time.time(), "state": state, "failed": failed,
                "issue": issue, "build": _build(), "locked": locked}
    return storage.update_json_metadata(settings.NAMESPACE, KEY, update).get("token") == token


def _spawn(connection, token):
    import subprocess

    # No shell, command-line credentials, inherited plugin pipes or visible console.
    if not sys.executable or not Path(sys.executable).is_file():
        raise OSError("No Python executable")
    options = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {"start_new_session": True}
    worker = subprocess.Popen([sys.executable, "-B", str(Path(__file__).resolve())],
                              cwd=Path(__file__).resolve().parent.parent, stdin=subprocess.PIPE,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **options)
    with worker.stdin:
        worker.stdin.write(json.dumps([token, connection]).encode("ascii"))


def ensure(connection, restart=False):
    """Claim the worker atomically across tabs, then launch outside the transaction."""
    token = uuid.uuid4().hex
    try:
        build = _build()
    except OSError:
        return {"state": "offline", "failed": True, "issue": "launch"}
    with storage.transaction() as db:
        execution = storage.get_plugin_settings(settings.PLUGIN_ID, connection=db).get("execution") or {}
        if execution.get("listener") != "python":
            return {"state": "browser"}
        current = _state(db)
        if (_running(current) and current.get("build") == build and not restart
                and current["state"] != "offline"):
            return _health(current)
        storage._put_metadata(db, settings.NAMESPACE, KEY, json.dumps(
            {"token": token, "updated": time.time(), "state": "starting", "build": build}))
    try:
        _spawn(connection, token)
    except (OSError, ValueError):
        _publish(token, "offline", True, "launch")
    return status()


def _operation(client, token, action):
    result = client.call('mutation($args:Map!){runPluginOperation(plugin_id:"dirtyTasks",args:$args)}',
                         {"args": dict(action, listenerToken=token)})["runPluginOperation"]
    for _ in range(5):
        if isinstance(result, str):
            result = json.loads(result)
        elif isinstance(result, dict) and "output" in result:
            result = result["output"]
        else:
            break
    if not isinstance(result, dict) or result.get("error"):
        raise RuntimeError("DirtyTasks could not queue automation")
    return result


def _read_events(client, events):
    from http.client import HTTPException
    from ssl import SSLCertVerificationError
    from dirty_tasks_subscription import SubscriptionError, subscribe
    issue = "network"
    try:
        subscribe(client, events.put)
    except SubscriptionError as exc:
        issue = str(exc)
    except SSLCertVerificationError:
        issue = "certificate"
    except (OSError, ValueError, HTTPException):
        pass
    finally:
        events.put(("disconnected", issue))


def _hold(token):
    """Wait until a replaced worker exits. Return (descriptor, locked), or None once superseded."""
    try:
        fd = os.open(_lock_path(), os.O_RDWR | os.O_CREAT, 0o600)
    except OSError:
        # A mounted database may allow updates but forbid new files alongside it.
        return None, False
    while True:
        try:
            if _try_lock(fd):
                return fd, True
        except OSError:
            return fd, False  # No file locks on this filesystem: health relies on heartbeats.
        if not storage.database_path().is_file() or _state().get("token") != token:
            os.close(fd)
            return None
        time.sleep(.25)


def listen(token, connection):
    held = _hold(token)
    if held is None:
        return
    fd, locked = held
    try:
        _listen(token, connection, locked)
    finally:
        # Windows frees a closed handle's lock only eventually. Ending the process also releases it.
        if locked:
            _unlock(fd)
        if fd is not None:
            os.close(fd)


def _listen(token, connection, locked):
    from queue import Empty, Queue
    from threading import Thread
    from dirty_plugins_client import StashClient

    client = StashClient(connection, timeout=20)
    events = Queue()
    state, failed, issue = "starting", False, None
    retry_at, delay, heartbeat, check_at, revision = 0, 1, 0, 0, None
    while storage.database_path().is_file() and Path(__file__).is_file():
        now = time.monotonic()
        if now >= heartbeat:
            if not _publish(token, state, failed, issue, locked):
                return
            heartbeat = now + 15
        if now >= retry_at:
            retry_at = float("inf")
            Thread(target=_read_events, args=(client, events), daemon=True).start()
        try:
            event = events.get(timeout=2)
        except Empty:
            event = None
        # A mode switch while waiting must also cancel the next HTTP health check.
        if not storage.database_path().is_file() or _state().get("token") != token:
            return
        if isinstance(event, tuple):
            state, issue, heartbeat = "reconnecting", event[1], 0
            retry_at = time.monotonic() + delay
            delay = min(delay * 2, 30)
        elif event == "connected":
            state, issue, heartbeat, delay, check_at = "connected", None, 0, 1, 0

        # HTTP schedules remain usable behind proxies that reject WebSocket upgrades.
        # Browser checks and the worker share the same atomic per-slot claims.
        current = storage.get_plugin_revision(settings.PLUGIN_ID)
        try:
            due = time.time() >= check_at or current != revision
            if due or isinstance(event, dict):
                plugins = client.call("{plugins{id enabled}}")["plugins"]
                if not any(p["id"] == settings.PLUGIN_ID and p["enabled"] for p in plugins):
                    _publish(token, "offline", locked=locked)
                    return
            if isinstance(event, dict):
                if _operation(client, token, event).get("revoked"):
                    return
            if due:
                revision = current
                result = _operation(client, token, {"mode": "checkSchedules"})
                if result.get("revoked"):
                    return
                # Requests also renew a signed-in session, so check again well before it lapses.
                # The shared hub and DirtyTasks can be upgraded independently.
                age = getattr(client, "session_age", None)
                renew = time.time() + max(age / 2, 1) if age else float("inf")
                check_at = min(time.time() + 300, result.get("next") or float("inf"), renew)
                if failed:
                    failed, heartbeat = False, 0
        except (RuntimeError, ValueError, KeyError, OSError):
            # The plugin logs operation errors. Never copy server responses or credentials into status.
            check_at, revision = time.time() + 30, current
            failed, heartbeat = True, 0


if __name__ == "__main__":
    listen(*json.load(sys.stdin.buffer))
