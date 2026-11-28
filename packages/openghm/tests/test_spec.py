"""openghm.spec — validating a document and a folder against a published spec.

Positive cases use the real examples under ``schemas/*/examples/`` (the same
files the schemas themselves are checked against in the repository); negative
cases mutate a copy of one rather than hand-writing a fixture, so a failure
always points at a real, plausible mistake.
"""

from __future__ import annotations

import copy
import json

import pytest

from openghm import spec
from openghm.code import tree_hash
from openghm.errors import OpenghmError

SNAPSHOT_EXAMPLE = json.loads(
    (spec.schemas_root() / "snapshot-spec" / "examples" / "wbm_storage_v2.0.0.json").read_text()
)
MODEL_INPUT_EXAMPLE = json.loads(
    (spec.schemas_root() / "model-input-spec" / "examples" / "climate_merra2.json").read_text()
)

SNAPSHOT_LAYOUT_DIRS = [
    "model", "utilities", "wbm_init", "gdal_test_files", "wbm_output",
]
MODEL_INPUT_LAYOUT_DIRS = ["data_init"]


def _make_snapshot_folder(tmp_path):
    for d in SNAPSHOT_LAYOUT_DIRS:
        (tmp_path / d).mkdir()
    # real code to hash, and a metadata.json that pins exactly it (ADR 0032)
    (tmp_path / "model" / "wbm.pl").write_text("print 1;\n")
    (tmp_path / "utilities" / "tool.pl").write_text("print 2;\n")
    doc = copy.deepcopy(SNAPSHOT_EXAMPLE)
    doc["uses"]["modelCode"]["treeHash"] = tree_hash(tmp_path)
    (tmp_path / "metadata.json").write_text(json.dumps(doc))
    return tmp_path


def _make_model_input_folder(tmp_path):
    for d in MODEL_INPUT_LAYOUT_DIRS:
        (tmp_path / d).mkdir()
    (tmp_path / "metadata.json").write_text(json.dumps(MODEL_INPUT_EXAMPLE))
    return tmp_path


# ---- current_version ---------------------------------------------------------


def test_current_version():
    assert spec.current_version("snapshot-spec") == "1.0.0"
    assert spec.current_version("model-input-spec") == "1.0.0"


def test_unknown_spec_raises():
    with pytest.raises(OpenghmError, match="unknown spec"):
        spec.current_version("bogus-spec")


def test_missing_schemas_says_the_install_is_broken(monkeypatch, tmp_path):
    # An install whose schemas/ is absent (the symlink dangling under pip < 21.3)
    # must fail loudly and name the fix, not with a bare FileNotFoundError.
    monkeypatch.setattr(spec, "schemas_root", lambda: tmp_path / "schemas")
    with pytest.raises(OpenghmError, match=r"broken.*upgrade pip.*in-tree-build"):
        spec.current_version("snapshot-spec")
    with pytest.raises(OpenghmError, match="broken"):
        spec.validate_document(SNAPSHOT_EXAMPLE, spec="snapshot-spec")


def test_unknown_version_raises():
    with pytest.raises(OpenghmError, match="unknown snapshot-spec version"):
        spec.validate_document(SNAPSHOT_EXAMPLE, spec="snapshot-spec", version="9.9.9")


# ---- validate_document — positive ---------------------------------------------


def test_snapshot_example_validates():
    result = spec.validate_document(SNAPSHOT_EXAMPLE, spec="snapshot-spec")
    assert result.ok, result.errors


def test_model_input_example_validates():
    result = spec.validate_document(MODEL_INPUT_EXAMPLE, spec="model-input-spec")
    assert result.ok, result.errors


def test_ref_into_common_is_actually_checked():
    """A document that satisfies everything except the shared `about` block
    (resolved via $ref into schemas/common/) must still fail — proof the ref
    is really being followed, not silently skipped."""
    bad = copy.deepcopy(SNAPSHOT_EXAMPLE)
    del bad["about"]["license"]
    result = spec.validate_document(bad, spec="snapshot-spec")
    assert not result.ok
    assert any("license" in e for e in result.errors)


def test_format_checking_is_actually_on():
    """jsonschema does not enable format checking by default — without an
    explicit format_checker, "format": "date" accepts a syntactically
    string-shaped non-date like "1980-01-00" silently. This is a regression
    test for exactly that: two records in the real model-input example
    carried it (a day-00 placeholder) until a stricter generator caught it."""
    bad = copy.deepcopy(SNAPSHOT_EXAMPLE)
    bad["simulation"]["temporalCoverage"]["start"] = "1980-01-00"
    result = spec.validate_document(bad, spec="snapshot-spec")
    assert not result.ok
    assert any("start" in e for e in result.errors)


