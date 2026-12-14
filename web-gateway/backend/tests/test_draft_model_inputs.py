"""A draft's list of model inputs (ADR 0046 sections 2 to 4, mission 2026-11-22-a-draft-chooses-its-datasets):
what a save does to `model_input_ids` (add, drop, replace and repoint, refuse), what the checks, the job
script and a publish read of it.

The snapshot is the v2 tutorial (WBM 23.9.0; links Climate, Soil and Digital river network), whose Glaciers
module is off and not offered on 23.9.0, so the second input here is a second Climate input, `CLIMATE2`,
built in the fake bucket: ERA5 precipitation (and, unless a test leaves it out, air temperature) for the
tutorial's two years, with its own `SHA256SUMS` and its `metadata.json` in the catalogue. The recorded
inputs are the real ones (`tests/s3_fake.py`).
"""

from __future__ import annotations

import copy
import datetime as dt
import json

import pytest

from app.models.generated.snapshot import OpenGHMSnapshotMetadata
from app.models.job import DatasetFork
from app.models.repository import build_envelope
from app.services import draft_inputs, job_script, publish, tree_browse
from app.wbm_init import forks, model_input

from model_input_docs import published
from s3_fake import MODEL_INPUTS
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
from test_publish import BASE as V2_BASE, ABOUT, NEW_ID, NOW, SITE, job as publish_job
from route_helpers import changes_in

CLIMATE, SOIL, NETWORK = (MODEL_INPUTS[p] for p in ("7571ae79", "d2f5a290", "4f39c9fa"))
GLACIERS = MODEL_INPUTS["5ec96e37"]
CLIMATE2 = "c2" * 32
BASE_IDS = [CLIMATE, SOIL, NETWORK]

PRECIP_BASE = "/wbm/data_init/climate/merra2_prectotcorr_d.init"
TEMP_BASE = "/wbm/data_init/climate/merra2_t2m_d.init"
ERA5_PRECIP = "/wbm/data_init/climate/era5_precip_d.init"
ERA5_TEMP = "/wbm/data_init/climate/era5_t2m_d.init"


@pytest.fixture(autouse=True)
def fresh_reads():
    """`CLIMATE2` is built per test, so what was read of the bucket is not kept between them."""
    model_input.reset()
    tree_browse.reset()
    yield
    model_input.reset()
    tree_browse.reset()


# ---- a second Climate input in the fake bucket and the catalogue -------------------------------


def _descriptor(code: str, name: str, units: str, scale: str, folder: str, stem: str) -> str:
    return (
        "{\n"
        f"Code_Name\t=> '{code}',\nTime_Series\t=> 'daily',\nStart_Date\t=> '2000-01-01',\n"
        f"End_Date\t=> '2001-12-31',\nName\t=> '{name}',\nUnits\t=> '{units}',\nVar_Scale\t=> {scale},\n"
        f"Var_Offset\t=> 0,\nVar_Name\t=> 'x',\nBands\t=> 1,\nProjection\t=> 'epsg:4326',\n"
        f"File_Path\t=> '/wbm/data/{folder}/_YEAR_/{stem}._YEAR_-_MONTH_-_DAY_.nc;',\n"
        "}\n"
    )


def _entry(code: str, subcategory: str, name: str, unit: str) -> dict:
    return {
        "code": code, "init": f"data_init/climate/{code}.init", "category": "Climate", "subcategory": subcategory,
        "name": name, "unit": unit, "timeSeries": "daily",
        "temporalCoverage": {"start": "2000-01-01", "end": "2001-12-31"},
    }


def add_climate2(bucket, db, *, air: bool = True, extra: dict[str, tuple[bytes, str]] | None = None) -> str:
    """The second Climate input: `era5_precip_d` (and `era5_t2m_d` when `air`) for 2000 and 2001, files and
    descriptors under their own folders, a `SHA256SUMS` that lists them with hash `1` x 64. `extra` adds paths
    with their bytes and hash (a path the recorded inputs hold, with another hash, is a clash)."""
    root = f"model-inputs/{CLIMATE2}/"
    files: dict[str, tuple[bytes, str]] = {}
    series = [("era5_precip_d", "ERA5 Precipitation, Daily", "mm/day", "1000", "climate2/precip", "ERA5.PRECIP", "Precipitation")]
    if air:
        series.append(("era5_t2m_d", "ERA5 Temperature at 2m, Daily", "C", "1", "climate2/airTemp", "ERA5.T2M", "Mean daily air temperature"))
    entries = []
    for code, name, units, scale, folder, stem, subcategory in series:
        entry = _entry(code, subcategory, name, units)
        entries.append(entry)
        files[entry["init"]] = (_descriptor(code, name, units, scale, folder, stem).encode(), "1" * 64)
        day = dt.date(2000, 1, 1)
        while day <= dt.date(2001, 12, 31):
            files[f"{folder}/{day.year}/{stem}.{day.isoformat()}.nc"] = (b"x", "1" * 64)
            day += dt.timedelta(days=1)
    files.update(extra or {})
    meta = copy.deepcopy(published("7571ae79"))
    meta.update(id=CLIMATE2, slug="era5_climate")
    meta["about"]["name"] = "ERA5 Climate"
    meta["datasets"] = entries
    for key, (data, _) in files.items():
        bucket.put(root + key, data)
    bucket.put(root + "metadata.json", json.dumps(meta))
    bucket.put(root + "SHA256SUMS", "".join(f"{digest}  {key}\n" for key, (_, digest) in sorted(files.items())))
    db.model_inputs.docs[CLIMATE2] = build_envelope(meta)
    return CLIMATE2


