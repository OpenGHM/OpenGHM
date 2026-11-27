"""Switching "Source water tracking by land area" (`Runoff_mask`, polygon form) on, with its columns chosen from the
header of the polygon table: the decision, the model parameters that serve the columns, the save, the checks before a
submit, and a draft through the routes.

The inputs are the recorded ones (`tests/s3_fake.py`); the Masks input holds the real `state.txt` (a tab-separated
table: Min, Max, red, green, blue, name). A new snapshot draft (a WBM code basis) has no polygons chosen, so the
module is switched on with the polygon pair and its two columns in one save; Wyoming has the module on already.
"""

from __future__ import annotations

import asyncio

import pytest

from app.models.job import CodeBasis
from app.services import draft_basis, model_parameters, tree_browse
from app.wbm_init import cross_rules, model_input, tree, validate

from model_input_docs import published
from s3_fake import MODEL_INPUTS, FakeBucket
from test_code_basis import (  # noqa: F401  (fixtures and helpers shared with the code-basis tests)
    alice,
    api,
    draft,
    manifest_served,
    patch,
)
from test_wbm_cross_rules import defaults, snapshot_of
from test_wbm_dataset_choices import catalogue_of

MASKS = MODEL_INPUTS["16260387"]
MASK, TABLE = "/wbm/data/masks/state_6min.ascii", "/wbm/data/masks/state.txt"
COLUMNS = ["Min", "Max", "red", "green", "blue", "name"]
ON = {
    "Runoff_mask.maskFile": MASK, "Runoff_mask.attFile": TABLE,
    "Runoff_mask.colID": "Min", "Runoff_mask.colName": "name",
}


@pytest.fixture
def bucket(monkeypatch) -> FakeBucket:
    model_input.reset()
    tree_browse.reset()
    fake = FakeBucket().install(monkeypatch)
    for prefix in MODEL_INPUTS:
        fake.add_model_input(prefix)
    yield fake
    model_input.reset()
    tree_browse.reset()


@pytest.fixture
def catalogue(db):
    from app.models.repository import build_envelope

    for prefix in MODEL_INPUTS:
        db.model_inputs.docs[MODEL_INPUTS[prefix]] = build_envelope(published(prefix))


def run(coro):
    return asyncio.run(coro)


def new_draft(version: str = "23.9.0", entries=None) -> model_parameters.Loaded:
    """What a new snapshot draft on `version` reads: the composed base, the draft's list of model inputs empty, the
    catalogue as published (or `entries`)."""
    loaded = model_parameters.load_code(version)
    snapshot = draft_basis.snapshot_of(CodeBasis(name="wbm", version=version))
    return run(
        model_parameters.with_choices(
            snapshot, draft_basis.NO_SNAPSHOT_ID, loaded, catalogue_of() if entries is None else entries, []
        )
    )


def wyoming() -> model_parameters.Loaded:
    snapshot_id, doc, loaded = snapshot_of("wyoming")
    return run(model_parameters.with_choices(doc, snapshot_id, loaded, catalogue_of()))


def check(loaded, custom):
    return validate.validate(custom, loaded.resolved, loaded.values, (), loaded.choices, None)


def served(loaded) -> dict:
    def walk(nodes):
        for n in nodes:
            yield n
            yield from walk(n.get("children", []))

    groups = tree.render(loaded.resolved, loaded.values, loaded.choices)
    return {n["path"]: n for n in walk(groups) if "path" in n}


