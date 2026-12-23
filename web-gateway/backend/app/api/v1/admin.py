"""Admin-only cross-cutting views — audit log and site-wide metrics.

Kept separate from users.py (user CRUD) and jobs.py (job CRUD) since these
aren't really resources of their own; they're read surfaces over
app.core.audit's events collection and aggregate counts over jobs/users.
"""

import logging
import math
from datetime import date, datetime, time, timedelta, timezone
from typing import Literal
from zoneinfo import ZoneInfo

from pymongo.errors import OperationFailure
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse

from app.core.audit import AuditCategory, log_event
from app.core.authz import require_permission
from app.core.database import get_db
from app.core.roles import Permission
from app.models.admin import (
    EmailAttachmentInfo,
    EmailAttachmentUpload,
    EmailFailedAddress,
    EmailHistoryDetail,
    EmailHistoryItem,
    EmailHistoryListResponse,
    EmailQuotaWindow,
    EmailRecipientStatus,
    EmailPreviewRequest,
    EmailPreviewResponse,
    EmailSendRequest,
    EmailSendResponse,
    EmailSendersResponse,
    EmailUsageResponse,
    ScratchStatusResponse,
    SpoolCacheClearRequest,
    SpoolCacheClearResponse,
    StatusBreakdownResponse,
    StatusCount,
    SystemInfoResponse,
    TimeSeriesPoint,
    TimeSeriesResponse,
    UserLabel,
    UserLabelsResponse,
)
from app.models.user import AuditLogEntry, AuditLogListResponse, TokenPayload
from app.services import anvil_scratch
from app.services import admin_mail
from app.services import email as email_service
from app.services import community_files, email_attachments, email_html
from app.core.config import settings
from app.services.email_templates import Email, admin_message_email, admin_message_email_html
from app.services.community_content import SITE_TIME_ZONE
from app.services.system_info import get_system_info

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/admin", tags=["admin"])

# Every possible JobStatus value, seeded at zero in the breakdown response so
# a chart's legend/colors stay stable across reloads and empty windows.
_ALL_JOB_STATUSES = [
    "PENDING", "SUBMITTED", "RUNNING", "COMPLETING", "COMPLETED", "FAILED", "CANCELLED",
]


@router.get("/audit-log", response_model=AuditLogListResponse)
async def list_audit_log(
    _user: TokenPayload = Depends(require_permission(Permission.USER_VIEW_ANY)),
    # Bounded: Mongo's skip is a 64-bit count, and a page past it was a 500.
    page: int = Query(1, ge=1, le=10**6),
    page_size: int = Query(50, ge=1, le=200),
    category: AuditCategory | None = Query(
        None, description="Filter by event category; omit for all"
    ),
    actor_id: str | None = Query(
        None, min_length=1, max_length=128,
        description="Only events this user (or `system`) did",
    ),
    date_from: date | None = Query(
        None, description="Only events on or after this day (site time zone, America/Indiana/Indianapolis)"
    ),
    date_to: date | None = Query(
        None, description="Only events on or before this day (site time zone, America/Indiana/Indianapolis)"
    ),
):
    db = get_db()
    query: dict = {}
    if actor_id is not None:
        # Served by the (actor_id, created_at) index created at startup.
        query["actor_id"] = actor_id
    if date_from is not None or date_to is not None:
        window: dict = {}
        if date_from is not None:
            window["$gte"] = datetime.combine(date_from, time.min, tzinfo=SITE_TIME_ZONE).astimezone(timezone.utc)
        if date_to is not None and date_to < date.max:
            # Up to the end of the day: strictly before the next midnight.
            # (9999-12-31 has no next day: it is simply no upper bound.)
            window["$lt"] = datetime.combine(
                date_to + timedelta(days=1), time.min, tzinfo=SITE_TIME_ZONE
            ).astimezone(timezone.utc)
        if window:
            query["created_at"] = window
    if category is not None:
        if category is AuditCategory.AUTH:
            # Events written before the category field existed are all auth
            # events (job auditing came later), so treat a missing field as
            # "auth" rather than hiding that history behind the filter.
            query["$or"] = [
                {"category": category.value},
                {"category": {"$exists": False}},
            ]
        else:
            query["category"] = category.value

    total_count = await db.audit_events.count_documents(query)
    total_pages = max(1, math.ceil(total_count / page_size))
    skip = (page - 1) * page_size

    cursor = (
        db.audit_events.find(query).sort("created_at", -1).skip(skip).limit(page_size)
    )
    items = [
        AuditLogEntry(
            id=str(doc["_id"]),
            action=doc["action"],
            category=doc.get("category", "auth"),
            actor_id=doc["actor_id"],
            actor_email=doc.get("actor_email"),
            target_id=doc.get("target_id"),
            detail=doc.get("detail"),
            created_at=doc["created_at"],
        )
        async for doc in cursor
    ]

    return AuditLogListResponse(
        items=items, total_count=total_count, page=page, total_pages=total_pages
    )


