"""Corner cases of what the gateway accepts and stores, found by QA: a profile edit that
leaves the account unable to sign in, a draft holding a value that cannot be read back, run
dates that are not dates, a page number past the database's integers, text too long to keep.
Each is refused at the door (422), and what is already stored is read without a 500."""

from __future__ import annotations

import json
import math
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import repository as repository_router
from app.core.security import hash_password
from app.core.validation_errors import request_validation_handler
from app.models.repository import DatasetResponse, build_envelope
from app.wbm_init import cross_rules

from route_helpers import make_job, make_user, token_for

OWNER = "owner"
HEADERS = token_for(OWNER)
URL = "/api/v1/jobs/job-1"
EXAMPLES = Path(__file__).parents[3] / "schemas" / "snapshot-spec" / "examples"


@pytest.fixture(autouse=True)
def as_main_answers(client, auth_client):
    """The routes answer a validation failure as `main.py` does."""
    from fastapi.exceptions import RequestValidationError

    for c in (client, auth_client):
        c.app.add_exception_handler(RequestValidationError, request_validation_handler)


@pytest.fixture(autouse=True)
def owner(db):
    db.users.docs[OWNER] = make_user(OWNER, can_run_simulations=True)


@pytest.fixture
def draft(db):
    db.jobs.docs["job-1"] = make_job("job-1", OWNER, "DRAFT")
    return db.jobs.docs["job-1"]


def patch(client, **body):
    return client.patch(URL, json=body, headers=HEADERS)


def params(**over) -> dict:
    return {"temporal_range_start": "2000-01-01", "temporal_range_end": "2000-12-31", "variables": ["runoff"], **over}


# ---- 1. PATCH /users/me ----------------------------------------------------------------------


def me(client, **body):
    return client.patch("/api/v1/users/me", json=body, headers=HEADERS)


@pytest.mark.parametrize(
    "body",
    [
        {"name": None},
        {"name": ""},
        {"name": "   "},
        {"name": "x" * 101},
        {"name": "\ud800"},
        {"organization": "x" * 201},
        {"organization": "\udfff"},
    ],
)
def test_a_profile_edit_the_account_could_not_live_with_is_a_422(client, db, body):
    before = dict(db.users.docs[OWNER])
    assert me(client, **body).status_code == 422
    assert db.users.docs[OWNER] == before
    assert client.get("/api/v1/users/me", headers=HEADERS).status_code == 200


def test_a_name_is_stripped_and_an_empty_organization_clears_it(client, db):
    db.users.docs[OWNER]["organization"] = "Purdue"
    response = me(client, name="  Ada Lovelace  ", organization="   ")
    assert response.status_code == 200, response.text
    assert response.json()["name"] == "Ada Lovelace" and response.json()["organization"] is None
    assert db.users.docs[OWNER]["name"] == "Ada Lovelace"
    assert me(client, organization=None).status_code == 200
    assert me(client, name="x" * 100, organization="o" * 200).status_code == 200


@pytest.mark.parametrize("legacy", [{"name": None}, {}])
def test_an_account_with_no_name_still_reads_and_signs_in(auth_client, db, legacy):
    doc = db.users.docs[OWNER]
    doc.pop("name")
    doc.update(legacy, password_hash=hash_password("a-long-password-1"))
    assert auth_client.get("/api/v1/users/me", headers=HEADERS).json()["name"] == OWNER
    login = auth_client.post(
        "/api/v1/auth/login", json={"email": doc["email"], "password": "a-long-password-1"}
    )
    assert login.status_code == 200, login.text
    assert login.json()["user"]["name"] == OWNER
    token = {"Authorization": f"Bearer {login.json()['access_token']}"}
    assert auth_client.get("/api/v1/users/me", headers=token).status_code == 200


# ---- 2. a draft's spatial domain and numbers ---------------------------------------------------


