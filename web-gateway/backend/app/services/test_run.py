"""A snapshot draft's test run (ADR 0057): a short SLURM job that runs WBM with `-test` (one time
step, no output) on the draft's own init, so a researcher learns that it starts before spending
allocation on the full run.

It is a second job on the draft's document, in `test_run`, like a publish (ADR 0031) and unlike a
run: it never touches the draft's `status`, so the draft stays a draft, it is not counted as a run
and nothing of it is published. The body is the run's own (`job_script.render_job_body(test=True)`:
the same fetch, changes file and toolkit, on a fresh spool, so neither the spool cache nor a run
state is read or written), and it removes its own work directory when it ends. What stays is
slurmly's job directory, which holds the logs, until the next test run, a submit or a delete
replaces it.

This module owns the record's life after the route has claimed it: the verdict
(`classify`), the sweep that reaches it (`sync_test_runs`), the one for a submit the gateway lost
(`reconcile_interrupted_test_runs`), the cancel and the removal of what is left on Anvil. Every
write is conditional on the attempt the pass read (`state` `testing`, the same `attempts`), so a newer
test or a cancel is never overwritten.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any

from slurmly import JobSpec, SubmittedJob

from app.core.audit import SYSTEM_ACTOR, AuditCategory, log_event
from app.core.config import settings
from app.core.database import get_db
from app.models.job import TestRunResult
from app.services import job_live, job_script, job_verdict, slurm

logger = logging.getLogger(__name__)

#: The longest a result shows of WBM's last words, in lines and in characters per line.
RESULT_LINES = 12
LINE_CHARS = 300

PASSED_HEADLINE = "WBM started and ran one time step, so this setup starts."
CANCELLED_HEADLINE = "The test run was cancelled."


def job_name(sim_id: str) -> str:
    """The SLURM name of a test run, `test-<sim_id>`: one name per attempt, so a `scancel --name`
    for a submit whose answer was lost reaches that test and no run."""
    return f"test-{sim_id}"


def build_spec(*, job_id: str, dataset_id: str | None, sim_id: str, body: str, cores: int) -> JobSpec:
    """The slurmly spec of a test run: the run's account, QOS and execution profile (so the body finds
    the toolkit the same way), the cores the draft's run would hold (memory comes with cores on
    Anvil's shared partition, and `-test` reads the whole domain), and a fixed short walltime on the
    test partition."""
    return JobSpec(
        name=job_name(sim_id),
        command_template=body,
        partition=settings.TEST_RUN_PARTITION or settings.ANVIL_PARTITION,
        account=settings.ANVIL_ACCOUNT or None,
        qos=settings.ANVIL_QOS,
        cpus_per_task=cores,
        time_limit=settings.TEST_RUN_WALLTIME,
        execution_profile=settings.ANVIL_EXECUTION_PROFILE,
        metadata={"openghm_job_id": job_id, "test_run": "1", **({"dataset_id": dataset_id} if dataset_id else {})},
    )


async def submit(spec: JobSpec) -> SubmittedJob:
    """sbatch the test. Transport only, like `slurm.submit_job`: the route owns the record and decides
    from the exception what to tell the user."""
    client = await slurm.get_slurm_client()
    submitted: SubmittedJob = await client.submit(spec)
    logger.info("Test run %s submitted → slurm=%s remote=%s", spec.name, submitted.slurm_job_id, submitted.remote_job_dir)
    return submitted


# ---------------------------------------------------------------------------
# the verdict
# ---------------------------------------------------------------------------


def _lines_of(excerpt: str | None) -> list[str]:
    """The last `RESULT_LINES` non-blank lines of an excerpt, each cut to `LINE_CHARS`."""
    lines = [line.rstrip() for line in (excerpt or "").splitlines() if line.strip()]
    return [line[:LINE_CHARS] for line in lines[-RESULT_LINES:]]


def classify(
    *,
    slurm_state: str | None,
    cancel_requested: bool,
    outcome: dict | None,
    stderr_tail: str,
    missing: bool,
    slurm_exit_code: str | None = None,
    cores: int | None = None,
) -> tuple[str, TestRunResult]:
    """`(state, result)` for a test run whose job is over (or that SLURM has forgotten): `passed`,
    `failed` or `cancelled`. `passed` needs the job's own record to say `ok` and SLURM to say
    `COMPLETED` (or nothing, for a job it forgot). Anything else is read as a run's failure is
    (`job_verdict.classify`, which also words a timeout and an out-of-memory kill), because the
    record has the same steps and markers."""
    record = outcome if isinstance(outcome, dict) else None
    head = job_verdict.slurm_state_head(slurm_state)
    if (
        record is not None
        and record.get("ok") is True
        and record.get("test") is True
        and (missing or head == "COMPLETED")
        and not any(marker in (stderr_tail or "") for marker in job_script.WBM_MARKERS)
    ):
        return "passed", TestRunResult(headline=PASSED_HEADLINE, exit_code=0)
    verdict = job_verdict.classify(
        slurm_state=slurm_state,
        cancel_requested=cancel_requested,
        outcome=record,
        stderr_tail=stderr_tail,
        missing=missing,
        slurm_exit_code=slurm_exit_code,
        walltime_seconds=job_walltime_seconds(),
        cores=cores,
    )
    failure = verdict.failure
    if verdict.status == "CANCELLED":
        return "cancelled", TestRunResult(headline=CANCELLED_HEADLINE)
    if failure is None:  # a run's success that the test record cannot give: not a pass
        return "failed", TestRunResult(headline="The test run ended without a result.")
    code = ((record or {}).get("steps") or {}).get("run", {}).get("exit_code") if record else None
    return "failed", TestRunResult(
        headline=failure.message,
        lines=_lines_of(failure.excerpt),
        exit_code=code if isinstance(code, int) and not isinstance(code, bool) else None,
    )


def job_walltime_seconds() -> int:
    """The test's fixed walltime in seconds, for the messages that name it."""
    return job_script.parse_slurm_time(settings.TEST_RUN_WALLTIME)