@router.get("/user-labels", response_model=UserLabelsResponse)
async def user_labels(
    _user: TokenPayload = Depends(require_permission(Permission.USER_VIEW_ANY)),
    ids: list[str] = Query(default=[], max_length=100, description="User ids to name"),
):
    """Name and email for a batch of ids, so a table that cites users by id
    (the job list's owners, the audit log's actors and targets) shows people
    with one query instead of one per row. An id that is not a user (a job id
    as an audit target, `system`) is left out of the answer. Same gate as the
    user list: staff already see every name and email there."""
    wanted = sorted(set(ids))
    if not wanted:
        return UserLabelsResponse(items=[])
    db = get_db()
    cursor = db.users.find({"_id": {"$in": wanted}}, {"name": 1, "email": 1})
    return UserLabelsResponse(
        items=[
            UserLabel(id=str(doc["_id"]), name=doc.get("name") or "", email=doc.get("email") or "")
            async for doc in cursor
        ]
    )


def _validate_tz(tz: str) -> ZoneInfo:
    try:
        return ZoneInfo(tz)
    except (KeyError, ValueError):
        # ZoneInfoNotFoundError subclasses KeyError; ValueError covers junk
        # strings that never resolve to a lookup at all.
        raise HTTPException(status_code=400, detail=f"Unknown timezone: {tz}")


async def _time_series(
    collection: str,
    metric: str,
    days: int,
    granularity: Literal["day", "week"],
    tz: str,
) -> TimeSeriesResponse:
    tzinfo = _validate_tz(tz)
    db = get_db()

    step = timedelta(days=1 if granularity == "day" else 7)
    now_local = datetime.now(tzinfo)
    bucket_now = now_local.replace(hour=0, minute=0, second=0, microsecond=0)
    if granularity == "week":
        # $dateTrunc's default startOfWeek is Sunday; Python's weekday() is
        # Monday=0 — align to the same Sunday-start convention here so the
        # buckets computed below line up with what Mongo groups into.
        bucket_now -= timedelta(days=(bucket_now.weekday() + 1) % 7)

    buckets = math.ceil(days / step.days)
    start_local = bucket_now - step * (buckets - 1)
    start_utc = start_local.astimezone(timezone.utc)
    end_utc = (bucket_now + step).astimezone(timezone.utc)

    pipeline = [
        {"$match": {"created_at": {"$gte": start_utc}}},
        {
            "$group": {
                "_id": {"$dateTrunc": {"date": "$created_at", "unit": granularity, "timezone": tz}},
                "count": {"$sum": 1},
            }
        },
    ]
    # The Motor client is tz_aware (app/core/database.py), so $dateTrunc's
    # bucket keys are aware UTC and match the bucket starts computed below.
    try:
        counts = {row["_id"]: row["count"] async for row in db[collection].aggregate(pipeline)}
    except OperationFailure:
        # Python's zoneinfo knows names (system aliases such as `localtime`,
        # `posixrules`) that Mongo's own zone database refuses.
        raise HTTPException(status_code=400, detail=f"Unknown timezone: {tz}")

    points = []
    for i in range(buckets):
        bucket_start_utc = (start_local + step * i).astimezone(timezone.utc)
        points.append(TimeSeriesPoint(bucket=bucket_start_utc, count=counts.get(bucket_start_utc, 0)))

    return TimeSeriesResponse(
        metric=metric,
        granularity=granularity,
        timezone=tz,
        start=start_utc,
        end=end_utc,
        total=sum(p.count for p in points),
        points=points,
    )


