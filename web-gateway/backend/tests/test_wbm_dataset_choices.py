"""Choosing a dataset for a field of a module that is on (ADR 0046 section 1, mission 2026-11-22-a-draft-
chooses-its-datasets): the tree's `subcategory` marks, the candidates a marked field is offered from every
model input of the catalogue, the save of a choice, and the checks before a submit judging the chosen dataset.

The snapshots are the v2 tutorial (23.9.0; links Climate, Soil and Digital river network) and Wyoming (22.1.1;
links all seven recorded inputs); the model inputs are the recorded ones (`tests/s3_fake.py`) and the
catalogue is their published `metadata.json`.
"""

from __future__ import annotations

import asyncio
import copy
import json

import pytest
import yaml

from app.models.job import DatasetFork
from app.models.repository import build_envelope
from app.services import model_parameters, tree_browse
from app.wbm_init import categories, cross_rules, forks, model_input, tree, validate

from model_input_docs import SCHEMAS, published
from test_job_checks import (  # noqa: F401  (fixtures shared with the checks tests)
    HEADERS,
    JOB,
    api,
    ask,
    bucket,
    make_draft,
    owner,
    snapshots,
)
import s3_fake
from s3_fake import MODEL_INPUTS
from test_wbm_cross_rules import defaults, snapshot_of

CLIMATE, SOIL, GLACIERS = MODEL_INPUTS["7571ae79"], MODEL_INPUTS["d2f5a290"], MODEL_INPUTS["5ec96e37"]
CROPS = MODEL_INPUTS["fbf1305f"]

#: the two descriptors of one precipitation dataset in the Climate input: 2000-2015 (climate/precip) and
#: 1980-2018 (data_init/climate)
PRECIP_2000 = "/wbm/data/climate/precip/merra2_prectotcorr_d.init"
PRECIP_1980 = "/wbm/data_init/climate/merra2_prectotcorr_d.init"
TEMPERATURE = "/wbm/data_init/climate/merra2_t2m_d.init"
AWC_30MIN = "/wbm/data_init/soil/harmonized_AWC_30min.init"
AWC_5MIN = "/wbm/data_init/soil/harmonized_AWC_5min.init"
AWC_5MIN_MER = "/wbm/data_init/soil/harmonized_AWC_5min_mer.init"
ROOT_PLAIN = "/wbm/data/soil/root_depth.init"
ROOT_RENAMED = "/wbm/data_init/soil/Effective_Rooting_Depth_mod.init"  # Code_Name root_depth


def run(coro):
    return asyncio.run(coro)


def catalogue_of(*prefixes: str) -> tuple[tuple[str, dict], ...]:
    """`(id, metadata.json)` of the recorded inputs, as `model_parameters.read_catalogue` gives them
    (every recorded input when none is named)."""
    return tuple((m["id"], m) for m in (published(p) for p in (prefixes or tuple(MODEL_INPUTS))))


@pytest.fixture
def catalogue(db):
    for prefix in MODEL_INPUTS:
        db.model_inputs.docs[MODEL_INPUTS[prefix]] = build_envelope(published(prefix))


def loaded_with_catalogue(name: str, doc_edit=None):
    snapshot_id, doc, loaded = snapshot_of(name)
    if doc_edit:
        doc_edit(doc)
    return snapshot_id, doc, run(model_parameters.with_choices(doc, snapshot_id, loaded, catalogue_of()))


def walk(nodes):
    for n in nodes:
        yield n
        yield from walk(n.get("children", []))


def served(api, snapshots, name: str) -> dict:
    body = api.get(f"/api/v1/repository/datasets/{snapshots[name]}/model-parameters").json()
    return {n["path"]: n for n in walk(body["groups"]) if "path" in n}


# ---- the tree's marks -------------------------------------------------------------------------


