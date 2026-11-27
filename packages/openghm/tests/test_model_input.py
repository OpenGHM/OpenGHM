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


def test_a_range_prefix_is_not_part_of_the_file_path(tmp_path):
    # WBM 26.10.0 glacier inits: File_Path => '(1e20,1e5):/wbm/data/...'
    good_tree(tmp_path)
    put(tmp_path, "climate/t.init", init("t", file_path="(1e20,1e5):/wbm/data/climate/t.nc"))
    assert problems(tmp_path) == []
    put(tmp_path, "climate/t.init", init("t", file_path="(1e20,1e5):/wbm/data/climate/gone.nc"))
    assert has(problems(tmp_path), "climate/t.init", "gone.nc", "matches no file")
    put(tmp_path, "climate/t.init", init("t", file_path="(1e20,1e5):/elsewhere/t.nc"))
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


# ---- derived networks (ADR 0047, 0048) ---------------------------------------------------------


def asc(ncols, nrows, rows, xll=-100.0, yll=40.0, cell=1 / 12, nodata="-9999", center=False):
    k = "center" if center else "corner"
    head = (f"ncols {ncols}\nnrows {nrows}\nxll{k} {xll}\nyll{k} {yll}\ncellsize {cell}\n"
            + (f"NODATA_value {nodata}\n" if nodata is not None else ""))
    return head + "".join(" ".join(str(v) for v in r) + "\n" for r in rows)


def lzw_encode(raw: bytes) -> bytes:
    """TIFF LZW (MSB-first, early change), for the tests only."""
    table = {bytes([i]): i for i in range(256)}
    out, state = [], {"acc": 0, "nacc": 0, "bits": 9}

    def emit(code):
        state["acc"] = (state["acc"] << state["bits"]) | code
        state["nacc"] += state["bits"]
        while state["nacc"] >= 8:
            out.append((state["acc"] >> (state["nacc"] - 8)) & 0xFF)
            state["nacc"] -= 8
        state["acc"] &= (1 << state["nacc"]) - 1

    emit(256)
    w = b""
    for b in raw:
        wc = w + bytes([b])
        if wc in table:
            w = wc
            continue
        emit(table[w])
        table[wc] = len(table) + 2
        n = len(table) + 2
        state["bits"] = 9 if n < 511 else 10 if n < 1023 else 11 if n < 2047 else 12
        w = bytes([b])
    if w:
        emit(table[w])
    emit(257)
    if state["nacc"]:
        out.append((state["acc"] << (8 - state["nacc"])) & 0xFF)
    return bytes(out)


def tiff(width, height, pixels, scale=(0.1, 0.1), tie=(-72.3, 44.2), nodata=None, lzw=False, bo="<",
         geokeys=None, bits=8):
    """A one-strip classic TIFF; ``pixels`` is a flat list of ints."""
    import struct
    code = {8: "B", 16: "H", 32: "i"}[bits]
    raw = struct.pack(bo + code * len(pixels), *pixels)
    if lzw:
        raw = lzw_encode(raw)
    shorts = [(256, width), (257, height), (258, bits), (259, 5 if lzw else 1), (262, 1), (277, 1),
              (278, height), (339, 2 if code == "i" else 1)]
    extra = [(33550, 12, 3, struct.pack(bo + "ddd", scale[0], scale[1], 0)),
             (33922, 12, 6, struct.pack(bo + "dddddd", 0, 0, 0, tie[0], tie[1], 0))]
    if geokeys:
        flat = (1, 1, 0, len(geokeys)) + tuple(x for k, v in geokeys.items() for x in (k, 0, 1, v))
        extra.append((34735, 3, len(flat), struct.pack(bo + "H" * len(flat), *flat)))
    if nodata is not None:
        b = nodata.encode() + b"\0"
        extra.append((42113, 2, len(b), b))
    n = len(shorts) + len(extra) + 2
    blob_pos = 8 + 2 + 12 * n + 4
    blobs = b""
    rows = [struct.pack(bo + "HHIH", tag, 3, 1, val) + b"\0\0" for tag, val in shorts]
    for tag, typ, count, data in extra:
        if len(data) <= 4:
            rows.append(struct.pack(bo + "HHI", tag, typ, count) + data.ljust(4, b"\0"))
        else:
            rows.append(struct.pack(bo + "HHII", tag, typ, count, blob_pos + len(blobs)))
            blobs += data
    data_off = blob_pos + len(blobs)
    rows.append(struct.pack(bo + "HHII", 273, 4, 1, data_off))
    rows.append(struct.pack(bo + "HHII", 279, 4, 1, len(raw)))
    rows.sort(key=lambda r: struct.unpack(bo + "H", r[:2])[0])
    ifd = struct.pack(bo + "H", n) + b"".join(rows) + struct.pack(bo + "I", 0)
    return (b"II" if bo == "<" else b"MM") + struct.pack(bo + "HI", 42, 8) + ifd + blobs + raw


def test_asc_network_is_described_from_its_header(tmp_path):
    from openghm.network_files import describe_network
    f = tmp_path / "n.asc"
    f.write_text(asc(3, 2, [[-9999, 1, 2], [4, -9999, -9999]], xll=-100.0, yll=40.0, cell=0.0833333333333))
    d = describe_network(f)
    assert d["cells"] == 3
    assert d["resolution"] == {"value": 5, "unit": "arc-minute"}
    assert d["spatialCoverage"] == {"northlimit": 40.1667, "southlimit": 40.0, "eastlimit": -99.75,
                                    "westlimit": -100.0, "units": "Decimal degrees", "projection": "EPSG:4326"}


