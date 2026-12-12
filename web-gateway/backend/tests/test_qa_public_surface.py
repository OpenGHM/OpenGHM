"""What the anonymous routes say (QA pass): the Community's public answers carry no internal user id, and a
published snapshot's output is cached as the immutable thing it is.

Fixtures are those of tests/test_community.py and tests/test_wbm_output.py.
"""

from __future__ import annotations

from test_community import (  # noqa: F401  (fixtures shared with the community tests)
    ADMIN,
    ADMIN_URL,
    PUBLIC,
    create,
    doc,
    http,
    mongo,
    paragraph,
    publication,
    tutorial,
    workshop,
)
from test_wbm_output import (  # noqa: F401  (fixtures shared with the output tests)
    JOB,
    MAP_QUERY,
    OWNER_HEADERS,
    SERIES_QUERY,
    SNAP,
    SUBSET_QUERY,
    anvil,
    api,
)

# ---- 14. no `updated_by` for the public --------------------------------------------------------------------


def _keys(value):
    """Every key in a JSON answer."""
    if isinstance(value, dict):
        for k, v in value.items():
            yield k
            yield from _keys(v)
    elif isinstance(value, list):
        for item in value:
            yield from _keys(item)


def test_no_public_answer_names_the_account_that_last_saved_it(http):
    create(http, "workshops", workshop("w", body=doc(paragraph("Hello"))))
    create(http, "tutorials", tutorial("t", body=doc(paragraph("Steps"))))
    create(http, "publications", publication())
    news = http.post(
        f"{ADMIN_URL}/news",
        json={"state": "published", "slug": "n", "title": "N", "date": "2026-10-01", "body": doc(paragraph("x"))},
        headers=ADMIN,
    )
    assert news.status_code == 201, news.text
    http.put(f"{ADMIN_URL}/settings", json={"hero_title": "Hello"}, headers=ADMIN)
    for url in (PUBLIC, f"{PUBLIC}/workshops/w", f"{PUBLIC}/tutorials/t", f"{PUBLIC}/news/n"):
        response = http.get(url)
        assert response.status_code == 200, url
        assert "updated_by" not in set(_keys(response.json())), url
        assert "admin-1" not in response.text, url


def test_the_admin_answers_keep_it(http):
    created = create(http, "workshops", workshop("w"))
    assert created["updated_by"] == "admin-1"
    assert http.get(f"{ADMIN_URL}/workshops", headers=ADMIN).json()[0]["updated_by"] == "admin-1"
    assert http.get(f"{ADMIN_URL}/workshops/{created['id']}", headers=ADMIN).json()["updated_by"] == "admin-1"
    assert create(http, "tutorials", tutorial("t"))["updated_by"] == "admin-1"
    assert create(http, "publications", publication())["updated_by"] == "admin-1"
    assert http.put(f"{ADMIN_URL}/settings", json={"hero_title": "Hello"}, headers=ADMIN).json()["updated_by"] == "admin-1"
    assert http.get(f"{ADMIN_URL}/settings", headers=ADMIN).json()["updated_by"] == "admin-1"


# ---- 15. a published snapshot's output is cached, a run's is not ----------------------------------------------

PUBLIC_CACHE = "public, max-age=3600"


def test_every_answer_of_a_published_snapshots_output_has_the_same_public_cache(api, anvil):
    png = api.get(f"{SNAP}/map?{MAP_QUERY}")
    as_json = api.get(f"{SNAP}/map?{MAP_QUERY}&encoding=json")
    series = api.get(f"{SNAP}/series?{SERIES_QUERY}")
    subset = api.get(f"{SNAP}/subset?{SUBSET_QUERY}")
    for response in (png, as_json, series, subset):
        assert response.status_code == 200, response.text
        assert response.headers["cache-control"] == PUBLIC_CACHE


def test_a_runs_output_keeps_its_headers(api, anvil):
    assert api.get(f"{JOB}/map?{MAP_QUERY}", headers=OWNER_HEADERS).headers["cache-control"] == "private, no-cache"
    assert "cache-control" not in api.get(f"{JOB}/map?{MAP_QUERY}&encoding=json", headers=OWNER_HEADERS).headers
    assert "cache-control" not in api.get(f"{JOB}/series?{SERIES_QUERY}", headers=OWNER_HEADERS).headers
    assert api.get(f"{JOB}/subset?{SUBSET_QUERY}", headers=OWNER_HEADERS).headers["cache-control"] == "private, no-store"
