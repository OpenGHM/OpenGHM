"""WBM 26.10.0 code shape (ADR 0051): a ``lib_dir/`` beside ``model/`` and ``utilities/``, no
``gdal_test_files/``, no symlinks in the published tree."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path

import pytest

from openghm import code as wbm_code, code_publish as cp, fetch, spec
from openghm import spool as spool_mod
from test_code import needs_shell, shell_recipe
from test_code_basis import listed  # noqa: F401  (a fixture)
from test_code_publish import PREFIX, WBM_PL, go, keys, make_tree
from test_publish import REG, FakeS3, Store, _no_backoff  # noqa: F401  (the fixture is autouse)

V3 = {
    "model/wbm.pl": (WBM_PL, 0o755),
    "model/WBM.conf": (b"spool_dir => '/wbm/WBM_spool/'\n", 0o644),
    "model/_Inline/lib/auto/x.so": (b"\x7fELF", 0o555),
    "utilities/build_spool.pl": (b"#!/usr/bin/perl\n", 0o755),
    "utilities/tool.sh": (b"echo\n", 0o644),
    "lib_dir/RIMS.pm": (b"1;\n", 0o644),
    "lib_dir/RIMS/WBM.pm": (b"1;\n", 0o664),
    "lib_dir/RIMS/DataSet.pm": (b"1;\n", 0o775),     # executable in the source, as in the release
}
BACKUPS = Path(__file__).resolve().parents[4] / "scratch" / "2026-11-wbm-code-backup"


@pytest.fixture
def store():
    s = Store()
    yield s
    s.close()


def v3_tree(tmp_path: Path, name="v3") -> Path:
    return make_tree(tmp_path / name, V3)


# ── the tree hash ─────────────────────────────────────────────────────────────


@pytest.mark.parametrize("version, pinned", [
    ("22.1.1", "f210a78bd43a870cfdde3c0b80c293134fb2a40dc45128688d23a9dfc2014eec"),
    ("23.9.0", "664c291d7a5b98d5587d63b20f0e288fffa7f175d1e389068bfae2f445515190"),
])
def test_a_tree_without_lib_dir_hashes_as_the_published_versions_do(version, pinned):
    root = BACKUPS / version
    if not root.is_dir():
        pytest.skip("the code backup is not in this checkout")
    assert (root / "TREEHASH").read_text().strip() == pinned
    assert wbm_code.tree_hash(root) == pinned
    assert wbm_code.tree_hash(root, with_gdal=True) == pinned


def test_lib_dir_is_part_of_the_hash_and_optional(tmp_path):
    tree = v3_tree(tmp_path)
    full = wbm_code.tree_hash(tree)
    sums = wbm_code.code_file_hashes(tree)
    assert {r for r in sums if r.startswith("lib_dir/")} == {"lib_dir/RIMS.pm", "lib_dir/RIMS/WBM.pm",
                                                             "lib_dir/RIMS/DataSet.pm"}
    assert wbm_code.tree_hash_of_sums(sums) == full
    (tree / "lib_dir" / "RIMS.pm").write_bytes(b"2;\n")
    assert wbm_code.tree_hash(tree) != full
    # without the directory the tree is still code, and it is another hash
    for p in sorted((tree / "lib_dir").rglob("*"), reverse=True):
        p.rmdir() if p.is_dir() else p.unlink()
    (tree / "lib_dir").rmdir()
    assert wbm_code.tree_hash(tree) not in (full,)
    assert not any(r.startswith("lib_dir/") for r in wbm_code.code_file_hashes(tree))


@needs_shell
def test_lib_dir_agrees_with_the_shell_recipe(tmp_path):
    import subprocess
    import shutil
    tree = v3_tree(tmp_path)
    sha = next(c for c in (["sha256sum"], ["shasum", "-a", "256"]) if shutil.which(c[0]))
    cmd = ("find model utilities lib_dir -type f -not -path '*/_Inline/*' -print0 | LC_ALL=C sort -z "
           f"| xargs -0 {' '.join(sha)} | {' '.join(sha)}")
    out = subprocess.run(["sh", "-c", cmd], cwd=str(tree), stdout=subprocess.PIPE, check=True,
                         universal_newlines=True).stdout.split()[0]
    assert wbm_code.tree_hash(tree) == out
    assert shell_recipe(tree) != out        # the recipe of ADR 0032 alone names no lib_dir


def test_the_snapshot_checks_hash_lib_dir_too(tmp_path):
    from test_spec import SNAPSHOT_EXAMPLE
    import copy
    import json
    tree = v3_tree(tmp_path)
    for d in ("wbm_init", "wbm_output"):
        (tree / d).mkdir()
    doc = copy.deepcopy(SNAPSHOT_EXAMPLE)
    doc["uses"]["modelCode"]["treeHash"] = wbm_code.tree_hash(tree)
    (tree / "metadata.json").write_text(json.dumps(doc))
    assert spec.check_code(tree, doc).ok
    (tree / "lib_dir" / "RIMS.pm").write_bytes(b"changed")
    assert not spec.check_code(tree, doc).ok
    # no gdal_test_files/ and a lib_dir/: the layout is complete
    assert spec.validate_layout(tree, spec="snapshot-spec").ok


def test_the_spool_variant_covers_lib_dir(tmp_path):
    snap = tmp_path / "snap"
    sums = {"model/wbm.pl": "a" * 64, "utilities/t": "b" * 64}
    def write(extra):
        (snap).mkdir(exist_ok=True)
        (snap / "SHA256SUMS").write_text("".join(f"{h}  ./{r}\n" for r, h in {**sums, **extra}.items()))
        return spool_mod._code_sha256(str(snap))
    without = write({})
    # a tree without lib_dir/ keeps the variant it always had
    assert without == hashlib.sha256(f"{'a' * 64}  model/wbm.pl\n{'b' * 64}  utilities/t".encode()).hexdigest()
    with_lib = write({"lib_dir/RIMS.pm": "c" * 64})
    assert with_lib != without


# ── publish ───────────────────────────────────────────────────────────────────


def test_publish_a_v3_shaped_tree(tmp_path, store):
    tree = v3_tree(tmp_path)
    result, _ = go(tree, store)
    assert result.tree_hash == wbm_code.tree_hash(tree)
    assert not any("gdal_test_files" in k for k in keys(store))
    pub_keys = set(keys(store))
    for rel in V3:
        assert PREFIX + rel in pub_keys
    sums = fetch.parse_sums(store.objects[PREFIX + "SHA256SUMS"].body.decode())
    assert set(sums) == set(V3)
    assert wbm_code.tree_hash_of_sums(sums) == result.tree_hash
    # every executable is 0755, the rest keep their mode
    from openghm import publish as pub
    modes = {r: pub.ObjectInfo(0, meta=store.objects[PREFIX + r].meta).mode for r in V3}
    assert modes["lib_dir/RIMS/DataSet.pm"] == 0o755
    assert modes["model/_Inline/lib/auto/x.so"] == 0o755
    assert modes["lib_dir/RIMS/WBM.pm"] == 0o664 and modes["utilities/tool.sh"] == 0o644
    assert sorted(r for r, _o, _n in result.mode_fixes) == ["lib_dir/RIMS/DataSet.pm", "model/_Inline/lib/auto/x.so"]


def test_a_v3_archive_root_needs_only_model_and_utilities(tmp_path, store):
    bare = make_tree(tmp_path / "bare", {k: v for k, v in V3.items() if not k.startswith("lib_dir/")})
    result, _ = go(bare, store)
    assert not any("lib_dir" in k for k in keys(store))
    assert result.tree_hash == wbm_code.tree_hash(bare)


def test_a_link_into_lib_dir_is_refused_and_says_what_to_do(tmp_path, store):
    tree = v3_tree(tmp_path)
    os.symlink("/wbm/lib_dir/RIMS.pm", tree / "model" / "RIMS.pm")
    with pytest.raises(cp.PublishError) as e:
        go(tree, store)
    assert e.value.code == 2 and "model/RIMS.pm" in str(e.value) and "remove the links into lib_dir" in str(e.value)
    os.remove(tree / "model" / "RIMS.pm")
    result, _ = go(tree, store)
    assert result.tree_hash == wbm_code.tree_hash(tree)


def test_lib_dir_as_a_symlink_is_refused(tmp_path, store):
    tree = make_tree(tmp_path / "t", {k: v for k, v in V3.items() if not k.startswith("lib_dir/")})
    other = make_tree(tmp_path / "other", {"RIMS.pm": (b"1;\n", 0o644)})
    os.symlink(str(other), tree / "lib_dir")
    with pytest.raises(cp.PublishError, match="lib_dir is a symlink"):
        go(tree, store)


# ── DataID_DB.csv: the Magic Table rows WBM 26.10.0 always reads (data_id_db) ──


def _run(tmp_path, *, lib_dir=True, provided=False):
    import test_code_basis as cb
    from openghm.sim import build_run
    root = cb.make_code(tmp_path)
    if lib_dir:
        (root / "gdal_test_files").rmdir()
        (root / "lib_dir").mkdir()
    if provided:
        (tmp_path / "model-inputs" / cb.MID / "DataID_DB.csv").write_text("from the input\n")
    _ctx, built = build_run(cb.opts(tmp_path), cb.code_config(tmp_path))
    return built


def _generated(built):
    return [f for f in built.generated_files if f.host_path.endswith("/data/DataID_DB.csv")]


def test_data_id_db_is_generated_with_lib_dir(tmp_path, listed):
    (gen,) = _generated(_run(tmp_path))
    assert gen.host_path == str(tmp_path / "out/sim1/data/DataID_DB.csv")
    lines = gen.content.split("\n")
    assert len(lines) == 4 and lines[3] == ""
    assert lines[0].startswith("Code_Name\tData_Cube\t") and lines[0].endswith("\tWMS\tNotes")
    assert len(lines[0].split("\t")) == 36
    assert [l.split("\t")[0] for l in lines[1:3]] == ["country_6min", "riverbasinmask_207"]
    assert all(len(l.split("\t")) == 36 for l in lines[:3])
    assert "/wbm/data/masks/basin_6min_207.ascii" in lines[2]


def test_data_id_db_is_not_generated_without_lib_dir(tmp_path, listed):
    assert _generated(_run(tmp_path, lib_dir=False)) == []


def test_data_id_db_is_not_generated_when_a_model_input_has_it(tmp_path, listed):
    built = _run(tmp_path, provided=True)
    assert _generated(built) == []
    from openghm.run import stage_files
    stage_files(built)
    link = tmp_path / "out/sim1/data/DataID_DB.csv"
    assert link.is_symlink() and link.read_text() == "from the input\n"


def test_data_id_db_is_a_real_file_and_survives_a_restage(tmp_path, listed):
    from openghm.run import stage_files
    built = _run(tmp_path)
    for _ in range(2):
        stage_files(built)
        path = tmp_path / "out/sim1/data/DataID_DB.csv"
        assert path.is_file() and not path.is_symlink()
        assert path.read_text() == _generated(built)[0].content
