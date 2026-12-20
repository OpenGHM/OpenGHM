"""Response models for admin-only aggregate views (time-series metrics,
system status) — kept separate from models/user.py and models/job.py since
these aren't shaped like either domain's resources.
"""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, StrictBool, StringConstraints, field_validator, model_validator

DependencyStatus = Literal["ok", "degraded", "unconfigured", "error"]


class UserLabel(BaseModel):
    """Who an id belongs to, for the admin tables that cite users by id."""

    id: str
    name: str
    email: str


class UserLabelsResponse(BaseModel):
    """The users found among the ids asked for; an id that is no user is left out."""

    items: list[UserLabel]


class DependencyHealth(BaseModel):
    """One external dependency's reachability. `detail` is always a short,
    hand-written phrase — never str(exception); see app.services.system_info
    for why."""

    name: str
    status: DependencyStatus
    detail: str | None = None
    latency_ms: float | None = None


class FeatureStatus(BaseModel):
    """An optional integration and whether it's configured — never its value."""

    name: str
    configured: bool
    note: str | None = None


class RuntimeSettingsSummary(BaseModel):
    """Non-secret operational settings, whitelisted field by field in
    app.services.system_info — never a denylist dump of app.core.config,
    which would leak the next *_SECRET added there by default."""

    jwt_expire_minutes: int
    refresh_token_expire_days: int
    #: How often the background sweep asks SLURM about jobs, as a sentence:
    #: both intervals, the short one while a job is active (ADR 0027).
    job_status_sweep: str
    #: How long one SLURM answer is shared between callers (ADR 0027).
    job_live_ttl_seconds: int
    anvil_host: str
    anvil_partition: str
    anvil_execution_profile: str
    #: Empty when no toolkit is installed for this gateway (submit refuses).
    anvil_openghm_home: str
    s3_bucket: str
    cors_origins: list[str]


class SystemInfoResponse(BaseModel):
    environment: str
    project_name: str
    version: str
    server_time: datetime
    uptime_seconds: float
    dependencies: list[DependencyHealth]
    features: list[FeatureStatus]
    settings: RuntimeSettingsSummary


class TimeSeriesPoint(BaseModel):
    """One bucket. `bucket` is the UTC instant of the bucket's start in the
    requested timezone — not a local wall-clock time — so clients can render
    it without re-deriving the offset."""

    bucket: datetime
    count: int


class TimeSeriesResponse(BaseModel):
    metric: str
    granularity: str
    timezone: str
    start: datetime
    end: datetime
    total: int  # sum over the returned points, not an all-time total
    points: list[TimeSeriesPoint]


class StatusCount(BaseModel):
    status: str
    count: int


class StatusBreakdownResponse(BaseModel):
    """Every JobStatus appears, including zero-count ones, so a chart's
    legend and colors are stable across reloads/empty windows."""

    items: list[StatusCount]
    total: int
    since: datetime | None = None


class ScratchQuota(BaseModel):
    """The `scratch` row of Anvil's `myquota`: files and bytes (decimal units)."""

    files_used: int
    files_limit: int
    bytes_used: int
    bytes_limit: int


class SpoolVariantUsage(BaseModel):
    """One variant directory of the spool cache,
    `<cache root>/<input set>/<network>/<variant>` (the input set is the sha256 of the
    snapshot's linked model input ids, sorted and joined by newlines, ADR 0045). A unit is one year of
    it (or its climatology); `last_used` is the newest of its units' last use
    (UTC, `YYYY-MM-DDTHH:MM:SSZ`)."""

    input_set: str
    network: str
    variant: str
    dir: str
    units: int
    files: int
    bytes: int
    last_used: str | None = None
    on_s3_units: int
    leased_units: int


class SpoolLease(BaseModel):
    """What one active simulation holds in the cache; never deleted until it
    expires (UTC, same format as `last_used`)."""

    sim_id: str
    variant_dir: str
    units: list[str]
    expires: str


class SpoolTotals(BaseModel):
    units: int
    files: int
    bytes: int


class ScratchStatusResponse(BaseModel):
    """GET /admin/anvil/scratch: Anvil's scratch quota and the spool cache, as
    `openghm spool status --json` reports them. `quota` is null, with
    `quota_error` saying why, when `myquota` could not be read. `high` and
    `low` are the toolkit's automatic-prune thresholds (fractions of the file
    quota); `variants` are newest last use first and `leases` unexpired only."""

    quota: ScratchQuota | None = None
    quota_error: str | None = None
    high: float
    low: float
    cache_root: str
    variants: list[SpoolVariantUsage]
    leases: list[SpoolLease]
    totals: SpoolTotals
    checked_at: datetime


class SpoolCacheClearRequest(BaseModel):
    dry_run: StrictBool = False


class SpoolDeletedUnit(BaseModel):
    variant_dir: str
    unit: str
    files: int
    bytes: int


class SpoolCacheClearResponse(BaseModel):
    """POST /admin/anvil/spool-cache/clear. With `dry_run` nothing was deleted
    and the counts are what would be. `skipped_leased` is the units kept
    because an active simulation holds them."""

    dry_run: bool
    deleted_units: int
    deleted_files: int
    deleted_bytes: int
    skipped_leased: int
    deleted: list[SpoolDeletedUnit]


class EmailQuotaWindow(BaseModel):
    """One of Resend's quota windows. `limit` is null when the plan has no cap
    for it (a paid plan has no daily cap), and so is `remaining`."""

    used: int
    limit: int | None
    remaining: int | None
    sent: int
    received: int
    resets_at: datetime


