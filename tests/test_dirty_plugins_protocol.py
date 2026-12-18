from plugin_paths import runtime_path
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
import urllib.error

sys.path.insert(0, str(runtime_path("DirtyPlugins")))
import dirty_plugins_protocol as protocol
from dirty_plugins_client import StashClient


class SharedProtocolTests(unittest.TestCase):
    def serve(self, run, stdin, **options):
        """Run protocol.serve with captured streams and a fixed 125 ms clock."""
        logs, output = io.StringIO(), io.StringIO()
        times = iter([10, 10.125])
        with patch("sys.stdin", io.StringIO(stdin)), patch("sys.stdout", output):
            code = protocol.serve("Plugin", run, reporter=protocol.StashReporter(logs),
                                  clock=lambda: next(times), **options)
        return code, logs.getvalue(), json.loads(output.getvalue())

    def test_serve_logs_timing_writes_one_envelope_and_applies_the_exit_policy(self):
        for args, result, code in [({}, {"copied": 1}, 0), ({"mode": "execute"}, {"failed": 1}, 1)]:
            with self.subTest(args=args):
                run = Mock(return_value=result)
                status, logs, envelope = self.serve(run, json.dumps({"args": args}), default_mode="preview",
                                                    exit_code=lambda output: int(bool(output.get("failed"))))
                mode = args.get("mode", "preview")
                self.assertEqual(status, code)
                self.assertEqual(logs, f"\x01i\x02Plugin backend started: mode={mode}\n"
                                 f"\x01i\x02Plugin backend finished: mode={mode} in 125ms\n")
                self.assertEqual(run.call_args.args[0], {"args": args})
                self.assertEqual(json.loads(envelope["output"]), result, "the result travels as a JSON string")

    def test_serve_reports_read_and_run_failures(self):
        for stdin, mode in [("", "unknown"), ("[]", "unknown"), ('{"args":{"mode":"preview"}}', "preview")]:
            with self.subTest(stdin=stdin):
                run = Mock(side_effect=ValueError("été"))
                status, logs, envelope = self.serve(run, stdin, public_error=lambda error: "safe: " + str(error))
                self.assertEqual(status, 1)
                self.assertIn(f"\x01e\x02Plugin failed: mode={mode} after 125ms: ", logs)
                self.assertTrue(envelope["error"].startswith("safe: "), "the browser sees only the public message")
                if mode == "unknown":
                    run.assert_not_called()

    def test_quiet_serve_logs_only_failures(self):
        status, logs, envelope = self.serve(lambda payload, reporter: {"ok": True}, "{}", quiet=True)
        self.assertEqual((status, logs, json.loads(envelope["output"])), (0, "", {"ok": True}))
        status, logs, _envelope = self.serve(Mock(side_effect=RuntimeError("broken")), "{}", quiet=True)
        self.assertEqual(status, 1)
        self.assertIn("Plugin failed: mode=unknown after 125ms: broken", logs)

    def test_quiet_modes_log_only_their_failures(self):
        done = lambda payload, reporter: {"ok": True}
        status, logs, _envelope = self.serve(done, '{"args":{"mode":"autosave"}}', quiet={"autosave"})
        self.assertEqual((status, logs), (0, ""), "a quiet mode logs nothing when it succeeds")
        status, logs, _envelope = self.serve(done, '{"args":{"mode":"save"}}', quiet={"autosave"})
        self.assertEqual(logs, "\x01i\x02Plugin backend started: mode=save\n"
                         "\x01i\x02Plugin backend finished: mode=save in 125ms\n", "other modes still log")
        broken = Mock(side_effect=RuntimeError("broken"))
        status, logs, _envelope = self.serve(broken, '{"args":{"mode":"autosave"}}', quiet={"autosave"})
        self.assertEqual(status, 1)
        self.assertEqual(logs, "\x01e\x02Plugin failed: mode=autosave after 125ms: broken\n")

    def test_envelopes_are_ascii_and_survive_legacy_code_pages(self):
        self.assertEqual(protocol.read_payload(io.StringIO('{"name":"été"}')), {"name": "été"})
        expected = {"scene_title": "日本語のシーン 🎬", "z": 1, "a": 2}
        buffer = io.BytesIO()
        stream = io.TextIOWrapper(buffer, encoding="cp1252", errors="strict")
        protocol.emit_output(expected, stream)
        envelope = json.loads(buffer.getvalue().decode("ascii"))
        self.assertEqual(json.loads(envelope["output"]), expected)
        self.assertEqual(list(json.loads(envelope["output"])), ["scene_title", "z", "a"], "key order is preserved")
        error = io.StringIO()
        protocol.emit_error(ValueError("été"), error)
        self.assertEqual(json.loads(error.getvalue()), {"error": "été"})
        logs = io.StringIO()
        reporter = protocol.StashReporter(logs)
        reporter.error("one\ntwo")
        reporter.progress(2)
        self.assertEqual(logs.getvalue(), "\x01e\x02one\n\x01e\x02two\n\x01p\x021.0\n")
        with self.assertRaisesRegex(ValueError, "JSON object"):
            protocol.read_payload(io.StringIO("[]"))

    def test_standard_streams_are_reconfigured_including_stdin(self):
        calls = []

        class FakeStream:
            def reconfigure(self, **kwargs):
                calls.append(kwargs)

        with patch("sys.stdin", FakeStream()), patch("sys.stdout", FakeStream()), patch("sys.stderr", FakeStream()):
            protocol.configure_standard_streams()
        self.assertEqual(calls, [{"encoding": "utf-8", "errors": "backslashreplace"}] * 3)

    def test_transport_connection_headers_unicode_and_timeout(self):
        client = StashClient({"Host": "::1", "Port": 9999, "ApiKey": 123,
                              "SessionCookie": {"Name": "session", "Value": "value"}}, timeout=60)
        self.assertEqual(client.url, "http://[::1]:9999/graphql")
        self.assertEqual(client.headers["ApiKey"], "123")
        self.assertEqual(client.headers["Cookie"], "session=value")
        from email.message import Message
        response = io.BytesIO(b'{"data":{"ok":true}}')
        response.geturl = lambda: client.url
        response.headers = Message()
        response.headers["Set-Cookie"] = "session=renewed; Path=/; Max-Age=3600"
        with patch("urllib.request.urlopen") as opened:
            opened.return_value.__enter__.return_value = response
            self.assertEqual(client.call("query", {"name": "été"}), {"ok": True})
            request = opened.call_args.args[0]
            self.assertEqual(request.get_header("Cookie"), "session=value")
            self.assertEqual(request.get_header("Apikey"), "123")
            self.assertNotIn("Cookie", request.headers)
            self.assertNotIn("Apikey", request.headers)
            self.assertEqual(json.loads(request.data.decode("utf-8"))["variables"], {"name": "été"})
            self.assertEqual(opened.call_args.kwargs["timeout"], 60)
        self.assertEqual(client.headers["Cookie"], "session=renewed")
        with patch("urllib.request.urlopen") as opened:
            redirected = io.BytesIO(b'{"data":{"ok":true}}')
            redirected.geturl = lambda: "https://another.invalid/graphql"
            redirected.headers = Message()
            redirected.headers["Set-Cookie"] = "session=foreign; Max-Age=60"
            opened.return_value.__enter__.return_value = redirected
            client.call("query")
            self.assertEqual(client.headers["Cookie"], "session=renewed")
        with patch("urllib.request.urlopen", side_effect=urllib.error.URLError("offline")):
            with self.assertRaisesRegex(RuntimeError, "Could not contact Stash GraphQL"):
                client.call("query")
        with patch("urllib.request.urlopen") as opened:
            denied = io.BytesIO(b'{"errors":[{"message":"denied"}]}')
            denied.geturl = lambda: client.url
            denied.headers = Message()
            opened.return_value.__enter__.return_value = denied
            with self.assertRaisesRegex(RuntimeError, "denied"):
                client.call("query")


class HubBackendStartTests(unittest.TestCase):
    def test_plugin_settings_reads_skip_package_definitions_and_the_http_client(self):
        """The browser reads every plugin's settings through one call; only the settings page needs definitions."""
        script = (
            "import json, sys; sys.path.insert(0, sys.argv[1]); import dirty_plugins; "
            "out = dirty_plugins.run({'args': {'mode': 'getAllSettings', 'definitions': False}, "
            "'server_connection': {'Scheme': 'http', 'Port': 9}}); "
            "print(json.dumps([sorted(out), 'urllib.request' in sys.modules]))"
        )
        with tempfile.TemporaryDirectory() as folder:
            environment = {**os.environ, "DIRTY_PLUGINS_DATABASE_PATH": os.path.join(folder, "shared.sqlite3")}
            result = subprocess.run([sys.executable, "-c", script, str(runtime_path("DirtyPlugins"))],
                                    capture_output=True, text=True, env=environment, check=True)
        keys, http_loaded = json.loads(result.stdout)
        self.assertIn("settings", keys)
        self.assertNotIn("settingsDefinitions", keys)
        self.assertFalse(http_loaded)
