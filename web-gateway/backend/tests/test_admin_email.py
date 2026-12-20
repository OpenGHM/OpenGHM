"""GET /admin/email/usage and POST /admin/email/send: the console's view of
Resend's quota and its way to mail people.

`resend.Usage.get_async` and `resend.Batch.send_async` are replaced, so nothing
leaves the machine. The audit log is the in-memory Mongo (tests/conftest.py).
"""

from __future__ import annotations

import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from resend.exceptions import ResendError

from app.api.v1 import admin as admin_router
from app.core.config import settings
from app.core.roles import Permission, ROLE_PERMISSIONS, Role
from app.services import admin_mail
from app.services import email as email_service

from route_helpers import token_for

USAGE = "/api/v1/admin/email/usage"
SEND = "/api/v1/admin/email/send"
ADMIN = token_for("root", Role.ADMIN)


def _usage(daily_used=10, daily_limit=100, monthly_used=100, monthly_limit=3000):
    return {
        "object": "usage",
        "emails": {
            "daily": {"used": daily_used, "limit": daily_limit, "sent": daily_used - 2,
                      "received": 2, "resets_at": "2026-12-20T00:00:00.000Z"},
            "monthly": {"used": monthly_used, "limit": monthly_limit, "sent": monthly_used - 20,
                        "received": 20, "resets_at": "2027-01-01T00:00:00.000Z"},
        },
    }


class Resend:
    """What Resend was asked, and what it answers."""

    def __init__(self) -> None:
        self.usage = _usage()
        self.usage_calls = 0
        self.batches: list[list[dict]] = []
        # Resend's list endpoint: pages of {"id", "last_event"}, newest first.
        self.listed: list[dict] = []
        self.list_error: Exception | None = None
        self.list_calls: list[dict] = []
        self.send_error: Exception | None = None
        self.send_ids: list[str] | None = None


@pytest.fixture
def resend_fake(monkeypatch) -> Resend:
    fake = Resend()

    async def get_async():
        fake.usage_calls += 1
        if isinstance(fake.usage, Exception):
            raise fake.usage
        return fake.usage

    async def send_async(params, options=None):
        fake.batches.append(params)
        if fake.send_error:
            raise fake.send_error
        ids = fake.send_ids if fake.send_ids is not None else [f"id-{i}" for i in range(len(params))]
        return {"data": [{"id": i} for i in ids]}

    async def list_async(params=None):
        params = params or {}
        fake.list_calls.append(params)
        if fake.list_error:
            raise fake.list_error
        start = 0
        if "after" in params:
            start = [e["id"] for e in fake.listed].index(params["after"]) + 1
        size = params.get("limit", 20)
        page = fake.listed[start : start + size]
        return {"object": "list", "data": page, "has_more": start + size < len(fake.listed)}

    monkeypatch.setattr(settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_service.resend.Emails, "list_async", list_async)
    monkeypatch.setattr(email_service.resend.Usage, "get_async", get_async)
    monkeypatch.setattr(email_service.resend.Batch, "send_async", send_async)
    return fake


@pytest.fixture
def api(db, monkeypatch) -> TestClient:
    monkeypatch.setattr(admin_mail, "get_db", lambda: db)
    monkeypatch.setattr(admin_router, "get_db", lambda: db)
    app = FastAPI()
    app.include_router(admin_router.router, prefix="/api/v1")
    return TestClient(app)


def _detail(response) -> dict:
    return response.json()["detail"]


def _restricted() -> ResendError:
    return ResendError(401, "restricted_api_key", "This API key is restricted to only send emails", "")


# ---- permissions -------------------------------------------------------------


@pytest.mark.parametrize("role", [Role.USER, Role.GUEST])
def test_a_user_or_guest_is_refused_and_nothing_is_asked_of_resend(api, resend_fake, db, role):
    headers = token_for("someone", role)
    body = {"to": ["a@example.org"], "subject": "Hi", "body": "Hello"}
    assert api.get(USAGE, headers=headers).status_code == 403
    assert api.post(SEND, json=body, headers=headers).status_code == 403
    assert resend_fake.usage_calls == 0 and resend_fake.batches == []
    assert db.audit_events.docs == {}


