"""Files on the admin Email page: uploading, serving and removing them, and
sending a message that carries them.

Resend is faked at `resend.Emails.send_async` (one call per address: its batch
endpoint takes no attachments), `resend.Batch.send_async` and `resend.Usage`;
the files are in the fake GridFS bucket (tests/gridfs_fake.py) and the fake
Mongo of tests/conftest.py. Nothing leaves the machine.
"""

from __future__ import annotations

import asyncio
import base64
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from resend.exceptions import RateLimitError, ResendError

from gridfs_fake import FakeBucket
from route_helpers import token_for

from app.api.v1 import admin as admin_router
from app.core.config import settings
from app.core.roles import Role
from app.services import admin_mail, email_attachments
from app.services import email as email_service

UPLOAD = "/api/v1/admin/email/attachments"
SEND = "/api/v1/admin/email/send"
HISTORY = "/api/v1/admin/email/history"
ADMIN = token_for("root", Role.ADMIN)
OTHER_ADMIN = token_for("root-2", Role.ADMIN)
PDF = b"%PDF-1.4 a small pdf"
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


class Resend:
    def __init__(self) -> None:
        self.singles: list[tuple[dict, dict | None]] = []
        self.batches: list[list[dict]] = []
        # One entry per call to Emails.send_async: an Exception to raise, or None.
        self.plan: list[Exception | None] = []

    def next_error(self) -> Exception | None:
        return self.plan.pop(0) if self.plan else None


@pytest.fixture
def resend_fake(monkeypatch) -> Resend:
    fake = Resend()

    async def single(params, options=None):
        fake.singles.append((params, options))
        error = fake.next_error()
        if error:
            raise error
        return {"id": f"one-{len(fake.singles)}"}

    async def batch(params, options=None):
        fake.batches.append(params)
        return {"data": [{"id": f"b-{i}"} for i in range(len(params))]}

    async def usage():
        return {"emails": {
            "daily": {"used": 1, "limit": 100, "sent": 1, "received": 0, "resets_at": "2026-12-20T00:00:00Z"},
            "monthly": {"used": 1, "limit": 3000, "sent": 1, "received": 0, "resets_at": "2027-01-01T00:00:00Z"},
        }}

    monkeypatch.setattr(settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_service, "SEND_PACE_SECONDS", 0)
    monkeypatch.setattr(email_service, "RATE_LIMIT_WAIT_SECONDS", 0)
    monkeypatch.setattr(email_service.resend.Emails, "send_async", single)
    monkeypatch.setattr(email_service.resend.Batch, "send_async", batch)
    monkeypatch.setattr(email_service.resend.Usage, "get_async", usage)
    return fake


@pytest.fixture
def bucket(monkeypatch) -> FakeBucket:
    fake = FakeBucket()
    monkeypatch.setattr(email_attachments, "get_bucket", lambda: fake)
    return fake


@pytest.fixture
def api(db, bucket, monkeypatch) -> TestClient:
    monkeypatch.setattr(admin_mail, "get_db", lambda: db)
    monkeypatch.setattr(email_attachments, "get_db", lambda: db)
    monkeypatch.setattr(admin_router, "get_db", lambda: db)
    app = FastAPI()
    app.include_router(admin_router.router, prefix="/api/v1")
    return TestClient(app)


def upload(api, name="report.pdf", data=PDF, declared="application/pdf", headers=ADMIN):
    return api.post(UPLOAD, files={"file": (name, data, declared)}, headers=headers)


def stored(api, name="report.pdf", data=PDF, declared="application/pdf", headers=ADMIN) -> dict:
    response = upload(api, name, data, declared, headers)
    assert response.status_code == 200, response.text
    return response.json()


def code(response) -> str:
    return response.json()["detail"]["code"]


def message(**over) -> dict:
    return {"to": ["ada@example.org", "bo@example.org"], "subject": "Report", "html": "<p>See attached.</p>", **over}


