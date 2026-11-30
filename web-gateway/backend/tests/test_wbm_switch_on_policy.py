"""What the tree withholds from switching a module on (mission 2026-10-23-module-switch-on), on the
tree as published:

* `same_grid` (Glaciers, 23.9.0 and 26.10.0) no longer withholds the module: the datasets are read before a
  submit (`same_grid_datasets`, tests/test_wbm_cross_rules.py), and the module is decided like any other;
* `fit`: a dataset is offered to a field only where the tree says what fits (`fit: unit`); where it
  does not, as for `openWaterEvap`, the module says the tree does not say which dataset fits.

The machinery itself, with Glaciers switched on, is tests/test_wbm_switch_on.py.
"""

from __future__ import annotations

import asyncio

import pytest

from app.wbm_init import tree, validate

from test_job_checks import api, bucket, owner, snapshots  # noqa: F401  (fixtures shared with the checks tests)
from test_wbm_cross_rules import snapshot_of
from app.services import model_parameters
import s3_fake

MELT = "/wbm/data_init/glaciers/glacier_RDI40_6min_ERA-Interim_hindcast_Discharge_m.init"
AREA = "/wbm/data_init/glaciers/global_rgi6_glaciers_area_1km.init"

EVERY_INPUT = ("5ec96e37", "fbf1305f", "27b7c8e7")  # Glaciers, Crops, Hydroinfrastructure: the v2 snapshot links none of them


@pytest.fixture
def v2_links_the_glacier_input(monkeypatch):
    monkeypatch.setitem(s3_fake.EXTRA_LINKS, "wbm_storage_v2.0.0.json", EVERY_INPUT)


def loaded(bucket, name):  # noqa: F811
    snapshot_id, doc, found = snapshot_of(name)
    return asyncio.run(model_parameters.with_choices(doc, snapshot_id, found))


def decisions(bucket, name):  # noqa: F811
    found = loaded(bucket, name)
    return tree.switch_on_decisions(found.resolved, found.values, found.choices)


def walk(nodes):
    for n in nodes:
        yield n
        yield from walk(n.get("children", []))


def test_glaciers_is_not_withheld_for_its_grids_on_23_9_0(v2_links_the_glacier_input, bucket):
    assert decisions(bucket, "v2")["Glaciers"] == tree.SwitchOn(True)
    assert tree.resolve("23.9.0").fields["Glaciers"].same_grid == ("Glaciers.glMelt", "Glaciers.glArea", "Glaciers.glVolume")
    assert tree.resolve("26.10.0").fields["Glaciers"].same_grid == ("Glaciers.glMelt", "Glaciers.glArea", "Glaciers.glVolume")


def test_a_snapshot_that_links_no_glacier_input_is_not_offered_glaciers_for_the_lack_of_datasets(bucket):
    reason = decisions(bucket, "v2")["Glaciers"].reason
    assert reason.startswith("The repository has no 'Glacier runoff' dataset")
    assert "grid" not in reason


def test_the_attribute_is_the_trees_and_belongs_to_one_version():
    assert tree.resolve("22.1.1").fields["Glaciers"].same_grid == ()  # 22.1.1 has no such check


def test_glaciers_is_offered_on_22_1_1_where_the_snapshot_has_it_off(bucket):
    found = loaded(bucket, "wyoming")
    values = {**found.values, "Glaciers": ""}
    assert tree.switch_on_decisions(found.resolved, values, found.choices)["Glaciers"] == tree.SwitchOn(True)


def test_the_endpoint_offers_glaciers_and_its_datasets(v2_links_the_glacier_input, api, snapshots):  # noqa: F811
    body = api.get(f"/api/v1/repository/datasets/{snapshots['v2']}/model-parameters").json()
    by_path = {n["path"]: n for n in walk(body["groups"]) if "path" in n}
    assert by_path["Glaciers"]["switch_on"] is True and by_path["Glaciers"]["switch_on_reason"] is None
    assert by_path["Glaciers.glMelt"]["candidates"] and by_path["Glaciers.glMelt"]["editable"] is True


def test_a_save_that_switches_glaciers_on_for_23_9_0_is_accepted(v2_links_the_glacier_input, bucket):
    found = loaded(bucket, "v2")
    assert validate.validate({"Glaciers.glMelt": MELT, "Glaciers.glArea": AREA}, found.resolved, found.values, (), found.choices) == {}


@pytest.mark.parametrize("name", ["wyoming", "global"])
def test_openwaterevap_is_offered_because_the_repository_holds_a_climate_dataset_with_no_subcategory_in_mm_day(bucket, name):
    assert decisions(bucket, name)["openWaterEvap"].offered
    resolved = tree.resolve("22.1.1")
    node = resolved.fields["openWaterEvap"]
    assert node.fit is None and node.unit == "mm/day" and node.category == "Climate" and node.subcategory is None


def test_a_save_that_gives_openwaterevap_precipitation_is_refused_and_evaporation_is_accepted(bucket):
    found = loaded(bucket, "wyoming")
    precip = "/wbm/data_init/climate/merra2_prectotcorr_d.init"  # mm/day, which is no evaporation: it has a subcategory
    errors = validate.validate({"openWaterEvap": precip}, found.resolved, found.values, (), found.choices)
    assert "not a dataset of the kind this field takes (Climate)" in errors["openWaterEvap"]
    evaporation = "/wbm/data/climate/evwater/merra2_evwater_dc.init"
    assert validate.validate({"openWaterEvap": evaporation}, found.resolved, found.values, (), found.choices) == {}


@pytest.mark.parametrize(
    "name, offered",
    [("v2", ["DIN", "Impervious"]), ("wyoming", ["DIN", "Impervious", "openWaterEvap"]), ("global", ["DIN", "Impervious", "openWaterEvap"])],
)
def test_the_modules_offered_on_each_snapshot_on_the_published_tree(bucket, name, offered):
    assert sorted(p for p, d in decisions(bucket, name).items() if d.offered) == offered


def test_what_fits_is_stated_only_where_a_unit_says_it():
    for version in tree.code_versions():
        stated = {p: n for p, n in tree.resolve(version).fields.items() if n.fit}
        assert all(n.fit == "unit" and n.unit for n in stated.values()), version
    assert set(p for p, n in tree.resolve("23.9.0").fields.items() if n.fit) == {
        "Glaciers.glMelt", "Glaciers.glArea", "Glaciers.glVolume", "Impervious",
    }


def test_the_fields_whose_first_file_wbm_opens_are_datasets_and_a_condition_is_a_module_of_the_tree():
    for version in tree.code_versions():
        resolved = tree.resolve(version)
        for path, node in resolved.fields.items():
            if node.reads_first_file:
                assert node.type == "dataset", path
                if isinstance(node.reads_first_file, str):
                    assert resolved.fields[node.reads_first_file].kind == "module", path
    assert {p for p, n in tree.resolve("23.9.0").fields.items() if n.reads_first_file} == {
        "Glaciers.glMelt", "Glaciers.glArea", "Glaciers.glVolume", "MT_airT.Primary",
        "lapseDownscale.climElevation", "lapseDownscale.netElevation",
    }
    assert "Glaciers.glArea" not in {p for p, n in tree.resolve("22.1.1").fields.items() if n.reads_first_file}
