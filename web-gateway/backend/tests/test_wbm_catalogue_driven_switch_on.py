"""A module is offered exactly when the catalogue holds the data it reads, with no change to the tree: adding a
descriptor with the right subcategory to the (fake) catalogue turns a refused module into an offered one, and the
reason of a refused one says in plain words what the repository lacks."""

from __future__ import annotations

import copy

import pytest

from app.models.repository import build_envelope
from app.services import tree_browse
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

HYDRO = MODEL_INPUTS["27b7c8e7"]
CROPS = MODEL_INPUTS["fbf1305f"]
TRANSFERS = "/wbm/data_init/dams/transfers.init"


def relabel(db, input_id: str, prefix: str, init_suffix: str, subcategory: str, entry_extra: dict | None = None) -> None:
    """Give the descriptor of `init_suffix` in the catalogue's document of `input_id` another subcategory."""
    meta = copy.deepcopy(published(prefix))
    for entry in meta["datasets"]:
        if entry["init"].endswith(init_suffix):
            entry["subcategory"] = subcategory
            entry.update(entry_extra or {})
    db.model_inputs.docs[input_id] = build_envelope(meta)


def test_a_dataset_module_is_refused_in_plain_words_then_offered_when_a_dataset_of_its_label_is_published(api, bucket, db, catalogue):
    """Irrigation reads 'Total cropland area' datasets: with none under that label it is refused, and with one it is
    offered, by the catalogue alone."""
    bucket.add_model_input("fbf1305f")
    db.model_inputs.docs[CROPS] = build_envelope(published("fbf1305f"))
    assert served(api, version="26.10.0", ids=LINKED)["Irrigation"]["switch_on"] is True
    meta = copy.deepcopy(published("fbf1305f"))
    for entry in meta["datasets"]:
        if entry.get("subcategory") == "Total cropland area":
            entry["subcategory"] = "Humidity"
    db.model_inputs.docs[CROPS] = build_envelope(meta)
    refused = served(api, version="26.10.0", ids=LINKED)["Irrigation"]
    assert refused["switch_on"] is False
    assert refused["switch_on_reason"] == "The repository has no 'Total cropland area' dataset yet."
    db.model_inputs.docs[CROPS] = build_envelope(published("fbf1305f"))
    assert served(api, version="26.10.0", ids=LINKED)["Irrigation"]["switch_on"] is True


def test_the_repository_without_the_data_of_a_module_says_what_it_lacks(api, bucket, catalogue):
    fields = served(api, version="26.10.0", ids=LINKED)
    assert fields["WaterDemand"]["switch_on_reason"] == (
        "The repository has no 'Population density' dataset, no 'Per capita domestic water demand' dataset, "
        "no 'Per capita industrial water demand' dataset and no usable 'Livestock water use' file yet."
    )
    assert fields["lapseDownscale"]["switch_on_reason"] == (
        "The repository has no 'Elevation of climate input data' dataset and no 'Digital river network elevation' dataset yet."
    )
    assert fields["Irrigation"]["switch_on"] is False
    assert fields["Irrigation"]["switch_on_reason"].startswith("The repository has no ")


def test_a_block_module_is_refused_then_offered_when_a_descriptor_of_its_label_is_published(api, bucket, db, catalogue):
    bucket.add_model_input("27b7c8e7")
    db.model_inputs.docs[HYDRO] = build_envelope(published("27b7c8e7"))
    before = served(api, version="26.10.0", ids=LINKED)["ConnectivityNetwork"]
    assert before["switch_on"] is False
    assert before["switch_on_reason"] == "The repository has no usable 'Inter-basin transfers' descriptor yet."

    # a descriptor labelled 'Inter-basin transfers' and the table it names, in the input; nothing in the tree changes
    root = f"model-inputs/{HYDRO}/"
    bucket.put(root + "data_init/dams/transfers.init", "{ File => '/wbm/data/dams/transfers.csv', SkipLines => 0, ID => 'ID', Use => 'Use', "
               "FromLon => 'FromLon', FromLat => 'FromLat', ToLon => 'ToLon', ToLat => 'ToLat', Code_Name => 'transfers' }")
    bucket.put(root + "dams/transfers.csv", "ID,Use,FromLon,FromLat,ToLon,ToLat\n1,1,-105,41,-104,40\n")
    sums = bucket.objects[root + "SHA256SUMS"].decode()
    bucket.put(root + "SHA256SUMS", sums + "".join(f"{'0' * 64}  {k}\n" for k in ("data_init/dams/transfers.init", "dams/transfers.csv")))
    meta = copy.deepcopy(published("27b7c8e7"))
    entry = copy.deepcopy(next(d for d in meta["datasets"] if d["init"].endswith("HydConDams_Global_v2.0.init")))
    entry.update({"code": "transfers", "init": "data_init/dams/transfers.init", "subcategory": "Inter-basin transfers"})
    meta["datasets"].append(entry)
    db.model_inputs.docs[HYDRO] = build_envelope(meta)
    from app.wbm_init import model_input
    tree_browse.reset()
    model_input.reset()  # what was read of the input (its listing) before the descriptor was added

    after = served(api, version="26.10.0", ids=LINKED)["ConnectivityNetwork"]
    assert after["switch_on"] is True, after["switch_on_reason"]
    (candidate,) = after["candidates"]
    assert candidate["value"] == TRANSFERS and candidate["kind"] == "block" and candidate["linked"] is False

    # and a table with no column for a name the block gives makes it refused again, saying why
    bucket.put(root + "dams/transfers.csv", "ID,Use,FromLongitude,FromLat,ToLon,ToLat\n1,1,-105,41,-104,40\n")
    tree_browse.reset()
    model_input.reset()
    again = served(api, version="26.10.0", ids=LINKED)["ConnectivityNetwork"]
    assert again["switch_on"] is False and "no column for FromLon (FromLon)" in again["switch_on_reason"]