# ---- uploading --------------------------------------------------------------------


def test_an_upload_is_kept_and_described(api, db, bucket):
    body = stored(api)
    assert set(body) == {"id", "filename", "size", "content_type"}
    assert body["filename"] == "report.pdf" and body["size"] == len(PDF)
    assert body["content_type"] == "application/pdf"
    [file] = bucket.files.values()
    assert str(file._id) == body["id"] and file._data == PDF
    meta = db.admin_email_attachments.docs[body["id"]]
    assert meta["state"] == "staged" and meta["history_id"] is None and meta["uploaded_by"] == "root"


def test_the_type_is_the_extensions_not_what_the_browser_said(api):
    body = stored(api, "notes.csv", b"a,b\n1,2\n", declared="text/html")
    assert body["content_type"] == "text/csv"
    unknown = stored(api, "data.zzzunknown", b"x", declared="image/png")
    assert unknown["content_type"] == "application/octet-stream"


def test_a_name_is_cleaned(api):
    body = stored(api, "../../etc/passwd.txt", b"x", declared="text/plain")
    assert body["filename"] == "passwd.txt"
    assert email_attachments.community_files.clean_filename('a\x01b"c.txt') == "abc.txt"


@pytest.mark.parametrize("name", ["tool.exe", "run.BAT", "x.js", "setup.msi", "s.vbs", "a.ps1", "l.lnk", "x.scr"])
def test_an_extension_resend_refuses_is_refused_first(api, bucket, name):
    response = upload(api, name, b"MZ", "application/octet-stream")
    assert response.status_code == 415 and code(response) == "attachment_type_not_allowed"
    assert bucket.files == {} and bucket.written == 0


def test_an_empty_file_is_422(api, bucket):
    response = upload(api, "empty.txt", b"", "text/plain")
    assert response.status_code == 422 and code(response) == "attachment_empty"
    assert bucket.files == {}


def test_a_file_over_ten_mib_is_413_and_stops_being_read(api, bucket):
    big = b"x" * (email_attachments.MAX_ATTACHMENT_BYTES + 1)
    response = upload(api, "big.bin", big, "application/octet-stream")
    assert response.status_code == 413 and code(response) == "attachment_too_large"
    assert bucket.files == {}


def test_exactly_ten_mib_is_accepted(api):
    body = stored(api, "max.bin", b"x" * email_attachments.MAX_ATTACHMENT_BYTES, "application/octet-stream")
    assert body["size"] == email_attachments.MAX_ATTACHMENT_BYTES


def test_a_body_that_is_not_multipart_and_a_missing_field_are_refused(api):
    assert api.post(UPLOAD, json={"file": "x"}, headers=ADMIN).status_code == 415
    response = api.post(UPLOAD, files={"other": ("a.txt", b"x", "text/plain")}, headers=ADMIN)
    assert response.status_code == 422 and code(response) == "file_required"


@pytest.mark.parametrize("role", [Role.USER, Role.GUEST])
def test_only_admin_and_staff_may_upload_download_or_delete(api, bucket, role):
    mine = stored(api)
    headers = token_for("someone", role)
    assert upload(api, headers=headers).status_code == 403
    assert api.get(f"{UPLOAD}/{mine['id']}", headers=headers).status_code == 403
    assert api.delete(f"{UPLOAD}/{mine['id']}", headers=headers).status_code == 403
    assert len(bucket.files) == 1


def test_no_token_is_refused(api):
    assert api.post(UPLOAD, files={"file": ("a.txt", b"x", "text/plain")}).status_code in (401, 403)
    assert api.get(f"{UPLOAD}/0123456789abcdef01234567").status_code in (401, 403)