@router.get("/metrics/jobs", response_model=TimeSeriesResponse)
async def jobs_time_series(
    _user: TokenPayload = Depends(require_permission(Permission.JOB_VIEW_ANY)),
    days: int = Query(30, ge=1, le=365),
    granularity: Literal["day", "week"] = Query("day"),
    tz: str = Query("UTC", max_length=64, description="IANA zone for bucket boundaries"),
):
    """Jobs submitted per bucket, site-wide. Same permission as the
    site-wide job list/stats (`user_id=*` on GET /jobs) — an aggregate
    count carries nothing about any individual job or user."""
    return await _time_series("jobs", "jobs", days, granularity, tz)


@router.get("/metrics/registrations", response_model=TimeSeriesResponse)
async def registrations_time_series(
    _user: TokenPayload = Depends(require_permission(Permission.USER_VIEW_ANY)),
    days: int = Query(30, ge=1, le=365),
    granularity: Literal["day", "week"] = Query("day"),
    tz: str = Query("UTC", max_length=64, description="IANA zone for bucket boundaries"),
):
    """New accounts per bucket, site-wide."""
    return await _time_series("users", "registrations", days, granularity, tz)


@router.get("/metrics/job-status", response_model=StatusBreakdownResponse)
async def job_status_breakdown(
    _user: TokenPayload = Depends(require_permission(Permission.JOB_VIEW_ANY)),
    days: int | None = Query(None, ge=1, le=365, description="Omit for all-time"),
):
    """Current distribution of job statuses, site-wide. Doesn't change
    GET /jobs/stats — that endpoint's counts are consumed by the snapshot draft
    list's tabs and the admin cards; this keeps the full per-status grouping
    that endpoint already computes internally and then discards."""
    db = get_db()
    since = None
    match_stage: dict = {}
    if days is not None:
        since = datetime.now(timezone.utc) - timedelta(days=days)
        match_stage = {"created_at": {"$gte": since}}

    pipeline = [
        *([{"$match": match_stage}] if match_stage else []),
        {"$group": {"_id": "$status", "count": {"$sum": 1}}},
    ]
    counts = {row["_id"]: row["count"] async for row in db.jobs.aggregate(pipeline)}

    # Seed every known status at zero first, then overlay real counts —
    # keeps a chart's legend/colors stable across reloads. Any status found
    # in the data but not in _ALL_JOB_STATUSES (an unmapped Slurm state) is
    # appended rather than dropped, since that's exactly the kind of thing
    # an operator wants surfaced, not hidden.
    ordered = {status: counts.pop(status, 0) for status in _ALL_JOB_STATUSES}
    ordered.update(counts)

    items = [StatusCount(status=status, count=count) for status, count in ordered.items()]
    return StatusBreakdownResponse(items=items, total=sum(item.count for item in items), since=since)


