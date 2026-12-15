"""Point sampling of a finished run (ADR 0060), under `/jobs/{job_id}/point-sampling`.

A sampling is a short SLURM job that runs `openghm sample` on the run's output and writes a folder of
CSV and JSON beside it (`app.services.point_sampling`). The routes: `POST` (start), `GET` (the run's list,
newest first), `GET /{id}`, `POST /{id}/cancel`, `DELETE /{id}` (a finished one: record and folder),
`GET /{id}/logs?stream=stdout|stderr`, `GET /{id}/result` (the chart's data) and
`GET /{id}/download?file=series.csv|points.csv|result.json`.

Who: the run's owner and nobody else, whatever the verb; anyone else gets the 404 a missing id gets
(ADR 0024). Which run: one that is `COMPLETED` with its files on scratch. Errors are
`{"code", "message", ...}`: 404 `point_sampling_not_found`; 409 `not_finished`, `files_gone`, `code_unsupported` (the run's WBM code has no `wbm_site_data`),
`point_sampling_active` (a delete of one still going), `point_sampling_not_active`,
`point_sampling_starting`, `not_done` (a result or download before it ended well), `job_changed`;
429 `point_sampling_limit` (with `active`, `limit`) and `point_sampling_per_run_limit` (with `count`,
`limit`); 413 `result_too_large` (with `bytes`, `limit_bytes`); 404 `result_missing`; 502 `result_unreadable`;
503 `anvil_unreachable`, `anvil_not_configured`; and the submit's own (`sbatch_rejected`, 502).

This router is included after the jobs router; its paths all have a `/point-sampling` segment, which no
route of the jobs router has after an id, so order cannot make one shadow the other.
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, Query, status
from fastapi.responses import StreamingResponse
from slurmly.exceptions import SlurmlyError

from app.api.v1.jobs import (
    _ANVIL_LOG_UNREACHABLE,
    _ANVIL_NOT_CONFIGURED,
    _WORKSPACE,
    _error,
    _get_job_for,
    _scancel_attempt,
    _test_submit_failure,
)
from app.core.audit import AuditCategory, log_event
from app.core.authz import require_permission, require_submitter
from app.core.config import settings
from app.core.database import get_db
from app.core.roles import Permission, Role
from app.models.job import JobLogResponse
from app.models.point_sampling import (
    PointSamplingListResponse,
    PointSamplingRequest,
    PointSamplingResponse,
    PointSamplingResult,
    PointSamplingSupport,
    SampledPoint,
)
from app.models.user import TokenPayload
from app.services import anvil_files, job_script, point_sampling, run_storage, slurm
from app.services.tree_archive import content_disposition

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/jobs/{job_id}/point-sampling", tags=["point-sampling"], dependencies=_WORKSPACE)


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------


def _response(doc: dict) -> PointSamplingResponse:
    request = doc["request"]
    return PointSamplingResponse(
        id=doc["_id"],
        job_id=doc["job_id"],
        state=doc["state"],
        variable=request["variable"],
        start_date=request["start_date"],
        end_date=request["end_date"],
        snap_km=request["snap_km"],
        points=request["points"],
        slurm_job_id=doc.get("slurm_job_id"),
        cancel_requested=bool(doc.get("cancel_requested")),
        cores=doc["cores"],
        walltime=doc["walltime"],
        created_at=doc["created_at"],
        submitted_at=doc.get("submitted_at"),
        finished_at=doc.get("finished_at"),
        result=doc.get("result"),
    )


async def _finished_run(job_id: str, user: TokenPayload) -> dict:
    """The caller's own run, which must be `COMPLETED` with its files on scratch. 404 for another's,
    409 `not_finished` for any other state (a draft included), 409 `files_gone` when Anvil's purge or the
    retention sweep removed them."""
    doc = await _get_job_for(job_id, user, None)
    if doc.get("status") != "COMPLETED" or not job_script.is_valid_id(doc.get("sim_id")):
        raise _error(
            status.HTTP_409_CONFLICT,
            "not_finished",
            "Point sampling works on the output of a simulation that has finished. This one has not "
            "(or never ran).",
        )
    if doc.get("files") in run_storage.FILES_GONE:
        raise _error(
            status.HTTP_409_CONFLICT,
            "files_gone",
            "This simulation's output is no longer on Anvil, so it cannot be sampled.",
        )
    return doc


async def _sampling_of(job_id: str, sampling_id: str, user: TokenPayload) -> dict:
    """The sampling `sampling_id` of the caller's own run. A run the caller may not act on is the 404 a
    missing job gets (`_get_job_for`); a missing or another run's sampling is 404 here."""
    await _get_job_for(job_id, user, None)
    record = await get_db().point_samplings.find_one({"_id": sampling_id, "job_id": job_id})
    if record is None:
        raise _error(status.HTTP_404_NOT_FOUND, "point_sampling_not_found", "There is no such point sampling.")
    return record