@pytest.mark.parametrize("bad", ["NaN", "Infinity", "-Infinity", "1e999"])
def test_a_non_finite_spatial_domain_is_a_422_and_changes_nothing(client, db, draft, bad):
    raw = '{"parameters": {"temporal_range_start": "2000-01-01", "temporal_range_end": "2000-12-31", '
    raw += '"variables": [], "spatial_domain": {"north": %s, "south": 0, "east": 10, "west": 0}}}' % bad
    response = client.patch(URL, content=raw, headers={**HEADERS, "Content-Type": "application/json"})
    assert response.status_code == 422
    assert "spatial_domain" not in db.jobs.docs["job-1"]["parameters"]
    assert client.get(URL, headers=HEADERS).status_code == 200


@pytest.mark.parametrize(
    "domain",
    [
        {"north": 91, "south": 0, "east": 10, "west": 0},
        {"north": 10, "south": -91, "east": 10, "west": 0},
        {"north": 10, "south": 0, "east": 181, "west": 0},
        {"north": 10, "south": 0, "east": 10, "west": -181},
    ],
)
def test_a_box_outside_the_globe_is_a_422(client, draft, domain):
    assert patch(client, parameters=params(spatial_domain=domain)).status_code == 422


def test_a_box_over_the_antimeridian_is_kept(client, db, draft):
    domain = {"north": 60, "south": 30, "east": -170, "west": 170}
    response = patch(client, parameters=params(spatial_domain=domain))
    assert response.status_code == 200, response.text
    assert db.jobs.docs["job-1"]["parameters"]["spatial_domain"] == domain


def test_a_draft_already_holding_nan_still_lists_and_reads_and_duplicates(client, db, draft):
    draft["parameters"]["spatial_domain"] = {"north": math.nan, "south": 0, "east": math.inf, "west": 0}
    listed = client.get("/api/v1/jobs", headers=HEADERS)
    assert listed.status_code == 200, listed.text
    assert listed.json()["items"][0]["parameters"]["spatial_domain"] is None
    assert client.get(URL, headers=HEADERS).status_code == 200
    assert client.post(f"{URL}/duplicate", headers=HEADERS).status_code in (200, 201)


# ---- 3. a draft deleted under an edit ----------------------------------------------------------


def test_a_draft_deleted_between_the_write_and_the_read_is_a_404(client, db, draft, monkeypatch):
    real = db.jobs.update_one

    async def update_then_delete(*args, **kwargs):
        result = await real(*args, **kwargs)
        db.jobs.docs.pop("job-1", None)
        return result

    monkeypatch.setattr(db.jobs, "update_one", update_then_delete)
    assert patch(client, slug="renamed").status_code == 404


# ---- 4. run period -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad",
    ["abc", "2001-02-29", "２００５-12-31", " 2000-01-01 ", "2000-01-01T00:00:00", "2000-1-1", "0000-01-01", "20000101"],
)
@pytest.mark.parametrize("end", [False, True])
def test_a_run_date_that_is_not_a_date_is_a_422(client, db, draft, bad, end):
    key = "temporal_range_end" if end else "temporal_range_start"
    assert patch(client, parameters=params(**{key: bad})).status_code == 422
    assert db.jobs.docs["job-1"]["parameters"]["temporal_range_start"] == "2000-01-01"


def test_a_run_date_may_be_empty_or_null_or_out_of_order(client, db, draft):
    assert patch(client, parameters=params(temporal_range_start="", temporal_range_end=None)).status_code == 200
    assert db.jobs.docs["job-1"]["parameters"]["temporal_range_end"] == ""
    ok = patch(client, parameters=params(temporal_range_start="2005-01-01", temporal_range_end="2000-12-31"))
    assert ok.status_code == 200, ok.text
    assert patch(client, parameters=params(temporal_range_start="2004-02-29")).status_code == 200


