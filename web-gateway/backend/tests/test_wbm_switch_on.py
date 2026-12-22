"""Switching a module on (mission 2026-10-23-module-switch-on): which modules the wizard offers on
a snapshot and the datasets it offers for them, the validation of a save that switches one on, the
changes file of a draft that did, and the checks before a submit seeing its datasets.

The snapshots are the v2 tutorial (23.9.0, Glaciers off; linked to every model input here, see `v2_links_every_input`) and the Wyoming and
Global snapshots (22.1.1, Glaciers on); the model inputs are the recorded ones (`tests/s3_fake.py`).
"""

from __future__ import annotations

import asyncio
import copy
import dataclasses
import json

import pytest

from app.models.job import DatasetFork, JobParameters
from app.services import job_script, model_parameters
from app.wbm_init import choices as ch
from app.wbm_init import cross_rules, model_input, tree, validate

from route_helpers import changes_in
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
import s3_fake
from s3_fake import MODEL_INPUTS
from test_wbm_cross_rules import snapshot_of
from test_wbm_dataset_choices import SWITCH_ON_KEYS

MELT = "/wbm/data_init/glaciers/glacier_RDI40_6min_ERA-Interim_hindcast_Discharge_m.init"
VOLUME = "/wbm/data_init/glaciers/glacier_RDI40_6min_ERA-Interim_hindcast_Volume_y.init"
AREA = "/wbm/data_init/glaciers/global_rgi6_glaciers_area_1km.init"
#: the Glaciers file whose Code_Name is `global_rgi6_glaciers_area_1km`, not its own name
AREA_RENAMED = "/wbm/data_init/glaciers/glacier_RDI6_6min_ERA-Interim_hindcast_Area_yc.init"
ROOTING = "/wbm/data_init/soil/Effective_Rooting_Depth_mod.init"  # Code_Name root_depth
GLACIERS_ON = {"Glaciers.glMelt": MELT, "Glaciers.glArea": AREA}
#: the crop parameter table of the Crops input's descriptor, and what Irrigation needs besides it (a crop area, which takes a number)
CROP_TABLE = "/wbm/data_init/crops/MIRCA2000_average_landCoverParameters.csv"
IRRIGATION_ON = {"Irrigation.CropAreaFrac": "0.5", "Irrigation.CropParFile": CROP_TABLE}


def run(coro):
    return asyncio.run(coro)


GLACIER_1980 = ("glaciers/glacier_RDI40_6min_1980_m.nc", "glaciers/glacier_RDI40_6min_1980_y.nc")
#: The data files of the two repaired datasets `mirca_cropAreaFraction.init` and `irrEfficiency.init`
#: (docs/reference/wbm-init.md section 2), published in the Crops input.
CROP_FILES = ("crops/mirca_cropAreaFraction.nc", "irrigation/Global_Crops_IrrEfficiencyGlobalExtent_30min.nc")
GLACIERS_INPUT = MODEL_INPUTS["5ec96e37"]
CROPS_INPUT = MODEL_INPUTS["fbf1305f"]
EVERY_INPUT = ("5ec96e37", "fbf1305f", "27b7c8e7")  # Glaciers, Crops, Hydroinfrastructure


@pytest.fixture(autouse=True)
def v2_links_every_input(monkeypatch):
    """The v2 tutorial links only Climate, Soil and Digital river network, so it can offer no
    glacier, crop or irrigation dataset. These tests exercise switching those on for 23.9.0 (as the
    one combined input they were written on allowed), so the v2 snapshot is given the Glaciers, Crops
    and Hydroinfrastructure inputs too, as published: the other inputs are unchanged.
    The Glaciers input holds the 1980 glacier files (the first file WBM opens, tests/test_wbm_cross_rules.py)
    and the Crops one the data of the two repaired datasets, so a draft that switches Glaciers on passes the
    checks and the repaired datasets have data; the tests that say what those files are for remove them."""
    monkeypatch.setitem(s3_fake.EXTRA_LINKS, "wbm_storage_v2.0.0.json", EVERY_INPUT)


@pytest.fixture(autouse=True)
def crops_stand_in_for_fraction_fields(monkeypatch):
    """The fraction datasets of the test inputs (the two repaired ones among them) are all these tests have to try the
    repair, the disabled reasons and the copies on, so they stand in for the glacier area and impervious ones: those
    fields are offered them whatever their category mark. (Which dataset a mark is offered is tests/test_wbm_optional_subcategory.py's.)"""
    real = tree.fits

    def fits(node, candidate):
        return real(node, candidate) or (node.subcategory in ("Impervious surfaces", "Glacier area") and candidate.unit == "fraction")

    monkeypatch.setattr(tree, "fits", fits)


@pytest.fixture(autouse=True)
def non_ascii_mirca(bucket):
    """`mirca_cropAreaFraction.init` as it was first published, with a non-ASCII byte in its citation
    (the published one has since been made ASCII), so that the repair of a non-ASCII byte by a copy
    (ADR 0039) is still met on a real descriptor."""
    key = f"model-inputs/{CROPS_INPUT}/data_init/crops/mirca_cropAreaFraction.init"
    text = bucket.objects[key].decode()
    old = text.replace("Siebert, S. and Doll, P.", "Siebert, S. & D\u00f6ll, P.").replace("2000 - Global", "2000 \u2013 Global")
    assert old != text
    bucket.put(key, old)


def loaded_with_choices(bucket, name: str) -> tuple[str, dict, model_parameters.Loaded]:
    snapshot_id, doc, loaded = snapshot_of(name)
    return snapshot_id, doc, run(model_parameters.with_choices(doc, snapshot_id, loaded))


def walk(nodes):
    for n in nodes:
        yield n
        yield from walk(n.get("children", []))


# ---- the model input's datasets ---------------------------------------------------------------


def test_the_v2_model_inputs_datasets_are_candidates_and_23_9_0_refuses_the_ones_it_cannot_read(bucket):
    _, _, loaded = loaded_with_choices(bucket, "v2")
    found = {c.path: c for c in loaded.choices.candidates}
    assert len(found) == 38  # the `datasets[]` of the six inputs the snapshot links here: 3 + 19 + 5 + 4 + 2 + 5
    melt = found[MELT]
    assert (melt.code, melt.time_series, melt.unit, melt.reason) == (
        "glacier_RDI40_6min_ERA-Interim_hindcast_Discharge_m", "monthly", "m3/sec", None,
    )
    assert found[VOLUME].unit == "m3" and found[VOLUME].reason is None
    assert found[AREA].unit == "fraction" and found[AREA].time_series == "yearly_clim" and found[AREA].reason is None
    # what WBM 23.9.0 dies on, a `Code_Name` that is not the file name or a non-ASCII byte, a copy repairs
    # (ADR 0039): the candidate is usable, as a copy, and says what the copy repairs
    assert found[ROOTING].reason is None
    assert "Code_Name (root_depth) differs from its file name" in found[ROOTING].repair
    mirca = found["/wbm/data_init/crops/mirca_cropAreaFraction.init"]
    assert mirca.reason is None and "not ASCII" in mirca.repair
    assert found[MELT].repair is None
    # the Glaciers input lists the area under its file name too, and WBM 23.9.0 refuses its Code_Name
    assert found[AREA_RENAMED].code == "global_rgi6_glaciers_area_1km"
    assert "Code_Name (global_rgi6_glaciers_area_1km) differs" in found[AREA_RENAMED].repair
    # an init that is in the tree but that no input lists is no candidate (put here: every published init is listed)
    unlisted = "/wbm/data_init/glaciers/unlisted.init"
    bucket.put(f"model-inputs/{GLACIERS_INPUT}/data_init/glaciers/unlisted.init", "{ Code_Name => 'unlisted' }")
    model_input.reset()
    _, _, again = loaded_with_choices(bucket, "v2")
    assert unlisted not in {c.path for c in again.choices.candidates}


