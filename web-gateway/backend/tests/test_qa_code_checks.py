"""The checks and the preview of a draft that starts from a WBM code version say what a save and a submit
say (QA pass): a custom parameter or an output name the save refuses was accepted by
`/repository/wbm-code/{version}/checks` and `/init-preview`, and an empty list of model inputs, which a GET
of the draft says, was refused when a PATCH sent it back.

Fixtures and builders are the ones of tests/test_code_basis.py.
"""

from __future__ import annotations

import pytest

from route_helpers import make_job, make_user, token_for
from test_code_basis import (  # noqa: F401  (fixtures shared with the code-basis tests)
    HEADERS,
    alice,
    api,
    bucket,
    catalogue,
    checks,
    complete_params,
    derive,
    draft,
    manifest_served,
    patch,
)

PERIOD = {"temporal_range_start": "2001-01-01", "temporal_range_end": "2002-12-31", "variables": ["runoff"]}


def preview(api, parameters: dict, ids=()):
    return api.post(
        "/api/v1/repository/wbm-code/23.9.0/init-preview",
        json={"parameters": parameters, "model_input_ids": list(ids)},
        headers=HEADERS,
    )


def test_a_value_the_save_refuses_is_a_check_error_and_the_rest_of_the_check_still_answers(api, draft, bucket, catalogue):
    params = {**PERIOD, "custom_params": {"Spinup.Loops": "-2", "Projection": "x"}}
    assert patch(api, draft["id"], parameters=params).status_code == 422
    response = checks(api, params)
    assert response.status_code == 200, response.text
    body = response.json()
    refused = {e["paths"][0]: e for e in body["errors"] if e["rule"] == "invalid_custom_params"}
    assert set(refused) == {"Spinup.Loops", "Projection"}
    # the rest of the check is there: the checklist of what the draft still lacks
    assert any(e["rule"] == "required_input" for e in body["errors"])
    assert body["files_checked"] in (True, False) and "warnings" in body


@pytest.mark.parametrize("text", ["1e5.5", "1e5.", "2\n"])
def test_a_bad_number_in_the_checks_and_the_preview_is_no_500(api, draft, text):
    params = {**PERIOD, "custom_params": {"Spinup.Loops": text}}
    assert patch(api, draft["id"], parameters=params).status_code == 422
    body = checks(api, params).json()
    assert [e for e in body["errors"] if e["paths"] == ["Spinup.Loops"]]
    assert preview(api, params).status_code == 422


def test_the_preview_refuses_what_the_save_refuses(api, draft):
    params = {**PERIOD, "custom_params": {"Spinup.Loops": "-2"}}
    response = preview(api, params)
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "invalid_custom_params"
    assert preview(api, {**PERIOD, "custom_params": {"Spinup.Loops": "3"}}).status_code == 200


def test_an_output_name_wbm_does_not_write_is_a_check_error_and_no_variable_is_not(api, draft, bucket, catalogue):
    body = checks(api, {**PERIOD, "variables": ["runoff", "notAVariable"]}).json()
    (error,) = [e for e in body["errors"] if e["rule"] == "output_variables_unknown"]
    assert error["message"] == "WBM does not write these output variables: notAVariable."
    # a code basis may choose none (WBM has its own): that is not an error
    assert not [e for e in checks(api, {**PERIOD, "variables": []}).json()["errors"] if e["rule"].startswith("output_variables")]


def test_the_submits_refusal_of_an_unknown_name_is_the_checks(api, db, draft, bucket, catalogue):
    params = complete_params(rootingDepth="/wbm/data/soil/root_depth.init")
    params["variables"] = ["runoff", "notAVariable"]
    assert patch(api, draft["id"], parameters=params).status_code == 200  # a save is lenient
    refused = api.post(f"/api/v1/jobs/{draft['id']}/submit", headers=HEADERS)
    assert refused.status_code == 422
    asked = checks(api, params, ids=db.jobs.docs[draft["id"]]["model_input_ids"]).json()["errors"]
    assert refused.json()["detail"]["errors"] == asked
    assert "output_variables_unknown" in {e["rule"] for e in asked}


def test_the_empty_list_a_get_says_goes_back_through_a_patch(api, db, draft):
    got = api.get(f"/api/v1/jobs/{draft['id']}", headers=HEADERS).json()
    assert got["model_input_ids"] == []
    response = patch(api, draft["id"], model_input_ids=got["model_input_ids"])
    assert response.status_code == 200, response.text
    assert response.json()["model_input_ids"] == []
    # with parameters too, as the wizard saves
    response = patch(api, draft["id"], parameters=PERIOD, model_input_ids=[])
    assert response.status_code == 200 and response.json()["model_input_ids"] == []


def test_an_empty_list_is_still_refused_on_a_snapshot_basis(client, db):
    db.users.docs["owner"] = make_user("owner", can_run_simulations=True)
    db.jobs.docs["job-9"] = make_job("job-9", "owner", "DRAFT")
    response = client.patch("/api/v1/jobs/job-9", json={"model_input_ids": []}, headers=token_for("owner"))
    assert response.status_code == 422
