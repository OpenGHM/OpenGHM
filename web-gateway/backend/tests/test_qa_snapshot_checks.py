"""What a QA pass found about numbers and about the checks of a snapshot-basis draft.

* A number that WBM's own `isNumber` refuses (`1e5.5`, `1e5.`, a trailing newline) passed the gateway's
  regexes and then `float()` raised: a 500 on a save, on the checks and on the preview. It is now a refused
  value everywhere.
* The checks said `errors: []` for what a submit refuses (no variable, no date, a name WBM does not write,
  an unsupported spatial domain) and for what a save refuses (a bad custom parameter); they now say it.

The snapshots, their inits and the model inputs are the ones of tests/test_job_checks.py.
"""

from __future__ import annotations

import pytest
from fastapi.exceptions import RequestValidationError

from app.core.validation_errors import request_validation_handler
from app.wbm_init import cross_rules, forks, validate

from test_job_checks import (  # noqa: F401  (fixtures shared with the checks tests)
    HEADERS,
    JOB,
    SUBMIT,
    api,
    ask,
    bucket,
    make_draft,
    owner,
    sent,
    snapshots,
)

BAD_NUMBERS = ["1e5.5", "1e5.", "1E-2.0", "1e+5.5", "2\n", "2.5\n", "1e5\n"]
GOOD_NUMBERS = ["1", "-1", "+1.5", "2.", "1e5", "1E-2", "1.5e+3", "0.0"]


@pytest.mark.parametrize("text", BAD_NUMBERS)
def test_a_number_wbm_refuses_is_no_number_to_any_of_the_three_patterns(text):
    assert not validate._NUMBER_RE.match(text)
    assert not cross_rules._NUMBER_RE.match(text)
    assert forks._value_problem("Var_Scale", text) is not None  # a message, not a ValueError
    assert forks._value_problem("Var_Offset", text) is not None


@pytest.mark.parametrize("text", GOOD_NUMBERS)
def test_a_number_wbm_reads_is_still_one(text):
    assert validate._NUMBER_RE.match(text) and cross_rules._NUMBER_RE.match(text)
    float(text)


def test_an_infinite_number_is_no_int_to_the_cross_rules():
    assert cross_rules._int("1e999") == 0
    assert cross_rules._int("3.7") == 3


@pytest.mark.parametrize("text", ["abc\n", "2001-01-01\n"])
def test_the_other_patterns_do_not_take_a_trailing_newline_either(text):
    assert not validate._DATE_RE.match("2001-01-01\n") and not validate._INT_RE.match("7\n")
    assert not cross_rules._ISO_RE.match("2001-01-01\n")


@pytest.mark.parametrize("text", BAD_NUMBERS)
def test_a_bad_number_in_a_save_is_a_422_and_nothing_is_kept(client, db, snapshots, text):
    make_draft(db, snapshots, "v2")
    stored = db.jobs.docs["job-1"]["parameters"]
    response = client.patch(JOB, headers=HEADERS, json={"parameters": {**stored, "custom_params": {"wbmParam.alpha": text}}})
    assert response.status_code == 422, response.text
    assert list(response.json()["detail"]["errors"]) == ["wbmParam.alpha"]
    assert not (db.jobs.docs["job-1"]["parameters"].get("custom_params") or {})


@pytest.mark.parametrize("text", BAD_NUMBERS)
def test_a_bad_number_in_the_checks_is_an_error_at_its_field_not_a_500(api, db, snapshots, text):
    response = ask(api, db, snapshots, "v2", custom_params={"wbmParam.alpha": text})
    assert response.status_code == 200, response.text
    assert [e["paths"] for e in response.json()["errors"] if e["paths"] == ["wbmParam.alpha"]] == [["wbmParam.alpha"]]


@pytest.mark.parametrize("text", BAD_NUMBERS)
def test_a_bad_number_in_the_preview_is_a_422_not_a_500(api, db, snapshots, text):
    parameters = {**make_draft(db, snapshots, "v2")["parameters"], "custom_params": {"wbmParam.alpha": text}}
    response = api.post(
        f"/api/v1/repository/datasets/{snapshots['v2']}/init-preview", json={"parameters": parameters}, headers=HEADERS
    )
    assert response.status_code == 422, response.text


def test_the_checks_say_what_a_save_refuses(api, db, snapshots):
    body = ask(api, db, snapshots, "v2", custom_params={"wbmParam.alpha": "x"}).json()
    (error,) = [e for e in body["errors"] if e["paths"] == ["wbmParam.alpha"]]
    assert error["level"] == "error" and error["rule"] == "invalid_custom_params"