def test_staged_files_older_than_a_day_go_at_the_next_upload_and_sent_ones_stay(api, db, bucket):
    old_staged = stored(api, "old.txt", b"old", "text/plain")
    old_sent = stored(api, "sent.txt", b"sent", "text/plain")
    fresh = stored(api, "fresh.txt", b"fresh", "text/plain")
    long_ago = datetime.now(timezone.utc) - timedelta(hours=25)
    db.admin_email_attachments.docs[old_staged["id"]]["created_at"] = long_ago
    db.admin_email_attachments.docs[old_sent["id"]]["created_at"] = long_ago
    db.admin_email_attachments.docs[old_sent["id"]]["state"] = "sent"

    stored(api, "new.txt", b"new", "text/plain")

    assert old_staged["id"] not in db.admin_email_attachments.docs
    assert {str(f._id) for f in bucket.files.values()} >= {old_sent["id"], fresh["id"]}
    assert old_staged["id"] not in {str(f._id) for f in bucket.files.values()}
    assert old_sent["id"] in db.admin_email_attachments.docs


def test_a_failing_purge_never_fails_the_upload(api, monkeypatch):
    class Broken:
        def find(self, *_a, **_k):
            raise RuntimeError("db down")

    real = email_attachments._meta
    monkeypatch.setattr(email_attachments, "_meta", lambda: Broken())
    assert asyncio.run(email_attachments.purge_staged()) == 0
    monkeypatch.setattr(email_attachments, "_meta", real)
    assert upload(api).status_code == 200


# ---- downloading ------------------------------------------------------------------


def test_an_image_is_served_in_place_with_its_own_type_and_the_safety_headers(api):
    body = stored(api, "chart.png", PNG, "image/png")
    response = api.get(f"{UPLOAD}/{body['id']}", headers=ADMIN)
    assert response.status_code == 200 and response.content == PNG
    assert response.headers["content-type"] == "image/png"
    assert response.headers["content-disposition"].startswith("inline")
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["content-security-policy"] == "sandbox"
    assert response.headers["cache-control"] == "private, max-age=3600"


def test_everything_else_is_a_download(api):
    body = stored(api)
    response = api.get(f"{UPLOAD}/{body['id']}", headers=ADMIN)
    assert response.content == PDF
    assert response.headers["content-disposition"].startswith("attachment")
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["content-security-policy"] == "sandbox"


def test_an_svg_is_never_shown_in_place(api):
    body = stored(api, "logo.svg", b"<svg onload='x()'/>", "image/svg+xml")
    response = api.get(f"{UPLOAD}/{body['id']}", headers=ADMIN)
    assert response.headers["content-disposition"].startswith("attachment")


def test_a_non_ascii_name_gets_the_utf8_form(api):
    body = stored(api, "보고서.pdf")
    disposition = api.get(f"{UPLOAD}/{body['id']}", headers=ADMIN).headers["content-disposition"]
    assert "filename*=UTF-8''" in disposition


@pytest.mark.parametrize("file_id", ["0123456789abcdef01234567", "nope", "0123456789ABCDEF01234567"])
def test_an_unknown_or_malformed_id_is_404(api, file_id):
    response = api.get(f"{UPLOAD}/{file_id}", headers=ADMIN)
    assert response.status_code == 404 and code(response) == "not_found"


# ---- removing ---------------------------------------------------------------------


def test_a_staged_file_can_be_removed(api, db, bucket):
    body = stored(api)
    response = api.delete(f"{UPLOAD}/{body['id']}", headers=ADMIN)
    assert response.status_code == 204 and response.content == b""
    assert bucket.files == {} and db.admin_email_attachments.docs == {}
    assert api.get(f"{UPLOAD}/{body['id']}", headers=ADMIN).status_code == 404


def test_a_file_of_a_sent_message_is_not_removed(api, db, bucket, resend_fake):
    body = stored(api)
    assert api.post(SEND, json=message(attachments=[body["id"]]), headers=ADMIN).status_code == 200
    response = api.delete(f"{UPLOAD}/{body['id']}", headers=ADMIN)
    assert response.status_code == 409 and code(response) == "attachment_already_sent"
    assert len(bucket.files) == 1


