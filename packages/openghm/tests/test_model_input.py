"""openghm.model_input — reading, checking and describing a model input's tree (ADR 0045)."""

from __future__ import annotations

import json

import pytest
from click.testing import CliRunner

from openghm import model_input, spec
from openghm.cli.main import cli
from openghm.errors import OpenghmError

CITE = "Gelaro et al. 2017, doi: 10.1175/JCLI-D-16-0758.1"


def init(code="x", category="Climate", subcategory=None, citation=CITE, file_path=None, extra=""):
    lines = [f"Code_Name => '{code}',"]
    if category is not None:
        lines.append(f"category => '{category}',")
    if subcategory:
        lines.append(f"subcategory => '{subcategory}',")
    if citation is not None:
        lines.append(f"citation => '{citation}',")
    if file_path:
        lines.append(f"File_Path => '{file_path}',")
    return "{\n" + "\n".join(lines) + "\n" + extra + "}\n"


def put(root, rel, text="data"):
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(text, bytes):
        p.write_bytes(text)
    else:
        p.write_text(text)


def good_tree(root):
    put(root, "climate/precip/p.init", init("p", subcategory="Precipitation",
        file_path="/wbm/data/climate/precip/_YEAR_/P._YEAR_-_MONTH_-_DAY_.nc;",
        extra="Start_Date => '1980-01-01', End_Date => '2018-12-31', Units => 'mm/day', Time_Series => 'daily',"))
    put(root, "climate/precip/2000/P.2000-01-01.nc")
    put(root, "climate/precip/2001/P.2001-12-31.nc")
    put(root, "climate/t.init", init("t", subcategory="Mean daily air temperature",
        file_path="/wbm/data/climate/t.nc",
        extra="Start_Date => '1990-01-00', End_Date => '2019-02-00', Units => '',"))
    put(root, "climate/t.nc")
    put(root, "README.md")
    put(root, "SHA256SUMS")
    put(root, "metadata.json", "{}")
    return root


def problems(root):
    return model_input.check_tree(root)


def has(probs, *needles):
    return any(all(n in p for n in needles) for p in probs)


def test_a_good_tree_has_no_problems(tmp_path):
    assert problems(good_tree(tmp_path)) == []


def test_non_ascii_is_refused(tmp_path):
    good_tree(tmp_path)
    put(root := tmp_path, "climate/t.init",
        init("t", subcategory="Precipitation", file_path="/wbm/data/climate/t.nc",
             citation="Doll " + CITE).replace("Doll", "Döll").encode("utf-8"))
    assert has(problems(root), "climate/t.init", "not ASCII")


def test_missing_category(tmp_path):
    good_tree(tmp_path)
    put(tmp_path, "climate/t.init", init("t", category=None, file_path="/wbm/data/climate/t.nc"))
    assert has(problems(tmp_path), "climate/t.init", "no category")


def test_category_not_in_the_list(tmp_path):
    good_tree(tmp_path)
    put(tmp_path, "climate/t.init", init("t", category="Weather", file_path="/wbm/data/climate/t.nc"))
    assert has(problems(tmp_path), "climate/t.init", "'Weather'")


def test_bad_subcategory(tmp_path):
    good_tree(tmp_path)
    put(tmp_path, "climate/t.init", init("t", subcategory="Root depth", file_path="/wbm/data/climate/t.nc"))
    assert has(problems(tmp_path), "climate/t.init", "subcategory 'Root depth'")


def test_missing_code_name(tmp_path):
    good_tree(tmp_path)
    put(tmp_path, "climate/t.init", "{ category => 'Climate', citation => 'doi 10.1000/abc', File_Path => '/wbm/data/climate/t.nc' }")
    assert has(problems(tmp_path), "climate/t.init", "no Code_Name")


def test_missing_citation(tmp_path):
    good_tree(tmp_path)
    put(tmp_path, "climate/t.init", init("t", citation=None, file_path="/wbm/data/climate/t.nc"))
    assert has(problems(tmp_path), "climate/t.init", "no citation")