def _unavailable(exc: point_sampling.ResultUnavailable) -> Exception:
    if exc.missing:
        return _error(
            status.HTTP_404_NOT_FOUND,
            "result_missing",
            "This sampling's file is not on Anvil (it was removed or never written).",
        )
    logger.warning("Point sampling file read failed: %s", exc)
    return _error(
        status.HTTP_503_SERVICE_UNAVAILABLE,
        "anvil_unreachable",
        "Anvil could not be reached. Try again in a few minutes.",
    )


# ---------------------------------------------------------------------------
# POST  —  start
# ---------------------------------------------------------------------------


@router.post("", response_model=PointSamplingResponse, status_code=status.HTTP_202_ACCEPTED)
async def start_point_sampling(
    job_id: str, request: PointSamplingRequest, user: TokenPayload = Depends(require_submitter)
):
    db = get_db()
    doc = await _finished_run(job_id, user)
    ok, reason = point_sampling.code_supports_point_sampling(await point_sampling.run_code_version(doc))
    if not ok:
        raise _error(status.HTTP_409_CONFLICT, "code_unsupported", reason)
    if await db.point_samplings.count_documents({"job_id": job_id}) >= settings.POINT_SAMPLING_MAX_PER_RUN:
        raise _error(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "point_sampling_per_run_limit",
            f"This simulation already has {settings.POINT_SAMPLING_MAX_PER_RUN} point samplings. "
            "Delete one to start another.",
            count=settings.POINT_SAMPLING_MAX_PER_RUN,
            limit=settings.POINT_SAMPLING_MAX_PER_RUN,
        )
    if user.role not in (Role.ADMIN, Role.STAFF):
        active = await db.point_samplings.count_documents({"user_id": user.sub, "state": "sampling"})
        if active >= settings.POINT_SAMPLING_MAX_ACTIVE_PER_USER:
            raise _error(
                status.HTTP_429_TOO_MANY_REQUESTS,
                "point_sampling_limit",
                f"You already have {active} point samplings going. Wait for one to finish.",
                active=active,
                limit=settings.POINT_SAMPLING_MAX_ACTIVE_PER_USER,
            )
    if not slurm.toolkit_configured():
        raise _error(status.HTTP_503_SERVICE_UNAVAILABLE, "anvil_not_configured", _ANVIL_NOT_CONFIGURED)

    now = datetime.now(timezone.utc)
    sim_id = doc["sim_id"]
    sampling_id = point_sampling.new_id(now)
    try:
        work_dir = point_sampling.work_dir_of(sim_id)
        folder = point_sampling.folder_of(sim_id, sampling_id)
        body = point_sampling.render_body(
            sim_id=sim_id,
            sampling_id=sampling_id,
            request=request,
            openghm_home=settings.ANVIL_OPENGHM_HOME,
            work_dir=work_dir,
        )
    except job_script.SubmitInputError as exc:
        raise _error(status.HTTP_422_UNPROCESSABLE_ENTITY, "invalid_parameters", str(exc))
    except slurm.RefusedPath as exc:
        raise _error(status.HTTP_409_CONFLICT, "not_finished", str(exc))

    record = {
        "_id": sampling_id,
        "job_id": job_id,
        "user_id": user.sub,
        "sim_id": sim_id,
        "state": "sampling",
        "attempts": 1,
        "request": {
            "variable": request.variable,
            "start_date": request.start_date.isoformat(),
            "end_date": request.end_date.isoformat(),
            "snap_km": request.snap_km,
            "points": [p.model_dump() for p in request.points],
        },
        "slurm_job_id": None,
        "remote_job_dir": None,
        "stdout_path": None,
        "stderr_path": None,
        "folder": folder,
        "cores": settings.POINT_SAMPLING_CORES,
        "walltime": settings.POINT_SAMPLING_WALLTIME,
        "cancel_requested": False,
        "created_at": now,
        "submitted_at": now,
        "finished_at": None,
        "result": None,
        "submitted_by": user.sub,
    }
    await db.point_samplings.insert_one(record)

    spec = point_sampling.build_spec(job_id=job_id, sampling_id=sampling_id, body=body)
    name = point_sampling.job_name(sampling_id)
    try:
        submitted = await point_sampling.submit(spec)
    except Exception as exc:
        http_status, code, message, maybe_sent = _test_submit_failure(exc)
        logger.error("Point sampling of job %s failed to submit (%s): %s", job_id, code, exc)
        if code == "sbatch_rejected":
            await slurm.remove_failed_submit_dirs(name)
        if maybe_sent and not await _scancel_attempt(name):
            # Anvil cannot be asked now: the record stays `sampling` without an id, and the sweep
            # (`reconcile_interrupted_point_samplings`) cancels it by name and ends it.
            raise _error(http_status, code, message)
        await db.point_samplings.delete_one({"_id": sampling_id, "slurm_job_id": None})
        raise _error(http_status, code, message)

    try:
        recorded = await db.point_samplings.update_one(
            {"_id": sampling_id, "state": "sampling", "attempts": 1},
            {
                "$set": {
                    "slurm_job_id": submitted.slurm_job_id,
                    "remote_job_dir": submitted.remote_job_dir,
                    "stdout_path": submitted.stdout_path,
                    "stderr_path": submitted.stderr_path,
                    "submitted_at": datetime.now(timezone.utc),
                }
            },
        )
    except Exception:
        logger.exception("Point sampling %s: sbatch took %s but its id was not recorded", sampling_id, submitted.slurm_job_id)
        await _scancel_attempt(name)
        raise
    if recorded.matched_count == 0:
        # The run was deleted in the moments between the claim and SLURM's answer.
        logger.warning("Point sampling %s left its record during submit; cancelling %s", sampling_id, submitted.slurm_job_id)
        await _scancel_attempt(name)
    await log_event(
        "job_point_sampling_started",
        actor_id=user.sub,
        actor_email=user.email,
        target_id=job_id,
        category=AuditCategory.JOB,
        detail={
            "sampling_id": sampling_id,
            "sim_id": sim_id,
            "variable": request.variable,
            "points": len(request.points),
            "slurm_job_id": submitted.slurm_job_id,
        },
    )
    stored = await db.point_samplings.find_one({"_id": sampling_id})
    if stored is None:
        raise _error(status.HTTP_404_NOT_FOUND, "point_sampling_not_found", "This simulation was deleted.")
    return _response(stored)


