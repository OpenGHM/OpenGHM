"""A draft that starts from a WBM code version (ADR 0050, slice A): creating it, editing it, checking it.

The composition and the checklist are tested alone in tests/test_wbm_compose.py. Here the routes: `POST
/jobs/derive-code` (and its preview), the manifest's container pin it needs, PATCH on a code basis, the
refusals of a submit and a publish, a copy, and the three reads served under the code version
(`/repository/wbm-code/{version}/model-parameters|dataset-init|checks`). The model inputs are the recorded
ones (`tests/s3_fake.py`); the snapshot basis keeps its own tests, which this change leaves as they were.
"""

from __future__ import annotations

import copy

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import jobs as jobs_router
from app.api.v1 import repository as repository_router
from app.api.v1 import users as users_router
from app.api.v1 import wbm_code as wbm_code_router
from app.core.config import settings
from app.models.repository import build_envelope
from app.services import wbm_code
from app.services.wbm_code import ManifestInvalid, parse_manifest

from model_input_docs import published
from route_helpers import make_job, make_user, token_for
from s3_fake import MODEL_INPUTS, FakeBucket

ALICE = "alice"
HEADERS = token_for(ALICE)
BOB_HEADERS = token_for("bob")
CLIMATE, SOIL, NETWORK_IN = MODEL_INPUTS["7571ae79"], MODEL_INPUTS["d2f5a290"], MODEL_INPUTS["4f39c9fa"]
NETWORK = "/wbm/data/network/hyd_5m_CONUS_mississippi_patched.asc"
PRECIP = "/wbm/data_init/climate/merra2_prectotcorr_d.init"
AIR = "/wbm/data_init/climate/merra2_t2m_d.init"
AWC = "/wbm/data_init/soil/harmonized_AWC_5min.init"
ROOT = "/wbm/data_init/soil/Effective_Rooting_Depth_mod.init"
ROOT_PLAIN = "/wbm/data/soil/root_depth.init"

H22, H23 = "a" * 64, "b" * 64
PIN = {"image": "wbm-v2-lite", "version": "2.0.0", "digest": "sha256:" + "c" * 64}


def manifest(*, v22="legacy", v23="current", pin23=PIN, pin22=None, reason=None) -> dict:
    """22.1.1 (hash a...) and 23.9.0 (hash b...), a status and an optional container pin each."""
    def entry(tree_hash, status, pin):
        out = {"treeHash": tree_hash, "status": status, "published": "2026-10-07"}
        if pin is not None:
            out["container"] = pin
        if status == "withdrawn":
            out["reason"] = reason or "wrong runoff"
        return out

    return {
        "manifestVersion": 1,
        "code": {"wbm": {"aliases": {"latest": "23.9.0"}, "versions": {
            "22.1.1": entry(H22, v22, pin22), "23.9.0": entry(H23, v23, pin23),
        }}},
    }


@pytest.fixture(autouse=True)
def alice(db):
    db.users.docs[ALICE] = make_user(ALICE, can_run_simulations=True)
    db.users.docs["bob"] = make_user("bob", can_run_simulations=True)


@pytest.fixture
def manifest_served(serve_manifest):
    serve_manifest(manifest())


@pytest.fixture
def api(db, client, monkeypatch) -> TestClient:
    """The job routes (the conftest `client` app) with the repository's and the WBM code's on it."""
    monkeypatch.setattr(repository_router, "get_db", lambda: db)
    client.app.include_router(repository_router.router, prefix="/api/v1")
    client.app.include_router(wbm_code_router.router, prefix="/api/v1")
    return client


@pytest.fixture
def bucket(monkeypatch) -> FakeBucket:
    fake = FakeBucket().install(monkeypatch)
    for prefix in ("7571ae79", "d2f5a290", "4f39c9fa"):
        fake.add_model_input(prefix)
    return fake


