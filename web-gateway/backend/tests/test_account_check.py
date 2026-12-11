"""get_current_user checks the account behind an access token (app.core.security):
the session still exists, the account is active, and the role is the document's,
not the token's. The answer is cached per (session, user) for ACCOUNT_CACHE_TTL
seconds in this process; sign-out and admin changes drop this pod's entry.
"""

from __future__ import annotations

import pytest
from route_helpers import make_user

from app.core import security
from app.core.roles import Role

PASSWORD = "a-long-password-1"
ME = "/api/v1/users/me"


@pytest.fixture(autouse=True)
def _cheap_bcrypt(monkeypatch):
    from app.api.v1 import auth as auth_router

    monkeypatch.setattr(auth_router, "verify_password", lambda plain, hashed: plain == PASSWORD)


def add_user(db, sub: str, role: Role = Role.USER, **kw) -> dict:
    doc = make_user(sub, role, **kw)
    doc["password_hash"] = "placeholder"
    db.users.docs[sub] = doc
    return doc


def sign_in(auth_client, sub: str) -> dict:
    response = auth_client.post(
        "/api/v1/auth/login", json={"email": f"{sub}@example.org", "password": PASSWORD}
    )
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def expire_cache() -> None:
    security.reset_account_cache()


def test_a_normal_token_works(auth_client, db):
    add_user(db, "u1")
    headers = sign_in(auth_client, "u1")
    response = auth_client.get(ME, headers=headers)
    assert response.status_code == 200, response.text


def test_a_deactivated_users_existing_token_is_refused(auth_client, db):
    add_user(db, "u1")
    add_user(db, "boss", Role.ADMIN)
    user_headers = sign_in(auth_client, "u1")
    admin_headers = sign_in(auth_client, "boss")
    assert auth_client.get(ME, headers=user_headers).status_code == 200
    off = auth_client.patch("/api/v1/users/u1", json={"is_active": False}, headers=admin_headers)
    assert off.status_code == 200, off.text
    # On this pod the cached entry is dropped at once, and the session is gone.
    assert auth_client.get(ME, headers=user_headers).status_code == 401


def test_a_document_deactivated_behind_the_cache_is_refused_after_the_window(auth_client, db, monkeypatch):
    add_user(db, "u1")
    clock = [1000.0]
    monkeypatch.setattr(security, "_monotonic", lambda: clock[0])
    headers = sign_in(auth_client, "u1")
    assert auth_client.get(ME, headers=headers).status_code == 200
    db.users.docs["u1"]["is_active"] = False
    clock[0] += security.ACCOUNT_CACHE_TTL - 1
    assert auth_client.get(ME, headers=headers).status_code == 200  # still inside the window
    clock[0] += 2
    assert auth_client.get(ME, headers=headers).status_code == 401


def test_a_demoted_admin_loses_the_admin_routes_with_the_old_token(auth_client, db):
    add_user(db, "boss", Role.ADMIN)
    headers = sign_in(auth_client, "boss")
    assert auth_client.get("/api/v1/users", headers=headers).status_code == 200
    db.users.docs["boss"]["role"] = Role.USER.value
    expire_cache()
    assert auth_client.get("/api/v1/users", headers=headers).status_code == 403


def test_a_promoted_user_gains_the_role_with_the_old_token(auth_client, db):
    add_user(db, "u1")
    headers = sign_in(auth_client, "u1")
    assert auth_client.get("/api/v1/users", headers=headers).status_code == 403
    db.users.docs["u1"]["role"] = Role.ADMIN.value
    expire_cache()
    assert auth_client.get("/api/v1/users", headers=headers).status_code == 200


def test_after_logout_the_old_access_token_is_refused(auth_client, db):
    add_user(db, "u1")
    headers = sign_in(auth_client, "u1")
    assert auth_client.get(ME, headers=headers).status_code == 200
    assert auth_client.post("/api/v1/auth/logout", headers=headers).status_code == 204
    assert auth_client.get(ME, headers=headers).status_code == 401


def test_logout_of_one_device_leaves_the_others(auth_client, db):
    add_user(db, "u1")
    first = sign_in(auth_client, "u1")
    second = sign_in(auth_client, "u1")
    auth_client.post("/api/v1/auth/logout", headers=first)
    assert auth_client.get(ME, headers=first).status_code == 401
    assert auth_client.get(ME, headers=second).status_code == 200


def test_a_session_removed_elsewhere_is_refused_after_the_window(auth_client, db):
    add_user(db, "u1")
    headers = sign_in(auth_client, "u1")
    assert auth_client.get(ME, headers=headers).status_code == 200
    db.refresh_tokens.docs.clear()  # another pod revoked it
    assert auth_client.get(ME, headers=headers).status_code == 200  # cached
    expire_cache()
    assert auth_client.get(ME, headers=headers).status_code == 401


def test_a_deleted_account_is_refused(auth_client, db):
    add_user(db, "u1")
    headers = sign_in(auth_client, "u1")
    del db.users.docs["u1"]
    expire_cache()
    assert auth_client.get(ME, headers=headers).status_code == 401


def test_a_token_without_a_session_id_still_needs_an_active_account(auth_client, db):
    from app.core.security import create_access_token

    add_user(db, "u1")
    token = create_access_token(
        {"sub": "u1", "email": "u1@example.org", "role": "user", "name": "u1"}
    )
    headers = {"Authorization": f"Bearer {token}"}
    assert auth_client.get(ME, headers=headers).status_code == 200
    db.users.docs["u1"]["is_active"] = False
    expire_cache()
    assert auth_client.get(ME, headers=headers).status_code == 401
    ghost = create_access_token(
        {"sub": "ghost", "email": "ghost@example.org", "role": "admin", "name": "g"}
    )
    assert auth_client.get(ME, headers={"Authorization": f"Bearer {ghost}"}).status_code == 401


def test_the_cache_spares_the_database_within_the_window(auth_client, db, monkeypatch):
    add_user(db, "u1")
    headers = sign_in(auth_client, "u1")
    reads = {"users": 0, "sessions": 0}
    real_users, real_sessions = db.users.find_one, db.refresh_tokens.find_one

    async def users_find_one(query, **kw):
        if set(query) == {"_id"}:
            reads["users"] += 1
        return await real_users(query, **kw)

    async def sessions_find_one(query, **kw):
        reads["sessions"] += 1
        return await real_sessions(query, **kw)

    monkeypatch.setattr(db.users, "find_one", users_find_one)
    monkeypatch.setattr(db.refresh_tokens, "find_one", sessions_find_one)
    expire_cache()
    for _ in range(5):
        assert auth_client.get(ME, headers=headers).status_code == 200
    # The route itself may read the user document once per call; the check adds
    # one user read and one session read in total, not one per request.
    assert reads["sessions"] == 1
    assert reads["users"] <= 1 + 5


def test_mock_auth_is_untouched(auth_client, db, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "ENVIRONMENT", "development")
    monkeypatch.setattr(settings, "ALLOW_MOCK_AUTH", True)
    response = auth_client.get("/api/v1/users", headers={"X-Mock-Role": "admin"})
    assert response.status_code == 200
