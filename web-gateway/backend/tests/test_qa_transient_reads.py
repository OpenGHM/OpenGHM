"""A read that fails at the bucket for a moment (an expired certificate on one of its addresses, a reset)
costs the datasets it concerns and nothing else, and a save that depends on one is a retryable 503, not a
validation error that blames the draft.

Fixtures are those of tests/test_wbm_switch_on.py (the v2 tutorial linked to the recorded model inputs).
"""

from __future__ import annotations

import pytest

from app.wbm_init import model_input

from test_wbm_switch_on import (  # noqa: F401  (fixtures shared with the switch-on tests)
    AREA,
    GLACIERS_ON,
    GLACIER_1980,
    HEADERS,
    JOB,
    MELT,
    api,
    ask,
    bucket,
    make_draft,
    non_ascii_mirca,
    owner,
    patch,
    snapshots,
    v2_links_every_input,
)


@pytest.fixture
def glaciers_unreadable(monkeypatch):
    """The listing of the glaciers' data folder fails, as one flaky address of the bucket would."""
    real = model_input.list_names

    async def flaky(location):
        if location.path.startswith("glaciers/"):
            raise model_input.Unavailable("expired certificate")
        return await real(location)

    monkeypatch.setattr(model_input, "list_names", flaky)


def test_a_save_that_needs_an_unreadable_dataset_is_a_retryable_503(client, db, snapshots, glaciers_unreadable):
    make_draft(db, snapshots, "v2")
    before = dict(db.jobs.docs["job-1"]["parameters"])
    response = patch(client, db, GLACIERS_ON)
    assert response.status_code == 503, response.text
    detail = response.json()["detail"]
    assert detail["code"] == "model_input_unavailable" and "Try again" in detail["message"]
    assert db.jobs.docs["job-1"]["parameters"] == before


def test_a_save_of_a_dataset_that_was_readable_is_not_a_503(client, db, snapshots, glaciers_unreadable):
    make_draft(db, snapshots, "v2")
    assert patch(client, db, {"wbmParam.alpha": "3"}).status_code == 200