@pytest.fixture
def catalogue(db):
    for prefix in ("7571ae79", "d2f5a290", "4f39c9fa"):
        db.model_inputs.docs[MODEL_INPUTS[prefix]] = build_envelope(published(prefix))


def derive(api, version="23.9.0", headers=HEADERS, **body):
    return api.post("/api/v1/jobs/derive-code", json={"name": "wbm", "version": version, **body}, headers=headers)


@pytest.fixture
def draft(api, manifest_served) -> dict:
    response = derive(api)
    assert response.status_code == 201, response.text
    return response.json()


def patch(api, job_id: str, **body):
    return api.patch(f"/api/v1/jobs/{job_id}", json=body, headers=HEADERS)


def complete_params(**custom) -> dict:
    """Every required input, as the checks see them. Not what a PATCH keeps: the published Soil input's AWC
    datasets are in `mm` and the tree's `soilAWCapacity` takes `mm/m`, so no dataset is offered for it
    (`choosable_params`)."""
    return {
        "temporal_range_start": "2001-01-01",
        "temporal_range_end": "2003-12-31",
        "variables": ["runoff", "discharge"],
        "custom_params": {
            "Network": NETWORK, "MT_Precip.Primary": PRECIP, "MT_airT.Primary": AIR,
            "soilAWCapacity": AWC, "rootingDepth": ROOT, **custom,
        },
    }


def choosable_params(**custom) -> dict:
    """`complete_params` with only what a save accepts of the recorded inputs: no soil, and the rooting
    depth that needs no copy."""
    params = complete_params(rootingDepth=ROOT_PLAIN, **custom)
    del params["custom_params"]["soilAWCapacity"]
    return params


# ---- the manifest's container pin ----------------------------------------------------------------


def test_a_manifest_entry_may_pin_a_container_and_a_version_without_one_is_not_startable():
    m = parse_manifest(manifest(v22="current", pin22=None))
    assert m.versions["23.9.0"].container == wbm_code.ContainerPin("wbm-v2-lite", "2.0.0", PIN["digest"])
    assert m.versions["22.1.1"].container is None
    assert m.current == ["22.1.1", "23.9.0"]
    assert m.startable == ["23.9.0"]


@pytest.mark.parametrize(
    "bad",
    [
        {"image": "a", "version": "1"},  # no digest
        {"image": "a", "version": "1", "digest": "sha256:" + "c" * 64, "extra": "x"},
        {"image": "a", "version": "1", "digest": "c" * 64},  # not sha256:<hex>
        {"image": "a", "version": "1", "digest": "sha256:" + "C" * 64},
        {"image": "", "version": "1", "digest": "sha256:" + "c" * 64},
        "sha256:" + "c" * 64,
    ],
)
def test_a_container_that_is_not_image_version_digest_makes_the_manifest_unreadable(bad):
    with pytest.raises(ManifestInvalid):
        parse_manifest(manifest(pin23=bad))


def test_the_endpoint_lists_the_pin_and_the_startable_versions(api, serve_manifest):
    serve_manifest(manifest(v22="current"))
    body = api.get("/api/v1/wbm-code").json()
    assert body["startable"] == ["23.9.0"] and body["current"] == ["22.1.1", "23.9.0"]
    v22, v23 = body["versions"]
    assert "container" not in v22 and v23["container"] == PIN


# ---- POST /jobs/derive-code ----------------------------------------------------------------------