def test_a_comment_with_a_doi_stands_for_the_citation(tmp_path):
    good_tree(tmp_path)
    comment = "See Smith 2020, https://doi.org/10.5555/abcd.1234 for details"
    put(tmp_path, "climate/t.init", init("t", citation=None, file_path="/wbm/data/climate/t.nc",
                                          extra=f"Comment => '{comment}',"))
    assert problems(tmp_path) == []
    ds = {d.init: d for d in model_input.read_datasets(tmp_path)}["climate/t.init"]
    assert ds.citation == comment


def test_a_comment_without_a_doi_does_not(tmp_path):
    good_tree(tmp_path)
    put(tmp_path, "climate/t.init", init("t", citation=None, file_path="/wbm/data/climate/t.nc",
                                          extra="Comment => 'just a description',"))
    assert has(problems(tmp_path), "no citation")


def test_keys_are_matched_case_insensitively(tmp_path):
    good_tree(tmp_path)
    put(tmp_path, "climate/t.init",
        "{ Code_Name => 't', Category => 'Climate', SubCategory => 'Precipitation', "
        "Citation => 'doi 10.1000/abc', File_Path => '/wbm/data/climate/t.nc' }")
    assert problems(tmp_path) == []


def test_mixed_categories(tmp_path):
    good_tree(tmp_path)
    put(tmp_path, "climate/t.init", init("t", category="Soil", file_path="/wbm/data/climate/t.nc"))
    assert has(problems(tmp_path), "more than one category")


def test_file_no_init_describes(tmp_path):
    good_tree(tmp_path)
    put(tmp_path, "network/n.asc")
    assert has(problems(tmp_path), "network/n.asc", "described by no .init")


def test_file_two_inits_describe_is_fine(tmp_path):
    # v1's and v2's descriptors of the MERRA-2 days both name the same files (ADR 0045)
    good_tree(tmp_path)
    put(tmp_path, "climate/t2.init", init("t2", file_path="/wbm/data/climate/t.nc"))
    assert problems(tmp_path) == []


def test_file_path_matching_nothing(tmp_path):
    good_tree(tmp_path)
    put(tmp_path, "climate/t.init", init("t", file_path="/wbm/data/climate/t.nc;/wbm/data/climate/gone.nc"))
    assert has(problems(tmp_path), "climate/t.init", "gone.nc", "matches no file")


def test_file_path_outside_the_data_prefix(tmp_path):
    good_tree(tmp_path)
    put(tmp_path, "climate/t.init", init("t", file_path="/elsewhere/t.nc"))
    assert has(problems(tmp_path), "climate/t.init", "/wbm/data/")


def test_year_month_day_stand_for_any_run_of_characters(tmp_path):
    good_tree(tmp_path)
    put(tmp_path, "climate/precip/1999/P.1999-1-1.nc")  # one-digit month and day
    assert problems(tmp_path) == []
    put(tmp_path, "climate/precip/1999/Q.1999-01-01.nc")  # a different stem is not covered
    assert has(problems(tmp_path), "Q.1999-01-01.nc", "described by no .init")


def test_exempt_files(tmp_path):
    good_tree(tmp_path)
    put(tmp_path, "readme.txt")
    put(tmp_path, "sub/readme.txt")  # a readme below the root is not exempt
    probs = problems(tmp_path)
    assert [p for p in probs if p.startswith("readme.txt")] == []
    assert has(probs, "sub/readme.txt", "no .init")


def test_an_empty_tree_is_refused(tmp_path):
    assert has(problems(tmp_path), "no .init")


# ---- derive ------------------------------------------------------------------


def manifest():
    ex = json.loads((spec.schemas_root() / "model-input-spec" / "examples" / "climate_merra2.json").read_text())
    return {"id": "a" * 64, "slug": "climate_test", "about": ex["about"],
            "coverage": {"spatialCoverage": ex["coverage"]["spatialCoverage"]}}


