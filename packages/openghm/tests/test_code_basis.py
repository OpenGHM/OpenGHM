"""ADR 0050, toolkit side: a code version carries ``gdal_test_files/`` and a container pin, ``code fetch``
brings it down, and ``sim run --code`` runs it with no snapshot and an init built from ``base: "empty"``.

S3 is the in-memory bucket of ``test_publish`` (a local HTTP server and a fake ``s3cmd``); the container
runtime is never started (dry runs and staged plans only).
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest
from click.testing import CliRunner

from openghm import Config, code as wbm_code, code_publish as cp, fetch, publish as pub, spool, wbm_init
from openghm import wbm_code_manifest as wm
from openghm.cli.main import cli
from openghm.errors import OpenghmError
from openghm.run import stage_files
from openghm.sim import SubmitOptions, build_run
from openghm.types import SpoolPlan
from test_code_publish import FILES, make_tree
from test_publish import FakeS3, Store, _no_backoff  # noqa: F401  (the fixture is autouse)
from test_wbm_code_manifest import H1, H2, doc, entry

GDAL = {"gdal_test_files/probe.tif": (b"t" * 40, 0o644), "gdal_test_files/sub/aq.nc": (b"n" * 30, 0o644)}
PREFIX = "wbm-code/wbm/1.2.3/"
MID = "2" * 64
SHA_V2 = "4ef9e35b3c15f08721a165cccb15266ab812f5fa51e0266d36061e9a77f222ea"
CONTAINERS = {"manifestVersion": 1, "images": {
    "wbm-v2-lite": {"aliases": {"latest": "2.0.0"}, "versions": {"2.0.0": {
        "key": "containers/wbm-v2-lite/2.0.0/wbm-v2-lite-2.0.0.sif", "size": 3, "sha256": SHA_V2,
        "status": "current"}}}}}
PIN = {"image": "wbm-v2-lite", "version": "2.0.0", "digest": "sha256:" + SHA_V2}


@pytest.fixture
def store():
    s = Store()
    yield s
    s.close()


def tree_with_gdal(tmp_path: Path, name="src") -> Path:
    return make_tree(tmp_path / name, {**FILES, **GDAL})


def publish(src, store, **kw):
    kw.setdefault("jobs", 1)
    return cp.publish_code(str(src), base_url=store.url, client=FakeS3(store), out=lambda _l: None, **kw)


def manifest_in(store, versions, containers=True):
    store.add(wm.MANIFEST_KEY, json.dumps(doc(versions)).encode())
    if containers:
        store.add(wm.CONTAINERS_KEY, json.dumps(CONTAINERS).encode())


def served(store):
    return json.loads(store.objects[wm.MANIFEST_KEY].body)["code"]["wbm"]["versions"]


# ── gdal_test_files in the tree hash and in publish ────────────────────────────


def test_a_tree_without_the_folder_hashes_as_before_with_or_without_the_flag(tmp_path):
    tree = make_tree(tmp_path / "t")
    assert wbm_code.tree_hash(tree, with_gdal=True) == wbm_code.tree_hash(tree)


def test_the_folder_changes_only_the_code_version_hash(tmp_path):
    plain = wbm_code.tree_hash(make_tree(tmp_path / "a"))
    tree = tree_with_gdal(tmp_path, "b")
    assert wbm_code.tree_hash(tree) == plain                         # a snapshot's pin never covers it
    with_gdal = wbm_code.tree_hash(tree, with_gdal=True)
    assert with_gdal != plain
    sums = wbm_code.code_file_hashes(tree, with_gdal=True)
    assert {r for r in sums if r.startswith("gdal_test_files/")} == {"gdal_test_files/probe.tif",
                                                                    "gdal_test_files/sub/aq.nc"}
    assert wbm_code.tree_hash_of_sums(sums, with_gdal=True) == with_gdal
    assert wbm_code.tree_hash_of_sums(sums) == plain
    (tree / "gdal_test_files" / "probe.tif").write_bytes(b"other")
    assert wbm_code.tree_hash(tree, with_gdal=True) != with_gdal


def test_the_hash_with_the_folder_is_the_recipe_over_three_directories(tmp_path):
    tree = tree_with_gdal(tmp_path)
    lines = "".join(f"{hashlib.sha256(b).hexdigest()}  {p}\n"
                    for p, (b, _m) in sorted({**FILES, **GDAL}.items(), key=lambda kv: kv[0].encode())
                    if "_Inline" not in p)
    assert wbm_code.tree_hash(tree, with_gdal=True) == hashlib.sha256(lines.encode()).hexdigest()


def test_publish_takes_the_folder_from_the_source_and_the_hash_covers_it(tmp_path, store):
    tree = tree_with_gdal(tmp_path)
    res = publish(tree, store)
    assert res.tree_hash == wbm_code.tree_hash(tree, with_gdal=True)
    assert store.objects[PREFIX + "TREEHASH"].body == (res.tree_hash + "\n").encode()
    for rel, (body, _m) in GDAL.items():
        o = store.objects[PREFIX + rel]
        assert o.body == body and o.public and o.meta["sha256"] == hashlib.sha256(body).hexdigest()
    sums = fetch.parse_sums(store.objects[PREFIX + "SHA256SUMS"].body.decode())
    assert set(GDAL) <= set(sums)
    assert res.verified == len(FILES) + len(GDAL) + 2


def test_publish_takes_the_folder_from_an_option_with_the_same_result(tmp_path, store):
    tree = tree_with_gdal(tmp_path)
    inside = publish(tree, store)
    bare = make_tree(tmp_path / "bare")
    other = Store()
    try:
        outside = publish(bare, other, gdal_test_files=str(tree / "gdal_test_files"))
        assert outside.tree_hash == inside.tree_hash
        assert other.keys(PREFIX) == store.keys(PREFIX)
    finally:
        other.close()


def test_publish_refuses_the_folder_given_twice_empty_or_missing(tmp_path, store):
    tree = tree_with_gdal(tmp_path)
    with pytest.raises(pub.PublishError, match="do not also pass --gdal-test-files"):
        publish(tree, store, gdal_test_files=str(tree / "gdal_test_files"))
    (tmp_path / "empty").mkdir()
    with pytest.raises(pub.PublishError, match="holds no file"):
        publish(make_tree(tmp_path / "bare"), store, gdal_test_files=str(tmp_path / "empty"))
    with pytest.raises(pub.PublishError, match="not a directory"):
        publish(make_tree(tmp_path / "bare2"), store, gdal_test_files=str(tmp_path / "nope"))
    assert store.keys(PREFIX) == []


def test_a_tree_without_the_folder_publishes_exactly_as_before(tmp_path, store):
    tree = make_tree(tmp_path / "src")
    res = publish(tree, store)
    assert res.tree_hash == wbm_code.tree_hash(tree)
    assert not any("gdal_test_files" in k for k in store.keys(PREFIX))


def test_cli_publish_dry_run_with_the_option_and_the_hash_flag(tmp_path, store):
    tree = tree_with_gdal(tmp_path)
    bare = make_tree(tmp_path / "bare")
    r = CliRunner().invoke(cli, ["code", "publish", str(bare), "--gdal-test-files", str(tree / "gdal_test_files"),
                                 "--dry-run", "--base-url", store.url])
    assert r.exit_code == 0, r.output
    assert f"tree hash: {wbm_code.tree_hash(tree, with_gdal=True)}" in r.output
    assert "gdal_test_files/probe.tif" in r.output and "plan: 9 upload" in r.output
    h = CliRunner().invoke(cli, ["code", "hash", str(tree), "--with-gdal-test-files"])
    assert h.output.strip() == wbm_code.tree_hash(tree, with_gdal=True)
    assert CliRunner().invoke(cli, ["code", "hash", str(tree)]).output.strip() == wbm_code.tree_hash(tree)


# ── the container pin in the manifest ──────────────────────────────────────────


def test_a_manifest_with_container_pins_round_trips_in_a_fixed_order():
    m = doc({"23.9.0": entry(H2, container=PIN), "22.1.1": entry(H1, "withdrawn", reason="bad", container=PIN)},
            latest="23.9.0")
    data = wm.serialise(wm.parse(json.dumps(m)))
    text = data.decode()
    assert ('"23.9.0": {\n          "treeHash": "%s",\n          "status": "current",\n          "published": '
            '"2026-10-07",\n          "container": {\n            "image": "wbm-v2-lite",\n            "version": '
            '"2.0.0",\n            "digest": "sha256:%s"\n          }\n        }' % (H2, SHA_V2)) in text
    assert text.index('"container"', text.index('"22.1.1"')) < text.index('"reason"')
    assert wm.serialise(wm.parse(data)) == data
    assert json.loads(text) == m
    assert wm.container_of(wm.parse(data), "23.9.0") == PIN
    assert wm.container_of(wm.parse(data), "9.9.9") is None


@pytest.mark.parametrize("bad,match", [
    ({"image": "a", "version": "1"}, "exactly image, version, digest"),
    ({**PIN, "extra": 1}, "exactly image, version, digest"),
    ({**PIN, "digest": "sha256:abc"}, "container.digest"),
    ({**PIN, "digest": SHA_V2}, "container.digest"),
    ({**PIN, "image": "../x"}, "container.image"),
    ({**PIN, "version": 2}, "container.version"),
    ("wbm-v2-lite:2.0.0", "exactly image, version, digest"),
])
def test_a_bad_container_pin_is_refused_strictly(bad, match):
    with pytest.raises(wm.ManifestError, match=match):
        wm.parse(json.dumps(doc({"23.9.0": entry(container=bad)})))


def test_set_status_and_sync_keep_the_container(tmp_path, store):
    manifest_in(store, {"22.1.1": entry(H1, container=PIN)})
    store.add("wbm-code/wbm/22.1.1/TREEHASH", (H1 + "\n").encode())
    store.add("wbm-code/wbm/22.1.1/model/wbm.pl", b"x")
    assert publish(make_tree(tmp_path / "s"), store).manifest == "added"      # lists 1.2.3 beside it
    wm.set_status_command(pub.Anon(store.url), FakeS3(store), "22.1.1", "legacy", None, dry_run=False,
                          out=lambda _l: None)
    store.add("wbm-code/wbm/3.0.0/TREEHASH", (H2 + "\n").encode())
    store.add("wbm-code/wbm/3.0.0/model/wbm.pl", b"x")
    res = wm.sync(store.url, pub.Anon(store.url), FakeS3(store), dry_run=False, out=lambda _l: None)
    assert res.added == ["3.0.0"]
    v = served(store)
    assert v["22.1.1"]["container"] == PIN and v["22.1.1"]["status"] == "legacy"
    assert "container" not in v["1.2.3"] and "container" not in v["3.0.0"]


def set_container(store, version, ref, **kw):
    lines = []
    kw.setdefault("dry_run", False)
    changed = wm.set_container_command(pub.Anon(store.url), None if kw["dry_run"] else FakeS3(store), version, ref,
                                       out=lines.append, **kw)
    return changed, lines


def fails_with_2(fn, match):
    with pytest.raises(pub.PublishError, match=match) as e:
        fn()
    assert e.value.code == 2


def test_set_container_copies_the_digest_of_the_listed_image(store):
    manifest_in(store, {"22.1.1": entry(H1), "23.9.0": entry(H2)})
    changed, lines = set_container(store, "23.9.0", "wbm-v2-lite:2.0.0")
    assert changed and "before:    none" in lines and f"after:     wbm-v2-lite:2.0.0 sha256:{SHA_V2}" in lines
    v = served(store)
    assert v["23.9.0"]["container"] == PIN and "container" not in v["22.1.1"]
    assert wm.parse(store.objects[wm.MANIFEST_KEY].body)                     # still strictly valid
    changed, lines = set_container(store, "23.9.0", "wbm-v2-lite:2.0.0")     # again: a no-op
    assert not changed and any("no change" in line for line in lines)


def test_clear_container_removes_the_pin_and_a_second_clear_is_a_no_op(store):
    manifest_in(store, {"22.1.1": entry(H1), "23.9.0": entry(H2)})
    set_container(store, "23.9.0", "wbm-v2-lite:2.0.0")
    lines = []
    assert wm.clear_container_command(pub.Anon(store.url), FakeS3(store), "23.9.0", dry_run=False, out=lines.append)
    assert "container" not in served(store)["23.9.0"] and wm.parse(store.objects[wm.MANIFEST_KEY].body)
    lines = []
    assert not wm.clear_container_command(pub.Anon(store.url), FakeS3(store), "23.9.0", dry_run=False, out=lines.append)
    assert any("no change" in line for line in lines)
    fails_with_2(lambda: wm.clear_container_command(pub.Anon(store.url), FakeS3(store), "9.9.9", dry_run=False),
                 "not in wbm-code/manifest.json")


def test_set_container_refuses_an_unknown_image_version_or_ref(store):
    manifest_in(store, {"23.9.0": entry(H2)})
    before = store.objects[wm.MANIFEST_KEY].body
    fails_with_2(lambda: set_container(store, "23.9.0", "wbm-v9-lite:1.0.0"), "not in containers/manifest.json")
    fails_with_2(lambda: set_container(store, "23.9.0", "wbm-v2-lite:latest"), "not in containers/manifest.json")
    fails_with_2(lambda: set_container(store, "23.9.0", "wbm-v2-lite"), "not <image>:<version>")
    fails_with_2(lambda: set_container(store, "9.9.9", "wbm-v2-lite:2.0.0"), "not in wbm-code/manifest.json")
    assert store.objects[wm.MANIFEST_KEY].body == before
    empty = Store()
    try:
        fails_with_2(lambda: set_container(empty, "23.9.0", "wbm-v2-lite:2.0.0"), "manifest sync")
    finally:
        empty.close()


def test_set_container_dry_run_writes_nothing(store):
    manifest_in(store, {"23.9.0": entry(H2)})
    before = store.objects[wm.MANIFEST_KEY].body
    changed, lines = set_container(store, "23.9.0", "wbm-v2-lite:2.0.0", dry_run=True)
    assert changed and "dry run: nothing is written" in lines
    assert store.objects[wm.MANIFEST_KEY].body == before


def test_cli_set_container_exit_codes(store):
    manifest_in(store, {"23.9.0": entry(H2)})

    def run(*a):
        return CliRunner().invoke(cli, ["code", "set-container", *a, "--base-url", store.url, "--dry-run"])
    assert run("23.9.0", "wbm-v2-lite:2.0.0").exit_code == 0
    r = run("23.9.0", "nope:1.0.0")
    assert r.exit_code == 2 and "not in containers/manifest.json" in r.output
    assert run("9.9.9", "wbm-v2-lite:2.0.0").exit_code == 2
    assert run("23.9.0", "bad").exit_code == 2


# ── code fetch ─────────────────────────────────────────────────────────────────


@pytest.fixture
def published(tmp_path, store):
    tree = tree_with_gdal(tmp_path)
    return store, tree, publish(tree, store)


def fetch_into(store, tmp_path, ref="wbm/1.2.3", **kw):
    cfg = Config(code_dir=str(tmp_path / "code"))
    return fetch.fetch_code(fetch.CodeOptions(code=ref, base_url=store.url, jobs=2, **kw), cfg)


def test_code_fetch_brings_the_whole_tree_and_checks_its_hash(tmp_path, published):
    store, _tree, res = published
    out = fetch_into(store, tmp_path)
    assert out.ok and out.dest == str(tmp_path / "code" / "wbm" / "1.2.3")
    dest = Path(out.dest)
    for rel, (body, _m) in {**FILES, **GDAL}.items():
        assert (dest / rel).read_bytes() == body
    assert (dest / "model/wbm.pl").stat().st_mode & 0o777 == 0o755
    assert not (dest / "TREEHASH").exists()
    assert wbm_code.tree_hash(dest, with_gdal=True) == res.tree_hash
    again = fetch_into(store, tmp_path)                                       # resumes: all valid, all skipped
    assert again.ok and again.downloaded == 0 and again.skipped > 0


def test_code_fetch_refuses_a_tree_that_is_not_the_listed_hash(tmp_path, published):
    store, _tree, _res = published
    v = served(store)
    v["1.2.3"]["treeHash"] = H1
    store.add(wm.MANIFEST_KEY, json.dumps(doc(v)).encode())
    out = fetch_into(store, tmp_path)
    assert not out.ok
    (label, why), = out.failed
    assert label == fetch.CODE_LABEL and H1 in why and "wbm-code/manifest.json lists treeHash" in why


def test_code_fetch_fails_a_file_that_is_not_its_sha256sums_line(tmp_path, published):
    store, _tree, _res = published
    store.objects[PREFIX + "gdal_test_files/probe.tif"].body = b"x" * 40       # same size, other bytes
    out = fetch_into(store, tmp_path)
    assert [p for p, _w in out.failed] == ["gdal_test_files/probe.tif"]


def test_code_fetch_refuses_a_withdrawn_unlisted_or_malformed_version(tmp_path, published):
    store, _tree, _res = published
    with pytest.raises(OpenghmError, match="not in wbm-code/manifest.json"):
        fetch_into(store, tmp_path, ref="wbm/9.9.9")
    for bad in ("1.2.3", "wbm/", "other/1.2.3", "wbm/.."):
        with pytest.raises(OpenghmError, match="not a WBM code version"):
            fetch_into(store, tmp_path, ref=bad)
    v = served(store)
    v["1.2.3"].update(status="withdrawn", reason="wrong results")
    store.add(wm.MANIFEST_KEY, json.dumps(doc(v)).encode())
    with pytest.raises(OpenghmError, match="withdrawn \\(wrong results\\)"):
        fetch_into(store, tmp_path)
    assert not (tmp_path / "code").exists()
    del store.objects[wm.MANIFEST_KEY]
    with pytest.raises(OpenghmError, match="does not exist"):
        fetch_into(store, tmp_path)


def test_cli_code_fetch_exit_codes(tmp_path, published):
    store, _tree, _res = published
    cfg = tmp_path / "config.toml"
    cfg.write_text(f'code_dir = "{tmp_path / "code"}"\ns3_base_url = "{store.url}"\n')

    def run(*a):
        return CliRunner().invoke(cli, ["code", "fetch", *a, "--config", str(cfg)])
    dest = tmp_path / "elsewhere"
    r = run("wbm/1.2.3", "--dest", str(dest))
    assert r.exit_code == 0 and f"code: {dest}" in r.output and (dest / "gdal_test_files/probe.tif").is_file()
    r = run("wbm/9.9.9")
    assert r.exit_code == 2 and "not in wbm-code/manifest.json" in r.output
    store.objects[PREFIX + "model/RIMS.pm"].body = b"2;\n"                      # same size, other bytes
    r = run("wbm/1.2.3", "--dest", str(tmp_path / "d2"))
    assert r.exit_code == 1 and "model/RIMS.pm" in r.output
    store.objects[PREFIX + "model/RIMS.pm"].body = b"1;\n"
    v = served(store)
    v["1.2.3"]["treeHash"] = H1
    store.add(wm.MANIFEST_KEY, json.dumps(doc(v)).encode())
    r = run("wbm/1.2.3", "--dest", str(tmp_path / "d3"))
    assert r.exit_code == 1 and "WBM code" in r.output


# ── base: "empty" ──────────────────────────────────────────────────────────────

#: The keys of the Anvil-verified minimal init (ADR 0050, Context), as a changes file sets them.
MINIMAL = {
    "ID": "draft",
    "MT_Code_Name.Output_dir": "/wbm/wbm_output/draft",
    "MT_Code_Name.Run_Start": "2000-01-01",
    "MT_Code_Name.Run_End": "2000-01-31",
    "Output_vars": "runoff discharge",
    "MT_Precip.Primary": "/wbm/data_init/climate/precip.init",
    "MT_airT.Primary": "/wbm/data_init/climate/airt.init",
    "Network": "/wbm/data/network/net.asc",
    "Projection": "epsg:4326",
    "Routing": {"Method": "Muskingum"},
    "soilAWCapacity": "/wbm/data_init/soil/awc.init",
    "rootingDepth": "/wbm/data_init/soil/root.init",
    "Spinup.Loops": 10,
    "Spinup.Start": "1999-01-01",
    "Spinup.End": "1999-12-31",
}


def empty_changes(**kw):
    return wbm_init.load_changes({"code_version": "23.9.0", "base": "empty", "set": dict(MINIMAL), **kw})


def test_an_empty_base_builds_the_minimal_init_and_it_reads_back():
    changes = empty_changes()
    wbm_init.check_changes(changes, "23.9.0")
    text = wbm_init.apply_changes("{ ignored => 'the snapshot init' }", changes)     # the text is not read
    assert text.startswith("{\n  ID => 'draft',\n  MT_Code_Name => {\n    Output_dir => '/wbm/wbm_output/draft',\n")
    assert text.endswith("  },\n}\n") and "ignored" not in text
    assert wbm_init.to_python(text) == {
        "ID": "draft",
        "MT_Code_Name": {"Output_dir": "/wbm/wbm_output/draft", "Run_Start": "2000-01-01", "Run_End": "2000-01-31"},
        "Output_vars": "runoff discharge",
        "MT_Precip": {"Primary": "/wbm/data_init/climate/precip.init"},
        "MT_airT": {"Primary": "/wbm/data_init/climate/airt.init"},
        "Network": "/wbm/data/network/net.asc", "Projection": "epsg:4326",
        "Routing": {"Method": "Muskingum"},
        "soilAWCapacity": "/wbm/data_init/soil/awc.init", "rootingDepth": "/wbm/data_init/soil/root.init",
        "Spinup": {"Loops": "10", "Start": "1999-01-01", "End": "1999-12-31"},
    }
    for path in MINIMAL:                                       # every key is reachable by its path
        assert wbm_init.lookup(text, path) is not None
    assert wbm_init.apply_changes("", changes) == text


def test_an_empty_base_with_nothing_set_is_an_empty_hash():
    nothing = wbm_init.load_changes({"code_version": "1", "base": "empty"})
    assert wbm_init.apply_changes("{ a => 1 }", nothing) == wbm_init.EMPTY_INIT
    assert wbm_init.to_python(wbm_init.EMPTY_INIT) == {}


def test_an_empty_base_refuses_unset_and_a_wrong_version():
    changes = empty_changes(unset=["Comment"])
    with pytest.raises(OpenghmError, match="nothing to unset"):
        wbm_init.check_changes(changes, "23.9.0")
    with pytest.raises(OpenghmError, match="nothing to unset"):
        wbm_init.apply_changes("", changes)
    with pytest.raises(OpenghmError, match="not the WBM version of the code"):
        wbm_init.check_changes(empty_changes(), "22.1.1")


def test_base_is_read_validated_and_written_only_when_empty():
    assert wbm_init.load_changes({"code_version": "1"}).base == "snapshot"
    assert "base" not in wbm_init.load_changes({"code_version": "1", "base": "snapshot"}).to_dict()
    assert wbm_init.load_changes({"code_version": "1", "base": "empty"}).to_dict() == {
        "code_version": "1", "base": "empty"}
    with pytest.raises(OpenghmError, match="base must be one of"):
        wbm_init.load_changes({"code_version": "1", "base": "template"})
    # a snapshot base still edits the text it is given
    text = wbm_init.apply_changes("{ A => 1, }\n", wbm_init.load_changes({"code_version": "1", "set": {"B": 2}}))
    assert wbm_init.to_python(text) == {"A": "1", "B": "2"}


# ── sim run --code ─────────────────────────────────────────────────────────────

WBM = "23.9.0"
TREE = "5" * 64


def code_config(tmp_path: Path, **kw) -> Config:
    return Config(output_base=str(tmp_path / "out"), sif_dir=str(tmp_path / "sif"),
                  model_input_dir=str(tmp_path / "model-inputs"), code_dir=str(tmp_path / "code"),
                  spool_cache=str(tmp_path / "spools"), **kw)


def make_code(tmp_path: Path, *, image=True, model_input=True) -> Path:
    root = tmp_path / "code" / "wbm" / WBM
    for d in ("model", "utilities", "gdal_test_files"):
        (root / d).mkdir(parents=True, exist_ok=True)
    if image:
        sif = tmp_path / "sif" / "wbm-v2-lite" / "2.0.0" / "wbm-v2-lite-2.0.0.sif"
        sif.parent.mkdir(parents=True, exist_ok=True)
        sif.write_bytes(b"")
    if model_input:
        (tmp_path / "model-inputs" / MID / "data_init").mkdir(parents=True, exist_ok=True)
    return root


@pytest.fixture
def listed(monkeypatch):
    """The manifest ``sim run --code`` reads from the bucket."""
    state = {"manifest": wm.parse(json.dumps(doc({WBM: entry(TREE, container=PIN)})))}
    monkeypatch.setattr(wm, "read_manifest", lambda anon: state["manifest"])
    return state


def changes_file(tmp_path: Path) -> str:
    # no data paths, so no model input has to hold any
    body = {"code_version": WBM, "base": "empty", "set": {
        "ID": "draft", "MT_Code_Name.Output_dir": "x", "MT_Code_Name.Run_Start": "2000-01-01",
        "MT_Code_Name.Run_End": "2000-12-31", "Output_vars": "runoff discharge", "Projection": "epsg:4326",
    }}
    path = tmp_path / "changes.json"
    path.write_text(json.dumps(body))
    return str(path)


def opts(tmp_path, **kw) -> SubmitOptions:
    base = dict(code=f"wbm/{WBM}", simulation_id="sim1", model_inputs=[MID], cores=4, walltime="01:00:00",
                changes=wbm_init.load_changes(changes_file(tmp_path)))
    base.update(kw)
    return SubmitOptions(**base)


def test_run_on_a_code_version_mounts_its_tree_and_pins_its_image(tmp_path, listed):
    root = make_code(tmp_path)
    ctx, built = build_run(opts(tmp_path), code_config(tmp_path))
    assert ctx.image == str(tmp_path / "sif/wbm-v2-lite/2.0.0/wbm-v2-lite-2.0.0.sif")
    mounts = {m.container: m for m in built.mounts}
    for d in ("model", "utilities", "gdal_test_files"):
        m = mounts[f"/wbm/{d}"]
        assert m.host == str(root / d) and m.readonly
    assert mounts["/wbm/wbm_init"].host == str(tmp_path / "out/sim1/wbm_init") and not mounts["/wbm/wbm_init"].readonly
    assert built.inner_cmd[-1] == "/wbm/wbm_init/sim1.init" and built.inner_cmd[0] == "/wbm/model/wbm.pl"
    assert built.staged_copies == []                                       # no snapshot wbm_init to copy


def test_run_on_a_code_version_starts_from_an_empty_init_and_records_the_code(tmp_path, listed):
    make_code(tmp_path)
    _ctx, built = build_run(opts(tmp_path), code_config(tmp_path), now="2026-11-26T00:00:00Z")
    files = {Path(f.host_path).name: f.content for f in built.generated_files}
    assert set(files) == {"sim1.init", "simulation.json"}
    init = wbm_init.to_python(files["sim1.init"])
    assert init["MT_Code_Name"]["Output_dir"] == "/wbm/wbm_output/sim1"            # the run's own path wins
    assert set(init) == {"ID", "MT_Code_Name", "Output_vars", "Projection"}
    side = json.loads(files["simulation.json"])
    assert side["code"] == {"name": "wbm", "version": WBM, "treeHash": TREE}
    assert "snapshot" not in side and "snapshot_path" not in side
    assert side["model_inputs"] == [MID] and side["cores"] == 4 and side["walltime"] == "01:00:00"
    assert side["changes"]["base"] == "empty" and side["init"] == "sim1.init"
    stage_files(built)
    assert sorted(p.name for p in (tmp_path / "out/sim1/wbm_init").iterdir()) == ["sim1.init"]


def test_cli_dry_run_prints_the_command_with_the_pinned_image_and_no_snapshot(tmp_path, listed):
    make_code(tmp_path)
    cfg = tmp_path / "config.toml"
    cfg.write_text(f'output_base = "{tmp_path / "out"}"\nsif_dir = "{tmp_path / "sif"}"\n'
                   f'model_input_dir = "{tmp_path / "model-inputs"}"\ncode_dir = "{tmp_path / "code"}"\n')
    r = CliRunner().invoke(cli, ["sim", "run", "--code", f"wbm/{WBM}", "--id", "sim1", "--model-input", MID,
                                 "--cores", "4", "--walltime", "01:00:00", "--changes", changes_file(tmp_path),
                                 "--config", str(cfg), "--dry-run", "--json"])
    assert r.exit_code == 0, r.output
    payload = json.loads(r.stdout)
    line = " ".join(payload["argv"])
    assert f"{tmp_path}/code/wbm/{WBM}/model:/wbm/model:ro" in line
    assert f"{tmp_path}/code/wbm/{WBM}/gdal_test_files:/wbm/gdal_test_files:ro" in line
    assert "wbm-v2-lite-2.0.0.sif" in line and "/wbm/wbm_init/sim1.init" in line
    assert "snapshot" not in line


def test_run_on_a_code_version_names_what_is_missing(tmp_path, listed):
    make_code(tmp_path)
    cfg = code_config(tmp_path)
    for kw, match in [
        ({"model_inputs": None}, "needs --model-input"),
        ({"cores": None}, "needs --cores and --walltime"),
        ({"walltime": None}, "needs --cores and --walltime"),
        ({"changes": None}, "needs --changes with"),
        ({"changes": wbm_init.load_changes({"code_version": WBM, "set": {"A": 1}})}, "needs --changes with"),
        ({"changes": wbm_init.Changes(code_version="22.1.1", base="empty", set={"A": 1})},
         "not the WBM version of the code"),
        ({"code": "other/1"}, "not a WBM code version"),
    ]:
        with pytest.raises(OpenghmError, match=match):
            build_run(opts(tmp_path, **kw), cfg)


def test_run_on_a_code_version_with_no_container_pinned_says_how_to_pin_one(tmp_path, listed):
    make_code(tmp_path)
    listed["manifest"] = wm.parse(json.dumps(doc({WBM: entry(TREE)})))
    with pytest.raises(OpenghmError, match=f"no container pinned for wbm/{WBM}; run `openghm code set-container"):
        build_run(opts(tmp_path), code_config(tmp_path))


def test_run_on_a_code_version_refuses_a_withdrawn_or_unlisted_one(tmp_path, listed):
    make_code(tmp_path)
    listed["manifest"] = wm.parse(json.dumps(doc({WBM: entry(TREE, "withdrawn", reason="bad", container=PIN)})))
    with pytest.raises(OpenghmError, match="withdrawn"):
        build_run(opts(tmp_path), code_config(tmp_path))
    listed["manifest"] = wm.parse(json.dumps(doc({"1.0.0": entry(TREE)})))
    with pytest.raises(OpenghmError, match="not in wbm-code/manifest.json"):
        build_run(opts(tmp_path), code_config(tmp_path))


def test_run_on_a_code_version_needs_the_fetched_code_image_and_model_input(tmp_path, listed):
    cfg = code_config(tmp_path)
    with pytest.raises(OpenghmError, match="openghm code fetch wbm/23.9.0"):
        build_run(opts(tmp_path), cfg)
    make_code(tmp_path, image=False, model_input=False)
    with pytest.raises(OpenghmError, match="openghm sif pull wbm-v2-lite:2.0.0"):
        build_run(opts(tmp_path), cfg)
    make_code(tmp_path, model_input=False)
    with pytest.raises(OpenghmError, match="openghm model-input fetch " + MID):
        build_run(opts(tmp_path), cfg)
    build_run(opts(tmp_path), cfg, check_assets=False)                              # a dry run needs none of them


def test_an_empty_base_changes_file_needs_code(tmp_path):
    snap = tmp_path / "snap"
    snap.mkdir()
    (snap / "metadata.json").write_text("{}")
    with pytest.raises(OpenghmError, match="run it with --code"):
        build_run(SubmitOptions(snapshot_dir=str(snap), simulation_id="sim1",
                                changes=wbm_init.load_changes(changes_file(tmp_path))), code_config(tmp_path))


def test_cli_sim_run_takes_a_snapshot_folder_or_code_not_both(tmp_path):
    r = CliRunner().invoke(cli, ["sim", "run", str(tmp_path), "--code", "wbm/1", "--id", "s", "--dry-run"])
    assert r.exit_code == 2 and "not both" in r.output


# ── the spool variant ──────────────────────────────────────────────────────────


def code_plan(tmp_path: Path, tree_hash=TREE, digest="sha256:" + "a" * 64) -> SpoolPlan:
    mi = tmp_path / "mi" / MID
    mi.mkdir(parents=True, exist_ok=True)
    (mi / "SHA256SUMS").write_text(f"{hashlib.sha256(b'net').hexdigest()}  ./network/net.asc\n")
    return SpoolPlan(
        sim_id="sim1", workdir=str(tmp_path / "out/sim1"), snapshot="", code_tree_hash=tree_hash,
        init_container="/wbm/wbm_init/sim1.init", runtime="singularity", image=str(tmp_path / "x.sif"),
        image_digest=digest, model_input_ids=[MID], model_input_paths=[str(mi)],
        cache_root=str(tmp_path / "spools"), s3_base="http://127.0.0.1:9/openghm", eval_mounts=[])


NET_INIT = {"ID": "run1", "Network": "/wbm/data/network/net.asc", "MT_Code_Name": {"Run_Start": "2000-01-01"}}


def vid(plan) -> str:
    return spool.variant(plan, evaluator=lambda _p: dict(NET_INIT)).id


def test_the_variant_of_a_code_run_follows_the_tree_hash_and_the_image(tmp_path):
    base = vid(code_plan(tmp_path))
    assert vid(code_plan(tmp_path)) == base
    assert vid(code_plan(tmp_path, tree_hash="6" * 64)) != base
    assert vid(code_plan(tmp_path, digest="sha256:" + "b" * 64)) != base
    v = spool.variant(code_plan(tmp_path), evaluator=lambda _p: dict(NET_INIT))
    assert v.inputs["code"] == TREE                                                # the treeHash, no SHA256SUMS read


def test_a_code_runs_spool_plan_carries_the_tree_hash_and_the_pinned_digest(tmp_path, listed):
    make_code(tmp_path)
    _ctx, built = build_run(opts(tmp_path), code_config(tmp_path))
    assert built.spool.code_tree_hash == TREE and built.spool.snapshot == ""
    assert built.spool.image_digest == PIN["digest"]
    side = json.loads(next(f.content for f in built.generated_files if f.host_path.endswith("simulation.json")))
    assert SpoolPlan.from_dict(side["spool_plan"]).code_tree_hash == TREE


# ── what else reads a run's sidecar ────────────────────────────────────────────


def test_publish_reads_a_run_on_a_code_version_as_one_with_no_base(tmp_path, listed):
    make_code(tmp_path)
    _ctx, built = build_run(opts(tmp_path), code_config(tmp_path))
    stage_files(built)
    run = pub.read_run(str(tmp_path / "out" / "sim1"))
    assert run.base_id is None and run.code == {"name": "wbm", "version": "23.9.0", "treeHash": TREE}


def test_a_v3_shaped_code_mounts_lib_dir_and_no_gdal_test_files(tmp_path, listed):
    root = make_code(tmp_path)
    (root / "gdal_test_files").rmdir()
    (root / "lib_dir").mkdir()
    _ctx, built = build_run(opts(tmp_path), code_config(tmp_path))
    mounts = {m.container: m for m in built.mounts}
    assert "/wbm/gdal_test_files" not in mounts
    assert mounts["/wbm/lib_dir"].host == str(root / "lib_dir") and mounts["/wbm/lib_dir"].readonly
    assert built.inner_cmd[:2] == ["/wbm/model/wbm.pl", "-spoolDir"] and built.inner_cmd[2] == "/wbm/spool/"


def test_a_code_without_lib_dir_mounts_none(tmp_path, listed):
    make_code(tmp_path)
    _ctx, built = build_run(opts(tmp_path), code_config(tmp_path))
    assert "/wbm/lib_dir" not in {m.container for m in built.mounts}


RIMS_CONF_A52F0B6 = """{
  names_file		=> '/wbm/data/DataID_DB.csv',
  pol_key_dir		=> '/wbm/utilities/RIMS_polygon_keys/',
  cloud_spool_dir       => '/wbm/cloud_spool/',              # Must end with slash
};
"""


def test_a_pol_key_dir_inside_utilities_gets_a_writable_folder_of_the_run(tmp_path, listed):
    root = make_code(tmp_path)
    (root / "model" / "RIMS.conf").write_text(RIMS_CONF_A52F0B6)
    _ctx, built = build_run(opts(tmp_path), code_config(tmp_path))
    containers = [m.container for m in built.mounts]
    keys = {m.container: m for m in built.mounts}["/wbm/utilities/RIMS_polygon_keys"]
    assert keys.host == str(tmp_path / "out/sim1/polygon_keys") and not keys.readonly
    assert containers.index("/wbm/utilities/RIMS_polygon_keys") > containers.index("/wbm/utilities")
    assert str(tmp_path / "out/sim1/polygon_keys") in built.staged_dirs


def test_a_pol_key_dir_commented_out_or_absent_mounts_nothing(tmp_path, listed):
    root = make_code(tmp_path)
    (root / "model" / "RIMS.conf").write_text("{\n#  pol_key_dir\t\t=> '/net/nfs/merrimack/raid/data/RIMS_polygon_keys/',\n};\n")
    _ctx, built = build_run(opts(tmp_path), code_config(tmp_path))
    assert not any("polygon_keys" in m.host for m in built.mounts)
    (root / "model" / "RIMS.conf").unlink()
    _ctx, built = build_run(opts(tmp_path), code_config(tmp_path))
    assert not any("polygon_keys" in m.host for m in built.mounts)


def test_a_pol_key_dir_outside_the_code_mounts_nothing(tmp_path, listed):
    root = make_code(tmp_path)
    (root / "model" / "RIMS.conf").write_text("{\n  pol_key_dir => '/wbm/wbm_output/keys/',\n};\n")
    _ctx, built = build_run(opts(tmp_path), code_config(tmp_path))
    assert not any("polygon_keys" in m.host for m in built.mounts)