@router.get("/system", response_model=SystemInfoResponse)
async def system_info(
    request: Request,
    _user: TokenPayload = Depends(require_permission(Permission.SYSTEM_VIEW)),
):
    """Admin-only (not staff — see Permission.SYSTEM_VIEW). Read-only: no
    config editing, no cache flush (that is POST /admin/anvil/spool-cache/clear,
    which needs SYSTEM_MANAGE), no job re-queue. GET /health stays the
    unauthenticated k8s-probe endpoint; this is deliberately a separate,
    gated surface with more detail than a probe should ever expose."""
    return await get_system_info(request.app.state.started_at)


def _anvil_error(exc: anvil_scratch.AnvilScratchError) -> HTTPException:
    """`detail` is `{"code", "message"}`, the shape jobs.py and app.core.authz
    refuse with."""
    return HTTPException(
        status_code=exc.http_status, detail={"code": exc.code, "message": exc.message}
    )


@router.get("/anvil/scratch", response_model=ScratchStatusResponse)
async def get_anvil_scratch(
    _user: TokenPayload = Depends(require_permission(Permission.SYSTEM_VIEW)),
):
    """Anvil's scratch quota (files and bytes) and what the spool cache holds,
    asked of the toolkit (`openghm spool status`) on Anvil at each call: not
    cached, nothing is deleted. 503 `anvil_not_configured` / `anvil_unreachable`,
    502 `spool_status_failed` (the toolkit failed or answered something else)."""
    try:
        return await anvil_scratch.scratch_status()
    except anvil_scratch.AnvilScratchError as exc:
        raise _anvil_error(exc)


@router.post("/anvil/spool-cache/clear", response_model=SpoolCacheClearResponse)
async def clear_spool_cache(
    body: SpoolCacheClearRequest = SpoolCacheClearRequest(),
    user: TokenPayload = Depends(require_permission(Permission.SYSTEM_MANAGE)),
):
    """Delete every unit of the spool cache that no active simulation holds
    (`openghm spool prune --all`), whatever the quota says. Leased units are
    kept and counted in `skipped_leased`; the cache refills from S3 on the next
    run that needs it. `dry_run` reports what would go and deletes nothing, and
    writes no audit event. Same errors as GET /admin/anvil/scratch, with 502
    `spool_clear_failed`."""
    try:
        result = await anvil_scratch.clear_spool_cache(dry_run=body.dry_run)
    except anvil_scratch.AnvilScratchError as exc:
        raise _anvil_error(exc)
    if not body.dry_run:
        await log_event(
            "spool_cache_cleared",
            actor_id=user.sub,
            actor_email=user.email,
            detail={
                "deleted_units": result.deleted_units,
                "deleted_files": result.deleted_files,
                "deleted_bytes": result.deleted_bytes,
                "skipped_leased": result.skipped_leased,
            },
            category=AuditCategory.SYSTEM,
        )
    return result


# ---- email (Resend) ----------------------------------------------------------


def _email_error(exc: email_service.EmailError) -> HTTPException:
    """`detail` is `{"code", "message"}`, like the Anvil routes. No key is a 503
    (this deployment cannot send); anything Resend refused is a 502."""
    status = 503 if exc.code == "email_not_configured" else 502
    return HTTPException(status_code=status, detail={"code": exc.code, "message": exc.message})


def _quota_window(window: email_service.QuotaWindow) -> EmailQuotaWindow:
    return EmailQuotaWindow(
        used=window.used,
        limit=window.limit,
        remaining=None if window.limit is None else max(window.limit - window.used, 0),
        sent=window.sent,
        received=window.received,
        resets_at=window.resets_at,
    )


@router.get("/email/usage", response_model=EmailUsageResponse)
async def email_usage(
    _user: TokenPayload = Depends(require_permission(Permission.EMAIL_MANAGE)),
):
    """How much of Resend's daily and monthly email quota is used, read from
    Resend at each call (`GET /usage`): not cached, nothing is sent. 503
    `email_not_configured` without a key; 502 `email_usage_failed` when Resend
    refuses (a sending-only key is not allowed to read usage)."""
    try:
        usage = await email_service.get_usage()
    except email_service.EmailError as exc:
        raise _email_error(exc)
    return EmailUsageResponse(
        daily=_quota_window(usage.daily),
        monthly=_quota_window(usage.monthly),
        checked_at=datetime.now(timezone.utc),
    )