def test_email_is_for_admin_and_staff_and_the_system_permissions_stay_the_admin_s():
    for role in Role:
        assert (Permission.EMAIL_MANAGE in ROLE_PERMISSIONS[role]) is (role in (Role.ADMIN, Role.STAFF))
        for permission in (Permission.SYSTEM_VIEW, Permission.SYSTEM_MANAGE):
            assert (permission in ROLE_PERMISSIONS[role]) is (role is Role.ADMIN)


def test_staff_can_use_the_email_page_and_the_send_is_audited_under_their_name(api, resend_fake, db):
    headers = token_for("staff-1", Role.STAFF)
    assert api.get(USAGE, headers=headers).status_code == 200
    assert api.get(SENDERS, headers=headers).status_code == 200
    assert api.get(HISTORY, headers=headers).status_code == 200
    sent = api.post(SEND, json=_body(), headers=headers)
    assert sent.status_code == 200
    [event] = db.audit_events.docs.values()
    assert event["actor_id"] == "staff-1"
    assert api.get(f"{HISTORY}/{sent.json()['history_id']}", headers=headers).status_code == 200


def test_no_token_is_refused(api, resend_fake):
    assert api.get(USAGE).status_code in (401, 403)
    assert api.post(SEND, json={}).status_code in (401, 403)


# ---- GET /admin/email/usage --------------------------------------------------


def test_usage_reports_used_limit_and_what_is_left(api, resend_fake):
    response = api.get(USAGE, headers=ADMIN)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["daily"]["used"] == 10 and body["daily"]["limit"] == 100
    assert body["daily"]["remaining"] == 90
    assert body["daily"]["sent"] == 8 and body["daily"]["received"] == 2
    assert body["daily"]["resets_at"].startswith("2026-12-20T00:00:00")
    assert body["monthly"]["remaining"] == 2900
    assert body["checked_at"]


def test_a_plan_without_a_daily_cap_has_no_remaining(api, resend_fake):
    resend_fake.usage = _usage(daily_limit=None)
    daily = api.get(USAGE, headers=ADMIN).json()["daily"]
    assert daily["limit"] is None and daily["remaining"] is None


def test_remaining_is_never_negative(api, resend_fake):
    resend_fake.usage = _usage(daily_used=130, daily_limit=100)
    assert api.get(USAGE, headers=ADMIN).json()["daily"]["remaining"] == 0


def test_usage_without_a_key_is_503_and_asks_nothing(api, resend_fake, monkeypatch):
    monkeypatch.setattr(settings, "RESEND_API_KEY", "")
    response = api.get(USAGE, headers=ADMIN)
    assert response.status_code == 503
    assert _detail(response)["code"] == "email_not_configured"
    assert resend_fake.usage_calls == 0


def test_usage_refused_by_resend_is_502_with_its_words(api, resend_fake):
    resend_fake.usage = _restricted()
    response = api.get(USAGE, headers=ADMIN)
    assert response.status_code == 502
    assert _detail(response) == {
        "code": "email_usage_failed",
        "message": "This API key is restricted to only send emails",
    }


def test_usage_in_a_shape_we_do_not_read_is_502(api, resend_fake):
    resend_fake.usage = {"object": "usage"}
    assert _detail(api.get(USAGE, headers=ADMIN))["code"] == "email_usage_failed"


# ---- POST /admin/email/send --------------------------------------------------


def _body(**over):
    return {"to": ["ada@example.org", "bo@example.org"], "subject": "Maintenance",
            "body": "First line.\nSecond line.\n\nNew paragraph.", **over}