# ---------------------------------------------------------------------------
# GET  —  list and one
# ---------------------------------------------------------------------------


@router.get("", response_model=PointSamplingListResponse)
async def list_point_samplings(
    job_id: str, user: TokenPayload = Depends(require_permission(Permission.JOB_VIEW_OWN))
):
    doc = await _get_job_for(job_id, user, None)
    docs = await get_db().point_samplings.find({"job_id": job_id}).sort("created_at", -1).to_list(None)
    ok, reason = point_sampling.code_supports_point_sampling(await point_sampling.run_code_version(doc))
    return PointSamplingListResponse(
        items=[_response(d) for d in docs], total=len(docs), supported=PointSamplingSupport(ok=ok, reason=reason)
    )


@router.get("/{sampling_id}", response_model=PointSamplingResponse)
async def get_point_sampling(
    job_id: str, sampling_id: str, user: TokenPayload = Depends(require_permission(Permission.JOB_VIEW_OWN))
):
    return _response(await _sampling_of(job_id, sampling_id, user))


# ---------------------------------------------------------------------------
# cancel, delete
# ---------------------------------------------------------------------------


@router.post("/{sampling_id}/cancel", response_model=PointSamplingResponse)
async def cancel_point_sampling(
    job_id: str, sampling_id: str, user: TokenPayload = Depends(require_permission(Permission.JOB_CANCEL_OWN))
):
    db = get_db()
    record = await _sampling_of(job_id, sampling_id, user)
    if record["state"] != "sampling":
        raise _error(status.HTTP_409_CONFLICT, "point_sampling_not_active", "This point sampling is not going.")
    if not record.get("slurm_job_id"):
        raise _error(
            status.HTTP_409_CONFLICT,
            "point_sampling_starting",
            "The point sampling is still being sent to Anvil. Try again in a moment.",
        )
    marked = await db.point_samplings.update_one(
        {"_id": sampling_id, "state": "sampling", "attempts": record["attempts"]},
        {"$set": {"cancel_requested": True}},
    )
    if marked.matched_count == 0:
        raise _error(status.HTTP_409_CONFLICT, "job_changed", "The point sampling changed. Reload it and try again.")
    try:
        await slurm.cancel_job(record["slurm_job_id"])
    except Exception as exc:
        logger.warning("scancel of point sampling %s failed: %s", sampling_id, exc)
        await db.point_samplings.update_one(
            {"_id": sampling_id, "attempts": record["attempts"]}, {"$set": {"cancel_requested": False}}
        )
        raise _error(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "anvil_unreachable",
            "Anvil could not be reached, so the point sampling was not cancelled. Try again in a few minutes.",
        )
    await log_event(
        "job_point_sampling_cancelled",
        actor_id=user.sub,
        actor_email=user.email,
        target_id=job_id,
        category=AuditCategory.JOB,
        detail={"sampling_id": sampling_id, "slurm_job_id": record["slurm_job_id"]},
    )
    # The sweep reads SLURM's CANCELLED and writes the result; the answer is the record as it stands.
    return _response(await db.point_samplings.find_one({"_id": sampling_id}) or record)