def _refusal(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message})


def _compose(
    subject: str, html: str | None, text: str | None, layout: str
) -> tuple[Email, str, str | None, list[str]]:
    """The email as it will be built: (message, the text kept in the history, the
    sanitized html kept for a rich message, ids of the images it shows). 422
    `message_empty` when the rich message has nothing left after sanitizing."""
    if html is not None and html.strip():
        clean = email_html.sanitize(html)
        if clean.is_empty:
            raise _refusal(422, "message_empty", "The message has no text or image.")
        message = admin_message_email_html(subject, clean.html, clean.text, layout)
        return message, clean.text, clean.html, clean.image_ids
    stored = text or ""
    return admin_message_email(subject, stored, layout), stored, None, []


async def _resolve_files(ids: list[str], inline_ids: list[str], user_id: str) -> list[dict]:
    """The stored files a message would carry: the ones listed plus the images
    its text shows, each once. 422 `attachment_not_found` / `attachments_too_large`."""
    try:
        return await email_attachments.resolve_for_send(
            list(dict.fromkeys([*ids, *inline_ids])), user_id
        )
    except email_attachments.AttachmentError as exc:
        raise _refusal(
            422 if exc.status == 404 else exc.status,
            "attachment_not_found" if exc.status == 404 else exc.code,
            exc.message,
        ) from exc


@router.post("/email/preview", response_model=EmailPreviewResponse)
async def email_preview(
    body: EmailPreviewRequest,
    user: TokenPayload = Depends(require_permission(Permission.EMAIL_MANAGE)),
):
    """The message as `POST /admin/email/send` would build it, in the layout
    asked for, without sending anything or using any quota. Nothing is stored. A
    blank subject shows as "(no subject)"; 422 `message_empty` when there is no
    text or image. `attachments` are checked as the send checks them (422
    `attachment_not_found`, `attachments_too_large`) and come back described, the
    images the text shows marked `inline`."""
    if not ((body.html or "").strip() or (body.body or "").strip()):
        raise _refusal(422, "message_empty", "The message has no text or image.")
    subject = body.subject.strip() or "(no subject)"
    message, _stored, _html, inline_ids = _compose(subject, body.html, body.body, body.layout)
    files = await _resolve_files(body.attachments, inline_ids, user.sub)
    return EmailPreviewResponse(
        subject=message.subject,
        html=message.html,
        text=message.text,
        layout=body.layout,
        attachments=[
            EmailAttachmentInfo(**email_attachments.describe(doc), inline=doc["_id"] in inline_ids)
            for doc in files
        ],
    )


