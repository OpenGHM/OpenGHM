"""Files attached to, or shown inside, a message sent from the admin Email page.

An administrator drops or picks a file in the editor; it is uploaded at once and
kept until the message goes out (a *staged* file), then belongs to the sent
message (a *sent* file) so the history can show it again. The bytes are in a
GridFS bucket (`email_attachments`) of the gateway's own database, like the
Community page's files: the backend holds no S3 credentials, and mail is the
gateway's own state. What is known about each file (name, type, size, who
uploaded it, staged or sent, the history record that holds it) is one document
in `admin_email_attachments`, because GridFS's own file documents are not
meant to be edited when a file changes state.

A file staged and never sent is removed after a day, at the next upload.

`get_bucket()` is the one place the driver is touched, so a test can swap it
for a stand-in (tests/gridfs_fake.py).
"""

from __future__ import annotations

import logging
import mimetypes
from collections.abc import AsyncIterator
from datetime import datetime, timedelta, timezone
from typing import Any

from gridfs.errors import NoFile
from motor.motor_asyncio import AsyncIOMotorGridFSBucket
from starlette.datastructures import UploadFile
from starlette.requests import Request

from app.core.database import get_db
from app.services import community_files

logger = logging.getLogger(__name__)

BUCKET = "email_attachments"
COLLECTION = "admin_email_attachments"

#: One file, and all of a message's files together. The message is sent as one
#: copy per address, so the bytes go out once per address.
MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
MAX_TOTAL_BYTES = 10 * 1024 * 1024
MAX_ATTACHMENTS = 10
STAGED_LIFETIME = timedelta(hours=24)
CHUNK_BYTES = 256 * 1024
_OCTET = "application/octet-stream"
#: Shown in the page rather than downloaded; no SVG, which can carry script.
INLINE_TYPES = frozenset({"image/png", "image/jpeg", "image/gif", "image/webp"})

#: What Resend does not accept as an attachment (its documented list).
BLOCKED_EXTENSIONS = frozenset(
    """adp app asp bas bat cer chm cmd com cpl crt csh der exe fxp gadget hlp hta inf ins isp its js
    jse ksh lib lnk mad maf mag mam maq mar mas mat mau mav maw mda mdb mde mdt mdw mdz msc msh msh1
    msh2 mshxml msh1xml msh2xml msi msp mst ops pcd pif plg prf prg reg scf scr sct shb shs sys ps1
    ps1xml ps2 ps2xml psc1 psc2 tmp url vb vbe vbs vps vsmacros vss vst vsw vxd ws wsc wsf wsh xnk""".split()
)


