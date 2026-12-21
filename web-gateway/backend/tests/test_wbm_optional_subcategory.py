"""A dataset's subcategory is optional in UNH's model-input scheme and its category is required, so a dataset with the
right category and no subcategory is of the kind a field marked with a label (or, for `openWaterEvap`, a `category`)
reads. One with another subcategory never is, and the unit still decides."""

from __future__ import annotations

import copy

import pytest

from app.models.repository import build_envelope
from app.wbm_init import categories, tree
from app.wbm_init.choices import Candidate, Choices
from model_input_docs import published
from s3_fake import MODEL_INPUTS
from test_code_basis import (  # noqa: F401  (fixtures shared with the code-basis tests)
    LINKED,
    alice,
    api,
    bucket,
    catalogue,
    derive,
    draft,
    manifest_served,
    patch,
    reservoir_params,
    served,
)

CLIMATE = MODEL_INPUTS["7571ae79"]
CROPS = MODEL_INPUTS["fbf1305f"]
EVAPORATION = "/wbm/data/climate/evwater/merra2_evwater_dc.init"
VERSIONS = ("22.1.1", "23.9.0", "26.10.0")


def dataset(sub: str, cat: str, unit: str = "mm/day", name: str = "x") -> Candidate:
    return Candidate(f"/wbm/data/{name}.init", name, name, "", unit, subcategory=sub, category=cat, linked=False)


def offered(path: str, version: str, *candidates: Candidate) -> list[str]:
    return [c.name for c in tree.offered_candidates(tree.resolve(version).fields[path], Choices((), candidates, ()))]


# ---- the rule ---------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("field_sub, field_cat, sub, cat, fits", [
    ("Precipitation", None, "Precipitation", "Climate", True),       # the subcategory is the field's
    ("Humidity", None, "Relative humidity", "Climate", True),         # one under it
    ("Precipitation", None, "", "Climate", True),                     # no subcategory, the field's category
    ("Mean daily air temperature", None, "", "Climate", True),        # a label below the top: the top is the category
    ("Precipitation", None, "Wind speed", "Climate", False),          # another subcategory of the same category
    ("Precipitation", None, "", "Soil", False),                       # another category
    ("Precipitation", None, "", "", False),                           # a dataset with no category (never published)
    (None, "Climate", "", "Climate", True),                           # a category mark
    (None, "Climate", "Precipitation", "Climate", False),
    (None, "Climate", "", "Soil", False),
    (None, None, "", "Climate", False),                               # a field with no mark
])
def test_the_rule(field_sub, field_cat, sub, cat, fits):
    assert categories.fits(field_sub, field_cat, sub, cat) is fits


def test_the_category_of_a_label_is_its_root_in_the_list():
    assert categories.top_of("Relative humidity") == "Climate" and categories.top_of("Climate") == "Climate"
    assert categories.top_of("No such label") == ""


# ---- what a field is offered ------------------------------------------------------------------------------------


@pytest.mark.parametrize("version", VERSIONS)
def test_a_dataset_of_the_right_category_with_no_subcategory_fits_a_field_that_states_its_unit(version):
    # `Impervious` (fraction) is marked `Impervious surfaces`, of `Land cover`
    assert offered("Impervious", version, dataset("", "Land cover", "fraction", "a")) == ["a"]


@pytest.mark.parametrize("version", VERSIONS)
def test_a_dataset_of_the_same_category_and_another_subcategory_does_not_fit(version):
    assert offered("Impervious", version, dataset("Open water areas", "Land cover", "fraction")) == []
    assert offered("openWaterEvap", version, dataset("Precipitation", "Climate")) == []


@pytest.mark.parametrize("version", VERSIONS)
def test_a_dataset_of_another_category_does_not_fit(version):
    assert offered("Impervious", version, dataset("", "Soil", "fraction")) == []
    assert offered("openWaterEvap", version, dataset("", "Soil")) == []


@pytest.mark.parametrize("version", VERSIONS)
def test_a_dataset_in_another_unit_does_not_fit(version):
    assert offered("openWaterEvap", version, dataset("", "Climate", "m/s")) == []
    assert offered("Impervious", version, dataset("", "Land cover", "mm")) == []


@pytest.mark.parametrize("version", VERSIONS)
def test_a_dataset_with_a_subcategory_of_the_field_fits_as_before(version):
    assert offered("Impervious", version, dataset("Impervious surfaces", "Land cover", "fraction", "a")) == ["a"]