@router.post("/email/send", response_model=EmailSendResponse)
async def send_email(
    body: EmailSendRequest,
    user: TokenPayload = Depends(require_permission(Permission.EMAIL_MANAGE)),
):
    """Send a message to each address in `to`, as separate emails, in the
    the layout asked for (`layout`: the gateway's `branded` one by default, or
    `plain`, the text alone). Each address uses one of the quota, so a list longer than
    what is left today or this month is refused whole, 409
    `daily_quota_exceeded` / `monthly_quota_exceeded`, with nothing sent. If the
    quota cannot be read (Resend refuses `/usage`), the send goes ahead and
    Resend enforces its own limit. Same errors as GET /admin/email/usage, with
    502 `email_send_failed`. `sender` is one of `EMAIL_SENDERS` (422 `sender_not_allowed`), the first
    when left out. Written to the audit log (system) and to the history
    (`admin_emails`) once sent.

    The message is `html` (the rich editor's output, sanitized here: 422
    `message_empty` when nothing is left) or plain `body`. `attachments` are
    uploaded file ids (422 `attachment_not_found`, `attachments_too_large`); an
    image the html shows is sent inline whether or not it is listed. With files
    Resend's batch endpoint cannot be used, so the message goes one address at a
    time and may end half done: the addresses it did not reach are in `failed`
    (the response is still 200 if any went out; 502 if none did)."""
    senders = [address.lower() for address in settings.EMAIL_SENDERS]
    sender = str(body.sender).strip().lower() if body.sender else senders[0]
    if sender not in senders:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "sender_not_allowed",
                "message": f"{sender} is not one of the addresses a message may be sent from.",
            },
        )

    # One copy per address, however it was typed.
    recipients = list(dict.fromkeys(str(address).strip().lower() for address in body.to))

    # What is said, before anything is asked of Resend.
    message, stored_body, stored_html, inline_ids = _compose(
        body.subject, body.html, body.body, body.layout
    )

    files = await _resolve_files(body.attachments, inline_ids, user.sub)
    try:
        attachments = [
            email_service.Attachment(
                filename=doc["filename"],
                content_type=doc["content_type"],
                data=await email_attachments.read_bytes(doc["_id"]),
                content_id=doc["_id"] if doc["_id"] in inline_ids else None,
            )
            for doc in files
        ]
    except email_attachments.AttachmentError as exc:
        raise _refusal(
            422 if exc.status == 404 else exc.status,
            "attachment_not_found" if exc.status == 404 else exc.code,
            exc.message,
        ) from exc

    try:
        usage = await email_service.get_usage()
    except email_service.EmailError as exc:
        if exc.code == "email_not_configured":
            raise _email_error(exc)
        logger.warning("Email quota unreadable before a send (%s); sending anyway.", exc.message)
    else:
        for name, window in (("daily", usage.daily), ("monthly", usage.monthly)):
            if window.limit is not None and window.limit - window.used < len(recipients):
                left = max(window.limit - window.used, 0)
                raise HTTPException(
                    status_code=409,
                    detail={
                        "code": f"{name}_quota_exceeded",
                        "message": f"This would send {len(recipients)} emails, and {left} "
                        f"of the {name} quota of {window.limit} is left "
                        f"(it resets {window.resets_at}).",
                    },
                )

    failed: list[tuple[str, str]] = []
    try:
        if attachments:
            outcome = await email_service.send_with_attachments(recipients, message, sender, attachments)
            delivered = [address for address, _ in outcome.sent]
            ids = [resend_id for _, resend_id in outcome.sent]
            failed = outcome.failed
        else:
            ids = await email_service.send_to_each(recipients, message, sender)
            delivered = recipients
    except email_service.EmailError as exc:
        raise _email_error(exc)

    detail: dict = {"subject": body.subject, "sender": sender, "recipients": delivered, "ids": ids}
    if files:
        detail["attachments"] = [doc["filename"] for doc in files]
    if failed:
        detail["failed"] = [address for address, _ in failed]
    await log_event(
        "email_sent",
        actor_id=user.sub,
        actor_email=user.email,
        detail=detail,
        category=AuditCategory.SYSTEM,
    )
    history_id = await admin_mail.record_sent(
        sender=sender,
        subject=body.subject,
        body=stored_body,
        actor_id=user.sub,
        actor_email=user.email,
        recipients=delivered,
        ids=ids,
        html=stored_html,
        layout=body.layout,
        attachments=[
            {**email_attachments.describe(doc), "inline": doc["_id"] in inline_ids} for doc in files
        ],
    )
    await email_attachments.mark_sent([doc["_id"] for doc in files], history_id)
    return EmailSendResponse(
        sent=len(ids),
        sender=sender,
        recipients=delivered,
        ids=ids,
        history_id=history_id,
        failed=[EmailFailedAddress(address=a, message=m) for a, m in failed],
    )


# ---- email attachments --------------------------------------------------------


