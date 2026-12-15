"""A finished run's point-sampling jobs (ADR 0060): a variable's series at chosen locations, snapped to
the river network, written into the run's own output folder by `openghm sample` in a short SLURM job.

A sampling is a record in its own collection, `point_samplings`, because a run has many; it follows
ADR 0057's life (`sampling` then `done`, `failed` or `cancelled`) and this module is its twin of
`test_run`: the job's name and spec, the body, the verdict (`classify`), the sweep that reaches it
(`sync_point_samplings`), the one for a submit the gateway lost (`reconcile_interrupted_point_samplings`)
and the removal of what is left on Anvil. Every write is conditional on the attempt the pass read
(`state` `sampling`, the same `attempts`), so a cancel or a delete is never overwritten.

Where things are, all derived from the run's `sim_id` and the sampling's id and never from a request:

* the toolkit's folder: `<ANVIL_OUTPUT_BASE>/<sim_id>/tools/point_sampling/<id>/`, holding `result.json`,
  `series.csv`, `points.csv`, `request.json`, `networktools.init` and `networktools.log`. It is inside the
  run's work directory, so it goes when the run's files do (retention, the run's delete);
* slurmly's job directory, holding the job's stdout, stderr and `outcome.json`. It is not inside the work
  directory, so `discard_for_run` and `remove_files` remove it by itself.

The verdict: `done` needs the job's own record to say `ok` (the toolkit exited 0), SLURM to say `COMPLETED`
(or nothing, for a job it forgot) and the toolkit's `result.json` to say `ok`. Anything else is `failed`,
worded by the cause (`job_verdict.classify` names a timeout, a kill for memory, a lost node) or, when the
toolkit ran and stopped, by its own `problems` and the last lines it printed.
"""

from __future__ import annotations

import asyncio
import csv
import io
import logging
import math
import posixpath
import random
import re
import shlex
import stat
from datetime import datetime, timedelta, timezone
from typing import Any

import asyncssh
from slurmly import JobSpec, SubmittedJob
from slurmly.exceptions import SlurmlyError

from app.core.audit import SYSTEM_ACTOR, AuditCategory, log_event
from app.core.config import settings
from app.core.database import get_db
from app.models.point_sampling import PointSamplingRequest, PointSamplingSummary
from app.services import anvil_files, draft_basis, job_live, job_script, job_verdict, slurm

logger = logging.getLogger(__name__)

#: The longest a failure shows of the toolkit's words, in lines and in characters per line.
RESULT_LINES = 12
LINE_CHARS = 300

#: A WBM code version: `YY.M.#`, optionally `-rN`.
_CODE_VERSION = re.compile(r"^(\d+)\.(\d+)\.(\d+)(?:-r\d+)?$")
#: The first year of WBM code whose `utilities/networkTools` has the `wbm_site_data` job (networkTools 26.6.0
#: came with the 26.x code). The toolkit's `openghm sample` checks the file itself and is the rule.
FIRST_SUPPORTED_YEAR = 26


def code_supports_point_sampling(version: str | None) -> tuple[bool, str | None]:
    """Whether a run made with WBM code `version` can be point-sampled, and when not, why in words a user
    reads. An unknown or unreadable version is not supported."""
    match = _CODE_VERSION.match(version.strip()) if isinstance(version, str) else None
    if match is None:
        return False, (
            "Point sampling is not available: the WBM version this simulation ran with is not known."
        )
    if int(match.group(1)) < FIRST_SUPPORTED_YEAR:
        return False, (
            f"Point sampling needs a simulation made with WBM {FIRST_SUPPORTED_YEAR}.10.0 or later; "
            f"this one used WBM {version}."
        )
    return True, None


async def run_code_version(doc: dict) -> str | None:
    """The WBM code version a run (job document) used: a code basis (ADR 0050) names it in `basis.version`;
    a snapshot basis in its snapshot's `uses.modelCode.version`. None when it cannot be found."""
    basis = draft_basis.basis_of(doc)
    if draft_basis.is_code(basis):
        return basis.version
    dataset_id = doc.get("dataset_id") or basis.id
    envelope = await get_db().datasets.find_one({"_id": dataset_id}) if dataset_id else None
    document = (envelope or {}).get("document")
    return job_script.model_code_version(document) if isinstance(document, dict) else None


