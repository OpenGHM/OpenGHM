"""slurmly's SSH transport, remembering whether Anvil answered the last time.

The admin System page reports on Anvil without connecting to it (a login on
every page load is slow and hits a shared login node), so what it can say is how
the gateway's own last use of the connection went. slurmly opens the connection
on first use and keeps no record of a failed attempt; this wrapper keeps one.
"""

from __future__ import annotations

from collections.abc import Awaitable
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import TypeVar

import asyncssh
from slurmly.exceptions import RemoteCommandError, SSHTransportError
from slurmly.ssh import CommandResult, SSHTransport

T = TypeVar("T")

# How slurmly words a login that did not go through; the cause can be anything
# from a refused key to a DNS error, so the message is what tells it apart.
_NOT_CONNECTED = ("failed to connect to ", "Host key verification failed")
_CONNECTION_LOST = (
    asyncssh.DisconnectError,
    asyncssh.ChannelOpenError,
    asyncssh.SFTPNoConnection,
    asyncssh.SFTPConnectionLost,
    ConnectionError,
)


@dataclass(frozen=True)
class Contact:
    """The last time the gateway used its connection to Anvil."""

    reached: bool
    at: datetime


def _reached(exc: SSHTransportError) -> bool | None:
    """Whether Anvil answered, given the error; None when the error does not say
    (a command that ran out of time, say)."""
    if str(exc).startswith(_NOT_CONNECTED) or isinstance(exc.__cause__, _CONNECTION_LOST):
        return False
    # Anvil itself said no: a missing file, a full quota.
    return True if isinstance(exc.__cause__, asyncssh.SFTPError) else None


class RecordingTransport:
    """An `SSHTransport` that passes every call on and notes in `last_contact`
    whether Anvil answered."""

    def __init__(self, inner: SSHTransport) -> None:
        self._inner = inner
        self.last_contact: Contact | None = None

    def _note(self, reached: bool) -> None:
        self.last_contact = Contact(reached=reached, at=datetime.now(timezone.utc))

    async def _recorded(self, call: Awaitable[T]) -> T:
        try:
            result = await call
        except RemoteCommandError:
            # The command failed over there, so the connection works.
            self._note(True)
            raise
        except SSHTransportError as exc:
            reached = _reached(exc)
            if reached is not None:
                self._note(reached)
            raise
        self._note(True)
        return result

    async def run(
        self, command: str, *, timeout: float | None = None, check: bool = True, retry_safe: bool = False
    ) -> CommandResult:
        return await self._recorded(
            self._inner.run(command, timeout=timeout, check=check, retry_safe=retry_safe)
        )

    async def upload_text(self, path: str, content: str, *, mode: int = 0o700) -> None:
        await self._recorded(self._inner.upload_text(path, content, mode=mode))

    async def read_text(self, path: str, *, max_bytes: int | None = None) -> str:
        return await self._recorded(self._inner.read_text(path, max_bytes=max_bytes))

    async def close(self) -> None:
        await self._inner.close()