def test_a_dataset_whose_data_file_is_not_in_the_model_input_is_disabled_with_the_file_named(bucket):
    """The Crops input holds the data of `mirca_cropAreaFraction` and `irrEfficiency`; the first model
    input they were published in held their descriptors and not their data (SLURM 21609705). Without
    them the two are disabled; the others the inputs list have their files."""
    for key in CROP_FILES:
        del bucket.objects[f"model-inputs/{CROPS_INPUT}/{key}"]
    # the recorded Climate input holds the days of 1980 to 2024: here only those of 2000 on, as the
    # input these tests were written on did, so that the first day of the 1980 datasets has no file
    bucket.drop_days_before(MODEL_INPUTS["7571ae79"], "2000-01-01")
    _, _, loaded = loaded_with_choices(bucket, "v2")
    found = {c.path: c for c in loaded.choices.candidates}
    irr = found["/wbm/data_init/irrigation/irrEfficiency.init"]
    assert irr.reason == (
        "Its data file is not in the snapshot's model inputs: "
        "/wbm/data/irrigation/Global_Crops_IrrEfficiencyGlobalExtent_30min.nc."
    )
    assert "Code_Name (fao_irrEfficiency)" in irr.repair  # still said: the copy would repair it, not bring the data
    mirca = found["/wbm/data_init/crops/mirca_cropAreaFraction.init"]
    assert mirca.reason == "Its data file is not in the snapshot's model inputs: /wbm/data/crops/mirca_cropAreaFraction.nc."
    # a static dataset, a monthly one and a dataset that is only repaired keep their files
    assert found[AREA].reason is None and found[MELT].reason is None and found[ROOTING].reason is None
    # the datasets that have no dates and no file: the two above only. The CDF climatologies (in
    # `crops/CDF_av/` now) and the soil's `harmonized_AWC_5min` had no data file in the combined input
    # these tests were first written on; the Crops and Soil inputs hold theirs.
    # (the recorded catalogue-only stubs, which lack keys WBM requires, are disabled for that instead)
    assert sorted(p.rsplit("/", 1)[1] for p, c in found.items() if c.reason and not c.reason.startswith("Its init lacks")) == [
        "irrEfficiency.init", "mirca_cropAreaFraction.init",
    ]
    # a dated dataset is not disabled for the file of its own first date: a run reads the files of its own dates
    assert found["/wbm/data_init/climate/merra2_prectotcorr_d.init"].reason is None
    assert found["/wbm/data_init/climate/merra2_prectotcorr_d.init"].first_missing == (
        "/wbm/data/climate/precip/1980/MERRA2.PRECTOTCORR.1980-01-01.nc",
    )


def test_a_dated_datasets_first_file_stops_only_a_field_that_wbm_opens_it_for(bucket):
    """The glacier melt starts in January 1980 (a monthly file named for 1980) and the model input
    holds 2000-2009: WBM opens the first file to read the grid, so a glacier field refuses it; a run
    reads the files of its own dates, so a field that does not open the first file does not."""
    for key in GLACIER_1980:
        del bucket.objects[f"model-inputs/{GLACIERS_INPUT}/{key}"]
    _, _, loaded = loaded_with_choices(bucket, "v2")
    melt = loaded.choices.get(MELT)
    assert melt.reason is None and melt.first_missing == ("/wbm/data/glaciers/glacier_RDI40_6min_1980_m.nc",)
    assert loaded.choices.get(VOLUME).first_missing == ("/wbm/data/glaciers/glacier_RDI40_6min_1980_y.nc",)
    assert loaded.choices.get(AREA).first_missing == ()  # a climatology: its one file is there
    field = loaded.resolved.fields["Glaciers.glMelt"]
    assert field.reads_first_file is True
    assert tree.candidate_reason(melt, field) == (
        "WBM opens the first data file when it starts, to read the grid, and it is not in the snapshot's model inputs: "
        "/wbm/data/glaciers/glacier_RDI40_6min_1980_m.nc."
    )
    # the same dataset where the field does not open the first file
    assert ch.field_reason(melt, None) is None
    assert ch.field_reason(melt, None, True) is not None


def test_a_folder_of_data_that_cannot_be_listed_marks_only_its_datasets(bucket, monkeypatch):
    """The descriptors are read but one data folder cannot be listed: whether its file is there is not
    known, so the datasets of that folder are listed with a reason (never offered as if their data were there),
    and every other dataset is still offered."""
    snapshot_id, doc, _ = snapshot_of("v2")
    real = model_input.list_names

    async def down(location):
        if location.path.startswith("irrigation/"):
            raise model_input.Unavailable("down")
        return await real(location)

    monkeypatch.setattr(model_input, "list_names", down)
    choices = run(model_parameters.read_choices(doc, snapshot_id, "23.9.0"))
    assert choices is not None
    unread = [c for c in choices.candidates if c.reason and model_parameters.UNREADABLE_PHRASE in c.reason]
    assert unread and all("/irrigation/" in c.path for c in unread)
    assert any(c.reason is None for c in choices.candidates)


def test_wbm_22_1_1_reads_what_23_9_0_refuses(bucket):
    _, _, loaded = loaded_with_choices(bucket, "wyoming")
    assert loaded.code_version == "22.1.1"
    assert next(c for c in loaded.choices.candidates if c.path == ROOTING).reason is None  # Code_Name root_depth
    # what is refused is refused for lacking keys WBM requires (catalogue-only stubs), not for a Code_Name
    refused = [c for c in loaded.choices.candidates if c.reason]
    assert refused and all(c.reason.startswith("Its init lacks Time_Series") for c in refused)


def test_a_datasets_entry_whose_init_is_not_in_the_model_input_is_listed_with_the_reason(bucket):
    snapshot_id, doc, loaded = snapshot_of("v2")
    metadata_key = f"model-inputs/{doc['uses']['modelInputs'][0]['id']}/metadata.json"
    metadata = json.loads(bucket.objects[metadata_key])
    metadata["datasets"].append(
        {"code": "gone", "init": "data_init/glaciers/gone.init", "name": "Gone", "unit": "m"}
    )
    bucket.put(metadata_key, json.dumps(metadata))
    found = run(model_parameters.read_choices(doc, snapshot_id, "23.9.0"))
    gone = found.get("/wbm/data_init/glaciers/gone.init")
    assert gone.reason == "Its init file is not in the snapshot's model inputs." and gone.name == "Gone"


def test_a_model_input_that_cannot_be_read_gives_none_and_a_snapshot_with_none_gives_no_datasets(bucket):
    snapshot_id, doc, loaded = snapshot_of("v2")
    bucket.fail = OSError("down")
    assert run(model_parameters.read_choices(doc, snapshot_id, "23.9.0")) is None
    bucket.fail = None
    del doc["uses"]["modelInputs"]
    assert run(model_parameters.read_choices(doc, snapshot_id, "23.9.0")) == ch.Choices()


def test_the_choices_are_read_once_per_loaded(bucket):
    snapshot_id, doc, loaded = snapshot_of("v2")
    again = run(model_parameters.with_choices(doc, snapshot_id, run(model_parameters.with_choices(doc, snapshot_id, loaded))))
    calls = len(bucket.calls)
    assert run(model_parameters.with_choices(doc, snapshot_id, again)) is again
    assert len(bucket.calls) == calls


# ---- which modules are offered ----------------------------------------------------------------