CANCELLED_HEADLINE = "The point sampling was cancelled."
#: The files of a sampling's folder a user may download, and what each is.
DOWNLOADS = {
    "series.csv": "text/csv",
    "points.csv": "text/csv",
    "result.json": "application/json",
}
#: Where the toolkit writes, under the run's work directory.
FOLDER_PARTS = ("tools", "point_sampling")


def collection():
    return get_db().point_samplings


def job_name(sampling_id: str) -> str:
    """The SLURM name of a sampling, `psamp-<sampling_id>`: one name per sampling, so a `scancel --name`
    for a submit whose answer was lost reaches that job and no other."""
    return f"psamp-{sampling_id}"


def new_id(now: datetime) -> str:
    """`20261215-3fa9c01b`: the day, and eight hex digits. A plain id the toolkit takes as `--id`."""
    return f"{now.strftime('%Y%m%d')}-{random.getrandbits(32):08x}"


def work_dir_of(sim_id: str) -> str:
    """The run's work directory, `<ANVIL_OUTPUT_BASE>/<sim_id>`. Raises `slurm.RefusedPath` for a
    `sim_id` that may not name a directory."""
    if not job_script.is_valid_id(sim_id):
        raise slurm.RefusedPath(f"{sim_id!r} is not a simulation id")
    return posixpath.join(settings.ANVIL_OUTPUT_BASE, sim_id)


def folder_of(sim_id: str, sampling_id: str) -> str:
    """The sampling's folder in the run's work directory. Raises `slurm.RefusedPath` for an id that may
    not name a directory."""
    if not job_script.is_valid_id(sampling_id):
        raise slurm.RefusedPath(f"{sampling_id!r} is not a sampling id")
    return posixpath.join(work_dir_of(sim_id), *FOLDER_PARTS, sampling_id)


def file_of(record: dict, name: str) -> str:
    """A file of the sampling's folder, by an exact name of `DOWNLOADS`; the folder is the one the
    record's ids give and the record must say so (a stored path that differs is refused)."""
    if name not in DOWNLOADS:
        raise slurm.RefusedPath(f"{name!r} is not a file of a point sampling")
    folder = folder_of(record["sim_id"], record["_id"])
    if record.get("folder") != folder:
        raise slurm.RefusedPath(f"{record.get('folder')!r} is not this sampling's folder")
    return posixpath.join(folder, name)


# ---------------------------------------------------------------------------
# the job
# ---------------------------------------------------------------------------


def _number(value: float) -> str:
    """A number as the command line carries it: the shortest text that reads back as the same float."""
    return repr(float(value))