@pytest.fixture
def catalogue(db):
    for prefix in MODEL_INPUTS:
        db.model_inputs.docs[MODEL_INPUTS[prefix]] = build_envelope(published(prefix))


@pytest.fixture
def world(db, bucket, snapshots, catalogue):
    add_climate2(bucket, db)
    return bucket


def patch(client, **body):
    return client.patch(JOB, headers=HEADERS, json=body)


def save(client, db, custom, **extra):
    """PATCH the draft's parameters with `custom` as its `custom_params`."""
    stored = db.jobs.docs["job-1"]["parameters"]
    return patch(client, parameters={**stored, "custom_params": custom}, **extra)


def stored_ids(db):
    return db.jobs.docs["job-1"].get("model_input_ids")


# ---- adding and dropping ------------------------------------------------------------------------


def test_choosing_a_dataset_of_another_input_adds_that_input_and_dropping_the_choice_removes_it(client, db, snapshots, world):
    make_draft(db, snapshots, "v2")
    response = save(client, db, {"MT_Precip.Primary": ERA5_PRECIP})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["parameters"]["custom_params"] == {"MT_Precip.Primary": ERA5_PRECIP}
    assert body["model_input_ids"] == [*BASE_IDS, CLIMATE2]
    assert body["effective_model_input_ids"] == [*BASE_IDS, CLIMATE2] and body["effective_model_input_state"] == "chosen"
    assert stored_ids(db) == [*BASE_IDS, CLIMATE2]
    # the list is kept as it is while the choice stands, whatever else is saved
    again = save(client, db, {"MT_Precip.Primary": ERA5_PRECIP, "MT_Precip.Scale": "1.1"})
    assert again.status_code == 200 and again.json()["model_input_ids"] == [*BASE_IDS, CLIMATE2]
    # the choice dropped: the input goes with it, and the list is the snapshot's own again (stored as none)
    response = save(client, db, {})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["model_input_ids"] is None and body["effective_model_input_ids"] == BASE_IDS
    assert body["effective_model_input_state"] == "inherited"
    assert stored_ids(db) is None


def test_a_choice_from_a_listed_input_changes_no_list(client, db, snapshots, world):
    make_draft(db, snapshots, "v2")
    response = save(client, db, {"MT_Precip.Primary": "/wbm/data_init/climate/merra2_prectotcorr_d.init"})
    assert response.status_code == 200 and response.json()["model_input_ids"] is None


def test_two_choices_from_one_other_input_add_it_once_and_the_last_one_dropped_removes_it(client, db, snapshots, world):
    make_draft(db, snapshots, "v2")
    both = save(client, db, {"MT_Precip.Primary": ERA5_PRECIP, "MT_airT.Primary": ERA5_TEMP})
    assert both.status_code == 200 and both.json()["model_input_ids"] == [*BASE_IDS, CLIMATE2]
    one = save(client, db, {"MT_airT.Primary": ERA5_TEMP})
    assert one.json()["model_input_ids"] == [*BASE_IDS, CLIMATE2]  # still read
    assert save(client, db, {}).json()["model_input_ids"] is None


def test_a_list_sent_with_an_input_no_choice_reads_does_not_keep_it(client, db, snapshots, world):
    make_draft(db, snapshots, "v2")
    response = patch(client, model_input_ids=[*BASE_IDS, CLIMATE2])
    assert response.status_code == 200, response.text
    assert response.json()["model_input_ids"] is None and stored_ids(db) is None


def test_a_dataset_that_is_no_candidate_is_still_refused_at_its_field_and_the_list_is_not_touched(client, db, snapshots, world):
    make_draft(db, snapshots, "v2")
    response = save(client, db, {"MT_Precip.Primary": "/wbm/data_init/climate2/not-there.init"})
    assert response.status_code == 422
    assert list(response.json()["detail"]["errors"]) == ["MT_Precip.Primary"]
    assert stored_ids(db) is None


def test_the_precipitation_of_another_input_is_not_offered_to_the_air_temperature(client, db, snapshots, world):
    make_draft(db, snapshots, "v2")
    response = save(client, db, {"MT_airT.Primary": ERA5_PRECIP})
    assert response.status_code == 422
    assert "not a dataset this field is offered" in response.json()["detail"]["errors"]["MT_airT.Primary"]