class AttachmentError(Exception):
    """A refusal with its HTTP status and the machine word the API puts in `detail.code`."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def _too_large() -> community_files.UploadRefused:
    return community_files.UploadRefused(
        413, "attachment_too_large",
        f"A file is at most {MAX_ATTACHMENT_BYTES // 1024 // 1024} MiB. Link to a larger one instead.",
    )


def get_bucket() -> AsyncIOMotorGridFSBucket:
    return AsyncIOMotorGridFSBucket(get_db(), bucket_name=BUCKET)


def _meta() -> Any:
    return get_db()[COLLECTION]


def describe(doc: dict) -> dict:
    """A stored file as the upload route answers."""
    return {
        "id": doc["_id"],
        "filename": doc["filename"],
        "size": doc["size"],
        "content_type": doc["content_type"],
    }


def is_inline_type(content_type: str) -> bool:
    return content_type in INLINE_TYPES


async def read_upload(request: Request) -> UploadFile:
    """The `file` part of a multipart request, limited as it arrives."""
    return await community_files.read_upload(request, limit=MAX_ATTACHMENT_BYTES, too_large=_too_large)


async def _chunks(upload: UploadFile, first: bytes) -> AsyncIterator[bytes]:
    total = len(first)
    yield first
    while chunk := await upload.read(CHUNK_BYTES):
        total += len(chunk)
        if total > MAX_ATTACHMENT_BYTES:
            raise _too_large()
        yield chunk


async def store_upload(upload: UploadFile, uploaded_by: str) -> dict:
    """Check and stage one uploaded file; returns `describe` of it. Raises
    `community_files.UploadRefused` (415 `attachment_type_not_allowed`, 422
    `attachment_empty`, 413 `attachment_too_large`); nothing is kept then."""
    await purge_staged()
    filename = community_files.clean_filename(upload.filename) or "attachment"
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext in BLOCKED_EXTENSIONS:
        raise community_files.UploadRefused(
            415, "attachment_type_not_allowed",
            f"Mail providers do not accept '.{ext}' files as attachments. Put it in a .zip first.",
        )
    first = await upload.read(CHUNK_BYTES)
    if not first:
        raise community_files.UploadRefused(422, "attachment_empty", f"'{filename}' is empty.")
    # Whatever the browser declared, the type is the extension's own.
    content_type = mimetypes.guess_type(filename, strict=False)[0] or _OCTET

    stream = get_bucket().open_upload_stream(
        filename, metadata={"content_type": content_type, "uploaded_by": uploaded_by}
    )
    size = 0
    try:
        async for chunk in _chunks(upload, first):
            size += len(chunk)
            await stream.write(chunk)
        await stream.close()
    except BaseException:
        await stream.abort()
        raise
    doc = {
        "_id": str(stream._id),
        "filename": filename,
        "content_type": content_type,
        "size": size,
        "uploaded_by": uploaded_by,
        "created_at": datetime.now(timezone.utc),
        "state": "staged",
        "history_id": None,
    }
    await _meta().insert_one(doc)
    return describe(doc)


async def get_meta(file_id: str) -> dict | None:
    if community_files.parse_file_id(file_id) is None:
        return None
    return await _meta().find_one({"_id": file_id})


async def open_file(file_id: str) -> Any | None:
    """The stored bytes of `file_id`, open for reading, or None."""
    oid = community_files.parse_file_id(file_id)
    if oid is None:
        return None
    try:
        return await get_bucket().open_download_stream(oid)
    except NoFile:
        return None


async def read_bytes(file_id: str) -> bytes:
    """All the bytes of a stored file. Raises AttachmentError 404 when gone."""
    stored = await open_file(file_id)
    if stored is None:
        raise AttachmentError(404, "not_found", "That file is no longer stored.")
    parts: list[bytes] = []
    while chunk := await stored.readchunk():
        parts.append(chunk)
    return b"".join(parts)


async def delete_staged(file_id: str) -> str:
    """Remove a staged file: "deleted", "sent" (kept: it belongs to a message) or "missing"."""
    doc = await get_meta(file_id)
    if doc is None:
        return "missing"
    if doc.get("state") != "staged":
        return "sent"
    await remove(file_id)
    return "deleted"


async def remove(file_id: str) -> None:
    """The bytes and the document of a file, whatever its state."""
    oid = community_files.parse_file_id(file_id)
    if oid is not None:
        try:
            await get_bucket().delete(oid)
        except NoFile:
            pass
    await _meta().delete_one({"_id": file_id})


async def purge_staged(now: datetime | None = None) -> int:
    """Remove files staged more than a day ago and never sent. Best effort: it
    never raises, and never touches a sent file. Returns how many went."""
    cutoff = (now or datetime.now(timezone.utc)) - STAGED_LIFETIME
    gone = 0
    try:
        old = await _meta().find({"state": "staged", "created_at": {"$lt": cutoff}}).to_list(None)
        for doc in old:
            await remove(doc["_id"])
            gone += 1
    except Exception:
        logger.exception("Could not remove old staged email attachments")
    return gone


async def move_to(file_id: str, history_id: str) -> None:
    """A sent file is now held by another history record."""
    await _meta().update_one({"_id": file_id}, {"$set": {"history_id": history_id}})


async def resolve_for_send(file_ids: list[str], uploaded_by: str) -> list[dict]:
    """The stored documents for the ids a message names, each once, in order.
    422 `attachment_not_found` for an id that is unknown or another person's;
    a file of the caller's that already went out with a message is accepted
    again, which is what retrying the addresses a half-done send missed needs; 422 `attachments_too_large` when together
    they weigh more than MAX_TOTAL_BYTES."""
    docs: list[dict] = []
    for file_id in dict.fromkeys(file_ids):
        doc = await get_meta(file_id)
        if doc is None or doc.get("uploaded_by") != uploaded_by:
            raise AttachmentError(
                422, "attachment_not_found",
                f"Attachment {file_id} is not one of your uploaded files. Upload it again.",
            )
        docs.append(doc)
    total = sum(d["size"] for d in docs)
    if total > MAX_TOTAL_BYTES:
        raise AttachmentError(
            422, "attachments_too_large",
            f"The attachments weigh {total / 1024 / 1024:.1f} MiB together; "
            f"a message carries at most {MAX_TOTAL_BYTES // 1024 // 1024} MiB.",
        )
    return docs


async def mark_sent(file_ids: list[str], history_id: str | None) -> None:
    """The files now belong to a sent message: the first one that carried them
    (a retry of the same files keeps the original `history_id`). Never raises:
    the mail is out."""
    try:
        for file_id in file_ids:
            await _meta().update_one(
                {"_id": file_id, "state": "staged"},
                {"$set": {"state": "sent", "history_id": history_id}},
            )
    except Exception:
        logger.exception("Could not mark email attachments as sent")