def test_removing_an_unknown_file_is_404(api):
    response = api.delete(f"{UPLOAD}/0123456789abcdef01234567", headers=ADMIN)
    assert response.status_code == 404 and code(response) == "not_found"


# ---- sending with files -----------------------------------------------------------


def test_each_address_gets_its_own_call_with_the_file_as_base64(api, resend_fake):
    body = stored(api)
    response = api.post(SEND, json=message(attachments=[body["id"]]), headers=ADMIN)
    assert response.status_code == 200, response.text
    out = response.json()
    assert out["sent"] == 2 and out["recipients"] == ["ada@example.org", "bo@example.org"]
    assert out["ids"] == ["one-1", "one-2"] and out["failed"] == []
    assert resend_fake.batches == []  # Resend's batch endpoint takes no attachments
    assert [params["to"] for params, _ in resend_fake.singles] == [["ada@example.org"], ["bo@example.org"]]
    for params, _options in resend_fake.singles:
        assert params["from"] == "admin@openghm.org" and params["subject"] == "Report"
        [attachment] = params["attachments"]
        assert attachment["filename"] == "report.pdf" and attachment["content_type"] == "application/pdf"
        assert base64.b64decode(attachment["content"]) == PDF
        assert "content_id" not in attachment
        assert "See attached." in params["html"] and "See attached." in params["text"]


def test_every_call_has_its_own_idempotency_key(api, resend_fake):
    body = stored(api)
    api.post(SEND, json=message(attachments=[body["id"]]), headers=ADMIN)
    keys = [options["idempotency_key"] for _, options in resend_fake.singles]
    assert len(keys) == 2 and len(set(keys)) == 2 and all(len(k) >= 32 for k in keys)


def test_an_image_the_html_shows_is_inline_with_its_id_as_content_id(api, resend_fake):
    image = stored(api, "chart.png", PNG, "image/png")
    other = stored(api)
    html = f'<p>Look:</p><img src="/api/admin/email/attachments/{image["id"]}" alt="Chart">'
    response = api.post(SEND, json=message(html=html, attachments=[image["id"], other["id"]]), headers=ADMIN)
    assert response.status_code == 200, response.text
    params, _ = resend_fake.singles[0]
    by_name = {a["filename"]: a for a in params["attachments"]}
    assert by_name["chart.png"]["content_id"] == image["id"]
    assert "content_id" not in by_name["report.pdf"]
    assert f'src="cid:{image["id"]}"' in params["html"]
    assert "[image: Chart]" in params["text"]


def test_an_image_in_the_html_is_attached_even_if_the_list_forgot_it(api, resend_fake):
    image = stored(api, "chart.png", PNG, "image/png")
    html = f'<img src="/api/admin/email/attachments/{image["id"]}">'
    assert api.post(SEND, json=message(html=html), headers=ADMIN).status_code == 200
    [attachment] = resend_fake.singles[0][0]["attachments"]
    assert attachment["content_id"] == image["id"]


def test_the_same_id_twice_is_one_attachment(api, resend_fake):
    body = stored(api)
    api.post(SEND, json=message(to=["ada@example.org"], attachments=[body["id"], body["id"]]), headers=ADMIN)
    assert len(resend_fake.singles[0][0]["attachments"]) == 1


def test_a_plain_body_can_carry_files_too(api, resend_fake):
    body = stored(api)
    response = api.post(
        SEND, json={"to": ["ada@example.org"], "subject": "S", "body": "Plain.", "attachments": [body["id"]]},
        headers=ADMIN,
    )
    assert response.status_code == 200
    assert resend_fake.singles[0][0]["attachments"][0]["filename"] == "report.pdf"


def test_without_files_it_is_still_one_batch_call(api, resend_fake):
    assert api.post(SEND, json=message(), headers=ADMIN).status_code == 200
    assert resend_fake.singles == [] and len(resend_fake.batches) == 1


