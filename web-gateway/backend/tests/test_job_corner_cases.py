"""Corner cases of the snapshot-draft flow, found by probing (ten tests, each named for what it probes):
code-basis drafts (ADR 0050), parameter values, the compute estimate (ADR 0048), continuation (ADR 0037)
and the composition of a publish. A test that pins intended behaviour says so in its docstring."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

# the fixtures of the code-basis tests, used here as they are
from test_code_basis import (  # noqa: F401
    ABOUT, HEADERS, ROOT_PLAIN, alice, api, bucket, catalogue, cells, code_bucket, derive, draft, finished,
    changes_of, checks, choosable_params, manifest, manifest_served, patch, publish_it, ready, sent, submit,
)
from test_publish_code import ABOUT as PUBLISH_ABOUT, DICTIONARY_TEXT, compose, job as code_job

from app.models.job import MAX_ABOUT_DESCRIPTION_LENGTH, MAX_ABOUT_LIST_ITEMS, MAX_ABOUT_NAME_LENGTH
from app.services import compute_estimate, publish

UTC = timezone.utc


# 1. a run of a draft whose output list was emptied can still be published -------------------------------------


def test_a_draft_with_no_output_variable_is_published_with_the_ones_its_init_ran_with(api, db, draft, bucket, cells, sent, monkeypatch, code_bucket):
    """BUG (fixed): an emptied list runs on the tree's own `Output_vars`, but the publish said "The draft lists no
    output variable" as an `invalid_about`, after the run was spent."""
    from route_helpers import NOW
    from test_code_basis import OUTPUT_BASE, REMOTE_BASE
    from app.core.config import settings

    assert patch(api, draft["id"], parameters={**choosable_params(), "variables": []}).status_code == 200
    assert submit(api, draft["id"]).status_code == 202
    assert changes_of(sent[0][1])["set"]["Output_vars"] == "runoff discharge"
    for key, value in {"ANVIL_SSH_USERNAME": "x-openghm", "ANVIL_REMOTE_BASE_DIR": REMOTE_BASE,
                       "ANVIL_OUTPUT_BASE": OUTPUT_BASE, "ANVIL_S3CFG": "~/.s3cfg",
                       "PUBLIC_SITE_URL": "https://openghm.org"}.items():
        monkeypatch.setattr(settings, key, value)
    doc = db.jobs.docs[draft["id"]]
    doc.update(remote_job_dir=f"{REMOTE_BASE}/jobs/slurmly-1a2b3c4d", work_dir=f"{OUTPUT_BASE}/{doc['sim_id']}",
               status="COMPLETED", files="present", slurm_job_id="22423480", slurm_start=NOW,
               slurm_end=NOW.replace(minute=12, second=47), slurm_max_rss="967112K", outcome={"spool_first": True})
    response = publish_it(api, draft["id"])
    assert response.status_code == 202, response.text
    recorded = db.jobs.docs[draft["id"]]["publish"]["metadata"]["simulation"]["outputVariables"]
    assert [v["name"] for v in recorded] == ["runoff", "discharge"]


# 2. an output variable the variable dictionary lacks ---------------------------------------------------------


def test_an_output_variable_missing_from_the_dictionary_refuses_the_compose_and_names_it():
    """Intended: 422 material (`ComposeError` at `simulation.outputVariables`), with every missing name, and a
    variable the dictionary has with no unit is as missing as an unknown one."""
    j = code_job()
    j["parameters"]["variables"] = ["runoff", "glacierXyz", "noUnit"]
    with pytest.raises(publish.ComposeError) as exc:
        compose(job=j)
    (error,) = exc.value.errors
    assert error["field"] == "simulation.outputVariables"
    assert "glacierXyz" in error["message"] and "noUnit" in error["message"] and "runoff" not in error["message"]


# 3. `about` at its limits on a publish -------------------------------------------------------------------------