def decisions(bucket, name: str) -> dict[str, tree.SwitchOn]:
    _, _, loaded = loaded_with_choices(bucket, name)
    return tree.switch_on_decisions(loaded.resolved, loaded.values, loaded.choices)


def test_glaciers_can_be_switched_on_on_the_v2_snapshot(bucket):
    found = decisions(bucket, "v2")["Glaciers"]
    assert found == tree.SwitchOn(True, None)


@pytest.mark.parametrize("name", ["wyoming", "global"])
def test_a_module_that_is_on_is_not_offered(bucket, name):
    assert "Glaciers" not in decisions(bucket, name)


@pytest.mark.parametrize("name", ["v2", "wyoming", "global"])
def test_a_module_that_requires_a_file_is_offered_on_no_snapshot(bucket, name):
    found = decisions(bucket, name)
    for module in ("ConnectivityNetwork", "LandCover", "Springs", "snowBands", "Runoff_mask", "WaterDemand"):
        if module in found:
            assert found[module].offered is False, module
            assert found[module].reason, module
    # a module the tree does not let the wizard switch has no decision at all
    assert "USGS" not in found and "WaterRights" not in found


def test_a_module_whose_required_file_is_chosen_from_the_model_inputs_files_is_offered(bucket):
    """Irrigation requires a crop area (it takes a number) and a crop parameter file, a `type: file` the tree marks
    `subcategory: Crop parameter file` (ADR 0047): the Crops input has a descriptor of that label, so the module is
    offered, with that file. A module on the snapshot is not judged."""
    _, _, loaded = loaded_with_choices(bucket, "v2")
    assert tree.switch_on_decisions(loaded.resolved, loaded.values, loaded.choices)["Irrigation"] == tree.SwitchOn(True)
    node = loaded.resolved.fields["Irrigation.CropParFile"]
    usable = [c for c in tree.file_choices(node, loaded.choices) if tree.file_reason(node, c, loaded.choices, loaded.resolved) is None]
    assert [c.group.split("/")[-1] for c in usable] == ["MIRCA2000_average_landCoverParameters.init"]
    for name in ("wyoming", "global"):
        assert "Irrigation" not in decisions(bucket, name)


def test_a_required_file_with_no_usable_candidate_keeps_its_module_off_and_says_which(bucket):
    _, _, loaded = loaded_with_choices(bucket, "v2")
    none = dataclasses.replace(loaded.choices, files=())
    found = tree.switch_on_decisions(loaded.resolved, loaded.values, none)["Irrigation"]
    assert found == tree.SwitchOn(False, "The repository has no usable 'Crop parameter file' table yet.")
    # a candidate that has a reason is not usable
    blocked = dataclasses.replace(
        loaded.choices, files=tuple(dataclasses.replace(c, reason="Its file is not there.") for c in loaded.choices.files)
    )
    assert tree.switch_on_decisions(loaded.resolved, loaded.values, blocked)["Irrigation"].offered is False
    # without the model inputs read, nothing can be said
    assert tree.switch_on_decisions(loaded.resolved, loaded.values, None)["Irrigation"].reason == (
        "The snapshot's model inputs could not be read right now, so their datasets cannot be offered."
    )
    # a required column is chosen from the header of a table the model inputs describe: this snapshot links no Masks
    # input and the catalogue is not read, so there is no polygon set to offer
    reason = tree.switch_on_decisions(loaded.resolved, loaded.values, loaded.choices)["Runoff_mask"].reason
    assert "no usable 'Masks' raster" in reason and "no usable 'Masks' table" in reason
    assert "no table whose header could be read for ID column (Runoff_mask.colID)" in reason


def test_the_reason_says_what_cannot_be_given(bucket):
    found = decisions(bucket, "v2")
    # the repository decides: no 'sub-grid scale elevation distribution' dataset, no switch
    assert found["snowBands"].reason == "The repository has no 'Digital river network sub-grid scale elevation distribution' dataset yet."
    assert "Aquifer type (Aquifers.Type) has no default value in WBM" in found["Aquifers"].reason
    # a field is offered datasets only where the tree states what fits (`fit: unit`); where it does
    # not, the module says so, whatever units the model input has
    assert found["lapseDownscale"].reason == (
        "The repository has no 'Elevation of climate input data' dataset and no 'Digital river network elevation' dataset yet."
    )
    assert found["MT_LAI"].reason.startswith("It reads Canopy Interception of Precipitation (MT_LAI), which the repository's dataset categories have no label for yet")
    assert found["openWater"].reason.startswith("It reads Land-cover index data (openWater.MaskDataset), which the repository's dataset categories have no label for yet")


def test_without_the_model_input_a_module_that_needs_a_dataset_is_not_offered(bucket):
    _, _, loaded = snapshot_of("v2")
    found = tree.switch_on_decisions(loaded.resolved, loaded.values, None)
    assert found["Glaciers"] == tree.SwitchOn(False, "The snapshot's model inputs could not be read right now, so their datasets cannot be offered.")
    # a constant needs no model input, so a field that takes a number can still be given
    assert found["Impervious"].offered is True and found["DIN"].offered is True
    assert found["MT_LAI"].offered is False and found["openWater"].offered is False


def test_a_snapshot_with_a_model_input_that_has_no_datasets_is_not_offered_glaciers(bucket):
    _, _, loaded = snapshot_of("v2")
    found = tree.switch_on_decisions(loaded.resolved, loaded.values, ch.Choices())
    assert found["Glaciers"].offered is False and found["Glaciers"].reason == "The repository has no 'Glacier runoff' dataset and no 'Glacier area' dataset yet."


def test_a_required_scalar_needs_a_default_and_a_number_dataset_takes_a_constant():
    resolved = tree.resolve("23.9.0")
    needs = tree.module_requirements("23.9.0")
    assert needs["Aquifers"] == ("Aquifers.Type",) and resolved.fields["Aquifers.Type"].default is None
    # DIN's two datasets have no unit, so no dataset fits them, and each takes a number
    assert needs["DIN"] == ("DIN.luSub", "DIN.luAgr")
    assert all(resolved.fields[p].unit is None and "number" in resolved.fields[p].accepts for p in needs["DIN"])


def offered_names(bucket, name: str) -> list[str]:
    return sorted(path for path, d in decisions(bucket, name).items() if d.offered)


def test_the_modules_offered_on_each_snapshot(bucket):
    # Glaciers is offered on 23.9.0 with one dataset of each of its three units (its grids are checked before a
    # submit, `same_grid_datasets`); Impervious (`fit: unit`, fraction) has the fraction ones and a constant, DIN
    # takes constants alone; openWaterEvap has the Climate dataset in mm/day that has no subcategory; openWater, MT_LAI and lapseDownscale are given no dataset
    # because the tree states no fit for them
    # Irrigation: its crop parameter file is chosen from the Crops input's (ADR 0047)
    # Reservoirs: its dam descriptor is chosen from the Hydroinfrastructure input's (a block file, the key set to its path)
    assert offered_names(bucket, "v2") == ["DIN", "Glaciers", "Impervious", "Irrigation", "Reservoirs"]
    assert offered_names(bucket, "wyoming") == ["DIN", "Impervious", "openWaterEvap"]
    assert offered_names(bucket, "global") == ["DIN", "Impervious", "openWaterEvap"]


# ---- what the endpoint serves ------------------------------------------------------------------


def served(api, snapshots, name: str) -> dict:
    return api.get(f"/api/v1/repository/datasets/{snapshots[name]}/model-parameters").json()