# ---- validate_document — negative: schema shape -------------------------------


def test_missing_required_top_level_field():
    bad = copy.deepcopy(SNAPSHOT_EXAMPLE)
    del bad["slug"]
    result = spec.validate_document(bad, spec="snapshot-spec")
    assert not result.ok
    assert any("slug" in e for e in result.errors)


def test_wrong_projection_rejected():
    bad = copy.deepcopy(SNAPSHOT_EXAMPLE)
    bad["simulation"]["spatialCoverage"]["projection"] = "EPSG:3408"
    result = spec.validate_document(bad, spec="snapshot-spec")
    assert not result.ok
    assert any("projection" in e for e in result.errors)


# ---- about.isBasedOn (ADR 0031) -----------------------------------------------


def _based_on(entries):
    doc = copy.deepcopy(SNAPSHOT_EXAMPLE)
    doc["about"]["isBasedOn"] = entries
    return spec.validate_document(doc, spec="snapshot-spec")


def test_is_based_on_is_accepted():
    ok = _based_on([{"kind": "snapshot", "id": "a" * 64}, {"kind": "modelInput", "id": "0" * 63 + "f"}])
    assert ok.ok, ok.errors


def test_is_based_on_is_optional():
    assert "isBasedOn" not in SNAPSHOT_EXAMPLE["about"]
    assert spec.validate_document(SNAPSHOT_EXAMPLE, spec="snapshot-spec").ok


@pytest.mark.parametrize(
    "entries, why",
    [
        ([], "empty list"),
        ([{"kind": "run", "id": "a" * 64}], "kind outside the list"),
        ([{"kind": "snapshot", "id": "a" * 63}], "id too short"),
        ([{"kind": "snapshot", "id": "A" * 64}], "id in upper case"),
        ([{"kind": "snapshot", "id": "g" * 64}], "id not hex"),
        ([{"kind": "snapshot"}], "no id"),
        ([{"id": "a" * 64}], "no kind"),
        ([{"kind": "snapshot", "id": "a" * 64, "note": "x"}], "extra property"),
    ],
)
def test_is_based_on_malformed_is_rejected(entries, why):
    result = _based_on(entries)
    assert not result.ok, why
    assert any("isBasedOn" in e for e in result.errors), result.errors


def test_is_based_on_is_accepted_by_the_model_input_spec_too():
    doc = copy.deepcopy(MODEL_INPUT_EXAMPLE)
    doc["about"]["isBasedOn"] = [{"kind": "modelInput", "id": "b" * 64}]
    assert spec.validate_document(doc, spec="model-input-spec").ok
    doc["about"]["isBasedOn"] = [{"kind": "modelInput", "id": "b"}]
    assert not spec.validate_document(doc, spec="model-input-spec").ok


# ---- uses.modelCode (ADR 0032) ------------------------------------------------


def _model_code(mutate):
    doc = copy.deepcopy(SNAPSHOT_EXAMPLE)
    mutate(doc["uses"]["modelCode"])
    return spec.validate_document(doc, spec="snapshot-spec")


def test_the_examples_pin_their_code():
    for f in sorted((spec.schemas_root() / "snapshot-spec" / "examples").glob("*.json")):
        pin = json.loads(f.read_text())["uses"]["modelCode"]
        assert pin["name"] == "wbm" and pin["version"] and len(pin["treeHash"]) == 64, f.name


def test_a_missing_model_code_is_rejected():
    doc = copy.deepcopy(SNAPSHOT_EXAMPLE)
    del doc["uses"]["modelCode"]
    result = spec.validate_document(doc, spec="snapshot-spec")
    assert not result.ok and any("modelCode" in e for e in result.errors)


@pytest.mark.parametrize("mutate, why", [
    (lambda c: c.pop("version"), "no version"),
    (lambda c: c.pop("treeHash"), "no treeHash"),
    (lambda c: c.pop("name"), "no name"),
    (lambda c: c.__setitem__("name", "other"), "name outside the list"),
    (lambda c: c.__setitem__("version", ""), "empty version"),
    (lambda c: c.__setitem__("treeHash", "ab" * 31), "treeHash too short"),
    (lambda c: c.__setitem__("treeHash", "AB" * 32), "treeHash in upper case"),
    (lambda c: c.__setitem__("treeHash", "sha256:" + "ab" * 32), "treeHash with a prefix"),
    (lambda c: c.__setitem__("sha256", "ab" * 32), "extra property"),
])
def test_a_malformed_model_code_is_rejected(mutate, why):
    result = _model_code(mutate)
    assert not result.ok, why
    assert any("modelCode" in e for e in result.errors), result.errors