# ---------------------------------------------------------------------------
# writes
# ---------------------------------------------------------------------------


async def write(doc: dict, fields: dict[str, Any], *, only_if: dict[str, Any] | None = None) -> bool:
    """Write `fields` (keys of `test_run`) while the record is still the attempt `doc` was read with:
    `testing`, the same `attempts`. Does not touch the draft's `updated_at`, which the submit's claim
    compares. Returns whether the write happened."""
    record = doc["test_run"]
    result = await get_db().jobs.update_one(
        {
            "_id": doc["_id"],
            "test_run.state": "testing",
            "test_run.attempts": record["attempts"],
            **(only_if or {}),
        },
        {"$set": {f"test_run.{key}": value for key, value in fields.items()}},
    )
    return result.matched_count == 1


async def _finish(doc: dict, state: str, result: TestRunResult, *, actor: str, only_if: dict[str, Any] | None = None) -> bool:
    record = doc["test_run"]
    written = await write(
        doc,
        {"state": state, "finished_at": datetime.now(timezone.utc), "result": result.model_dump()},
        only_if=only_if,
    )
    if written:
        await log_event(
            "job_test_run_finished",
            actor_id=actor,
            target_id=doc["_id"],
            category=AuditCategory.JOB,
            detail={
                "sim_id": record["sim_id"],
                "attempt": record["attempts"],
                "state": state,
                "exit_code": result.exit_code,
                "slurm_job_id": record.get("slurm_job_id"),
                "user_id": doc.get("user_id"),
            },
        )
    return written


def view_of(doc: dict) -> dict:
    """`doc` as the log readers (`slurm.read_log`, `slurm.log_path`) want a job: the test run's
    slurmly directory and its stdout and stderr paths. A test has no WBM log of its own to read
    (`-test` writes no output) and its work directory is gone once it ends."""
    record = doc["test_run"]
    return {
        **doc,
        "status": "COMPLETED" if record["state"] != "testing" else "RUNNING",
        "sim_id": record["sim_id"],
        "remote_job_dir": record.get("remote_job_dir"),
        "stdout_path": record.get("stdout_path"),
        "stderr_path": record.get("stderr_path"),
        "work_dir": record.get("work_dir"),
        "wbm_log_path": None,
        "outcome": None,
        "previous_jobs": [],
    }


async def _conclude(doc: dict, *, slurm_state: str | None, info: Any, missing: bool) -> bool:
    """Reach the verdict on a test run whose job is over (or that SLURM forgot): read
    `outcome.json` and the end of stderr over SSH; if either cannot be read nothing is written and
    the next tick tries again. A job SLURM has forgotten that left no record is not judged until it
    has been gone `JOB_LOST_AFTER_SECONDS`, as a run is not."""
    record = doc["test_run"]
    view = view_of(doc)
    try:
        outcome = await slurm.read_outcome(record["remote_job_dir"]) if record.get("remote_job_dir") else None
        stderr_tail = await slurm._stderr_tail(view)
    except Exception as exc:
        logger.warning("Test run of job %s: could not read its result yet: %s", doc["_id"], exc)
        return False
    if missing and outcome is None:
        submitted = slurm._as_utc(record.get("submitted_at"))
        lost_after = timedelta(seconds=settings.JOB_LOST_AFTER_SECONDS + slurm._SUBMIT_GRACE_SECONDS)
        if submitted is not None and datetime.now(timezone.utc) - submitted < lost_after:
            return False

    fresh = await get_db().jobs.find_one({"_id": doc["_id"]})
    if fresh is None or (fresh.get("test_run") or {}).get("attempts") != record["attempts"]:
        logger.info("Job %s left its test run while the result was being read; leaving it", doc["_id"])
        return False
    if fresh["test_run"].get("state") != "testing":
        return False
    state, result = classify(
        slurm_state=slurm_state,
        cancel_requested=bool(fresh["test_run"].get("cancel_requested")),
        outcome=outcome,
        stderr_tail=stderr_tail,
        missing=missing,
        slurm_exit_code=info.exit_code if info else None,
        cores=record.get("cores"),
    )
    if state == "failed":
        logger.warning("Job %s: test run %s failed: %s", doc["_id"], record["sim_id"], result.headline)
    return await _finish(fresh, state, result, actor=SYSTEM_ACTOR)


