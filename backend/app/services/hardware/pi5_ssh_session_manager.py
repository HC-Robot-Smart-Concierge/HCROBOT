"""Persistent in-memory SSH session manager with output ring buffer and multi-client attach.

Closing the browser modal or refreshing the page only detaches the WebSocket;
the underlying Paramiko PTY session and any running Pi 5 process stay alive
until explicitly disconnected or the remote shell exits.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import logging
import threading
import time
from typing import Any, Callable, Dict, Optional, Set, Tuple

from app.services.hardware.pi5_ssh_service import create_ssh_client

logger = logging.getLogger("hcrobot.pi5_ssh.session")

DEFAULT_MAX_BUFFER_CHARS = 65536


class PersistentSshSession:
    """Single live Paramiko PTY shell with a bounded output history buffer."""

    def __init__(
        self,
        session_key: str,
        host: str,
        port: int,
        user: str,
        client: Any,
        channel: Any,
        max_buffer_chars: int = DEFAULT_MAX_BUFFER_CHARS,
    ) -> None:
        self.session_key = session_key
        self.host = host
        self.port = port
        self.user = user
        self.client = client
        self.channel = channel
        self.max_buffer_chars = max_buffer_chars
        self.created_at = datetime.now(timezone.utc).isoformat()
        self.last_activity_at = self.created_at

        self._lock = threading.Lock()
        self._buffer = ""
        self._closed = False
        self._subscribers: Set[Tuple[asyncio.AbstractEventLoop, asyncio.Queue]] = set()
        self._reader_thread = threading.Thread(target=self._read_loop, daemon=True)
        self._reader_thread.start()

    @property
    def is_alive(self) -> bool:
        with self._lock:
            if self._closed:
                return False
        try:
            return not self.channel.closed and not self.channel.exit_status_ready()
        except Exception:
            return False

    def get_history(self) -> str:
        with self._lock:
            return self._buffer

    def subscribe(self, loop: asyncio.AbstractEventLoop) -> Tuple[str, asyncio.Queue]:
        queue: asyncio.Queue = asyncio.Queue(maxsize=256)
        with self._lock:
            history = self._buffer
            self._subscribers.add((loop, queue))
        return history, queue

    def unsubscribe(self, loop: asyncio.AbstractEventLoop, queue: asyncio.Queue) -> None:
        with self._lock:
            self._subscribers.discard((loop, queue))

    def send_input(self, data: str) -> None:
        if not self.is_alive:
            raise RuntimeError("Phien SSH da dong.")
        self.channel.send(data)
        self.last_activity_at = datetime.now(timezone.utc).isoformat()

    def resize(self, cols: int, rows: int) -> None:
        if not self.is_alive:
            return
        try:
            self.channel.resize_pty(width=cols, height=rows)
        except Exception:
            pass

    def _broadcast(self, event: Dict[str, Any]) -> None:
        with self._lock:
            subs = list(self._subscribers)
        for loop, queue in subs:
            if loop.is_closed():
                continue
            try:
                loop.call_soon_threadsafe(self._enqueue_drop_oldest, queue, event)
            except RuntimeError:
                pass

    @staticmethod
    def _enqueue_drop_oldest(queue: asyncio.Queue, event: Dict[str, Any]) -> None:
        if queue.full():
            try:
                queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            queue.put_nowait(event)
        except asyncio.QueueFull:
            pass

    def _append_buffer(self, text: str) -> None:
        if not text:
            return
        with self._lock:
            combined = self._buffer + text
            if len(combined) > self.max_buffer_chars:
                combined = combined[-self.max_buffer_chars:]
            self._buffer = combined
            self.last_activity_at = datetime.now(timezone.utc).isoformat()

    def _drain_ready(self) -> None:
        while self.channel.recv_ready():
            chunk = self.channel.recv(4096).decode("utf-8", errors="replace")
            if not chunk:
                break
            self._append_buffer(chunk)
            self._broadcast({"type": "output", "data": chunk})

    def _read_loop(self) -> None:
        try:
            while True:
                with self._lock:
                    if self._closed:
                        break
                if self.channel.recv_ready():
                    self._drain_ready()
                    continue
                if self.channel.closed or self.channel.exit_status_ready():
                    self._drain_ready()
                    break
                time.sleep(0.03)
        except Exception as exc:
            logger.debug("SSH session %s reader stopped: %s", self.session_key, exc)
        finally:
            self._mark_closed("Phien SSH da ket thuc.")

    def _mark_closed(self, message: str, *, manual=False) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
        try:
            self.channel.close()
        except Exception:
            pass
        try:
            self.client.close()
        except Exception:
            pass
        self._broadcast({"type": "status", "connected": False, "closed": True,
                         "manual_disconnect": manual, "message": message})

    def close(self, reason: str = "Da ngat ket noi SSH theo yeu cau.", *, manual: bool = True) -> None:
        self._mark_closed(reason, manual=manual)

    def info(self) -> Dict[str, Any]:
        return {
            "active": self.is_alive,
            "session_key": self.session_key,
            "host": self.host,
            "port": self.port,
            "user": self.user,
            "created_at": self.created_at,
            "last_activity_at": self.last_activity_at,
            "buffer_length": len(self.get_history()),
        }


class Pi5SshSessionManager:
    """Registry keeping one persistent SSH session per robot_id."""

    def __init__(self, client_factory: Callable[..., Any] = create_ssh_client) -> None:
        self._client_factory = client_factory
        self._lock = threading.Lock()
        self._sessions: Dict[str, PersistentSshSession] = {}

    def get_session(self, robot_id: str) -> Optional[PersistentSshSession]:
        key = (robot_id or "RC-001").strip()
        with self._lock:
            session = self._sessions.get(key)
            if session is not None and not session.is_alive:
                self._sessions.pop(key, None)
                return None
            return session

    def get_status(self, robot_id: str) -> Dict[str, Any]:
        session = self.get_session(robot_id)
        if session is None:
            return {"active": False, "session_key": (robot_id or "RC-001").strip()}
        return session.info()

    def get_or_create(
        self,
        robot_id: str,
        *,
        host: str,
        port: int,
        user: str,
        password: Optional[str] = None,
        force_new: bool = False,
        timeout: float = 8.0,
    ) -> Tuple[PersistentSshSession, bool]:
        """Return (session, reused). Reuses live session if host/user match and not force_new."""
        key = (robot_id or "RC-001").strip()
        existing = self.get_session(key)
        if existing is not None:
            same_target = (existing.host == host and existing.user == user and existing.port == port)
            if same_target and not force_new:
                return existing, True
            existing.close("Dang mo phien SSH moi...", manual=False)
            with self._lock:
                self._sessions.pop(key, None)

        client = self._client_factory(host, port, user, password, None, timeout)
        try:
            channel = client.invoke_shell(term="xterm-256color", width=110, height=30)
            channel.settimeout(0.0)
        except Exception:
            client.close()
            raise

        session = PersistentSshSession(key, host, port, user, client, channel)
        with self._lock:
            self._sessions[key] = session
        return session, False

    def close_session(self, robot_id: str) -> bool:
        key = (robot_id or "RC-001").strip()
        with self._lock:
            session = self._sessions.pop(key, None)
        if session is None:
            return False
        session.close("Da ngat phien SSH theo yeu cau Admin.")
        return True


ssh_session_manager = Pi5SshSessionManager()
