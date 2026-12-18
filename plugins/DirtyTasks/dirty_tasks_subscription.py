"""Stash jobsSubscribe over GraphQL WebSocket, using only the Python standard library."""
from __future__ import annotations

import base64
import hashlib
import http.client
import json
import os
import struct
from urllib.parse import urlsplit

QUERY = "subscription { jobsSubscribe { type job { id description status startTime } } }"
MAX_MESSAGE = 1024 * 1024
PROTOCOLS = ("graphql-ws", "graphql-transport-ws")


class SubscriptionError(ConnectionError):
    """Public failure category, never an HTTP body, URL or credential."""


def completion(event):
    job = event.get("job") or {}
    kind = {"Scanning...": "scan", "Generating...": "generate"}.get(job.get("description"))
    if (kind and event.get("type") == "REMOVE" and job.get("status") == "FINISHED"
            and job.get("id") and job.get("startTime")):
        return {"mode": "queueAutomation", "automationTrigger": kind,
                "sourceJobId": str(job["id"]), "sourceStartTime": job["startTime"]}


def _send(sock, data, opcode=1):
    payload = json.dumps(data).encode() if opcode == 1 else data
    size = len(payload)
    header = bytes([0x80 | opcode])
    header += bytes([0x80 | size]) if size < 126 else struct.pack("!BH", 0xfe, size)
    mask = os.urandom(4)
    sock.sendall(header + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))


def _read(stream, size):
    data = stream.read(size)
    if len(data) != size:
        raise ConnectionError("Stash disconnected")
    return data


def _messages(stream, sock):
    fragments = bytearray()
    fragmented = False
    while True:
        first, second = _read(stream, 2)
        opcode, size = first & 15, second & 127
        if first & 0x70 or second & 0x80 or (opcode >= 8 and (size > 125 or not first & 128)):
            raise ValueError("Invalid WebSocket frame")
        if size in (126, 127):
            size = int.from_bytes(_read(stream, 2 if size == 126 else 8), "big")
        if size > MAX_MESSAGE or (opcode < 8 and len(fragments) + size > MAX_MESSAGE):
            raise ValueError("Oversized WebSocket message")
        data = _read(stream, size)
        if opcode == 8:
            _send(sock, data, 8)
            return
        if opcode == 9:
            _send(sock, data, 10)
            continue
        if opcode == 10:
            continue
        if opcode != (0 if fragmented else 1):
            raise ValueError("Expected WebSocket text")
        fragments.extend(data)
        fragmented = not first & 128
        if not fragmented:
            yield json.loads(fragments)
            fragments.clear()


def subscribe(client, notify):
    """Report readiness after the authenticated handshake. Stash sends keepalives every 10 s."""
    url = urlsplit(client.url)
    transport = http.client.HTTPSConnection if url.scheme == "https" else http.client.HTTPConnection
    connection = transport(url.hostname, url.port, timeout=35)
    key = base64.b64encode(os.urandom(16)).decode()
    challenge = (key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()
    expected = base64.b64encode(hashlib.sha1(challenge, usedforsecurity=False).digest()).decode()
    try:
        connection.request("GET", url.path, headers={
            **client.headers, "Connection": "Upgrade", "Upgrade": "websocket",
            "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": key, "Sec-WebSocket-Protocol": ", ".join(PROTOCOLS),
        })
        sock = connection.sock
        with connection.getresponse() as response:
            protocol = response.getheader("Sec-WebSocket-Protocol")
            if response.status in (401, 403):
                raise SubscriptionError("auth")
            if (response.status != 101 or response.getheader("Sec-WebSocket-Accept") != expected
                    or protocol not in PROTOCOLS):
                raise SubscriptionError("websocket")
            modern = protocol == "graphql-transport-ws"
            _send(sock, {"type": "connection_init", "payload": {}})
            for message in _messages(response.fp, sock):
                kind = message.get("type")
                if kind == "connection_ack":
                    _send(sock, {"type": "subscribe" if modern else "start", "id": "jobs", "payload": {"query": QUERY}})
                    notify("connected")
                elif kind == "ping":
                    _send(sock, {"type": "pong", "payload": message.get("payload") or {}})
                elif kind in ("data", "next"):
                    payload = message.get("payload") or {}
                    if payload.get("errors"):
                        raise SubscriptionError("websocket")
                    action = completion((payload.get("data") or {}).get("jobsSubscribe") or {})
                    if action:
                        notify(action)
                elif kind not in ("ka", "pong"):
                    raise SubscriptionError("websocket")
    finally:
        connection.close()