def test_a_draft_stored_with_a_list_and_no_choice_that_reads_it_loses_the_input_on_the_next_save(client, db, snapshots, world):
    make_draft(db, snapshots, "v2")["model_input_ids"] = [*BASE_IDS, CLIMATE2]
    response = save(client, db, {})
    assert response.status_code == 200 and response.json()["model_input_ids"] is None


def test_a_fork_of_a_chosen_dataset_of_another_input_keeps_that_input_in_the_list(client, db, snapshots, world):
    make_draft(db, snapshots, "v2")
    fork = {"path": "MT_Precip.Primary", "original": ERA5_PRECIP, "set": {"Var_Scale": "1100"}}
    stored = db.jobs.docs["job-1"]["parameters"]
    response = patch(client, parameters={**stored, "custom_params": {"MT_Precip.Primary": ERA5_PRECIP}, "forks": [fork]})
    assert response.status_code == 200, response.text
    assert response.json()["model_input_ids"] == [*BASE_IDS, CLIMATE2]
    assert response.json()["parameters"]["forks"] == [fork]


# ---- replacing -----------------------------------------------------------------------------------


def test_replacing_the_climate_input_repoints_the_precipitation_and_the_air_temperature(client, db, snapshots, world):
    make_draft(db, snapshots, "v2")
    response = patch(client, model_input_ids=[CLIMATE2, SOIL, NETWORK])
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["model_input_ids"] == [CLIMATE2, SOIL, NETWORK]
    assert body["parameters"]["custom_params"] == {"MT_Precip.Primary": ERA5_PRECIP, "MT_airT.Primary": ERA5_TEMP}
    assert stored_ids(db) == [CLIMATE2, SOIL, NETWORK]
    assert db.jobs.docs["job-1"]["parameters"]["custom_params"] == body["parameters"]["custom_params"]
    # the swap stands while the repointed fields read it, and the base's slot stays swapped on later saves
    again = save(client, db, body["parameters"]["custom_params"])
    assert again.status_code == 200 and again.json()["model_input_ids"] == [CLIMATE2, SOIL, NETWORK]


def test_a_replacement_stands_even_when_no_field_reads_it(client, db, snapshots, world):
    """It is the base input's slot, not a choice: the run still has a Climate input."""
    make_draft(db, snapshots, "v2")
    assert patch(client, model_input_ids=[CLIMATE2, SOIL, NETWORK]).status_code == 200
    response = save(client, db, {})
    assert response.status_code == 200 and response.json()["model_input_ids"] == [CLIMATE2, SOIL, NETWORK]
    assert response.json()["parameters"]["custom_params"] == {}


def test_a_replacement_without_the_air_temperature_repoints_the_precipitation_and_leaves_the_rest(client, db, api, snapshots, catalogue, bucket):
    add_climate2(bucket, db, air=False)
    make_draft(db, snapshots, "v2")
    response = patch(client, model_input_ids=[CLIMATE2, SOIL, NETWORK])
    assert response.status_code == 200, response.text
    assert response.json()["parameters"]["custom_params"] == {"MT_Precip.Primary": ERA5_PRECIP}
    # the air temperature still names a path of the replaced input: the checks say so, before a submit does
    body = api.post(
        f"/api/v1/repository/datasets/{snapshots['v2']}/checks",
        json={"parameters": db.jobs.docs["job-1"]["parameters"], "model_input_ids": [CLIMATE2, SOIL, NETWORK]},
        headers=HEADERS,
    ).json()
    assert body["files_checked"] is True and body["errors"], body
    assert "MT_airT.Primary" in {p for e in body["errors"] for p in e["paths"]}
    assert "merra2_t2m_d" in " ".join(e["message"] for e in body["errors"])


def test_a_replacement_repoints_a_fork_of_the_field_with_it_and_keeps_what_it_sets(client, db, snapshots, world):
    make_draft(db, snapshots, "v2")
    fork = {"path": "MT_Precip.Primary", "original": PRECIP_BASE, "set": {"Var_Scale": "1100"}}
    stored = db.jobs.docs["job-1"]["parameters"]
    assert patch(client, parameters={**stored, "forks": [fork]}).status_code == 200
    response = patch(client, model_input_ids=[CLIMATE2, SOIL, NETWORK])
    assert response.status_code == 200, response.text
    assert response.json()["parameters"]["forks"] == [{**fork, "original": ERA5_PRECIP}]


def test_a_field_that_a_choice_of_the_old_input_set_is_repointed_too(client, db, snapshots, world):
    make_draft(db, snapshots, "v2")
    # the person chose the Climate descriptor (the snapshot's own, so nothing is stored for it); replacing
    # Climate, the field follows its subcategory to the one precipitation dataset of ERA5
    assert save(client, db, {"MT_Precip.Primary": "/wbm/data_init/climate/merra2_prectotcorr_d.init"}).status_code == 200
    response = patch(client, model_input_ids=[CLIMATE2, SOIL, NETWORK])
    assert response.status_code == 200
    assert response.json()["parameters"]["custom_params"]["MT_Precip.Primary"] == ERA5_PRECIP