def test_the_checks_hold_the_run_dates_to_the_same_rule(db, monkeypatch):
    monkeypatch.setattr(repository_router, "get_db", lambda: db)
    app = FastAPI()
    app.include_router(repository_router.router, prefix="/api/v1")
    api = TestClient(app)
    for url in ("/api/v1/repository/datasets/ds-1/checks", "/api/v1/repository/wbm-code/23.9.0/checks"):
        response = api.post(url, json={"parameters": params(temporal_range_end="2001-02-29")}, headers=HEADERS)
        assert response.status_code == 422, url


# ---- 5. a run to the end of time ----------------------------------------------------------------


@pytest.mark.parametrize("monthly", [False, True])
def test_a_window_to_9999_does_not_overflow(monthly):
    from datetime import date

    span = cross_rules.Span(date(2000, 1, 1), date(9999, 12, 31), "Spinup.Start", "MT_Code_Name.Run_End")
    dates = cross_rules.Window((span,), monthly, False, False).dates()
    assert dates[0] == date(2000, 1, 1) and 1000 < len(dates) <= cross_rules.MAX_SPAN_DATES


# ---- 6. page -------------------------------------------------------------------------------------


@pytest.mark.parametrize("path", ["/api/v1/jobs"])
def test_a_page_past_the_databases_integers_is_a_422(client, path):
    assert client.get(f"{path}?page=99999999999999999999", headers=HEADERS).status_code == 422
    assert client.get(f"{path}?page=1000001", headers=HEADERS).status_code == 422
    assert client.get(f"{path}?page=1000000", headers=HEADERS).status_code == 200


@pytest.mark.parametrize("path", ["catalogue", "datasets", "model-inputs"])
def test_a_repository_page_past_the_limit_is_a_422(db, monkeypatch, path):
    monkeypatch.setattr(repository_router, "get_db", lambda: db)
    app = FastAPI()
    app.include_router(repository_router.router, prefix="/api/v1")
    api = TestClient(app)
    assert api.get(f"/api/v1/repository/{path}?page=99999999999999999999").status_code == 422
    assert api.get(f"/api/v1/repository/{path}?page=1000001").status_code == 422


# ---- 7. text limits ------------------------------------------------------------------------------


def test_the_drafts_free_text_is_bounded(client, draft):
    assert patch(client, slug="s" * 201).status_code == 422
    assert patch(client, slug="s" * 200).status_code == 200
    assert patch(client, about={"name": "n" * 301}).status_code == 422
    assert patch(client, about={"name": "n" * 300}).status_code == 200
    assert patch(client, about={"keywords": ["k"] * 51}).status_code == 422
    assert patch(client, about={"keywords": ["k"] * 50}).status_code == 200
    assert client.post("/api/v1/jobs/derive/ds-1", json={"slug": "s" * 201}, headers=HEADERS).status_code == 422


# ---- 8. repository filters ------------------------------------------------------------------------


def test_a_resolution_that_is_not_a_number_is_a_422(db, monkeypatch):
    monkeypatch.setattr(repository_router, "get_db", lambda: db)
    app = FastAPI()
    app.include_router(repository_router.router, prefix="/api/v1")
    api = TestClient(app)
    for path in ("datasets", "catalogue"):
        for name in ("spatial_res_min", "spatial_res_max"):
            for value in ("nan", "inf", "-inf"):
                assert api.get(f"/api/v1/repository/{path}?{name}={value}").status_code == 422


def test_the_datasets_query_is_stripped_like_the_catalogues():
    from app.api.v1.repository import filter_datasets

    data = json.loads((EXAMPLES / "wbm_storage_v2.0.0.json").read_text())
    datasets = [DatasetResponse.from_metadata_json(build_envelope(data))]
    word = datasets[0].about.name.split()[0]
    assert filter_datasets(datasets, q=f"  {word}\n") == datasets
    assert filter_datasets(datasets, q="   ") == datasets
    assert filter_datasets(datasets, q="zzzz-not-there") == []