def test_a_current_version_with_a_pin_creates_a_draft_owned_by_the_caller(api, db, manifest_served):
    response = derive(api, slug="my-run")
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["basis"] == {"kind": "code", "name": "wbm", "version": "23.9.0"}
    assert body["dataset_id"] is None and body["dataset_title"] == "WBM 23.9.0"
    assert body["status"] == "DRAFT" and body["sim_id"] == "" and body["user_id"] == ALICE
    assert body["slug"] == "my-run"
    # nothing inherited: no period, the tree's own outputs, no custom parameter, an empty list of inputs
    assert body["parameters"]["temporal_range_start"] == "" and body["parameters"]["temporal_range_end"] == ""
    assert body["parameters"]["variables"] == ["runoff", "discharge"]
    assert body["parameters"]["custom_params"] is None and body["parameters"]["forks"] is None
    assert body["model_input_ids"] == []
    assert body["effective_model_input_ids"] == [] and body["effective_model_input_state"] == "chosen"
    (stored,) = [d for d in db.jobs.docs.values() if d["_id"] == body["id"]]
    assert stored["basis"] == {"kind": "code", "name": "wbm", "version": "23.9.0"}
    assert stored["dataset_id"] is None and stored["model_input_ids"] == [] and "sim_id" not in stored
    (event,) = [e for e in db.audit_events.docs.values() if e["action"] == "simulation_derived_from_code"]
    assert event["target_id"] == body["id"] and event["detail"] == {"code_name": "wbm", "code_version": "23.9.0"}


def test_a_user_can_create_more_than_one_code_draft(api, manifest_served):
    assert derive(api).status_code == 201 and derive(api).status_code == 201


@pytest.mark.parametrize(
    "answer, version, status_code, code",
    [
        (manifest(), "22.1.1", 422, "wbm_code_not_current"),  # legacy
        (manifest(v23="withdrawn"), "23.9.0", 422, "wbm_code_not_current"),
        (manifest(pin23=None), "23.9.0", 422, "wbm_code_no_container"),  # current, but nothing pinned
        (manifest(), "9.9.9", 422, "wbm_code_unknown"),
        (OSError("down"), "23.9.0", 503, "wbm_code_manifest_unreadable"),
    ],
)
def test_a_version_that_is_not_current_and_pinned_is_refused_with_a_stable_code(
    api, db, serve_manifest, answer, version, status_code, code
):
    serve_manifest(answer)
    response = derive(api, version=version)
    assert response.status_code == status_code, response.text
    assert response.json()["detail"]["code"] == code
    assert response.json()["detail"]["message"]
    assert db.jobs.docs == {}


def test_the_refusal_says_which_versions_can_be_started_from(api, serve_manifest):
    serve_manifest(manifest())
    detail = derive(api, version="22.1.1").json()["detail"]
    assert detail["state"] == "legacy" and detail["startable"] == ["23.9.0"] and "23.9.0" in detail["message"]


def test_a_withdrawn_versions_reason_is_in_the_message(api, serve_manifest):
    serve_manifest(manifest(v23="withdrawn", reason="wrong runoff"))
    assert "wrong runoff" in derive(api).json()["detail"]["message"]


def test_a_code_that_is_not_wbm_is_unknown(api, manifest_served):
    response = api.post("/api/v1/jobs/derive-code", json={"name": "other", "version": "1"}, headers=HEADERS)
    assert response.status_code == 422 and response.json()["detail"]["code"] == "wbm_code_unknown"


def test_the_workspace_gate_applies(api, db, manifest_served, monkeypatch):
    monkeypatch.setattr(settings, "WORKSPACE_ENABLED", False)
    response = derive(api)
    assert response.status_code == 403 and response.json()["detail"]["code"] == "workspace_disabled"
    assert db.jobs.docs == {}


def test_creating_needs_a_signed_in_account(api, manifest_served):
    assert api.post("/api/v1/jobs/derive-code", json={"version": "23.9.0"}).status_code in (401, 403)


def test_the_preview_shows_the_draft_and_stores_nothing(api, db, manifest_served):
    response = api.get("/api/v1/jobs/derive-code/wbm/23.9.0", headers=HEADERS)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["id"] == "" and body["basis"] == {"kind": "code", "name": "wbm", "version": "23.9.0"}
    assert db.jobs.docs == {} and not [e for e in db.audit_events.docs.values()]
    refused = api.get("/api/v1/jobs/derive-code/wbm/22.1.1", headers=HEADERS)
    assert refused.status_code == 422 and refused.json()["detail"]["code"] == "wbm_code_not_current"


