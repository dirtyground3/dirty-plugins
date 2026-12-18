"""Optional startup helper: start the saved Python listener without opening Stash.

Stash has no plugin hook for server startup. Start this script beside Stash, for
example as the Docker command (see README, "Start with the container"):

    sh -c "(python3 /root/.stash/plugins/dirtyTasks/dirty_tasks_autostart.py &); exec stash"

It waits for Stash on this machine, asks DirtyTasks to start its listener and
exits. DirtyTasks starts nothing unless Python (background) is selected, and keeps
a healthy listener. If Stash requires a login, the script sends the API key that
Stash already keeps in its configuration file, only in the request header. It
never prints, stores or passes the key to another process.
"""
import http.client
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import ssl
import sys
import time
from urllib.parse import urlsplit

WAIT_FOR_STASH = 1800  # Database migrations can delay the first answer.
WAIT_FOR_LISTENER = 120


def log(message):
    print("DirtyTasks startup: " + message, file=sys.stderr, flush=True)


def read_config(path):
    """Top-level scalar settings from Stash's config.yml (no YAML library in the image)."""
    values = {}
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return values
    for line in lines:
        match = re.match(r"^(api_key|host|port):[ \t]*(.*?)[ \t]*$", line)
        if match:
            value = match.group(2)
            if value[:1] in ("'", '"'):
                value, sep, _ = value[1:].partition(value[0])
                if not sep:
                    continue
            elif " #" in value:
                value = value.split(" #", 1)[0].rstrip()
            values[match.group(1)] = value
    return values


def target(environ=None):
    """Return (url, headers, ssl context) for the Stash server in this container or machine."""
    environ = os.environ if environ is None else environ
    path = Path(environ.get("STASH_CONFIG_FILE") or Path.home() / ".stash" / "config.yml")
    config = read_config(path)
    host = environ.get("STASH_HOST") or config.get("host") or ""
    host = "127.0.0.1" if host in ("", "0.0.0.0", "::") else host
    if not re.fullmatch(r"[a-zA-Z0-9._:%-]+|\[[0-9a-fA-F:]+\]", host):
        raise ValueError("Invalid Stash host")
    if ":" in host and not host.startswith("["):
        host = "[" + host + "]"
    port = int(environ.get("STASH_PORT") or config.get("port") or "9999")
    if not 1 <= port <= 65535:
        raise ValueError("Invalid Stash port")
    headers = {"Content-Type": "application/json"}
    if config.get("api_key"):
        headers["ApiKey"] = config["api_key"]
    certificate = path.with_name("stash.crt")
    context = None
    if certificate.is_file() and path.with_name("stash.key").is_file():
        # Trust the configured certificate and verify the host just as the worker does.
        context = ssl.create_default_context(cafile=str(certificate))
        context.verify_flags |= getattr(ssl, "VERIFY_X509_PARTIAL_CHAIN", 0)
    scheme = "https" if context else "http"
    return "{}://{}:{}/graphql".format(scheme, host, port), headers, context


class Refused(Exception):
    pass


class UnsafeTarget(Exception):
    pass


def _check_local(sock):
    # Check the connected address before sending credentials, including for DNS names.
    address = sock.getpeername()[0]
    if ipaddress.ip_address(address).is_loopback:
        return
    try:
        with socket.socket(sock.family, socket.SOCK_STREAM) as probe:
            probe.bind((address, 0))
    except OSError:
        raise UnsafeTarget() from None


def call(server, query, variables=None):
    url, headers, context = server
    body = json.dumps({"query": query, "variables": variables or {}}).encode()
    # This local bootstrap request must never use an environment proxy or follow redirects.
    target_url = urlsplit(url)
    if context is not None:
        connection = http.client.HTTPSConnection(target_url.hostname, target_url.port, timeout=30, context=context)
    else:
        connection = http.client.HTTPConnection(target_url.hostname, target_url.port, timeout=30)
    try:
        connection.connect()
        _check_local(connection.sock)
        connection.request("POST", target_url.path, body, headers)
        with connection.getresponse() as response:
            if response.status in (401, 403):
                raise Refused()
            if 300 <= response.status < 400:
                raise UnsafeTarget()
            if response.status != 200:
                raise RuntimeError("Stash is not ready")
            result = json.load(response)
    except http.client.HTTPException as error:
        raise RuntimeError("Stash did not answer") from error
    finally:
        connection.close()
    if result.get("errors"):
        raise RuntimeError("GraphQL error")
    return result.get("data") or {}


def start_listener(server):
    result = call(server, 'mutation($args:Map!){runPluginOperation(plugin_id:"dirtyTasks",args:$args)}',
                  {"args": {"mode": "startListener"}})["runPluginOperation"]
    for _ in range(5):
        if isinstance(result, str):
            result = json.loads(result)
        elif isinstance(result, dict) and "output" in result:
            result = result["output"]
        else:
            break
    if not isinstance(result, dict) or result.get("error") or "state" not in result:
        raise RuntimeError("Unexpected answer")
    return result


def main(sleep=time.sleep, clock=time.monotonic):
    try:
        return _start(target(), sleep, clock)
    except UnsafeTarget:
        log("Use Stash's local address and port. Remote servers and redirects are not supported.")
    except ssl.SSLCertVerificationError:
        log("Check that Python trusts the Stash certificate and that its name matches the local Stash host.")
    except (OSError, ValueError):
        log("Check the Stash host, port and certificate configuration.")
    return 1


def _start(server, sleep, clock):
    deadline = clock() + WAIT_FOR_STASH
    while True:
        try:
            call(server, "{version{version}}")
            break
        except Refused:
            log("Stash requires a login. Generate an API key under Settings > Security; this helper "
                "reads it from Stash's config.yml.")
            return 1
        except ssl.SSLCertVerificationError:
            raise
        except (OSError, ValueError, RuntimeError):
            if clock() > deadline:
                log("Stash did not answer at " + server[0] + ". Set STASH_PORT if it uses another port.")
                return 1
            sleep(2)
    deadline, failures, result = clock() + WAIT_FOR_LISTENER, 0, {}
    while clock() <= deadline:
        try:
            result = start_listener(server)
        except Refused:
            log("Stash rejected the API key in config.yml.")
            return 1
        except ssl.SSLCertVerificationError:
            raise
        except (OSError, ValueError, RuntimeError, KeyError):
            failures += 1
            if failures >= 5:
                log("DirtyTasks did not answer. Check that it is installed, enabled and up to date.")
                return 1
            sleep(3)
            continue
        if result["state"] == "browser":
            log("Browser listener selected; nothing to start.")
            return 0
        if result["state"] == "connected" and not result.get("failed"):
            log("Python listener connected.")
            return 0
        sleep(2)
    log("The Python listener is still " + str(result.get("state", "offline"))
        + ". See Settings > DirtyTasks for details.")
    return 1


if __name__ == "__main__":
    sys.exit(main())