MARKED = {
    "MT_Precip.Primary": "Precipitation", "MT_Precip.Secondary": "Precipitation",
    "MT_airT.Primary": "Mean daily air temperature", "MT_airT.Secondary": "Mean daily air temperature",
    "MT_airT.airTmin": "Minimum daily air temperature", "MT_airT.airTmax": "Maximum daily air temperature",
    "MT_windU.Primary": "U-direction wind speed", "MT_windU.Secondary": "U-direction wind speed",
    "MT_windV.Primary": "V-direction wind speed", "MT_windV.Secondary": "V-direction wind speed",
    "MT_humidity.Primary": "Humidity", "MT_humidity.Secondary": "Humidity",
    "MT_cloudFr.Primary": "Cloud fraction", "MT_cloudFr.Secondary": "Cloud fraction",
    "MT_albedo.Primary": "Albedo", "MT_albedo.Secondary": "Albedo",
    "lapseDownscale.climElevation": "Elevation of climate input data",
    "lapseDownscale.netElevation": "Digital river network elevation",
    "soilAWCapacity": "Soil available water capacity", "FieldCap": "Soil field capacity",
    "WiltingPoint": "Soil wilting point", "rootingDepth": "Root depth", "canopyHt": "Canopy height",
    "openWater.fracOpenWater": "Open water areas", "Impervious": "Impervious surfaces",
    "Glaciers.glMelt": "Glacier runoff", "Glaciers.glArea": "Glacier area", "Glaciers.glVolume": "Glacier mass",
    "Glaciers.glVolScaleDS": "Glacier mass",  # 26.10.0 only
    "WaterDemand.PopDensity": "Population density",
    "WaterDemand.DomDemandPP": "Per capita domestic water demand", "WaterDemand.IndDemandPP": "Per capita industrial water demand",
    "WaterDemand.stkUseGrossDrink": "Livestock water use", "WaterDemand.stkUseGrossService": "Livestock water use",  # rasters, 26.10.0
    "snowBands": "Digital river network sub-grid scale elevation distribution",
    "Irrigation.CropAreaFrac": "Total cropland area", "Irrigation.CropAreaFracPatch": "Total cropland area",
    "Irrigation.IrrEfficiency": "Irrigation efficiency",
    "Irrigation.SW_GW_ratio": "Surface water:groundwater irrigation ratio",
    "Irrigation.ricePercolation": "Rice percolation rate",
}


#: the file fields (ADR 0047): marked with the label of the descriptors they are offered the files of
FILE_MARKED = {
    "Network": "Digital river network flow direction",
    "Runoff_mask.maskFile": "Masks", "Runoff_mask.attFile": "Masks",
    "Runoff_mask.basinIDFile": "Digital river network basin ID",
    "Irrigation.CropParFile": "Crop parameter file",
    "Reservoirs": "Reservoirs",  # the module's key holds the path of a descriptor that holds its block
    "ConnectivityNetwork": "Inter-basin transfers",
    "WaterDemand.LivestockParam": "Livestock water use",
}


@pytest.mark.parametrize("version", ["22.1.1", "23.9.0", "26.10.0"])
def test_the_tree_marks_the_fields_of_the_missions_table_and_the_file_fields(version):
    fields = tree.resolve(version).fields
    marked = {p: n.subcategory for p, n in fields.items() if n.subcategory}
    both = {**MARKED, **FILE_MARKED}
    assert marked.items() <= both.items()
    assert {p for p in both if p in fields} == set(marked)
    # the file fields are marked and take no data .init: they are chosen by file, in pairs for the mask
    assert {p for p in FILE_MARKED if p in fields and tree.file_kind(fields[p])} == {p for p in FILE_MARKED if p in fields}
    assert fields["Network"].subcategory == "Digital river network flow direction"
    assert tree.file_kind(fields["Network"]) == "raster" and tree.file_kind(fields["Irrigation.CropParFile"]) == "table"
    assert fields["Runoff_mask.maskFile"].pair == "Runoff_mask.attFile"
    assert fields["Runoff_mask.attFile"].pair == "Runoff_mask.maskFile"
    assert tree.file_kind(fields["MT_Precip.Primary"]) is None
    # the data fields' labels do not include the file labels
    data = {l for n in fields.values() if n.subcategory and not tree.file_kind(n) for l in categories.matching(n.subcategory)}
    files = {l for n in fields.values() if n.subcategory and tree.file_kind(n) for l in categories.matching(n.subcategory)}
    assert not (data & files)
    # a Glaciers field keeps its switch-on fit and carries the mark besides
    assert fields["Glaciers.glMelt"].fit == "unit" and fields["Glaciers.glMelt"].subcategory == "Glacier runoff"
    assert fields["Impervious"].fit == "unit" and fields["Impervious"].subcategory == "Impervious surfaces"


def test_every_mark_of_the_tree_is_a_label_of_the_category_list():
    marks = {label for _, label in tree._marks(tree._doc()["tree"])}
    assert marks and marks <= categories.labels()