def test_a_sent_message_stores_its_html_and_files_and_marks_them_sent(api, db, resend_fake):
    image = stored(api, "chart.png", PNG, "image/png")
    other = stored(api)
    html = f'<p>Hi</p><img src="/api/admin/email/attachments/{image["id"]}" alt="c">'
    sent = api.post(SEND, json=message(html=html, attachments=[image["id"], other["id"]]), headers=ADMIN).json()
    for item in (image, other):
        meta = db.admin_email_attachments.docs[item["id"]]
        assert meta["state"] == "sent" and meta["history_id"] == sent["history_id"]

    detail = api.get(f"{HISTORY}/{sent['history_id']}", headers=ADMIN).json()
    assert f'src="cid:{image["id"]}"' in detail["html"] and "<script" not in detail["html"]
    assert detail["body"] == "Hi\n\n[image: c]"
    assert detail["attachments"] == [
        {"id": image["id"], "filename": "chart.png", "size": len(PNG), "content_type": "image/png", "inline": True},
        {"id": other["id"], "filename": "report.pdf", "size": len(PDF), "content_type": "application/pdf", "inline": False},
    ]
    listed = api.get(HISTORY, headers=ADMIN).json()["items"]
    assert listed[0]["attachment_count"] == 2 and "html" not in listed[0]
    # The file is still there to show in the history.
    assert api.get(f"{UPLOAD}/{image['id']}", headers=ADMIN).content == PNG


def test_the_audit_event_names_the_files(api, db, resend_fake):
    body = stored(api)
    api.post(SEND, json=message(attachments=[body["id"]]), headers=ADMIN)
    [event] = db.audit_events.docs.values()
    assert event["detail"]["attachments"] == ["report.pdf"]
    assert event["detail"]["recipients"] == ["ada@example.org", "bo@example.org"]


def test_an_unknown_or_foreign_file_is_refused_and_nothing_is_sent(api, db, resend_fake):
    mine = stored(api)
    theirs = stored(api, headers=OTHER_ADMIN)
    cases = ["0123456789abcdef01234567", "not-an-id", theirs["id"]]
    for file_id in cases:
        response = api.post(SEND, json=message(attachments=[file_id]), headers=ADMIN)
        assert response.status_code == 422 and code(response) == "attachment_not_found", file_id
    assert resend_fake.singles == [] and db.audit_events.docs == {}


def test_a_sent_file_can_go_again_for_a_retry_and_keeps_its_first_history_id(api, db, resend_fake):
    mine = stored(api)
    first = api.post(SEND, json=message(attachments=[mine["id"]]), headers=ADMIN)
    assert first.status_code == 200
    again = api.post(SEND, json=message(attachments=[mine["id"]]), headers=ADMIN)
    assert again.status_code == 200
    assert len(resend_fake.singles) == 4  # two addresses each time
    meta = db.admin_email_attachments.docs[mine["id"]]
    assert meta["state"] == "sent" and meta["history_id"] == first.json()["history_id"]
    assert api.get(f"{UPLOAD}/{mine['id']}", headers=ADMIN).status_code == 200


def test_too_many_attachments_is_422(api, resend_fake):
    ids = [f"{i:024x}" for i in range(11)]
    assert api.post(SEND, json=message(attachments=ids), headers=ADMIN).status_code == 422
    assert resend_fake.singles == []


def test_attachments_over_ten_mib_together_are_refused(api, resend_fake):
    a = stored(api, "a.bin", b"x" * (6 * 1024 * 1024), "application/octet-stream")
    b = stored(api, "b.bin", b"x" * (6 * 1024 * 1024), "application/octet-stream")
    response = api.post(SEND, json=message(attachments=[a["id"], b["id"]]), headers=ADMIN)
    assert response.status_code == 422 and code(response) == "attachments_too_large"
    assert resend_fake.singles == []