def test_the_v2_tree_marks_glaciers_able_to_switch_on_with_candidates_for_its_three_datasets(api, snapshots):
    body = served(api, snapshots, "v2")
    by_path = {n["path"]: n for n in walk(body["groups"]) if "path" in n}
    glaciers = by_path["Glaciers"]
    assert glaciers["state"] == "off" and glaciers["switch_on"] is True and glaciers["switch_on_reason"] is None
    for path in ("Glaciers.glMelt", "Glaciers.glArea", "Glaciers.glVolume"):
        field = by_path[path]
        assert field["editable"] is True and field["candidates"], path
        assert set(field["candidates"][0]) == SWITCH_ON_KEYS
    assert by_path["Glaciers.glMelt"]["required"] and by_path["Glaciers.glArea"]["required"]
    assert not by_path["Glaciers.glVolume"]["required"]
    # a field is offered the datasets of its unit and no others: the discharge (m3/s), the volume (m3 per
    # pixel is m3), and the datasets in fractions
    melt = by_path["Glaciers.glMelt"]["candidates"]
    assert [c["value"] for c in melt] == [MELT]
    assert melt[0]["name"] == "Glacier Discharge, model (v.2; 6min) ERA-Interim hindcast, monthly"
    assert melt[0]["unit"] == "m3/sec" and melt[0]["time_series"] == "monthly" and melt[0]["disabled"] is None
    assert [c["value"] for c in by_path["Glaciers.glVolume"]["candidates"]] == [VOLUME]
    area = {c["value"]: c for c in by_path["Glaciers.glArea"]["candidates"]}
    assert MELT not in area and VOLUME not in area and ROOTING not in area
    assert {c["unit"] for c in area.values()} == {"fraction"}


def test_a_dataset_of_the_right_unit_that_wbm_cannot_read_is_listed_disabled(api, snapshots):
    by_path = {n["path"]: n for n in walk(served(api, snapshots, "v2")["groups"]) if "path" in n}
    area = {c["value"]: c for c in by_path["Glaciers.glArea"]["candidates"]}
    assert area[AREA]["disabled"] is None
    # a file WBM 23.9.0 refuses for its `Code_Name` or a non-ASCII byte is not disabled: it is usable as a copy
    mirca = area["/wbm/data_init/crops/mirca_cropAreaFraction.init"]
    assert mirca["disabled"] is None and "not ASCII" in mirca["repair"]
    irr = area["/wbm/data_init/irrigation/irrEfficiency.init"]
    assert irr["disabled"] is None and "Code_Name (fao_irrEfficiency) differs" in irr["repair"]
    assert area[AREA]["repair"] is None


def test_a_dataset_without_its_data_is_listed_disabled_and_the_others_are_unchanged(api, snapshots, bucket):
    """The v2 model input as recorded: the repaired `irrEfficiency.init` is a candidate of `Impervious`
    and its data is not in the snapshot's model inputs."""
    for key in CROP_FILES:
        del bucket.objects[f"model-inputs/{CROPS_INPUT}/{key}"]
    by_path = {n["path"]: n for n in walk(served(api, snapshots, "v2")["groups"]) if "path" in n}
    impervious = {c["value"]: c for c in by_path["Impervious"]["candidates"]}
    irr = impervious["/wbm/data_init/irrigation/irrEfficiency.init"]
    assert irr["disabled"] == (
        "Its data file is not in the snapshot's model inputs: /wbm/data/irrigation/Global_Crops_IrrEfficiencyGlobalExtent_30min.nc."
    )
    mirca = impervious["/wbm/data_init/crops/mirca_cropAreaFraction.init"]
    assert "mirca_cropAreaFraction.nc" in mirca["disabled"]
    others = [c for p, c in impervious.items() if c is not irr and c is not mirca]
    assert others and all(c["disabled"] is None for c in others)
    assert impervious[AREA]["disabled"] is None


def test_the_units_rule_of_glarea_is_the_trees_and_a_dataset_that_breaks_it_is_disabled():
    resolved = tree.resolve("23.9.0")
    assert resolved.fields["Glaciers.glArea"].unit_contains == "frac"
    assert tree.resolve("22.1.1").fields["Glaciers.glArea"].unit_contains is None  # 22.1.1 does not check
    metres = ch.Candidate("/wbm/data_init/x.init", "x", "X", "monthly", "m3/sec")
    assert "Its Units (m3/sec) must contain 'frac'" in ch.field_reason(metres, "frac")
    assert ch.field_reason(ch.Candidate("/wbm/data_init/y.init", "y", "Y", "yearly_clim", "fraction"), "frac") is None
    assert ch.field_reason(metres, None) is None


def test_a_module_that_cannot_be_switched_on_says_why_and_offers_no_datasets(api, snapshots):
    by_path = {n["path"]: n for n in walk(served(api, snapshots, "v2")["groups"]) if "path" in n}
    transfers = by_path["ConnectivityNetwork"]
    assert transfers["switch_on"] is False and transfers["switch_on_reason"] == "The repository has no usable 'Inter-basin transfers' descriptor yet."
    assert by_path["ConnectivityNetwork.File"]["candidates"] is None and by_path["ConnectivityNetwork.File"]["editable"] is False


def test_a_module_switched_on_with_a_file_serves_the_files_of_the_fields_label(api, snapshots):
    """Irrigation is off in v2 and can be switched on: its crop parameter file is a choice among the files of the
    descriptors labelled `Crop parameter file`, valued by the file, and the field is editable."""
    by_path = {n["path"]: n for n in walk(served(api, snapshots, "v2")["groups"]) if "path" in n}
    assert by_path["Irrigation"]["switch_on"] is True and by_path["Irrigation"]["switch_on_reason"] is None
    crop = by_path["Irrigation.CropParFile"]
    assert crop["editable"] is True and crop["current"] is None
    assert [(c["value"], c["kind"], c["disabled"], c["current"], c["linked"]) for c in crop["candidates"]] == [
        (CROP_TABLE, "table", None, False, True)
    ]
    # its groups are Irrigated_av and Rainfed_av, which WBM reads only with the land collapse average: the choice sets it
    assert crop["candidates"][0]["with"] == {"landCollapse": "average"}
    # an optional file field of the module that the tree does not mark is not chosen here
    assert by_path["Irrigation.CropParFilePatch"]["candidates"] is None


def test_a_module_that_is_itself_a_dataset_carries_the_candidates_on_the_module(api, snapshots):
    by_path = {n["path"]: n for n in walk(served(api, snapshots, "v2")["groups"]) if "path" in n}
    impervious = by_path["Impervious"]
    assert impervious["switch_on"] is True and impervious["edit_as"] == "number"
    # the datasets in its unit (fraction), and the constant a number is
    # nine: the Glaciers input lists the area descriptor under both its names (it was seven before that input was
    # published), and the Crops input's crop_area_fraction became a dataset when its init was completed
    assert {c["unit"] for c in impervious["candidates"]} == {"fraction"} and len(impervious["candidates"]) == 9
    assert AREA in {c["value"] for c in impervious["candidates"]}
    # no dataset in m2/m2: not offered and nothing to choose; openWaterEvap is on in v2 and is chosen among the Climate
    # datasets in mm/day that have no subcategory
    assert by_path["MT_LAI"]["switch_on"] is False and by_path["MT_LAI"]["candidates"] is None
    assert by_path["openWaterEvap"]["switch_on"] is False
    assert [c["code"] for c in by_path["openWaterEvap"]["candidates"]] == ["merra2_evwater_dc"]
    assert by_path["Glaciers"]["edit_as"] is None