def test_the_gateways_copy_of_the_category_list_is_the_specs():
    spec = SCHEMAS / "model-input-spec" / "categories" / "1.0.0.json"
    assert categories.CATEGORIES_FILE.read_bytes() == spec.read_bytes()


def test_a_label_with_labels_under_it_stands_for_all_of_them():
    assert categories.matching("Humidity") == {"Humidity", "Relative humidity", "Specific humidity", "Dewpoint temperature"}
    assert categories.matching("Precipitation") == {"Precipitation"}
    assert categories.matching("Wind speed") >= {"U-direction wind speed", "V-direction wind speed"}
    assert categories.matching("No such label") == frozenset()


def tree_file_with(tmp_path, label: str, **node):
    doc = copy.deepcopy(yaml.safe_load(tree.TREE_FILE.read_text(encoding="utf-8")))
    target = next(raw for raw, _ in tree._marks(doc["tree"]) if raw.get("wbm") == "MT_Precip.Primary")
    target["subcategory"] = label
    target.update(node)
    path = tmp_path / "tree.yaml"
    path.write_text(yaml.safe_dump(doc), encoding="utf-8")
    return path


def test_the_loader_refuses_a_label_the_category_list_does_not_have(tmp_path):
    with pytest.raises(ValueError, match="not a label of"):
        tree.load_doc(tree_file_with(tmp_path, "Rainfall"))
    assert tree.load_doc(tree_file_with(tmp_path, "Precipitation"))["tree"]  # the same file with a real label


def test_the_loader_refuses_a_mark_on_a_node_that_takes_neither_a_data_init_nor_a_file(tmp_path):
    with pytest.raises(ValueError, match="neither a data .init nor a file"):
        tree.load_doc(tree_file_with(tmp_path, "Precipitation", accepts=["number"]))


def test_the_loader_accepts_a_mark_on_a_file_field_and_refuses_a_pair_on_any_other(tmp_path):
    assert tree.load_doc(tree_file_with(tmp_path, "Digital river network flow direction", accepts=["raster"]))["tree"]
    assert tree.load_doc(tree_file_with(tmp_path, "Crop parameter file", type="file", accepts=["file"]))["tree"]
    with pytest.raises(ValueError, match="not a file field"):
        tree.load_doc(tree_file_with(tmp_path, "Precipitation", pair="Runoff_mask.attFile"))


# ---- the candidates ---------------------------------------------------------------------------


def test_v2_precipitation_is_offered_both_precipitation_descriptors_and_no_air_temperature(api, snapshots, catalogue):
    field = served(api, snapshots, "v2")["MT_Precip.Primary"]
    assert field["editable"] is True
    found = field["candidates"]
    assert [c["value"] for c in found] == [PRECIP_2000, PRECIP_1980]
    assert [c["current"] for c in found] == [True, False]
    assert all(c["linked"] is True and c["disabled"] is None and c["repair"] is None for c in found)
    assert not any("t2m" in c["value"] for c in found)
    first = found[0]
    assert first["model_input"] == {"id": CLIMATE, "name": "WBM Ancillary Data: Climate", "category": "Climate"}
    assert first["subcategory"] == "Precipitation" and first["code"] == "merra2_prectotcorr_d"
    assert first["time_series"] == "daily" and first["unit"] == "mm/day"
    assert first["temporal_coverage"] == {"start": "2000-01-01", "end": "2015-12-31"}
    assert found[1]["temporal_coverage"] == {"start": "1980-01-01", "end": "2018-12-31"}
    # a dataset has no box of its own: it is placed by the extent its model input declares
    assert first["spatial_coverage"] == {"north": 85.0, "south": -60.0, "east": 180.0, "west": -180.0}
    assert set(first) == {
        "value", "name", "code", "time_series", "unit", "disabled", "repair",
        "model_input", "subcategory", "temporal_coverage", "spatial_coverage", "current", "linked",
    }


def test_the_mean_air_temperature_field_is_offered_the_temperature_and_no_precipitation(api, snapshots, catalogue):
    found = served(api, snapshots, "v2")["MT_airT.Primary"]["candidates"]
    assert [c["value"] for c in found] == ["/wbm/data/climate/airTemp/merra2_t2m_d.init", TEMPERATURE]
    assert [c["current"] for c in found] == [True, False]


