"""A draft that starts from a WBM code version (ADR 0050, slice A): creating it, editing it, checking it.

The composition and the checklist are tested alone in tests/test_wbm_compose.py. Here the routes: `POST
/jobs/derive-code` (and its preview), the manifest's container pin it needs, PATCH on a code basis, the
refusals of a submit and a publish, a copy, and the three reads served under the code version
(`/repository/wbm-code/{version}/model-parameters|dataset-init|checks`). The model inputs are the recorded
ones (`tests/s3_fake.py`); the snapshot basis keeps its own tests, which this change leaves as they were.
"""

from __future__ import annotations

import asyncio
import copy
import json
import math
import os
import subprocess
import sys

import pytest
from slurmly.exceptions import SbatchError, SSHTransportError
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import jobs as jobs_router
from app.api.v1 import repository as repository_router
from app.api.v1 import users as users_router
from app.api.v1 import wbm_code as wbm_code_router
from app.core.config import settings
from app.models.generated.snapshot import OpenGHMSnapshotMetadata
from app.models.job import CodeBasis
from app.models.repository import build_envelope
from app.services import compute_estimate, draft_basis, job_script, model_parameters, slurm, wbm_code
from app.wbm_init import cross_rules, tree
from app.services.wbm_code import ManifestInvalid, parse_manifest

from model_input_docs import published
from conftest import REMOTE_BASE
from route_helpers import OUTPUT_BASE, make_job, make_user, token_for
from s3_fake import MODEL_INPUTS, FakeBucket
from test_wbm_raster_grid import nc_classic, tiff

#: the real extent reads, which conftest replaces for a test that does not ask for them (`extents`)
REAL_READ_EXTENTS = cross_rules.read_extents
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
    """Every required input, as the checks see them. A PATCH keeps all of it except the rooting depth that
    needs a copy (`choosable_params`)."""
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
    """`complete_params` with only what a save accepts of the recorded inputs: the rooting depth that needs
    no copy."""
    return complete_params(rootingDepth=ROOT_PLAIN, **custom)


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


SUBMIT_CELLS = 100_000
CONUS_FILE = "network/hyd_5m_CONUS_mississippi_patched.asc"


@pytest.fixture
def cells(db, catalogue):
    """The recorded network input declares no cells; the manifest of a real one states them."""
    for entry in db.model_inputs.docs[NETWORK_IN]["document"]["networks"]:
        if entry["file"] == CONUS_FILE:
            entry["cells"] = SUBMIT_CELLS


@pytest.fixture
def sent(monkeypatch) -> list:
    """What the submit hands slurmly: `(job, body, compute)`, answered like conftest's fake."""
    calls: list = []
    real = slurm.submit_job

    async def recording(job, snapshot, body, post_processing=False, shape=None, compute=None):
        calls.append((job, body, compute))
        return await real(job, snapshot, body, post_processing, shape, compute)

    monkeypatch.setattr(slurm, "submit_job", recording)
    return calls


@pytest.fixture
def ready(api, draft, bucket, cells) -> dict:
    """A draft with every required input, the recorded inputs as its list, and a network of known size."""
    response = patch(api, draft["id"], parameters=choosable_params())
    assert response.status_code == 200, response.text
    return response.json()


def submit(api, job_id: str):
    return api.post(f"/api/v1/jobs/{job_id}/submit", headers=HEADERS)


def changes_of(body: str) -> dict:
    start = body.index("<<'OPENGHM_CHANGES'\n") + len("<<'OPENGHM_CHANGES'\n")
    return json.loads(body[start : body.index("\nOPENGHM_CHANGES", start)])


def test_a_complete_code_draft_is_submitted_on_the_code_with_the_whole_init(api, db, ready, sent):
    response = submit(api, ready["id"])
    assert response.status_code == 202, response.text
    out = response.json()
    assert out["status"] == "SUBMITTED" and out["basis"] == ready["basis"] and out["dataset_id"] is None
    sim_id = out["sim_id"]
    ((job, body, compute),) = sent
    # 2001-01-01 to 2003-12-31 is 1095 days on 100,000 cells: 18 + 5e-6 x 1e5 x 1095 s
    found = compute_estimate.estimate_from_cells(compute_estimate.CodeShape(1095, SUBMIT_CELLS))
    assert compute == (found.cores, found.walltime) == (1, "31:58")
    assert f"wbm/23.9.0 --id {sim_id} --model-input {NETWORK_IN} --model-input {CLIMATE} --model-input {SOIL} --cores 1" in body
    assert "--walltime 31:58 --spool cache" in body and "snapshot fetch" not in body
    assert 'code fetch --config "$1" wbm/23.9.0' in body
    listed = " ".join(f"--model-input {mi_id}" for mi_id in (NETWORK_IN, CLIMATE, SOIL))
    assert f'sim fetch-inputs --config "$1" --code wbm/23.9.0 {listed} --changes "$3"' in body
    changes = changes_of(body)
    assert changes["base"] == "empty" and changes["code_version"] == "23.9.0"
    assert changes["set"] | {} == {
        "ID": sim_id.replace("-", "_"),
        "MT_Code_Name.Output_dir": f"/wbm/wbm_output/{sim_id.replace('-', '_')}/",
        "Projection": "epsg:4326",
        "Routing.method": "LRR",
        "Output_vars": "runoff discharge",
        "MT_Code_Name.Run_Start": "2001-01-01",
        "MT_Code_Name.Run_End": "2003-12-31",
        **{k: v for k, v in complete_params(rootingDepth=ROOT_PLAIN)["custom_params"].items()},
    }
    # the claim records what the continuation needs, from the plan and not from a snapshot
    stored = db.jobs.docs[ready["id"]]
    assert stored["status"] == "SUBMITTED" and stored["submit_script"]["cores"] == 1
    assert stored["submit_script"]["walltime"] == "31:58" and stored["submit_script"]["continuation_walltime"] is None
    assert stored["compute_asked"] == "first" and stored["last_submit_error"] is None if "last_submit_error" in stored else True
    spec = slurm.build_continuation_spec(stored)
    assert (spec.cpus_per_task, spec.time_limit) == (1, "31:58") and "dataset_id" not in spec.metadata
    (event,) = [e for e in db.audit_events.docs.values() if e["action"] == "job_submitted"]
    assert event["detail"]["code_version"] == "23.9.0" and event["detail"]["dataset_id"] is None


def test_the_drafts_own_cores_are_asked_when_larger_than_the_estimates(api, db, ready, sent):
    assert api.patch(f"/api/v1/jobs/{ready['id']}", json={"slurm_config": {"cores": 12}}, headers=HEADERS).status_code == 200
    assert submit(api, ready["id"]).status_code == 202
    assert sent[0][2][0] == 12 and "--cores 12" in sent[0][1]


def test_the_spec_slurmly_is_given_carries_the_plans_cores_and_walltime(api, db, ready, sent):
    submit(api, ready["id"])
    (job, _body, compute) = sent[0]
    spec = slurm.build_job_spec(job, draft_basis.snapshot_of(CodeBasis(name="wbm", version="23.9.0")), "x", compute=compute)
    assert (spec.cpus_per_task, spec.time_limit) == (1, "31:58")
    assert "dataset_id" not in spec.metadata and spec.metadata["openghm_job_id"] == ready["id"]


def test_an_incomplete_draft_is_refused_with_the_checks_findings_and_stays_a_draft(api, db, draft, cells, sent):
    response = submit(api, draft["id"])
    assert response.status_code == 422
    detail = response.json()["detail"]
    assert detail["code"] == "cross_rules_failed" and detail["message"].startswith("This draft would stop")
    assert {e["rule"] for e in detail["errors"]} == {"required_input", "run_period_required"}
    assert all(set(e) == {"rule", "level", "message", "paths"} for e in detail["errors"])
    assert [e["paths"] for e in detail["errors"] if e["rule"] == "required_input"][0] == ["Network"]
    stored = db.jobs.docs[draft["id"]]
    assert stored["status"] == "DRAFT" and stored["last_submit_error"]["code"] == "cross_rules_failed"
    assert sent == [] and db.cleanup_calls == []


