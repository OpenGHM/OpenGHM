"""Choosing the file a file field reads (ADR 0047, mission 2026-11-23-a-draft-chooses-its-files): the candidates built
from the descriptors of the model inputs (`Network`, the mask raster and its table, the basin IDs, the crop table), the
save of a choice, the inputs that follow it and the publish of a snapshot on another network.

The snapshot is Wyoming (22.1.1; its inputs are all seven recorded ones, `tests/s3_fake.py`); the catalogue is their
published `metadata.json`.
"""

from __future__ import annotations

import asyncio
import copy
import json

import pytest

from app.models.generated.snapshot import OpenGHMSnapshotMetadata
from app.services import draft_inputs, model_parameters, publish, tree_browse
from app.wbm_init import choices as ch, model_input, tree, validate

from model_input_docs import published
from s3_fake import MODEL_INPUTS
from test_job_checks import (  # noqa: F401  (fixtures shared with the checks tests)
    HEADERS,
    JOB,
    api,
    bucket,
    make_draft,
    owner,
    snapshots,
)
from test_publish import ABOUT, BASE as V2_BASE, NEW_ID, NOW, SITE, job as publish_job
from test_wbm_cross_rules import snapshot_of
from test_wbm_dataset_choices import catalogue, catalogue_of, check, served  # noqa: F401

NETWORK, MASKS, CROPS = MODEL_INPUTS["4f39c9fa"], MODEL_INPUTS["16260387"], MODEL_INPUTS["fbf1305f"]

WYOMING = "/wbm/data/network/Wyoming_05min_flwdir.asc"
GLOBAL = "/wbm/data/network/05min_flwdir.tif"
CONUS = "/wbm/data/network/hyd_5m_CONUS_mississippi_patched.asc"
MERRIMACK = "/wbm/data/network/Merrimack_stn210_Subset.tif"
BASIN_IDS = "/wbm/data/network/05min_flwdir_IDs.asc"
MASK, TABLE = "/wbm/data/masks/state_6min.ascii", "/wbm/data/masks/state.txt"
CROP_TABLE = "/wbm/data_init/crops/MIRCA2000_average_landCoverParameters.csv"


@pytest.fixture(autouse=True)
def fresh_reads():
    model_input.reset()
    tree_browse.reset()
    yield
    model_input.reset()
    tree_browse.reset()


def run(coro):
    return asyncio.run(coro)


def wyoming(doc_edit=None):
    snapshot_id, doc, loaded = snapshot_of("wyoming")
    if doc_edit:
        doc_edit(doc)
    return snapshot_id, doc, run(model_parameters.with_choices(doc, snapshot_id, loaded, catalogue_of()))


def second_mask(bucket) -> None:
    """A second descriptor in the Masks input, `other`, with its raster and its table (the recorded one has one)."""
    meta = copy.deepcopy(published("16260387"))
    meta["datasets"].append(
        {"code": "other", "init": "data_init/masks/other.init", "category": "Masks", "name": "Another mask"}
    )
    root = f"model-inputs/{MASKS}/"
    bucket.put(root + "metadata.json", json.dumps(meta))
    bucket.put(
        root + "data_init/masks/other.init",
        "{\nCode_Name\t=> 'other',\nFile_Path\t=> '/wbm/data/masks/other.asc;/wbm/data/masks/other.csv',\ncategory\t=> 'Masks'\n}\n",
    )
    bucket.put(root + "masks/other.asc", b"x")
    bucket.put(root + "masks/other.csv", b"x")


# ---- the candidates ---------------------------------------------------------------------------


def test_wyomings_network_is_offered_the_five_networks_with_their_input(api, snapshots, catalogue):
    field = served(api, snapshots, "wyoming")["Network"]
    assert field["editable"] is True
    found = field["candidates"]
    assert {c["value"] for c in found} == {WYOMING, GLOBAL, CONUS, MERRIMACK} and len(found) == 4  # the basin IDs are another label
    assert [c["current"] for c in found if c["value"] == WYOMING] == [True] and sum(c["current"] for c in found) == 1
    assert all(c["kind"] == "raster" and c["disabled"] is None and c["linked"] is True for c in found)
    assert all(c["model_input"]["id"] == NETWORK and c["subcategory"] == "Digital river network flow direction" for c in found)
    assert {c["name"] for c in found} >= {"Wyoming 5 arc-minute flow direction"}
    assert all(c["unit"] == "" and c["time_series"] == "" and c["with"] is None for c in found)
    by_value = {c["value"]: c.get("network") for c in found}
    assert by_value[WYOMING] == {"resolution": {"value": 5, "unit": "arc-minute"}, "cells": None}
    assert by_value[MERRIMACK] is None