def test_wyomings_available_water_capacity_is_offered_the_three_datasets_of_the_soil_input(api, snapshots, catalogue):
    field = served(api, snapshots, "wyoming")["soilAWCapacity"]
    found = field["candidates"]
    assert [c["value"] for c in found] == [AWC_30MIN, AWC_5MIN, AWC_5MIN_MER]
    assert [c["current"] for c in found] == [False, True, False]
    assert {c["model_input"]["id"] for c in found} == {SOIL} and {c["model_input"]["category"] for c in found} == {"Soil"}
    assert all(c["subcategory"] == "Soil available water capacity" and c["disabled"] is None for c in found)
    assert [c["unit"] for c in found] == ["mm/m", "mm/m", "mm/m"]


def test_root_depth_is_offered_both_descriptors_and_a_copy_repairs_the_one_23_9_0_refuses(api, snapshots, catalogue):
    found = served(api, snapshots, "v2")["rootingDepth"]["candidates"]
    by_value = {c["value"]: c for c in found}
    assert set(by_value) == {ROOT_PLAIN, ROOT_RENAMED} and by_value[ROOT_PLAIN]["current"] is True
    assert by_value[ROOT_PLAIN]["repair"] is None
    assert "Code_Name (root_depth) differs from its file name" in by_value[ROOT_RENAMED]["repair"]
    assert by_value[ROOT_RENAMED]["disabled"] is None
    # Wyoming runs 22.1.1: nothing to repair
    assert {c["repair"] for c in served(api, snapshots, "wyoming")["rootingDepth"]["candidates"]} == {None}


def test_a_dataset_of_an_input_the_snapshot_does_not_link_is_offered_with_linked_false(bucket):
    def without_soil(doc):
        doc["uses"]["modelInputs"] = [m for m in doc["uses"]["modelInputs"] if m["id"] != SOIL]

    _, _, loaded = loaded_with_catalogue("v2", without_soil)
    found = tree.field_choices(loaded.resolved.fields["rootingDepth"], loaded.values, loaded.choices)
    assert {c.path for c in found} == {ROOT_PLAIN, ROOT_RENAMED}
    assert {c.linked for c in found} == {False} and {c.input_id for c in found} == {SOIL}
    # the unit is that of the dataset the field reads now, found in the catalogue's input
    assert {c.unit for c in found} == {"mm"}
    rendered = tree._choices_json(loaded.resolved.fields["rootingDepth"], loaded.values, loaded.choices, loaded.resolved)
    assert [c["linked"] for c in rendered] == [False, False] and rendered[0]["model_input"]["id"] == SOIL
    # nothing of the linked inputs is lost: Climate is linked and offered for the precipitation as before
    precip = tree.field_choices(loaded.resolved.fields["MT_Precip.Primary"], loaded.values, loaded.choices)
    assert [c.path for c in precip] == [PRECIP_2000, PRECIP_1980] and all(c.linked for c in precip)


def test_a_linked_input_the_catalogue_does_not_hold_is_still_offered(bucket):
    snapshot_id, doc, loaded = snapshot_of("v2")
    loaded = run(model_parameters.with_choices(doc, snapshot_id, loaded, ()))
    found = tree.field_choices(loaded.resolved.fields["MT_Precip.Primary"], loaded.values, loaded.choices)
    assert [c.path for c in found] == [PRECIP_2000, PRECIP_1980]
    assert found[0].input_name == "WBM Ancillary Data: Climate"  # from the input's own metadata.json


def test_a_dataset_whose_data_is_missing_is_disabled_with_the_file_named(bucket):
    # a climatology needs the files of its first date: take away the Soil input's data
    for key in [k for k in bucket.objects if k.startswith(f"model-inputs/{SOIL}/") and k.endswith(".nc")]:
        del bucket.objects[key]
    _, _, loaded = loaded_with_catalogue("wyoming")
    rendered = tree._choices_json(loaded.resolved.fields["soilAWCapacity"], loaded.values, loaded.choices, loaded.resolved)
    assert [c["value"] for c in rendered] == [AWC_30MIN, AWC_5MIN, AWC_5MIN_MER]
    assert all(c["disabled"].startswith("Its data file is not in the snapshot's model inputs:") for c in rendered)
    assert "Harmonized-SoilMap_AWC-mm_5min.nc" in rendered[1]["disabled"]