def add_city_polygons(bucket, table: bytes) -> tuple:
    """A second polygon set in the Masks input, `city`, with `table` as its attribute table: its descriptor, its
    files (and their lines in the input's SHA256SUMS, which several linked inputs find a file by) and its entry in
    the metadata. Returns the catalogue with that metadata."""
    import json

    root = f"model-inputs/{MASKS}/"
    meta = {**published("16260387"), "datasets": [
        *published("16260387")["datasets"],
        {"code": "city", "init": "data_init/masks/city.init", "category": "Masks", "name": "Cities"},
    ]}
    files = {
        "data_init/masks/city.init": "{\nCode_Name\t=> 'city',\nFile_Path\t=> '/wbm/data/masks/city.asc;/wbm/data/masks/city.csv',\ncategory\t=> 'Masks'\n}\n",
        "masks/city.asc": b"x",
        "masks/city.csv": table,
        "metadata.json": json.dumps(meta),
    }
    sums = bucket.objects[root + "SHA256SUMS"].decode()
    for name, data in files.items():
        bucket.put(root + name, data)
        sums += f"{'0' * 64}  {name}\n"
    bucket.put(root + "SHA256SUMS", sums)
    return tuple((i, meta if i == MASKS else d) for i, d in catalogue_of())


def without_masks():
    return tuple((i, d) for i, d in catalogue_of() if i != MASKS)


# ---- the decision -------------------------------------------------------------------------------


def test_the_module_needs_its_polygon_files_and_its_columns_to_be_switched_on():
    needs = tree.switch_on_requirements("23.9.0")["Runoff_mask"]
    assert needs == ("Runoff_mask.maskFile", "Runoff_mask.attFile", "Runoff_mask.colID", "Runoff_mask.colName")
    # a module's own requirements stay those of every form
    assert tree.module_requirements("23.9.0")["Runoff_mask"] == ("Runoff_mask.colID", "Runoff_mask.colName")
    # a module with no `switch_on_form` is not changed by it
    assert tree.switch_on_requirements("23.9.0")["Irrigation"] == tree.module_requirements("23.9.0")["Irrigation"]


def test_a_new_snapshot_can_switch_the_module_on_when_the_catalogue_has_a_polygon_set(bucket):
    loaded = new_draft()
    assert tree.switch_on_decisions(loaded.resolved, loaded.values, loaded.choices)["Runoff_mask"] == tree.SwitchOn(True)


def test_without_a_polygon_set_in_the_catalogue_the_module_is_not_offered_and_the_reason_says_so(bucket):
    loaded = new_draft(entries=without_masks())
    decision = tree.switch_on_decisions(loaded.resolved, loaded.values, loaded.choices)["Runoff_mask"]
    assert decision.offered is False
    assert "Polygon ID raster (Runoff_mask.maskFile, no usable file labelled 'Masks')" in decision.reason
    assert "Polygon attribute file (Runoff_mask.attFile, no usable file labelled 'Masks')" in decision.reason
    assert "a column of a table the model inputs do not have, or whose header cannot be read" in decision.reason


def test_a_polygon_table_whose_header_wbm_cannot_read_keeps_the_module_off(bucket):
    bucket.put(f"model-inputs/{MASKS}/masks/state.txt", b"\xef\xbb\xbfMin\tname\n1\tAlabama\n")  # a byte-order mark
    loaded = new_draft()
    decision = tree.switch_on_decisions(loaded.resolved, loaded.values, loaded.choices)["Runoff_mask"]
    assert decision.offered is False
    assert "whose header cannot be read: ID column (Runoff_mask.colID, " in decision.reason
    assert "it holds a character that is not ASCII" in decision.reason
    assert served(loaded)["Runoff_mask.colID"]["editable"] is False


def test_the_model_input_could_not_be_read_so_nothing_is_offered(bucket):
    loaded = new_draft()
    assert tree.switch_on_decisions(loaded.resolved, loaded.values, None)["Runoff_mask"].offered is False


# ---- what the model parameters serve ------------------------------------------------------------