def test_asc_center_corner_nodata_and_a_fine_cell(tmp_path):
    from openghm.network_files import describe_network
    f = tmp_path / "n.asc"
    f.write_text(asc(2, 1, [[7, 0]], xll=10.25, yll=20.25, cell=0.5, nodata=None, center=True))
    d = describe_network(f)
    assert d["cells"] == 2  # no NODATA_value: -9999 is assumed, and 7 and 0 are data
    assert d["spatialCoverage"]["westlimit"] == 10.0 and d["spatialCoverage"]["eastlimit"] == 11.0
    assert d["spatialCoverage"]["southlimit"] == 20.0 and d["spatialCoverage"]["northlimit"] == 20.5
    assert d["resolution"] == {"value": 30, "unit": "arc-minute"}  # whole arc-minutes win
    f.write_text(asc(1, 1, [[1]], cell=0.0123))
    assert describe_network(f)["resolution"] == {"value": 0.0123, "unit": "degree"}


def test_asc_nodata_matches_numerically(tmp_path):
    from openghm.network_files import describe_network
    f = tmp_path / "n.asc"
    f.write_text(asc(3, 1, [["-9999.0", 5, "-9999"]]))
    assert describe_network(f)["cells"] == 1


def test_asc_with_the_wrong_number_of_cells_is_refused(tmp_path):
    from openghm.network_files import describe_network
    f = tmp_path / "n.asc"
    f.write_text(asc(3, 2, [[1, 2, 3]]))
    with pytest.raises(OpenghmError, match="n.asc: the header says"):
        describe_network(f)


@pytest.mark.parametrize("lzw", [False, True])
@pytest.mark.parametrize("bo", ["<", ">"])
def test_tiff_network(tmp_path, lzw, bo):
    from openghm.network_files import describe_network
    f = tmp_path / "n.tif"
    pixels = [0, 1, 247, 247, 2, 4] * 100
    f.write_bytes(tiff(30, 20, pixels, nodata="247", lzw=lzw, bo=bo))
    d = describe_network(f)
    assert d["cells"] == 400
    assert d["resolution"] == {"value": 6, "unit": "arc-minute"}
    assert d["spatialCoverage"] == {"northlimit": 44.2, "southlimit": 42.2, "eastlimit": -69.3,
                                    "westlimit": -72.3, "units": "Decimal degrees", "projection": "EPSG:4326"}


def test_tiff_wider_samples_and_no_nodata_tag(tmp_path):
    from openghm.network_files import describe_network
    f = tmp_path / "n.tif"
    f.write_bytes(tiff(2, 2, [-9999, 3, 4, -9999], nodata="-9999", bits=32))
    assert describe_network(f)["cells"] == 2
    f.write_bytes(tiff(2, 2, [-9999, 3, 4, -9999], bits=32))
    assert describe_network(f)["cells"] == 4  # no GDAL_NODATA: every cell counts


def test_tiff_point_pixels_shift_by_half_a_cell(tmp_path):
    from openghm.network_files import describe_network
    f = tmp_path / "n.tif"
    f.write_bytes(tiff(2, 2, [1, 1, 1, 1], scale=(0.5, 0.5), tie=(10.25, 20.75), geokeys={1025: 2, 2048: 4326}))
    sc = describe_network(f)["spatialCoverage"]
    assert (sc["westlimit"], sc["eastlimit"], sc["southlimit"], sc["northlimit"]) == (10.0, 11.0, 20.0, 21.0)


def test_tiff_in_a_projected_crs_or_not_a_tiff_is_refused(tmp_path):
    from openghm.network_files import describe_network
    f = tmp_path / "n.tif"
    f.write_bytes(tiff(2, 2, [1, 1, 1, 1], geokeys={3072: 32613}))
    with pytest.raises(OpenghmError, match="projected"):
        describe_network(f)
    f.write_bytes(b"not a tiff at all")
    with pytest.raises(OpenghmError, match="not a TIFF"):
        describe_network(f)


def network_tree(root):
    good_tree(root)
    put(root, "network/net.init", init("net", file_path="/wbm/data/network/a.tif;/wbm/data/network/b.asc"))
    put(root, "network/b.asc", asc(2, 1, [[1, -9999]], cell=0.1))
    put(root, "network/a.tif", tiff(2, 2, [1, 2, 3, 4], nodata="4"))


def test_derive_fills_networks_from_the_files(tmp_path):
    network_tree(tmp_path)
    doc = model_input.derive_metadata(tmp_path, manifest())
    assert [n["file"] for n in doc["networks"]] == ["network/a.tif", "network/b.asc"]
    a, b = doc["networks"]
    assert a["resolution"] == {"value": 6, "unit": "arc-minute"}
    assert b["resolution"] == {"value": 6, "unit": "arc-minute"}
    assert "cells" not in a and "cells" not in b  # only the manifest says how many cells WBM simulates
    assert spec.validate_document(doc, spec="model-input-spec").ok


def test_a_manifest_network_adds_a_field_and_null_drops_one(tmp_path):
    network_tree(tmp_path)
    m = manifest()
    m["networks"] = [{"file": "network/a.tif", "cells": 99}, {"file": "network/b.asc", "resolution": None},
                     {"file": "network/other.nc", "cells": 5}]
    doc = model_input.derive_metadata(tmp_path, m)
    by = {n["file"]: n for n in doc["networks"]}
    assert by["network/a.tif"]["cells"] == 99 and "spatialCoverage" in by["network/a.tif"]
    assert "resolution" not in by["network/b.asc"] and "spatialCoverage" in by["network/b.asc"]
    assert by["network/other.nc"] == {"file": "network/other.nc", "cells": 5}


def test_a_tree_without_network_grids_has_no_networks_key(tmp_path):
    good_tree(tmp_path)
    assert "networks" not in model_input.derive_metadata(tmp_path, manifest())
