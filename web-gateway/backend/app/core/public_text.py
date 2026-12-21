"""Text from a stored job that is safe to show a user.

A run that failed before the gateway classified its failures (and a submit
that lost its connection) kept the raw exception text of the SSH client:
`failed to connect to <host>: [Errno 2] No such file or directory:
'/root/.ssh/<key>'`. That names a file on the server. Anything stored like it
is turned into one plain sentence on the way out, so what is on disk is
never what a user reads (the stored text is left alone).
"""

from __future__ import annotations

import re

ANVIL_UNREACHABLE_TEXT = "Anvil could not be reached."

_LEAKS = re.compile(
    r"failed to connect to|\[Errno \d+\]|/\.ssh/|id_(?:rsa|ed25519)|_ed25519|\.pem\b|Traceback \(most recent call last\)|"
    r"(?:^|[\s'\"(])/(?:root|home|Users|app|tmp|var|etc)/\S+",
    re.IGNORECASE,
)


def public_reason(text: str | None) -> str | None:
    """`text` as a user may read it: unchanged, unless it carries a local path or a raw
    connection error, which becomes a sentence about Anvil not being reachable."""
    if text is None or not _LEAKS.search(text):
        return text
    return ANVIL_UNREACHABLE_TEXT