def test_each_address_gets_its_own_message_in_one_batch(api, resend_fake):
    response = api.post(SEND, json=_body(), headers=ADMIN)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body.pop("history_id")
    assert body == {"sent": 2, "sender": "admin@openghm.org",
                    "recipients": ["ada@example.org", "bo@example.org"], "ids": ["id-0", "id-1"],
                    "failed": []}
    [batch] = resend_fake.batches
    assert [m["to"] for m in batch] == [["ada@example.org"], ["bo@example.org"]]
    first = batch[0]
    assert first["from"] == "admin@openghm.org" and first["subject"] == "Maintenance"
    assert "First line.<br>Second line." in first["html"] and "New paragraph." in first["html"]
    assert "First line.\nSecond line." in first["text"]
    assert "Hi " not in first["text"]  # no greeting: it goes to many people


def test_the_message_is_escaped(api, resend_fake):
    api.post(SEND, json=_body(body='<a href="https://evil.example">x</a>'), headers=ADMIN)
    html = resend_fake.batches[0][0]["html"]
    assert '<a href="https://evil.example">' not in html and "&lt;a href=" in html


def test_a_repeated_address_is_sent_once(api, resend_fake):
    response = api.post(SEND, json=_body(to=["Ada@Example.org", "ada@example.org"]), headers=ADMIN)
    assert response.json()["recipients"] == ["ada@example.org"]
    assert len(resend_fake.batches[0]) == 1


def test_a_send_is_written_to_the_audit_log(api, resend_fake, db):
    api.post(SEND, json=_body(), headers=ADMIN)
    [event] = db.audit_events.docs.values()
    assert event["action"] == "email_sent" and event["category"] == "system"
    assert event["detail"] == {"subject": "Maintenance", "sender": "admin@openghm.org",
                               "recipients": ["ada@example.org", "bo@example.org"],
                               "ids": ["id-0", "id-1"]}


def test_a_list_longer_than_what_is_left_today_is_refused_whole(api, resend_fake, db):
    resend_fake.usage = _usage(daily_used=99, daily_limit=100)
    response = api.post(SEND, json=_body(), headers=ADMIN)
    assert response.status_code == 409
    detail = _detail(response)
    assert detail["code"] == "daily_quota_exceeded" and "1 of the daily quota of 100" in detail["message"]
    assert resend_fake.batches == [] and db.audit_events.docs == {}


def test_the_monthly_quota_is_checked_too(api, resend_fake):
    resend_fake.usage = _usage(monthly_used=2999, monthly_limit=3000)
    assert _detail(api.post(SEND, json=_body(), headers=ADMIN))["code"] == "monthly_quota_exceeded"
    assert resend_fake.batches == []


def test_exactly_what_is_left_is_allowed(api, resend_fake):
    resend_fake.usage = _usage(daily_used=98, daily_limit=100)
    assert api.post(SEND, json=_body(), headers=ADMIN).status_code == 200


def test_no_daily_cap_means_only_the_monthly_one_applies(api, resend_fake):
    resend_fake.usage = _usage(daily_used=5000, daily_limit=None)
    assert api.post(SEND, json=_body(), headers=ADMIN).status_code == 200


def test_when_the_quota_cannot_be_read_the_send_goes_ahead(api, resend_fake):
    resend_fake.usage = _restricted()
    assert api.post(SEND, json=_body(), headers=ADMIN).status_code == 200
    assert len(resend_fake.batches) == 1


def test_send_without_a_key_is_503_and_sends_nothing(api, resend_fake, monkeypatch, db):
    monkeypatch.setattr(settings, "RESEND_API_KEY", "")
    response = api.post(SEND, json=_body(), headers=ADMIN)
    assert response.status_code == 503 and _detail(response)["code"] == "email_not_configured"
    assert resend_fake.batches == [] and db.audit_events.docs == {}


def test_a_failed_batch_is_502_with_resends_words_and_no_audit_event(api, resend_fake, db):
    resend_fake.send_error = ResendError(403, "validation_error", "The openghm.org domain is not verified.", "")
    response = api.post(SEND, json=_body(), headers=ADMIN)
    assert response.status_code == 502
    assert _detail(response) == {"code": "email_send_failed",
                                 "message": "The openghm.org domain is not verified."}
    assert db.audit_events.docs == {}


