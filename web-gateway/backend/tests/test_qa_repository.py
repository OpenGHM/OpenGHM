"""Repository routes, as a QA pass found them: an inverted year range, a path or cursor the bucket cannot
answer, the cache headers of a published snapshot's output.

Fixtures are those of tests/test_tree_browse.py (the fake bucket and the repository routes) and of
tests/test_wbm_output.py (the Anvil that answers the toolkit).
"""

from __future__ import annotations

import pytest

from app.api.v1 import repository as repository_router

from test_tree_browse import (  # noqa: F401  (fixtures shared with the tree tests)
    MODEL_INPUT_ID,
    SNAPSHOT_ID,
    bucket,
    files_url,
    http,
    mongo,
)

REPO = "/api/v1/repository"


# ---- 12. an inverted year range -------------------------------------------------------------------------


@pytest.mark.parametrize("path", ["/catalogue", "/datasets"])
def test_a_range_of_years_that_ends_before_it_starts_is_a_422(http, monkeypatch, path):
    async def none():
        return []

    monkeypatch.setattr(repository_router, "_load_catalogue", none)
    monkeypatch.setattr(repository_router, "_load_all_datasets", none)
    response = http.get(f"{REPO}{path}", params={"year_start": 2010, "year_end": 2000})
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "invalid_year_range"
    # equal years, or one end alone, are ranges
    assert http.get(f"{REPO}{path}", params={"year_start": 2000, "year_end": 2000}).status_code == 200
    assert http.get(f"{REPO}{path}", params={"year_start": 2010}).status_code == 200
    assert http.get(f"{REPO}{path}", params={"year_end": 2000}).status_code == 200


def test_a_resolution_range_that_ends_finer_than_it_starts_is_a_422(http, monkeypatch):
    async def none():
        return []

    monkeypatch.setattr(repository_router, "_load_catalogue", none)
    response = http.get(f"{REPO}/catalogue", params={"spatial_res_min": 5, "spatial_res_max": 1})
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "invalid_resolution_range"
    assert http.get(f"{REPO}/catalogue", params={"spatial_res_min": 1, "spatial_res_max": 1}).status_code == 200
    assert http.get(f"{REPO}/catalogue", params={"spatial_res_min": 5}).status_code == 200


# ---- 13. a path or cursor the bucket cannot answer ----------------------------------------------------------

#: a C0 control, DEL, a C1 control, the two non-characters, each as it arrives in a query string
UNSENDABLE = ["a%01b", "a%0Bb", "a%7Fb", "a%C2%85b", "a%C2%80b", "a%EF%BF%BEb", "a%EF%BF%BFb", "a%0Ab"]


@pytest.mark.parametrize("bad", UNSENDABLE)
@pytest.mark.parametrize("route", ["", "/folder"])
def test_a_folder_path_with_a_control_character_is_a_422_before_the_bucket_is_asked(http, bucket, bad, route):
    response = http.get(f"{files_url('datasets', SNAPSHOT_ID)}{route}?path={bad}")
    assert response.status_code == 422, response.text
    assert response.json()["detail"]["code"] == "invalid_path"
    assert bucket.calls == []


@pytest.mark.parametrize("bad", UNSENDABLE)
def test_a_cursor_with_a_control_character_is_a_422_before_the_bucket_is_asked(http, bucket, bad):
    response = http.get(f"{files_url('model-inputs', MODEL_INPUT_ID)}?cursor={bad}")
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "invalid_path"
    assert bucket.calls == []


@pytest.mark.parametrize("bad", ["a\x01b", "a\x85b", "a\x7fb", "a￾b"])
def test_an_archive_request_with_such_a_folder_or_name_is_a_422(http, bucket, bad):
    url = f"{files_url('datasets', SNAPSHOT_ID)}/archive"
    assert http.post(url, json={"folder": bad, "names": ["x.nc"]}).status_code == 422
    refused = http.post(url, json={"folder": "", "names": [bad]})
    assert refused.status_code == 422 and refused.json()["detail"]["code"] == "invalid_selection"
    assert bucket.calls == []


def test_an_ordinary_name_with_non_ascii_letters_is_still_a_path(http, bucket):
    root = f"snapshots/{SNAPSHOT_ID}/"
    from test_tree_browse import _xml

    bucket.pages[(f"{root}déjà/", None)] = _xml(f"{root}déjà/", files=[(f"{root}déjà/a.nc", 1)])
    assert http.get(files_url("datasets", SNAPSHOT_ID), params={"path": "déjà"}).status_code == 200