def test_a_catalogue_input_that_cannot_be_read_is_left_out_and_is_no_failure(bucket):
    def without_soil(doc):
        doc["uses"]["modelInputs"] = [m for m in doc["uses"]["modelInputs"] if m["id"] != SOIL]

    for key in [k for k in bucket.objects if k.startswith(f"model-inputs/{SOIL}/") and k.endswith(".init")]:
        del bucket.objects[key]  # the Soil input's descriptors are gone from the bucket
    _, _, loaded = loaded_with_catalogue("v2", without_soil)
    assert loaded.choices is not None
    found = tree.field_choices(loaded.resolved.fields["rootingDepth"], loaded.values, loaded.choices)
    assert found and all(c.reason and c.reason.startswith("Its init file is not in its model input") for c in found)


def test_the_catalogue_is_read_once_per_loaded_and_only_when_asked_for(bucket):
    snapshot_id, doc, loaded = snapshot_of("v2")
    plain = run(model_parameters.with_choices(doc, snapshot_id, loaded))
    assert plain.choices.catalogue == () and plain.catalogue_read is False
    assert run(model_parameters.with_choices(doc, snapshot_id, plain)) is plain
    fuller = run(model_parameters.with_choices(doc, snapshot_id, plain, catalogue_of()))
    assert fuller.catalogue_read is True and fuller is not plain
    assert run(model_parameters.with_choices(doc, snapshot_id, fuller, catalogue_of())) is fuller
    # the v2 snapshot links Climate, Soil and the network: of the others only Glaciers and Crops hold datasets of a
    # subcategory the tree marks (the glacier ones; the crop area, irrigation efficiency, ... ones), read as catalogue datasets
    assert {c.input_id for c in fuller.choices.catalogue} == {GLACIERS, CROPS}
    assert all(not c.linked for c in fuller.choices.catalogue)


@pytest.fixture
def v2_links_crops(monkeypatch):
    monkeypatch.setitem(s3_fake.EXTRA_LINKS, "wbm_storage_v2.0.0.json", ("fbf1305f",))


#: What a candidate of a module being switched on carries: the dataset, why it cannot be used, and where it comes
#: from (the input, and whether the snapshot links it: a choice from an unlinked one adds its input, ADR 0046).
SWITCH_ON_KEYS = {
    "value", "name", "code", "time_series", "unit", "disabled", "repair",
    "model_input", "subcategory", "temporal_coverage", "spatial_coverage", "current", "linked",
}


def test_a_module_the_snapshot_has_off_is_offered_the_switch_on_candidates_only(
    v2_links_crops, api, snapshots, catalogue
):
    module = served(api, snapshots, "v2")["Impervious"]
    assert module["state"] == "off" and module["switch_on"] is True
    assert module["candidates"] and set(module["candidates"][0]) == SWITCH_ON_KEYS


# ---- saving a choice --------------------------------------------------------------------------


def check(loaded, custom, forks_=None, variables=()):
    return validate.validate(custom, loaded.resolved, loaded.values, variables, loaded.choices, forks_)


def test_a_linked_candidate_is_accepted_for_the_field(bucket):
    _, _, v2 = loaded_with_catalogue("v2")
    assert check(v2, {"MT_Precip.Primary": PRECIP_1980}) == {}
    _, _, wyoming = loaded_with_catalogue("wyoming")
    assert check(wyoming, {"soilAWCapacity": AWC_5MIN_MER}) == {}
    assert check(wyoming, {"soilAWCapacity": AWC_30MIN, "rootingDepth": ROOT_PLAIN}) == {}


def test_a_candidate_whose_init_lacks_keys_wbm_requires_is_disabled_and_a_save_refuses_it(bucket):
    # a descriptor written only for the catalogue: no Time_Series, Start_Date, End_Date, Var_Name, Bands, Projection
    bucket.put(
        f"model-inputs/{SOIL}/data_init/soil/harmonized_AWC_30min.init",
        (
            "{\nCode_Name\t=> 'harmonized_AWC_30min',\nName\t=> 'Harmonized AWC, 30 arc-minute',\n"
            "File_Path\t=> '/wbm/data/soil/Harmonized-SoilMap_AWC-mm_30min.nc',\n"
            "category\t=> 'Soil',\nsubcategory\t=> 'Soil available water capacity',\ncitation\t=> 'x'\n}\n"
        ).encode(),
    )
    model_input.reset()  # what was read of the bucket is kept for the life of the process
    tree_browse.reset()
    _, _, wyoming = loaded_with_catalogue("wyoming")
    rendered = tree._choices_json(wyoming.resolved.fields["soilAWCapacity"], wyoming.values, wyoming.choices, wyoming.resolved)
    stub = next(c for c in rendered if c["value"] == AWC_30MIN)
    for key in ("Time_Series", "Start_Date", "End_Date", "Var_Name", "Bands", "Projection"):
        assert key in stub["disabled"]
    assert "Code_Name" not in stub["disabled"] and "File_Path" not in stub["disabled"]  # these it has
    assert stub["repair"] is None
    # the other two datasets of the input are still usable
    assert [c["disabled"] for c in rendered if c["value"] != AWC_30MIN] == [None, None]
    message = check(wyoming, {"soilAWCapacity": AWC_30MIN})["soilAWCapacity"]
    assert message.endswith(stub["disabled"]) and "cannot be used here" in message
    # not even as a copy: there is nothing a copy of it repairs
    copy_ = DatasetFork(path="soilAWCapacity", original=AWC_30MIN, set={})
    assert "soilAWCapacity" in check(wyoming, {"soilAWCapacity": AWC_30MIN}, [copy_])
    assert check(wyoming, {"soilAWCapacity": AWC_5MIN_MER}) == {}


