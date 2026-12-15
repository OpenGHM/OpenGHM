"""How long a finished run's files stay on Anvil scratch (ADR 0058).

Anvil purges scratch files nobody touched for 30 days, per file, which can leave half a run. The
gateway deletes a finished run's directories itself, `RUN_RETENTION_DAYS` (14) after it ended, so a
run is whole until it is gone and even the oldest file of a continued run goes before Anvil's purge.
The job document stays: `files` becomes `expired`, with `files_expired_at`, and the run's page says so.

`expire_run_files` is a step of the background sweep. It reuses the delete route's removal
(`slurm.remove_job_files`: the job's own directories only, the work directory only if it is exactly
`ANVIL_OUTPUT_BASE/<sim_id>` and not a symlink, never a shared cache). It never removes:

* a run that is not finished (`continuation` set, or a status that is not terminal);
* a run being published (`publish.state` `publishing`), or one whose failed publish can still be
  retried: the window then counts from the publish's end;
* a run an administrator holds (`retention_hold`, `PUT /jobs/{id}/retention-hold`).

A run's point samplings (ADR 0060) go with its files: each still going is cancelled, slurmly's directory of
each is removed and the records are deleted before the work directory (which holds their folders) is.

A removal that fails is tried again `RUN_RETENTION_RETRY_SECONDS` later, and an Anvil that cannot be
reached ends the pass. At most `RUN_RETENTION_BATCH` runs go in one pass.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone

from slurmly.exceptions import SlurmlyError

from app.core.audit import SYSTEM_ACTOR, AuditCategory, log_event
from app.core.config import settings
from app.core.database import get_db
from app.models.job import TERMINAL_STATUSES, ended_at
from app.services import point_sampling, slurm

logger = logging.getLogger(__name__)


def _aware(value: object) -> datetime | None:
    if not isinstance(value, datetime):
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def protected(doc: dict) -> str | None:
    """Why the sweep must not remove this run's files now, or None. The reasons are the ones named in
    the module docstring."""
    if doc.get("status") not in TERMINAL_STATUSES:
        return "not_finished"
    if doc.get("continuation"):
        return "continuation"
    if doc.get("retention_hold"):
        return "held"
    publish = doc.get("publish") or {}
    if publish.get("state") == "publishing":
        return "publishing"
    return None


def due_at(doc: dict) -> datetime | None:
    """When the run's files are due to go: `RUN_RETENTION_DAYS` after it ended, or after its last failed
    publish, whichever is later. None when it has no end time to count from."""
    ended = ended_at(doc)
    publish = doc.get("publish") or {}
    if publish.get("state") == "failed":
        failed = _aware(publish.get("finished_at"))
        if failed and (ended is None or failed > ended):
            ended = failed
    return ended + timedelta(days=settings.RUN_RETENTION_DAYS) if ended else None


async def expire_run_files() -> None:
    """Remove the directories of finished runs whose time is up, keeping their documents."""
    db = get_db()
    now = datetime.now(timezone.utc)
    retry_before = now - timedelta(seconds=settings.RUN_RETENTION_RETRY_SECONDS)
    done = 0
    async for found in db.jobs.find({"files": "present", "status": {"$in": sorted(TERMINAL_STATUSES)}}):
        if done >= settings.RUN_RETENTION_BATCH:
            return
        if protected(found) is not None:
            continue
        due = due_at(found)
        if due is None or due > now:
            continue
        attempted = _aware(found.get("retention_attempted_at"))
        if attempted and attempted > retry_before:
            continue
        # Read again just before the removal: a publish may have claimed the run since the query.
        doc = await db.jobs.find_one({"_id": found["_id"]})
        if doc is None or doc.get("files") != "present" or protected(doc) is not None:
            continue
        try:
            # The run's point samplings go first (ADR 0060): a job still going is cancelled before the
            # directory it reads is removed, and slurmly's directory of each is not inside the work directory.
            await point_sampling.discard_for_run(doc["_id"])
            removed = await slurm.remove_job_files(doc)
        except point_sampling.DiscardFailed as exc:
            logger.warning("Job %s: retention could not end its point samplings: %s", doc["_id"], exc)
            await _attempted(doc, now)
            continue
        except slurm.RefusedPath as exc:
            logger.error("Job %s: retention refused to remove %s", doc["_id"], exc)
            await _attempted(doc, now)
            continue
        except slurm.CleanupFailed as exc:
            logger.warning("Job %s: retention could not remove its files: %s", doc["_id"], exc)
            await _attempted(doc, now)
            continue
        except (slurm.AnvilNotConfigured, SlurmlyError, OSError, asyncio.TimeoutError) as exc:
            logger.warning("Retention: Anvil could not be reached, will try again: %s", exc)
            return
        marked = await db.jobs.update_one(
            {"_id": doc["_id"], "files": "present", "status": doc["status"], "retention_hold": {"$ne": True}},
            {"$set": {"files": "expired", "files_expired_at": now}, "$unset": {"retention_attempted_at": ""}},
        )
        if marked.matched_count:
            done += 1
            await log_event(
                "job_files_expired",
                actor_id=SYSTEM_ACTOR,
                target_id=doc["_id"],
                category=AuditCategory.JOB,
                detail={
                    "sim_id": doc.get("sim_id"),
                    "user_id": doc.get("user_id"),
                    "removed": removed,
                    "retention_days": settings.RUN_RETENTION_DAYS,
                },
            )


async def _attempted(doc: dict, now: datetime) -> None:
    await get_db().jobs.update_one({"_id": doc["_id"]}, {"$set": {"retention_attempted_at": now}})