# ---- the basis in every response -----------------------------------------------------------------


def test_a_draft_stored_before_basis_reads_as_a_snapshot_basis_on_its_dataset_id(api, db):
    db.jobs.docs["job-1"] = make_job("job-1", ALICE, "DRAFT")
    body = api.get("/api/v1/jobs/job-1", headers=HEADERS).json()
    assert body["basis"] == {"kind": "snapshot", "id": "ds-1"} and body["dataset_id"] == "ds-1"


def test_a_new_snapshot_draft_stores_its_basis_and_keeps_a_null_list(api, db):
    body = api.post("/api/v1/jobs/derive/ds-1", json={}, headers=HEADERS).json()
    assert body["basis"] == {"kind": "snapshot", "id": "ds-1"} and body["model_input_ids"] is None
    assert db.jobs.docs[body["id"]]["basis"] == {"kind": "snapshot", "id": "ds-1"}


def test_the_list_route_carries_the_basis_of_both_kinds(api, db, draft):
    db.jobs.docs["job-1"] = make_job("job-1", ALICE, "DRAFT")
    items = api.get("/api/v1/jobs", headers=HEADERS).json()["items"]
    assert {i["basis"]["kind"] for i in items} == {"snapshot", "code"}


def test_another_user_cannot_see_a_code_draft(api, draft):
    assert api.get(f"/api/v1/jobs/{draft['id']}", headers=BOB_HEADERS).status_code == 404
    assert api.patch(f"/api/v1/jobs/{draft['id']}", json={"slug": "x"}, headers=BOB_HEADERS).status_code == 404


# ---- PATCH ---------------------------------------------------------------------------------------


def test_the_period_and_the_outputs_are_saved_without_a_snapshot_to_read(api, draft):
    response = patch(
        api, draft["id"],
        parameters={"temporal_range_start": "2001-02-15", "temporal_range_end": "2003-12-31", "variables": ["runoff"]},
    )
    # a start on a day an output file does not begin on is a finding of the checklist, not a refusal of the save
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["parameters"]["temporal_range_start"] == "2001-02-15" and body["parameters"]["variables"] == ["runoff"]
    assert body["basis"] == draft["basis"] and body["model_input_ids"] == []


def test_a_custom_parameter_is_checked_against_the_tree_and_kept(api, draft):
    response = patch(
        api, draft["id"],
        parameters={"temporal_range_start": "2001-01-01", "temporal_range_end": "2002-12-31", "variables": ["runoff"],
                    "custom_params": {"Spinup.Loops": "10", "Routing.velocity": "2.5"}},
    )
    assert response.status_code == 200, response.text
    assert response.json()["parameters"]["custom_params"] == {"Spinup.Loops": "10", "Routing.velocity": "2.5"}
    assert response.json()["model_input_ids"] == []


def test_a_value_the_tree_refuses_is_a_422_at_its_path_and_nothing_is_saved(api, db, draft):
    before = copy.deepcopy(db.jobs.docs[draft["id"]]["parameters"])
    response = patch(
        api, draft["id"],
        parameters={"temporal_range_start": "2001-01-01", "temporal_range_end": "2002-12-31", "variables": ["runoff"],
                    "custom_params": {"Spinup.Loops": "-2", "Projection": "x"}},
    )
    assert response.status_code == 422
    detail = response.json()["detail"]
    assert detail["code"] == "invalid_custom_params" and set(detail["errors"]) == {"Spinup.Loops", "Projection"}
    assert db.jobs.docs[draft["id"]]["parameters"] == before


def test_a_dataset_choice_adds_its_model_input_to_the_list(api, db, draft, bucket, catalogue):
    response = patch(api, draft["id"], parameters=choosable_params())
    assert response.status_code == 200, response.text
    body = response.json()
    # every input a choice reads, in the order the choices read them; nothing is there that no choice reads
    assert body["model_input_ids"] == [NETWORK_IN, CLIMATE, SOIL]
    assert body["effective_model_input_ids"] == [NETWORK_IN, CLIMATE, SOIL]
    assert body["effective_model_input_state"] == "chosen"