def test_a_value_that_is_not_one_of_the_fields_candidates_is_refused_at_the_field(bucket):
    _, _, v2 = loaded_with_catalogue("v2")
    for value in ("/wbm/data_init/x.init", "/wbm/data/anything.init", TEMPERATURE, "no", AWC_5MIN):
        message = check(v2, {"MT_Precip.Primary": value})["MT_Precip.Primary"]
        assert message == "This is not a dataset this field is offered (Precipitation).", value
    assert check(v2, {"MT_Precip.Primary": ""}) == {"MT_Precip.Primary": "WBM needs this key: it cannot be removed."}


def test_a_candidate_of_an_input_the_list_lacks_passes_the_field_check_and_the_save_adds_the_input(bucket):
    def without_soil(doc):
        doc["uses"]["modelInputs"] = [m for m in doc["uses"]["modelInputs"] if m["id"] != SOIL]

    _, _, loaded = loaded_with_catalogue("v2", without_soil)
    # only the repair of 23.9.0 is said of it now, not that its input is not linked
    (message,) = check(loaded, {"rootingDepth": ROOT_RENAMED}).values()
    assert "can only be used as a copy" in message and "does not link" not in message
    copy_ = DatasetFork(path="rootingDepth", original=ROOT_RENAMED, set={})
    assert check(loaded, {"rootingDepth": ROOT_RENAMED}, [copy_]) == {}
    assert check(loaded, {"rootingDepth": ROOT_PLAIN}) == {}


def test_a_disabled_candidate_is_refused_with_its_reason_and_a_repair_needs_its_copy(bucket):
    _, _, v2 = loaded_with_catalogue("v2")
    message = check(v2, {"rootingDepth": ROOT_RENAMED})["rootingDepth"]
    assert "can only be used as a copy" in message and "Code_Name (root_depth) differs" in message
    copy_ = DatasetFork(path="rootingDepth", original=ROOT_RENAMED, set={})
    assert check(v2, {"rootingDepth": ROOT_RENAMED}, [copy_]) == {}
    for key in [k for k in bucket.objects if k.startswith(f"model-inputs/{SOIL}/") and k.endswith(".nc")]:
        del bucket.objects[key]
    model_input.reset()  # what was read of the bucket is kept for the life of the process
    tree_browse.reset()
    _, _, bare = loaded_with_catalogue("v2")
    message = check(bare, {"rootingDepth": ROOT_PLAIN})["rootingDepth"]
    assert message.endswith(
        " cannot be used here. Its data file is not in the snapshot's model inputs: "
        "/wbm/data/soil/Global_Terrain_RootDepthWBM_LTXXXX_30min.nc."
    )


def test_a_constant_is_still_a_constant_for_a_field_that_takes_one_and_a_save_keeps_the_other_checks(bucket):
    _, _, v2 = loaded_with_catalogue("v2")
    assert check(v2, {"rootingDepth": "250"}) == {}
    assert "Must be" not in str(check(v2, {"rootingDepth": "250"}))
    assert check(v2, {"Network": PRECIP_1980})["Network"] == (
        "This is not a file this field is offered (Digital river network flow direction)."
    )
    _, _, wyoming = loaded_with_catalogue("wyoming")
    switched_off = check(wyoming, {"Glaciers": "", "Glaciers.glArea": "/wbm/data_init/glaciers/global_rgi6_glaciers_area_1km.init"})
    assert switched_off["Glaciers.glArea"] == "Its module is being switched off."