@pytest.mark.parametrize("version", VERSIONS)
def test_a_dataset_with_no_subcategory_does_not_fit_a_field_that_states_no_unit(version):
    """Evaporation is Climate, like wind speed: with no unit on the field the category alone cannot say which it is."""
    node = tree.resolve(version).fields["MT_Precip.Primary"]
    assert node.unit is None
    assert not tree.fits(node, dataset("", "Climate"))
    assert tree.fits(node, dataset("Precipitation", "Climate"))


def test_the_tree_marks_open_water_evaporation_with_a_category_and_no_label():
    for version in VERSIONS:
        node = tree.resolve(version).fields["openWaterEvap"]
        assert (node.category, node.subcategory, node.unit, node.no_category) == ("Climate", None, "mm/day", False)


def test_a_mark_is_a_label_or_a_top_level_category_of_a_node_that_takes_a_data_init():
    doc = {"tree": [{"key": "a", "wbm": "A", "type": "dataset", "accepts": ["init"], "category": "Nonsense"}]}
    with pytest.raises(ValueError, match="top-level"):
        tree.check_marks(doc)
    doc = {"tree": [{"key": "a", "wbm": "A", "type": "dataset", "accepts": ["init"], "category": "Climate", "subcategory": "Humidity"}]}
    with pytest.raises(ValueError, match="both"):
        tree.check_marks(doc)
    doc = {"tree": [{"key": "a", "wbm": "A", "type": "file", "accepts": ["file"], "category": "Climate"}]}
    with pytest.raises(ValueError, match="data .init"):
        tree.check_marks(doc)


# ---- the published inputs ---------------------------------------------------------------------------------------


@pytest.mark.parametrize("version", VERSIONS)
def test_the_published_inputs_offer_the_evaporation_dataset_to_open_water_evaporation_alone(version):
    every = tuple(
        dataset(e.get("subcategory", ""), e.get("category", ""), e.get("unit", ""), e["code"])
        for prefix in MODEL_INPUTS for e in published(prefix)["datasets"]
    )
    assert offered("openWaterEvap", version, *every) == ["merra2_evwater_dc"]
    for path, node in tree.resolve(version).fields.items():
        if tree.is_marked(node) and not tree.file_kind(node) and path != "openWaterEvap":
            assert "merra2_evwater_dc" not in offered(path, version, *every), path


@pytest.mark.parametrize("version", ["23.9.0", "26.10.0"])
def test_no_field_is_offered_the_crop_water_capacity_tables(api, bucket, catalogue, version):  # noqa: F811
    """`MC_*_awCap_av` are `Crops` tables with no subcategory that no field reads."""
    bucket.add_model_input("fbf1305f")
    found = served(api, version=version, ids=[*LINKED, CROPS])
    values = [c["value"] for n in found.values() for c in (n.get("candidates") or [])]
    assert values and not [v for v in values if "awCap" in v]


# ---- the module -------------------------------------------------------------------------------------------------


def test_open_water_evaporation_is_offered_exactly_when_the_catalogue_holds_a_fitting_dataset(api, bucket, db, catalogue):  # noqa: F811
    bucket.add_model_input("7571ae79")
    module = served(api, version="26.10.0", ids=[])["openWaterEvap"]
    assert module["switch_on"] is True and module["switch_on_hidden"] is False
    assert [c["value"] for c in module["candidates"]] == [EVAPORATION]

    # given a subcategory the dataset is another kind and is not offered, and the reason says what is lacking
    meta = copy.deepcopy(published("7571ae79"))
    for entry in meta["datasets"]:
        if entry["code"] == "merra2_evwater_dc":
            entry["subcategory"] = "Precipitation"
    db.model_inputs.docs[CLIMATE] = build_envelope(meta)
    module = served(api, version="26.10.0", ids=[])["openWaterEvap"]
    assert module["switch_on"] is False and module["switch_on_hidden"] is False
    assert module["switch_on_reason"] == "The repository has no 'Climate' dataset without a subcategory in mm/day yet."

    # and back
    db.model_inputs.docs[CLIMATE] = build_envelope(published("7571ae79"))
    assert served(api, version="26.10.0", ids=[])["openWaterEvap"]["switch_on"] is True


@pytest.mark.parametrize("version", VERSIONS)
def test_a_linked_dataset_of_another_subcategory_is_not_offered_to_a_marked_module(version):
    """The snapshot's own crop fractions share Impervious's unit but are not impervious surfaces."""
    crop = Candidate("/wbm/data/crop.init", "crop", "crop", "", "fraction", subcategory="Crops", category="Crops", linked=True)
    node = tree.resolve(version).fields["Impervious"]
    assert tree.offered_candidates(node, Choices((crop,), (), ())) == []
