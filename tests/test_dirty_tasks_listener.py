"""DirtyTasks background listener ownership, mode switching and job protocol."""
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
import json
import os
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

from plugin_paths import runtime_path
sys.path.insert(0, str(runtime_path("DirtyTasks")))
import dirty_tasks as tasks
import dirty_tasks_autostart as autostart
import dirty_tasks_listener as listener
import dirty_tasks_subscription as subscription


class ListenerTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        environment = patch.dict(os.environ, {"DIRTY_PLUGINS_DATABASE_PATH": os.path.join(directory.name, "test.sqlite3")})
        environment.start()
        self.addCleanup(environment.stop)
        tasks.settings.migrate()
        self.connection = {"ApiKey": "test-key", "SessionCookie": {"Name": "test", "Value": "private"}}
        spawn = patch.object(listener, "_spawn")
        self.spawn = spawn.start()
        self.addCleanup(spawn.stop)

    def operation(self, **args):
        return tasks.run({"args": args, "server_connection": self.connection})

    def configure(self, choice):
        snap = tasks.settings.snapshot("execution")
        return self.operation(mode="saveTaskSettings", section="execution", expectedRevision=snap["revision"],
                              settings=dict(snap["settings"], listener=choice))["settings"]

    def test_browser_default_and_explicit_opt_in(self):
        self.operation(mode="checkSchedules")
        self.assertEqual(self.operation(mode="restartListener"), {"state": "browser"})
        with self.assertRaises(ValueError):
            self.configure("other")
        self.spawn.assert_not_called()
        self.assertEqual(self.configure("python")["listener"], "python")
        token = listener._state()["token"]
        self.spawn.assert_called_once_with(self.connection, token)
        self.assertEqual(self.operation(mode="listenerStatus"), {"state": "starting", "failed": False, "python": sys.version.split()[0]})
        self.assertEqual(set(listener._state()), {"token", "state", "updated", "build"})
        self.assertTrue(listener._publish(token, "connected"))
        self.assertTrue(listener.accepts(token))
        self.assertFalse(listener.accepts(None))
        self.assertTrue(self.operation(mode="queueAutomation")["skipped"])
        with patch.object(tasks.schedule, "check", return_value={"queued": []}) as check:
            self.operation(mode="checkSchedules")
            check.assert_not_called()
            self.operation(mode="checkSchedules", listenerToken=token)
            check.assert_called_once()
        self.assertNotIn("listener", self.configure("browser"))
        self.assertTrue(listener.accepts(None))
        self.assertFalse(listener._publish(token, "connected"))
        for mode in ("queueAutomation", "checkSchedules"):
            self.assertTrue(self.operation(mode=mode, listenerToken=token)["revoked"])

    def test_concurrent_tabs_replace_only_a_stale_worker_once(self):
        self.configure("python")
        old = listener._state()["token"]
        listener._publish(old, "connected")
        self.spawn.reset_mock()
        with patch.object(listener.time, "time", return_value=listener._state()["updated"] + listener.EXPIRES + 1):
            self.assertTrue(listener.accepts(None))
            with ThreadPoolExecutor(5) as pool:
                list(pool.map(listener.ensure, [self.connection] * 8))
            self.spawn.assert_called_once()
            self.assertFalse(listener.accepts(old))
            self.assertFalse(listener._publish(old, "connected"))
            self.assertNotEqual(old, listener._state()["token"])

    def hold_lock(self):
        """Hold the worker lock as a running worker process would."""
        fd = os.open(listener._lock_path(), os.O_RDWR | os.O_CREAT)
        self.assertTrue(listener._try_lock(fd))
        return fd

    def release_lock(self, fd):
        listener._unlock(fd)
        os.close(fd)

    def test_ended_worker_is_offline_at_once_and_replaced_once(self):
        self.configure("python")
        token = listener._state()["token"]
        fd = self.hold_lock()
        try:
            self.assertTrue(listener._publish(token, "connected", locked=True))
            self.assertEqual(listener.status(), {"state": "connected", "failed": False})
            self.assertFalse(listener.accepts(None))
            self.spawn.reset_mock()
            self.assertEqual(self.operation(mode="startListener"), {"state": "connected", "failed": False})
            self.spawn.assert_not_called()
        finally:
            # The process ended: a crash, a kill or a container restart. The heartbeat is still fresh.
            self.release_lock(fd)
        self.assertEqual(listener.status(), {"state": "offline", "failed": False})
        self.assertTrue(listener.accepts(None))
        with ThreadPoolExecutor(5) as pool:
            list(pool.map(listener.ensure, [self.connection] * 8))
        self.spawn.assert_called_once()
        self.assertNotEqual(token, listener._state()["token"])
        self.assertFalse(listener._publish(token, "connected", locked=True))

    def test_worker_can_use_heartbeat_if_lock_file_creation_is_denied(self):
        with patch.object(listener.os, "open", side_effect=PermissionError), patch.object(listener, "_listen") as run:
            listener.listen("worker", self.connection)
            run.assert_called_once_with("worker", self.connection, False)

    def test_start_record_without_a_worker_expires_sooner(self):
        self.configure("python")
        self.spawn.reset_mock()
        started = listener._state()["updated"]
        with patch.object(listener.time, "time", return_value=started + listener.STARTING - 1):
            self.assertEqual(listener.ensure(self.connection)["state"], "starting")
            self.spawn.assert_not_called()
        with patch.object(listener.time, "time", return_value=started + listener.STARTING + 1):
            self.assertEqual(listener.status(), {"state": "offline", "failed": False})
            listener.ensure(self.connection)
        self.spawn.assert_called_once()

    def test_new_worker_waits_for_the_old_one_and_yields_when_replaced(self):
        from threading import Thread
        self.configure("python")
        token = listener._state()["token"]
        fd = self.hold_lock()
        results = []
        waiting = Thread(target=lambda: results.append(listener._hold(token)))
        waiting.start()
        waiting.join(.6)
        self.assertTrue(waiting.is_alive())
        self.release_lock(fd)
        waiting.join(5)
        held, locked = results.pop()
        self.assertTrue(locked)
        self.assertTrue(listener._held())
        try:
            replaced = Thread(target=lambda: results.append(listener._hold(token)))
            replaced.start()
            self.operation(mode="restartListener")
            replaced.join(5)
            self.assertEqual(results, [None])
        finally:
            listener._unlock(held)
            os.close(held)
        self.assertFalse(listener._held())

    def test_start_operation_respects_browser_mode(self):
        self.assertEqual(self.operation(mode="startListener"), {"state": "browser"})
        self.spawn.assert_not_called()
        self.configure("python")
        self.configure("browser")
        self.assertEqual(self.operation(mode="startListener"), {"state": "browser"})
        self.spawn.assert_called_once()

    def test_automatic_recovery_and_fallback_on_error(self):
        self.spawn.side_effect = OSError("private")
        self.configure("python")
        self.assertEqual(listener.status(), {"state": "offline", "failed": True, "issue": "launch"})
        self.assertTrue(listener.accepts(None))
        self.spawn.side_effect = None
        self.operation(mode="checkSchedules")
        token = listener._state()["token"]
        for state, failed in (("starting", False), ("reconnecting", False), ("connected", True)):
            listener._publish(token, state, failed)
            self.assertTrue(listener.accepts(None))
        self.operation(mode="restartListener")
        self.assertFalse(listener.accepts(token))
        self.assertNotEqual(token, listener._state()["token"])

    def test_graphql_response_and_token(self):
        client = Mock()
        client.call.return_value = {"runPluginOperation": {"output": json.dumps({"next": 123})}}
        self.assertEqual(listener._operation(client, "abc", {"mode": "checkSchedules"}), {"next": 123})
        self.assertEqual(client.call.call_args.args[1]["args"]["listenerToken"], "abc")
        client.call.return_value = {"runPluginOperation": {"error": "private"}}
        with self.assertRaisesRegex(RuntimeError, "^DirtyTasks could not queue automation$"):
            listener._operation(client, "abc", {})