def test_the_submits_findings_are_the_checks_endpoint_findings(api, db, ready, bucket, sent):
    params = complete_params(rootingDepth=ROOT_PLAIN)
    params["temporal_range_end"] = "2025-12-31"
    assert patch(api, ready["id"], parameters=params).status_code == 200
    refused = submit(api, ready["id"]).json()["detail"]["errors"]
    asked = checks(api, params, ids=[NETWORK_IN, CLIMATE, SOIL]).json()["errors"]
    assert refused == asked and "run_period_outside_forcing" in {e["rule"] for e in refused}
    assert sent == []


def test_checks_return_the_estimate_labelled_unmeasured(api, ready):
    body = checks(api, ready["parameters"], ids=ready["model_input_ids"]).json()
    compute = body["compute"]
    assert compute["basis"] == "cells" and compute["reference"] == {}
    assert (compute["cells"], compute["modules"], compute["simulated_days"]) == (SUBMIT_CELLS, [], 1095)
    assert compute["reference_days"] == 1095 and compute["capped"] is False
    assert (compute["cores"], compute["walltime"], compute["walltime_seconds"]) == (1, "31:58", 1918)
    assert compute["estimated_seconds"] == 566 and compute["estimated_seconds_again"] is None
    assert compute["memory_bytes"] == math.ceil(0.7e9 + 4.0e3 * SUBMIT_CELLS)
    assert body["errors"] == []


def test_checks_take_the_drafts_cores_like_a_snapshots(api, ready):
    body = {"parameters": ready["parameters"], "model_input_ids": ready["model_input_ids"], "slurm_config": {"cores": 9}}
    response = api.post("/api/v1/repository/wbm-code/23.9.0/checks", json=body, headers=HEADERS)
    assert response.json()["compute"]["cores"] == 9


def test_checks_have_no_estimate_until_the_period_and_the_networks_cells_are_known(api, db, draft, bucket, catalogue):
    # a network that states no cells
    params = complete_params()
    body = checks(api, params, ids=[NETWORK_IN, CLIMATE, SOIL]).json()
    assert body["compute"] is None
    # no period
    for entry in db.model_inputs.docs[NETWORK_IN]["document"]["networks"]:
        entry["cells"] = 5
    assert checks(api, {**params, "temporal_range_start": "", "temporal_range_end": ""}, ids=[NETWORK_IN, CLIMATE, SOIL]).json()["compute"] is None
    assert checks(api, params, ids=[NETWORK_IN, CLIMATE, SOIL]).json()["compute"]["cells"] == 5


def test_a_network_that_states_no_cells_cannot_be_sized_and_nothing_is_queued(api, db, draft, bucket, catalogue, sent):
    assert patch(api, draft["id"], parameters=choosable_params()).status_code == 200
    detail = submit(api, draft["id"]).json()["detail"]
    assert detail["code"] == "compute_not_estimable" and "cells" in detail["message"]
    assert db.jobs.docs[draft["id"]]["status"] == "DRAFT" and sent == []


def test_a_run_estimated_over_two_weeks_is_refused_as_run_over_limit(api, db, ready, sent):
    for entry in db.model_inputs.docs[NETWORK_IN]["document"]["networks"]:
        entry["cells"] = 500_000_000
    detail = submit(api, ready["id"]).json()["detail"]
    assert detail["code"] == "run_over_limit" and detail["limit_seconds"] == 14 * 24 * 3600
    assert detail["estimated_seconds"] > detail["limit_seconds"] and "not from a measured run" in detail["message"]
    assert db.jobs.docs[ready["id"]]["status"] == "DRAFT" and sent == []


def test_a_run_needing_more_memory_than_a_job_can_have_is_refused(api, db, ready, sent):
    for entry in db.model_inputs.docs[NETWORK_IN]["document"]["networks"]:
        entry["cells"] = 70_000_000
    params = {**ready["parameters"], "temporal_range_start": "2001-01-01", "temporal_range_end": "2001-01-31"}
    assert patch(api, ready["id"], parameters=params).status_code == 200
    detail = submit(api, ready["id"]).json()["detail"]
    assert detail["code"] == "run_over_memory_limit" and detail["limit_bytes"] < detail["memory_bytes"]
    assert sent == []


@pytest.mark.parametrize(
    "answer, status_code, code",
    [
        (manifest(v23="withdrawn", reason="wrong runoff"), 422, "wbm_code_withdrawn"),
        (manifest(pin23=None), 422, "wbm_code_no_container"),
        (OSError("down"), 503, "wbm_code_manifest_unreadable"),
    ],
)
def test_code_that_cannot_run_any_more_refuses_the_submit(api, db, ready, serve_manifest, sent, answer, status_code, code):
    serve_manifest(answer)
    wbm_code.reset()
    response = submit(api, ready["id"])
    assert response.status_code == status_code and response.json()["detail"]["code"] == code
    assert db.jobs.docs[ready["id"]]["status"] == "DRAFT" and sent == []


def test_a_draft_on_legacy_code_may_still_run(api, db, ready, serve_manifest, sent):
    # a new draft cannot start from legacy code, an existing one runs on it, as a snapshot draft does
    serve_manifest(manifest(v23="legacy"))
    wbm_code.reset()
    assert submit(api, ready["id"]).status_code == 202


def test_the_anvil_gate_and_the_unsupported_fields_apply(api, db, ready, monkeypatch, sent):
    monkeypatch.setattr(settings, "ANVIL_OPENGHM_HOME", "")
    assert submit(api, ready["id"]).json()["detail"]["code"] == "anvil_not_configured"
    monkeypatch.setattr(settings, "ANVIL_OPENGHM_HOME", "/home/x-openghm/apps/openghm/abc1234")
    db.jobs.docs[ready["id"]]["parameters"]["spatial_domain"] = {"north": 1, "south": 0, "east": 1, "west": 0}
    assert submit(api, ready["id"]).json()["detail"]["code"] == "unsupported_fields"
    assert sent == []


def test_a_list_that_does_not_match_the_choices_is_refused_like_a_snapshots(api, db, ready, sent):
    # an input no choice reads any more: a save would have dropped it
    custom = db.jobs.docs[ready["id"]]["parameters"]["custom_params"]
    del custom["MT_Precip.Primary"], custom["MT_airT.Primary"]
    detail = submit(api, ready["id"]).json()["detail"]
    assert detail["code"] == "invalid_model_inputs" and "does not match the datasets chosen" in detail["message"]
    assert sent == [] and db.jobs.docs[ready["id"]]["status"] == "DRAFT"


@pytest.mark.parametrize(
    "failure, code",
    [(SbatchError(command="sbatch run.sh", exit_status=1, stderr="Invalid account"), "sbatch_rejected"), (SSHTransportError("down"), "anvil_unreachable")],
)
def test_a_submit_slurm_does_not_take_gives_the_draft_back_as_a_snapshots_does(api, db, ready, monkeypatch, failure, code):
    async def fails(*args, **kwargs):
        raise failure

    monkeypatch.setattr(slurm, "submit_job", fails)
    response = submit(api, ready["id"])
    assert response.json()["detail"]["code"] == code
    assert db.jobs.docs[ready["id"]]["status"] == "DRAFT"


def test_the_status_of_a_code_run_names_its_basis(api, db, ready, sent):
    submit(api, ready["id"])
    body = api.get(f"/api/v1/jobs/{ready['id']}/status", headers=HEADERS).json()
    assert body["basis"] == {"kind": "code", "name": "wbm", "version": "23.9.0"}
    assert body["status"] == "SUBMITTED" and body["sim_id"]


