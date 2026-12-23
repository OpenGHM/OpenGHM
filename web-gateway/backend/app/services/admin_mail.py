"""The messages an administrator sent from the console, kept so the Email page
can list them, show what was said, and show whether each one arrived. A record
can be deleted one at a time; that takes its files with it and recalls nothing.

Resend keeps its own record of each message (`GET /emails`), but only the
subject and the last event, and for a limited time; what was *said* and who sent
it is ours. A message is one document in `admin_emails`: the text as typed, who
sent it and from which address, and one entry per recipient with Resend's message
id and the last event Resend reported for it. The events change after the send
(`sent`, then `delivered` or `bounced`), so `refresh` asks Resend again.
"""

from __future__ import annotations

import logging
import uuid
from datetime import datetime, timedelta, timezone

from app.core.database import get_db
from app.services import email as email_service
from app.services import email_attachments

logger = logging.getLogger(__name__)

COLLECTION = "admin_emails"

# Events after which Resend will not say anything more that matters here.
FINAL_EVENTS = frozenset(
    {"delivered", "opened", "clicked", "bounced", "complained", "failed", "suppressed", "canceled"}
)
# A message still undecided after this long is not asked about again; whatever
# Resend last said is what the page shows.
REFRESH_WINDOW = timedelta(days=7)


async def record_sent(
    *,
    sender: str,
    subject: str,
    body: str,
    actor_id: str,
    actor_email: str | None,
    recipients: list[str],
    ids: list[str],
    html: str | None = None,
    attachments: list[dict] | None = None,
    layout: str = "branded",
) -> str:
    """Store a message Resend accepted; returns its id. Never raises: the mail
    is already out, so a failed write is logged (the audit event still names it)
    rather than turned into an error the administrator would read as "not sent"."""
    record_id = str(uuid.uuid4())
    doc = {
        "_id": record_id,
        "sent_at": datetime.now(timezone.utc),
        "sender": sender,
        "subject": subject,
        "body": body,
        # The sanitized HTML of a message written in the rich editor (images as
        # `cid:<id>`), None for plain text; and the files of the message, each
        # `{id, filename, size, content_type, inline}`.
        "html": html,
        # `branded` (the gateway's layout) or `plain` (the text alone).
        "layout": layout,
        "attachments": attachments or [],
        "actor_id": actor_id,
        "actor_email": actor_email,
        "recipients": [
            {"address": address, "resend_id": resend_id, "last_event": None}
            for address, resend_id in zip(recipients, ids, strict=True)
        ],
        "status_checked_at": None,
    }
    try:
        await get_db()[COLLECTION].insert_one(doc)
    except Exception:
        logger.exception("Failed to store the sent email %r", subject)
    return record_id


async def list_history(limit: int, before: datetime | None) -> tuple[list[dict], bool]:
    """Newest first. `before` is the `sent_at` of the last row of the page
    already shown. Returns the rows and whether there are older ones."""
    query: dict = {} if before is None else {"sent_at": {"$lt": before}}
    rows = await get_db()[COLLECTION].find(query).sort("sent_at", -1).limit(limit + 1).to_list(limit + 1)
    return rows[:limit], len(rows) > limit


async def get(record_id: str) -> dict | None:
    return await get_db()[COLLECTION].find_one({"_id": record_id})


async def delete(record_id: str) -> dict | None:
    """Remove one message from the history; returns the removed record, or None
    when there is none. Its files go too, except one that another record holds
    (a retry of a half-done send carries the same files), which is handed over
    to that record."""
    collection = get_db()[COLLECTION]
    doc = await get(record_id)
    if doc is None or not (await collection.delete_one({"_id": record_id})).deleted_count:
        return None
    for attachment in doc.get("attachments") or []:
        try:
            other = await collection.find_one({"attachments.id": attachment["id"]})
            if other is None:
                await email_attachments.remove(attachment["id"])
            else:
                await email_attachments.move_to(attachment["id"], other["_id"])
        except Exception:
            # The record is gone already; a file left behind is only disk space.
            logger.exception("Could not remove attachment %s of email %s", attachment["id"], record_id)
    return doc


def _undecided(doc: dict, now: datetime) -> list[dict]:
    sent_at = doc["sent_at"]
    if sent_at.tzinfo is None:
        sent_at = sent_at.replace(tzinfo=timezone.utc)
    if now - sent_at > REFRESH_WINDOW:
        return []
    return [r for r in doc["recipients"] if r.get("last_event") not in FINAL_EVENTS]


async def refresh(docs: list[dict]) -> str | None:
    """Ask Resend how each undecided message of `docs` stands and store the
    answer, updating the documents in place. Returns Resend's reason when it
    could not be asked (a key not allowed to list emails, say) and None
    otherwise; it never raises, because the stored history is still worth showing."""
    now = datetime.now(timezone.utc)
    wanted = {r["resend_id"] for doc in docs for r in _undecided(doc, now)}
    if not wanted:
        return None
    try:
        events = await email_service.list_statuses(wanted)
    except email_service.EmailError as exc:
        logger.warning("Could not read delivery status from Resend: %s", exc.message)
        return exc.message
    collection = get_db()[COLLECTION]
    for doc in docs:
        changed = False
        for recipient in _undecided(doc, now):
            event = events.get(recipient["resend_id"])
            if event and event != recipient.get("last_event"):
                recipient["last_event"] = event
                changed = True
        doc["status_checked_at"] = now
        update = {"status_checked_at": now}
        if changed:
            update["recipients"] = doc["recipients"]
        await collection.update_one({"_id": doc["_id"]}, {"$set": update})
    return None