def test_dropping_the_choice_drops_the_input_and_the_list_stays_a_list(api, db, draft, bucket, catalogue):
    patch(api, draft["id"], parameters=choosable_params())
    params = choosable_params()
    for key in ("MT_Precip.Primary", "MT_airT.Primary"):
        del params["custom_params"][key]
    body = patch(api, draft["id"], parameters=params).json()
    assert body["model_input_ids"] == [NETWORK_IN, SOIL]
    params["custom_params"] = {}
    assert patch(api, draft["id"], parameters=params).json()["model_input_ids"] == []


def test_a_list_sent_alone_keeps_only_the_inputs_a_choice_reads(api, db, draft, bucket, catalogue):
    # nothing reads the Climate input yet, so a code basis (no base list to keep it for) holds no list entry
    body = patch(api, draft["id"], model_input_ids=[CLIMATE]).json()
    assert body["model_input_ids"] == []
    assert patch(api, draft["id"], model_input_ids=[CLIMATE, CLIMATE]).status_code == 422
    assert patch(api, draft["id"], model_input_ids=["a" * 64]).status_code == 422


def test_a_dataset_the_inputs_do_not_offer_for_the_field_is_refused(api, draft, bucket, catalogue):
    params = choosable_params(**{"MT_Precip.Primary": AIR})
    response = patch(api, draft["id"], parameters=params)
    assert response.status_code == 422
    assert "MT_Precip.Primary" in response.json()["detail"]["errors"]


def test_the_basis_cannot_be_changed_by_a_save(api, db, draft):
    response = patch(api, draft["id"], basis={"kind": "snapshot", "id": "ds-1"}, slug="x")
    assert response.status_code == 200
    assert response.json()["basis"] == draft["basis"] and db.jobs.docs[draft["id"]]["dataset_id"] is None


def test_climatology_is_refused_for_a_code_basis_and_standard_is_not(api, draft):
    base = {"temporal_range_start": "", "temporal_range_end": "", "variables": ["runoff"]}
    refused = patch(api, draft["id"], parameters={**base, "post_processing": "climatology"})
    assert refused.status_code == 422 and refused.json()["detail"]["code"] == "climatology_unavailable"
    assert patch(api, draft["id"], parameters={**base, "post_processing": "standard"}).status_code == 200


def test_a_submitted_draft_is_not_editable_whatever_its_basis(api, db, draft):
    db.jobs.docs[draft["id"]]["status"] = "PENDING"
    assert patch(api, draft["id"], slug="x").status_code == 409


def test_a_snapshot_draft_is_patched_as_before(api, db):
    db.jobs.docs["job-1"] = make_job("job-1", ALICE, "DRAFT")
    response = patch(api, "job-1", parameters={"temporal_range_start": "2000-01-01", "temporal_range_end": "2000-06-30", "variables": ["runoff"]})
    assert response.status_code == 200 and response.json()["basis"] == {"kind": "snapshot", "id": "ds-1"}


# ---- submit and publish ---------------------------------------------------------------------------


def test_a_submit_of_a_code_basis_is_refused_with_a_code_and_kept_as_the_drafts_error(api, db, draft):
    response = api.post(f"/api/v1/jobs/{draft['id']}/submit", headers=HEADERS)
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "code_basis_not_runnable_yet"
    stored = db.jobs.docs[draft["id"]]
    assert stored["status"] == "DRAFT" and stored["last_submit_error"]["code"] == "code_basis_not_runnable_yet"
    assert db.cleanup_calls == []