# ---- validate_document — negative: uniqueness the schema can't express -------


def test_duplicate_input_variable_role_rejected():
    bad = copy.deepcopy(SNAPSHOT_EXAMPLE)
    bad["simulation"]["inputVariables"].append(dict(bad["simulation"]["inputVariables"][0]))
    result = spec.validate_document(bad, spec="snapshot-spec")
    assert not result.ok
    assert any("duplicate role" in e for e in result.errors)


def test_the_same_model_input_linked_twice_is_rejected():
    bad = copy.deepcopy(SNAPSHOT_EXAMPLE)
    bad["uses"]["modelInputs"].append(dict(bad["uses"]["modelInputs"][0]))
    result = spec.validate_document(bad, spec="snapshot-spec")
    assert not result.ok and any("duplicate id" in e for e in result.errors), result.errors
    bad["uses"]["modelInputs"] = []
    assert not spec.validate_document(bad, spec="snapshot-spec").ok          # a snapshot links at least one


def test_duplicate_dataset_init_rejected():
    bad = copy.deepcopy(MODEL_INPUT_EXAMPLE)
    bad["datasets"].append(dict(bad["datasets"][0]))
    result = spec.validate_document(bad, spec="model-input-spec")
    assert not result.ok
    assert any("duplicate init" in e for e in result.errors)


def test_a_dataset_code_need_not_be_unique():
    doc = copy.deepcopy(MODEL_INPUT_EXAMPLE)
    doc["datasets"][1]["code"] = doc["datasets"][0]["code"]
    assert spec.validate_document(doc, spec="model-input-spec").ok


@pytest.mark.parametrize("mutate", [
    lambda d: d.pop("category"),
    lambda d: d["datasets"][0].pop("category"),
    lambda d: d["datasets"][0].pop("citation"),
    lambda d: d["datasets"][0].__setitem__("citation", ""),
])
def test_model_input_requires_category_and_citation(mutate):
    doc = copy.deepcopy(MODEL_INPUT_EXAMPLE)
    mutate(doc)
    assert not spec.validate_document(doc, spec="model-input-spec").ok


@pytest.mark.parametrize("mutate, needle", [
    (lambda d: d.__setitem__("category", "Nonsense"), "category"),
    (lambda d: d["datasets"][0].__setitem__("category", "Soil"), "differs"),
    (lambda d: d["datasets"][0].__setitem__("subcategory", "Root depth"), "subcategory"),
])
def test_model_input_category_semantics(mutate, needle):
    doc = copy.deepcopy(MODEL_INPUT_EXAMPLE)
    mutate(doc)
    result = spec.validate_document(doc, spec="model-input-spec")
    assert not result.ok and any(needle in e for e in result.errors), result.errors


def test_a_parent_subcategory_is_valid_at_any_depth():
    doc = copy.deepcopy(MODEL_INPUT_EXAMPLE)
    doc["datasets"][0]["subcategory"] = "Air temperature"  # a parent
    doc["datasets"][1]["subcategory"] = "Dewpoint temperature"  # a leaf under Humidity
    assert spec.validate_document(doc, spec="model-input-spec").ok


@pytest.mark.parametrize("category, subcategory", [
    ("Climate", "Open water evaporation"),
    ("Land cover", "Land cover index"),
    ("Land cover", "Land cover table"),
    ("Groundwater", "Aquifer parameter table"),
    ("Groundwater", "Aquifer ID map"),
    ("Groundwater", "Aquifer land surface elevation"),
    ("Groundwater", "Aquifer thickness"),
    ("Groundwater", "Springs table"),
    ("Leaf area index", None),
])
def test_the_labels_the_wbm_modules_read_are_in_the_list(category, subcategory):
    """MT_LAI, openWaterEvap, openWater, LandCover, Aquifers and Springs each read one of these labels (the
    parameter tree marks them); a descriptor that carries one validates, one under another category does not."""
    doc = copy.deepcopy(MODEL_INPUT_EXAMPLE)
    doc["category"] = category
    for dataset in doc["datasets"]:
        dataset["category"] = category
        dataset.pop("subcategory", None)
        if subcategory:
            dataset["subcategory"] = subcategory
    result = spec.validate_document(doc, spec="model-input-spec")
    assert not [e for e in result.errors if "category" in e], result.errors
    if subcategory:
        doc["category"] = "Soil"
        for dataset in doc["datasets"]:
            dataset["category"] = "Soil"
        assert any("subcategory" in e for e in spec.validate_document(doc, spec="model-input-spec").errors)