async def _settle(doc: dict, info: Any, *, absent_confirmed: bool) -> None:
    if info is None:
        if absent_confirmed:  # an unchecked absence is a lookup that may have failed
            await _conclude(doc, slurm_state=None, info=None, missing=True)
        return
    if info.lifecycle in slurm._ENDED_LIFECYCLES:
        await _conclude(
            doc, slurm_state=info.raw_state or slurm._LIFECYCLE_STATE[info.lifecycle], info=info, missing=False
        )


async def sync_test_runs() -> None:
    """One sweep of the test runs: look up every job whose test has a SLURM id and is still
    `testing`, in one batched call, and settle each. A lookup that fails skips the tick, and a job
    SLURM did not report is only absent once a second `sacct` shows it (`slurm._resolve_absent`)."""
    docs = [
        doc
        async for doc in get_db().jobs.find(
            {"test_run.state": "testing", "test_run.slurm_job_id": {"$ne": None}}
        )
    ]
    if not docs:
        return
    ids = [str(doc["test_run"]["slurm_job_id"]) for doc in docs]
    try:
        found = await job_live.slurm_info(ids, refresh=True)
    except Exception as exc:
        logger.warning("Test run sweep: batched lookup of %d jobs failed, skipping this tick: %s", len(ids), exc)
        return
    confirmed = await slurm._resolve_absent(found, ids)
    for doc, slurm_id in zip(docs, ids):
        try:
            await _settle(doc, found.get(slurm_id), absent_confirmed=slurm_id in confirmed)
        except Exception as exc:
            logger.warning("Test run sweep: job %s failed: %s", doc["_id"], exc)


async def reconcile_interrupted_test_runs() -> None:
    """End a test run the gateway lost track of. The route claims it (`testing`) and only then runs
    sbatch; the SLURM id is recorded after. If the process dies in between, the record is `testing`
    with no `slurm_job_id`, which the sweep cannot look up. One that has been so for
    `JOB_SUBMIT_INTERRUPTED_AFTER_SECONDS` is scancelled by its name (a job sbatch did start must not
    run on unseen) and becomes `failed`."""
    due_before = datetime.now(timezone.utc) - timedelta(seconds=settings.JOB_SUBMIT_INTERRUPTED_AFTER_SECONDS)
    stuck = [
        doc async for doc in get_db().jobs.find({"test_run.state": "testing", "test_run.slurm_job_id": None})
    ]
    for doc in stuck:
        record = doc["test_run"]
        submitted = slurm._as_utc(record.get("submitted_at"))
        if submitted is not None and submitted > due_before:
            continue  # a submit that may still be running
        try:
            if not await slurm.scancel_by_name(job_name(record["sim_id"])):
                continue  # Anvil could not be asked: try again next tick
            moved = await _finish(
                doc,
                "failed",
                TestRunResult(
                    headline="The test run was interrupted before the gateway learned what Anvil answered, "
                    "so anything it started was cancelled. Run it again."
                ),
                actor=SYSTEM_ACTOR,
                only_if={"test_run.slurm_job_id": None},
            )
            if moved:
                logger.warning("Job %s: its test run %s was interrupted", doc["_id"], record["sim_id"])
        except Exception as exc:
            logger.warning("Interrupted test run of job %s: %s", doc["_id"], exc)


# ---------------------------------------------------------------------------
# what is left on Anvil
# ---------------------------------------------------------------------------


def _doc_of_record(doc: dict) -> dict:
    """A document the file removal (`slurm.remove_job_files`) can read, naming the test's own
    directories: its slurmly directory and its work directory (`<output base>/<sim_id>`, which the
    job removes itself but a job that never ran or was cancelled leaves)."""
    record = doc["test_run"]
    return {
        "_id": doc["_id"],
        "sim_id": record["sim_id"],
        "remote_job_dir": record.get("remote_job_dir"),
        "work_dir": record.get("work_dir"),
        "previous_jobs": [],
    }


async def remove_files(doc: dict) -> list[str]:
    """Remove a finished test run's directories from Anvil: its work directory (normally already gone)
    and slurmly's job directory. Returns what was removed. Raises what `slurm.remove_job_files`
    raises (`RefusedPath`, `CleanupFailed`, a transport error); nothing is removed if any path is
    refused."""
    record = doc.get("test_run")
    if not record or not (record.get("remote_job_dir") or record.get("work_dir")):
        return []
    return await slurm.remove_job_files(_doc_of_record(doc))