def test_a_publish_of_a_code_basis_is_refused_with_a_code(api, db, draft):
    response = api.post(f"/api/v1/jobs/{draft['id']}/publish", json={"about": {}}, headers=HEADERS)
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "code_basis_not_publishable"
    assert "publish" not in db.jobs.docs[draft["id"]] or db.jobs.docs[draft["id"]]["publish"] is None
    assert db.publish_calls == []


# ---- a copy ----------------------------------------------------------------------------------------


def test_a_copy_of_a_code_draft_starts_from_the_same_version(api, db, draft, bucket, catalogue):
    patch(api, draft["id"], parameters=choosable_params(), slug="mine")
    response = api.post(f"/api/v1/jobs/{draft['id']}/duplicate", headers=HEADERS)
    assert response.status_code == 201, response.text
    copy_ = response.json()
    assert copy_["id"] != draft["id"]
    assert copy_["basis"] == draft["basis"] and copy_["dataset_id"] is None and copy_["dataset_title"] == "WBM 23.9.0"
    assert copy_["model_input_ids"] == [NETWORK_IN, CLIMATE, SOIL]
    assert copy_["parameters"]["custom_params"] == choosable_params()["custom_params"]
    event = [e for e in db.audit_events.docs.values() if e["action"] == "simulation_duplicated"][-1]
    assert event["detail"]["basis"] == draft["basis"]


# ---- the reads served under the code version -------------------------------------------------------


def walk(nodes):
    for n in nodes:
        yield n
        yield from walk(n.get("children", []))


def served(api, version="23.9.0", ids=()) -> dict:
    response = api.get(f"/api/v1/repository/wbm-code/{version}/model-parameters", params={"model_input_ids": list(ids)})
    assert response.status_code == 200, response.text
    return {n["path"]: n for n in walk(response.json()["groups"]) if "path" in n}


def test_the_parameters_are_the_trees_with_the_composed_base_as_current(api, bucket, catalogue):
    fields = served(api)
    assert fields["Routing.method"]["current"] == "LRR"
    assert fields["Network"].get("current") in (None, "")
    assert fields["MT_Precip.Primary"].get("current") in (None, "")
    body = api.get("/api/v1/repository/wbm-code/22.1.1/model-parameters").json()
    assert body["code_version"] == "22.1.1"


def test_the_datasets_of_every_input_are_offered_as_choices_for_the_required_fields(api, bucket, catalogue):
    fields = served(api)
    precip = {c["value"] for c in fields["MT_Precip.Primary"]["candidates"]}
    assert PRECIP in precip
    roots = {c["value"] for c in fields["rootingDepth"]["candidates"]}
    assert ROOT in roots
    network = {c["value"] for c in fields["Network"]["candidates"]}
    assert NETWORK in network


def test_an_unknown_version_is_a_404_for_all_three_reads(api):
    assert api.get("/api/v1/repository/wbm-code/1.0.0/model-parameters").status_code == 404
    assert api.get("/api/v1/repository/wbm-code/1.0.0/dataset-init", params={"path": "/wbm/data/x.init"}).status_code == 404
    body = {"parameters": {"temporal_range_start": "", "temporal_range_end": "", "variables": []}}
    response = api.post("/api/v1/repository/wbm-code/1.0.0/checks", json=body, headers=HEADERS)
    assert response.status_code == 404 and response.json()["detail"]["code"] == "wbm_code_unknown"


def test_a_dataset_init_is_read_from_the_drafts_own_list_of_inputs(api, bucket, catalogue):
    ask = lambda ids: api.get(  # noqa: E731
        "/api/v1/repository/wbm-code/23.9.0/dataset-init", params={"path": PRECIP, "model_input_ids": ids}
    )
    found = ask([CLIMATE])
    assert found.status_code == 200, found.text
    assert found.json()["path"] == PRECIP and found.json()["Code_Name"]
    # an input the draft does not list is not read: a code basis has no inputs of its own to fall back on
    assert ask([SOIL]).status_code == 404 and ask([]).status_code == 404
    bad = api.get("/api/v1/repository/wbm-code/23.9.0/dataset-init", params={"path": "/etc/passwd"})
    assert bad.status_code == 422 and bad.json()["detail"]["code"] == "invalid_path"