@router.delete("/{sampling_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_point_sampling(
    job_id: str, sampling_id: str, user: TokenPayload = Depends(require_permission(Permission.JOB_DELETE_OWN))
):
    """A finished sampling: its folder in the run's output, slurmly's directory and the record. One still
    going is 409 `point_sampling_active`: cancel it first."""
    db = get_db()
    record = await _sampling_of(job_id, sampling_id, user)
    if record["state"] == "sampling":
        raise _error(
            status.HTTP_409_CONFLICT,
            "point_sampling_active",
            "This point sampling is still going. Cancel it before deleting it.",
        )
    try:
        await point_sampling.remove_folder(record)
        await point_sampling.remove_job_dir(record)
    except slurm.RefusedPath as exc:
        logger.error("Point sampling %s: refused to remove %s", sampling_id, exc)
        raise _error(
            status.HTTP_409_CONFLICT,
            "refused_path",
            "This point sampling's files are not where the gateway expects them, so it removed nothing. "
            "Ask an administrator.",
        )
    except slurm.CleanupFailed as exc:
        logger.error("Point sampling %s: could not remove its files: %s", sampling_id, exc)
        raise _error(
            status.HTTP_502_BAD_GATEWAY,
            "cleanup_failed",
            "Anvil could not remove this point sampling's files, so it was not deleted. Try again.",
        )
    except (slurm.AnvilNotConfigured, SlurmlyError, OSError) as exc:
        logger.error("Point sampling %s: Anvil unreachable while deleting: %s", sampling_id, exc)
        raise _error(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "anvil_unreachable",
            "Anvil could not be reached, so nothing was deleted. Try again in a few minutes.",
        )
    deleted = await db.point_samplings.delete_one({"_id": sampling_id, "state": {"$ne": "sampling"}})
    if deleted.deleted_count:
        await log_event(
            "job_point_sampling_deleted",
            actor_id=user.sub,
            actor_email=user.email,
            target_id=job_id,
            category=AuditCategory.JOB,
            detail={"sampling_id": sampling_id, "state": record["state"]},
        )


# ---------------------------------------------------------------------------
# logs, result, download
# ---------------------------------------------------------------------------