def render_body(
    *, sim_id: str, sampling_id: str, request: PointSamplingRequest, openghm_home: str, work_dir: str
) -> str:
    """The job's bash body: run `openghm sample` on the run's work directory from the pinned toolkit
    install (as `wbm_output` and a run's body find it: `<home>/bin/openghm ... --config <home>/gateway.toml`)
    and write `outcome.json` into slurmly's job directory (`$SLURM_SUBMIT_DIR`): the toolkit's exit code
    and whether it is 0, written by the install's Python so no log line can break the JSON. The job
    exits with the toolkit's code. Every value is matched against the pattern the toolkit enforces and
    passed through `shlex.quote`: the points come from a user. Raises `job_script.SubmitInputError`."""
    sim_id = job_script._check_id("simulation id", sim_id)
    sampling_id = job_script._check_id("sampling id", sampling_id)
    home = job_script._check_abs_path("ANVIL_OPENGHM_HOME", openghm_home)
    openghm, config = job_script.toolkit_paths(home)
    commit = job_script.toolkit_commit(home)
    work = job_script._check_abs_path("work directory", work_dir)
    if ".." in work.split("/") or posixpath.basename(work) != sim_id:
        raise job_script.SubmitInputError(f"The work directory must end in /{sim_id} (got {work_dir!r})")
    # a body is never rendered from a request that did not pass the model, but it does not trust that
    request = PointSamplingRequest.model_validate(request.model_dump(mode="json"))
    command = [
        '"$OPENGHM" sample',
        shlex.quote(work),
        f"--id {shlex.quote(sampling_id)}",
        f"--var {shlex.quote(request.variable)}",
        f"--start {request.start_date.isoformat()}",
        f"--end {request.end_date.isoformat()}",
        f"--snap-km {_number(request.snap_km)}",
        *(
            f"--point {shlex.quote(f'{p.id},{_number(p.lon)},{_number(p.lat)}')}"
            for p in request.points
        ),
        '--config "$CONFIG" --json',
    ]
    return "\n".join(
        [
            "set -u",
            f"OPENGHM={shlex.quote(openghm)}",
            f"CONFIG={shlex.quote(config)}",
            f"PY={shlex.quote(home + '/venv/bin/python')}",
            f"export OG_SIM_ID={shlex.quote(sim_id)} OG_SAMPLING_ID={shlex.quote(sampling_id)} OG_COMMIT={commit}",
            'echo "openghm $("$OPENGHM" --version) commit $OG_COMMIT"',
            "rc=0",
            " ".join(command) + " || rc=$?",
            'OG_EXIT=$rc "$PY" - <<\'PYEOF\'',
            _OUTCOME_PY + "PYEOF",
            'exit "$rc"',
        ]
    )


#: The record the job leaves in slurmly's directory. Python 3.9 on Anvil: stdlib only, inputs from `OG_*`.
_OUTCOME_PY = r"""import json, os, re, socket, tempfile
from datetime import datetime, timezone

E = os.environ
code = E.get("OG_EXIT", "")
exit_code = int(code) if re.fullmatch(r"\d+", code) else None
record = {
    "schema": 1, "point_sampling": True, "sampling_id": E["OG_SAMPLING_ID"], "sim_id": E["OG_SIM_ID"],
    "toolkit_commit": E["OG_COMMIT"], "host": socket.gethostname(), "slurm_job_id": E.get("SLURM_JOB_ID") or None,
    "ended_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "exit_code": exit_code, "ok": exit_code == 0,
}
dest = E.get("SLURM_SUBMIT_DIR") or os.getcwd()
fd, tmp = tempfile.mkstemp(dir=dest, prefix=".outcome.", suffix=".tmp")
with os.fdopen(fd, "w") as f:
    json.dump(record, f)
    f.flush()
    os.fsync(f.fileno())
os.replace(tmp, os.path.join(dest, "outcome.json"))
"""


def build_spec(*, job_id: str, sampling_id: str, body: str) -> JobSpec:
    """The slurmly spec of a sampling: the run's account, QOS and execution profile (so the body finds
    the toolkit the same way), one core and a fixed short walltime on `ANVIL_PARTITION`."""
    return JobSpec(
        name=job_name(sampling_id),
        command_template=body,
        partition=settings.ANVIL_PARTITION,
        account=settings.ANVIL_ACCOUNT or None,
        qos=settings.ANVIL_QOS,
        cpus_per_task=settings.POINT_SAMPLING_CORES,
        time_limit=settings.POINT_SAMPLING_WALLTIME,
        execution_profile=settings.ANVIL_EXECUTION_PROFILE,
        metadata={"openghm_job_id": job_id, "point_sampling": sampling_id},
    )


async def submit(spec: JobSpec) -> SubmittedJob:
    """sbatch the sampling. Transport only, like `test_run.submit`: the route owns the record and decides
    from the exception what to tell the user."""
    client = await slurm.get_slurm_client()
    submitted: SubmittedJob = await client.submit(spec)
    logger.info(
        "Point sampling %s submitted → slurm=%s remote=%s", spec.name, submitted.slurm_job_id, submitted.remote_job_dir
    )
    return submitted


# ---------------------------------------------------------------------------
# the verdict
# ---------------------------------------------------------------------------