def test_derive_output(tmp_path):
    good_tree(tmp_path)
    doc = model_input.derive_metadata(tmp_path, manifest())
    assert doc["$schema"].endswith("/model-input-spec/metadata/1.0.0.json")
    assert doc["category"] == "Climate" and doc["id"] == "a" * 64 and doc["slug"] == "climate_test"
    assert [d["init"] for d in doc["datasets"]] == ["climate/precip/p.init", "climate/t.init"]
    p = doc["datasets"][0]
    assert p == {
        "code": "p", "init": "climate/precip/p.init", "category": "Climate", "subcategory": "Precipitation",
        "unit": "mm/day", "timeSeries": "daily",
        "temporalCoverage": {"start": "1980-01-01", "end": "2018-12-31"}, "citation": CITE,
    }
    # an empty Units is omitted; -00 days are the month's first and last day
    t = doc["datasets"][1]
    assert "unit" not in t and t["temporalCoverage"] == {"start": "1990-01-01", "end": "2019-02-28"}
    # the union of the datasets' spans
    assert doc["coverage"]["temporalCoverage"] == {"start": "1980-01-01", "end": "2019-02-28"}
    assert spec.validate_document(doc, spec="model-input-spec").ok


def test_derive_omits_the_placeholder_year_and_an_empty_union(tmp_path):
    good_tree(tmp_path)
    for rel, code, sub, fp in (("climate/precip/p.init", "p", "Precipitation", "/wbm/data/climate/precip/_YEAR_/P._YEAR_-_MONTH_-_DAY_.nc"),
                               ("climate/t.init", "t", "Mean daily air temperature", "/wbm/data/climate/t.nc")):
        put(tmp_path, rel, init(code, subcategory=sub, file_path=fp,
                                extra="Start_Date => '0000-00-00', End_Date => '0000-12-31',"))
    doc = model_input.derive_metadata(tmp_path, manifest())
    assert all("temporalCoverage" not in d for d in doc["datasets"])
    assert "temporalCoverage" not in doc["coverage"]


def test_derive_refuses_a_tree_with_problems(tmp_path):
    good_tree(tmp_path)
    put(tmp_path, "network/n.asc")
    with pytest.raises(OpenghmError, match="described by no .init"):
        model_input.derive_metadata(tmp_path, manifest())


def test_derive_needs_a_real_id(tmp_path):
    good_tree(tmp_path)
    m = manifest()
    del m["id"]
    with pytest.raises(OpenghmError, match="id"):
        model_input.derive_metadata(tmp_path, m)


# ---- the CLI -----------------------------------------------------------------


def test_cli_derive_and_validate(tmp_path):
    root = good_tree(tmp_path / "tree")
    mf = tmp_path / "manifest.json"
    mf.write_text(json.dumps(manifest()))
    out = tmp_path / "meta.json"
    r = CliRunner().invoke(cli, ["model-input", "derive", str(root), "--manifest", str(mf), "-o", str(out)])
    assert r.exit_code == 0, r.output
    (root / "metadata.json").write_text(out.read_text())
    r = CliRunner().invoke(cli, ["model-input", "validate", str(root)])
    assert r.exit_code == 0 and "tree: ok" in r.output, r.output
    r = CliRunner().invoke(cli, ["model-input", "derive", str(root), "--manifest", str(mf)])
    assert r.exit_code == 0 and json.loads(r.output)["slug"] == "climate_test"


def test_cli_validate_reports_tree_problems(tmp_path):
    root = good_tree(tmp_path / "tree")
    mf = tmp_path / "manifest.json"
    mf.write_text(json.dumps(manifest()))
    (root / "metadata.json").write_text(json.dumps(model_input.derive_metadata(root, manifest())))
    put(root, "network/n.asc")
    r = CliRunner().invoke(cli, ["model-input", "validate", str(root), "--json"])
    body = json.loads(r.output)
    assert r.exit_code == 1 and not body["ok"] and body["document"]["ok"]
    assert any("network/n.asc" in p for p in body["tree"]["problems"])


def test_cli_derive_refuses_a_bad_tree(tmp_path):
    root = good_tree(tmp_path / "tree")
    put(root, "network/n.asc")
    mf = tmp_path / "manifest.json"
    mf.write_text(json.dumps(manifest()))
    r = CliRunner().invoke(cli, ["model-input", "derive", str(root), "--manifest", str(mf)])
    assert r.exit_code == 2 and "network/n.asc" in r.output


def test_year_marker_is_the_whole_year():
    from openghm.model_input import _date
    assert _date("2000-00-00", end=False) == "2000-01-01"
    assert _date("2000-00-00", end=True) == "2000-12-31"