def test_a_file_whose_bytes_are_gone_is_refused_not_sent_without_it(api, bucket, resend_fake):
    body = stored(api)
    bucket.files.clear()
    response = api.post(SEND, json=message(attachments=[body["id"]]), headers=ADMIN)
    assert response.status_code == 422 and code(response) == "attachment_not_found"
    assert resend_fake.singles == []


# ---- when Resend does not cooperate ------------------------------------------------


def test_one_retry_after_a_rate_limit_with_the_same_idempotency_key(api, resend_fake):
    body = stored(api)
    resend_fake.plan = [RateLimitError("Too many requests", "rate_limit_exceeded", 429)]
    response = api.post(SEND, json=message(to=["ada@example.org"], attachments=[body["id"]]), headers=ADMIN)
    assert response.status_code == 200 and response.json()["sent"] == 1
    assert len(resend_fake.singles) == 2
    assert resend_fake.singles[0][1] == resend_fake.singles[1][1]


def test_a_second_rate_limit_answer_fails_that_address_only(api, resend_fake):
    body = stored(api)
    limit = RateLimitError("Too many requests", "rate_limit_exceeded", 429)
    resend_fake.plan = [None, limit, limit]  # ada goes; bo is refused twice
    response = api.post(SEND, json=message(attachments=[body["id"]]), headers=ADMIN)
    assert response.status_code == 200, response.text
    out = response.json()
    assert out["sent"] == 1 and out["recipients"] == ["ada@example.org"] and out["ids"] == ["one-1"]
    assert out["failed"] == [{"address": "bo@example.org", "message": "Too many requests"}]


def test_a_half_done_send_records_only_who_got_it(api, db, resend_fake):
    body = stored(api)
    resend_fake.plan = [None, ResendError(500, "internal_server_error", "Resend is unwell", "")]
    out = api.post(SEND, json=message(attachments=[body["id"]]), headers=ADMIN).json()
    assert out["failed"][0]["address"] == "bo@example.org"

    [event] = db.audit_events.docs.values()
    assert event["detail"]["recipients"] == ["ada@example.org"]
    assert event["detail"]["failed"] == ["bo@example.org"]
    detail = api.get(f"{HISTORY}/{out['history_id']}", headers=ADMIN).json()
    assert [r["address"] for r in detail["recipients"]] == ["ada@example.org"]
    # The file belongs to the message that did go out.
    assert db.admin_email_attachments.docs[body["id"]]["state"] == "sent"


def test_when_every_address_fails_it_is_502_and_nothing_is_recorded(api, db, resend_fake):
    body = stored(api)
    broken = ResendError(500, "internal_server_error", "Resend is unwell", "")
    resend_fake.plan = [broken, broken]
    response = api.post(SEND, json=message(attachments=[body["id"]]), headers=ADMIN)
    assert response.status_code == 502 and code(response) == "email_send_failed"
    assert db.audit_events.docs == {} and db.admin_emails.docs == {}
    # The file is still waiting, so the administrator can try again.
    assert db.admin_email_attachments.docs[body["id"]]["state"] == "staged"


def test_a_refusal_that_will_be_the_same_for_all_stops_at_the_first_address(api, db, resend_fake):
    body = stored(api)
    resend_fake.plan = [ResendError(403, "validation_error", "The openghm.org domain is not verified.", "")]
    response = api.post(SEND, json=message(attachments=[body["id"]]), headers=ADMIN)
    assert response.status_code == 502
    assert response.json()["detail"]["message"] == "The openghm.org domain is not verified."
    assert len(resend_fake.singles) == 1
    assert db.admin_emails.docs == {}


def test_an_unreachable_resend_fails_the_address_not_the_request(api, resend_fake):
    body = stored(api)
    resend_fake.plan = [None, ConnectionError("down")]
    out = api.post(SEND, json=message(attachments=[body["id"]]), headers=ADMIN).json()
    assert out["sent"] == 1 and out["failed"][0]["address"] == "bo@example.org"


