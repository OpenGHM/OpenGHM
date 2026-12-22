"""Text from a stored job that is safe to show a user.

A run that failed before the gateway classified its failures (and a submit
that lost its connection) kept the raw exception text of the SSH client:
`failed to connect to <host>: [Errno 2] No such file or directory:
'/root/.ssh/<key>'`. That names a file on the server. Anything stored like it
is turned into one plain sentence on the way out, so what is on disk is
never what a user reads (the stored text is left alone). A path on Anvil's own file
systems is cut to its file name.
"""

from __future__ import annotations

import re

ANVIL_UNREACHABLE_TEXT = "Anvil could not be reached."

_LEAKS = re.compile(
    r"failed to connect to|\[Errno \d+\]|/\.ssh/|id_(?:rsa|ed25519)|_ed25519|\.pem\b|Traceback \(most recent call last\)|"
    r"(?:^|[\s'\"(])/(?:root|home|Users|app|tmp|var|etc)/\S+",
    re.IGNORECASE,
)

# A path on Anvil's file systems (a container image, a spool file) relayed by the toolkit inside a cause line.
_ANVIL_PATH = re.compile(r"/anvil/[^\s'\"),;]*")


def _file_name(match: re.Match[str]) -> str:
    return match.group(0).rstrip("/").rsplit("/", 1)[-1]


def public_reason(text: str | None) -> str | None:
    """`text` as a user may read it: unchanged, unless it carries a local path or a raw
    connection error, which becomes a sentence about Anvil not being reachable."""
    if text is None:
        return text
    if _LEAKS.search(text):
        return ANVIL_UNREACHABLE_TEXT
    # An Anvil path keeps only its file name (`image not found: wbm-v3-lite-3.0.0.sif`). The log excerpt of a
    # failure is not passed through here: it is the run's own log, shown as written.
    return _ANVIL_PATH.sub(_file_name, text)
