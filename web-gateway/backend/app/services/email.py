"""Transactional email sending (password reset, email verification) and the
administrator console's mail: `send_to_each` and `get_usage`.

Kept behind a single `send_email()` function so switching providers later —
Brevo, SES, a Purdue SMTP relay if RCAC allowlists it — is a one-file
change; nothing else in the codebase should import `resend` directly.
What the emails say lives in app.services.email_templates.
"""

import asyncio
import base64
import logging
import uuid
from dataclasses import dataclass, field

import resend
from resend.exceptions import RateLimitError, ResendError

from app.core.config import settings
from app.services.email_templates import Email

logger = logging.getLogger(__name__)

resend.api_key = settings.RESEND_API_KEY


def _log_undelivered(reason: str, to: str, email: Email) -> None:
    """Record an email that didn't get delivered.

    In development the plain-text body is logged, which is what keeps the
    password-reset and verification flows testable locally: the one-time
    link is in there, so a developer can complete the flow with no working
    provider — whether that's because no API key is set or because the
    sending domain isn't verified yet.

    In production only the failure is logged. Those bodies carry
    single-use reset and verification tokens, and anyone who can read the
    logs could otherwise take over an account with them.
    """
    if settings.ENVIRONMENT == "development":
        logger.info(
            "Email not delivered (%s) — body follows so the flow stays "
            "testable.\nTo: %s\nSubject: %s\n%s",
            reason,
            to,
            email.subject,
            email.text,
        )
    else:
        logger.error(
            "Email not delivered (%s) to %s (subject: %s)", reason, to, email.subject
        )


async def send_email(to: str, email: Email) -> None:
    """Send a transactional email.

    Never raises: flows like forgot-password must return the same response
    whether or not the address exists, so a provider outage can't be
    allowed to surface as a 500 and leak that distinction. Undelivered mail
    is logged instead (see _log_undelivered).
    """
    if not settings.ACCOUNT_EMAIL_ENABLED:
        _log_undelivered("ACCOUNT_EMAIL_ENABLED is false", to, email)
        return
    if not settings.RESEND_API_KEY:
        _log_undelivered("RESEND_API_KEY not set", to, email)
        return

    try:
        await resend.Emails.send_async(
            {
                "from": settings.EMAIL_FROM,
                "to": [to],
                "subject": email.subject,
                "html": email.html,
                "text": email.text,
            }
        )
    except Exception:
        logger.exception("Failed to send email to %s (subject: %s)", to, email.subject)
        # Fall back to logging the body as well. Until the sending domain is
        # verified with the provider every send fails, and without this the
        # local reset/verification flows would be untestable the moment an
        # API key is present.
        _log_undelivered("provider error", to, email)


# ---- administrator console ----------------------------------------------------
#
# Unlike send_email these report what happened: an administrator who pressed
# Send needs to know whether it went, and nothing here leaks account existence.

# Resend's batch endpoint takes up to 100 messages; the console sends far fewer.
MAX_RECIPIENTS = 50