def test_a_network_candidate_carries_the_box_of_its_own_entry_and_one_without_a_box_none(api, snapshots, catalogue):
    found = {c["value"]: c["spatial_coverage"] for c in served(api, snapshots, "wyoming")["Network"]["candidates"]}
    assert found[WYOMING] == {"north": 52.9167, "south": 28.9167, "east": -77.8333, "west": -123.75}
    assert found[CONUS] == {"north": 57.1667, "south": 21.75, "east": -60.5833, "west": -127.8333}
    # not the input's union of its networks: the recorded entries of these two state no box
    assert found[GLOBAL] is None and found[MERRIMACK] is None


def test_a_network_candidate_carries_the_resolution_and_cells_of_its_entry_and_one_without_an_entry_none(bucket):
    meta = copy.deepcopy(published("4f39c9fa"))
    next(n for n in meta["networks"] if n["file"] == "network/Wyoming_05min_flwdir.asc")["cells"] = 67480
    bucket.put(f"model-inputs/{NETWORK}/metadata.json", json.dumps(meta))
    _, _, loaded = wyoming()
    found = tree.field_choices(loaded.resolved.fields["Network"], loaded.values, loaded.choices, loaded.resolved)
    nets = {c.path: c.network for c in found}
    assert nets[WYOMING] == ch.NetworkFacts((5, "arc-minute"), 67480)
    assert nets[CONUS] == ch.NetworkFacts((5, "arc-minute"), None)
    assert nets[MERRIMACK] is None  # its entry states neither


def test_the_basin_id_and_crop_table_fields_are_offered_the_one_file_of_their_label(api, snapshots, catalogue):
    fields = served(api, snapshots, "wyoming")
    basin = fields["Runoff_mask.basinIDFile"]["candidates"]
    assert [(c["value"], c["kind"], c["current"]) for c in basin] == [(BASIN_IDS, "raster", True)]
    crop = fields["Irrigation.CropParFile"]["candidates"]
    # the descriptor names the .csv and an .ods: the table is the .csv, written the way WBM reads it now
    assert [(c["value"], c["kind"], c["current"]) for c in crop] == [(CROP_TABLE, "table", True)]
    assert crop[0]["model_input"]["id"] == CROPS


def test_the_mask_raster_and_its_table_come_from_one_descriptor_and_carry_each_other(api, snapshots, catalogue):
    fields = served(api, snapshots, "wyoming")
    (mask,) = fields["Runoff_mask.maskFile"]["candidates"]
    (att,) = fields["Runoff_mask.attFile"]["candidates"]
    assert (mask["value"], mask["kind"], mask["with"], mask["current"]) == (
        MASK, "raster", {"Runoff_mask.attFile": TABLE}, True,
    )
    assert (att["value"], att["kind"], att["with"], att["current"]) == (
        TABLE, "table", {"Runoff_mask.maskFile": MASK}, True,
    )
    assert mask["subcategory"] == "" and mask["model_input"]["category"] == "Masks"


def test_a_descriptor_without_a_file_of_the_kind_is_no_candidate(bucket):
    bucket.put(
        f"model-inputs/{MASKS}/data_init/masks/state_6min.init",
        "{\nCode_Name\t=> 'state_6min',\nFile_Path\t=> '/wbm/data/masks/state_6min.ascii',\ncategory\t=> 'Masks'\n}\n",
    )
    _, _, loaded = wyoming()
    fields = loaded.resolved.fields
    # the table is missing, so the mask is not offered as a pair either
    assert tree.field_choices(fields["Runoff_mask.attFile"], loaded.values, loaded.choices, loaded.resolved) == []
    assert tree.field_choices(fields["Runoff_mask.maskFile"], loaded.values, loaded.choices, loaded.resolved) == []


def test_a_file_the_input_lacks_makes_its_candidate_disabled_with_the_file_named(bucket):
    del bucket.objects[f"model-inputs/{NETWORK}/network/Merrimack_stn210_Subset.tif"]
    _, _, loaded = wyoming()
    node = loaded.resolved.fields["Network"]
    found = {c.path: c for c in tree.field_choices(node, loaded.values, loaded.choices, loaded.resolved)}
    assert found[MERRIMACK].reason == "Its file (network/Merrimack_stn210_Subset.tif) is not in the snapshot's model inputs."
    assert found[WYOMING].reason is None and found[GLOBAL].reason is None


def test_the_descriptors_stay_disabled_as_data_and_are_not_data_candidates_of_a_file_label(bucket):
    _, _, loaded = wyoming()
    assert not any(c.file_kind for c in loaded.choices.every())
    assert {c.file_kind for c in loaded.choices.files} == {"raster", "table", "block"}
    # the required keys of a data init are not asked of a file candidate: none of the files' descriptors has them
    assert all(c.reason is None for c in loaded.choices.files)