def test_the_status_of_a_snapshot_run_names_its_basis_too(api, db):
    db.jobs.docs["job-1"] = make_job("job-1", ALICE, "DRAFT")
    body = api.get("/api/v1/jobs/job-1/status", headers=HEADERS).json()
    assert body["basis"] == {"kind": "snapshot", "id": "ds-1"}


def test_the_output_and_files_of_a_code_run_are_read_from_its_work_directory(api, db, ready, sent):
    out = submit(api, ready["id"]).json()
    from app.services import wbm_output

    source = wbm_output.run_source(db.jobs.docs[ready["id"]])
    assert source.kind == "run" and source.ref == out["work_dir"]


def test_the_outcome_writer_reads_a_simulation_json_that_records_a_code(tmp_path):
    """`outcome.json` of a run on a code version: `simulation.json` has `code` and no `snapshot`."""
    work = tmp_path / "work"
    (work / "wbm_output" / "sim-1").mkdir(parents=True)
    (work / "wbm_output" / "sim-1" / "x.log").write_text("All Done!\n")
    (work / "wbm_output" / "sim-1" / "daily.nc").write_bytes(b"nc")
    (work / "wbm_init").mkdir()
    (work / "wbm_init" / "run.init").write_text("ID => 'x',\n")
    (work / "simulation.json").write_text(json.dumps({
        "simulation_id": "sim-1", "code": {"name": "wbm", "version": "23.9.0", "treeHash": "b" * 64},
        "init": "run.init", "exit_code": 0, "spool": {"first": True},
    }))
    env = {
        "PATH": os.environ["PATH"], "OG_SIM_ID": "sim-1", "OG_WORK_DIR": str(work), "OG_SNAPSHOT_ID": "",
        "OG_CODE": "wbm/23.9.0", "OG_COMMIT": "abc1234", "OG_STARTED": "2026-11-26T00:00:00Z", "OG_PHASE": "check",
        "OG_RC_fetch": "0", "OG_RC_run": "0", "SLURM_SUBMIT_DIR": str(tmp_path),
    }
    done = subprocess.run([sys.executable, "-c", job_script.OUTCOME_PY], env=env, capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    record = json.loads((tmp_path / "outcome.json").read_text())
    assert record["ok"] is True and record["staged"] is True and record["spool_first"] is True
    assert record["code"] == "wbm/23.9.0" and record["snapshot_id"] == ""
    assert record["output"]["nc_count"] == 1


# ---- publish without a base (section 6) ------------------------------------------------------------

SNAPSHOT_HASH = "e" * 64
CONTAINER = {
    "image": "wbm-v2-lite", "version": "2.0.0", "digest": PIN["digest"],
    "oras": "oras://registry.example.org/openghm/wbm-v2-lite@sha256:" + "9" * 64,
    "https": "https://s3.example.org/openghm/containers/wbm-v2-lite/2.0.0/wbm-v2-lite-2.0.0.sif",
}
DICTIONARY = (
    "Var\tRank\tFull_name\tPar_name\tLegend\tUnits\tOrg_units\tScale\n"
    "runoff\t1\tRunoff\tRunoff\t['x']\t['mm/day']\t['mm/day']\t['']\n"
    "discharge\t4\tDischarge\tDischarge\t['x']\t['m3/sec']\t['m3/sec']\t['']\n"
)
ABOUT = {
    "name": "A new snapshot", "description": "From WBM code.", "creator": [{"name": "Alice"}],
    "license": "GPL-3.0-only", "keywords": ["Water Balance Model"], "tags": ["test"],
}


@pytest.fixture
def code_bucket(monkeypatch):
    """What the public bucket answers a publish with: the version's snapshot tree hash, its image's block and
    its variable dictionary (the real reads are `wbm_code`'s, which tests/conftest.py cuts off)."""
    async def tree_hash(version, manifest_hash):
        return SNAPSHOT_HASH

    async def container(pin):
        return dict(CONTAINER)

    async def text(key):
        assert key == "wbm-code/wbm/23.9.0/model/WBM_dataCube_expand.csv"
        return DICTIONARY

    monkeypatch.setattr(wbm_code, "snapshot_tree_hash", tree_hash)
    monkeypatch.setattr(wbm_code, "container_block", container)
    monkeypatch.setattr(wbm_code, "read_bucket_text", text)


@pytest.fixture
def finished(api, db, ready, sent, monkeypatch, code_bucket) -> dict:
    """The ready draft after a successful run: submitted, then COMPLETED with the record SLURM leaves."""
    from route_helpers import NOW

    assert submit(api, ready["id"]).status_code == 202
    for key, value in {"ANVIL_SSH_USERNAME": "x-openghm", "ANVIL_REMOTE_BASE_DIR": REMOTE_BASE,
                       "ANVIL_OUTPUT_BASE": OUTPUT_BASE, "ANVIL_S3CFG": "~/.s3cfg",
                       "PUBLIC_SITE_URL": "https://openghm.org"}.items():
        monkeypatch.setattr(settings, key, value)
    db.jobs.docs[ready["id"]].update(
        remote_job_dir=f"{REMOTE_BASE}/jobs/slurmly-1a2b3c4d", work_dir=f"{OUTPUT_BASE}/{db.jobs.docs[ready['id']]['sim_id']}",
        status="COMPLETED", files="present", slurm_job_id="22423480", slurm_start=NOW,
        slurm_end=NOW.replace(minute=12, second=47), slurm_max_rss="967112K", outcome={"spool_first": True},
    )
    return db.jobs.docs[ready["id"]]


def publish_it(api, job_id, about=ABOUT):
    return api.post(f"/api/v1/jobs/{job_id}/publish", json={"about": about}, headers=HEADERS)


def test_a_finished_code_draft_is_published_with_a_document_made_from_scratch(api, db, finished):
    response = publish_it(api, finished["_id"])
    assert response.status_code == 202, response.text
    stored = db.jobs.docs[finished["_id"]]["publish"]
    meta = stored["metadata"]
    OpenGHMSnapshotMetadata.model_validate(meta)
    assert meta["id"] == stored["snapshot_id"] and "isBasedOn" not in meta["about"]
    assert meta["simulation"]["init"] == f"{finished['sim_id']}.init"
    assert meta["simulation"]["temporalCoverage"] == {"start": "2001-01-01", "end": "2003-12-31"}
    assert [v["role"] for v in meta["simulation"]["inputVariables"]] == ["precipitation", "airTemperature"]
    assert [v["name"] for v in meta["simulation"]["outputVariables"]] == ["runoff", "discharge"]
    assert meta["uses"]["modelCode"] == {"name": "wbm", "version": "23.9.0", "treeHash": SNAPSHOT_HASH}
    assert meta["uses"]["container"] == CONTAINER
    assert [i["id"] for i in meta["uses"]["modelInputs"]] == [NETWORK_IN, CLIMATE, SOIL]
    measured = meta["simulation"]["recommendedCompute"]["measured"]["first"]
    assert measured["cores"] == 1 and measured["maxRss"] == "967112K" and measured["simulatedDays"] == 1095
    # the same toolkit command as for a snapshot: it reads the run's own record to know there is no base
    (call,) = db.publish_calls
    assert f"snapshot publish " in call["body"] and call["metadata_text"].count("isBasedOn") == 0
    (event,) = [e for e in db.audit_events.docs.values() if e["action"] == "job_publish_submitted"]
    assert event["detail"]["code_version"] == "23.9.0" and event["detail"]["dataset_id"] is None


def test_the_document_is_stored_once_and_a_retry_reuses_it(api, db, finished):
    publish_it(api, finished["_id"])
    first = db.jobs.docs[finished["_id"]]["publish"]
    db.jobs.docs[finished["_id"]]["publish"].update(
        state="failed", failure={"cause": "publish_upload_failed", "message": "x", "retry": "same", "exit_code": 6}
    )
    again = publish_it(api, finished["_id"])
    assert again.status_code == 202, again.text
    assert db.jobs.docs[finished["_id"]]["publish"]["metadata"] == first["metadata"]


def test_a_publish_the_bucket_cannot_serve_changes_nothing(api, db, finished, monkeypatch):
    async def nothing(pin):
        return None

    monkeypatch.setattr(wbm_code, "container_block", nothing)
    before = copy.deepcopy(db.jobs.docs[finished["_id"]])
    response = publish_it(api, finished["_id"])
    assert response.status_code == 503 and response.json()["detail"]["code"] == "wbm_code_unreadable"
    assert db.jobs.docs[finished["_id"]] == before and db.publish_calls == []


def test_an_about_that_is_not_valid_is_the_same_422_as_for_a_snapshot(api, db, finished):
    response = publish_it(api, finished["_id"], about={**ABOUT, "tags": []})
    assert response.status_code == 422 and response.json()["detail"]["code"] == "invalid_about"
    assert db.publish_calls == []
    assert publish_it(api, finished["_id"], about=None).json()["detail"]["code"] == "invalid_about"


def test_a_code_draft_that_has_not_completed_is_not_publishable(api, db, draft):
    response = publish_it(api, draft["id"])
    assert response.status_code == 409 and response.json()["detail"]["code"] == "not_publishable"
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


def test_the_output_variables_of_a_version_are_its_generated_list_of_names(api):
    body = api.get("/api/v1/repository/wbm-code/23.9.0/output-variables").json()
    names = [v["name"] for v in body["variables"]]
    assert body["version"] == "23.9.0"
    assert {"runoff", "discharge"} <= set(names)
    assert names == sorted(names, key=names.index) and len(names) == len(set(names))
    assert all(n and not n.startswith("#") and " " not in n for n in names)
    other = [v["name"] for v in api.get("/api/v1/repository/wbm-code/22.1.1/output-variables").json()["variables"]]
    assert other != names and "runoff" in other


def test_the_output_variables_of_an_unknown_version_are_a_404(api):
    response = api.get("/api/v1/repository/wbm-code/1.0.0/output-variables")
    assert response.status_code == 404 and response.json()["detail"]["code"] == "wbm_code_unknown"
    assert api.get("/api/v1/repository/wbm-code/..%2Fparam_tree/output-variables").status_code == 404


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
    params["temporal_range_end"] = "2025-12-31"
    body = checks(api, params, ids=[NETWORK_IN, CLIMATE, SOIL]).json()
    (error,) = [e for e in body["errors"] if e["rule"] == "run_period_outside_forcing"]
    assert error["paths"] == ["MT_Code_Name.Run_End"] and "1980-01-01 to 2024-12-31" in error["message"]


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


# ---- a code version published again under a revision ---------------------------------------------


def test_a_revision_reads_the_parameter_tree_of_its_wbm_version():
    from app.wbm_init import tree
    assert tree.tree_version("22.1.1-r1") == "22.1.1" and tree.tree_version("23.9.0-r12") == "23.9.0"
    assert tree.tree_version("22.1.1") == "22.1.1" and tree.tree_version("9.9.9-r1") == "9.9.9-r1"
    assert tree.tree_version("22.1.1-rc") == "22.1.1-rc"


@pytest.mark.parametrize("version", ["26.10.0-r0", "26.10.0-r01", "26.10.0-r\u0663", "26.10.0-r\u00b2", "26.10.0-r 1", "26.10.0-r-1"])
def test_a_revision_must_be_a_published_revision_number(api, version):
    """`--revision` is 1 or more; `-r0`, `-r01` and non-ASCII digits name no published code, so they
    are not the WBM's known version (`str.isdigit` took them all)."""
    from app.wbm_init import tree
    assert tree.tree_version(version) == version
    for route in ("output-variables", "model-parameters"):
        assert api.get(f"/api/v1/repository/wbm-code/{version}/{route}").status_code == 404


def test_the_output_variables_of_a_revision_are_its_wbm_versions(api):
    """`22.1.1-r1` is the same WBM as `22.1.1`: the Output step was offered an empty list for it."""
    plain = [v["name"] for v in api.get("/api/v1/repository/wbm-code/22.1.1/output-variables").json()["variables"]]
    response = api.get("/api/v1/repository/wbm-code/22.1.1-r1/output-variables")
    assert response.status_code == 200
    body = response.json()
    assert body["version"] == "22.1.1-r1"  # the version asked for is echoed
    assert [v["name"] for v in body["variables"]] == plain and plain


def test_the_parameters_of_a_snapshot_published_from_a_revision_load(monkeypatch):
    """A snapshot published from `22.1.1-r1` names that version in `uses.modelCode`; its parameters are
    the tree of `22.1.1`, not `model_code_version_missing`."""
    import asyncio

    from app.services import model_parameters, run_start

    async def init_text(snapshot, snapshot_id):
        return "{ Project => 'x' }"

    monkeypatch.setattr(run_start, "read_init_text", init_text)
    for version, tree_version in (("22.1.1-r1", "22.1.1"), ("23.9.0-r2", "23.9.0"), ("26.10.0-r1", "26.10.0")):
        snapshot = {"uses": {"modelCode": {"name": "wbm", "version": version}}}
        loaded = asyncio.run(model_parameters.load(snapshot, "s"))
        assert loaded.code_version == tree_version and loaded.values == {"Project": "x"}
    unknown = {"uses": {"modelCode": {"name": "wbm", "version": "9.9.9-r1"}}}
    with pytest.raises(model_parameters.Unavailable) as exc:
        asyncio.run(model_parameters.load(unknown, "s"))
    assert exc.value.code == "model_code_version_missing"


# ---- a module whose datasets only the catalogue's other inputs hold (ADR 0046) --------------------------------


GLACIERS = MODEL_INPUTS["5ec96e37"]
GLACIER_ROOT = f"model-inputs/{GLACIERS}/"
MELT = "/wbm/data_init/glaciers/glacier_RDI40_6min_ERA-Interim_hindcast_Discharge_m.init"
AREA_1KM = "/wbm/data_init/glaciers/global_rgi6_glaciers_area_1km.init"
AREA_6MIN = "/wbm/data_init/glaciers/global_rgi6_glaciers_area_6min.init"
#: the recorded input lists the 1 km area under a second descriptor too, whose Code_Name is not its file name
AREA_RENAMED = "/wbm/data_init/glaciers/glacier_RDI6_6min_ERA-Interim_hindcast_Area_yc.init"
GLACIER_CELLS = ("glaciers/glacier_RDI40_6min_1980_m.nc", "glaciers/global_rgi6_glaciers_1km.tif", "glaciers/global_rgi6_glaciers_area_6min.tif")
LINKED = [NETWORK_IN, CLIMATE, SOIL]


@pytest.fixture
def glaciers(bucket, db, catalogue) -> str:
    """The Glaciers input in the fake bucket and the catalogue, with the v3 6-minute area beside the recorded 1 km
    one (its descriptor and its raster), as the published input holds both."""
    bucket.add_model_input("5ec96e37")
    one_km = bucket.objects[f"{GLACIER_ROOT}data_init/glaciers/global_rgi6_glaciers_area_1km.init"].decode()
    six_min = one_km.replace("area_1km", "area_6min").replace("glaciers_1km.tif", "glaciers_area_6min.tif").replace("1 km", "6 min")
    bucket.put(f"{GLACIER_ROOT}data_init/glaciers/global_rgi6_glaciers_area_6min.init", six_min)
    bucket.put(f"{GLACIER_ROOT}glaciers/global_rgi6_glaciers_area_6min.tif", tiff("II", False, scale=(0.1, 0.1, 0.0)))
    bucket.put(f"{GLACIER_ROOT}glaciers/glacier_RDI40_6min_1980_m.nc", nc_classic(1, [0.1 * i for i in range(4)], [0.1 * i for i in range(4)]))
    bucket.put(f"{GLACIER_ROOT}glaciers/global_rgi6_glaciers_1km.tif", tiff("II", False, scale=(0.0083333333, 0.0083333333, 0.0)))
    sums = bucket.objects[f"{GLACIER_ROOT}SHA256SUMS"].decode()
    sums += "".join(f"{'0' * 64}  {k}\n" for k in ("data_init/glaciers/global_rgi6_glaciers_area_6min.init", GLACIER_CELLS[2]))
    bucket.put(f"{GLACIER_ROOT}SHA256SUMS", sums)
    meta = published("5ec96e37")
    entry = dict(next(d for d in meta["datasets"] if d["init"].endswith("global_rgi6_glaciers_area_1km.init")))
    meta["datasets"].append({**entry, "code": "global_rgi6_glaciers_area_6min", "name": "Global Glacier Area Fraction, RGI-6, 6 min", "init": "data_init/glaciers/global_rgi6_glaciers_area_6min.init"})
    db.model_inputs.docs[GLACIERS] = build_envelope(meta)
    return GLACIERS


def glacier_params(**custom) -> dict:
    return complete_params(**{"Glaciers.glMelt": MELT, "Glaciers.glArea": AREA_6MIN, "rootingDepth": ROOT_PLAIN, **custom})


def test_a_module_whose_datasets_the_draft_does_not_link_is_offered_from_the_catalogue(api, glaciers):
    fields = served(api, ids=LINKED)
    module = fields["Glaciers"]
    assert module["state"] == "off" and module["switch_on"] is True and module["switch_on_reason"] is None
    for path, expected in (("Glaciers.glMelt", {MELT}), ("Glaciers.glArea", {AREA_1KM, AREA_6MIN, AREA_RENAMED})):
        field = fields[path]
        assert field["editable"] is True and {c["value"] for c in field["candidates"]} == expected, path
        # each says the input it would add, which the draft does not link yet
        assert all(c["model_input"]["id"] == GLACIERS and c["linked"] is False and c["disabled"] is None for c in field["candidates"])


def test_a_module_is_offered_the_linked_inputs_datasets_before_the_catalogues(glaciers, bucket, db):
    """With the Glaciers input linked its datasets are the linked ones; the catalogue's other inputs follow them."""
    snapshot = draft_basis.snapshot_of(CodeBasis(name="wbm", version="23.9.0"))
    loaded = model_parameters.load_code("23.9.0")
    choices = asyncio.run(model_parameters.read_choices(snapshot, "", "23.9.0", asyncio.run(model_parameters.read_catalogue(db)), [GLACIERS]))
    assert choices.catalogue == () or all(c.input_id != GLACIERS for c in choices.catalogue)
    field = loaded.resolved.fields["Glaciers.glMelt"]
    offered = tree.offered_candidates(field, choices)
    assert [c.path for c in offered] == [MELT] and offered[0].linked is True


def test_a_module_the_catalogue_has_no_dataset_for_is_not_offered_and_says_so(api, bucket, catalogue):
    module = served(api, ids=LINKED)["Glaciers"]
    assert module["switch_on"] is False
    assert module["switch_on_reason"] == "The repository has no 'Glacier runoff' dataset and no 'Glacier area' dataset yet."


def test_choosing_the_catalogues_glacier_datasets_switches_the_module_on_and_adds_its_input(api, db, draft, glaciers, bucket):
    response = patch(api, draft["id"], parameters=glacier_params())
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["parameters"]["custom_params"]["Glaciers.glMelt"] == MELT
    assert GLACIERS in body["model_input_ids"] and set(body["model_input_ids"]) == {*LINKED, GLACIERS}
    assert body["effective_model_input_ids"] == body["model_input_ids"]


def test_a_module_switched_on_with_one_of_its_two_required_datasets_is_refused_at_the_module(api, db, draft, glaciers, bucket):
    params = glacier_params()
    del params["custom_params"]["Glaciers.glArea"]
    response = patch(api, draft["id"], parameters=params)
    assert response.status_code == 422
    errors = response.json()["detail"]["errors"]
    assert list(errors) == ["Glaciers"] and "Glaciers.glArea" in errors["Glaciers"]


def test_a_glacier_dataset_of_another_kind_is_refused_at_its_field(api, db, draft, glaciers, bucket):
    params = glacier_params(**{"Glaciers.glArea": MELT})  # discharge in m3/s for the area, in fraction
    response = patch(api, draft["id"], parameters=params)
    assert response.status_code == 422 and list(response.json()["detail"]["errors"]) == ["Glaciers.glArea"]


def grid_errors(api, area: str, version: str = "23.9.0") -> list[dict]:
    params = {**glacier_params(**{"Glaciers.glArea": area}), "temporal_range_start": "2001-01-01", "temporal_range_end": "2001-12-31"}
    body = checks(api, params, ids=[*LINKED, GLACIERS], version=version).json()
    return [e for e in body["errors"] if e["rule"] == "same_grid_datasets"]


@pytest.mark.parametrize("version", ["23.9.0", "26.10.0"])
def test_the_6_minute_area_is_on_the_grid_of_the_6_minute_melt_and_the_1_km_one_is_not(api, bucket, glaciers, version):
    """POST /wbm-code/{version}/checks with the Glaciers input in `model_input_ids`, as the wizard sends it."""
    assert grid_errors(api, AREA_6MIN, version) == []
    (error,) = grid_errors(api, AREA_1KM, version)
    assert "Glaciers.glMelt" in error["paths"] and "Glaciers.glArea" in error["paths"]
    assert "glacier_RDI40_6min_1980_m.nc" in error["message"] and "global_rgi6_glaciers_1km.tif" in error["message"]
    assert "6 arc-minutes" in error["message"] and "30 arc-seconds" in error["message"]


def test_without_the_glaciers_input_in_the_list_the_checks_cannot_read_the_datasets(api, bucket, glaciers):
    """What the wizard sent while its list lacked the input: the datasets are not in the run's model inputs."""
    params = {**glacier_params(), "temporal_range_start": "2001-01-01", "temporal_range_end": "2001-12-31"}
    errors = checks(api, params, ids=LINKED).json()["errors"]
    assert any("not in the snapshot's model inputs" in e["message"] for e in errors)


# ---- a dataset that covers a smaller area than the river network -------------------------------------------------

#: the Merrimack basin's soil file (`harmonized_AWC_5min_mer.init`), the Global network and the Merrimack one
AWC_MERRIMACK = "/wbm/data_init/soil/harmonized_AWC_5min_mer.init"
NET_GLOBAL = "/wbm/data/network/05min_flwdir.tif"
NET_MERRIMACK = "/wbm/data/network/Merrimack_stn210_Subset.tif"
SOIL_ROOT = f"model-inputs/{SOIL}/soil/"


@pytest.fixture
def extents(bucket, catalogue, db, monkeypatch):
    """Real extent reads (the conftest leaves them out: the recorded files hold a byte), on a Merrimack soil file whose
    header is the published one's (0.1 degree cells, -72.33 to -70.63, 42.17 to 44.17) and a global 30 arc-minute one.
    The recorded network input states no box for the Global and the Merrimack networks (the published one does): the
    Global one is given its box in the catalogue, the Merrimack one is left to its header, which is real."""
    monkeypatch.setattr(cross_rules, "read_extents", REAL_READ_EXTENTS)
    for entry in db.model_inputs.docs[NETWORK_IN]["document"]["networks"]:
        if entry["file"] == "network/05min_flwdir.tif":
            entry["spatialCoverage"] = {"northlimit": 85.0, "southlimit": -60.0, "eastlimit": 180.0, "westlimit": -180.0}
    bucket.put(
        f"model-inputs/{NETWORK_IN}/network/Merrimack_stn210_Subset.tif",
        tiff("II", False, scale=(0.1, 0.1, 0.0), size=(17, 20), tie=(0, 0, 0, -72.3, 44.2, 0.0)),
    )
    bucket.put(
        SOIL_ROOT + "Harmonized-SoilMap_AWC-mm_5min_mer.nc",
        nc_classic(1, [-72.333764 + 0.05 + 0.1 * i for i in range(17)], [44.1685 - 0.05 - 0.1 * i for i in range(20)]),
    )
    bucket.put(
        SOIL_ROOT + "Harmonized-SoilMap_AWC-mm_5min.nc",
        nc_classic(1, [-179.75 + 0.5 * i for i in range(720)], [89.75 - 0.5 * i for i in range(360)]),
    )


def coverage_findings(api, **custom) -> dict[str, dict]:
    params = {**complete_params(rootingDepth=ROOT_PLAIN, **custom), "temporal_range_start": "2001-01-01", "temporal_range_end": "2001-12-31"}
    body = checks(api, params, ids=LINKED).json()
    return {f["rule"]: f for f in [*body["errors"], *body["warnings"]] if f["rule"].startswith("network_")}


def test_the_merrimack_soil_file_on_the_global_network_is_refused_by_the_checks(api, extents):
    found = coverage_findings(api, Network=NET_GLOBAL, soilAWCapacity=AWC_MERRIMACK)
    error = found["network_not_covered"]
    assert error["level"] == "error" and error["paths"] == ["soilAWCapacity", "Network"]
    assert "reads /wbm/data/soil/Harmonized-SoilMap_AWC-mm_5min_mer.nc, which only covers 72.33\u00b0W to 70.63\u00b0W" in error["message"]
    assert "WBM does not stop, it fills the rest of the network with 0 or no data" in error["message"]
    # the other datasets of the draft are placeholders here: one warning says the gateway could not tell where they lie
    assert found["network_coverage_unread"]["level"] == "warn" and "soilAWCapacity" not in found["network_coverage_unread"]["paths"]


def test_the_same_file_on_the_merrimack_network_and_a_global_one_on_the_global_network_are_not_mentioned(api, extents):
    assert "network_not_covered" not in coverage_findings(api, Network=NET_MERRIMACK, soilAWCapacity=AWC_MERRIMACK)
    found = coverage_findings(api, Network=NET_GLOBAL, soilAWCapacity=AWC)
    assert "network_not_covered" not in found and "network_partly_covered" not in found


def coverage(api, datasets, network=NET_GLOBAL, network_in=NETWORK_IN, headers=HEADERS):
    return api.post(
        "/api/v1/repository/dataset-coverage",
        json={"network": {"model_input_id": network_in, "value": network}, "datasets": datasets},
        headers=headers,
    )


def test_the_chooser_is_told_which_datasets_lie_over_the_network(api, extents):
    datasets = [
        {"model_input_id": SOIL, "value": AWC_MERRIMACK},
        {"model_input_id": SOIL, "value": AWC},
        {"model_input_id": SOIL, "value": "/wbm/data_init/soil/not_there.init"},
        {"model_input_id": SOIL, "value": ROOT_PLAIN},  # its file is a placeholder: not a raster the gateway reads
    ]
    response = coverage(api, datasets)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["network_known"] is True
    assert [(d["value"], d["state"]) for d in body["datasets"]] == [
        (AWC_MERRIMACK, "smaller"), (AWC, "covers"), ("/wbm/data_init/soil/not_there.init", "unknown"), (ROOT_PLAIN, "unknown"),
    ]
    assert body["datasets"][0]["share"] < 0.001 and body["datasets"][1]["share"] == 1 and body["datasets"][2]["share"] is None
    # the Merrimack file is the right one for the Merrimack network
    merrimack = coverage(api, datasets[:1], network=NET_MERRIMACK).json()
    assert [d["state"] for d in merrimack["datasets"]] == ["covers"]


def test_the_chooser_marks_nothing_when_the_network_is_not_a_file_of_the_catalogue(api, extents):
    body = coverage(api, [{"model_input_id": SOIL, "value": AWC_MERRIMACK}], network="/wbm/data/network/nope.tif").json()
    assert body["network_known"] is False and [d["state"] for d in body["datasets"]] == ["unknown"]
    # the cell size is a fact of the file, told all the same
    assert body["datasets"][0]["cell"] == pytest.approx({"x": 0.1, "y": 0.1})


def test_the_chooser_is_told_the_cell_size_of_each_dataset_and_none_for_one_it_cannot_read(api, extents):
    datasets = [
        {"model_input_id": SOIL, "value": AWC_MERRIMACK},
        {"model_input_id": SOIL, "value": AWC},
        {"model_input_id": SOIL, "value": "/wbm/data_init/soil/not_there.init"},
        {"model_input_id": SOIL, "value": ROOT_PLAIN},
    ]
    body = coverage(api, datasets).json()
    cells = [d["cell"] for d in body["datasets"]]
    assert cells[0] == pytest.approx({"x": 0.1, "y": 0.1}) and cells[1] == pytest.approx({"x": 0.5, "y": 0.5})
    assert cells[2] is None and cells[3] is None


def test_the_coverage_route_asks_for_a_signed_in_user_and_a_well_formed_body(api, extents):
    assert coverage(api, [], headers={}).status_code in (401, 403)
    bad = api.post("/api/v1/repository/dataset-coverage", json={"network": {"model_input_id": "x", "value": "y"}, "datasets": []}, headers=HEADERS)
    assert bad.status_code == 422


# ---- Irrigation switched on from the Crops input of the catalogue ------------------------------------------------


CROPS = MODEL_INPUTS["fbf1305f"]
CROP_TABLE = "/wbm/data_init/crops/MIRCA2000_average_landCoverParameters.csv"
CROP_AREA = "/wbm/data_init/crops/mirca_cropAreaFraction.init"
CROP_AREA_2 = "/wbm/data_init/crops/crop_area_fraction.init"
EFFICIENCY = "/wbm/data_init/irrigation/irrEfficiency.init"
SW_GW = "/wbm/data_init/irrigation/FAO_SWGW_ratio_mod.init"
RICE_PERC = "/wbm/data_init/crops/rice_percolationRate.init"
IRRIGATION = {
    "Irrigation.CropParFile": CROP_TABLE, "Irrigation.CropAreaFrac": CROP_AREA, "Irrigation.IrrEfficiency": EFFICIENCY,
    "landCollapse": "average",  # the published crop table has the groups Irrigated_av and Rainfed_av
}
CROP_TABLE_KEY = f"model-inputs/{CROPS}/data_init/crops/MIRCA2000_average_landCoverParameters.csv"


@pytest.fixture
def crops(bucket, db, catalogue) -> str:
    """The recorded Crops input in the fake bucket and the catalogue, which the draft does not link."""
    bucket.add_model_input("fbf1305f")
    # the published input has Code_Name equal to the file name in these two (the recorded copy predates that repair),
    # so WBM 23.9.0 and 26.10.0 read them as they are
    for name, old, new in (("irrEfficiency", "fao_irrEfficiency", "irrEfficiency"), ("FAO_SWGW_ratio_mod", "FAO_SW_GW_ratio_mod", "FAO_SWGW_ratio_mod")):
        key = f"model-inputs/{CROPS}/data_init/irrigation/{name}.init"
        text = bucket.objects[key].decode()
        assert old in text
        bucket.put(key, text.replace(old, new))
    db.model_inputs.docs[CROPS] = build_envelope(published("fbf1305f"))
    return CROPS


def irrigation_params(version="26.10.0", **custom) -> dict:
    return {**choosable_params(**{**IRRIGATION, **custom}), "temporal_range_start": "2001-01-01", "temporal_range_end": "2001-01-31"}


@pytest.mark.parametrize("version", ["23.9.0", "26.10.0"])
def test_irrigation_is_offered_with_the_crops_datasets_of_each_field_by_their_subcategory(api, crops, version):
    fields = served(api, version=version, ids=LINKED)
    module = fields["Irrigation"]
    assert module["state"] == "off" and module["switch_on"] is True and module["switch_on_reason"] is None
    offered = {
        "Irrigation.CropAreaFrac": {CROP_AREA, CROP_AREA_2},
        "Irrigation.CropAreaFracPatch": {CROP_AREA, CROP_AREA_2},
        "Irrigation.IrrEfficiency": {EFFICIENCY},
        "Irrigation.SW_GW_ratio": {SW_GW},
        "Irrigation.ricePercolation": {RICE_PERC},
        "Irrigation.CropParFile": {CROP_TABLE},
    }
    for path, expected in offered.items():
        field = fields[path]
        assert field["editable"] is True and {c["value"] for c in field["candidates"]} == expected, path
        # the Crops input is not linked: choosing any of them adds it
        assert all(c["model_input"]["id"] == CROPS and c["linked"] is False and c["disabled"] is None for c in field["candidates"]), path
    # a dataset field the tree marks no subcategory is not offered one
    assert fields["Irrigation.ExtraCoeff"]["candidates"] is None


def test_the_crop_area_is_offered_no_dataset_of_another_input_that_is_in_fraction(api, crops):
    """Linked Soil holds datasets in fraction (field capacity, ...): the crop area is offered the Total cropland area ones only."""
    candidates = served(api, version="26.10.0", ids=LINKED)["Irrigation.CropAreaFrac"]["candidates"]
    assert {c["subcategory"] for c in candidates} == {"Total cropland area"}


def test_one_save_switches_irrigation_on_with_the_file_and_the_datasets_of_the_crops_input_and_adds_it_once(api, db, draft, crops):
    """The file (CropParFile) and the datasets (crop area, efficiency) all come from the Crops input, which the draft
    does not link: one save links it, once."""
    response = patch(api, draft["id"], parameters=irrigation_params(), model_input_ids=LINKED)
    assert response.status_code == 200, response.text
    body = response.json()
    custom = body["parameters"]["custom_params"]
    assert (custom["Irrigation.CropParFile"], custom["Irrigation.CropAreaFrac"], custom["Irrigation.IrrEfficiency"]) == (CROP_TABLE, CROP_AREA, EFFICIENCY)
    assert body["model_input_ids"] == [*LINKED, CROPS]


def test_the_list_a_save_names_is_kept_when_the_crops_input_is_not_in_it_the_save_adds_it_once(api, db, draft, crops):
    """The client's list lacks Crops, as the wizard's does before a save: the datasets and the file add it, once."""
    response = patch(api, draft["id"], parameters=irrigation_params(), model_input_ids=None)
    assert response.status_code == 200, response.text
    assert response.json()["model_input_ids"].count(CROPS) == 1


def test_a_crop_dataset_of_another_kind_is_refused_at_its_field(api, db, draft, crops):
    for path, value in (("Irrigation.IrrEfficiency", CROP_AREA), ("Irrigation.CropAreaFrac", EFFICIENCY)):
        response = patch(api, draft["id"], parameters=irrigation_params(**{path: value}), model_input_ids=LINKED)
        assert response.status_code == 422 and path in response.json()["detail"]["errors"], path
    message = patch(api, draft["id"], parameters=irrigation_params(**{"Irrigation.CropAreaFrac": SW_GW}), model_input_ids=LINKED)
    assert "is not a dataset of the kind this field takes (Total cropland area)." in message.json()["detail"]["errors"]["Irrigation.CropAreaFrac"]


def irrigation_errors(api, custom=None, ids=(*LINKED, CROPS), version="26.10.0") -> list[dict]:
    params = irrigation_params(**(custom or {}))
    return checks(api, params, ids=ids, version=version).json()["errors"]


def test_the_checks_pass_irrigation_switched_on_with_the_crops_datasets(api, bucket, crops):
    response = checks(api, irrigation_params(), ids=[*LINKED, CROPS], version="26.10.0")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["errors"] == [], body["errors"]
    assert body["files_checked"] is True


def test_the_checks_pass_the_optional_crop_datasets_too(api, bucket, crops):
    custom = {"Irrigation.SW_GW_ratio": SW_GW, "Irrigation.ricePercolation": RICE_PERC, "Irrigation.CropAreaFracPatch": CROP_AREA_2}
    assert irrigation_errors(api, custom) == []


def test_the_checks_say_what_irrigation_lacks_when_the_crop_area_or_the_efficiency_is_not_set(api, bucket, crops):
    params = irrigation_params()
    for path, fragment in (
        ("Irrigation.CropAreaFrac", "does not set Irrigation.CropAreaFrac"),
        ("Irrigation.IrrEfficiency", "Irrigation needs an efficiency"),
    ):
        custom = {k: v for k, v in params["custom_params"].items() if k != path}
        body = checks(api, {**params, "custom_params": custom}, ids=[*LINKED, CROPS], version="26.10.0").json()
        assert [e["message"] for e in body["errors"] if fragment in e["message"]], path


def test_without_the_crops_input_in_the_list_the_checks_cannot_read_the_crop_datasets(api, bucket, crops):
    assert any("not in the snapshot's model inputs" in e["message"] for e in irrigation_errors(api, ids=LINKED))


def groups_of_published_table(bucket) -> list[str]:
    lines = bucket.objects[CROP_TABLE_KEY].decode().splitlines()
    head = lines[0].split("\t")
    return sorted({row.split("\t")[head.index("Group")] for row in lines[1:] if row.strip()})


def test_the_published_crop_table_has_only_the_averaged_groups(bucket, crops):
    assert groups_of_published_table(bucket) == ["Fallow", "Irrigated_av", "Rainfed_av"]


def group_findings(api, custom=None, drop=(), ids=(*LINKED, CROPS)):
    params = irrigation_params(**(custom or {}))
    params["custom_params"] = {k: v for k, v in params["custom_params"].items() if k not in drop}
    body = checks(api, params, ids=ids, version="26.10.0").json()
    return [f for f in body["errors"] + body["warnings"] if f["rule"].startswith("irrigation_crop_groups")]


def test_irrigation_without_land_collapse_stops_on_a_table_that_has_only_the_averaged_groups(api, bucket, crops):
    """SLURM 22443769: WBM looks for Irrigated and Rainfed, finds neither and stops with 'No crops initialized'."""
    (finding,) = group_findings(api, drop=("landCollapse",))
    assert finding["rule"] == "irrigation_crop_groups" and finding["level"] == "error"
    assert finding["paths"] == ["Irrigation.CropParFile", "landCollapse"]
    message = finding["message"]
    assert "Fallow, Irrigated_av, Rainfed_av" in message and "Irrigated or Rainfed" in message
    assert "Set Land cover aggregation to average." in message and "No crops initialized" in message


def test_irrigation_with_land_collapse_average_finds_the_averaged_groups(api, bucket, crops):
    assert group_findings(api) == []


def test_land_collapse_dominant_looks_for_the_plain_groups_again(api, bucket, crops):
    (finding,) = group_findings(api, {"landCollapse": "dominant"})
    assert finding["level"] == "error" and "with Land cover aggregation dominant WBM looks for Irrigated or Rainfed" in finding["message"]


def test_a_table_with_the_plain_groups_needs_land_collapse_empty(api, bucket, crops):
    text = bucket.objects[CROP_TABLE_KEY].decode().replace("Irrigated_av", "Irrigated").replace("Rainfed_av", "Rainfed")
    bucket.put(CROP_TABLE_KEY, text)
    assert group_findings(api, drop=("landCollapse",)) == []
    (finding,) = group_findings(api)
    assert finding["level"] == "error" and "Leave Land cover aggregation empty." in finding["message"]


def test_a_crop_table_with_neither_kind_of_group_says_to_choose_another(api, bucket, crops):
    text = bucket.objects[CROP_TABLE_KEY].decode().replace("Irrigated_av", "Wet").replace("Rainfed_av", "Dry")
    bucket.put(CROP_TABLE_KEY, text)
    (finding,) = group_findings(api)
    assert "Choose another crop parameter file." in finding["message"]


def test_a_crop_table_the_gateway_cannot_read_is_a_warning_not_an_error(api, bucket, crops):
    bucket.put(CROP_TABLE_KEY, b"Land_ID\tGroup\nx\tIrrigated_av \xc3\xa9\n")
    (finding,) = group_findings(api)
    assert finding["rule"] == "irrigation_crop_groups_unread" and finding["level"] == "warn"
    assert "not ASCII" in finding["message"] or "not an ASCII" in finding["message"] or "ASCII" in finding["message"]


def test_the_crop_table_candidate_sets_land_collapse_when_its_groups_are_the_averaged_ones(api, bucket, crops):
    table = served(api, version="26.10.0", ids=LINKED)["Irrigation.CropParFile"]["candidates"]
    assert [c["with"] for c in table] == [{"landCollapse": "average"}]
    text = bucket.objects[CROP_TABLE_KEY].decode().replace("Irrigated_av", "Irrigated").replace("Rainfed_av", "Rainfed")
    bucket.put(CROP_TABLE_KEY, text)
    from app.wbm_init import model_input
    model_input.reset()
    table = served(api, version="26.10.0", ids=LINKED)["Irrigation.CropParFile"]["candidates"]
    assert [c["with"] for c in table] == [None]


def test_land_collapse_is_a_basic_field_the_tree_ties_to_the_crop_table():
    resolved = tree.resolve("26.10.0")
    assert resolved.fields["landCollapse"].tier == "basic"
    assert resolved.fields["Irrigation.CropParFile"].groups_set == "landCollapse"


# ---- Reservoirs switched on with a dam descriptor of the catalogue's Hydroinfrastructure input ------------------


HYDRO = MODEL_INPUTS["27b7c8e7"]
DAMS = "/wbm/data_init/dams/HydConDams_Global_v2.0.init"
DAMS_CSV_KEY = f"model-inputs/{HYDRO}/dams/HydConDams_Global_2021_v2.0.csv"


@pytest.fixture
def hydro(bucket, db, catalogue) -> str:
    """The recorded Hydroinfrastructure input (the dam table and its descriptor) in the fake bucket and the catalogue,
    which the draft does not link."""
    bucket.add_model_input("27b7c8e7")
    db.model_inputs.docs[HYDRO] = build_envelope(published("27b7c8e7"))
    return HYDRO


def reservoir_params(**custom) -> dict:
    return {**choosable_params(**{"Reservoirs": DAMS, **custom}), "temporal_range_start": "2001-01-01", "temporal_range_end": "2001-01-31"}


def reservoir_findings(api, rules=("block_table_columns",), **custom):
    body = checks(api, reservoir_params(**custom), ids=[*LINKED, HYDRO], version="26.10.0").json()
    return [f for f in body["errors"] + body["warnings"] if f["rule"] in rules], body


@pytest.mark.parametrize("version", ["23.9.0", "26.10.0"])
def test_reservoirs_is_offered_with_the_dam_descriptor_of_the_catalogue(api, hydro, version):
    fields = served(api, version=version, ids=LINKED)
    module = fields["Reservoirs"]
    assert module["state"] == "off" and module["switch_on"] is True and module["switch_on_reason"] is None
    (candidate,) = module["candidates"]
    assert candidate["value"] == DAMS and candidate["kind"] == "block" and candidate["disabled"] is None
    assert candidate["linked"] is False and candidate["model_input"]["id"] == HYDRO
    # the descriptor's own settings come with it, for the wizard to show
    assert candidate["block"]["File"] == "/wbm/data/dams/HydConDams_Global_2021_v2.0.csv"
    assert candidate["block"]["Lon"] == "Lon" and "SkipLines" in candidate["block"]
    # the settings are the descriptor's: none is edited or required on the card
    for path in ("Reservoirs.File", "Reservoirs.SkipLines", "Reservoirs.ID", "Reservoirs.Lon"):
        assert fields[path]["editable"] is False and not fields[path]["required"], path


def test_one_save_switches_reservoirs_on_with_the_descriptor_and_adds_its_input(api, db, draft, hydro):
    response = patch(api, draft["id"], parameters=reservoir_params(), model_input_ids=LINKED)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["parameters"]["custom_params"]["Reservoirs"] == DAMS
    assert body["model_input_ids"] == [*LINKED, HYDRO]


def test_reservoirs_is_not_switched_on_by_anything_but_a_dam_descriptor(api, db, draft, hydro):
    for value in ("/wbm/data/dams/HydConDams_Global_2021_v2.0.csv", "1", AIR):
        response = patch(api, draft["id"], parameters=reservoir_params(Reservoirs=value), model_input_ids=LINKED)
        assert response.status_code == 422 and "Reservoirs" in response.json()["detail"]["errors"], value
    # the descriptor's own settings are not edited beside it
    response = patch(api, draft["id"], parameters=reservoir_params(**{"Reservoirs.SkipLines": "1"}), model_input_ids=LINKED)
    assert response.status_code == 422


def test_the_checks_pass_reservoirs_switched_on_with_the_real_dam_files(api, bucket, hydro):
    findings, body = reservoir_findings(api, rules=("block_table_columns", "dataset_file_coverage"))
    assert body["errors"] == [] and body["files_checked"] is True and findings == []


def test_the_checks_refuse_the_descriptor_when_its_input_is_not_in_the_list(api, bucket, hydro):
    body = checks(api, reservoir_params(), ids=LINKED, version="26.10.0").json()
    assert any("not in the snapshot's model inputs" in e["message"] for e in body["errors"])


def test_a_dam_table_without_a_column_the_block_names_stops_the_module_being_offered(api, bucket, hydro):
    """WBM would read the first column for `Lon`: the descriptor cannot be used, and the module says why."""
    text = bucket.objects[DAMS_CSV_KEY].decode()
    bucket.put(DAMS_CSV_KEY, text.replace("ID,Lon,Lat,", "ID,Longitude,Lat,", 1))
    module = served(api, version="26.10.0", ids=LINKED)["Reservoirs"]
    assert module["switch_on"] is False and module["candidates"] is None
    assert "no column for Lon (Lon)" in module["switch_on_reason"] and "reads the first column" in module["switch_on_reason"]


def test_a_dam_table_that_is_not_in_the_model_input_stops_the_module_being_offered(api, bucket, hydro):
    del bucket.objects[DAMS_CSV_KEY]
    from app.wbm_init import model_input
    model_input.reset()
    module = served(api, version="26.10.0", ids=LINKED)["Reservoirs"]
    # no descriptor can be used: the module is not offered, and says why
    assert module["switch_on"] is False and module["candidates"] is None
    assert "Its data file (/wbm/data/dams/HydConDams_Global_2021_v2.0.csv) is not in its model input" in module["switch_on_reason"]


def test_the_dam_descriptor_is_a_block_not_a_data_file_in_the_choices(api, hydro):
    fields = served(api, version="26.10.0", ids=LINKED)
    assert fields["Reservoirs"]["candidates"][0]["kind"] == "block"
    # no other file field is offered it
    for path in ("Irrigation.CropParFile", "Network"):
        assert all(c["value"] != DAMS for c in fields[path]["candidates"] or [])