def test_a_module_that_is_on_serves_no_switch_on_and_its_marked_fields_the_datasets_of_their_subcategory(api, snapshots):
    by_path = {n["path"]: n for n in walk(served(api, snapshots, "wyoming")["groups"]) if "path" in n}
    glaciers = by_path["Glaciers"]
    assert glaciers["state"] == "on" and glaciers["switch_on"] is False and glaciers["switch_on_reason"] is None
    # a field of a module that is on is offered the datasets of its subcategory (ADR 0046), not those a
    # switch-on offers: its candidates carry where they come from and whether the field reads them now
    melt = by_path["Glaciers.glMelt"]["candidates"]
    assert [c["value"] for c in melt] == [MELT] and melt[0]["current"] is True and melt[0]["linked"] is True
    assert {"model_input", "subcategory", "temporal_coverage", "current", "linked"} <= set(melt[0])


def test_a_model_input_that_cannot_be_read_is_no_failure_but_nothing_is_offered(api, snapshots, bucket):
    bucket.fail = OSError("down")
    response = api.get(f"/api/v1/repository/datasets/{snapshots['v2']}/model-parameters")
    assert response.status_code == 200
    by_path = {n["path"]: n for n in walk(response.json()["groups"]) if "path" in n}
    assert by_path["Glaciers"]["switch_on"] is False and "could not be read" in by_path["Glaciers"]["switch_on_reason"]
    assert by_path["Glaciers.glMelt"]["candidates"] is None


# ---- validation -----------------------------------------------------------------------------------


@pytest.fixture
def v2(bucket):
    _, _, loaded = loaded_with_choices(bucket, "v2")
    return loaded


def check(v2, custom, variables=()):
    return validate.validate(custom, v2.resolved, v2.values, variables, v2.choices)


def test_glaciers_is_switched_on_by_its_datasets(v2):
    assert check(v2, GLACIERS_ON) == {}
    assert check(v2, {**GLACIERS_ON, "Glaciers.glVolume": VOLUME}) == {}


def test_a_save_that_switches_glaciers_on_without_glarea_is_refused_at_the_module(v2):
    errors = check(v2, {"Glaciers.glMelt": MELT})
    assert errors == {
        "Glaciers": "Runoff from Glaciated Areas is being switched on but does not set Glacier area fraction (Glaciers.glArea)."
    }
    assert set(check(v2, {"Glaciers.glVolume": VOLUME})) == {"Glaciers"}
    both = check(v2, {"Glaciers.glVolume": VOLUME})["Glaciers"]
    assert "Glaciers.glMelt" in both and "Glaciers.glArea" in both


def test_a_dataset_outside_the_model_input_is_refused_at_its_field(v2, bucket):
    errors = check(v2, {**GLACIERS_ON, "Glaciers.glVolume": "/wbm/data_init/glaciers/nowhere.init"})
    assert errors == {"Glaciers.glVolume": "This is not a dataset of the model inputs of the repository."}
    # a path the model input has but `datasets[]` does not list is no candidate either (every published
    # init is listed now, so one is put into the Glaciers input here)
    unlisted = "/wbm/data_init/glaciers/unlisted.init"
    bucket.put(f"model-inputs/{GLACIERS_INPUT}/data_init/glaciers/unlisted.init", "{ Code_Name => 'unlisted' }")
    model_input.reset()
    v2 = loaded_with_choices(bucket, "v2")[2]
    errors = check(v2, {**GLACIERS_ON, "Glaciers.glMelt": unlisted})
    assert errors == {"Glaciers.glMelt": "This is not a dataset of the model inputs of the repository."}


def test_a_dataset_that_wbm_23_9_0_refuses_is_refused_unless_the_draft_copies_it(v2):
    mirca = "/wbm/data_init/crops/mirca_cropAreaFraction.init"  # fraction, but a non-ASCII byte
    errors = check(v2, {**GLACIERS_ON, "Glaciers.glArea": mirca})
    assert set(errors) == {"Glaciers.glArea"}
    assert errors["Glaciers.glArea"].startswith(
        "MIRCA2000 crop area as fraction of cell area can only be used as a copy. It holds a character that is not ASCII"
    )
    irr = "/wbm/data_init/irrigation/irrEfficiency.init"
    assert "Its Code_Name (fao_irrEfficiency) differs from its file name" in check(v2, {**GLACIERS_ON, "Glaciers.glArea": irr})["Glaciers.glArea"]
    # with the copy (an empty fork at the field, of that dataset) it is chosen as any other
    copy = [DatasetFork(path="Glaciers.glArea", original=irr)]
    assert validate.validate({**GLACIERS_ON, "Glaciers.glArea": irr}, v2.resolved, v2.values, (), v2.choices, copy) == {}
    # a copy of another dataset does not cover it
    other = [DatasetFork(path="Glaciers.glArea", original=AREA)]
    assert "only be used as a copy" in validate.validate({**GLACIERS_ON, "Glaciers.glArea": irr}, v2.resolved, v2.values, (), v2.choices, other)["Glaciers.glArea"]


def test_a_dataset_in_another_unit_is_refused_at_its_field(v2):
    errors = check(v2, {**GLACIERS_ON, "Glaciers.glArea": MELT})
    assert errors == {
        "Glaciers.glArea": "Glacier Discharge, model (v.2; 6min) ERA-Interim hindcast, monthly is in m3/sec, and this field takes fraction."
    }
    assert "is in mm, and this field takes m3/pixel" in check(v2, {**GLACIERS_ON, "Glaciers.glVolume": ROOTING})["Glaciers.glVolume"]
    assert "is in fraction, and this field takes m3/s" in check(v2, {**GLACIERS_ON, "Glaciers.glMelt": AREA})["Glaciers.glMelt"]


def test_a_chosen_dataset_must_be_text_a_path_and_not_empty(v2):
    assert check(v2, {"Glaciers.glMelt": MELT, "Glaciers.glArea": AREA, "Glaciers.glVolume": ""}) == {
        "Glaciers.glVolume": "Choose a dataset, or leave this one unset."
    }
    assert "must be text" in check(v2, {**GLACIERS_ON, "Glaciers.glVolume": 5})["Glaciers.glVolume"]


def test_a_module_is_not_switched_on_by_a_value_of_its_own_unless_it_is_a_dataset(v2):
    assert "by setting its parameters" in check(v2, {"Glaciers": "1"})["Glaciers"]
    assert check(v2, {"Glaciers": ""}) == {"Glaciers": "This module is already off."}


def test_a_save_that_chooses_a_dataset_without_its_data_is_refused_with_the_reason(bucket):
    irr = "/wbm/data_init/irrigation/irrEfficiency.init"
    copy = [DatasetFork(path="Impervious", original=irr)]
    for key in CROP_FILES:
        del bucket.objects[f"model-inputs/{CROPS_INPUT}/{key}"]
    _, _, v2 = loaded_with_choices(bucket, "v2")
    # a copy does not help: the data is what is missing (the copy of a repaired dataset is tested in
    # tests/test_wbm_forks.py, with the data there)
    for forks_ in (None, copy):
        errors = validate.validate({"Impervious": irr}, v2.resolved, v2.values, (), v2.choices, forks_)
        assert errors == {
            "Impervious": "Irrigation efficiency cannot be used here. Its data file is not in the snapshot's model inputs: "
            "/wbm/data/irrigation/Global_Crops_IrrEfficiencyGlobalExtent_30min.nc."
        }
    # a dataset whose data is there is chosen as before
    assert validate.validate({"Impervious": AREA}, v2.resolved, v2.values, (), v2.choices) == {}


