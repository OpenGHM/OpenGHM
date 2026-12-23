"""The pure half of publishing a snapshot made from a WBM code version (ADR 0050 section 6): the document
composed from scratch, the pieces it is made of (variable dictionary, active processes, forcing roles) and the
tree hash a snapshot pins. No Mongo, no SSH, no network.
"""

from __future__ import annotations

import hashlib
from datetime import datetime, timezone

import pytest

from app.models.generated.snapshot import OpenGHMSnapshotMetadata
from app.services import publish, wbm_code
from app.wbm_init import tree

NEW_ID = "ab" * 32
NOW = datetime(2026, 11, 26, 15, 30, 45, tzinfo=timezone.utc)
NET_ID = "4f" * 32
MI_IDS = [NET_ID, "75" * 32, "d2" * 32]
NETWORK = "/wbm/data/network/Wyoming_05min_flwdir.asc"
PRECIP = "/wbm/data_init/climate/merra2_prectotcorr_d.init"
AIR = "/wbm/data_init/climate/merra2_t2m_d.init"
CONTAINER = {
    "image": "wbm-v1-lite", "version": "1.0.0", "digest": "sha256:" + "4" * 64,
    "oras": "oras://registry.example.org/openghm/wbm-v1-lite@sha256:" + "9" * 64,
    "https": "https://s3.example.org/openghm/containers/wbm-v1-lite/1.0.0/wbm-v1-lite-1.0.0.sif",
}
CODE = publish.CodeSnapshot("wbm", "22.1.1-r1", "d" * 64, CONTAINER)
COVERAGE = {"northlimit": 45.0, "southlimit": 41.0, "eastlimit": -104.0, "westlimit": -111.0,
            "units": "Decimal degrees", "projection": "EPSG:4326"}
DICTIONARY_TEXT = "\n".join([
    "Var\tRank\tFull_name\tPar_name\tLegend\tUnits\tOrg_units\tScale",
    "runoff\t1\tRunoff\tRunoff\t['x']\t['mm/day', 'mm/month']\t['mm/day', 'mm/day']\t['', 30]",
    "discharge\t4\tDischarge\tDischarge\t['x']\t['m3/sec']\t['m3/sec', 'm3/sec']\t['']",
    "glMelt\t5\tGlacier melt\tG\t['x']\t['mm/day']\t['mm/day']\t['']",
    "glMelt\t6\tOther glacier melt\tG\t['x']\t['mm/day']\t['mm/month']\t['']",
    "noUnit\t7\tNo unit\tN\t['x']\t[]\t[]\t[]",
])
ABOUT = {
    "name": "Wyoming, one month, no modules",
    "description": "A new snapshot from WBM code.",
    "creator": [{"name": "Dev User", "email": "user@openghm.dev"}],
    "license": "GPL-3.0-only",
    "keywords": ["Water Balance Model"],
    "tags": ["test"],
}
FACTS = {
    PRECIP: publish.DatasetFacts("merra2_prectotcorr_d", "MERRA2 Total Surface Precipitation", "mm/day"),
    AIR: publish.DatasetFacts("merra2_t2m_d", "MERRA2 Temperature at 2m", "C"),
}
DOCUMENTS = {NET_ID: {"networks": [{"file": "network/Wyoming_05min_flwdir.asc", "spatialCoverage": COVERAGE,
                                    "resolution": {"value": 5, "unit": "arc-minute"}, "cells": 100}]}}