def _lines(items: Any) -> list[str]:
    return [str(x).rstrip()[:LINE_CHARS] for x in items if str(x).strip()] if isinstance(items, list) else []


def _count(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def summary_of(result: dict) -> PointSamplingSummary:
    """The summary of a `result.json` that says `ok`: counts, the points, and a headline that says how
    many have a series and how many the river network did not hold."""
    counts = result.get("counts") if isinstance(result.get("counts"), dict) else {}
    asked = _count(counts.get("asked"))
    ok = _count(counts.get("ok"))
    outside = _count(counts.get("outside"))
    points = [p for p in result.get("points") or [] if isinstance(p, dict)]
    if asked is None:
        asked = len(points)
    if ok is None:
        ok = sum(1 for p in points if p.get("status") == "ok")
    if outside is None:
        outside = sum(1 for p in points if p.get("status") == "outside")
    headline = f"Sampled {ok} of {asked} {'point' if asked == 1 else 'points'}."
    if outside:
        headline += f" {outside} {'was' if outside == 1 else 'were'} outside the river network."
    missing = asked - ok - outside
    if missing > 0:
        headline += f" {missing} had no data."
    seconds = result.get("seconds")
    return PointSamplingSummary.model_validate(
        {
            "headline": headline,
            "exit_code": 0,
            "counts": {"asked": asked, "ok": ok, "outside": outside},
            "points": points,
            "seconds": seconds if isinstance(seconds, (int, float)) and not isinstance(seconds, bool) else None,
        }
    )


def _toolkit_failure(outcome: dict, result: dict | None) -> PointSamplingSummary:
    """A job whose toolkit ran and stopped: its exit code, `problems` and last lines say why."""
    code = outcome.get("exit_code")
    code = code if isinstance(code, int) and not isinstance(code, bool) else None
    problems = _lines((result or {}).get("problems"))
    tail = _lines((result or {}).get("tail"))
    if code == 2:
        headline = "The request was refused, so nothing was sampled."
        if problems:
            headline = f"{headline} {problems[0]}"
    elif code == 3:
        headline = "This run's output is not on Anvil, so nothing was sampled."
    elif code == 0:  # the toolkit said it was done and its result says it was not
        headline = "The sampling stopped with an error." + (f" {problems[0]}" if problems else "")
    else:
        headline = f"The sampling stopped with an error (exit code {code})." if code is not None else (
            "The sampling stopped with an error."
        )
    lines = (problems + [t for t in tail if t not in problems])[-RESULT_LINES:]
    return PointSamplingSummary(headline=headline, lines=lines, exit_code=code)


_CAUSES = {
    "timeout": "The point sampling ran past its {walltime} and Anvil stopped it. Try fewer points or a shorter period.",
    "out_of_memory": "The point sampling ran out of memory and Anvil stopped it. Try fewer points or a shorter period.",
    "node_failure": "Anvil lost this job. That is not a problem with your request. Try again.",
    "lost": "Anvil has no record of this job and it left no result. Try again.",
}


def classify(
    *,
    slurm_state: str | None,
    cancel_requested: bool,
    outcome: dict | None,
    result: dict | None,
    stderr_tail: str,
    missing: bool,
    slurm_exit_code: str | None = None,
    cores: int | None = None,
) -> tuple[str, PointSamplingSummary]:
    """`(state, summary)` for a sampling whose job is over (or that SLURM has forgotten): `done`,
    `failed` or `cancelled`. See the module docstring for what `done` needs."""
    record = outcome if isinstance(outcome, dict) else None
    result = result if isinstance(result, dict) else None
    head = job_verdict.slurm_state_head(slurm_state)
    ended_clean = missing or head == "COMPLETED"
    if record is not None and record.get("ok") is True and ended_clean and result is not None and result.get("ok") is True:
        return "done", summary_of(result)

    # The cause SLURM gives (a cancel, a timeout, a kill) is read from its state alone: the job's own
    # record is the toolkit's exit, which says nothing of those.
    verdict = job_verdict.classify(
        slurm_state=slurm_state,
        cancel_requested=cancel_requested,
        outcome=None,
        stderr_tail=stderr_tail,
        missing=missing,
        slurm_exit_code=slurm_exit_code,
        walltime_seconds=job_walltime_seconds(),
        cores=cores,
    )
    failure = verdict.failure
    if verdict.status == "CANCELLED":
        return "cancelled", PointSamplingSummary(headline=CANCELLED_HEADLINE)
    excerpt = _lines((failure.excerpt or "").splitlines()) if failure else []
    if failure is not None and failure.cause in _CAUSES and not (failure.cause == "lost" and record is not None):
        return "failed", PointSamplingSummary(
            headline=_CAUSES[failure.cause].format(walltime=_walltime_words()), lines=excerpt[-RESULT_LINES:]
        )
    if record is not None:
        summary = _toolkit_failure(record, result)
        if not summary.lines:
            summary.lines = excerpt[-RESULT_LINES:]
        if record.get("ok") is True and result is None:
            summary.headline = "The sampling finished but left no result to read."
        return "failed", summary
    return "failed", PointSamplingSummary(
        headline="The point sampling ended without reporting a result. Its logs may show why.",
        lines=excerpt[-RESULT_LINES:],
    )


def job_walltime_seconds() -> int:
    return job_script.parse_slurm_time(settings.POINT_SAMPLING_WALLTIME)


def _walltime_words() -> str:
    seconds = job_walltime_seconds()
    if seconds % 3600 == 0:
        hours = seconds // 3600
        return f"{hours} {'hour' if hours == 1 else 'hours'}"
    minutes = max(seconds // 60, 1)
    return f"{minutes} {'minute' if minutes == 1 else 'minutes'}"


# ---------------------------------------------------------------------------
# writes
# ---------------------------------------------------------------------------


async def write(record: dict, fields: dict[str, Any], *, only_if: dict[str, Any] | None = None) -> bool:
    """Write `fields` while the record is still the attempt it was read with: `sampling`, the same
    `attempts`. Returns whether the write happened."""
    result = await collection().update_one(
        {"_id": record["_id"], "state": "sampling", "attempts": record["attempts"], **(only_if or {})},
        {"$set": fields},
    )
    return result.matched_count == 1


async def _finish(
    record: dict, state: str, summary: PointSamplingSummary, *, actor: str, only_if: dict[str, Any] | None = None
) -> bool:
    written = await write(
        record,
        {"state": state, "finished_at": datetime.now(timezone.utc), "result": summary.model_dump()},
        only_if=only_if,
    )
    if written:
        await log_event(
            "job_point_sampling_finished",
            actor_id=actor,
            target_id=record["job_id"],
            category=AuditCategory.JOB,
            detail={
                "sampling_id": record["_id"],
                "sim_id": record["sim_id"],
                "state": state,
                "exit_code": summary.exit_code,
                "slurm_job_id": record.get("slurm_job_id"),
                "user_id": record.get("user_id"),
            },
        )
    return written


def view_of(record: dict) -> dict:
    """`record` as the log readers (`slurm.read_log`, `slurm.log_path`) want a job: the sampling's
    slurmly directory and its stdout and stderr paths. `_id` is the sampling's, so two samplings never
    share a cached read."""
    return {
        "_id": record["_id"],
        "status": "RUNNING" if record["state"] == "sampling" else "COMPLETED",
        "sim_id": record["sim_id"],
        "remote_job_dir": record.get("remote_job_dir"),
        "stdout_path": record.get("stdout_path"),
        "stderr_path": record.get("stderr_path"),
        "work_dir": None,
        "wbm_log_path": None,
        "outcome": None,
        "previous_jobs": [],
    }


async def _conclude(record: dict, *, slurm_state: str | None, info: Any, missing: bool) -> bool:
    """Reach the verdict on a sampling whose job is over (or that SLURM forgot): read `outcome.json`,
    the toolkit's `result.json` and the end of stderr over SSH; if any cannot be read nothing is
    written and the next tick tries again. A job SLURM has forgotten that left no record is not judged
    until it has been gone `JOB_LOST_AFTER_SECONDS`, as a run is not."""
    view = view_of(record)
    try:
        outcome = await slurm.read_outcome(record["remote_job_dir"]) if record.get("remote_job_dir") else None
        result = None
        if outcome is not None:
            result = await slurm.read_outcome(record["folder"], "result.json")
        stderr_tail = await slurm._stderr_tail(view)
    except Exception as exc:
        logger.warning("Point sampling %s: could not read its result yet: %s", record["_id"], exc)
        return False
    if missing and outcome is None:
        submitted = slurm._as_utc(record.get("submitted_at"))
        lost_after = timedelta(seconds=settings.JOB_LOST_AFTER_SECONDS + slurm._SUBMIT_GRACE_SECONDS)
        if submitted is not None and datetime.now(timezone.utc) - submitted < lost_after:
            return False

    fresh = await collection().find_one({"_id": record["_id"]})
    if fresh is None or fresh.get("attempts") != record["attempts"] or fresh.get("state") != "sampling":
        return False  # deleted or settled while the result was being read
    state, summary = classify(
        slurm_state=slurm_state,
        cancel_requested=bool(fresh.get("cancel_requested")),
        outcome=outcome,
        result=result,
        stderr_tail=stderr_tail,
        missing=missing,
        slurm_exit_code=info.exit_code if info else None,
        cores=record.get("cores"),
    )
    if state == "failed":
        logger.warning("Point sampling %s failed: %s", record["_id"], summary.headline)
    return await _finish(fresh, state, summary, actor=SYSTEM_ACTOR)


async def _settle(record: dict, info: Any, *, absent_confirmed: bool) -> None:
    if info is None:
        if absent_confirmed:  # an unchecked absence is a lookup that may have failed
            await _conclude(record, slurm_state=None, info=None, missing=True)
        return
    if info.lifecycle in slurm._ENDED_LIFECYCLES:
        await _conclude(
            record, slurm_state=info.raw_state or slurm._LIFECYCLE_STATE[info.lifecycle], info=info, missing=False
        )


async def sync_point_samplings() -> None:
    """One sweep of the samplings: look up every job that has a SLURM id and is still `sampling`, in one
    batched call, and settle each. A lookup that fails skips the tick, and a job SLURM did not report is
    only absent once a second `sacct` shows it (`slurm._resolve_absent`)."""
    records = [
        doc async for doc in collection().find({"state": "sampling", "slurm_job_id": {"$ne": None}})
    ]
    if not records:
        return
    ids = [str(doc["slurm_job_id"]) for doc in records]
    try:
        found = await job_live.slurm_info(ids, refresh=True)
    except Exception as exc:
        logger.warning("Point sampling sweep: batched lookup of %d jobs failed, skipping this tick: %s", len(ids), exc)
        return
    confirmed = await slurm._resolve_absent(found, ids)
    for record, slurm_id in zip(records, ids):
        try:
            await _settle(record, found.get(slurm_id), absent_confirmed=slurm_id in confirmed)
        except Exception as exc:
            logger.warning("Point sampling sweep: %s failed: %s", record["_id"], exc)


async def reconcile_interrupted_point_samplings() -> None:
    """End a sampling the gateway lost track of. The route claims it (`sampling`) and only then runs
    sbatch; the SLURM id is recorded after. If the process dies in between, the record is `sampling` with
    no `slurm_job_id`, which the sweep cannot look up. One that has been so for
    `JOB_SUBMIT_INTERRUPTED_AFTER_SECONDS` is scancelled by its name (a job sbatch did start must not run
    on unseen) and becomes `failed`."""
    due_before = datetime.now(timezone.utc) - timedelta(seconds=settings.JOB_SUBMIT_INTERRUPTED_AFTER_SECONDS)
    stuck = [doc async for doc in collection().find({"state": "sampling", "slurm_job_id": None})]
    for record in stuck:
        submitted = slurm._as_utc(record.get("submitted_at") or record.get("created_at"))
        if submitted is not None and submitted > due_before:
            continue  # a submit that may still be running
        try:
            if not await slurm.scancel_by_name(job_name(record["_id"])):
                continue  # Anvil could not be asked: try again next tick
            moved = await _finish(
                record,
                "failed",
                PointSamplingSummary(
                    headline="The point sampling was interrupted before the gateway learned what Anvil "
                    "answered, so anything it started was cancelled. Start it again."
                ),
                actor=SYSTEM_ACTOR,
                only_if={"slurm_job_id": None},
            )
            if moved:
                logger.warning("Point sampling %s was interrupted", record["_id"])
        except Exception as exc:
            logger.warning("Interrupted point sampling %s: %s", record["_id"], exc)


# ---------------------------------------------------------------------------
# what is left on Anvil, and the run's end
# ---------------------------------------------------------------------------


def _doc_for_job_dir(record: dict) -> dict:
    """A document `slurm.remove_job_files` can read naming only slurmly's directory of the sampling (its
    folder in the work directory goes with the run's, or by `remove_folder`)."""
    return {
        "_id": record["_id"],
        "sim_id": None,
        "remote_job_dir": record.get("remote_job_dir"),
        "work_dir": None,
        "previous_jobs": [],
    }


async def remove_folder(record: dict) -> bool:
    """Remove the sampling's folder from the run's work directory. The path is the one the ids give
    (`folder_of`) and must equal the record's; a work directory or folder that is a symbolic link is
    refused, as `slurm.remove_job_files` refuses one. Raises `slurm.RefusedPath`, `slurm.CleanupFailed`,
    or what the transport raises. Whether the command ran."""
    folder = folder_of(record["sim_id"], record["_id"])
    if record.get("folder") != folder:
        raise slurm.RefusedPath(f"{record.get('folder')!r} is not this sampling's folder")
    work = shlex.quote(work_dir_of(record["sim_id"]))
    quoted = shlex.quote(folder)
    result = await slurm.run_remote(
        f"[ -L {work} ] && exit 3; [ -L {quoted} ] && exit 3; rm -rf -- {quoted}",
        operation="delete_point_sampling_folder",
        retry_safe=True,
    )
    if result.exit_status == 3:
        raise slurm.RefusedPath(f"{folder} or the run's directory is a symbolic link")
    if result.exit_status != 0:
        raise slurm.CleanupFailed(f"{folder}: exit {result.exit_status}: {result.stderr.strip()[:200]}")
    return True


async def remove_job_dir(record: dict) -> list[str]:
    """Remove slurmly's directory of a finished sampling (its logs and `outcome.json`). Raises what
    `slurm.remove_job_files` raises; nothing is removed if the path is refused."""
    if not record.get("remote_job_dir"):
        return []
    return await slurm.remove_job_files(_doc_for_job_dir(record))


async def cancel_going(record: dict) -> None:
    """Stop a sampling that is still `sampling`: by its SLURM id, or by its name when the id was never
    recorded. Raises when Anvil cannot be asked, because the record is the only place the job is named."""
    if record.get("state") != "sampling":
        return
    if record.get("slurm_job_id"):
        await slurm.cancel_job(record["slurm_job_id"])
    elif not await slurm.scancel_by_name(job_name(record["_id"])):
        raise RuntimeError("scancel did not run")


class DiscardFailed(Exception):
    """A sampling of a run could not be ended on Anvil (its job cancelled, its directory removed), so
    the run's records stay. `message` is for the person."""


async def discard_for_run(job_id: str, *, files_present: bool = True) -> int:
    """Before a run's files are removed (its delete, the retention sweep), end every sampling of it:
    cancel the ones still going (so none writes into a directory being removed), remove slurmly's
    directory of each, and delete the records. The samplings' folders are inside the work directory, which
    the caller removes (`files_present`: with False they are not there to remove). Returns how many
    records went. If any job cannot be cancelled or any directory removed, `DiscardFailed` and the
    records of that run that were not yet ended stay."""
    records = [doc async for doc in collection().find({"job_id": job_id})]
    gone = 0
    for record in records:
        try:
            await cancel_going(record)
            await remove_job_dir(record)
        except Exception as exc:
            logger.error("Point sampling %s of job %s: could not end it on Anvil: %s", record["_id"], job_id, exc)
            raise DiscardFailed(
                "A point sampling of this run may still be on Anvil, and Anvil could not be asked to end it. "
                "Try again in a few minutes."
            ) from exc
        await collection().delete_one({"_id": record["_id"]})
        gone += 1
    return gone


# ---------------------------------------------------------------------------
# reading the result
# ---------------------------------------------------------------------------


class ResultTooLarge(Exception):
    """A file is over `POINT_SAMPLING_RESULT_MAX_BYTES` (`size`)."""

    def __init__(self, size: int) -> None:
        super().__init__(f"{size} bytes")
        self.size = size


class ResultUnavailable(Exception):
    """Anvil could not be reached, or the file is not there. `missing` tells which."""

    def __init__(self, message: str, *, missing: bool = False) -> None:
        super().__init__(message)
        self.missing = missing


async def stat_file(path: str) -> int:
    """The size of a regular file on Anvil (a link is not one). Raises `ResultUnavailable`."""
    try:
        async with anvil_files.sftp_session() as sftp:
            attrs = await sftp.lstat(path)
    except asyncssh.SFTPNoSuchFile as exc:
        raise ResultUnavailable("not there", missing=True) from exc
    except (slurm.AnvilNotConfigured, SlurmlyError, OSError, asyncssh.Error) as exc:
        raise ResultUnavailable(str(exc)) from exc
    if not stat.S_ISREG(attrs.permissions or 0):
        raise ResultUnavailable("not a regular file", missing=True)
    return int(attrs.size or 0)


async def read_file(path: str, cap: int | None = None) -> bytes:
    """A file of a sampling's folder over SFTP, at most `cap` bytes (`POINT_SAMPLING_RESULT_MAX_BYTES`):
    `ResultTooLarge` for a larger one, read nowhere near whole. Raises `ResultUnavailable`."""
    limit = settings.POINT_SAMPLING_RESULT_MAX_BYTES if cap is None else cap
    size = await stat_file(path)
    if size > limit:
        raise ResultTooLarge(size)
    chunks: list[bytes] = []
    got = 0
    try:
        async for data in anvil_files.stream_file(path):
            got += len(data)
            if got > limit:
                raise ResultTooLarge(got)
            chunks.append(data)
    except asyncssh.SFTPNoSuchFile as exc:
        raise ResultUnavailable("not there", missing=True) from exc
    except (slurm.AnvilNotConfigured, SlurmlyError, OSError, asyncssh.Error, asyncio.TimeoutError) as exc:
        raise ResultUnavailable(str(exc)) from exc
    return b"".join(chunks)


def parse_series(text: str) -> tuple[list[str], dict[str, list[float | None]]]:
    """`(dates, series)` from the toolkit's `series.csv`: comma separated, `date,<id>,<id>...`, values as
    text, empty where there is nothing. An empty, non-numeric or non-finite value is `None`. Raises
    `ValueError` for a file with no header or a row of another width."""
    rows = list(csv.reader(io.StringIO(text)))
    rows = [row for row in rows if row]
    if not rows or not rows[0] or rows[0][0].strip().lower() != "date":
        raise ValueError("series.csv has no date column")
    ids = [name.strip() for name in rows[0][1:]]
    series: dict[str, list[float | None]] = {name: [] for name in ids}
    dates: list[str] = []
    for number, row in enumerate(rows[1:], start=2):
        if len(row) != len(ids) + 1:
            raise ValueError(f"series.csv line {number} has {len(row)} columns, the header {len(ids) + 1}")
        dates.append(row[0].strip())
        for name, cell in zip(ids, row[1:]):
            series[name].append(_value(cell))
    return dates, series


def _value(cell: str) -> float | None:
    cell = cell.strip()
    if not cell:
        return None
    try:
        number = float(cell)
    except ValueError:
        return None
    return number if math.isfinite(number) else None