def test_an_input_the_snapshot_does_not_link_is_offered_with_linked_false(bucket):
    def without_crops(doc):
        doc["uses"]["modelInputs"] = [m for m in doc["uses"]["modelInputs"] if m["id"] != CROPS]

    _, _, loaded = wyoming(without_crops)
    found = tree.field_choices(loaded.resolved.fields["Irrigation.CropParFile"], loaded.values, loaded.choices, loaded.resolved)
    assert [(c.path, c.linked, c.input_id) for c in found] == [(CROP_TABLE, False, CROPS)]


# ---- the save ---------------------------------------------------------------------------------


def test_a_save_takes_a_network_candidate_and_refuses_what_no_candidate_names(bucket):
    _, _, loaded = wyoming()
    assert check(loaded, {"Network": MERRIMACK}) == {}
    assert check(loaded, {"Network": CONUS}) == {}
    for value in (BASIN_IDS, "/wbm/data/network/nothing.tif", "x", MASK):
        assert check(loaded, {"Network": value})["Network"] == (
            "This is not a file this field is offered (Digital river network flow direction)."
        ), value
    assert check(loaded, {"Network": ""}) == {"Network": "WBM needs this key: it cannot be removed."}


def test_a_network_whose_file_is_missing_is_refused_with_its_reason(bucket):
    del bucket.objects[f"model-inputs/{NETWORK}/network/Merrimack_stn210_Subset.tif"]
    _, _, loaded = wyoming()
    message = check(loaded, {"Network": MERRIMACK})["Network"]
    assert "cannot be used here" in message and "network/Merrimack_stn210_Subset.tif is not in" in message.replace(") is not", " is not")
    assert check(loaded, {"Network": CONUS}) == {}


def test_a_crop_table_and_the_basin_ids_are_checked_as_files(bucket):
    _, _, loaded = wyoming()
    assert check(loaded, {"Irrigation.CropParFile": CROP_TABLE.replace("/wbm/data_init/", "/wbm/data/data_init/")}) == {}  # unchanged
    assert check(loaded, {"Irrigation.CropParFile": MASK})["Irrigation.CropParFile"].startswith("This is not a file")
    assert check(loaded, {"Runoff_mask.basinIDFile": WYOMING})["Runoff_mask.basinIDFile"].startswith("This is not a file")


def test_the_mask_is_chosen_with_its_table_from_one_descriptor(bucket):
    second_mask(bucket)
    _, _, loaded = wyoming()
    other = {"Runoff_mask.maskFile": "/wbm/data/masks/other.asc", "Runoff_mask.attFile": "/wbm/data/masks/other.csv"}
    assert check(loaded, other) == {}
    # one of the pair alone, or the pair from two descriptors, is refused at the field set
    alone = check(loaded, {"Runoff_mask.maskFile": other["Runoff_mask.maskFile"]})
    assert list(alone) == ["Runoff_mask.maskFile"] and "must come from one dataset" in alone["Runoff_mask.maskFile"]
    mixed = check(loaded, {"Runoff_mask.maskFile": other["Runoff_mask.maskFile"], "Runoff_mask.attFile": TABLE})
    assert set(mixed) == {"Runoff_mask.maskFile", "Runoff_mask.attFile"}
    assert check(loaded, {"Runoff_mask.attFile": other["Runoff_mask.attFile"]})["Runoff_mask.attFile"].startswith("Polygon")
    # the pair of the snapshot itself is no change
    assert check(loaded, {"Runoff_mask.maskFile": MASK, "Runoff_mask.attFile": TABLE}) == {}


def test_a_pair_is_refused_while_the_partners_file_is_missing(bucket):
    second_mask(bucket)
    del bucket.objects[f"model-inputs/{MASKS}/masks/other.csv"]
    _, _, loaded = wyoming()
    both = {"Runoff_mask.maskFile": "/wbm/data/masks/other.asc", "Runoff_mask.attFile": "/wbm/data/masks/other.csv"}
    message = check(loaded, both)
    assert "masks/other.csv" in message["Runoff_mask.attFile"]
    assert "masks/other.csv" in message["Runoff_mask.maskFile"]  # the raster is disabled by its partner's file


def test_a_field_of_a_module_that_is_off_is_not_chosen(bucket):
    _, _, loaded = wyoming()
    off = copy.deepcopy(loaded.values)
    off.pop("Runoff_mask")
    node = loaded.resolved.fields["Runoff_mask.basinIDFile"]
    assert not tree.chooses(node, off) and tree.chooses(node, loaded.values)


