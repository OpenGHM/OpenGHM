"""POST /auth/refresh spends a refresh token atomically: of N parallel refreshes
with the same token exactly one wins, and one that races a logout loses."""

from __future__ import annotations

import asyncio

import httpx
import pytest
from fastapi import FastAPI
from route_helpers import make_user

from app.api.v1 import auth as auth_router
from app.core import sessions


@pytest.fixture
def signed_in(auth_client, db):
    db.users.docs["u1"] = make_user("u1")
    session_id, raw = asyncio.run(sessions.create_session("u1", "ua"))
    return session_id, raw


def test_a_refresh_rotates_once_and_the_spent_token_is_refused(auth_client, signed_in):
    _, raw = signed_in
    first = auth_client.post("/api/v1/auth/refresh", json={"refresh_token": raw})
    assert first.status_code == 200
    assert first.json()["refresh_token"] != raw
    assert auth_client.post("/api/v1/auth/refresh", json={"refresh_token": raw}).status_code == 401
    again = auth_client.post(
        "/api/v1/auth/refresh", json={"refresh_token": first.json()["refresh_token"]}
    )
    assert again.status_code == 200


def test_parallel_refreshes_with_one_token_yield_exactly_one_200(auth_client, db, signed_in):
    _, raw = signed_in
    app = FastAPI()
    app.include_router(auth_router.router, prefix="/api/v1")

    async def burst() -> list[int]:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://t") as c:
            responses = await asyncio.gather(
                *[c.post("/api/v1/auth/refresh", json={"refresh_token": raw}) for _ in range(12)]
            )
        return [r.status_code for r in responses]

    codes = asyncio.run(burst())
    assert sorted(codes) == [200] + [401] * 11


def test_a_refresh_after_logout_is_refused(auth_client, db, signed_in):
    session_id, raw = signed_in
    asyncio.run(sessions.revoke_session(session_id))
    assert auth_client.post("/api/v1/auth/refresh", json={"refresh_token": raw}).status_code == 401


def test_an_expired_token_is_refused(auth_client, db, signed_in):
    session_id, raw = signed_in
    from datetime import timedelta

    db.refresh_tokens.docs[session_id]["expires_at"] -= timedelta(days=400)
    assert auth_client.post("/api/v1/auth/refresh", json={"refresh_token": raw}).status_code == 401


def test_rotating_a_revoked_session_in_place_is_none(auth_client, db, signed_in):
    session_id, _ = signed_in
    asyncio.run(sessions.revoke_session(session_id))
    assert asyncio.run(sessions.rotate_session(session_id)) is None