def test_a_field_with_two_datasets_of_its_subcategory_in_the_new_input_is_left_for_the_person(client, db, snapshots, bucket, catalogue):
    add_climate2(bucket, db)
    doc = db.model_inputs.docs[CLIMATE2]["document"]
    second = _entry("era5_precip_b_d", "Precipitation", "ERA5 Precipitation B", "mm/day")
    doc["datasets"].append(second)
    make_draft(db, snapshots, "v2")
    response = patch(client, model_input_ids=[CLIMATE2, SOIL, NETWORK])
    assert response.status_code == 200, response.text
    custom = response.json()["parameters"]["custom_params"]
    assert "MT_Precip.Primary" not in custom and custom["MT_airT.Primary"] == ERA5_TEMP


def test_a_swap_back_to_the_base_input_repoints_the_fields_home_when_one_dataset_matches(client, db, snapshots, world):
    make_draft(db, snapshots, "v2")
    assert patch(client, model_input_ids=[CLIMATE2, SOIL, NETWORK]).status_code == 200
    # the recorded Climate input holds each forcing once; give it a second descriptor of each (the catalogue
    # entry only, under `climate/`) so no single dataset matches ERA5's: the fields keep reading it, and the
    # input stays, read by them
    doc = db.model_inputs.docs[CLIMATE]["document"]
    for entry in [d for d in doc["datasets"] if d["init"].startswith("data_init/climate/merra2_")]:
        doc["datasets"].append({**entry, "init": entry["init"].replace("data_init/climate/", "climate/")})
    ambiguous = patch(client, model_input_ids=None)
    assert ambiguous.status_code == 200, ambiguous.text
    assert ambiguous.json()["model_input_ids"] == [*BASE_IDS, CLIMATE2]
    assert ambiguous.json()["parameters"]["custom_params"] == {"MT_Precip.Primary": ERA5_PRECIP, "MT_airT.Primary": ERA5_TEMP}
    # with one descriptor of each, the way back is unique
    swapped = patch(client, model_input_ids=[CLIMATE2, SOIL, NETWORK])
    assert swapped.json()["model_input_ids"] == [CLIMATE2, SOIL, NETWORK]
    doc["datasets"] = [d for d in doc["datasets"] if d["init"].startswith("data_init/")]
    response = patch(client, model_input_ids=None)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["model_input_ids"] is None and body["effective_model_input_ids"] == BASE_IDS
    # the fields are home again, on the datasets the snapshot's own init names: nothing is a change
    assert body["parameters"]["custom_params"] == {}