def test_fewer_ids_than_messages_is_a_failure(api, resend_fake, db):
    resend_fake.send_ids = ["only-one"]
    assert _detail(api.post(SEND, json=_body(), headers=ADMIN))["code"] == "email_send_failed"
    assert db.audit_events.docs == {}


@pytest.mark.parametrize(
    "change",
    [
        {"to": []},
        {"to": ["not-an-address"]},
        {"to": [f"u{i}@example.org" for i in range(51)]},
        {"subject": ""},
        {"subject": "two\nlines"},
        {"subject": "x" * 201},
        {"body": "  \n "},
        {"body": "x" * 10_001},
    ],
)
def test_a_malformed_request_is_422_and_sends_nothing(api, resend_fake, change):
    assert api.post(SEND, json=_body(**change), headers=ADMIN).status_code == 422
    assert resend_fake.batches == [] and resend_fake.usage_calls == 0


# ---- the sender -------------------------------------------------------------

HISTORY = "/api/v1/admin/email/history"
SENDERS = "/api/v1/admin/email/senders"


def test_the_senders_are_the_configured_addresses_and_the_first_is_the_default(api, resend_fake):
    assert api.get(SENDERS, headers=ADMIN).json() == {
        "senders": ["admin@openghm.org", "info@openghm.org", "dev@openghm.org", "workshop@openghm.org"],
        "default": "admin@openghm.org",
    }


@pytest.mark.parametrize("sender", ["info@openghm.org", "dev@openghm.org", "Workshop@OpenGHM.org"])
def test_a_message_goes_out_from_the_chosen_address(api, resend_fake, sender):
    response = api.post(SEND, json=_body(sender=sender), headers=ADMIN)
    assert response.status_code == 200, response.text
    assert {m["from"] for m in resend_fake.batches[0]} == {sender.lower()}
    assert response.json()["sender"] == sender.lower()


@pytest.mark.parametrize("sender", ["no-reply@openghm.org", "ada@example.org"])
def test_an_address_that_is_not_on_the_list_is_refused_and_nothing_is_sent(api, resend_fake, db, sender):
    response = api.post(SEND, json=_body(sender=sender), headers=ADMIN)
    assert response.status_code == 422 and _detail(response)["code"] == "sender_not_allowed"
    assert resend_fake.batches == [] and resend_fake.usage_calls == 0 and db.audit_events.docs == {}


def test_an_admin_message_does_not_say_replies_are_not_read(api, resend_fake):
    api.post(SEND, json=_body(), headers=ADMIN)
    message = resend_fake.batches[0][0]
    assert "Replies to it are not read" not in message["html"]
    assert "Replies to it are not read" not in message["text"]


# ---- history ----------------------------------------------------------------


def _send(api, **over):
    response = api.post(SEND, json=_body(**over), headers=ADMIN)
    assert response.status_code == 200, response.text
    return response.json()


def test_a_sent_message_is_stored_with_its_text_sender_and_recipients(api, resend_fake):
    sent = _send(api, sender="info@openghm.org")
    detail = api.get(f"{HISTORY}/{sent['history_id']}", headers=ADMIN)
    assert detail.status_code == 200, detail.text
    body = detail.json()
    assert body["subject"] == "Maintenance" and body["sender"] == "info@openghm.org"
    assert body["body"] == "First line.\nSecond line.\n\nNew paragraph."
    assert body["recipients"] == [
        {"address": "ada@example.org", "resend_id": "id-0", "last_event": None},
        {"address": "bo@example.org", "resend_id": "id-1", "last_event": None},
    ]
    assert body["status_counts"] == {"unknown": 2} and body["recipient_count"] == 2


