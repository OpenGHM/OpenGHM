"""An admin edits a user's name and organization (PATCH /users/{id}) and
deletes an account (DELETE /users/{id}), with the guards that keep the system
from losing its last admin or a running job's owner."""

from __future__ import annotations

from app.core.roles import Role

from route_helpers import make_job, make_user, token_for

ADMIN = token_for("admin", Role.ADMIN)


def _admin(db):
    db.users.docs["admin"] = make_user("admin", Role.ADMIN)


def test_an_admin_fixes_a_name_and_clears_an_organization(auth_client, db):
    _admin(db)
    db.users.docs["alice"] = make_user("alice")
    db.users.docs["alice"]["organization"] = "Old Lab"

    response = auth_client.patch(
        "/api/v1/users/alice",
        json={"name": "  Alice Smith ", "organization": "  "},
        headers=ADMIN,
    )
    assert response.status_code == 200
    assert response.json()["name"] == "Alice Smith"
    assert response.json()["organization"] is None
    assert db.users.docs["alice"]["name"] == "Alice Smith"
    assert db.users.docs["alice"]["organization"] is None


def test_a_blank_name_is_refused(auth_client, db):
    _admin(db)
    db.users.docs["alice"] = make_user("alice")
    for bad in ("   ", None):
        response = auth_client.patch("/api/v1/users/alice", json={"name": bad}, headers=ADMIN)
        assert response.status_code == 422
    assert db.users.docs["alice"]["name"] == "alice"


def test_staff_cannot_edit_or_delete(auth_client, db):
    db.users.docs["staff"] = make_user("staff", Role.STAFF)
    db.users.docs["alice"] = make_user("alice")
    staff = token_for("staff", Role.STAFF)
    assert auth_client.patch("/api/v1/users/alice", json={"name": "X"}, headers=staff).status_code == 403
    assert auth_client.delete("/api/v1/users/alice", headers=staff).status_code == 403
    assert "alice" in db.users.docs


def test_an_admin_deletes_an_account_and_it_is_audited(auth_client, db):
    _admin(db)
    db.users.docs["alice"] = make_user("alice")
    db.jobs.docs["job-1"] = make_job("job-1", "alice", "COMPLETED")

    response = auth_client.delete("/api/v1/users/alice", headers=ADMIN)
    assert response.status_code == 204
    assert "alice" not in db.users.docs
    # What she made stays.
    assert "job-1" in db.jobs.docs

    [event] = [e for e in db.audit_events.docs.values() if e["action"] == "user_deleted"]
    assert event["actor_id"] == "admin" and event["target_id"] == "alice"
    assert event["detail"]["email"] == "alice@example.org"


def test_delete_is_refused_for_self_the_last_admin_and_a_running_job(auth_client, db):
    _admin(db)
    db.users.docs["alice"] = make_user("alice")
    db.jobs.docs["job-1"] = make_job("job-1", "alice", "RUNNING")

    assert auth_client.delete("/api/v1/users/admin", headers=ADMIN).status_code == 400
    assert auth_client.delete("/api/v1/users/alice", headers=ADMIN).status_code == 409
    assert auth_client.delete("/api/v1/users/nobody", headers=ADMIN).status_code == 404

    db.users.docs["root"] = make_user("root", Role.ADMIN, is_active=False)
    # An inactive admin does not count, so the only active admin is the caller:
    # deleting a second, active admin is allowed, deleting the last one is not.
    db.users.docs["admin2"] = make_user("admin2", Role.ADMIN)
    assert auth_client.delete("/api/v1/users/admin2", headers=ADMIN).status_code == 204
    assert "alice" in db.users.docs


def test_an_admin_changes_an_address_and_it_starts_unverified(auth_client, db):
    _admin(db)
    db.users.docs["alice"] = make_user("alice")
    db.users.docs["alice"]["verify_token_hash"] = "h"

    response = auth_client.patch(
        "/api/v1/users/alice", json={"email": "Alice.New@Example.org"}, headers=ADMIN
    )
    assert response.status_code == 200
    alice = db.users.docs["alice"]
    assert alice["email"] == "alice.new@example.org"
    assert alice["email_verified"] is False
    assert "verify_token_hash" not in alice
    [event] = [e for e in db.audit_events.docs.values() if e["action"] == "user_admin_updated"]
    assert event["detail"]["previous_email"] == "alice@example.org"


def test_an_address_in_use_or_malformed_is_refused(auth_client, db):
    _admin(db)
    db.users.docs["alice"] = make_user("alice")
    db.users.docs["bob"] = make_user("bob")
    taken = auth_client.patch("/api/v1/users/alice", json={"email": "bob@example.org"}, headers=ADMIN)
    assert taken.status_code == 409
    bad = auth_client.patch("/api/v1/users/alice", json={"email": "nope"}, headers=ADMIN)
    assert bad.status_code == 422
    assert db.users.docs["alice"]["email"] == "alice@example.org"


def test_the_user_list_refuses_a_page_number_mongo_cannot_skip_to(auth_client, db):
    _admin(db)
    for page in ("99999999999999999999", "9223372036854775807", "1000001"):
        assert auth_client.get("/api/v1/users", params={"page": page}, headers=ADMIN).status_code == 422
    assert auth_client.get("/api/v1/users", params={"page": "1000000"}, headers=ADMIN).status_code == 200