def test_a_new_snapshot_serves_the_pair_and_the_columns_of_each_table_it_may_choose(bucket):
    fields = served(new_draft())
    ident, name = fields["Runoff_mask.colID"], fields["Runoff_mask.colName"]
    for field in (ident, name):
        assert field["type"] == "column" and field["required"] is True and field["editable"] is True
        assert field["column_of"] == "Runoff_mask.attFile"
        assert field["table_columns"] == {TABLE: {"names": COLUMNS, "note": None}}
        assert field["column_table"] is None  # no polygons chosen yet: the draft chooses them first
        assert field["current"] is None and field["candidates"] is None
    assert [c["value"] for c in fields["Runoff_mask.attFile"]["candidates"]] == [TABLE]
    assert [c["value"] for c in fields["Runoff_mask.maskFile"]["candidates"]] == [MASK]
    # the other column fields of the tree do not name a table to choose from
    assert fields["Reservoirs.ID"]["column_of"] is None and fields["Reservoirs.ID"]["table_columns"] is None


def test_without_the_model_inputs_read_no_column_is_served(bucket):
    loaded = new_draft()
    rendered = {
        n["path"]: n for g in tree.render(loaded.resolved, loaded.values, None) for n in _walk(g) if "path" in n
    }
    assert rendered["Runoff_mask.colID"]["table_columns"] is None and rendered["Runoff_mask.colID"]["editable"] is False


def _walk(node):
    yield node
    for child in node.get("children", []):
        yield from _walk(child)


def test_a_module_that_is_on_serves_the_columns_of_the_table_it_reads(bucket):
    loaded = wyoming()
    fields = served(loaded)
    assert loaded.values["Runoff_mask"]["colID"] == "Min"
    for path in ("Runoff_mask.colID", "Runoff_mask.colName"):
        assert fields[path]["editable"] is True and fields[path]["column_table"] == TABLE
        assert fields[path]["table_columns"][TABLE]["names"] == COLUMNS
    assert fields["Runoff_mask.colID"]["current"] == "Min" and fields["Runoff_mask.colName"]["current"] == "name"


def test_a_column_of_a_module_the_snapshot_cannot_switch_on_is_not_chosen(bucket):
    loaded = new_draft(entries=without_masks())
    field = served(loaded)["Runoff_mask.colID"]
    assert field["editable"] is False and field["table_columns"] is None


# ---- the save -----------------------------------------------------------------------------------


def test_a_save_switches_the_module_on_with_the_pair_and_two_columns_of_the_table(bucket):
    assert check(new_draft(), ON) == {}
    other = {**ON, "Runoff_mask.colID": "red", "Runoff_mask.colName": "Max"}
    assert check(new_draft(), other) == {}


def test_a_column_the_table_does_not_have_is_refused_naming_the_columns_it_has(bucket):
    errors = check(new_draft(), {**ON, "Runoff_mask.colID": "Id", "Runoff_mask.colName": "Name"})
    assert set(errors) == {"Runoff_mask.colID", "Runoff_mask.colName"}
    assert errors["Runoff_mask.colID"].startswith("'Id' is not a column of ")
    assert "Its columns are: Min, Max, red, green, blue, name." in errors["Runoff_mask.colID"]
    # WBM finds a column by its name as written
    assert "Runoff_mask.colName" in check(new_draft(), {**ON, "Runoff_mask.colName": "Name"})


def test_a_column_is_a_column_of_the_table_the_same_save_chooses(bucket):
    # a table whose columns are other ones: the chosen table decides, not the base
    entries = add_city_polygons(bucket, b'"City ID","City name"\n1,Boston\n')
    loaded = new_draft(entries=entries)
    city = {
        "Runoff_mask.maskFile": "/wbm/data/masks/city.asc", "Runoff_mask.attFile": "/wbm/data/masks/city.csv",
        "Runoff_mask.colID": "City ID", "Runoff_mask.colName": "City name",
    }
    assert check(loaded, city) == {}
    stale = check(loaded, {**city, "Runoff_mask.colID": "Min"})
    assert "Its columns are: City ID, City name." in stale["Runoff_mask.colID"]


def test_a_column_is_refused_until_the_polygons_are_chosen(bucket):
    errors = check(new_draft(), {"Runoff_mask.colID": "Min"})
    assert errors["Runoff_mask.colID"] == (
        "Choose the polygons first: ID column is a column of Polygon attribute file (Runoff_mask.attFile)."
    )