def job(**changes) -> dict:
    doc = {
        "_id": "job-1", "user_id": "dev-user-001", "dataset_id": None, "status": "COMPLETED",
        "basis": {"kind": "code", "name": "wbm", "version": "22.1.1-r1"},
        "model_input_ids": MI_IDS, "sim_id": "sim-20261126-17029e",
        "parameters": {
            "temporal_range_start": "2000-01-01", "temporal_range_end": "2000-01-31",
            "variables": ["runoff", "discharge"],
            "custom_params": {"Network": NETWORK, "MT_Precip.Primary": PRECIP, "MT_airT.Primary": AIR,
                              "soilAWCapacity": "/wbm/data_init/soil/harmonized_AWC_5min.init",
                              "rootingDepth": "/wbm/data/soil/root_depth.init"},
        },
        "submit_script": {"cores": 2, "walltime": "15:43"},
        "slurm_job_id": "22423480",
        "slurm_start": datetime(2026, 11, 26, 7, 24, 32, tzinfo=timezone.utc),
        "slurm_end": datetime(2026, 11, 26, 7, 26, 41, tzinfo=timezone.utc),
    }
    doc.update(changes)
    return doc


def compose(about=ABOUT, **changes) -> dict:
    resolved = tree.resolve("22.1.1")
    kwargs = dict(
        job=job(), about=about, snapshot_id=NEW_ID, now=NOW, site_url="https://openghm.org", cores=2, code=CODE,
        init="sim-20261126-17029e.init", resolved=resolved, values={"Network": NETWORK},
        dictionary=publish.parse_variable_dictionary(DICTIONARY_TEXT), facts=FACTS, documents=DOCUMENTS,
        run=publish.RunFacts(31, "967112K", True),
    )
    kwargs.update(changes)
    return publish.compose_code_metadata(**kwargs)


# ---- the document ---------------------------------------------------------------


def test_the_document_is_a_valid_snapshot_with_no_basis():
    doc = compose()
    OpenGHMSnapshotMetadata.model_validate(doc)
    assert doc["id"] == NEW_ID and doc["slug"] == "wyoming-one-month-no-modules"
    assert "isBasedOn" not in doc["about"]
    assert doc["about"]["url"] == f"https://openghm.org/snapshots/{NEW_ID}" and doc["about"]["datePublished"] == "2026-11-26"
    assert doc["$schema"].endswith("/snapshot-spec/metadata/1.0.0.json")


def test_the_simulation_is_made_of_the_drafts_choices():
    sim = compose()["simulation"]
    assert sim["init"] == "sim-20261126-17029e.init"
    assert sim["temporalCoverage"] == {"start": "2000-01-01", "end": "2000-01-31"}
    assert sim["spatialCoverage"] == COVERAGE and sim["resolution"] == {"value": 5, "unit": "arc-minute"}
    assert sim["inputVariables"] == [
        {"role": "precipitation", "dataset": "merra2_prectotcorr_d",
         "fullName": "MERRA2 Total Surface Precipitation", "unit": "mm/day"},
        {"role": "airTemperature", "dataset": "merra2_t2m_d", "fullName": "MERRA2 Temperature at 2m", "unit": "C"},
    ]
    assert sim["outputVariables"] == [
        {"name": "runoff", "fullName": "Runoff", "unit": "mm/day"},
        {"name": "discharge", "fullName": "Discharge", "unit": "m3/sec"},
    ]
    assert sim["activeProcesses"] == []                        # no module on, no tracking output


def test_a_monthly_only_output_is_recorded_and_marked():
    sim = compose(values={"Network": NETWORK, "Output_vars_m": "glMelt runoff"})["simulation"]
    # a name in both lists is daily
    assert [(v["name"], v.get("monthlyOnly")) for v in sim["outputVariables"]] == [
        ("runoff", None), ("discharge", None), ("glMelt", True)
    ]


def test_the_uses_are_the_code_versions_and_the_drafts_inputs():
    uses = compose()["uses"]
    assert uses["container"] == CONTAINER
    assert uses["modelCode"] == {"name": "wbm", "version": "22.1.1-r1", "treeHash": "d" * 64}
    assert uses["modelInputs"] == [{"id": i} for i in MI_IDS]


def test_the_runtime_is_the_jobs_own():
    ex = compose()["runtime"]["execution"]
    assert ex == {"cluster": "anvil", "cores": 2, "elapsedWalltime": "2:09", "startedAt": "2026-11-26T07:24:32Z",
                  "finishedAt": "2026-11-26T07:26:41Z", "slurmJobId": "22423480"}


