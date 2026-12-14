"""One password minimum, enforced by the API: registration, a reset link and a
change all refuse a short one with a 422 that names the field and the rule, the
shape the frontend turns into "Password: must be at least 8 characters".
"""

from __future__ import annotations

import pytest
from route_helpers import make_user, token_for

from app.core.security import hash_password, verify_password
from app.models.user import MIN_PASSWORD_LENGTH

CURRENT = "a-long-password-1"
SEVEN = "x" * (MIN_PASSWORD_LENGTH - 1)
EIGHT = "x" * MIN_PASSWORD_LENGTH


def too_short(response, field: str) -> None:
    assert response.status_code == 422, response.text
    (error,) = response.json()["detail"]
    assert error["loc"][-1] == field
    assert error["msg"] == "must be at least 8 characters"


def add_user(db, sub: str = "u1", **over) -> dict:
    doc = make_user(sub)
    doc["password_hash"] = hash_password(CURRENT)
    doc.update(over)
    db.users.docs[sub] = doc
    return doc


def register(auth_client, password: str):
    return auth_client.post(
        "/api/v1/auth/register",
        json={"email": "new@example.org", "password": password, "name": "New Person"},
    )


def test_the_minimum_is_eight():
    assert MIN_PASSWORD_LENGTH == 8


def test_registering_with_a_short_password_is_refused(auth_client, db):
    too_short(register(auth_client, SEVEN), "password")
    assert db.users.docs == {}


def test_registering_with_the_shortest_allowed_password_works(auth_client):
    assert register(auth_client, EIGHT).status_code == 201


def test_a_short_password_staged_on_a_cilogon_account_is_refused(auth_client, db, sent_emails):
    add_user(db, password_hash=None, sso_provider="cilogon", sso_external_id="held", email="new@example.org")
    too_short(register(auth_client, SEVEN), "password")
    assert sent_emails == []
    assert "pending_link" not in db.users.docs["u1"]


@pytest.mark.parametrize("password, status", [(SEVEN, 422), (EIGHT, 200)])
def test_a_reset_link_takes_only_a_long_enough_password(
    auth_client, db, sent_emails, password, status
):
    add_user(db)
    auth_client.post("/api/v1/auth/forgot-password", json={"email": "u1@example.org"})
    token = sent_emails[0][1].text.split("token=")[1].split("&")[0].split()[0]
    response = auth_client.post(
        "/api/v1/auth/reset-password", json={"token": token, "new_password": password}
    )
    assert response.status_code == status, response.text
    if status == 422:
        too_short(response, "new_password")
        assert verify_password(CURRENT, db.users.docs["u1"]["password_hash"])


def test_a_change_to_a_short_password_is_refused_and_keeps_the_old_one(auth_client, db):
    add_user(db)
    response = auth_client.post(
        "/api/v1/auth/change-password",
        json={"current_password": CURRENT, "new_password": SEVEN},
        headers=token_for("u1"),
    )
    too_short(response, "new_password")
    assert verify_password(CURRENT, db.users.docs["u1"]["password_hash"])


def test_a_change_to_the_shortest_allowed_password_works(auth_client, db):
    add_user(db)
    response = auth_client.post(
        "/api/v1/auth/change-password",
        json={"current_password": CURRENT, "new_password": EIGHT},
        headers=token_for("u1"),
    )
    assert response.status_code == 200, response.text


def test_verify_password_refuses_text_longer_than_bcrypt_reads():
    """Any ending past the 72nd byte used to sign in: bcrypt reads only the first 72."""
    stored = hash_password("a" * 72)
    assert verify_password("a" * 72, stored) is True
    assert verify_password("a" * 72 + "b", stored) is False
    assert verify_password("a" * 100, stored) is False


# ---- a profile name: no direction overrides, not only invisible characters ----------------------

import pytest
from pydantic import ValidationError

from app.models.user import UserUpdateRequest


@pytest.mark.parametrize("name", ["\u202eRLO", "a\u2066b", "\u200b", "\u200b \u200c\u2060"])
def test_profile_name_refuses_overrides_and_invisible_only(name):
    with pytest.raises(ValidationError):
        UserUpdateRequest(name=name)


@pytest.mark.parametrize("name", ["مرحبا", "👩‍💻", "می‌خواهم", "李雷"])
def test_profile_name_keeps_rtl_joiners_and_emoji(name):
    assert UserUpdateRequest(name=name).name == name


# ---- a new password is not the current one, and not only whitespace -----------------------------


def test_a_change_to_the_current_password_is_refused_and_says_why(auth_client, db):
    add_user(db)
    response = auth_client.post(
        "/api/v1/auth/change-password",
        json={"current_password": CURRENT, "new_password": CURRENT},
        headers=token_for("u1"),
    )
    assert response.status_code == 400, response.text
    assert response.json()["detail"] == "The new password must be different from the current one"


def test_a_wrong_current_password_is_still_reported_first(auth_client, db):
    add_user(db)
    response = auth_client.post(
        "/api/v1/auth/change-password",
        json={"current_password": "not-the-one-1", "new_password": "not-the-one-1"},
        headers=token_for("u1"),
    )
    assert response.status_code == 401


@pytest.mark.parametrize("blank", [" " * 8, "\t" * 9, "   \n " * 3])
def test_a_password_of_only_whitespace_is_refused_everywhere(auth_client, db, blank):
    add_user(db)
    for response, field in (
        (register(auth_client, blank), "password"),
        (
            auth_client.post(
                "/api/v1/auth/reset-password", json={"token": "t", "new_password": blank}
            ),
            "new_password",
        ),
        (
            auth_client.post(
                "/api/v1/auth/change-password",
                json={"current_password": CURRENT, "new_password": blank},
                headers=token_for("u1"),
            ),
            "new_password",
        ),
    ):
        assert response.status_code == 422, response.text
        (error,) = response.json()["detail"]
        assert error["loc"][-1] == field
        assert error["msg"] == "must not be only whitespace"


def test_a_password_with_spaces_among_other_characters_is_allowed(auth_client):
    assert register(auth_client, "  pass word  ").status_code == 201