def test_a_module_switched_on_without_its_polygons_or_columns_is_refused_at_the_module(bucket):
    errors = check(new_draft(), {"Runoff_mask.maskFile": MASK, "Runoff_mask.attFile": TABLE})
    assert errors["Runoff_mask"] == (
        "Source water tracking by land area is being switched on but does not set "
        "ID column (Runoff_mask.colID), Name column (Runoff_mask.colName)."
    )
    only_columns = check(new_draft(), {"Runoff_mask.colID": "Min", "Runoff_mask.colName": "name"})
    assert "Polygon ID raster (Runoff_mask.maskFile), Polygon attribute file (Runoff_mask.attFile)" in only_columns["Runoff_mask"]
    assert check(new_draft(), {**ON, "Runoff_mask.colName": ""})["Runoff_mask.colName"] == "Choose a column."


def test_the_name_column_cannot_be_the_id_column(bucket):
    same = check(new_draft(), {**ON, "Runoff_mask.colName": "Min"})
    assert list(same) == ["Runoff_mask.colName"] and "cannot be the ID column (Min)" in same["Runoff_mask.colName"]
    # also when only one of the two is set and the other is the snapshot's
    wy = check(wyoming(), {"Runoff_mask.colName": "Min"})
    assert list(wy) == ["Runoff_mask.colName"]


def test_a_column_of_a_module_that_is_on_is_chosen_among_the_columns_of_its_table(bucket):
    loaded = wyoming()
    assert check(loaded, {"Runoff_mask.colName": "red"}) == {}
    refused = check(loaded, {"Runoff_mask.colName": "nope"})
    assert "Its columns are: Min, Max, red, green, blue, name." in refused["Runoff_mask.colName"]
    # a new table in the same save: the columns are its own
    bucket.put(f"model-inputs/{MASKS}/masks/state.txt", "ID,label\n1,Alabama\n")
    model_input.reset()
    tree_browse.reset()
    loaded = wyoming()
    assert "Its columns are: ID, label." in check(loaded, {"Runoff_mask.colName": "name"})["Runoff_mask.colName"]


def test_a_column_the_snapshot_already_has_is_no_change(bucket):
    loaded = wyoming()
    assert validate.drop_unchanged({"Runoff_mask.colID": "Min", "Runoff_mask.colName": "red"}, loaded.resolved, loaded.values) == {
        "Runoff_mask.colName": "red"
    }


def test_the_other_column_fields_are_still_not_changed_here(bucket):
    loaded = wyoming()
    assert check(loaded, {"Reservoirs.ID": "x"})["Reservoirs.ID"] == "This parameter cannot be changed here."


def test_a_column_is_written_as_text(bucket):
    loaded = new_draft()
    assert validate.typed_changes(ON, loaded.resolved, loaded.values)["Runoff_mask.colID"] == "Min"


# ---- the checks before a submit -----------------------------------------------------------------


def checks_of(custom):
    snapshot_id, doc, loaded = snapshot_of("wyoming")
    return run(cross_rules.check(snapshot_id, doc, loaded, defaults(doc, custom_params=custom), catalogue_of()))


def rule_issues(**block):
    """The `runoff_mask_columns` rule on Wyoming's init with `block` set in its Runoff_mask block: a stored init the
    gateway did not check on save."""
    snapshot_id, doc, loaded = snapshot_of("wyoming")
    values = {**loaded.values, "Runoff_mask": {**loaded.values["Runoff_mask"], **block}}
    start = cross_rules.Run(loaded.code_version, loaded.resolved, values, ("dischMsk",), frozenset())

    async def go():
        source = await model_input.source_of(snapshot_id, doc)
        ctx = await cross_rules.gather_files(source, start)
        return await cross_rules._runoff_mask_columns(source, ctx)

    return run(go())


def test_wyomings_columns_are_columns_of_its_table(bucket):
    assert rule_issues() == []
    assert not [f for f in checks_of({}).findings if f.rule == "runoff_mask_columns"]