def test_without_a_key_nothing_is_sent_and_the_file_stays(api, db, resend_fake, monkeypatch):
    body = stored(api)
    monkeypatch.setattr(settings, "RESEND_API_KEY", "")
    response = api.post(SEND, json=message(attachments=[body["id"]]), headers=ADMIN)
    assert response.status_code == 503 and code(response) == "email_not_configured"
    assert db.admin_email_attachments.docs[body["id"]]["state"] == "staged"


# ---- the preview names the files it would send ------------------------------------

PREVIEW = "/api/v1/admin/email/preview"


def test_the_preview_lists_the_files_each_copy_would_carry_and_marks_the_pictures_in_the_text(api, resend_fake):
    pdf = stored(api)
    image = stored(api, "chart.png", PNG, "image/png")
    html = f'<p>See the chart.</p><img src="/api/admin/email/attachments/{image["id"]}" alt="chart">'
    response = api.post(PREVIEW, json={"subject": "Report", "html": html, "attachments": [pdf["id"]]}, headers=ADMIN)
    assert response.status_code == 200, response.text
    files = {f["filename"]: f for f in response.json()["attachments"]}
    assert set(files) == {"report.pdf", "chart.png"}
    assert files["report.pdf"] == {**pdf, "inline": False}
    assert files["chart.png"] == {**image, "inline": True}
    assert f"cid:{image['id']}" in response.json()["html"]
    assert resend_fake.singles == [] and resend_fake.batches == []  # nothing is sent


def test_the_preview_without_files_lists_none(api, resend_fake):
    response = api.post(PREVIEW, json={"subject": "x", "html": "<p>Hi</p>"}, headers=ADMIN)
    assert response.status_code == 200 and response.json()["attachments"] == []


def test_the_preview_refuses_what_the_send_would_refuse(api, resend_fake):
    unknown = api.post(PREVIEW, json={"subject": "x", "html": "<p>Hi</p>", "attachments": ["a" * 24]}, headers=ADMIN)
    assert unknown.status_code == 422 and code(unknown) == "attachment_not_found"
    mine = stored(api)
    foreign = api.post(PREVIEW, json={"subject": "x", "html": "<p>Hi</p>", "attachments": [mine["id"]]}, headers=OTHER_ADMIN)
    assert foreign.status_code == 422 and code(foreign) == "attachment_not_found"
    too_many = api.post(PREVIEW, json={"subject": "x", "html": "<p>Hi</p>", "attachments": [str(i) for i in range(11)]}, headers=ADMIN)
    assert too_many.status_code == 422


# ---- what actually goes over the wire to Resend -----------------------------------


class WireClient:
    """Stands in for the HTTP layer under the real Resend SDK, so the SDK builds
    the request it would really send; the test reads that request."""

    def __init__(self) -> None:
        self.requests: list[dict] = []

    async def request(self, method, url, headers, json=None, files=None, data=None):
        import json as jsonlib

        self.requests.append({"method": method, "url": url, "headers": dict(headers), "json": json})
        if url.endswith("/usage"):
            window = {"used": 1, "limit": 100, "sent": 1, "received": 0, "resets_at": "2026-12-20T00:00:00Z"}
            body = {"emails": {"daily": window, "monthly": {**window, "limit": 3000}}}
        else:
            body = {"id": f"wire-{len(self.requests)}"}
        return jsonlib.dumps(body).encode(), 200, {"content-type": "application/json"}


@pytest.fixture
def wire(monkeypatch) -> WireClient:
    import resend

    client = WireClient()
    monkeypatch.setattr(settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_service, "SEND_PACE_SECONDS", 0)
    monkeypatch.setattr(resend, "default_async_http_client", client)
    return client