@pytest.mark.parametrize(
    "change, field",
    [
        ({"name": "   "}, "about.name"),
        ({"description": "\n \t"}, "about.description"),
        ({"name": "n" * (MAX_ABOUT_NAME_LENGTH + 1)}, "about.name"),
        ({"description": "d" * (MAX_ABOUT_DESCRIPTION_LENGTH + 1)}, "about.description"),
        ({"keywords": [f"k{i}" for i in range(MAX_ABOUT_LIST_ITEMS + 1)]}, "about.keywords"),
        ({"keywords": ["  "]}, "about.keywords.0"),
        ({"name": "\u200b\u200b"}, "about.name"),
        ({"name": "\u202eevil"}, "about.name"),
        ({"keywords": ["a\u2066b"]}, "about.keywords.0"),
    ],
)
def test_an_about_past_the_limits_of_a_drafts_about_is_refused_on_a_publish_too(change, field):
    """BUG (fixed): a draft's `about` is stripped and bounded when saved, but the `about` of a publish request was
    not: a name of spaces became a `snapshot-xxxxxxxx` slug and a 10 000-character name was published."""
    with pytest.raises(publish.ComposeError) as exc:
        publish.validate_about({**PUBLISH_ABOUT, **change})
    assert exc.value.errors[0]["field"].startswith(field)


@pytest.mark.parametrize("url", ["javascript:alert(document.domain)", "data:text/html,<b>x</b>", "ftp://example.org/x", "mailto:a@b.org"])
def test_a_related_link_that_is_not_a_web_address_is_refused_on_a_publish(url):
    """BUG (fixed): the schema's `uri` accepted `javascript:`, so a published snapshot could carry a link that runs
    script in the reader's session of the repository page."""
    link = {"relation": "documentation", "url": url}
    with pytest.raises(publish.ComposeError) as exc:
        publish.validate_about({**PUBLISH_ABOUT, "relatedLink": [link]})
    assert exc.value.errors[0]["field"] == "about.relatedLink.0.url"


def test_a_draft_cannot_save_a_related_link_that_is_not_a_web_address():
    from pydantic import ValidationError

    from app.models.job import SimulationUpdateRequest

    link = {"relation": "documentation", "url": "javascript:alert(1)"}
    with pytest.raises(ValidationError, match="http:// or https://"):
        SimulationUpdateRequest(about={"relatedLink": [link]})
    ok = SimulationUpdateRequest(about={"relatedLink": [{"relation": "documentation", "url": "https://example.org/"}]})
    assert ok.about is not None


@pytest.mark.parametrize("name", ["\u200b\u200b", "\u202eevil", "a\u2067b"])
def test_a_draft_cannot_save_a_name_that_is_invisible_or_reorders_text(name):
    """BUG (fixed): the draft name is published, immutably, as the snapshot's title; zero-width characters pass `strip`
    and a text-direction override reorders the title wherever it is shown (a user's name was already refused both)."""
    from pydantic import ValidationError

    from app.models.job import SimulationUpdateRequest

    with pytest.raises(ValidationError, match="about.name"):
        SimulationUpdateRequest(about={"name": name})
    assert SimulationUpdateRequest(about={"name": "Wyoming \u200d test"}).about is not None


def test_a_draft_cannot_save_a_description_past_its_bound():
    """BUG (fixed): a draft's description had no bound, so one PATCH stored a 5 MB description in the job."""
    from pydantic import ValidationError

    from app.models.job import SimulationUpdateRequest

    with pytest.raises(ValidationError, match="about.description"):
        SimulationUpdateRequest(about={"description": "d" * (MAX_ABOUT_DESCRIPTION_LENGTH + 1)})
    assert SimulationUpdateRequest(about={"description": "d" * MAX_ABOUT_DESCRIPTION_LENGTH}).about is not None


def test_a_related_link_that_is_a_web_address_is_kept():
    link = {"relation": "documentation", "url": "https://example.org/docs"}
    assert publish.validate_about({**PUBLISH_ABOUT, "relatedLink": [link]})["relatedLink"][0]["url"].startswith("https://")


def test_an_about_at_exactly_its_limits_is_accepted_and_a_name_is_kept_without_its_edges():
    about = {**PUBLISH_ABOUT, "name": "  " + "n" * (MAX_ABOUT_NAME_LENGTH - 2) + "  ",
             "keywords": [f"k{i}" for i in range(MAX_ABOUT_LIST_ITEMS)]}
    kept = publish.validate_about(about)
    assert kept["name"] == "n" * (MAX_ABOUT_NAME_LENGTH - 2) and len(kept["keywords"]) == MAX_ABOUT_LIST_ITEMS


# 4. a simulation continued in later jobs ---------------------------------------------------------------------


