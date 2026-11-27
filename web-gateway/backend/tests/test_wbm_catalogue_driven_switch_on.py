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
        "no 'Per capita industrial water demand' dataset and no usable 'Livestock water use' table yet."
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


def test_a_module_that_reads_data_the_categories_have_no_label_for_says_so(api, bucket, catalogue):
    fields = served(api, version="26.10.0", ids=LINKED)
    for path in ("MT_LAI", "openWaterEvap", "openWater", "Springs", "LandCover"):
        reason = fields[path]["switch_on_reason"]
        assert fields[path]["switch_on"] is False and "dataset categories have no label for yet" in reason, path