class EmailUsageResponse(BaseModel):
    """GET /admin/email/usage: Resend's own count, asked at each call."""

    daily: EmailQuotaWindow
    monthly: EmailQuotaWindow
    checked_at: datetime


class EmailSendRequest(BaseModel):
    """POST /admin/email/send. Each address gets its own copy, so the people on
    the list never see one another. The message is either `body` (plain text:
    paragraphs on blank lines) or `html` (what the rich editor wrote; it is
    sanitized before it is used, and `html` wins when both are given).
    `attachments` are ids of files uploaded with POST /admin/email/attachments;
    one the html shows as an image is sent inline, the rest as attachments."""

    to: list[EmailStr] = Field(min_length=1, max_length=50)
    # One of EMAIL_SENDERS (GET /admin/email/senders); the first when left out.
    sender: EmailStr | None = None
    subject: str = Field(min_length=1, max_length=200)
    body: str | None = Field(default=None, max_length=10_000)
    html: str | None = Field(default=None, max_length=200_000)
    attachments: list[Annotated[str, StringConstraints(max_length=64)]] = Field(
        default_factory=list, max_length=10
    )
    # `branded`: the gateway's layout (navy band, card, the subject as a heading),
    # the same as the account emails. `plain`: only the message, on a white page.
    layout: Literal["branded", "plain"] = "branded"

    @field_validator("subject")
    @classmethod
    def _one_line(cls, value: str) -> str:
        value = value.strip()
        if not value or "\n" in value or "\r" in value:
            raise ValueError("The subject is one line of text.")
        return value

    @model_validator(mode="after")
    def _not_blank(self) -> "EmailSendRequest":
        if not ((self.body or "").strip() or (self.html or "").strip()):
            raise ValueError("The message is empty.")
        return self


class EmailPreviewRequest(BaseModel):
    """POST /admin/email/preview: a message as it would go out, without sending
    it. The same fields as the send, less the addresses and files. The subject
    may be blank here (a message still being written)."""

    subject: str = Field(default="", max_length=200)
    body: str | None = Field(default=None, max_length=10_000)
    html: str | None = Field(default=None, max_length=200_000)
    layout: Literal["branded", "plain"] = "branded"
    # Ids of the uploaded files that would go along, as in the send.
    attachments: list[Annotated[str, StringConstraints(max_length=64)]] = Field(
        default_factory=list, max_length=10
    )


class EmailPreviewResponse(BaseModel):
    """The email as built for sending: `html` is the whole document, `text` the
    plain-text part, with images still as `cid:<id>`."""

    subject: str
    html: str
    text: str
    layout: Literal["branded", "plain"]
    # The files each copy would carry (the ones the text shows as images marked
    # `inline`), as the server found them: what is listed is what would be sent.
    attachments: list["EmailAttachmentInfo"] = Field(default_factory=list)


class EmailFailedAddress(BaseModel):
    """An address a message did not reach, and why (Resend's words)."""

    address: str
    message: str


class EmailSendResponse(BaseModel):
    # What went out. With attachments a send can end half done: `failed` then
    # lists the addresses that did not get it, and `sent` counts the others.
    sent: int
    sender: str
    recipients: list[str]
    ids: list[str]
    # The stored record (GET /admin/email/history/{id}); null if it could not be written.
    history_id: str | None
    failed: list[EmailFailedAddress] = Field(default_factory=list)


class EmailAttachmentUpload(BaseModel):
    """POST /admin/email/attachments: a file kept for the message being written."""

    id: str
    filename: str
    size: int
    content_type: str


class EmailAttachmentInfo(BaseModel):
    """A file of a sent message. `inline` ones are shown inside the text
    (`cid:<id>` in `html`), the others are attached."""

    id: str
    filename: str
    size: int
    content_type: str
    inline: bool


class EmailSendersResponse(BaseModel):
    """GET /admin/email/senders: the addresses a message may be sent from."""

    senders: list[str]
    default: str


class EmailRecipientStatus(BaseModel):
    """One address of a sent message. `last_event` is what Resend last reported
    (`sent`, `delivered`, `bounced`, ...), null until it has been asked."""

    address: str
    resend_id: str
    last_event: str | None


class EmailHistoryItem(BaseModel):
    id: str
    sent_at: datetime
    sender: str
    subject: str
    # The account that sent it: its id, and its name and email as they are now
    # (the email stored with the message when the account is gone).
    actor_id: str | None = None
    actor_name: str | None = None
    actor_email: str | None
    recipient_count: int
    # `last_event` (or "unknown") -> how many of the recipients.
    status_counts: dict[str, int]
    status_checked_at: datetime | None
    attachment_count: int = 0
    layout: Literal["branded", "plain"] = "branded"


class EmailHistoryDetail(EmailHistoryItem):
    # The message as plain text; for one written in the rich editor, its text form.
    body: str
    # The sanitized HTML of a rich message, null for a plain one. Images in it are
    # `cid:<id>`: the file is GET /admin/email/attachments/<id>.
    html: str | None = None
    recipients: list[EmailRecipientStatus]
    attachments: list[EmailAttachmentInfo] = Field(default_factory=list)


class EmailHistoryListResponse(BaseModel):
    items: list[EmailHistoryItem]
    has_more: bool
    # Why delivery status could not be refreshed, when it was asked for and Resend refused.
    refresh_error: str | None