def test_the_recommended_compute_is_the_runs_own_measurement():
    compute = compose()["simulation"]["recommendedCompute"]
    entry = {"period": {"start": "2000-01-01", "end": "2000-01-31"}, "simulatedDays": 31, "cores": 2,
             "elapsedWalltime": "2:09", "maxRss": "967112K", "slurmJobId": "22423480"}
    assert compute["measured"] == {"first": entry}
    assert compute["cores"] == 1 and compute["walltime"] == "2:09"      # 967 MB x 1.25 fits one core's 1896 MiB
    assert "postProcessingWalltime" not in compute


def test_a_run_that_linked_its_spool_is_measured_as_again():
    compute = compose(run=publish.RunFacts(31, "967112K", False))["simulation"]["recommendedCompute"]
    assert list(compute["measured"]) == ["again"]
    assert compute["walltime"] == "8:44"           # the 15:43 (943 s) it asked for, less its 80% headroom (ceil 943 / 1.8 = 524 s): not the 2:09 it took


def test_without_a_recorded_peak_memory_the_cores_and_time_it_ran_with_stand():
    compute = compose(run=publish.RunFacts(31, None, True))["simulation"]["recommendedCompute"]
    assert compute == {"cores": 2, "walltime": "2:09"}


def test_a_run_whose_time_is_not_known_cannot_be_described():
    with pytest.raises(publish.ComposeError) as e:
        compose(job=job(slurm_start=None, slurm_end=None, started_at=None, completed_at=None), run=None)
    assert e.value.errors[0]["field"] == "simulation.recommendedCompute"


# ---- what refuses ----------------------------------------------------------------


def refused(**changes) -> list[dict]:
    with pytest.raises(publish.ComposeError) as e:
        compose(**changes)
    return e.value.errors


def test_an_output_variable_the_dictionary_lacks_is_named():
    parameters = {**job()["parameters"], "variables": ["runoff", "streamAge"]}
    (error,) = refused(job=job(parameters=parameters))
    assert error["field"] == "simulation.outputVariables" and "streamAge" in error["message"]


def test_a_draft_without_a_period_or_outputs_is_refused():
    parameters = job()["parameters"]
    assert refused(job=job(parameters={**parameters, "variables": []}))[0]["field"] == "simulation.outputVariables"
    no_end = {**parameters, "temporal_range_end": None}
    assert refused(job=job(parameters=no_end))[0]["field"] == "simulation.temporalCoverage"


def test_a_draft_that_chose_no_forcing_is_refused():
    custom = {k: v for k, v in job()["parameters"]["custom_params"].items() if k not in ("MT_Precip.Primary", "MT_airT.Primary")}
    assert refused(job=job(parameters={**job()["parameters"], "custom_params": custom}))[0]["field"] == "simulation.inputVariables"


def test_a_chosen_dataset_no_model_input_describes_is_refused():
    assert refused(facts={AIR: FACTS[AIR]})[0]["field"] == "simulation.inputVariables"


def test_a_network_its_model_input_does_not_describe_is_refused():
    error = refused(documents={NET_ID: {"networks": []}})[0]
    assert error["field"] == "simulation.spatialCoverage" and "Wyoming_05min_flwdir.asc" in error["message"]


def test_an_invalid_about_names_its_fields():
    errors = refused(about={**ABOUT, "tags": []})
    assert any(e["field"].startswith("about.tags") for e in errors)


def test_the_person_cannot_set_a_basis():
    doc = compose(about={**ABOUT, "isBasedOn": [{"kind": "snapshot", "id": "c" * 64}]})
    assert "isBasedOn" not in doc["about"]


# ---- the pieces ------------------------------------------------------------------