def test_the_list_may_be_swapped_at_creation(client, db, snapshots, world):
    response = client.post(
        f"/api/v1/jobs/derive/{snapshots['v2']}",
        json={"model_input_ids": [CLIMATE2, SOIL, NETWORK]},
        headers=HEADERS,
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["model_input_ids"] == [CLIMATE2, SOIL, NETWORK]
    assert body["parameters"]["custom_params"] == {"MT_Precip.Primary": ERA5_PRECIP, "MT_airT.Primary": ERA5_TEMP}
    assert db.jobs.docs[body["id"]]["model_input_ids"] == [CLIMATE2, SOIL, NETWORK]


# ---- what is refused ------------------------------------------------------------------------------


def refused(response, *, field="model_input_ids", code="invalid_model_inputs") -> str:
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert detail["code"] == code and list(detail["errors"]) == [field], detail
    return detail["errors"][field]


def test_a_repeat_is_refused_at_the_list(client, db, snapshots, world):
    make_draft(db, snapshots, "v2")
    message = refused(patch(client, model_input_ids=[CLIMATE, CLIMATE, SOIL, NETWORK]))
    assert "only once" in message
    assert stored_ids(db) is None


def test_an_id_the_catalogue_does_not_hold_is_refused_at_the_list(client, db, snapshots, world):
    make_draft(db, snapshots, "v2")
    message = refused(patch(client, model_input_ids=[*BASE_IDS, "d" * 64]))
    assert "not published model inputs" in message and "dddddddd" in message


def test_an_empty_list_is_refused_and_null_is_how_to_go_back(client, db, snapshots, world):
    make_draft(db, snapshots, "v2")
    assert "cannot be empty" in refused(patch(client, model_input_ids=[]))


def test_a_base_input_cannot_be_removed(client, db, snapshots, world):
    make_draft(db, snapshots, "v2")
    message = refused(patch(client, model_input_ids=[CLIMATE, NETWORK]))
    assert "WBM Ancillary Data: Soil is one of the snapshot's model inputs" in message
    assert "replacing it with another model input of its category (Soil)" in message
    assert stored_ids(db) is None


def test_an_input_of_another_category_does_not_replace_a_base_input(client, db, snapshots, world):
    make_draft(db, snapshots, "v2")
    message = refused(patch(client, model_input_ids=[GLACIERS, SOIL, NETWORK]))
    assert "WBM Ancillary Data: Climate is one of the snapshot's model inputs" in message


def test_two_inputs_that_hold_one_path_with_different_bytes_are_refused_at_the_field_of_the_choice(client, db, snapshots, bucket, catalogue):
    clash = "climate/precip/2000/MERRA2.PRECTOTCORR.2000-01-01.nc"  # Climate holds it, with the hash 0 x 64
    add_climate2(bucket, db, extra={clash: (b"x", "2" * 64)})
    make_draft(db, snapshots, "v2")
    message = refused(save(client, db, {"MT_Precip.Primary": ERA5_PRECIP}), field="MT_Precip.Primary", code="invalid_custom_params")
    assert "WBM Ancillary Data: Climate and ERA5 Climate both hold " + clash + " with different contents" in message
    assert stored_ids(db) is None and db.jobs.docs["job-1"]["parameters"].get("custom_params") is None


def test_a_clash_between_the_inputs_of_a_list_as_sent_is_the_lists(client, db, snapshots, bucket, catalogue):
    clash = "soil/Global_Terrain_RootDepthWBM_LTXXXX_30min.nc"  # in the Soil input, hash 0 x 64
    add_climate2(bucket, db, extra={clash: (b"x", "2" * 64)})
    make_draft(db, snapshots, "v2")
    message = refused(patch(client, model_input_ids=[CLIMATE2, SOIL, NETWORK]))
    assert "ERA5 Climate and WBM Ancillary Data: Soil both hold " + clash in message
    assert stored_ids(db) is None


def test_a_path_two_inputs_hold_with_the_same_bytes_is_no_clash(client, db, snapshots, bucket, catalogue):
    shared = "climate/precip/2000/MERRA2.PRECTOTCORR.2000-01-01.nc"
    add_climate2(bucket, db, extra={shared: (b"x", "0" * 64)})
    make_draft(db, snapshots, "v2")
    assert save(client, db, {"MT_Precip.Primary": ERA5_PRECIP}).status_code == 200


def test_the_root_files_every_input_has_are_no_clash(client, db, snapshots, world):
    # metadata.json (and the readmes) differ between inputs by construction; the toolkit's view leaves them out
    make_draft(db, snapshots, "v2")
    assert save(client, db, {"MT_Precip.Primary": ERA5_PRECIP}).status_code == 200


def test_a_manifest_that_cannot_be_read_is_a_503_and_nothing_is_saved(client, db, snapshots, world):
    del world.objects[f"model-inputs/{CLIMATE2}/SHA256SUMS"]
    make_draft(db, snapshots, "v2")
    response = save(client, db, {"MT_Precip.Primary": ERA5_PRECIP})
    assert response.status_code == 503 and response.json()["detail"]["code"] == "model_input_unavailable"
    assert stored_ids(db) is None


# ---- the manifest reader --------------------------------------------------------------------------


def test_the_manifest_keeps_each_paths_hash_and_finds_the_paths_two_inputs_disagree_on(bucket):
    import asyncio

    hashes = {"a": "a" * 64, "b": "b" * 64}
    bucket.put(f"model-inputs/{CLIMATE2}/SHA256SUMS", f"{hashes['a']}  x/one\n{hashes['a']} *x/two\n{hashes['a']}  metadata.json\n")
    other = "d3" * 32
    bucket.put(f"model-inputs/{other}/SHA256SUMS", f"{hashes['a']}  x/one\n{hashes['b']}  x/two\n{hashes['b']}  metadata.json\n")
    assert model_input.parse_sums(f"{hashes['a'].upper()}  ./p\njunk\n") == {"p": hashes["a"]}
    found = asyncio.run(model_input.conflicts([CLIMATE2, other, CLIMATE2]))
    assert found == [model_input.Conflict("x/two", CLIMATE2, other)]  # x/one agrees; metadata.json is not in the view
    assert asyncio.run(model_input.conflicts([CLIMATE2])) == [] and asyncio.run(model_input.conflicts([])) == []


# ---- the pure rules -------------------------------------------------------------------------------


def catalogue_of(*ids_and_categories):
    return draft_inputs.Catalogue({i: {"category": c, "about": {"name": i}} for i, c in ids_and_categories})


def test_reconcile_adds_what_is_read_at_the_end_and_drops_only_what_the_draft_added():
    cat = catalogue_of(("c1", "Climate"), ("s", "Soil"), ("g", "Glaciers"), ("c2", "Climate"))
    base = ("c1", "s")
    assert draft_inputs.reconcile(base, ("c1", "s"), {"g": "Glaciers.glMelt"}, cat) == ("c1", "s", "g")
    assert draft_inputs.reconcile(base, ("c1", "s", "g"), {}, cat) == ("c1", "s")
    # a base input is never dropped, read or not
    assert draft_inputs.reconcile(base, ("c1", "s"), {}, cat) == ("c1", "s")
    # a stand-in for an absent base input stays, read or not; one that a base input is back for does not
    assert draft_inputs.reconcile(base, ("c2", "s"), {}, cat) == ("c2", "s")
    assert draft_inputs.reconcile(base, ("c2", "s", "c1"), {"c1": "MT_Precip.Primary"}, cat) == ("s", "c1")


def test_a_list_equal_to_the_base_is_stored_as_none():
    assert draft_inputs.stored_form(("a", "b"), ("a", "b")) is None
    assert draft_inputs.stored_form(("a", "b"), ("b", "a")) == ["b", "a"]


def test_a_stand_in_is_told_from_an_added_input_by_category_and_each_is_used_once():
    cat = catalogue_of(("c1", "Climate"), ("s", "Soil"), ("c2", "Climate"), ("c3", "Climate"), ("g", "Glaciers"))
    assert draft_inputs.standing_replacements(("c1", "s"), ("c2", "s"), cat) == {"c1": "c2"}
    assert draft_inputs.standing_replacements(("c1", "s"), ("c1", "s", "c2"), cat) == {}
    assert draft_inputs.standing_replacements(("c1", "c3", "s"), ("c2", "s"), cat) == {"c1": "c2"}
    assert draft_inputs.standing_replacements(("c1", "s"), ("g", "s"), cat) == {}


def test_a_swap_is_reported_from_what_the_draft_had_to_what_it_has():
    cat = catalogue_of(("c1", "Climate"), ("s", "Soil"), ("c2", "Climate"), ("c3", "Climate"))
    base = ("c1", "s")
    assert draft_inputs.swaps_between(base, base, ("c2", "s"), cat) == (("c1", "c2"),)
    assert draft_inputs.swaps_between(base, ("c2", "s"), ("c3", "s"), cat) == (("c2", "c3"),)
    assert draft_inputs.swaps_between(base, ("c2", "s"), base, cat) == (("c2", "c1"),)
    assert draft_inputs.swaps_between(base, base, ("c1", "s", "c2"), cat) == ()


# ---- the checks, the readers and the answer read the draft's list ---------------------------------


def checks(api, snapshots, parameters, ids):
    return api.post(
        f"/api/v1/repository/datasets/{snapshots['v2']}/checks",
        json={"parameters": parameters, "model_input_ids": ids},
        headers=HEADERS,
    ).json()


def test_the_checks_read_the_files_of_an_added_input(api, db, snapshots, world):
    parameters = {**make_draft(db, snapshots, "v2")["parameters"], "custom_params": {"MT_Precip.Primary": ERA5_PRECIP}}
    ok = checks(api, snapshots, parameters, [*BASE_IDS, CLIMATE2])
    ok.pop("storage")  # the caller's run storage (ADR 0058), checked in test_run_storage
    assert ok == {"errors": [], "warnings": [], "files_checked": True, "compute": None}
    # the same parameters against the snapshot's own list: the descriptor is in no input it reads
    not_listed = checks(api, snapshots, parameters, None)
    assert not_listed["files_checked"] is True and not_listed["errors"], not_listed
    assert "MT_Precip.Primary" in {p for e in not_listed["errors"] for p in e["paths"]}
    # a day the added input lacks is found there
    del world.objects[f"model-inputs/{CLIMATE2}/climate2/precip/2001/ERA5.PRECIP.2001-06-15.nc"]
    model_input.reset()
    tree_browse.reset()
    bad = checks(api, snapshots, parameters, [*BASE_IDS, CLIMATE2])
    assert [e["rule"] for e in bad["errors"]] == ["dataset_file_coverage"]
    assert "2001-06-15" in bad["errors"][0]["message"] and "era5_precip_d" in bad["errors"][0]["message"]


def test_the_checks_take_only_model_input_ids(api, db, snapshots, world):
    parameters = make_draft(db, snapshots, "v2")["parameters"]
    url = f"/api/v1/repository/datasets/{snapshots['v2']}/checks"
    assert api.post(url, json={"parameters": parameters, "model_input_ids": ["../x"]}, headers=HEADERS).status_code == 422


def test_model_parameters_and_dataset_init_read_the_drafts_list(api, snapshots, world):
    def served(**query):
        return api.get(f"/api/v1/repository/datasets/{snapshots['v2']}/model-parameters", params=query).json()

    def flat(nodes):
        for n in nodes:
            yield n
            yield from flat(n.get("children", []))

    def precip(body):
        return next(n for n in flat(body["groups"]) if n.get("path") == "MT_Precip.Primary")["candidates"]

    own = precip(served())
    assert {c["linked"] for c in own if c["model_input"]["id"] == CLIMATE2} == {False}
    swapped = precip(served(model_input_ids=[CLIMATE2, SOIL, NETWORK]))
    assert {c["model_input"]["id"]: c["linked"] for c in swapped} == {CLIMATE2: True, CLIMATE: False}
    # a descriptor of the added input is found only through the list that holds it
    url = f"/api/v1/repository/datasets/{snapshots['v2']}/dataset-init"
    assert api.get(url, params={"path": ERA5_PRECIP}).status_code == 404
    found = api.get(url, params={"path": ERA5_PRECIP, "model_input_ids": [*BASE_IDS, CLIMATE2]})
    assert found.status_code == 200 and found.json()["Code_Name"] == "era5_precip_d"
    assert api.get(url, params={"path": ERA5_PRECIP, "model_input_ids": ["x"]}).status_code == 422


def test_a_draft_with_a_changed_list_is_not_answered_by_the_published_output(api, snapshots, world, db):
    parameters = make_draft(db, snapshots, "v2")["parameters"]
    url = f"/api/v1/repository/datasets/{snapshots['v2']}/published-answer"
    body = api.post(url, json={"parameters": parameters, "model_input_ids": [CLIMATE2, SOIL, NETWORK]}, headers=HEADERS)
    # (the published listing is not faked here: a draft that differs needs no listing)
    assert body.status_code == 200
    assert [r["code"] for r in body.json()["reasons"]] == ["model_input_override"] and body.json()["answered"] is False


# ---- submit ----------------------------------------------------------------------------------------


def test_a_submit_fetches_the_added_input_and_passes_the_list_to_sim_run(client, db, snapshots, world, sent):
    make_draft(db, snapshots, "v2")
    assert save(client, db, {"MT_Precip.Primary": ERA5_PRECIP}).status_code == 200
    response = client.post(SUBMIT, headers=HEADERS)
    assert response.status_code == 202, response.text
    (call,) = sent
    body = call[2]
    assert f'model-input fetch --config "$1" {CLIMATE2}' in body
    run = next(line for line in body.splitlines() if line.startswith("step run "))
    ordered = " ".join(f"--model-input {i}" for i in [*BASE_IDS, CLIMATE2])
    assert ordered in run and run.count("--model-input") == 4 and run.index(ordered) < run.index("--changes")
    assert changes_in(body)["set"]["MT_Precip.Primary"] == ERA5_PRECIP
    assert db.jobs.docs["job-1"]["model_input_ids"] == [*BASE_IDS, CLIMATE2]


def test_a_submit_of_a_draft_on_the_snapshots_own_inputs_has_no_list_in_its_script(client, db, snapshots, world, sent):
    make_draft(db, snapshots, "v2")
    assert client.post(SUBMIT, headers=HEADERS).status_code == 202
    assert "--model-input" not in sent[0][2] and "model-input fetch" not in sent[0][2]


def test_a_submit_judges_the_chosen_datasets_against_the_drafts_list(client, db, snapshots, world, sent):
    make_draft(db, snapshots, "v2", custom_params={"MT_Precip.Primary": ERA5_PRECIP})
    db.jobs.docs["job-1"]["model_input_ids"] = [*BASE_IDS, CLIMATE2]
    assert client.post(SUBMIT, headers=HEADERS).status_code == 202
    # the same choice with a list that does not hold its input: not a list a save would have kept
    sent.clear()
    db.jobs.docs["job-1"].update(status="DRAFT", model_input_ids=None)
    response = client.post(SUBMIT, headers=HEADERS)
    assert response.status_code == 422 and sent == []
    assert response.json()["detail"]["code"] == "invalid_model_inputs"


def test_a_replaced_climate_input_missing_the_air_temperature_stops_the_submit(client, db, snapshots, catalogue, bucket, sent):
    add_climate2(bucket, db, air=False)
    make_draft(db, snapshots, "v2")
    assert patch(client, model_input_ids=[CLIMATE2, SOIL, NETWORK]).status_code == 200
    response = client.post(SUBMIT, headers=HEADERS)
    assert response.status_code == 422, response.text
    assert response.json()["detail"]["code"] == "cross_rules_failed" and sent == []
    assert "MT_airT.Primary" in {p for e in response.json()["detail"]["errors"] for p in e["paths"]}


# ---- publish ---------------------------------------------------------------------------------------


def facts_of(paths, ids, db):
    import asyncio

    docs = {i: db.model_inputs.docs[i]["document"] for i in ids}
    return asyncio.run(publish.read_facts(paths, ids, docs))


def composed(db, parameters, ids=None, bucket=None):
    touched = publish.touched_paths(V2_BASE["simulation"]["inputVariables"], parameters)
    run_ids = ids or BASE_IDS
    facts = facts_of(touched, run_ids, db) if touched else {}
    job = publish_job(parameters={**publish_job()["parameters"], **parameters}, model_input_ids=ids)
    return publish.compose_metadata(
        base=copy.deepcopy(V2_BASE), job=job, about=copy.deepcopy(ABOUT), snapshot_id=NEW_ID,
        now=NOW, site_url=SITE, cores=1, facts=facts,
    )


def roles(doc) -> dict[str, dict]:
    return {v["role"]: v for v in doc["simulation"]["inputVariables"]}


def test_a_draft_on_the_snapshots_own_inputs_publishes_the_base_forcing_and_links(world, db):
    doc = composed(db, {})
    assert doc["simulation"]["inputVariables"] == V2_BASE["simulation"]["inputVariables"]
    assert doc["uses"]["modelInputs"] == V2_BASE["uses"]["modelInputs"]


def test_a_changed_precipitation_is_derived_from_the_dataset_the_run_read_and_the_list_is_linked(world, db):
    ids = [*BASE_IDS, CLIMATE2]
    doc = composed(db, {"custom_params": {"MT_Precip.Primary": ERA5_PRECIP}}, ids)
    OpenGHMSnapshotMetadata.model_validate(doc)
    assert doc["uses"]["modelInputs"] == [{"id": i} for i in ids]
    assert roles(doc)["precipitation"] == {
        "role": "precipitation", "dataset": "era5_precip_d", "fullName": "ERA5 Precipitation, Daily", "unit": "mm/day",
    }
    # the air temperature the draft did not touch is the base's, word for word
    assert roles(doc)["airTemperature"] == roles(V2_BASE)["airTemperature"]
    assert [v["role"] for v in doc["simulation"]["inputVariables"]] == ["precipitation", "airTemperature"]


def test_both_forcings_replaced_by_a_swapped_climate_input(world, db):
    ids = [CLIMATE2, SOIL, NETWORK]
    doc = composed(db, {"custom_params": {"MT_Precip.Primary": ERA5_PRECIP, "MT_airT.Primary": ERA5_TEMP}}, ids)
    assert doc["uses"]["modelInputs"] == [{"id": i} for i in ids]
    assert (roles(doc)["precipitation"]["dataset"], roles(doc)["airTemperature"]["dataset"]) == ("era5_precip_d", "era5_t2m_d")
    assert roles(doc)["airTemperature"]["fullName"] == "ERA5 Temperature at 2m, Daily" and roles(doc)["airTemperature"]["unit"] == "C"


def test_a_forked_chosen_precipitation_names_the_copy_and_takes_the_forks_unit(world, db):
    fork = {"path": "MT_Precip.Primary", "original": ERA5_PRECIP, "set": {"Var_Scale": "1100", "Units": "cm/day"}}
    ids = [*BASE_IDS, CLIMATE2]
    doc = composed(db, {"custom_params": {"MT_Precip.Primary": ERA5_PRECIP}, "forks": [fork]}, ids)
    dataset = roles(doc)["precipitation"]["dataset"]
    assert dataset == forks.copy_path(ERA5_PRECIP, fork["set"]).rsplit("/", 1)[-1].removesuffix(".init")
    assert dataset.startswith("era5_precip_d__") and len(dataset) == len("era5_precip_d__") + 8
    assert roles(doc)["precipitation"]["unit"] == "cm/day"
    assert roles(doc)["precipitation"]["fullName"] == "ERA5 Precipitation, Daily"
    assert roles(doc)["airTemperature"] == roles(V2_BASE)["airTemperature"]


def test_a_fork_without_a_unit_keeps_the_datasets_unit_and_a_fork_of_the_bases_own_dataset_is_derived_too(world, db):
    fork = {"path": "MT_Precip.Primary", "original": PRECIP_BASE, "set": {"Var_Scale": "86000"}}
    doc = composed(db, {"forks": [fork]})
    precipitation = roles(doc)["precipitation"]
    assert precipitation["dataset"].startswith("merra2_prectotcorr_d__")
    assert precipitation["unit"] == "mm/day" and precipitation["fullName"].startswith("MERRA2 Total Surface Precipitation")
    assert doc["uses"]["modelInputs"] == V2_BASE["uses"]["modelInputs"]  # the inputs are the base's
    assert roles(doc)["airTemperature"] == roles(V2_BASE)["airTemperature"]


def test_a_chosen_dataset_no_listed_input_describes_fails_the_compose_instead_of_publishing_the_wrong_forcing(world, db):
    with pytest.raises(publish.ComposeError) as exc:
        composed(db, {"custom_params": {"MT_Precip.Primary": ERA5_PRECIP}})  # the run list lacks the ERA5 input
    assert exc.value.errors[0]["field"] == "simulation.inputVariables"
    assert ERA5_PRECIP in exc.value.errors[0]["message"]


def test_the_roles_map_to_the_fields_the_metadata_format_names():
    assert publish.ROLE_FIELDS["precipitation"] == "MT_Precip.Primary"
    assert publish.ROLE_FIELDS["airTemperature"] == "MT_airT.Primary"
    from app.models.generated.snapshot import Role

    assert {r.value for r in Role} == set(publish.ROLE_FIELDS)