def test_a_column_not_in_the_header_is_an_error_naming_the_columns(bucket):
    (issue,) = rule_issues(colID="Id")
    assert "'Id', which is not a column of state.txt" in issue.message
    assert "The columns are: Min, Max, red, green, blue, name." in issue.message
    assert issue.paths == ("Runoff_mask.colID", "Runoff_mask.attFile")


def test_the_same_column_for_id_and_name_is_an_error(bucket):
    (issue,) = rule_issues(colName="Min")
    assert "name column of Runoff_mask is the ID column (Min)" in issue.message


def test_a_polygon_table_wbm_cannot_read_is_an_error(bucket):
    bucket.put(f"model-inputs/{MASKS}/masks/state.txt", b"Min,name,Min\n1,x,1\n")
    (issue,) = rule_issues()
    assert "WBM cannot read the polygon table state.txt" in issue.message and "twice" in issue.message


def test_a_stale_column_after_the_draft_changes_the_polygons_is_a_finding_of_the_checks(bucket):
    """The snapshot's ID and name columns are not in the table the draft chooses instead: each save of them was
    fine, together they are not."""
    entries = add_city_polygons(bucket, b"ID,label\n1,Boston\n")
    snapshot_id, doc, loaded = snapshot_of("wyoming")
    other = {"Runoff_mask.maskFile": "/wbm/data/masks/city.asc", "Runoff_mask.attFile": "/wbm/data/masks/city.csv"}
    checks = run(cross_rules.check(snapshot_id, doc, loaded, defaults(doc, custom_params=other), entries))
    found = {f.rule: f for f in checks.errors}["runoff_mask_columns"]
    assert "'Min', which is not a column of city.csv" in found.message and "'name', which is not a column" in found.message
    # choosing the columns with the polygons is fine
    right = {**other, "Runoff_mask.colID": "ID", "Runoff_mask.colName": "label"}
    assert "runoff_mask_columns" not in {
        f.rule for f in run(cross_rules.check(snapshot_id, doc, loaded, defaults(doc, custom_params=right), entries)).findings
    }


def test_a_module_that_is_off_or_a_table_that_is_not_there_is_left_to_the_other_rules(bucket):
    snapshot_id, doc, loaded = snapshot_of("v2")
    assert not [
        f for f in run(cross_rules.check(snapshot_id, doc, loaded, defaults(doc), catalogue_of())).findings
        if f.rule == "runoff_mask_columns"
    ]
    del bucket.objects[f"model-inputs/{MASKS}/masks/state.txt"]
    assert rule_issues() == []


# ---- a new snapshot draft through the routes ----------------------------------------------------


def test_a_new_snapshot_draft_saves_the_module_with_its_columns_and_the_masks_input_follows(api, db, draft, bucket, catalogue):
    served_ = api.get("/api/v1/repository/wbm-code/23.9.0/model-parameters").json()
    fields = {n["path"]: n for g in served_["groups"] for n in _walk(g) if "path" in n}
    assert fields["Runoff_mask.colName"]["table_columns"][TABLE]["names"] == COLUMNS
    module = next(n for g in served_["groups"] for n in _walk(g) if n.get("path") == "Runoff_mask" and n["kind"] == "module")
    assert module["state"] == "off" and module["switch_on"] is True and module["switch_on_reason"] is None

    params = {
        "temporal_range_start": "2001-01-01", "temporal_range_end": "2001-12-31", "variables": ["runoff"],
        "custom_params": ON,
    }
    response = patch(api, draft["id"], parameters=params)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["parameters"]["custom_params"] == ON and body["model_input_ids"] == [MASKS]

    bad = patch(api, draft["id"], parameters={**params, "custom_params": {**ON, "Runoff_mask.colID": "Id"}})
    assert bad.status_code == 422
    assert list(bad.json()["detail"]["errors"]) == ["Runoff_mask.colID"]