def test_the_variable_dictionary_takes_the_native_unit_and_the_first_row():
    d = publish.parse_variable_dictionary(DICTIONARY_TEXT)
    assert d["runoff"] == {"name": "runoff", "fullName": "Runoff", "unit": "mm/day"}
    assert d["glMelt"]["fullName"] == "Glacier melt" and d["glMelt"]["unit"] == "mm/day"
    assert "noUnit" not in d


@pytest.mark.parametrize("text", ["", "Var\tFull_name\nrunoff\tRunoff"])
def test_a_file_that_is_not_the_dictionary_is_refused(text):
    with pytest.raises(ValueError):
        publish.parse_variable_dictionary(text)


def test_the_recorded_dictionary_covers_the_default_outputs():
    # the shape of the real file's first rows, as served on 2026-11-26
    text = ("Var\tRank\tFull_name\tPar_name\tLegend\tUnits\tOrg_units\tScale\tShading\tProcessing\tRound\n"
            "runoff\t1\tRunoff\tRunoff\t['DarkBlue(0:20)']\t['mm/day', 'mm/month', 'mm/year']\t"
            "['mm/day', 'mm/day', 'mm/day']\t['', 30, 365]\t5:0\t\t%.2f\n")
    assert publish.parse_variable_dictionary(text)["runoff"]["unit"] == "mm/day"


def test_active_processes_are_the_modules_on_and_the_processes_outputs_turn_on():
    resolved = tree.resolve("22.1.1")
    modules = {path: node for path, node in resolved.fields.items() if node.kind == "module"}
    reservoirs = next(p for p, n in modules.items() if n.label == "Reservoirs")
    values: dict = {}
    node = values
    *parents, last = reservoirs.split(".")
    for name in parents:
        node = node.setdefault(name, {})
    node[last] = "x.init"
    on = publish.active_processes(resolved, values, ["runoff", "runoff_ps", "discharge_pst"])
    assert "Reservoirs" in on
    assert "Primary water source tracking" in on and "Irrigation water re-use tracking" in on
    assert len(on) == len(set(on))
    assert publish.active_processes(resolved, {}, ["runoff"]) == []


def test_forcing_roles_are_the_ones_a_field_was_chosen_for():
    assert publish.forcing_roles(job()["parameters"]) == [{"role": "precipitation"}, {"role": "airTemperature"}]
    assert publish.forcing_roles({"custom_params": {"MT_airT.Primary": AIR}}) == [{"role": "airTemperature"}]
    forked = {"forks": [{"path": "MT_Precip.Primary", "original": PRECIP, "set": {"Units": "mm/day"}}]}
    assert publish.forcing_roles(forked) == [{"role": "precipitation"}]


# ---- the tree hash a snapshot pins -----------------------------------------------


def sums(files: dict[str, bytes]) -> str:
    return "".join(f"{hashlib.sha256(b).hexdigest()}  ./{p}\n" for p, b in sorted(files.items()))


def test_the_snapshot_hash_leaves_out_the_fixtures_and_inline():
    files = {"model/wbm.pl": b"a", "model/_Inline/x.so": b"i", "utilities/t.pl": b"u", "gdal_test_files/p.tif": b"g"}
    lines = "".join(f"{hashlib.sha256(files[p]).hexdigest()}  {p}\n" for p in ("model/wbm.pl", "utilities/t.pl"))
    assert wbm_code.snapshot_hash_of_sums(sums(files)) == hashlib.sha256(lines.encode()).hexdigest()
    assert wbm_code.snapshot_hash_of_sums(sums(files)) == wbm_code.snapshot_hash_of_sums(sums({**files, "gdal_test_files/q": b"z"}))


def test_a_line_that_is_not_a_sum_is_refused():
    with pytest.raises(ValueError):
        wbm_code.snapshot_hash_of_sums("not a line\n")


# ---- a tree with lib_dir/ (WBM 26.10.0, ADR 0051) -------------------------------------------------------

