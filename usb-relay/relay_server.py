#!/usr/bin/env python3
"""ARCH-USB reverse relay.

Device clients (Android/Pi) connect outbound by TLS WebSocket. Each device gets
its own loopback USB/IP endpoint on 94 (127.0.0.2:3240, 127.0.0.3:3240, ...).
A Windows client can also connect outbound and select a device by callsign; the
Windows app exposes a local TCP endpoint for usbip-win2.
"""

from __future__ import annotations

import asyncio
import base64
import hmac
import json
import logging
import os
import secrets
import ssl
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional
from urllib.parse import parse_qs, urlparse

from websockets.asyncio.server import ServerConnection, serve
from websockets.exceptions import ConnectionClosed

BASE_DIR = Path(__file__).resolve().parent
CONFIG_PATH = BASE_DIR / "config.json"


def load_config() -> dict:
    with CONFIG_PATH.open("r", encoding="utf-8") as f:
        cfg = json.load(f)
    required = ["websocket_port", "ticket_secret", "cert_file", "key_file"]
    missing = [k for k in required if not cfg.get(k)]
    if missing:
        raise SystemExit("config.json missing: " + ", ".join(missing))
    cfg.setdefault("listen_host", "0.0.0.0")
    cfg.setdefault("usbip_port", 3240)
    cfg.setdefault("loopback_base", "127.0.0.2")
    return cfg


CFG = load_config()
TICKET_SECRET = str(CFG["ticket_secret"]).encode("utf-8")
ADMIN_PORT = int(CFG.get("admin_port", 3242))
PRESENCE_PATH = Path(str(CFG.get("presence_file", "/run/arch-usb/presence.json")))
REVOCATION_PATH = Path(str(CFG.get("revocation_file", "/var/lib/arch-usb/revocations.json")))
RELAY_BOOT_MS = int(time.time() * 1000)
if len(TICKET_SECRET) < 32:
    raise SystemExit("config.json ticket_secret must be at least 32 bytes")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
LOG = logging.getLogger("arch-usb-relay")