class SubscriptionTests(unittest.TestCase):
    def test_only_successful_scan_and_generate_jobs(self):
        job = {"id": 7, "description": "Scanning...", "status": "FINISHED", "startTime": "2026-01-01"}
        for description, kind in [("Scanning...", "scan"), ("Generating...", "generate")]:
            result = subscription.completion({"type": "REMOVE", "job": dict(job, description=description)})
            self.assertEqual(result, {"mode": "queueAutomation", "automationTrigger": kind,
                                      "sourceJobId": "7", "sourceStartTime": job["startTime"]})
        for changes in ({"description": "Other"}, {"status": "CANCELLED"}, {"status": "FAILED"},
                        {"id": None}, {"startTime": None}):
            self.assertIsNone(subscription.completion({"type": "REMOVE", "job": dict(job, **changes)}))
        self.assertIsNone(subscription.completion({"type": "UPDATE", "job": job}))

    def test_https_ipv6_and_both_graphql_protocols(self):
        import base64
        import hashlib
        from dirty_plugins_client import StashClient
        client = StashClient({"Scheme": "https", "Host": "::1", "Port": 18443, "ApiKey": "fake"})
        for protocol, start, data in [("graphql-ws", "start", "data"),
                                      ("graphql-transport-ws", "subscribe", "next")]:
            with self.subTest(protocol=protocol), patch.object(subscription.http.client, "HTTPSConnection") as https, \
                    patch.object(subscription, "_send") as send, patch.object(subscription, "_messages") as messages:
                conn = https.return_value
                response = conn.getresponse.return_value.__enter__.return_value
                response.status = 101

                def header(name):
                    if name == "Sec-WebSocket-Protocol":
                        return protocol
                    key = conn.request.call_args.kwargs["headers"]["Sec-WebSocket-Key"]
                    challenge = (key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()
                    return base64.b64encode(hashlib.sha1(challenge, usedforsecurity=False).digest()).decode()

                response.getheader.side_effect = header
                job = {"id": 5, "startTime": "2026-03-01", "description": "Generating...", "status": "FINISHED"}
                event = {"type": "REMOVE", "job": job}
                messages.return_value = [{"type": "connection_ack"}, {"type": "ping"},
                                         {"type": data, "payload": {"data": {"jobsSubscribe": event}}}]
                events = []
                subscription.subscribe(client, events.append)
                https.assert_called_once_with("::1", 18443, timeout=35)
                self.assertEqual(conn.request.call_args.kwargs["headers"]["ApiKey"], "fake")
                self.assertEqual([call.args[1]["type"] for call in send.call_args_list],
                                 ["connection_init", start, "pong"])
                self.assertEqual(events, ["connected", subscription.completion(event)])

    def test_renewed_session_cookie_keeps_a_long_lived_client_signed_in(self):
        from dirty_plugins_client import StashClient
        client = StashClient({"SessionCookie": {"Name": "session", "Value": "old"}})
        client._renew(["other=x; Max-Age=60", "session=gone; Max-Age=0", "session=nolimit; Path=/"])
        self.assertEqual((client.headers["Cookie"], client.session_age), ("session=old", None))
        client._renew(["session=new; Path=/; Expires=Fri, 18 Dec 2026 18:55:28 GMT; Max-Age=3600; SameSite=Lax"])
        self.assertEqual((client.headers["Cookie"], client.session_age), ("session=new", 3600))
        anonymous = StashClient({"ApiKey": "key"})
        anonymous._renew(["session=new; Max-Age=60"])
        self.assertNotIn("Cookie", anonymous.headers)

    def test_certificate_failure_is_reported_without_server_details(self):
        from queue import Queue
        import ssl
        events = Queue()
        with patch.object(subscription, "subscribe", side_effect=ssl.SSLCertVerificationError("private")):
            listener._read_events(Mock(), events)
        self.assertEqual(events.get_nowait(), ("disconnected", "certificate"))

    def test_fragmented_data_and_masked_pong(self):
        data = BytesIO(b'\x01\x05{"x":\x89\x02ok\x80\x021}\x88\x00')
        sock = Mock()
        self.assertEqual(list(subscription._messages(data, sock)), [{"x": 1}])
        pong = sock.sendall.call_args_list[0].args[0]
        self.assertEqual(pong[:2], b"\x8a\x82")
        self.assertEqual(bytes(a ^ b for a, b in zip(pong[2:4], pong[6:])), b"ok")

    def test_rejects_bad_frames_before_reading_large_payloads(self):
        for frame in (b"\x81\x7f" + b"\xff" * 8, b"\x80\x00", b"\x81\x80", b"\x82\x00"):
            with self.assertRaises(ValueError):
                next(subscription._messages(BytesIO(frame), Mock()))
        with self.assertRaises(ConnectionError):
            next(subscription._messages(BytesIO(b"\x81\x04a"), Mock()))


class BackgroundProcessTests(unittest.TestCase):
    def test_authenticated_http_survives_blocked_job_socket_and_stops_on_switch(self):
        """Start the real detached process against a disposable loopback HTTP server."""
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        from threading import Event, Thread
        import subprocess
        import time

        scheduled, denied = Event(), Event()

        class Server(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                if self.headers.get("Cookie") == "session=fake" and self.headers.get("ApiKey") == "test-key":
                    denied.set()
                self.send_error(403)

            def do_POST(self):
                if self.headers.get("Cookie") != "session=fake" or self.headers.get("ApiKey") != "test-key":
                    self.send_error(401)
                    return
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                if body["variables"].get("args", {}).get("mode") == "checkSchedules":
                    scheduled.set()
                    data = {"runPluginOperation": {"next": None}}
                else:
                    data = {"plugins": [{"id": "dirtyTasks", "enabled": True}]}
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps({"data": data}).encode())

        with tempfile.TemporaryDirectory() as directory, ThreadingHTTPServer(("127.0.0.1", 0), Server) as server:
            db = os.path.join(directory, "shared database.sqlite3")
            with patch.dict(os.environ, {"DIRTY_PLUGINS_DATABASE_PATH": db, "no_proxy": "127.0.0.1"}):
                tasks.settings.migrate()
                snap = tasks.settings.snapshot("execution")
                saved = tasks.settings.save_section("execution", dict(snap["settings"], listener="python"), snap["revision"])
                Thread(target=server.serve_forever, daemon=True).start()
                children = []
                launch = subprocess.Popen

                def start(*args, **kwargs):
                    children.append(launch(*args, **kwargs))
                    return children[-1]

                try:
                    with patch.object(subprocess, "Popen", side_effect=start):
                        listener.ensure({"Host": "0.0.0.0", "Port": server.server_port, "Scheme": "http",
                                         "ApiKey": "test-key", "SessionCookie": {"Name": "session", "Value": "fake"}})
                    self.assertTrue(denied.wait(10))
                    self.assertTrue(scheduled.wait(10))
                    deadline = time.monotonic() + 5
                    while listener.status().get("issue") != "auth" and time.monotonic() < deadline:
                        time.sleep(.05)
                    self.assertEqual(listener.status()["issue"], "auth")
                    self.assertTrue(listener.accepts(None))
                    self.assertNotIn("test-key", str(children[0].args))
                    self.assertNotIn("fake", json.dumps(listener._state()))
                    # A killed worker stops counting at once, long before its heartbeat expires.
                    self.assertTrue(listener._state()["locked"])
                    self.assertEqual(len(children), 1)
                    children[0].kill()
                    children[0].wait(5)
                    deadline = time.monotonic() + 3
                    while listener.status()["state"] != "offline" and time.monotonic() < deadline:
                        time.sleep(.05)
                    self.assertEqual(listener.status(), {"state": "offline", "failed": False})
                    self.assertTrue(listener.accepts(None))
                finally:
                    tasks.settings.save_section("execution", snap["settings"], saved["revision"])
                    server.shutdown()
                    for child in children:
                        try:
                            self.assertIn(child.wait(timeout=8), (0, -9, 1))
                        except subprocess.TimeoutExpired:
                            child.kill()
                            child.wait()
                            raise


class AutostartTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.config = os.path.join(directory.name, "config.yml")

    def write(self, text):
        with open(self.config, "w", encoding="utf-8") as file:
            file.write(text)

    def test_reads_only_top_level_settings_and_environment(self):
        self.write('api_key: "abc.def" # local key\nhost: 0.0.0.0\nport: 9970 # local\nplugins:\n  port: 1\n')
        url, headers, context = autostart.target({"STASH_CONFIG_FILE": self.config})
        self.assertEqual((url, headers["ApiKey"], context), ("http://127.0.0.1:9970/graphql", "abc.def", None))
        url, headers, _ = autostart.target({"STASH_CONFIG_FILE": self.config, "STASH_PORT": "9971",
                                            "STASH_HOST": "::1"})
        self.assertEqual(url, "http://[::1]:9971/graphql")
        self.write("port: 9970\n")
        self.assertNotIn("ApiKey", autostart.target({"STASH_CONFIG_FILE": self.config})[1])

    def serve(self, answers):
        """Answer GraphQL requests from a disposable loopback server; record what arrived."""
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        from threading import Thread
        received = []

        class Server(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                received.append((self.headers.get("ApiKey"), body["variables"].get("args", {}).get("mode")))
                answer = answers(received[-1][1])
                if isinstance(answer, int):
                    self.send_error(answer)
                    return
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps({"data": answer}).encode())

        server = ThreadingHTTPServer(("127.0.0.1", 0), Server)
        Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.write("api_key: secret-key\nport: " + str(server.server_port) + "\n")
        return received

    def run_main(self):
        from contextlib import redirect_stderr
        from io import StringIO
        output = StringIO()
        with patch.dict(os.environ, {"STASH_CONFIG_FILE": self.config, "no_proxy": "127.0.0.1"}), \
                redirect_stderr(output):
            os.environ.pop("STASH_PORT", None)
            os.environ.pop("STASH_HOST", None)
            code = autostart.main(sleep=lambda seconds: None)
        self.assertNotIn("secret-key", output.getvalue())
        return code, output.getvalue()

    def test_starts_the_saved_listener_and_waits_until_connected(self):
        states = iter(["starting", "starting", "connected"])

        def answers(mode):
            if mode is None:
                return {"version": {"version": "v0.32.0"}}
            return {"runPluginOperation": json.dumps({"state": next(states), "failed": False})}
        received = self.serve(answers)
        code, output = self.run_main()
        self.assertEqual((code, output.strip()), (0, "DirtyTasks startup: Python listener connected."))
        self.assertEqual(received, [("secret-key", None)] + [("secret-key", "startListener")] * 3)

    def test_browser_mode_and_rejected_login(self):
        received = self.serve(lambda mode: {"version": {}} if mode is None else {"runPluginOperation": {"state": "browser"}})
        self.assertEqual(self.run_main(), (0, "DirtyTasks startup: Browser listener selected; nothing to start.\n"))
        self.assertEqual(len(received), 2)
        self.serve(lambda mode: 401)
        code, output = self.run_main()
        self.assertEqual(code, 1)
        self.assertIn("API key", output)

    def test_bootstrap_refuses_redirect_and_does_not_send_key_to_remote_address(self):
        self.serve(lambda mode: 302)
        code, output = self.run_main()
        self.assertEqual(code, 1)
        self.assertIn("redirects", output)
        with patch.object(autostart.http.client, "HTTPConnection") as transport:
            connection = transport.return_value
            connection.sock.getpeername.return_value = ("192.0.2.1", 9999)
            with patch.object(autostart.socket, "socket", side_effect=OSError):
                self.assertEqual(self.run_main()[0], 1)
            connection.request.assert_not_called()
            connection.close.assert_called_once()

    def test_bootstrap_requires_certificate_hostname_validation(self):
        from pathlib import Path
        self.write("port: 9970\n")
        for name in ("stash.crt", "stash.key"):
            Path(self.config).with_name(name).touch()
        with patch.object(autostart.ssl, "create_default_context") as create:
            create.return_value.check_hostname = True
            create.return_value.verify_flags = 0
            url, _, context = autostart.target({"STASH_CONFIG_FILE": self.config})
        self.assertEqual(url, "https://127.0.0.1:9970/graphql")
        self.assertTrue(context.check_hostname)