def test_the_history_is_newest_first_and_pages_with_before(api, resend_fake):
    for n in range(3):
        _send(api, subject=f"Message {n}")
        # Mongo keeps milliseconds: two sends inside one would tie in the order.
        time.sleep(0.005)
    first = api.get(HISTORY, params={"limit": 2}, headers=ADMIN).json()
    assert [i["subject"] for i in first["items"]] == ["Message 2", "Message 1"] and first["has_more"] is True
    rest = api.get(HISTORY, params={"limit": 2, "before": first["items"][-1]["sent_at"]}, headers=ADMIN).json()
    assert [i["subject"] for i in rest["items"]] == ["Message 0"] and rest["has_more"] is False
    assert rest["refresh_error"] is None


def test_the_history_names_the_account_that_sent_each_message(api, resend_fake, db):
    sent = api.post(SEND, json=_body(), headers=ADMIN).json()
    other = api.post(SEND, json=_body(), headers=ADMIN).json()
    # The message is Ada's: her account's name and email are read as they are now.
    db.users.docs["staff-7"] = {"_id": "staff-7", "name": "Ada Lovelace", "email": "ada@purdue.edu"}
    db.admin_emails.docs[sent["history_id"]]["actor_id"] = "staff-7"
    detail = api.get(f"{HISTORY}/{sent['history_id']}", headers=ADMIN).json()
    assert (detail["actor_id"], detail["actor_name"], detail["actor_email"]) == (
        "staff-7", "Ada Lovelace", "ada@purdue.edu"
    )
    # An account with no document: its id and the email stored with the message.
    root = api.get(f"{HISTORY}/{other['history_id']}", headers=ADMIN).json()
    assert root["actor_id"] == "root" and root["actor_name"] is None and root["actor_email"]
    items = {i["id"]: i for i in api.get(HISTORY, headers=ADMIN).json()["items"]}
    assert items[sent["history_id"]]["actor_name"] == "Ada Lovelace"


def test_refresh_stores_what_resend_says_and_asks_in_one_call(api, resend_fake):
    sent = _send(api)
    resend_fake.listed = [
        {"id": "other", "last_event": "delivered"},
        {"id": "id-1", "last_event": "bounced"},
        {"id": "id-0", "last_event": "delivered"},
    ]
    body = api.get(HISTORY, params={"refresh": "true"}, headers=ADMIN).json()
    assert body["refresh_error"] is None
    assert body["items"][0]["status_counts"] == {"delivered": 1, "bounced": 1}
    assert body["items"][0]["status_checked_at"] is not None
    assert resend_fake.list_calls == [{"limit": 100}]
    # Stored: a plain read now shows it without asking Resend again.
    detail = api.get(f"{HISTORY}/{sent['history_id']}", headers=ADMIN).json()
    assert [r["last_event"] for r in detail["recipients"]] == ["delivered", "bounced"]
    assert len(resend_fake.list_calls) == 1


def test_a_plain_read_never_asks_resend(api, resend_fake):
    _send(api)
    api.get(HISTORY, headers=ADMIN)
    assert resend_fake.list_calls == []


def test_a_decided_message_is_not_asked_about_again(api, resend_fake):
    _send(api)
    resend_fake.listed = [{"id": "id-1", "last_event": "delivered"}, {"id": "id-0", "last_event": "delivered"}]
    api.get(HISTORY, params={"refresh": "true"}, headers=ADMIN)
    api.get(HISTORY, params={"refresh": "true"}, headers=ADMIN)
    assert len(resend_fake.list_calls) == 1


def test_an_undecided_message_is_asked_about_again(api, resend_fake):
    _send(api)
    resend_fake.listed = [{"id": "id-1", "last_event": "sent"}, {"id": "id-0", "last_event": "sent"}]
    api.get(HISTORY, params={"refresh": "true"}, headers=ADMIN)
    resend_fake.listed = [{"id": "id-1", "last_event": "delivered"}, {"id": "id-0", "last_event": "delivery_delayed"}]
    body = api.get(HISTORY, params={"refresh": "true"}, headers=ADMIN).json()
    assert len(resend_fake.list_calls) == 2
    assert body["items"][0]["status_counts"] == {"delivered": 1, "delivery_delayed": 1}


