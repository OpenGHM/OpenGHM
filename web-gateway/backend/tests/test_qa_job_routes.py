"""Job routes, as a QA pass found them: concurrent edits of different `about` keys, a copy's name past its
limit, a name of spaces, the status filter, a submit beside a running test, a delete that lost a race.

The route and the real auth dependencies against the in-memory Mongo (tests/conftest.py).
"""

from __future__ import annotations

import copy

import pytest

from app.api.v1 import jobs as jobs_router
from app.models.job import MAX_ABOUT_NAME_LENGTH

from route_helpers import make_job, make_user, token_for

OWNER = "owner"
HEADERS = token_for(OWNER)
URL = "/api/v1/jobs/job-1"


@pytest.fixture(autouse=True)
def owner(db):
    db.users.docs[OWNER] = make_user(OWNER, can_run_simulations=True)


@pytest.fixture
def draft(db):
    db.jobs.docs["job-1"] = make_job("job-1", OWNER, "DRAFT")
    return db.jobs.docs["job-1"]


def _patch(client, **body):
    return client.patch(URL, json=body, headers=HEADERS)


def _stale_read(monkeypatch, doc: dict) -> None:
    """The next reads of the draft see `doc`, the draft as an earlier request read it: two requests that
    overlap read the same document before either writes."""
    old = copy.deepcopy(doc)

    async def stale(job_id, user, scope=None):
        return copy.deepcopy(old)

    monkeypatch.setattr(jobs_router, "_get_job_for", stale)


# ---- 4. lost updates ----------------------------------------------------------------------------------------


def test_two_edits_of_different_about_keys_that_overlap_both_survive(client, db, draft, monkeypatch):
    assert _patch(client, about={"description": "d"}).status_code == 200
    before = copy.deepcopy(db.jobs.docs["job-1"])
    assert _patch(client, about={"name": "Basin"}).status_code == 200
    _stale_read(monkeypatch, before)  # the second request read the draft before the first wrote
    assert _patch(client, about={"keywords": ["x"]}).status_code == 200
    assert db.jobs.docs["job-1"]["about"] == {"description": "d", "name": "Basin", "keywords": ["x"]}


def test_a_key_sent_as_null_is_removed_and_only_it(client, db, draft, monkeypatch):
    _patch(client, about={"name": "Basin", "description": "d"})
    before = copy.deepcopy(db.jobs.docs["job-1"])
    _patch(client, about={"license": "MIT"})
    _stale_read(monkeypatch, before)
    response = _patch(client, about={"description": None})
    assert response.status_code == 200
    assert db.jobs.docs["job-1"]["about"] == {"name": "Basin", "license": "MIT"}


def test_the_whole_block_is_still_cleared_by_null_and_started_by_a_first_edit(client, db, draft):
    assert db.jobs.docs["job-1"]["about"] is None
    assert _patch(client, about={"name": "Basin"}).status_code == 200
    assert db.jobs.docs["job-1"]["about"] == {"name": "Basin"}
    assert _patch(client, about=None).status_code == 200
    assert db.jobs.docs["job-1"]["about"] is None
    _patch(client, about={"name": "Basin"})
    assert _patch(client, about={"name": None}).json()["about"] is None  # nothing left of it: the block is cleared
    assert db.jobs.docs["job-1"]["about"] is None


def test_the_merged_block_is_still_validated(client, db, draft):
    _patch(client, about={"name": "Basin"})
    response = _patch(client, about={"tags": ["not-a-tag"]})
    assert response.status_code == 422
    assert db.jobs.docs["job-1"]["about"] == {"name": "Basin"}


# ---- 5. duplicate -------------------------------------------------------------------------------------------


def test_a_copy_of_a_name_at_the_limit_stays_within_it(client, db, draft):
    draft["about"] = {"name": "n" * MAX_ABOUT_NAME_LENGTH}
    response = client.post(f"{URL}/duplicate", headers=HEADERS)
    assert response.status_code in (200, 201), response.text
    name = response.json()["about"]["name"]
    assert len(name) == MAX_ABOUT_NAME_LENGTH and name.endswith(" (copy)")
    # a patch of the copy with its own name is valid: the limit is the one a name may have
    copy_id = response.json()["id"]
    assert client.patch(f"/api/v1/jobs/{copy_id}", json={"about": {"name": name}}, headers=HEADERS).status_code == 200