def test_category_labels_are_unique_across_the_file():
    labels = []

    def walk(nodes):
        for n in nodes:
            labels.append(n["label"])
            walk(n.get("subcategories", []))

    walk(spec.load_categories())
    assert len(labels) == len(set(labels))
    assert all(label.isascii() for label in labels)


def test_unique_roles_do_not_false_positive():
    # the real example already has >1 inputVariables entries with distinct
    # roles — validating it must not trip the duplicate check.
    assert len(SNAPSHOT_EXAMPLE["simulation"]["inputVariables"]) > 1
    result = spec.validate_document(SNAPSHOT_EXAMPLE, spec="snapshot-spec")
    assert result.ok, result.errors


# ---- validate_layout -----------------------------------------------------------


def test_layout_passes_on_a_complete_folder(tmp_path):
    folder = _make_snapshot_folder(tmp_path)
    result = spec.validate_layout(folder, spec="snapshot-spec")
    assert result.ok
    assert result.missing_required == []


def test_layout_fails_on_a_missing_required_path(tmp_path):
    folder = _make_snapshot_folder(tmp_path)
    (folder / "wbm_output").rmdir()
    result = spec.validate_layout(folder, spec="snapshot-spec")
    assert not result.ok
    assert "wbm_output/" in result.missing_required


def test_layout_does_not_require_the_input_data(tmp_path):
    # a snapshot links its model input (ADR 0015); data/ and data_init/ are not its layout
    folder = _make_snapshot_folder(tmp_path)
    assert not (folder / "data").exists() and not (folder / "data_init").exists()
    result = spec.validate_layout(folder, spec="snapshot-spec")
    assert result.ok and "data/" not in result.missing_required and "data_init/" not in result.missing_required


def test_layout_does_not_require_optional_paths(tmp_path):
    # SHA256SUMS is optional — no staged snapshot has one (snapshot-layout.md)
    folder = _make_snapshot_folder(tmp_path)
    result = spec.validate_layout(folder, spec="snapshot-spec")
    assert result.ok


# ---- validate_folder — the combined check --------------------------------------


def test_validate_folder_both_halves_pass(tmp_path):
    folder = _make_snapshot_folder(tmp_path)
    result = spec.validate_folder(folder, spec="snapshot-spec")
    assert result.ok
    assert result.document.ok and result.layout.ok


def test_validate_folder_reports_both_halves_independently(tmp_path):
    """A folder can fail one half and pass the other — the two must not be
    collapsed into a single message (ADR 0006: two files, two kinds of check)."""
    folder = _make_snapshot_folder(tmp_path)
    (folder / "wbm_init").rmdir()
    bad_meta = copy.deepcopy(SNAPSHOT_EXAMPLE)
    del bad_meta["about"]["license"]
    (folder / "metadata.json").write_text(json.dumps(bad_meta))

    result = spec.validate_folder(folder, spec="snapshot-spec")
    assert not result.ok
    assert not result.document.ok
    assert not result.layout.ok
    assert "wbm_init/" in result.layout.missing_required
    assert any("license" in e for e in result.document.errors)


def test_validate_folder_compares_the_code_with_the_pin(tmp_path):
    folder = _make_snapshot_folder(tmp_path)
    result = spec.validate_folder(folder, spec="snapshot-spec")
    assert result.code is not None and result.code.ok
    assert result.code.tree_hash == result.code.pinned == tree_hash(folder)


def test_validate_folder_fails_on_code_that_is_not_the_pinned_code(tmp_path):
    folder = _make_snapshot_folder(tmp_path)
    pinned = tree_hash(folder)
    (folder / "model" / "wbm.pl").write_text("print 'changed';\n")
    result = spec.validate_folder(folder, spec="snapshot-spec")
    assert not result.ok
    # the other halves are fine: it is the code that fails
    assert result.document.ok and result.layout.ok and not result.code.ok
    assert result.code.pinned == pinned and result.code.tree_hash == tree_hash(folder) != pinned
    assert pinned in result.code.message and result.code.tree_hash in result.code.message