def test_refresh_pages_on_until_every_id_is_found(api, resend_fake):
    _send(api)
    resend_fake.listed = [{"id": f"x{i}", "last_event": "delivered"} for i in range(150)] + [
        {"id": "id-1", "last_event": "delivered"}, {"id": "id-0", "last_event": "delivered"}]
    body = api.get(HISTORY, params={"refresh": "true"}, headers=ADMIN).json()
    assert body["items"][0]["status_counts"] == {"delivered": 2}
    assert resend_fake.list_calls == [{"limit": 100}, {"limit": 100, "after": "x99"}]


def test_when_resend_cannot_be_asked_the_stored_history_is_still_shown_with_the_reason(api, resend_fake):
    _send(api)
    resend_fake.list_error = _restricted()
    response = api.get(HISTORY, params={"refresh": "true"}, headers=ADMIN)
    assert response.status_code == 200
    body = response.json()
    assert body["refresh_error"] == "This API key is restricted to only send emails"
    assert body["items"][0]["subject"] == "Maintenance"


def test_an_old_undecided_message_is_left_as_it_was(api, resend_fake, db):
    from datetime import datetime, timedelta, timezone
    sent = _send(api)
    db[admin_mail.COLLECTION].docs[sent["history_id"]]["sent_at"] = datetime.now(timezone.utc) - timedelta(days=8)
    api.get(HISTORY, params={"refresh": "true"}, headers=ADMIN)
    assert resend_fake.list_calls == []


def test_an_unknown_history_id_is_404(api, resend_fake):
    response = api.get(f"{HISTORY}/nope", headers=ADMIN)
    assert response.status_code == 404 and _detail(response)["code"] == "not_found"


def test_a_failed_history_write_does_not_turn_a_sent_message_into_an_error(api, resend_fake, monkeypatch):
    class Broken:
        def __getitem__(self, name):
            raise RuntimeError("mongo is down")

    monkeypatch.setattr(admin_mail, "get_db", lambda: Broken())
    response = api.post(SEND, json=_body(), headers=ADMIN)
    assert response.status_code == 200 and response.json()["history_id"] is not None
    assert len(resend_fake.batches) == 1


@pytest.mark.parametrize("role", [Role.USER, Role.GUEST])
def test_history_and_senders_need_the_email_permission(api, resend_fake, role):
    headers = token_for("someone", role)
    for url in (HISTORY, f"{HISTORY}/x", SENDERS):
        assert api.get(url, headers=headers).status_code == 403
    assert resend_fake.list_calls == []


# ---- a message written in the rich editor ------------------------------------------


def _rich(**over):
    return {"to": ["ada@example.org"], "subject": "News",
            "html": "<h2>Heads up</h2><p>Plain <strong>and bold</strong>.</p>", **over}


def test_a_rich_message_goes_out_as_sanitized_html_with_a_text_part(api, resend_fake):
    response = api.post(SEND, json=_rich(), headers=ADMIN)
    assert response.status_code == 200, response.text
    assert response.json()["failed"] == []
    [batch] = resend_fake.batches
    [message] = batch
    assert "<strong>and bold</strong>" in message["html"] and "<h2" in message["html"]
    assert "Heads up\n\nPlain and bold." in message["text"]
    assert "Sent by" not in message["html"] + message["text"]
    assert "Replies to it are not read" not in message["html"] + message["text"]


def test_script_and_handlers_in_the_html_never_reach_resend_or_the_history(api, resend_fake):
    html = ('<p onclick="x()">hi</p><script>alert(1)</script><a href="javascript:alert(1)">l</a>'
            '<img src="https://evil.example/p.gif">')
    sent = api.post(SEND, json=_rich(html=html), headers=ADMIN).json()
    out = resend_fake.batches[0][0]["html"]
    for bad in ("<script", "alert", "onclick", "javascript:", "evil.example"):
        assert bad not in out
    stored = api.get(f"{HISTORY}/{sent['history_id']}", headers=ADMIN).json()
    assert "alert" not in stored["html"] and stored["body"] == "hi\n\nl"
    assert stored["attachments"] == []


