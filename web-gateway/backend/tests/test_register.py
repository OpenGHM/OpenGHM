"""POST /auth/register creates the account and starts no session: the form
sends the user to sign in, and that sign-in is the device's one session.

Runs the real route against the fake Mongo (tests/conftest.py).
"""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.testclient import TestClient

from app.api.v1 import auth as auth_router
from app.core import sessions
from app.core.validation_errors import request_validation_handler


@pytest.fixture
def auth_client(db, monkeypatch) -> TestClient:
    for module in (auth_router, sessions):
        monkeypatch.setattr(module, "get_db", lambda: db)

    async def recaptcha_ok(token):
        return True

    async def no_email(*args, **kwargs):
        return None

    monkeypatch.setattr(auth_router, "verify_recaptcha", recaptcha_ok)
    monkeypatch.setattr(auth_router, "_send_verification_email", no_email)
    app = FastAPI()
    app.add_exception_handler(RequestValidationError, request_validation_handler)
    app.include_router(auth_router.router, prefix="/api/v1")
    return TestClient(app)


def test_register_creates_the_account_and_no_session(auth_client, db):
    response = auth_client.post(
        "/api/v1/auth/register",
        json={
            "email": "new@example.org",
            "password": "a-long-password-1",
            "name": "New Person",
        },
        headers={"User-Agent": "node"},
    )
    assert response.status_code == 201, response.text
    assert response.json() == {"status": "registered", "email": "new@example.org"}
    assert [u["email"] for u in db.users.docs.values()].count("new@example.org") == 1
    assert db.refresh_tokens.docs == {}


def _register(client, **fields):
    body = {"email": "new@example.org", "password": "a-long-password-1", "name": "New Person"}
    body.update(fields)
    return client.post("/api/v1/auth/register", json=body)


@pytest.mark.parametrize(
    "fields",
    [
        {"name": ""},
        {"name": "   "},
        {"name": "N" * 101},
        {"name": "a\u0000b"},
        {"name": "\ud800"},
        {"organization": "O" * 201},
        {"organization": "a\nb"},
    ],
)
def test_register_refuses_a_name_or_organization_the_profile_would_refuse(auth_client, db, fields):
    """Registration took any string, so an account could start with a blank or
    5,000-character name, or text Mongo cannot store (a 500)."""
    response = _register(auth_client, **fields)
    assert response.status_code == 422, response.text
    assert db.users.docs == {}


def test_register_stores_the_name_trimmed_and_a_blank_organization_as_none(auth_client, db):
    assert _register(auth_client, name="  Ada Lovelace  ", organization="   ").status_code == 201
    (user,) = db.users.docs.values()
    assert user["name"] == "Ada Lovelace"
    assert user["organization"] is None


@pytest.mark.parametrize(
    "password, ok",
    [("é" * 36, True), ("é" * 37, False), ("a" * 72, True), ("a" * 73, False), ("a" * 100_000, False), ("abc\ud800defgh", False)],
)
def test_a_new_password_is_at_most_72_bytes(auth_client, db, password, ok):
    """bcrypt reads 72 bytes: past that any ending signs in, silently."""
    response = _register(auth_client, password=password)
    assert (response.status_code == 201) is ok, response.text
    if not ok:
        assert response.status_code == 422
        assert db.users.docs == {}


def test_two_submissions_racing_past_the_lookup_get_a_409_not_a_500(auth_client, db, monkeypatch):
    from pymongo.errors import DuplicateKeyError

    async def lost_the_race(doc):
        raise DuplicateKeyError("E11000 duplicate key error: email")

    monkeypatch.setattr(db.users, "insert_one", lost_the_race)
    response = _register(auth_client)
    assert response.status_code == 409, response.text


def test_verify_password_treats_a_lone_surrogate_as_a_wrong_password():
    from app.core.security import hash_password, verify_password

    assert verify_password("abc\ud800defgh", hash_password("abcdefgh")) is False


# ---- the administrators are told ------------------------------------------------


@pytest.fixture
def sent(monkeypatch) -> list[tuple[str, object]]:
    out: list[tuple[str, object]] = []

    async def capture(to, email):
        out.append((to, email))

    monkeypatch.setattr(auth_router, "send_email", capture)
    return out


def _register(client, **over):
    body = {
        "email": "ada@example.org",
        "name": "Ada Lovelace",
        "password": "correct-horse-battery-1",
        "organization": "Analytical Engines",
        "recaptcha_token": "t",
    }
    return client.post("/api/v1/auth/register", json={**body, **over})


def test_registering_tells_the_administrators(auth_client, db, sent, monkeypatch):
    monkeypatch.setattr(auth_router.settings, "ADMIN_NOTIFY_EMAIL", "admin@openghm.org")
    monkeypatch.setattr(auth_router.settings, "FRONTEND_URL", "https://dev.openghm.org")
    assert _register(auth_client).status_code == 201
    [(to, email)] = sent
    user_id = next(iter(db.users.docs))
    assert to == "admin@openghm.org"
    assert "ada@example.org" in email.subject
    assert "Ada Lovelace" in email.text and "Analytical Engines" in email.text
    assert f"https://dev.openghm.org/admin/users/{user_id}" in email.text


def test_nobody_is_told_when_the_notice_is_switched_off(auth_client, sent, monkeypatch):
    monkeypatch.setattr(auth_router.settings, "ADMIN_NOTIFY_EMAIL", "")
    assert _register(auth_client).status_code == 201
    assert sent == []


def test_a_refused_registration_tells_nobody(auth_client, db, sent, monkeypatch):
    monkeypatch.setattr(auth_router.settings, "ADMIN_NOTIFY_EMAIL", "admin@openghm.org")
    assert _register(auth_client).status_code == 201
    sent.clear()
    assert _register(auth_client).status_code != 201  # the address is taken
    assert sent == []


def test_a_comma_separated_notice_address_list_mails_each_address(auth_client, sent, monkeypatch):
    monkeypatch.setattr(
        auth_router.settings, "ADMIN_NOTIFY_EMAIL", " a@openghm.org, ,b@openghm.org ,"
    )
    assert _register(auth_client).status_code == 201
    assert [to for to, _ in sent if to.endswith("@openghm.org")] == ["a@openghm.org", "b@openghm.org"]