# ---- a draft: the route and the inputs that follow ---------------------------------------------


def patch(client, db, custom, **parameters):
    stored = db.jobs.docs["job-1"]["parameters"]
    return client.patch(JOB, headers=HEADERS, json={"parameters": {**stored, **parameters, "custom_params": custom}})


def test_a_draft_saves_another_network_and_the_input_it_comes_from_follows(client, db, snapshots, catalogue):
    snapshot = db.datasets.docs[snapshots["wyoming"]]["document"]
    snapshot["uses"]["modelInputs"] = [m for m in snapshot["uses"]["modelInputs"] if m["id"] != NETWORK]
    make_draft(db, snapshots, "wyoming")
    response = patch(client, db, {"Network": MERRIMACK})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["parameters"]["custom_params"] == {"Network": MERRIMACK}
    assert body["model_input_ids"][-1] == NETWORK and len(body["model_input_ids"]) == len(snapshot["uses"]["modelInputs"]) + 1
    # a value no descriptor names is refused at the field
    response = patch(client, db, {"Network": "/wbm/data/network/x.asc"})
    assert response.status_code == 422 and list(response.json()["detail"]["errors"]) == ["Network"]
    # the network of the snapshot is no change, and nothing then reads the input: it is dropped again
    response = patch(client, db, {"Network": WYOMING})
    assert response.json()["parameters"]["custom_params"] == {} and response.json()["model_input_ids"] is None


def test_a_draft_saves_the_network_of_a_linked_input_without_changing_the_list(client, db, snapshots, catalogue):
    make_draft(db, snapshots, "wyoming")
    response = patch(client, db, {"Network": MERRIMACK})
    assert response.status_code == 200, response.text
    assert response.json()["parameters"]["custom_params"] == {"Network": MERRIMACK}
    assert response.json()["model_input_ids"] is None


def test_the_inputs_follow_reads_a_chosen_file_to_the_input_of_the_candidate_that_names_it(bucket):
    _, _, loaded = wyoming()
    candidates = (*loaded.choices.every(), *loaded.choices.files)
    custom = {"Network": MERRIMACK, "Runoff_mask.maskFile": MASK, "Irrigation.CropParFile": CROP_TABLE.replace("/wbm/data_init/", "/wbm/data/data_init/")}
    found = draft_inputs.reads(custom, [], candidates, [])
    assert found == {NETWORK: "Network", MASKS: "Runoff_mask.maskFile", CROPS: "Irrigation.CropParFile"}
    assert draft_inputs.reads({"Network": "/wbm/data/network/x.asc"}, [], candidates, []) == {}


# ---- publish ----------------------------------------------------------------------------------


def composed(network: str | None, ids=None, documents=None):
    parameters = {**publish_job()["parameters"], **({"custom_params": {"Network": network}} if network else {})}
    return publish.compose_metadata(
        base=copy.deepcopy(V2_BASE), job=publish_job(parameters=parameters, model_input_ids=ids), about=copy.deepcopy(ABOUT),
        snapshot_id=NEW_ID, now=NOW, site_url=SITE, cores=1,
        documents={NETWORK: published("4f39c9fa")} if documents is None else documents,
    )


def test_a_draft_on_another_network_publishes_that_networks_coverage_and_resolution():
    doc = composed(WYOMING)
    OpenGHMSnapshotMetadata.model_validate(doc)
    entry = next(n for n in published("4f39c9fa")["networks"] if n["file"].endswith("Wyoming_05min_flwdir.asc"))
    assert doc["simulation"]["spatialCoverage"] == entry["spatialCoverage"]
    assert doc["simulation"]["resolution"] == entry["resolution"]
    assert doc["simulation"]["spatialCoverage"] != V2_BASE["simulation"]["spatialCoverage"]


def test_a_draft_that_keeps_the_network_publishes_the_bases_coverage():
    doc = composed(None)
    assert doc["simulation"]["spatialCoverage"] == V2_BASE["simulation"]["spatialCoverage"]
    assert doc["simulation"]["resolution"] == V2_BASE["simulation"]["resolution"]


@pytest.mark.parametrize("network", [MERRIMACK, GLOBAL, "/wbm/data/network/unlisted.asc"])
def test_a_network_that_states_no_coverage_or_resolution_cannot_be_published_and_is_named(network):
    with pytest.raises(publish.ComposeError) as exc:
        composed(network)
    (error,) = exc.value.errors
    assert error["field"] == "simulation.spatialCoverage" and network.rsplit("/", 1)[-1] in error["message"]


def test_a_network_of_an_input_the_run_does_not_list_is_not_found():
    with pytest.raises(publish.ComposeError):
        composed(CONUS, documents={})