def test_html_wins_over_body_and_blank_html_falls_back_to_body(api, resend_fake):
    api.post(SEND, json=_rich(body="the plain one"), headers=ADMIN)
    api.post(SEND, json=_rich(html="   ", body="the plain one"), headers=ADMIN)
    first, second = (batch[0] for batch in resend_fake.batches)
    assert "Heads up" in first["html"] and "the plain one" not in first["html"]
    assert "the plain one" in second["html"]


@pytest.mark.parametrize("html", ["<p></p>", "<p>&nbsp;</p>", "<script>alert(1)</script>", "<div></div>"])
def test_html_with_nothing_a_reader_would_see_is_422_and_sends_nothing(api, resend_fake, db, html):
    response = api.post(SEND, json=_rich(html=html), headers=ADMIN)
    assert response.status_code == 422 and _detail(response)["code"] == "message_empty"
    assert resend_fake.batches == [] and resend_fake.usage_calls == 0 and db.audit_events.docs == {}


@pytest.mark.parametrize("change", [{"html": "x" * 200_001}, {"html": "", "body": None}, {"html": " ", "body": " "}])
def test_a_malformed_rich_request_is_422(api, resend_fake, change):
    assert api.post(SEND, json=_rich(**change), headers=ADMIN).status_code == 422
    assert resend_fake.batches == []


def test_a_rich_message_is_stored_with_its_html_and_its_text(api, resend_fake):
    sent = api.post(SEND, json=_rich(), headers=ADMIN).json()
    body = api.get(f"{HISTORY}/{sent['history_id']}", headers=ADMIN).json()
    assert body["html"].startswith("<h2") and "<strong>and bold</strong>" in body["html"]
    assert body["body"] == "Heads up\n\nPlain and bold."
    assert body["attachments"] == []
    [item] = api.get(HISTORY, headers=ADMIN).json()["items"]
    assert item["attachment_count"] == 0 and "html" not in item


def test_a_plain_message_has_no_html_in_its_record(api, resend_fake):
    sent = _send(api)
    body = api.get(f"{HISTORY}/{sent['history_id']}", headers=ADMIN).json()
    assert body["html"] is None and body["attachments"] == []


def test_a_record_stored_before_html_and_files_existed_still_reads(api, resend_fake, db):
    from datetime import datetime, timezone

    db.admin_emails.docs["old-1"] = {
        "_id": "old-1", "sent_at": datetime(2026, 12, 1, tzinfo=timezone.utc), "sender": "admin@openghm.org",
        "subject": "Old", "body": "Before.", "actor_id": "root", "actor_email": None,
        "recipients": [{"address": "a@example.org", "resend_id": "x", "last_event": "delivered"}],
        "status_checked_at": None,
    }
    detail = api.get(f"{HISTORY}/old-1", headers=ADMIN)
    assert detail.status_code == 200
    assert detail.json()["html"] is None and detail.json()["attachments"] == []
    [item] = api.get(HISTORY, headers=ADMIN).json()["items"]
    assert item["attachment_count"] == 0


# ---- layout and preview --------------------------------------------------------

PREVIEW = "/api/v1/admin/email/preview"


def test_the_layout_is_the_gateways_unless_the_plain_one_is_asked_for(api, resend_fake):
    api.post(SEND, json=_rich(), headers=ADMIN)
    api.post(SEND, json=_rich(layout="plain"), headers=ADMIN)
    branded, plain = (batch[0] for batch in resend_fake.batches)
    assert "Gateway" in branded["html"] and "<h1" in branded["html"]
    # Plain: only the message, no band, card or heading.
    assert "Gateway" not in plain["html"] and "<h1" not in plain["html"]
    assert "<strong>and bold</strong>" in plain["html"] and "Heads up" in plain["html"]
    assert "Heads up\n\nPlain and bold." in plain["text"]
    assert "News" not in plain["text"]  # the subject is not repeated as a heading