def test_validate_folder_leaves_inline_out_of_the_code(tmp_path):
    folder = _make_snapshot_folder(tmp_path)
    (folder / "model" / "_Inline" / "lib").mkdir(parents=True)
    (folder / "model" / "_Inline" / "lib" / "x.so").write_bytes(b"compiled at run time")
    assert spec.validate_folder(folder, spec="snapshot-spec").ok


def test_validate_folder_has_no_code_check_without_the_code_or_a_valid_document(tmp_path):
    folder = _make_snapshot_folder(tmp_path)
    (folder / "model" / "wbm.pl").unlink()
    (folder / "model").rmdir()
    result = spec.validate_folder(folder, spec="snapshot-spec")
    assert result.code is None and not result.ok and "model/" in result.layout.missing_required
    (tmp_path / "second").mkdir()
    folder = _make_snapshot_folder(tmp_path / "second")
    bad = json.loads((folder / "metadata.json").read_text())
    del bad["uses"]["modelCode"]
    (folder / "metadata.json").write_text(json.dumps(bad))
    result = spec.validate_folder(folder, spec="snapshot-spec")
    assert not result.document.ok and result.code is None
    assert any("modelCode" in e for e in result.document.errors)


def test_validate_folder_missing_metadata_json(tmp_path):
    folder = _make_snapshot_folder(tmp_path)
    (folder / "metadata.json").unlink()
    result = spec.validate_folder(folder, spec="snapshot-spec")
    assert not result.ok
    assert not result.document.ok
    assert any("not found" in e for e in result.document.errors)
    # metadata.json is itself in layout's required list, so both halves catch
    # this — consistent, not a conflict: each reports the same absence through
    # its own lens (the document check by path, the layout check by name).
    assert not result.layout.ok
    assert "metadata.json" in result.layout.missing_required


def test_validate_folder_invalid_json(tmp_path):
    folder = _make_snapshot_folder(tmp_path)
    (folder / "metadata.json").write_text("{not valid json")
    result = spec.validate_folder(folder, spec="snapshot-spec")
    assert not result.ok
    assert any("not valid JSON" in e for e in result.document.errors)


def test_model_input_folder_validates(tmp_path):
    folder = _make_model_input_folder(tmp_path)
    result = spec.validate_folder(folder, spec="model-input-spec")
    assert result.code is None
    assert result.ok, (result.document.errors, result.layout.missing_required if result.layout else None)


# ---- "unknown" — runtime.execution's observation fields only -----------------


@pytest.mark.parametrize(
    "field", ["cores", "elapsedWalltime", "startedAt", "finishedAt", "slurmJobId"]
)
def test_unknown_validates_in_each_execution_observation_field(field):
    doc = copy.deepcopy(SNAPSHOT_EXAMPLE)
    doc["runtime"]["execution"][field] = "unknown"
    result = spec.validate_document(doc, spec="snapshot-spec")
    assert result.ok, result.errors


def test_unknown_rejected_in_execution_cluster():
    bad = copy.deepcopy(SNAPSHOT_EXAMPLE)
    bad["runtime"]["execution"]["cluster"] = "unknown"
    result = spec.validate_document(bad, spec="snapshot-spec")
    assert not result.ok
    assert any("cluster" in e for e in result.errors)


def test_unknown_rejected_in_simulation_temporal_coverage_start():
    bad = copy.deepcopy(SNAPSHOT_EXAMPLE)
    bad["simulation"]["temporalCoverage"]["start"] = "unknown"
    result = spec.validate_document(bad, spec="snapshot-spec")
    assert not result.ok
    assert any("start" in e for e in result.errors)


def test_unknown_rejected_in_uses_container_digest():
    bad = copy.deepcopy(SNAPSHOT_EXAMPLE)
    bad["uses"]["container"]["digest"] = "unknown"
    result = spec.validate_document(bad, spec="snapshot-spec")
    assert not result.ok
    assert any("digest" in e for e in result.errors)


@pytest.mark.parametrize(
    "path",
    [("runtime", "generatedAt"), ("about", "datePublished"), ("uses", "container", "https")],
)
def test_unknown_rejected_in_formatted_fields(path):
    # "date-time" and "uri" are only checked when rfc3339-validator and
    # rfc3986-validator are installed; this fails if they are not.
    bad = copy.deepcopy(SNAPSHOT_EXAMPLE)
    node = bad
    for key in path[:-1]:
        node = node[key]
    node[path[-1]] = "unknown"
    result = spec.validate_document(bad, spec="snapshot-spec")
    assert not result.ok
    assert any(path[-1] in e for e in result.errors)