# ---- what a submit refuses, said by the checks ------------------------------------------------------------


def rules(response) -> dict[str, dict]:
    assert response.status_code == 200, response.text
    return {e["rule"]: e for e in response.json()["errors"]}


def test_no_output_variable_is_an_error_with_the_submits_words(api, db, snapshots):
    found = rules(ask(api, db, snapshots, "v2", variables=[]))
    assert found["output_variables_required"]["message"] == "Choose at least one output variable."


def test_no_daily_variable_beside_a_monthly_list_says_the_monthly_words(api, db, snapshots):
    found = rules(ask(api, db, snapshots, "v2", variables=[], custom_params={"Output_vars_m": "runoff"}))
    assert found["output_variables_required"]["message"] == (
        "Keep at least one output variable daily: WBM needs one in its main list."
    )


@pytest.mark.parametrize("field, key", [("temporal_range_start", "run start"), ("temporal_range_end", "run end")])
def test_an_empty_date_is_an_error_with_the_submits_words(api, db, snapshots, field, key):
    found = rules(ask(api, db, snapshots, "v2", **{field: ""}))
    assert found["run_period_invalid"]["message"].startswith(f"The {key} must be a date like 2000-01-31")


def test_a_variable_wbm_does_not_write_is_an_error(api, db, snapshots):
    found = rules(ask(api, db, snapshots, "v2", variables=["runoff", "notAVariable", "alsoNot"]))
    assert found["output_variables_unknown"]["message"] == "WBM does not write these output variables: notAVariable, alsoNot."


def test_a_name_that_is_not_a_name_is_an_error(api, db, snapshots):
    found = rules(ask(api, db, snapshots, "v2", variables=["runoff", "bad name"]))
    assert found["output_variables_invalid"]["message"] == "Output variables must be names made of letters, digits and underscores."


def test_a_spatial_domain_the_run_cannot_apply_is_an_error(api, db, snapshots):
    found = rules(ask(api, db, snapshots, "v2", spatial_domain={"north": 1, "south": 0, "east": 1, "west": 0}))
    assert "parameters.spatial_domain" in found["unsupported_fields"]["message"]
    assert found["unsupported_fields"]["paths"] == ["parameters.spatial_domain"]


@pytest.mark.parametrize("name", ["wyoming", "v2"])
def test_a_draft_at_its_defaults_still_has_no_error(api, db, snapshots, name):
    assert ask(api, db, snapshots, name).json()["errors"] == []


def test_a_save_stays_lenient_about_an_incomplete_draft(client, db, snapshots):
    make_draft(db, snapshots, "v2")
    stored = db.jobs.docs["job-1"]["parameters"]
    body = {"parameters": {**stored, "variables": [], "temporal_range_end": ""}}
    assert client.patch(JOB, headers=HEADERS, json=body).status_code == 200


def test_the_submit_refuses_a_variable_wbm_does_not_write(client, db, snapshots, sent):
    make_draft(db, snapshots, "v2", variables=["runoff", "notAVariable"])
    response = client.post(SUBMIT, headers=HEADERS)
    assert response.status_code == 422 and sent == []
    assert "notAVariable" in response.text


def test_the_errors_of_a_save_are_capped_and_counted(client, db, snapshots):
    make_draft(db, snapshots, "v2")
    stored = db.jobs.docs["job-1"]["parameters"]
    custom = {f"Nope.key{i}": "1" for i in range(200)}
    response = client.patch(JOB, headers=HEADERS, json={"parameters": {**stored, "custom_params": custom}})
    assert response.status_code == 422
    detail = response.json()["detail"]
    assert len(detail["errors"]) == 50 and detail["more_errors"] == 150
    assert len(response.text) < 20_000


def test_too_many_custom_parameters_or_too_long_a_name_is_refused_before_anything_is_looked_up(client, db, snapshots):
    client.app.add_exception_handler(RequestValidationError, request_validation_handler)  # as the real app has it
    make_draft(db, snapshots, "v2")
    stored = db.jobs.docs["job-1"]["parameters"]
    many = {f"k{i}": "1" for i in range(501)}
    long = {"k" * 10_000: "1"}
    for custom in (many, long):
        response = client.patch(JOB, headers=HEADERS, json={"parameters": {**stored, "custom_params": custom}})
        assert response.status_code == 422
        assert len(response.text) < 5_000  # the 10 000-character key is not sent back