def _attachment_refusal(exc: community_files.UploadRefused) -> HTTPException:
    return _refusal(exc.status, exc.code, exc.message)


@router.post(
    "/email/attachments",
    response_model=EmailAttachmentUpload,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "multipart/form-data": {
                    "schema": {
                        "type": "object",
                        "required": ["file"],
                        "properties": {"file": {"type": "string", "format": "binary"}},
                    }
                }
            },
        }
    },
)
async def upload_email_attachment(
    request: Request,
    user: TokenPayload = Depends(require_permission(Permission.EMAIL_MANAGE)),
):
    """Keep one file (multipart field `file`, at most 10 MiB) for a message
    being written: an image the editor shows, or a file to attach. 413
    `attachment_too_large`, 415 `attachment_type_not_allowed` (an extension
    Resend refuses), 422 `attachment_empty`. A file never sent is removed
    after a day. The type served back is the extension's own, whatever the
    browser said."""
    try:
        upload = await email_attachments.read_upload(request)
        try:
            return await email_attachments.store_upload(upload, user.sub)
        finally:
            await upload.close()
    except community_files.UploadRefused as exc:
        raise _attachment_refusal(exc) from exc


@router.get("/email/attachments/{attachment_id}")
async def download_email_attachment(
    attachment_id: str,
    _user: TokenPayload = Depends(require_permission(Permission.EMAIL_MANAGE)),
):
    """The bytes of a staged or sent file: PNG, JPEG, GIF and WebP are shown in
    place (the editor and the history show them), everything else is a
    download. 404 `not_found` for an id that is not a stored file."""
    doc = await email_attachments.get_meta(attachment_id)
    stored = await email_attachments.open_file(attachment_id) if doc else None
    if doc is None or stored is None:
        raise _refusal(404, "not_found", "No such file.")
    inline = email_attachments.is_inline_type(doc["content_type"])
    return StreamingResponse(
        community_files.stream_chunks(stored),
        media_type=doc["content_type"],
        headers={
            "Content-Length": str(doc["size"]),
            "Content-Disposition": community_files.content_disposition(doc["filename"], inline),
            "Cache-Control": "private, max-age=3600",
            "X-Content-Type-Options": "nosniff",
            # A file opened on its own is a sandboxed document, whatever it holds.
            "Content-Security-Policy": "sandbox",
        },
    )


@router.delete("/email/attachments/{attachment_id}", status_code=204)
async def delete_email_attachment(
    attachment_id: str,
    _user: TokenPayload = Depends(require_permission(Permission.EMAIL_MANAGE)),
):
    """Remove a file that is not part of a sent message yet (the editor's
    Remove). 409 `attachment_already_sent` for one that is; 404 `not_found`."""
    outcome = await email_attachments.delete_staged(attachment_id)
    if outcome == "missing":
        raise _refusal(404, "not_found", "No such file.")
    if outcome == "sent":
        raise _refusal(
            409, "attachment_already_sent", "That file belongs to a message that has been sent."
        )
    return Response(status_code=204)


@router.get("/email/senders", response_model=EmailSendersResponse)
async def email_senders(
    _user: TokenPayload = Depends(require_permission(Permission.EMAIL_MANAGE)),
):
    """The addresses a message may be sent from, and the one chosen by default."""
    senders = [address.lower() for address in settings.EMAIL_SENDERS]
    return EmailSendersResponse(senders=senders, default=senders[0])


def _status_counts(doc: dict) -> dict[str, int]:
    counts: dict[str, int] = {}
    for recipient in doc["recipients"]:
        event = recipient.get("last_event") or "unknown"
        counts[event] = counts.get(event, 0) + 1
    return counts


