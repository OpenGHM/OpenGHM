"""The spool check at Review (ADR 0049): is the days of a draft's run in Anvil's spool cache?

`anvil_scratch.spool_has` asks the toolkit; this module is what keeps that cheap and soft. Answers are
kept in memory for `CACHE_SECONDS`, keyed by a hash of the snapshot, the changes file and the list of
model inputs the run would be given, so the same draft asked again, by anyone, does not reach Anvil. A
person may ask `MAX_CALLS_PER_MINUTE` times a minute. The check is a convenience of the display: every
failure to answer is `unknown`, logged as a warning, and never an error.
"""

from __future__ import annotations

import hashlib
import json
import logging
import time
from collections import deque
from collections.abc import Sequence
from datetime import datetime, timezone

from app.models.job import SpoolCheckResponse
from app.services import anvil_scratch

logger = logging.getLogger(__name__)

CACHE_SECONDS = 300
MAX_CALLS_PER_MINUTE = 6
_WINDOW_SECONDS = 60.0

_answers: dict[str, tuple[float, SpoolCheckResponse]] = {}
_calls: dict[str, deque[float]] = {}


def reset() -> None:
    """Forget every answer and every call (tests)."""
    _answers.clear()
    _calls.clear()


def allow(user_id: str) -> bool:
    """Record a call of `user_id` and say whether it is within the limit."""
    now = time.monotonic()
    window = _calls.setdefault(user_id, deque())
    while window and now - window[0] >= _WINDOW_SECONDS:
        window.popleft()
    if len(window) >= MAX_CALLS_PER_MINUTE:
        return False
    window.append(now)
    return True


def key_of(dataset_id: str, changes_file: str | None, model_input_ids: Sequence[str] | None) -> str:
    """A hash of what the answer depends on. `changes_file` is `render_changes_file`'s canonical text
    (sorted keys), so the same edits in another order are the same key."""
    canonical = json.dumps([dataset_id, changes_file, list(model_input_ids) if model_input_ids else None])
    return hashlib.sha256(canonical.encode()).hexdigest()


def unknown() -> SpoolCheckResponse:
    return SpoolCheckResponse(state="unknown", checked_at=datetime.now(timezone.utc))


async def check(
    dataset_id: str,
    changes_file: str | None,
    model_input_ids: Sequence[str] | None,
    fresh: bool = False,
) -> SpoolCheckResponse:
    """The cache's state for this run: the kept answer, or the toolkit's, or `unknown`. Only an answer
    the toolkit gave is kept, so a failure is retried on the next ask. `fresh` skips the kept answer
    and asks the toolkit (a submit decides on it, ADR 0049 section 4)."""
    key = key_of(dataset_id, changes_file, model_input_ids)
    now = time.monotonic()
    kept = _answers.get(key)
    if not fresh and kept is not None and kept[0] > now:
        return kept[1]
    try:
        answer = await anvil_scratch.spool_has(dataset_id, changes_file, model_input_ids)
    except anvil_scratch.AnvilScratchError as exc:
        logger.warning("spool check of %s is unknown: %s %s", dataset_id, exc.code, exc.message)
        return unknown()
    except Exception:  # noqa: BLE001 - the check never fails a page
        logger.warning("spool check of %s failed", dataset_id, exc_info=True)
        return unknown()
    for stale in [k for k, (expires, _) in _answers.items() if expires <= now]:
        del _answers[stale]
    _answers[key] = (now + CACHE_SECONDS, answer)
    return answer