def test_a_module_that_is_a_dataset_is_switched_on_by_a_dataset_of_its_unit_or_a_constant(v2):
    mirca = "/wbm/data_init/crops/mirca_cropAreaFraction.init"
    fallow = "/wbm/data_init/crops/LandFracTS/MC_fallow_fr.init"
    assert check(v2, {"Impervious": fallow}) == {}
    assert check(v2, {"Impervious": AREA}) == {}
    assert check(v2, {"Impervious": "0.2"}) == {}  # a constant, which a number field takes
    # 0 as a module's own value is how WBM reads it being off, so switching it on with 0 is refused, as for a module that is on
    for zero in ("0", "0.0", "-0", "0e5"):
        assert "would leave this module switched off" in check(v2, {"Impervious": zero})["Impervious"]
    # a constant is a fraction of the cell (Physical bounds)
    assert check(v2, {"Impervious": "-0.5"}) == {"Impervious": "Must be between 0 and 1."}
    assert "only be used as a copy" in check(v2, {"Impervious": mirca})["Impervious"]
    assert check(v2, {"Impervious": MELT})["Impervious"].endswith("is in m3/sec, and this field takes fraction.")
    assert check(v2, {"Impervious": "/wbm/data_init/nowhere.init"}) == {"Impervious": "This is not a dataset of the model inputs of the repository."}
    assert check(v2, {"Impervious": ""}) == {"Impervious": "This module is already off."}
    assert validate.typed_changes({"Impervious": "0.2"}, v2.resolved, v2.values) == {"Impervious": 0.2}
    assert validate.typed_changes({"Impervious": fallow}, v2.resolved, v2.values) == {"Impervious": fallow}


def test_a_module_the_tree_gives_no_dataset_for_is_not_switched_on_by_one(v2):
    # the tree states no fit for MT_LAI, though it has a unit; nor for openWater's field
    assert "which the repository's dataset categories have no label for yet" in check(v2, {"MT_LAI": AREA})["MT_LAI"]
    message = check(v2, {"openWater.MaskDataset": AREA})["openWater.MaskDataset"]
    assert message.startswith("Its module is off in this snapshot and cannot be switched on here. It reads Land-cover index data")


def test_a_field_with_no_unit_takes_a_constant_and_no_dataset(v2):
    errors = check(v2, {"DIN.luSub": AREA, "DIN.luAgr": "0.5"})
    assert errors == {"DIN.luSub": "The tree does not say which dataset fits this field, so none can be chosen: enter a number."}


def test_a_field_of_a_module_that_cannot_be_switched_on_is_refused_with_the_reason(v2):
    message = check(v2, {"ConnectivityNetwork.SkipLines": "1"})["ConnectivityNetwork.SkipLines"]
    assert message.startswith("Its module is off in this snapshot and cannot be switched on here. The repository has no usable 'Inter-basin transfers' descriptor yet.")
    message = check(v2, {"ConnectivityNetwork": "x"})["ConnectivityNetwork"]
    assert message.startswith("This module is off in this snapshot and cannot be switched on here.")


DAMS = "/wbm/data_init/dams/HydConDams_Global_v2.0.init"


def test_reservoirs_is_switched_on_by_a_dam_descriptor_and_by_nothing_else(v2):
    assert check(v2, {"Reservoirs": DAMS}) == {}
    assert validate.typed_changes({"Reservoirs": DAMS}, v2.resolved, v2.values) == {"Reservoirs": DAMS}
    for value in ("x", "/wbm/data/dams/HydConDams_Global_2021_v2.0.csv", MELT, ""):
        assert "Reservoirs" in check(v2, {"Reservoirs": value}), value
    # its settings are the descriptor's, set beside it or alone
    assert "holds its settings" in check(v2, {"Reservoirs": DAMS, "Reservoirs.SkipLines": "1"})["Reservoirs.SkipLines"]
    assert "Reservoirs.search_dist" in check(v2, {"Reservoirs.search_dist": "3"})


def test_irrigation_is_switched_on_by_a_crop_area_and_a_crop_parameter_file(v2):
    assert check(v2, IRRIGATION_ON) == {}
    # the file is the one thing the field is offered: another path, a dataset, or nothing, is refused
    for value in (MELT, "/wbm/data/crops/nothing.csv", ""):
        errors = check(v2, {**IRRIGATION_ON, "Irrigation.CropParFile": value})
        assert errors["Irrigation.CropParFile"] in (
            "This is not a file this field is offered (Crop parameter file).", "Choose a dataset, or leave this one as it is."
        ), value
    # the module's own message, when the file is the one thing missing
    assert check(v2, {"Irrigation.CropAreaFrac": "0.5"}) == {
        "Irrigation": "Irrigated Crops is being switched on but does not set Crop parameter file (Irrigation.CropParFile)."
    }


CROP_AREA_DATASET = "/wbm/data_init/crops/crop_area_fraction.init"
EFFICIENCY = "/wbm/data_init/irrigation/irrEfficiency.init"


def test_the_crop_datasets_of_irrigation_are_chosen_by_their_subcategory_while_the_module_is_off(v2):
    """Crop area, efficiency, surface:groundwater ratio and rice percolation are marked with the subcategory of the
    Crops input's descriptors, so a module being switched on offers those of that label and no other dataset of
    the same unit (the Glaciers area is a fraction too)."""
    fields = v2.resolved.fields
    for path, label in (
        ("Irrigation.CropAreaFrac", "Total cropland area"), ("Irrigation.CropAreaFracPatch", "Total cropland area"),
        ("Irrigation.IrrEfficiency", "Irrigation efficiency"),
        ("Irrigation.SW_GW_ratio", "Surface water:groundwater irrigation ratio"), ("Irrigation.ricePercolation", "Rice percolation rate"),
    ):
        node = fields[path]
        assert node.subcategory == label and tree.chosen_by_label(node), path
        offered = tree.offered_candidates(node, v2.choices)
        assert offered and {c.subcategory for c in offered} == {label}, path
    # no unit on the efficiency: WBM reads percent and the published descriptor says fraction
    assert fields["Irrigation.IrrEfficiency"].unit is None
    # a dataset field the tree does not mark is still offered none, and the Glaciers ones keep their unit rule
    assert tree.offered_candidates(fields["Irrigation.ExtraCoeff"], v2.choices) == []
    assert not tree.chosen_by_label(fields["Glaciers.glMelt"])


def test_irrigation_is_switched_on_by_a_crop_area_dataset_and_a_crop_parameter_file(v2):
    assert check(v2, {"Irrigation.CropAreaFrac": CROP_AREA_DATASET, "Irrigation.CropParFile": CROP_TABLE}) == {}
    # a dataset of another subcategory is refused at the field, in a unit that agrees or not
    for value in (MELT, EFFICIENCY):
        message = check(v2, {**IRRIGATION_ON, "Irrigation.CropAreaFrac": value})["Irrigation.CropAreaFrac"]
        assert "is not a dataset of the kind this field takes (Total cropland area)" in message or " is in " in message, value
    # a number is still a constant crop area; the efficiency takes a dataset or a raster, never a number
    assert check(v2, {**IRRIGATION_ON, "Irrigation.CropAreaFrac": "0.3"}) == {}
    assert "Irrigation.IrrEfficiency" in check(v2, {**IRRIGATION_ON, "Irrigation.IrrEfficiency": MELT})


def test_a_file_chosen_for_a_module_switched_on_is_written_as_text_and_read_by_the_checks_rule(v2):
    assert validate.typed_changes(IRRIGATION_ON, v2.resolved, v2.values) == {
        "Irrigation.CropAreaFrac": 0.5, "Irrigation.CropParFile": CROP_TABLE,
    }
    # a file of the crops input whose file is not there is listed with a reason and refused
    blocked = dataclasses.replace(v2.choices, files=tuple(dataclasses.replace(c, reason="Its file is not there.") for c in v2.choices.files))
    errors = validate.validate(IRRIGATION_ON, v2.resolved, v2.values, (), blocked)
    # no file can be used: the module is not offered
    assert errors["Irrigation.CropParFile"].startswith("Its module is off in this snapshot and cannot be switched on here.")