async def _actors(docs: list[dict]) -> dict[str, dict]:
    """The accounts that sent `docs`, by id, as they are now (name and email), so
    the history says which account sent a message even for one stored before the
    name was kept. An id with no user document is left out."""
    ids = sorted({d["actor_id"] for d in docs if d.get("actor_id")})
    if not ids:
        return {}
    cursor = get_db().users.find({"_id": {"$in": ids}}, {"name": 1, "email": 1})
    return {str(u["_id"]): u async for u in cursor}


def _history_item(doc: dict, actors: dict[str, dict]) -> dict:
    actor = actors.get(doc.get("actor_id") or "", {})
    return {
        "id": doc["_id"],
        "sent_at": doc["sent_at"],
        "sender": doc["sender"],
        "subject": doc["subject"],
        "actor_id": doc.get("actor_id"),
        "actor_name": actor.get("name") or None,
        "actor_email": actor.get("email") or doc.get("actor_email"),
        "recipient_count": len(doc["recipients"]),
        "status_counts": _status_counts(doc),
        "status_checked_at": doc.get("status_checked_at"),
        "attachment_count": len(doc.get("attachments") or []),
        "layout": doc.get("layout") or "branded",
    }


@router.get("/email/history", response_model=EmailHistoryListResponse)
async def email_history(
    limit: int = Query(25, ge=1, le=100),
    before: datetime | None = Query(None, description="`sent_at` of the last row already shown."),
    refresh: bool = Query(False, description="Ask Resend for the delivery status of undecided messages first."),
    _user: TokenPayload = Depends(require_permission(Permission.EMAIL_MANAGE)),
):
    """Messages sent from the console, newest first. With `refresh`, Resend is
    asked (`GET /emails`, one call per 100 messages) how each recent undecided
    message stands before the page is built; if it cannot be asked, the stored
    status is shown and `refresh_error` says why."""
    docs, has_more = await admin_mail.list_history(limit, before)
    refresh_error = await admin_mail.refresh(docs) if refresh else None
    actors = await _actors(docs)
    return EmailHistoryListResponse(
        items=[EmailHistoryItem(**_history_item(doc, actors)) for doc in docs],
        has_more=has_more,
        refresh_error=refresh_error,
    )


@router.get("/email/history/{history_id}", response_model=EmailHistoryDetail)
async def email_history_detail(
    history_id: str,
    refresh: bool = Query(False),
    _user: TokenPayload = Depends(require_permission(Permission.EMAIL_MANAGE)),
):
    """One sent message with its text and the status of each address. 404
    `not_found` for an id that is not in the history."""
    doc = await admin_mail.get(history_id)
    if doc is None:
        raise HTTPException(
            status_code=404, detail={"code": "not_found", "message": "No such sent email."}
        )
    if refresh:
        await admin_mail.refresh([doc])
    return EmailHistoryDetail(
        **_history_item(doc, await _actors([doc])),
        body=doc["body"],
        html=doc.get("html"),
        attachments=[EmailAttachmentInfo(**a) for a in doc.get("attachments") or []],
        recipients=[
            EmailRecipientStatus(
                address=r["address"], resend_id=r["resend_id"], last_event=r.get("last_event")
            )
            for r in doc["recipients"]
        ],
    )


@router.delete("/email/history/{history_id}", status_code=204)
async def delete_email_history(
    history_id: str,
    user: TokenPayload = Depends(require_permission(Permission.EMAIL_MANAGE)),
):
    """Remove one sent message from the history, with its files. The mail itself
    is out and is not recalled, and the audit log keeps who sent what to whom.
    404 `not_found` for an id that is not in the history."""
    doc = await admin_mail.delete(history_id)
    if doc is None:
        raise _refusal(404, "not_found", "No such sent email.")
    await log_event(
        "email_history_deleted",
        actor_id=user.sub,
        actor_email=user.email,
        target_id=history_id,
        detail={
            "subject": doc["subject"],
            "sender": doc["sender"],
            "recipients": [r["address"] for r in doc["recipients"]],
        },
        category=AuditCategory.SYSTEM,
    )
    return Response(status_code=204)