def test_the_elapsed_time_a_publish_records_is_the_sum_of_every_job_of_a_continued_run():
    """BUG (fixed): `_execution` read only the last job, while the peak memory spans all of them, so the measured
    run said it took a fraction of its time and the next draft's walltime was under-asked."""
    t0 = datetime(2026, 12, 1, 8, 0, tzinfo=UTC)
    doc = {
        "previous_jobs": [
            {"slurm_start": t0, "slurm_end": t0 + timedelta(hours=96)},
            {"slurm_start": t0 + timedelta(days=5), "slurm_end": t0 + timedelta(days=5, hours=96)},
        ],
        "slurm_start": t0 + timedelta(days=10), "slurm_end": t0 + timedelta(days=10, hours=3, minutes=30),
        "slurm_job_id": "300",
    }
    run = publish._execution(doc, 8)
    assert run["elapsedWalltime"] == "195:30:00"
    assert run["startedAt"] == "2026-12-01T08:00:00Z" and run["finishedAt"] == "2026-12-11T11:30:00Z"
    # one earlier job whose end was never recorded: nothing is invented
    doc["previous_jobs"][0]["slurm_end"] = None
    assert publish._execution(doc, 8)["elapsedWalltime"] == "unknown"
    # a run of one job is as it was
    single = publish._execution({"slurm_start": t0, "slurm_end": t0 + timedelta(minutes=2, seconds=9)}, 2)
    assert single["elapsedWalltime"] == "2:09"


# 5. an estimate for a period far longer than the measurement ---------------------------------------------


def _measured(elapsed="2:09", days=31, rss="500000K", ref=None):
    snap = {"simulation": {"recommendedCompute": {"measured": {"first": {
        "elapsedWalltime": elapsed, "maxRss": rss, "simulatedDays": days}}}}}
    if ref:
        snap["runtime"] = {"execution": {"elapsedWalltime": ref}}
    return snap


def test_an_estimate_for_a_period_thirty_times_the_measurement_is_proportional_capped_to_one_job_and_flagged():
    """Intended: without a second point the time scales with the days; the request is cut to one job's limit and
    `capped` says the run continues in a next job; the memory does not grow with the days."""
    short = compute_estimate.estimate(_measured(elapsed="30:00"), compute_estimate.DraftShape(simulated_days=31))
    long = compute_estimate.estimate(_measured(elapsed="30:00"), compute_estimate.DraftShape(simulated_days=31 * 200))
    assert short.time_seconds == 1800 and long.time_seconds == 1800 * 200 and not short.capped
    assert long.capped and long.walltime == "96:00:00" and long.memory_bytes == short.memory_bytes
    # a shorter run than the measurement never asks for less than the measurement took (its fixed cost)
    assert compute_estimate.estimate(_measured(elapsed="30:00"), compute_estimate.DraftShape(simulated_days=1)).time_seconds == 1800


# 6. an estimate that comes to no time at all -----------------------------------------------------------------


def test_a_measurement_that_took_no_time_never_asks_slurm_for_a_zero_walltime():
    """BUG (fixed): `--time=0` is no limit in SLURM, and a measured `0:00` made the request exactly that."""
    found = compute_estimate.estimate(_measured(elapsed="0:00"))
    assert found.time_seconds == 0 and found.walltime == "15:00"
    assert compute_estimate.estimate(_measured(elapsed="0:20")).walltime == "15:36"
    assert compute_estimate.estimate(_measured(elapsed="2:00")).walltime == "18:36"      # 1.8 times (216 s) and 15 minutes


# 7. a code-basis draft on a revision of WBM 26.10.0 ------------------------------------------------------------


@pytest.fixture
def v26(api, serve_manifest):
    pin = {"image": "wbm-v3-lite", "version": "3.0.0", "digest": "sha256:" + "d" * 64}
    doc = manifest()
    doc["code"]["wbm"]["versions"]["26.10.0-r1"] = {"treeHash": "c" * 64, "status": "current", "published": "2026-12-07", "container": pin}
    serve_manifest(doc)
    response = derive(api, version="26.10.0-r1")
    assert response.status_code == 201, response.text
    return response.json()