def load_revocations() -> None:
    try:
        payload = json.loads(REVOCATION_PATH.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return
    except Exception as exc:
        LOG.warning("revocation load failed: %s", exc)
        return
    cutoff_ms = int((time.time() - 7 * 24 * 3600) * 1000)
    for name, target in (("host", host_revoked_before), ("controller", controller_revoked_before)):
        entries = payload.get(name, {}) if isinstance(payload, dict) else {}
        if not isinstance(entries, dict):
            continue
        for device_id, value in entries.items():
            try:
                stamp = int(value)
            except (TypeError, ValueError):
                continue
            if stamp > cutoff_ms:
                target[str(device_id)] = stamp


def save_revocations() -> None:
    cutoff_ms = int((time.time() - 7 * 24 * 3600) * 1000)
    for target in (host_revoked_before, controller_revoked_before):
        for device_id in [key for key, value in target.items() if value <= cutoff_ms]:
            target.pop(device_id, None)
    payload = {"host": host_revoked_before, "controller": controller_revoked_before}
    try:
        REVOCATION_PATH.parent.mkdir(parents=True, exist_ok=True, mode=0o750)
        temporary = REVOCATION_PATH.with_suffix(".tmp")
        temporary.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        os.chmod(temporary, 0o600)
        os.replace(temporary, REVOCATION_PATH)
    except Exception as exc:
        LOG.warning("revocation save failed: %s", exc)


@dataclass
class ClientSession:
    client_id: str
    callsign: str
    control: ServerConnection
    local_ip: str
    tcp_server: asyncio.AbstractServer
    connected_at: float = field(default_factory=time.time)
    last_seen: float = field(default_factory=time.time)
    device_info: dict = field(default_factory=dict)
    streams: set[str] = field(default_factory=set)
    controllers: set[ServerConnection] = field(default_factory=set)
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    controllers_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    cleanup_done: asyncio.Event = field(default_factory=asyncio.Event)
    closed: bool = False

    async def send(self, payload: dict) -> None:
        async with self.send_lock:
            await self.control.send(json.dumps(payload, ensure_ascii=False))


@dataclass
class Stream:
    client: ClientSession
    stream_id: str
    data_token: str
    data_ws: Optional[ServerConnection] = None
    connected: asyncio.Event = field(default_factory=asyncio.Event)
    done: asyncio.Event = field(default_factory=asyncio.Event)


clients: dict[str, ClientSession] = {}
clients_lock = asyncio.Lock()
client_registration_lock = asyncio.Lock()
reserved_local_ips: set[str] = set()
streams: dict[tuple[str, str], Stream] = {}
streams_lock = asyncio.Lock()
host_revoked_before: dict[str, int] = {}
controller_revoked_before: dict[str, int] = {}
presence_lock = asyncio.Lock()


async def publish_presence() -> None:
    async with presence_lock:
        now = time.time()
        payload = {
            "updated_at": now,
            "clients": [
                {
                    "device_id": session.client_id,
                    "callsign": session.callsign,
                    "connected_at": session.connected_at,
                    "last_seen": session.last_seen,
                    "device_info": session.device_info,
                }
                for session in clients.values() if not session.closed
            ],
        }
        try:
            PRESENCE_PATH.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
            temporary = PRESENCE_PATH.with_suffix(".tmp")
            temporary.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            os.chmod(temporary, 0o644)
            os.replace(temporary, PRESENCE_PATH)
        except Exception as exc:
            LOG.warning("presence publish failed: %s", exc)


def query_value(connection: ServerConnection, name: str) -> str:
    values = parse_qs(urlparse(connection.request.path).query).get(name, [])
    return values[0] if values else ""


def b64url_decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def bearer_token(connection: ServerConnection) -> str:
    value = str(connection.request.headers.get("Authorization", ""))
    return value[7:].strip() if value.lower().startswith("bearer ") else ""


def verify_ticket(value: str, expected_role: str, expected_device: str = "") -> Optional[dict]:
    try:
        unsigned, signature = value.split(".", 1)
        expected = hmac.new(TICKET_SECRET, unsigned.encode("ascii"), "sha256").digest()
        if not hmac.compare_digest(b64url_decode(signature), expected):
            return None
        claims = json.loads(b64url_decode(unsigned).decode("utf-8"))
        now = int(time.time())
        if claims.get("aud") != "arch-usb" or claims.get("iss") != "arch-console":
            return None
        role = claims.get("role")
        device_id = str(claims.get("deviceId", ""))
        if role != expected_role or int(claims.get("nbf", now + 1)) > now or int(claims.get("exp", 0)) <= now:
            return None
        if expected_device and not hmac.compare_digest(device_id, expected_device):
            return None
        issued_ms = int(claims.get("iatMs", int(claims.get("iat", 0)) * 1000))
        if issued_ms < RELAY_BOOT_MS:
            return None
        revoked_map = host_revoked_before if role == "host" else controller_revoked_before if role == "controller" else {}
        if issued_ms <= revoked_map.get(device_id, 0):
            return None
        return claims
    except Exception:
        return None


def allocate_ip() -> str:
    used = set(reserved_local_ips) | {c.local_ip for c in clients.values()}
    base = str(CFG.get("loopback_base", "127.0.0.2")).split(".")
    for last in range(2, 255):
        ip = ".".join(base[:3] + [str(last)])
        if ip not in used:
            return ip
    raise RuntimeError("no loopback address available")


def find_client(target: str) -> Optional[ClientSession]:
    session = clients.get(target) if target else None
    return session if session is not None and not session.closed else None


async def close_ws_bounded(connection: ServerConnection, code: int, reason: str, timeout: float = 1.0) -> None:
    try:
        await asyncio.wait_for(connection.close(code=code, reason=reason), timeout=timeout)
    except Exception:
        transport = getattr(connection, "transport", None)
        if transport is not None:
            try:
                transport.close()
            except Exception:
                pass


async def close_client_streams(session: ClientSession) -> None:
    async with streams_lock:
        items = [(k, s) for k, s in streams.items() if s.client is session]
        for key, _ in items:
            streams.pop(key, None)
    waits = []
    for _, stream in items:
        stream.connected.set()
        stream.done.set()
        if stream.data_ws is not None:
            waits.append(close_ws_bounded(stream.data_ws, 1001, "control closed"))
            stream.data_ws = None
    if waits:
        await asyncio.gather(*waits, return_exceptions=True)


async def close_target_controllers(session: ClientSession, reason: str) -> None:
    async with session.controllers_lock:
        connections = list(session.controllers)
        session.controllers.clear()
    if connections:
        await asyncio.gather(*(close_ws_bounded(ws, 1001, reason) for ws in connections), return_exceptions=True)


async def admin_http_handler(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    try:
        request_line = (await asyncio.wait_for(reader.readline(), timeout=5)).decode("ascii", "replace").strip()
        headers: dict[str, str] = {}
        while True:
            line = await asyncio.wait_for(reader.readline(), timeout=5)
            if line in (b"\r\n", b"\n", b""):
                break
            name, _, value = line.decode("ascii", "replace").partition(":")
            headers[name.strip().lower()] = value.strip()
        method, target, _ = request_line.split(" ", 2)
        parsed = urlparse(target)
        authorized = hmac.compare_digest(headers.get("authorization", ""), "Bearer " + str(CFG["ticket_secret"]))
        if method != "POST" or not authorized:
            body = b'{"ok":false,"error":"unauthorized"}'
            status = "401 Unauthorized"
        elif parsed.path == "/revoke":
            query = parse_qs(parsed.query)
            device_id = (query.get("device_id") or [""])[0].strip()
            revoke_host = (query.get("host") or ["0"])[0] == "1"
            if not device_id:
                body = b'{"ok":false,"error":"missing device"}'
                status = "400 Bad Request"
            else:
                revoked_at_ms = int(time.time() * 1000)
                controller_revoked_before[device_id] = revoked_at_ms
                if revoke_host:
                    host_revoked_before[device_id] = revoked_at_ms
                save_revocations()
                session = find_client(device_id)
                if revoke_host and session is not None:
                    await close_session(session, "access revoked")
                    await close_ws_bounded(session.control, 4003, "access revoked")
                elif session is not None:
                    await close_target_controllers(session, "access revoked")
                await publish_presence()
                body = json.dumps({"ok": True, "device_id": device_id, "host": revoke_host}).encode("utf-8")
                status = "200 OK"
        else:
            body = b'{"ok":false,"error":"not found"}'
            status = "404 Not Found"
        writer.write(
            f"HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {len(body)}\r\nConnection: close\r\n\r\n".encode("ascii") + body
        )
        await writer.drain()
    except Exception as exc:
        LOG.warning("admin request failed: %s", exc)
    finally:
        try:
            writer.close()
            await writer.wait_closed()
        except Exception:
            pass


async def close_session(session: ClientSession, reason: str) -> None:
    if session.closed:
        try:
            await asyncio.wait_for(session.cleanup_done.wait(), timeout=2.5)
        except asyncio.TimeoutError:
            LOG.warning("cleanup still running callsign=%s client=%s", session.callsign, session.client_id)
        return
    session.closed = True
    try:
        async with clients_lock:
            if clients.get(session.client_id) is session:
                clients.pop(session.client_id, None)
        session.tcp_server.close()
        await close_client_streams(session)
        await close_target_controllers(session, "usb host offline")
        try:
            await asyncio.wait_for(session.tcp_server.wait_closed(), timeout=2.0)
        except asyncio.TimeoutError:
            LOG.warning("tcp server close timed out callsign=%s client=%s", session.callsign, session.client_id)
        await publish_presence()
        LOG.info("client removed callsign=%s client=%s reason=%s", session.callsign, session.client_id, reason)
    finally:
        reserved_local_ips.discard(session.local_ip)
        session.cleanup_done.set()


async def control_handler(ws: ServerConnection) -> None:
    claims = verify_ticket(bearer_token(ws), "host")
    if claims is None:
        await ws.close(code=4401, reason="invalid ticket")
        return
    client_id = str(claims.get("deviceId", ""))[:128]
    callsign = client_id
    if not client_id:
        await ws.close(code=4400, reason="invalid identity")
        return

    async with client_registration_lock:
        old: Optional[ClientSession] = None
        async with clients_lock:
            old = clients.get(client_id)
            if old is not None:
                clients.pop(client_id, None)
        if old is not None:
            LOG.info("replacing device old_client=%s", old.client_id)
            await close_session(old, "replaced")
            await close_ws_bounded(old.control, 4001, "replaced")

        local_ip = allocate_ip()
        session: ClientSession

        async def handle_stream(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
            await handle_usbip_tcp(session, reader, writer)

        tcp_server = await asyncio.start_server(handle_stream, local_ip, int(CFG["usbip_port"]))
        session = ClientSession(
            client_id=client_id,
            callsign=callsign,
            control=ws,
            local_ip=local_ip,
            tcp_server=tcp_server,
        )
        reserved_local_ips.add(local_ip)
        async with clients_lock:
            clients[client_id] = session

    presence_task: Optional[asyncio.Task] = None
    try:
        await publish_presence()
        peer = ws.remote_address
        LOG.info("control connected callsign=%s client=%s peer=%s local_usbip=%s:%s", callsign, client_id, peer, local_ip, CFG["usbip_port"])
        await session.send(
            {
                "type": "hello",
                "ok": True,
                "client_id": client_id,
                "callsign": callsign,
                "local_usbip_host": local_ip,
                "local_usbip_port": int(CFG["usbip_port"]),
                "server_time": int(time.time()),
            }
        )

        async def presence_heartbeat() -> None:
            while not session.closed:
                session.last_seen = time.time()
                await publish_presence()
                await asyncio.sleep(15)

        presence_task = asyncio.create_task(presence_heartbeat())
        async for message in ws:
            session.last_seen = time.time()
            if not isinstance(message, str):
                continue
            try:
                payload = json.loads(message)
            except json.JSONDecodeError:
                continue
            kind = payload.get("type")
            if kind == "status":
                session.device_info = payload
                requested_name = str(payload.get("name", "")).strip()
                if requested_name:
                    session.callsign = requested_name[:64]
                await publish_presence()
            elif kind == "ping":
                await session.send({"type": "pong", "server_time": int(time.time())})
    except ConnectionClosed:
        pass
    finally:
        if presence_task is not None:
            presence_task.cancel()
            try:
                await presence_task
            except asyncio.CancelledError:
                pass
        LOG.info("control disconnected callsign=%s client=%s", callsign, client_id)
        await close_session(session, "control closed")


async def data_handler(ws: ServerConnection) -> None:
    client_id = query_value(ws, "client_id").strip()
    stream_id = query_value(ws, "stream_id").strip()
    data_token = query_value(ws, "data_token")
    async with streams_lock:
        stream = streams.get((client_id, stream_id))
    if stream is None or not hmac.compare_digest(data_token, stream.data_token):
        await ws.close(code=4403, reason="unknown stream")
        return
    if stream.data_ws is not None:
        await ws.close(code=4409, reason="stream already attached")
        return
    stream.data_ws = ws
    stream.connected.set()
    try:
        await stream.done.wait()
    finally:
        if stream.data_ws is ws:
            stream.data_ws = None
        stream.connected.set()


async def handle_usbip_tcp(session: ClientSession, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    peer = writer.get_extra_info("peername")
    stream_id = secrets.token_urlsafe(12)
    stream = Stream(client=session, stream_id=stream_id, data_token=secrets.token_urlsafe(32))
    async with streams_lock:
        streams[(session.client_id, stream_id)] = stream
    session.streams.add(stream_id)
    LOG.info("USB/IP connection callsign=%s from=%s stream=%s", session.callsign, peer, stream_id)
    try:
        await session.send(
            {
                "type": "open",
                "stream_id": stream_id,
                "data_token": stream.data_token,
                "local_usbip_host": session.local_ip,
                "local_usbip_port": int(CFG["usbip_port"]),
            }
        )
        try:
            await asyncio.wait_for(stream.connected.wait(), timeout=10.0)
        except asyncio.TimeoutError:
            LOG.warning("device did not open data stream callsign=%s stream=%s", session.callsign, stream_id)
            writer.close()
            await writer.wait_closed()
            return
        ws = stream.data_ws
        if ws is None:
            writer.close()
            await writer.wait_closed()
            return

        async def tcp_to_ws() -> None:
            try:
                while True:
                    chunk = await reader.read(65536)
                    if not chunk:
                        break
                    await ws.send(chunk)
            finally:
                try:
                    await ws.close(code=1000, reason="tcp eof")
                except Exception:
                    pass

        async def ws_to_tcp() -> None:
            try:
                async for message in ws:
                    if isinstance(message, bytes):
                        writer.write(message)
                        await writer.drain()
            except ConnectionClosed:
                pass
            finally:
                try:
                    writer.close()
                    await writer.wait_closed()
                except Exception:
                    pass

        await asyncio.gather(tcp_to_ws(), ws_to_tcp(), return_exceptions=True)
    finally:
        stream.done.set()
        async with streams_lock:
            streams.pop((session.client_id, stream_id), None)
        session.streams.discard(stream_id)
        try:
            writer.close()
            await writer.wait_closed()
        except Exception:
            pass


async def windows_control_handler(ws: ServerConnection) -> None:
    windows_id = query_value(ws, "windows_id").strip()[:64] or "windows"
    target = query_value(ws, "target").strip()
    claims = verify_ticket(bearer_token(ws), "controller", target)
    if claims is None:
        await ws.close(code=4401, reason="invalid ticket")
        return
    session = find_client(target)
    if session is None:
        await ws.send(json.dumps({
            "type": "hello",
            "ok": False,
            "error": "共享端 USB 隧道未连接，请先在共享端点击“启动共享”。",
            "error_code": "USB_HOST_OFFLINE",
            "target": target,
            "available": [{"callsign": c.callsign, "client_id": c.client_id} for c in clients.values()],
        }, ensure_ascii=False))
        await ws.close(code=4404, reason="target offline")
        return
    accepted = False
    async with session.controllers_lock:
        if not session.closed:
            session.controllers.add(ws)
            accepted = True
    if not accepted:
        await ws.send(json.dumps({
            "type": "hello",
            "ok": False,
            "error": "共享端 USB 隧道正在切换，请稍后重试。",
            "error_code": "USB_HOST_RECONNECTING",
            "target": target,
        }, ensure_ascii=False))
        await ws.close(code=4404, reason="target reconnecting")
        return
    await ws.send(json.dumps({
        "type": "hello",
        "ok": True,
        "windows_id": windows_id,
        "target": target,
        "target_callsign": session.callsign,
        "status": session.device_info,
        "local_usbip_host": session.local_ip,
        "local_usbip_port": int(CFG["usbip_port"]),
    }, ensure_ascii=False))
    try:
        async for message in ws:
            if message == "ping":
                await ws.send("pong")
    except ConnectionClosed:
        pass
    finally:
        async with session.controllers_lock:
            session.controllers.discard(ws)


async def windows_data_handler(ws: ServerConnection) -> None:
    target = query_value(ws, "target").strip()
    claims = verify_ticket(bearer_token(ws), "controller", target)
    if claims is None:
        await ws.close(code=4401, reason="invalid ticket")
        return
    session = find_client(target)
    if session is None:
        await ws.close(code=4404, reason="target offline")
        return
    try:
        reader, writer = await asyncio.open_connection(session.local_ip, int(CFG["usbip_port"]))
    except Exception as exc:
        LOG.warning("windows target connect failed callsign=%s: %s", session.callsign, exc)
        await ws.close(code=1011, reason="target unavailable")
        return

    async def tcp_to_ws() -> None:
        try:
            while True:
                chunk = await reader.read(65536)
                if not chunk:
                    break
                await ws.send(chunk)
        finally:
            try:
                await ws.close(code=1000, reason="tcp eof")
            except Exception:
                pass

    async def ws_to_tcp() -> None:
        try:
            async for message in ws:
                if isinstance(message, bytes):
                    writer.write(message)
                    await writer.drain()
        except ConnectionClosed:
            pass
        finally:
            try:
                writer.close()
                await writer.wait_closed()
            except Exception:
                pass

    await asyncio.gather(tcp_to_ws(), ws_to_tcp(), return_exceptions=True)


async def main() -> None:
    load_revocations()
    await publish_presence()
    admin_server = await asyncio.start_server(admin_http_handler, "127.0.0.1", ADMIN_PORT)
    ssl_context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ssl_context.minimum_version = ssl.TLSVersion.TLSv1_2
    ssl_context.load_cert_chain(str(BASE_DIR / CFG["cert_file"]), str(BASE_DIR / CFG["key_file"]))

    async def route(ws: ServerConnection) -> None:
        path = urlparse(ws.request.path).path
        if path == "/arch-usb/control":
            await control_handler(ws)
        elif path == "/arch-usb/data":
            await data_handler(ws)
        elif path == "/arch-usb/windows/control":
            await windows_control_handler(ws)
        elif path == "/arch-usb/windows/data":
            await windows_data_handler(ws)
        else:
            await ws.close(code=4404, reason="not found")

    LOG.info("ARCH-USB relay ready on TLS port %s", CFG["websocket_port"])
    async with serve(
        route,
        CFG["listen_host"],
        int(CFG["websocket_port"]),
        ssl=ssl_context,
        ping_interval=20,
        ping_timeout=20,
        close_timeout=2,
        max_size=2 * 1024 * 1024,
    ):
        async with admin_server:
            LOG.info("ARCH-USB admin endpoint ready on 127.0.0.1:%s", ADMIN_PORT)
            await asyncio.Future()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