class EmailError(Exception):
    """A Resend call failed or could not be made. `code` is a short machine
    word for the API layer; `message` is Resend's own words when it gave any."""

    def __init__(self, code: str, message: str, status: int | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


@dataclass(frozen=True)
class QuotaWindow:
    used: int
    limit: int | None  # None: no cap (a paid plan has no daily cap)
    sent: int
    received: int
    resets_at: str


@dataclass(frozen=True)
class EmailUsage:
    daily: QuotaWindow
    monthly: QuotaWindow


def _window(raw: dict) -> QuotaWindow:
    return QuotaWindow(
        used=int(raw["used"]),
        limit=None if raw.get("limit") is None else int(raw["limit"]),
        sent=int(raw.get("sent", 0)),
        received=int(raw.get("received", 0)),
        resets_at=str(raw["resets_at"]),
    )


def _wrap(exc: ResendError, code: str) -> EmailError:
    status = exc.code if isinstance(exc.code, int) else None
    return EmailError(code, exc.message or str(exc), status)


async def get_usage() -> EmailUsage:
    """Today's and this month's email use against the plan, from `GET /usage`.

    The key must be allowed to read usage (Resend's changelog says a full-access
    key); a sending-only key is refused by Resend and comes back as an
    `EmailError` with Resend's message.
    """
    if not settings.RESEND_API_KEY:
        raise EmailError("email_not_configured", "RESEND_API_KEY is not set.")
    try:
        raw = await resend.Usage.get_async()
        emails = raw["emails"]
        return EmailUsage(daily=_window(emails["daily"]), monthly=_window(emails["monthly"]))
    except ResendError as exc:
        raise _wrap(exc, "email_usage_failed") from exc
    except (KeyError, TypeError, ValueError) as exc:
        raise EmailError(
            "email_usage_failed", "Resend answered something this gateway does not read."
        ) from exc


async def send_to_each(
    recipients: list[str], email: Email, sender: str | None = None
) -> list[str]:
    """Send one message to each address, as separate emails (nobody sees the
    others), in a single batch call, from `sender` (default `EMAIL_FROM`).
    Returns Resend's message ids, in order.

    Each address counts once against the quota. Raises EmailError; on failure
    Resend has sent none of a strict batch.
    """
    if not settings.RESEND_API_KEY:
        raise EmailError("email_not_configured", "RESEND_API_KEY is not set.")
    if not recipients:
        raise EmailError("no_recipients", "Give at least one address.")
    if len(recipients) > MAX_RECIPIENTS:
        raise EmailError("too_many_recipients", f"At most {MAX_RECIPIENTS} addresses at a time.")
    params = [
        {
            "from": sender or settings.EMAIL_FROM,
            "to": [to],
            "subject": email.subject,
            "html": email.html,
            "text": email.text,
        }
        for to in recipients
    ]
    try:
        result = await resend.Batch.send_async(params)
    except ResendError as exc:
        raise _wrap(exc, "email_send_failed") from exc
    ids = [str(item["id"]) for item in result.get("data", [])]
    if len(ids) != len(recipients):
        raise EmailError(
            "email_send_failed", f"Resend accepted {len(ids)} of {len(recipients)} messages."
        )
    return ids


@dataclass(frozen=True)
class Attachment:
    """A file to send with a message. `content_id` makes it an inline image: the
    message's HTML shows it as `cid:<content_id>`."""

    filename: str
    content_type: str
    data: bytes
    content_id: str | None = None


@dataclass
class SendOutcome:
    """What a send to many addresses did: `(address, Resend id)` for each that
    went out, in order, and `(address, why)` for each that did not."""

    sent: list[tuple[str, str]] = field(default_factory=list)
    failed: list[tuple[str, str]] = field(default_factory=list)


# Resend's batch endpoint takes no attachments, so a message with files is one
# call per address. The account allows a few calls a second; this stays under it.
SEND_PACE_SECONDS = 0.25
# How long to wait before the one retry after Resend says "too many requests".
RATE_LIMIT_WAIT_SECONDS = 1.5


def _attachment_params(attachments: list[Attachment]) -> list[dict]:
    """The attachments as Resend takes them: base64 text, made once for all addresses."""
    params = []
    for item in attachments:
        entry = {
            "filename": item.filename,
            "content": base64.b64encode(item.data).decode("ascii"),
            "content_type": item.content_type,
        }
        if item.content_id:
            entry["content_id"] = item.content_id
        params.append(entry)
    return params


async def send_with_attachments(
    recipients: list[str],
    email: Email,
    sender: str | None,
    attachments: list[Attachment],
) -> SendOutcome:
    """Send one message with files to each address, one call apiece, in order.

    Unlike `send_to_each` this can end half done: the addresses that went out are
    in `sent`, the others in `failed` with Resend's words. Each call carries its
    own idempotency key, so the one retry after a rate-limit answer cannot send
    twice. Raises EmailError when nothing went out, and at once when the first
    address is refused for a reason that will be the same for all (a 4xx other
    than a rate limit: a bad file, a sender Resend does not know).
    """
    if not settings.RESEND_API_KEY:
        raise EmailError("email_not_configured", "RESEND_API_KEY is not set.")
    if not recipients:
        raise EmailError("no_recipients", "Give at least one address.")
    if len(recipients) > MAX_RECIPIENTS:
        raise EmailError("too_many_recipients", f"At most {MAX_RECIPIENTS} addresses at a time.")
    files = _attachment_params(attachments)
    outcome = SendOutcome()
    for index, to in enumerate(recipients):
        if index:
            await asyncio.sleep(SEND_PACE_SECONDS)
        params = {
            "from": sender or settings.EMAIL_FROM,
            "to": [to],
            "subject": email.subject,
            "html": email.html,
            "text": email.text,
            "attachments": files,
        }
        options = {"idempotency_key": str(uuid.uuid4())}
        try:
            try:
                result = await resend.Emails.send_async(params, options)
            except RateLimitError:
                await asyncio.sleep(RATE_LIMIT_WAIT_SECONDS)
                result = await resend.Emails.send_async(params, options)
            outcome.sent.append((to, str(result["id"])))
        except ResendError as exc:
            error = _wrap(exc, "email_send_failed")
            if not outcome.sent and error.status is not None and 400 <= error.status < 500 and error.status != 429:
                raise error from exc
            outcome.failed.append((to, error.message))
        except Exception:
            logger.exception("Sending an email with attachments to %s failed", to)
            outcome.failed.append((to, "Resend could not be reached."))
    if not outcome.sent:
        message = outcome.failed[0][1] if outcome.failed else "Resend sent nothing."
        raise EmailError("email_send_failed", message)
    return outcome


# Resend's list endpoint returns at most 100 emails a page, newest first.
_LIST_PAGE = 100


async def list_statuses(wanted: set[str], max_pages: int = 5) -> dict[str, str]:
    """The `last_event` Resend holds for each of the message ids in `wanted`
    (`delivered`, `bounced`, `sent`, ...), by paging through `GET /emails` from
    the newest until every one is found or `max_pages` pages are read. An id
    Resend did not list is left out. One call covers up to 100 messages, where
    asking for each id would be one call apiece against a rate-limited API.
    """
    if not settings.RESEND_API_KEY:
        raise EmailError("email_not_configured", "RESEND_API_KEY is not set.")
    found: dict[str, str] = {}
    cursor: str | None = None
    try:
        for _ in range(max_pages):
            params: dict = {"limit": _LIST_PAGE}
            if cursor:
                params["after"] = cursor
            page = await resend.Emails.list_async(params)
            data = page.get("data", [])
            for item in data:
                if item["id"] in wanted and item.get("last_event"):
                    found[item["id"]] = str(item["last_event"])
            if len(found) == len(wanted) or not data or not page.get("has_more"):
                break
            cursor = data[-1]["id"]
    except ResendError as exc:
        raise _wrap(exc, "email_history_failed") from exc
    except (KeyError, TypeError) as exc:
        raise EmailError(
            "email_history_failed", "Resend answered something this gateway does not read."
        ) from exc
    return found