#: The SHA256SUMS lines of a v3-shaped tree (model/, utilities/ and lib_dir/), and its tree hash as the
#: toolkit's `openghm.code.tree_hash_of_sums` gives it.
V3_SUMS = [
    "6f76bc32af355e9194c797f3b062d092ea8ec5da52750953034c1972b4d05206  ./lib_dir/RIMS.pm",
    "d2de6d12aa3e688ce1bd1a9f794dc38c66870583177959a609b4559d9059a4b1  ./lib_dir/RIMS/DataSet.pm",
    "64bf27cc1d0418633f4a3ca5237689f518a476a35a45cbdd83fbe49c706afda9  ./lib_dir/RIMS/WBM.pm",
    "ed8dbad00a625a045aec82d5e9d25b30fa765d911275a9e6e6177eac2d2912b3  ./model/RIMS.conf",
    "f9095a18decde47f46a2a48e49597207dd6549689398599e1941362ddbddf0b4  ./model/WBM.conf",
    "1168e85ea2c98e1ab9b39d86400297a3f2dac9cf1257ed53ae1784484010a945  ./model/WBM_dataCube_expand.csv",
    "46623db7c04f82e1682a9ee2112711ef4df4cb44cadfabc690428499b8191c76  ./model/wbm.pl",
    "65e041e7143d71bd3cca5cf5b665849c44f575aaa525aa7be6e6fe0c51586661  ./model/wbm_run_list.csv",
    "abab6aea86c1bdbad751f680c13f34c787b3c809c4791dffa7bb6fd863726526  ./utilities/Wyoming_Post_networkTools_pointsampling.init",
    "145f6e353193ec7a0f9171c5b7bab0ff225842dfdb60e0f61d467dd7d7d69925  ./utilities/build_cloud_spool.pl",
    "e2943580c3106e94545c0fcebebfc856263ac9e32f0183be58641f158b58c18b  ./utilities/build_spool.pl",
    "65158eba36cf32e68de820098b89afff4f436f14bd50a67e6b12a0a48099ab1a  ./utilities/cloud.pl",
    "6e135de05f0a8c5129fb4fe10be56ae96b9977ec97ae008768645f325dbb6a3a  ./utilities/flip_nc.pl",
    "b1fc03f42cfa632d7a1fcc3da1fe642b63a2745fbd3fe159aed291887ac2815b  ./utilities/nc_aggr_read.pl",
    "68f147b592b28e698fe58bb445fc6ed0a003314308352ab7aaef4d3336852247  ./utilities/networkTools",
    "63728794a5ef5f4383f7cf13362513225557d3bc1b9ef66a39367c0ca78a7d13  ./utilities/networkTools_manual.init",
    "231cfa7a4f74059acb8f63b1be4827fcd8dd73bd1c39e4860733375b4e21a4eb  ./utilities/process_root_depth.R",
    "94888835d8ad4cca213e3a9cd3b9f858140f2d47e3956c5d5d6cb7d7faffdbfd  ./utilities/shift_pm.pl",
    "b3839ad03601e15b48704c0087f453617d5e96835a0db0e30ca8b9849b0e06e4  ./utilities/spatial_aggregation.pl",
    "c324cd5e1a706402a0b6fcf05c418f70902e3442add7799195c3acbdc9616720  ./utilities/temporal_aggregation.pl",
]
V3_HASH = "96d34eb7a3598699557ae0e08931c9452150dd2b38c17e244cdefd81f063656c"


def test_lib_dir_is_part_of_the_snapshot_hash_when_the_tree_has_it():
    text = "\n".join(V3_SUMS) + "\n"
    assert wbm_code.snapshot_hash_of_sums(text) == V3_HASH
    without = "\n".join(line for line in V3_SUMS if "/lib_dir/" not in line) + "\n"
    assert wbm_code.snapshot_hash_of_sums(without) != V3_HASH
    # a tree without lib_dir/ hashes as it always did: model/ and utilities/ only
    assert "lib_dir" not in " ".join(line for line in V3_SUMS if "/lib_dir/" not in line)