def test_without_the_model_inputs_a_choice_cannot_be_checked(bucket):
    _, _, v2 = snapshot_of("v2")
    (message,) = validate.validate({"MT_Precip.Primary": PRECIP_1980}, v2.resolved, v2.values).values()
    assert "could not be read right now" in message


def test_needs_choices_for_a_marked_field_of_a_module_that_is_on(bucket):
    _, _, v2 = snapshot_of("v2")
    needs = lambda custom: tree.needs_choices(custom, v2.resolved, v2.values)  # noqa: E731
    assert needs({"MT_Precip.Primary": PRECIP_1980}) and needs({"rootingDepth": ROOT_PLAIN})
    assert not needs({"MT_Precip.Scale": "1.1"}) and needs({"Network": "x"})  # a file field is marked too (ADR 0047)


def patch(client, db, custom, **parameters):
    stored = db.jobs.docs["job-1"]["parameters"]
    return client.patch(JOB, headers=HEADERS, json={"parameters": {**stored, **parameters, "custom_params": custom}})


def test_a_draft_saves_a_linked_candidate_and_refuses_a_value_that_is_no_candidate_at_the_field(client, db, snapshots, catalogue):
    make_draft(db, snapshots, "v2")
    response = patch(client, db, {"MT_Precip.Primary": PRECIP_1980})
    assert response.status_code == 200, response.text
    assert response.json()["parameters"]["custom_params"] == {"MT_Precip.Primary": PRECIP_1980}
    # the same value as the snapshot's own is not a change
    assert patch(client, db, {"MT_Precip.Primary": PRECIP_2000}).json()["parameters"]["custom_params"] == {}
    response = patch(client, db, {"MT_Precip.Primary": "/wbm/data/climate/x.init"})
    assert response.status_code == 422
    assert list(response.json()["detail"]["errors"]) == ["MT_Precip.Primary"]


# ---- a fork of a chosen dataset ---------------------------------------------------------------


def test_a_fork_of_a_chosen_dataset_takes_the_chosen_dataset_as_its_original(bucket):
    _, _, v2 = loaded_with_catalogue("v2")
    custom = {"MT_Precip.Primary": PRECIP_1980}
    fork = DatasetFork(path="MT_Precip.Primary", original=PRECIP_1980, set={"Var_Scale": "1.1"})
    assert forks.validate([fork], custom, v2.resolved, v2.values) == {}
    assert check(v2, custom, [fork]) == {}
    # the field's own value in the init is no longer what it reads once a dataset is chosen for it
    stale = DatasetFork(path="MT_Precip.Primary", original=PRECIP_2000, set={"Var_Scale": "1.1"})
    assert forks.validate([stale], custom, v2.resolved, v2.values) == {
        "MT_Precip.Primary": f"The original must be the dataset this field reads: {PRECIP_1980}."
    }
    # without a choice it is the init's value, as before
    assert forks.validate([stale], {}, v2.resolved, v2.values) == {}


# ---- the checks before a submit judge the chosen dataset --------------------------------------


def checks_of(name, custom, **over):
    snapshot_id, doc, loaded = snapshot_of(name)
    parameters = defaults(doc, custom_params=custom, **over)
    return run(cross_rules.check(snapshot_id, doc, loaded, parameters, catalogue_of()))


def failed(checks):
    return {f.rule: f for f in checks.findings}


def test_wyoming_with_another_root_depth_or_water_capacity_passes_the_checks(bucket):
    assert checks_of("wyoming", {}).errors == []
    assert checks_of("wyoming", {"rootingDepth": ROOT_PLAIN}).errors == []
    assert checks_of("wyoming", {"soilAWCapacity": AWC_5MIN_MER}).errors == []
    both = checks_of("wyoming", {"soilAWCapacity": AWC_30MIN, "rootingDepth": ROOT_PLAIN})
    assert both.errors == [] and both.files_checked is True