def test_a_null_role_active_flag_or_run_permission_is_refused_and_changes_nothing(auth_client, db):
    _admin(db)
    db.users.docs["alice"] = make_user("alice")
    before = dict(db.users.docs["alice"])

    for field in ("role", "is_active", "can_run_simulations"):
        response = auth_client.patch("/api/v1/users/alice", json={field: None}, headers=ADMIN)
        assert response.status_code == 422, field
    assert db.users.docs["alice"] == before


# ---- input hardening ---------------------------------------------------------------


def test_an_admin_edit_refuses_control_characters_in_a_name_or_organization(auth_client, db):
    _admin(db)
    db.users.docs["alice"] = make_user("alice")
    for field in ("name", "organization"):
        for bad in ("Al\x00ice", "Al\x07ice", "Al\nice", "Al\x7fice"):
            r = auth_client.patch("/api/v1/users/alice", json={field: bad}, headers=ADMIN)
            assert r.status_code == 422, (field, bad)
    assert db.users.docs["alice"]["name"] == "alice"


def test_an_admin_edit_takes_only_json_booleans(auth_client, db):
    _admin(db)
    db.users.docs["alice"] = make_user("alice")
    for field in ("is_active", "can_run_simulations"):
        for bad in ("yes", "1", 1, "true"):
            r = auth_client.patch("/api/v1/users/alice", json={field: bad}, headers=ADMIN)
            assert r.status_code == 422, (field, bad)
    for bad in ("true", 1):
        r = auth_client.patch("/api/v1/users/alice", json={"email_verified": bad}, headers=ADMIN)
        assert r.status_code == 422, bad
    assert db.users.docs["alice"]["is_active"] is True
    r = auth_client.patch(
        "/api/v1/users/alice", json={"can_run_simulations": True, "email_verified": True}, headers=ADMIN
    )
    assert r.status_code == 200
    assert r.json()["can_run_simulations"] is True


def test_the_user_list_survives_one_stored_email_that_is_not_an_address(auth_client, db):
    _admin(db)
    db.users.docs["alice"] = make_user("alice")
    db.users.docs["broken"] = make_user("broken")
    db.users.docs["broken"]["email"] = "not an address"

    r = auth_client.get("/api/v1/users", headers=ADMIN)

    assert r.status_code == 200
    assert {u["id"]: u["email"] for u in r.json()["items"]}["broken"] == "not an address"
    assert r.json()["total_count"] == 3


def test_the_user_list_can_show_only_those_awaiting_approval(auth_client, db):
    _admin(db)
    db.users.docs["new"] = make_user("new")  # no flag at all, like a legacy document
    db.users.docs["off"] = make_user("off", can_run_simulations=False)
    db.users.docs["on"] = make_user("on", can_run_simulations=True)
    db.users.docs["staff"] = make_user("staff", Role.STAFF)
    db.users.docs["guest"] = make_user("guest", Role.GUEST)

    r = auth_client.get("/api/v1/users", params={"awaiting_approval": "true"}, headers=ADMIN)

    assert r.status_code == 200
    assert {u["id"] for u in r.json()["items"]} == {"new", "off"}
    assert r.json()["total_count"] == 2
    # Without the filter every account is listed.
    assert auth_client.get("/api/v1/users", headers=ADMIN).json()["total_count"] == 6


def test_awaiting_approval_matches_no_other_role(auth_client, db):
    _admin(db)
    db.users.docs["new"] = make_user("new")
    for role in ("admin", "staff", "guest"):
        r = auth_client.get(
            "/api/v1/users", params={"awaiting_approval": "true", "role": role}, headers=ADMIN
        )
        assert r.status_code == 200
        assert r.json()["items"] == []
        assert r.json()["total_pages"] == 1
    r = auth_client.get(
        "/api/v1/users", params={"awaiting_approval": "true", "role": "user"}, headers=ADMIN
    )
    assert [u["id"] for u in r.json()["items"]] == ["new"]


def test_a_deactivated_account_is_not_awaiting_approval(auth_client, db):
    _admin(db)
    db.users.docs["new"] = make_user("new")
    db.users.docs["gone"] = make_user("gone", is_active=False)
    r = auth_client.get("/api/v1/users", params={"awaiting_approval": "true"}, headers=ADMIN)
    assert [u["id"] for u in r.json()["items"]] == ["new"]
    r = auth_client.get(
        "/api/v1/users", params={"awaiting_approval": "true", "is_active": "false"}, headers=ADMIN
    )
    assert r.json()["items"] == []


def test_a_guest_cannot_be_permitted_to_run_and_losing_user_drops_the_grant(auth_client, db):
    _admin(db)
    db.users.docs["g"] = make_user("g", Role.GUEST)
    r = auth_client.patch("/api/v1/users/g", json={"can_run_simulations": True}, headers=ADMIN)
    assert r.status_code == 400
    r = auth_client.patch(
        "/api/v1/users/g", json={"role": "guest", "can_run_simulations": True}, headers=ADMIN
    )
    assert r.status_code == 400
    assert not db.users.docs["g"].get("can_run_simulations")
    # Promoting and permitting in one request is fine.
    r = auth_client.patch(
        "/api/v1/users/g", json={"role": "user", "can_run_simulations": True}, headers=ADMIN
    )
    assert r.status_code == 200 and r.json()["can_run_simulations"] is True
    # Demoting to guest clears the grant, so a later promotion needs a new decision.
    r = auth_client.patch("/api/v1/users/g", json={"role": "guest"}, headers=ADMIN)
    assert r.status_code == 200 and r.json()["can_run_simulations"] is False
    r = auth_client.patch("/api/v1/users/g", json={"role": "user"}, headers=ADMIN)
    assert r.json()["can_run_simulations"] is False