def checks(api, parameters: dict, ids=(), headers=HEADERS, version="23.9.0"):
    return api.post(
        f"/api/v1/repository/wbm-code/{version}/checks",
        json={"parameters": parameters, "model_input_ids": list(ids)},
        headers=headers,
    )


def test_an_empty_draft_is_told_everything_it_lacks_at_the_keys(api, bucket, catalogue):
    response = checks(api, {"temporal_range_start": "", "temporal_range_end": "", "variables": ["runoff", "discharge"]})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["compute"] is None
    # the cross rules that say the same of the same keys (no start, no network, no soil) are not repeated
    assert [(e["rule"], e["paths"]) for e in body["errors"]] == [
        ("required_input", ["Network"]),
        ("required_input", ["MT_Precip.Primary"]),
        ("required_input", ["soilAWCapacity"]),
        ("required_input", ["rootingDepth"]),
        ("required_input", ["MT_airT.Primary"]),
        ("run_period_required", ["MT_Code_Name.Run_Start", "MT_Code_Name.Run_End"]),
    ]
    assert all(e["level"] == "error" and e["message"] for e in body["errors"])


def test_a_complete_draft_has_no_error_of_the_checklist(api, bucket, catalogue):
    body = checks(api, complete_params(), ids=[NETWORK_IN, CLIMATE, SOIL]).json()
    assert [e for e in body["errors"] if e["rule"] in {
        "required_input", "run_period_required", "run_start_not_aligned", "run_period_outside_forcing"}] == []
    assert body["files_checked"] is True


def test_a_period_outside_the_forcings_coverage_is_an_error_at_its_date(api, bucket, catalogue):
    params = complete_params()
    params["temporal_range_end"] = "2019-12-31"
    body = checks(api, params, ids=[NETWORK_IN, CLIMATE, SOIL]).json()
    (error,) = [e for e in body["errors"] if e["rule"] == "run_period_outside_forcing"]
    assert error["paths"] == ["MT_Code_Name.Run_End"] and "1980-01-01 to 2018-12-31" in error["message"]


def test_a_start_that_is_not_the_first_of_an_output_file_is_an_error(api, bucket, catalogue):
    params = complete_params()
    params["temporal_range_start"] = "2001-03-01"
    body = checks(api, params, ids=[NETWORK_IN, CLIMATE, SOIL]).json()
    (error,) = [e for e in body["errors"] if e["rule"] == "run_start_not_aligned"]
    assert error["paths"] == ["MT_Code_Name.Run_Start"]


def test_the_cross_rules_judge_the_composed_init(api, bucket, catalogue):
    # a dataset that ends before the run does, with the files of the inputs read: the rule of the tree, on a code basis
    params = complete_params()
    params["temporal_range_end"] = "2018-12-31"
    bucket.drop_days_after(CLIMATE, "2005-12-31")
    body = checks(api, params, ids=[NETWORK_IN, CLIMATE, SOIL]).json()
    assert "dataset_file_coverage" in {e["rule"] for e in body["errors"]}


def test_checks_need_a_signed_in_account_like_the_snapshots(api):
    body = {"parameters": {"temporal_range_start": "", "temporal_range_end": "", "variables": []}}
    assert api.post("/api/v1/repository/wbm-code/23.9.0/checks", json=body).status_code in (401, 403)


def test_the_snapshot_checks_route_is_unchanged_in_shape(api, db):
    # a snapshot that does not exist is still a 404 of the same route family
    body = {"parameters": {"temporal_range_start": "2000-01-01", "temporal_range_end": "2000-12-31", "variables": []}}
    response = api.post("/api/v1/repository/datasets/nope/checks", json=body, headers=HEADERS)
    assert response.status_code == 404