def test_a_draft_that_switches_irrigation_on_passes_module_on_has_value_and_reads_its_crop_table(bucket):
    import test_wbm_cross_rules as cross

    snapshot_id, doc, loaded = snapshot_of("v2")
    parameters = cross.defaults(doc, custom_params=dict(IRRIGATION_ON))
    checks = run(cross.cr.check(snapshot_id, doc, loaded, parameters))
    assert checks.files_checked
    assert "module_on_has_value" not in {f.rule for f in checks.findings}
    # the crop table is a file the run reads: it is the one the draft chose, and it is there
    loaded = run(model_parameters.with_choices(doc, snapshot_id, loaded))
    source = run(model_input.source_of(snapshot_id, doc))
    ctx = run(cross.cr.gather_files(source, cross.cr.effective_run(doc, loaded, parameters)))
    assert ctx.on("Irrigation") and ctx.text("Irrigation.CropParFile") == CROP_TABLE
    assert any(t.field == "Irrigation.CropParFile" and t.container_path == CROP_TABLE for t in cross.cr.dataset_targets(ctx))


def test_the_scalars_of_a_module_switched_on_are_checked_as_before(v2):
    assert check(v2, {**GLACIERS_ON}) == {}
    resolved = v2.resolved
    # a number field of an offered module: `DIN.scale` is checked against its range or form
    assert "Use a number" in check(v2, {"DIN.luSub": "0.1", "DIN.luAgr": "0.2", "DIN.scale": "x"})["DIN.scale"]
    assert check(v2, {"DIN.luSub": "0.1", "DIN.luAgr": "0.2", "DIN.scale": "2"}) == {}
    assert resolved.fields["DIN.scale"].editable


def test_a_dataset_field_that_takes_a_number_takes_a_constant_in_a_module_switched_on(v2):
    assert check(v2, {"DIN.luSub": "0.5", "DIN.luAgr": "0.25"}) == {}
    # typed for the changes file: the constants numbers
    typed = validate.typed_changes({"DIN.luSub": "0.5", "DIN.luAgr": "0.25"}, v2.resolved, v2.values)
    assert typed == {"DIN.luSub": 0.5, "DIN.luAgr": 0.25}
    # DIN is switched on by both: one alone leaves the module without what it requires
    assert set(check(v2, {"DIN.luSub": "0.5"})) == {"DIN"}


def test_without_the_model_inputs_datasets_a_module_cannot_be_switched_on(v2):
    errors = validate.validate(GLACIERS_ON, v2.resolved, v2.values, (), None)
    assert set(errors) == {"Glaciers.glMelt", "Glaciers.glArea"}
    assert all("could not be read right now" in message for message in errors.values())


def test_a_module_that_is_on_keeps_its_own_checks(bucket):
    _, _, wyoming = loaded_with_choices(bucket, "wyoming")
    errors = validate.validate(
        {"Glaciers.glMelt": MELT}, wyoming.resolved, wyoming.values, (), wyoming.choices
    )
    assert errors == {}  # the dataset it already has: a field of a module that is on takes its subcategory's datasets (ADR 0046)
    assert validate.validate({"Glaciers.glMelt": "1.5"}, wyoming.resolved, wyoming.values, (), wyoming.choices) == {
        "Glaciers.glMelt": "This is not a dataset this field is offered (Glacier runoff, in m3/s)."
    }
    assert validate.validate({"Glaciers": ""}, wyoming.resolved, wyoming.values, ["discharge"], wyoming.choices) == {}


def test_a_module_switched_on_is_not_switched_off_in_the_same_save_and_off_modules_do_not_mix(v2):
    # `Glaciers: ""` on a module the snapshot has off is "already off", whatever else is saved
    errors = check(v2, {"Glaciers": "", **GLACIERS_ON})
    assert errors == {"Glaciers": "This module is already off."}


def test_needs_choices_only_when_a_module_the_snapshot_has_off_is_named(v2):
    needs = lambda custom: tree.needs_choices(custom, v2.resolved, v2.values)  # noqa: E731
    assert needs(GLACIERS_ON) and needs({"Impervious": MELT})
    assert not needs({"wbmParam.alpha": "3"}) and not needs({})
    assert not needs({"nope": "1"})


# ---- the changes file, and the checks before a submit --------------------------------------------


def patch(client, db, custom, **parameters):
    stored = db.jobs.docs["job-1"]["parameters"]
    return client.patch(JOB, headers=HEADERS, json={"parameters": {**stored, **parameters, "custom_params": custom}})


def test_a_draft_with_glaciers_switched_on_saves_and_its_changes_file_sets_the_datasets(client, db, snapshots, sent):
    make_draft(db, snapshots, "v2")
    custom = {**GLACIERS_ON, "Glaciers.glVolume": VOLUME}
    response = patch(client, db, custom, variables=["discharge", "glMelt"])
    assert response.status_code == 200, response.text
    assert response.json()["parameters"]["custom_params"] == custom
    response = client.post(SUBMIT, headers=HEADERS)
    assert response.status_code == 202, response.text
    changes = changes_in(sent[0][2])
    assert changes["code_version"] == "23.9.0"
    assert changes["set"] == {
        "Output_vars": "discharge glMelt",
        "Glaciers.glMelt": MELT,
        "Glaciers.glArea": AREA,
        "Glaciers.glVolume": VOLUME,
    }


def test_a_save_without_glarea_is_a_422_at_the_module_and_nothing_is_stored(client, db, snapshots):
    make_draft(db, snapshots, "v2")
    response = patch(client, db, {"Glaciers.glMelt": MELT})
    assert response.status_code == 422
    detail = response.json()["detail"]
    assert detail["code"] == "invalid_custom_params" and list(detail["errors"]) == ["Glaciers"]
    assert db.jobs.docs["job-1"]["parameters"].get("custom_params") is None


def test_a_save_with_a_dataset_outside_the_model_input_is_a_422_at_that_field(client, db, snapshots):
    make_draft(db, snapshots, "v2")
    response = patch(client, db, {**GLACIERS_ON, "Glaciers.glVolume": "/wbm/data_init/x.init"})
    assert response.status_code == 422
    assert list(response.json()["detail"]["errors"]) == ["Glaciers.glVolume"]


def test_a_save_of_a_draft_when_the_model_input_cannot_be_read_is_a_retryable_503_for_the_module_only(client, db, snapshots, bucket):
    make_draft(db, snapshots, "v2")
    bucket.fail = OSError("down")
    response = patch(client, db, GLACIERS_ON)
    # the bucket failed, not the draft: a 503 to try again, not a validation error
    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "model_input_unavailable"
    # a draft that names no module of that kind needs no model input
    assert patch(client, db, {"wbmParam.alpha": "3"}).status_code == 200


def test_a_stored_draft_that_lost_glarea_is_refused_on_submit(client, db, snapshots, sent):
    make_draft(db, snapshots, "v2")
    db.jobs.docs["job-1"]["parameters"]["custom_params"] = {"Glaciers.glMelt": MELT}
    response = client.post(SUBMIT, headers=HEADERS)
    assert response.status_code == 422 and sent == []
    assert list(response.json()["detail"]["errors"]) == ["Glaciers"]


def test_glaciers_is_not_switched_off_while_an_output_it_unlocks_is_listed(client, db, snapshots):
    # Wyoming has Glaciers on: glMelt, glArea and glVolume exist only while it is
    make_draft(db, snapshots, "wyoming", variables=["discharge", "glMelt", "glArea"])
    response = patch(client, db, {"Glaciers": ""})
    assert response.status_code == 422
    assert "remove glMelt, glArea first" in response.json()["detail"]["errors"]["Glaciers"]
    assert patch(client, db, {"Glaciers": ""}, variables=["discharge"]).status_code == 200