def test_the_request_the_sdk_sends_carries_the_exact_bytes_of_each_file(api, wire):
    pdf = stored(api, "report.pdf", PDF, "application/pdf")
    image = stored(api, "chart.png", PNG, "image/png")
    html = f'<p>See the chart.</p><img src="/api/admin/email/attachments/{image["id"]}" alt="chart">'
    response = api.post(
        SEND, json=message(html=html, attachments=[pdf["id"]], layout="plain"), headers=ADMIN
    )
    assert response.status_code == 200, response.text
    posts = [r for r in wire.requests if r["method"].upper() == "POST"]
    assert len(posts) == 2  # one request per address
    for post, address in zip(posts, ["ada@example.org", "bo@example.org"]):
        assert post["url"].endswith("/emails") and post["headers"].get("Idempotency-Key")
        payload = post["json"]
        assert payload["to"] == [address] and payload["from"] == "admin@openghm.org"
        by_name = {a["filename"]: a for a in payload["attachments"]}
        assert set(by_name) == {"report.pdf", "chart.png"}
        assert base64.b64decode(by_name["report.pdf"]["content"]) == PDF
        assert by_name["report.pdf"]["content_type"] == "application/pdf"
        assert "content_id" not in by_name["report.pdf"]
        assert base64.b64decode(by_name["chart.png"]["content"]) == PNG
        assert by_name["chart.png"]["content_type"] == "image/png"
        # The picture in the text points at the attached copy by its content id.
        assert by_name["chart.png"]["content_id"] == image["id"]
        assert f'src="cid:{image["id"]}"' in payload["html"]
    assert posts[0]["headers"]["Idempotency-Key"] != posts[1]["headers"]["Idempotency-Key"]


# ---- deleting a message from the history -------------------------------------


def test_deleting_a_message_removes_it_and_its_files_and_is_audited(api, db, resend_fake):
    a = stored(api, "a.txt", b"aaa", "text/plain")
    first = api.post(SEND, json=message(attachments=[a["id"]]), headers=ADMIN).json()
    other = api.post(SEND, json=message(), headers=ADMIN).json()

    response = api.delete(f"{HISTORY}/{first['history_id']}", headers=ADMIN)

    assert response.status_code == 204
    assert [i["id"] for i in api.get(HISTORY, headers=ADMIN).json()["items"]] == [other["history_id"]]
    assert api.get(f"{HISTORY}/{first['history_id']}", headers=ADMIN).status_code == 404
    assert api.get(f"{UPLOAD}/{a['id']}", headers=ADMIN).status_code == 404
    assert a["id"] not in db[email_attachments.COLLECTION].docs
    events = [d for d in db.audit_events.docs.values() if d["action"] == "email_history_deleted"]
    assert len(events) == 1 and events[0]["target_id"] == first["history_id"]


def test_a_file_another_message_holds_survives_until_that_one_is_deleted_too(api, db, resend_fake):
    a = stored(api, "a.txt", b"aaa", "text/plain")
    first = api.post(SEND, json=message(attachments=[a["id"]]), headers=ADMIN).json()
    retry = api.post(SEND, json=message(attachments=[a["id"]]), headers=ADMIN).json()

    assert api.delete(f"{HISTORY}/{first['history_id']}", headers=ADMIN).status_code == 204
    assert api.get(f"{UPLOAD}/{a['id']}", headers=ADMIN).status_code == 200
    assert db[email_attachments.COLLECTION].docs[a["id"]]["history_id"] == retry["history_id"]

    assert api.delete(f"{HISTORY}/{retry['history_id']}", headers=ADMIN).status_code == 204
    assert api.get(f"{UPLOAD}/{a['id']}", headers=ADMIN).status_code == 404


def test_deleting_an_unknown_message_is_404_and_needs_the_email_permission(api, db, resend_fake):
    sent = api.post(SEND, json=message(), headers=ADMIN).json()

    assert api.delete(f"{HISTORY}/nope", headers=ADMIN).status_code == 404
    refused = api.delete(f"{HISTORY}/{sent['history_id']}", headers=token_for("u", Role.USER))
    assert refused.status_code == 403
    assert sent["history_id"] in db[admin_mail.COLLECTION].docs