def test_post_processing_keys_have_their_own_field_in_a_draft_on_26_10_0_r1(api, v26, bucket, catalogue):
    """Intended: `PostProcessing.Var_list` / `Polygon_Aggregation` are not custom parameters of a code-basis draft
    (nothing composes a PostProcessing block), climatology is refused, `standard` is accepted and writes nothing."""
    base = choosable_params()
    for key in ("PostProcessing.Var_list", "PostProcessing.Polygon_Aggregation.IDs", "PostProcessing.Run"):
        response = patch(api, v26["id"], parameters={**base, "custom_params": {**base["custom_params"], key: "runoff"}})
        assert response.status_code == 422 and key in response.json()["detail"]["errors"], key
    assert patch(api, v26["id"], parameters={**base, "post_processing": "climatology"}).json()["detail"]["code"] == "climatology_unavailable"
    saved = patch(api, v26["id"], parameters={**base, "post_processing": "standard"})
    assert saved.status_code == 200 and saved.json()["parameters"]["post_processing"] == "standard"
    from app.wbm_init import compose
    from app.models.job import JobParameters
    init = compose.compose(JobParameters(**saved.json()["parameters"]), "26.10.0-r1".split("-")[0]).changes
    assert not any(path.startswith("PostProcessing") for path in init)


# 8. the same output variable listed twice ------------------------------------------------------------------------


def test_an_output_variable_listed_twice_is_written_to_the_init_once(api, ready, sent):
    """BUG (fixed): `Output_vars` was written `runoff runoff` while the publish records the variable once."""
    response = patch(api, ready["id"], parameters={**choosable_params(), "variables": ["runoff", "discharge", "runoff"]})
    assert response.status_code == 200
    assert submit(api, ready["id"]).status_code == 202
    assert changes_of(sent[0][1])["set"]["Output_vars"] == "runoff discharge"


# 9. parameter values at the edge of their type ---------------------------------------------------------------


@pytest.mark.parametrize(
    "key, value, outcome",
    [
        ("MT_Precip.Scale", "1e999", "refused"),                 # not a finite number
        ("MT_Precip.Scale", "nan", "refused"),
        ("MT_Precip.Scale", "1" + "0" * 300, "refused"),         # longer than a value may be
        ("Spinup.Loops", "1e3", "refused"),                      # an int is digits
        ("Spinup.Loops", "99999999999999999999", "run_over_limit"),  # accepted as a draft, refused as a run
        ("Spinup.Loops", "-0", "submitted"),
        ("MT_Precip.Scale", "1e308", "submitted"),
    ],
)
def test_a_parameter_value_at_the_edge_of_its_type_is_refused_or_run_never_a_500(api, ready, sent, key, value, outcome):
    """Intended: a save refuses what is not a number of the field's type; a spin-up of 10^20 loops is a draft the
    checks can describe and the submit refuses as `run_over_limit` (the estimate counts the loops)."""
    base = choosable_params()
    custom = {**base["custom_params"], key: value}
    if key == "Spinup.Loops":
        custom.update({"Spinup.Start": "2000-01-01", "Spinup.End": "2000-12-31"})
    saved = patch(api, ready["id"], parameters={**base, "custom_params": custom})
    if outcome == "refused":
        assert saved.status_code == 422 and key in saved.json()["detail"]["errors"]
        return
    assert saved.status_code == 200, saved.text
    response = submit(api, ready["id"])
    if outcome == "run_over_limit":
        assert response.status_code == 422 and response.json()["detail"]["code"] == "run_over_limit" and sent == []
    else:
        assert response.status_code == 202, response.text


# 10. a list of model inputs with a repeat, an unknown id, or too little --------------------------------------


def test_a_list_of_model_inputs_with_a_repeat_or_an_unknown_id_is_refused_and_nothing_is_saved(api, db, ready):
    """Intended: 422 `invalid_model_inputs` at `model_input_ids`; the stored list is untouched; an empty list is the
    same as none (the inputs the choices read stay)."""
    ids = ready["model_input_ids"]
    for bad, text in (([*ids, ids[0]], "only once"), ([*ids, "f" * 64], "not published")):
        response = api.patch(f"/api/v1/jobs/{ready['id']}", json={"model_input_ids": bad}, headers=HEADERS)
        assert response.status_code == 422, response.text
        detail = response.json()["detail"]
        assert detail["code"] == "invalid_model_inputs" and text in detail["errors"]["model_input_ids"]
        assert db.jobs.docs[ready["id"]]["model_input_ids"] == ids
    kept = api.patch(f"/api/v1/jobs/{ready['id']}", json={"model_input_ids": []}, headers=HEADERS)
    assert kept.status_code == 200 and kept.json()["model_input_ids"] == ids