def glacier_grids(bucket, *, melt=0.1, area=0.1, volume=0.1) -> None:
    """Rasters in place of the byte the recorded Glaciers input holds for the first file of each glacier dataset, with
    the cell sizes given (None: left as it is, which is no raster)."""
    from test_wbm_raster_grid import nc_classic, tiff

    root = f"model-inputs/{MODEL_INPUTS['5ec96e37']}/glaciers/"
    nc = lambda cell: nc_classic(1, [cell * i for i in range(4)], [cell * i for i in range(4)])  # noqa: E731
    if melt:
        bucket.put(root + "glacier_RDI40_6min_1980_m.nc", nc(melt))
    if volume:
        bucket.put(root + "glacier_RDI40_6min_1980_y.nc", nc(volume))
    if area:
        bucket.put(root + "global_rgi6_glaciers_1km.tif", tiff("II", False, scale=(area, area, 0.0)))


def test_the_checks_pass_the_datasets_of_a_module_switched_on_that_the_model_input_holds(api, db, snapshots, bucket):
    glacier_grids(bucket)
    body = ask(api, db, snapshots, "v2", custom_params={**GLACIERS_ON, "Glaciers.glVolume": VOLUME}).json()
    body.pop("storage")  # the caller's run storage (ADR 0058), checked in test_run_storage
    assert body == {"errors": [], "warnings": [], "files_checked": True, "compute": None}


def test_the_checks_refuse_glacier_datasets_on_two_grids_and_only_warn_when_a_grid_cannot_be_read(api, db, snapshots, bucket):
    glacier_grids(bucket, area=0.0083333333)  # the 30 arc-second area against the 6 arc-minute melt: the published pair
    body = ask(api, db, snapshots, "v2", custom_params=GLACIERS_ON).json()
    (error,) = body["errors"]
    assert error["rule"] == "same_grid_datasets" and error["paths"] == ["Glaciers.glMelt", "Glaciers.glArea"]
    assert "6 arc-minutes" in error["message"] and "30 arc-seconds" in error["message"] and "stops at start-up" in error["message"]
    assert body["warnings"] == []
    # the same pair with the area not a raster the gateway reads: a warning, and nothing is refused
    bucket.put(f"model-inputs/{MODEL_INPUTS['5ec96e37']}/glaciers/global_rgi6_glaciers_1km.tif", b"x")
    model_input.reset()
    body = ask(api, db, snapshots, "v2", custom_params=GLACIERS_ON).json()
    assert body["errors"] == [] and [w["rule"] for w in body["warnings"]] == ["same_grid_unread"]


def test_coverage_judges_the_chosen_glacier_datasets_by_their_files(api, db, snapshots, bucket):
    for key in [k for k in bucket.objects if "/glaciers/glacier_RDI40_6min_2001_m.nc" in k]:
        del bucket.objects[key]
    body = ask(api, db, snapshots, "v2", custom_params=GLACIERS_ON).json()
    (error,) = body["errors"]
    assert error["rule"] == "dataset_file_coverage"
    assert "Glaciers.glMelt" in error["message"] and "Glaciers.glMelt" in error["paths"]


def test_a_chosen_dataset_whose_file_is_not_in_the_model_input_is_a_coverage_error_at_its_field(api, db, snapshots, bucket):
    for key in [k for k in bucket.objects if k.endswith("/glaciers/global_rgi6_glaciers_1km.tif")]:
        del bucket.objects[key]
    body = ask(api, db, snapshots, "v2", custom_params=GLACIERS_ON).json()
    (error,) = body["errors"]
    assert "Glaciers.glArea" in error["paths"]


def test_the_run_the_rules_judge_has_the_glaciers_block(bucket):
    snapshot_id, doc, loaded = loaded_with_choices(bucket, "v2")
    parameters = JobParameters(**{**job_script.snapshot_defaults(doc).model_dump(), "custom_params": GLACIERS_ON})
    run_ = cross_rules.effective_run(doc, loaded, parameters)
    assert run_.values["Glaciers"] == {"glMelt": MELT, "glArea": AREA}
    assert "Glaciers.glMelt" in run_.changed
    # without the datasets read, the keys of a module the snapshot has off are not applied
    _, _, bare = snapshot_of("v2")
    assert cross_rules.effective_run(doc, bare, parameters).values["Glaciers"] == ""


def test_glaciers_cannot_be_switched_on_when_no_melt_dataset_has_its_first_file(bucket):
    """WBM opens the first file of the glacier melt to read the grid (the checks' rule,
    tests/test_wbm_cross_rules.py): with the 1980 files absent every melt dataset is disabled for
    `Glaciers.glMelt`, so the module is not offered and a save is refused at each of its fields."""
    for key in GLACIER_1980:
        del bucket.objects[f"model-inputs/{GLACIERS_INPUT}/{key}"]
    _, _, v2 = loaded_with_choices(bucket, "v2")
    decision = tree.switch_on_decisions(v2.resolved, v2.values, v2.choices)["Glaciers"]
    assert decision.offered is False
    assert decision.reason.startswith("The repository has no usable 'Glacier runoff' dataset yet. What it has cannot be used:")
    errors = check(v2, {**GLACIERS_ON, "Glaciers.glVolume": VOLUME})
    assert set(errors) == {"Glaciers.glMelt", "Glaciers.glArea", "Glaciers.glVolume"}


# ---- modules that read data the category list has no label for --------------------------------------------------

NO_CATEGORY = {"MT_LAI", "openWaterEvap", "openWater", "LandCover", "Springs", "Aquifers", "USGS"}
DATA_DRIVEN = {"ConnectivityNetwork", "WaterDemand", "lapseDownscale", "snowBands"}


def test_the_tree_marks_exactly_the_modules_with_no_category_and_the_others_are_not_marked():
    for version in ("22.1.1", "23.9.0", "26.10.0"):
        fields = tree.resolve(version).fields
        marked = {p for p, n in fields.items() if n.kind == "module" and n.no_category}
        assert marked <= NO_CATEGORY and marked, version
        assert not (marked & DATA_DRIVEN) and not any(fields[p].no_category for p in ("Glaciers", "Irrigation", "Reservoirs"))


def test_a_module_with_no_category_is_served_hidden_while_it_is_off_and_never_a_data_driven_one(api, snapshots):
    by_path = {n["path"]: n for n in walk(served(api, snapshots, "v2")["groups"]) if "path" in n}
    for path in NO_CATEGORY & by_path.keys():
        module = by_path[path]
        assert module["switch_on_hidden"] is (module["state"] == "off"), path
        assert module["switch_on"] is False, path
    for path in DATA_DRIVEN & by_path.keys():
        assert by_path[path]["switch_on_hidden"] is False and by_path[path]["switch_on_reason"], path
    # a module the snapshot has on is not hidden: v2 has open-water evaporation on
    assert by_path["openWaterEvap"]["state"] == "on" and by_path["openWaterEvap"]["switch_on_hidden"] is False
    assert by_path["MT_LAI"]["switch_on_hidden"] is True
    assert by_path["Glaciers"]["switch_on_hidden"] is False and by_path["Irrigation"]["switch_on_hidden"] is False


def test_a_module_with_no_category_is_refused_even_when_a_dataset_of_its_unit_exists(v2):
    message = check(v2, {"MT_LAI": AREA})["MT_LAI"]
    assert message.startswith("This module is off in this snapshot and cannot be switched on here.")
    decision = tree.switch_on_decisions(v2.resolved, v2.values, v2.choices)["MT_LAI"]
    assert decision.offered is False