def test_v2_precipitation_on_the_1980_descriptor_covers_a_run_to_2016_and_the_default_descriptor_does_not(bucket):
    end = {"temporal_range_end": "2016-12-31"}
    default = checks_of("v2", {}, **end)
    assert {e.rule for e in default.errors} == {"dataset_file_coverage", "run_period_outside_forcing"}
    (error,) = [e for e in default.errors if e.rule == "dataset_file_coverage"]
    assert "MT_Precip.Primary" in error.paths and "merra2_prectotcorr_d" in error.message and "2016" in error.message
    # the air temperature reads a 2000-2015 descriptor too, so a run to 2016 needs both changed
    assert {p for e in default.errors for p in e.paths} >= {"MT_Precip.Primary"}
    only_precip = checks_of("v2", {"MT_Precip.Primary": PRECIP_1980}, **end)
    (still,) = [e for e in only_precip.errors if e.rule == "dataset_file_coverage"]
    assert "MT_airT.Primary" in still.paths and "MT_Precip.Primary" not in still.paths
    chosen = checks_of("v2", {"MT_Precip.Primary": PRECIP_1980, "MT_airT.Primary": TEMPERATURE}, **end)
    assert chosen.errors == [] and chosen.files_checked is True


def test_the_run_the_rules_judge_reads_the_chosen_dataset(bucket):
    snapshot_id, doc, loaded = loaded_with_catalogue("v2")
    parameters = defaults(doc, custom_params={"MT_Precip.Primary": PRECIP_1980})
    run_ = cross_rules.effective_run(doc, loaded, parameters)
    assert run_.values["MT_Precip"]["Primary"] == PRECIP_1980 and "MT_Precip.Primary" in run_.changed
    # a value the save would refuse is not applied
    bad = defaults(doc, custom_params={"MT_Precip.Primary": "/wbm/data_init/x.init"})
    assert cross_rules.effective_run(doc, loaded, bad).values["MT_Precip"]["Primary"] == PRECIP_2000


def test_the_checks_route_judges_a_chosen_dataset_with_the_catalogue(api, db, snapshots, catalogue):
    body = ask(
        api, db, snapshots, "v2",
        custom_params={"MT_Precip.Primary": PRECIP_1980, "MT_airT.Primary": TEMPERATURE}, temporal_range_end="2016-12-31",
    ).json()
    body.pop("storage")  # the caller's run storage (ADR 0058), checked in test_run_storage
    assert body == {"errors": [], "warnings": [], "files_checked": True, "compute": None}
    body = ask(api, db, snapshots, "v2", temporal_range_end="2016-12-31").json()
    assert [e["rule"] for e in body["errors"]] == ["dataset_file_coverage", "run_period_outside_forcing"]
    assert body["errors"][1]["paths"] == ["MT_Code_Name.Run_End"]


# ---- a field that holds the data file itself ----------------------------------------------------

AWC_NC = "/wbm/data/soil/Harmonized-SoilMap_AWC-mm_30min.nc"


def _current_of(wyoming, value):
    node = wyoming.resolved.fields["soilAWCapacity"]
    values = {**wyoming.values, "soilAWCapacity": value}
    rendered = tree._choices_json(node, values, wyoming.choices, wyoming.resolved)
    return [c["value"] for c in rendered if c["current"]]


def test_a_field_holding_the_data_file_marks_the_descriptor_that_names_it_current(bucket):
    _, _, wyoming = loaded_with_catalogue("wyoming")
    # the descriptor's file, read from the init
    by_value = {c.path: c for c in tree.field_choices(wyoming.resolved.fields["soilAWCapacity"], wyoming.values, wyoming.choices)}
    assert by_value[AWC_30MIN].file == AWC_NC
    for value in (f"NETCDF:{AWC_NC}:layer", AWC_NC, AWC_30MIN):
        assert _current_of(wyoming, value) == [AWC_30MIN], value
    assert _current_of(wyoming, "NETCDF:/wbm/data/soil/other.nc:layer") == []
    assert _current_of(wyoming, "") == []


def test_file_references_and_matching_rules():
    from app.wbm_init.choices import Candidate, file_ref, reads_file

    assert file_ref(f"NETCDF:{AWC_NC}:layer") == (AWC_NC, "layer")
    assert file_ref(AWC_NC) == (AWC_NC, "")
    assert file_ref(AWC_30MIN) == ("", "")

    def cand(file, var=""):
        return Candidate("/x.init", "", "", "", "", file=file, var=var)

    assert reads_file(cand(AWC_NC, "layer"), f"NETCDF:{AWC_NC}:layer")
    assert not reads_file(cand(AWC_NC, "other"), f"NETCDF:{AWC_NC}:layer")  # both name a variable: they disagree
    assert reads_file(cand(AWC_NC), f"NETCDF:{AWC_NC}:layer")  # the descriptor names none
    assert not reads_file(cand("/wbm/data/p/{year}.nc"), "/wbm/data/p/2000.nc")  # a date pattern is no one file