def test_a_short_name_gets_the_suffix_whole(client, db, draft):
    draft["about"] = {"name": "River basin"}
    assert client.post(f"{URL}/duplicate", headers=HEADERS).json()["about"]["name"] == "River basin (copy)"


# ---- 6. about text of spaces --------------------------------------------------------------------------------


@pytest.mark.parametrize("about", [
    {"name": "   "}, {"name": "\t\n"}, {"description": "  "}, {"keywords": ["ok", "  "]}, {"creator": [{"name": " "}]},
])
def test_an_about_text_of_spaces_is_refused_like_an_empty_one(client, db, draft, about):
    assert _patch(client, about=about).status_code == 422
    assert db.jobs.docs["job-1"]["about"] is None


def test_an_about_text_is_kept_without_the_spaces_around_it(client, db, draft):
    assert _patch(client, about={"name": "  Basin  ", "keywords": [" a ", "b"]}).status_code == 200
    assert db.jobs.docs["job-1"]["about"] == {"name": "Basin", "keywords": ["a", "b"]}


# ---- 7. the status filter -----------------------------------------------------------------------------------


def test_the_status_filter_is_case_insensitive_and_trimmed(client, db, draft):
    db.jobs.docs["job-2"] = make_job("job-2", OWNER, "COMPLETED")
    for value in ("draft", "DRAFT", " Draft ", "%20draft%20"):
        response = client.get("/api/v1/jobs", params={"status": value.replace("%20", " ")}, headers=HEADERS)
        assert response.status_code == 200 and [i["id"] for i in response.json()["items"]] == ["job-1"]
    assert client.get("/api/v1/jobs", params={"status": "active"}, headers=HEADERS).status_code == 200
    assert client.get("/api/v1/jobs", params={"status": ""}, headers=HEADERS).json()["total_count"] == 2


@pytest.mark.parametrize("value", ["nonsense", "draft completed", "DRAFT,COMPLETED", "run ning"])
def test_an_unknown_status_is_a_422_not_an_empty_list(client, db, draft, value):
    response = client.get("/api/v1/jobs", params={"status": value}, headers=HEADERS)
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "invalid_status"


# ---- 8. a submit beside a test ------------------------------------------------------------------------------


def test_a_submit_while_a_test_run_is_going_is_a_409_and_changes_nothing(client, db, draft):
    draft["test_run"] = {"state": "testing", "attempts": 1, "sim_id": "test-1"}
    before = copy.deepcopy(db.jobs.docs["job-1"])
    response = client.post(f"{URL}/submit", headers=HEADERS)
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert detail["code"] == "test_run_active" and "Cancel" in detail["message"]
    assert db.jobs.docs["job-1"] == before


# ---- 11. a delete that lost a race ---------------------------------------------------------------------------


def test_the_loser_of_two_deletes_is_told_the_draft_is_gone(client, db, draft, monkeypatch):
    before = copy.deepcopy(db.jobs.docs["job-1"])
    assert client.delete(URL, headers=HEADERS).status_code == 204
    _stale_read(monkeypatch, before)  # the other request read it before the first deleted it
    response = client.delete(URL, headers=HEADERS)
    assert response.status_code == 404


def test_a_delete_of_a_draft_a_submit_claimed_is_still_a_409(client, db, draft, monkeypatch):
    before = copy.deepcopy(db.jobs.docs["job-1"])
    db.jobs.docs["job-1"]["status"] = "PENDING"
    _stale_read(monkeypatch, before)
    response = client.delete(URL, headers=HEADERS)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "job_changed"


def test_a_copy_of_a_copy_counts_up_instead_of_piling_suffixes(client, db, draft):
    for source, expected in (("River basin (copy)", "River basin (copy 2)"), ("River basin (copy 2)", "River basin (copy 3)")):
        draft["about"] = {"name": source}
        assert client.post(f"{URL}/duplicate", headers=HEADERS).json()["about"]["name"] == expected