def relabelled(db, bucket, extra: dict[str, str] | None = None, units: dict[str, str] | None = None) -> None:
    """The Crops input of the catalogue with some of its descriptors given other subcategories (`extra`: the init's file name ->
    label), and for some a Units line (`units`), as a model input that published such descriptors would be."""
    bucket.add_model_input("fbf1305f")
    meta = copy.deepcopy(published("fbf1305f"))
    for entry in meta["datasets"]:
        name = entry["init"].rsplit("/", 1)[-1]
        if name in (extra or {}):
            entry["subcategory"] = extra[name]
        if name in (units or {}):
            key = f"model-inputs/{CROPS}/{entry['init']}"
            bucket.put(key, bucket.objects[key].decode().replace("'fraction'", f"'{units[name]}'"))
            entry["unit"] = units[name]
    db.model_inputs.docs[CROPS] = build_envelope(meta)


@pytest.mark.parametrize(
    "path, label, descriptor, units, reason",
    [
        ("MT_LAI", "Leaf area index", "crop_area_fraction.init", {"crop_area_fraction.init": "m2/m2"}, "The repository has no 'Leaf area index' dataset yet."),
        ("openWaterEvap", "Open water evaporation", "rice_percolationRate.init", {"rice_percolationRate.init": "mm/day"}, "The repository has no 'Open water evaporation' dataset yet."),
        ("openWater", "Land cover index", "crop_area_fraction.init", None, "The repository has no 'Land cover index' dataset yet."),
        ("LandCover", "Land cover table", "MIRCA2000_average_landCoverParameters.init", None, "The repository has no usable 'Land cover table' file yet."),
        ("Springs", "Springs table", "MIRCA2000_average_landCoverParameters.init", None, "The repository has no usable 'Springs table' file yet."),
    ],
)
def test_a_module_the_category_list_now_names_is_offered_when_a_descriptor_of_its_label_is_published(
    api, bucket, db, catalogue, path, label, descriptor, units, reason
):
    """MT_LAI, openWaterEvap, openWater, LandCover and Springs each read one label of the category list; none of the
    published descriptors carries it, so each is refused in plain words, and a descriptor that does turns it on."""
    refused = served(api, version="26.10.0", ids=LINKED)[path]
    assert refused["switch_on"] is False and refused["switch_on_reason"] == reason
    relabelled(db, bucket, {descriptor: label}, units)
    fields = served(api, version="26.10.0", ids=LINKED)
    offered = fields[path]
    assert offered["switch_on"] is True, offered["switch_on_reason"]
    holder = fields["openWater.MaskDataset"] if path == "openWater" else offered  # the candidates sit on the child here
    assert holder["candidates"] and all(c["model_input"]["id"] == CROPS and c["linked"] is False for c in holder["candidates"])


def test_aquifers_says_what_data_and_what_value_it_lacks(api, bucket, db, catalogue):
    """The type has no WBM default, so the module stays refused whatever the data; the data reason comes first, and is
    gone once a parameter table of the label is published."""
    reason = served(api, version="26.10.0", ids=LINKED)["Aquifers"]["switch_on_reason"]
    assert reason == (
        "The repository has no usable 'Aquifer parameter table' file yet. "
        "Aquifer type (Aquifers.Type) has no default value in WBM, so the wizard cannot start it."
    )
    relabelled(db, bucket, {"MIRCA2000_average_landCoverParameters.init": "Aquifer parameter table"})
    module = served(api, version="26.10.0", ids=LINKED)["Aquifers"]
    assert module["switch_on"] is False
    assert module["switch_on_reason"] == "Aquifer type (Aquifers.Type) has no default value in WBM, so the wizard cannot start it."