def test_a_plain_layout_message_written_as_text_keeps_its_line_breaks_and_is_escaped(api, resend_fake):
    api.post(SEND, json=_body(layout="plain", body="One<br>\nTwo\n\nThree"), headers=ADMIN)
    message = resend_fake.batches[0][0]
    assert "<h1" not in message["html"] and "One&lt;br&gt;<br>Two" in message["html"]
    assert message["text"] == "One<br>\nTwo\n\nThree\n"


def test_an_unknown_layout_is_422_and_sends_nothing(api, resend_fake):
    assert api.post(SEND, json=_rich(layout="fancy"), headers=ADMIN).status_code == 422
    assert resend_fake.batches == []


def test_the_layout_is_stored_with_the_message(api, resend_fake, db):
    plain = _send(api, layout="plain")
    default = _send(api)
    assert api.get(f"{HISTORY}/{plain['history_id']}", headers=ADMIN).json()["layout"] == "plain"
    assert api.get(f"{HISTORY}/{default['history_id']}", headers=ADMIN).json()["layout"] == "branded"
    # A record from before the layout was kept reads as the gateway's.
    db.admin_emails.docs[default["history_id"]].pop("layout")
    assert api.get(f"{HISTORY}/{default['history_id']}", headers=ADMIN).json()["layout"] == "branded"


def test_the_preview_is_what_the_send_builds_and_sends_nothing(api, resend_fake, db):
    for layout in ("branded", "plain"):
        preview = api.post(PREVIEW, json={"subject": "News", "html": _rich()["html"], "layout": layout}, headers=ADMIN)
        assert preview.status_code == 200, preview.text
        api.post(SEND, json=_rich(layout=layout), headers=ADMIN)
        sent = resend_fake.batches[-1][0]
        body = preview.json()
        assert body["layout"] == layout and body["subject"] == "News"
        assert body["html"] == sent["html"] and body["text"] == sent["text"]
    assert len(resend_fake.batches) == 2  # the two sends, none from a preview
    assert len(db.admin_emails.docs) == 2 and resend_fake.usage_calls == 2


def test_the_preview_sanitizes_and_takes_plain_text_too(api, resend_fake):
    dirty = api.post(PREVIEW, json={"subject": "x", "html": '<p onclick="a()">Hi</p><script>bad()</script>'}, headers=ADMIN)
    assert dirty.status_code == 200
    assert "onclick" not in dirty.json()["html"] and "bad()" not in dirty.json()["html"]
    text = api.post(PREVIEW, json={"subject": "x", "body": "A\n\nB"}, headers=ADMIN)
    assert "A" in text.json()["html"] and text.json()["text"] == "A\n\nB\n"


def test_a_preview_without_a_subject_says_so_and_one_without_a_message_is_422(api, resend_fake):
    blank = api.post(PREVIEW, json={"subject": "  ", "body": "Hi"}, headers=ADMIN)
    assert blank.status_code == 200 and blank.json()["subject"] == "(no subject)"
    assert "(no subject)" in blank.json()["html"]
    for payload in ({"subject": "x"}, {"subject": "x", "html": " "}, {"subject": "x", "html": "<script>1</script>"}):
        assert api.post(PREVIEW, json=payload, headers=ADMIN).status_code == 422


@pytest.mark.parametrize(
    "headers,status",
    [(token_for("staff-1", Role.STAFF), 200), (token_for("u-1", Role.USER), 403), ({}, 401)],
)
def test_the_preview_is_for_admin_and_staff(api, resend_fake, headers, status):
    assert api.post(PREVIEW, json={"subject": "x", "body": "Hi"}, headers=headers).status_code == status