@router.get("/{sampling_id}/logs", response_model=JobLogResponse)
async def get_point_sampling_logs(
    job_id: str,
    sampling_id: str,
    stream: Literal["stdout", "stderr"],
    offset: int | None = Query(None, ge=0, le=2**53, description="Byte to start at; omitted: the end of the file"),
    limit: int = Query(settings.JOB_LOG_READ_DEFAULT_BYTES, ge=4, le=settings.JOB_LOG_READ_MAX_BYTES),
    user: TokenPayload = Depends(require_permission(Permission.JOB_VIEW_OWN)),
):
    """The sampling's stdout or stderr as the job writes it (live while it runs)."""
    record = await _sampling_of(job_id, sampling_id, user)
    try:
        chunk = await slurm.read_log(point_sampling.view_of(record), stream, offset, limit)
    except Exception as exc:
        logger.warning("Point sampling log read failed for %s (%s): %s", sampling_id, stream, exc)
        raise _error(status.HTTP_502_BAD_GATEWAY, "anvil_unreachable", _ANVIL_LOG_UNREACHABLE)
    return JobLogResponse(job_id=job_id, stream=stream, **chunk)


def _done(record: dict) -> None:
    if record["state"] != "done":
        raise _error(
            status.HTTP_409_CONFLICT,
            "not_done",
            "This point sampling has no result: it is still going or did not finish.",
        )


@router.get("/{sampling_id}/result", response_model=PointSamplingResult)
async def get_point_sampling_result(
    job_id: str, sampling_id: str, user: TokenPayload = Depends(require_permission(Permission.JOB_VIEW_OWN))
):
    """`series.csv` as dates and one array of numbers per point id (`null` where networkTools wrote
    nothing), with the points of the toolkit's `result.json` (the gateway stored them when it judged the
    job). A file over `POINT_SAMPLING_RESULT_MAX_BYTES` is 413: download it instead."""
    record = await _sampling_of(job_id, sampling_id, user)
    _done(record)
    try:
        path = point_sampling.file_of(record, "series.csv")
    except slurm.RefusedPath as exc:
        logger.error("Point sampling %s: %s", sampling_id, exc)
        raise _error(status.HTTP_409_CONFLICT, "refused_path", "This point sampling's files are not where the gateway expects them.")
    try:
        data = await point_sampling.read_file(path)
    except point_sampling.ResultTooLarge as exc:
        raise _error(
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            "result_too_large",
            "This result is too large to show. Download series.csv instead.",
            bytes=exc.size,
            limit_bytes=settings.POINT_SAMPLING_RESULT_MAX_BYTES,
        )
    except point_sampling.ResultUnavailable as exc:
        raise _unavailable(exc)
    try:
        dates, series = point_sampling.parse_series(data.decode("utf-8", errors="replace"))
    except ValueError as exc:
        logger.warning("Point sampling %s: series.csv is not readable: %s", sampling_id, exc)
        raise _error(status.HTTP_502_BAD_GATEWAY, "result_unreadable", f"The sampling's series.csv cannot be read: {exc}.")
    summary = record.get("result") or {}
    request = record["request"]
    return PointSamplingResult(
        id=sampling_id,
        variable=request["variable"],
        start_date=request["start_date"],
        end_date=request["end_date"],
        dates=dates,
        series=series,
        points=[SampledPoint.model_validate(p) for p in summary.get("points") or []],
    )


@router.get("/{sampling_id}/download")
async def download_point_sampling_file(
    job_id: str,
    sampling_id: str,
    file: Literal["series.csv", "points.csv", "result.json"] = Query(description="Which file of the sampling"),
    user: TokenPayload = Depends(require_permission(Permission.JOB_VIEW_OWN)),
):
    """One file of the sampling's folder as it is, streamed over SFTP with its size as
    `Content-Length`. Only the three the toolkit writes for the result."""
    record = await _sampling_of(job_id, sampling_id, user)
    _done(record)
    try:
        path = point_sampling.file_of(record, file)
    except slurm.RefusedPath as exc:
        logger.error("Point sampling %s: %s", sampling_id, exc)
        raise _error(status.HTTP_409_CONFLICT, "refused_path", "This point sampling's files are not where the gateway expects them.")
    try:
        size = await point_sampling.stat_file(path)
    except point_sampling.ResultUnavailable as exc:
        raise _unavailable(exc)
    return StreamingResponse(
        anvil_files.stream_file(path),
        media_type=point_sampling.DOWNLOADS[file],
        headers={
            "Content-Disposition": content_disposition(f"{record['sim_id']}_point-sampling_{sampling_id}_{file}"),
            "Content-Length": str(size),
            "Cache-Control": "private, no-store",
        },
    )
