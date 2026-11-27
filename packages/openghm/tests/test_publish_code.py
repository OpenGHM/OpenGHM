"""``snapshot publish`` of a run made with ``sim run --code``: a snapshot with no base (ADR 0050 section 6).

The bucket is the in-memory one of ``test_publish``; the code version is published into it with
``code publish`` itself, so its ``SHA256SUMS``, ``TREEHASH`` and manifest are the real ones.
"""

from __future__ import annotations

import copy
import hashlib
import json
from pathlib import Path

import pytest
from click.testing import CliRunner

from openghm import Config, code as wbm_code, code_publish as cp, fetch, publish as pub, spec
from openghm import wbm_code_manifest as wm
from openghm.cli.main import cli
from test_code_publish import FILES, make_tree
from test_publish import BASE_EXAMPLE, FakeS3, MI, NEW, Store, _no_backoff, make_run  # noqa: F401  (autouse fixture)

GDAL = {"gdal_test_files/probe.tif": (b"t" * 40, 0o644), "gdal_test_files/sub/aq.nc": (b"n" * 30, 0o644)}
VERSION = "1.2.3"
PREFIX = f"wbm-code/wbm/{VERSION}/"
SHA = "4ef9e35b3c15f08721a165cccb15266ab812f5fa51e0266d36061e9a77f222ea"
KEY = "containers/wbm-v2-lite/2.0.0/wbm-v2-lite-2.0.0.sif"
ORAS = "oras://registry.example.org/openghm/wbm-v2-lite@sha256:" + "9" * 64
CONTAINERS = {"manifestVersion": 1, "images": {"wbm-v2-lite": {"aliases": {"latest": "2.0.0"}, "versions": {
    "2.0.0": {"key": KEY, "size": 3, "sha256": SHA, "status": "current", "oras": ORAS}}}}}
PIN = {"image": "wbm-v2-lite", "version": "2.0.0", "digest": "sha256:" + SHA}


@pytest.fixture
def store():
    s = Store()
    yield s
    s.close()


def publish_code_into(store, tmp_path, files=None):
    """Publish a code version to the store and pin its container."""
    tree = make_tree(tmp_path / "codesrc", files or {**FILES, **GDAL})
    res = cp.publish_code(str(tree), base_url=store.url, client=FakeS3(store), jobs=1, out=lambda _l: None)
    doc = json.loads(store.objects[wm.MANIFEST_KEY].body)
    doc["code"]["wbm"]["versions"][VERSION]["container"] = PIN
    store.add(wm.MANIFEST_KEY, json.dumps(doc).encode())
    store.add(wm.CONTAINERS_KEY, json.dumps(CONTAINERS).encode())
    return tree, res.tree_hash


def make_code_run(tmp_path, tree_hash, **code):
    run = make_run(tmp_path)
    rec = json.loads((run / "simulation.json").read_text())
    rec.pop("snapshot")
    rec["code"] = {"name": "wbm", "version": VERSION, "treeHash": tree_hash, **code}
    (run / "simulation.json").write_text(json.dumps(rec))
    return run


def make_meta(tmp_path, tree, mutate=None):
    meta = copy.deepcopy(BASE_EXAMPLE)
    meta["id"] = "0" * 64
    meta["about"].pop("isBasedOn", None)
    meta["about"]["url"] = "https://openghm.org/snapshots/"
    meta["uses"]["modelCode"] = {"name": "wbm", "version": VERSION, "treeHash": wbm_code.tree_hash(tree)}
    meta["uses"]["container"] = {**PIN, "oras": ORAS, "https": f"STORE/{KEY}"}
    if mutate:
        mutate(meta)
    return meta


@pytest.fixture
def world(tmp_path, store):
    tree, full = publish_code_into(store, tmp_path)
    run = make_code_run(tmp_path, full)
    meta = make_meta(tmp_path, tree)
    meta["uses"]["container"]["https"] = f"{store.url}/{KEY}"
    path = tmp_path / "metadata.json"
    path.write_text(json.dumps(meta))
    return {"tree": tree, "full": full, "run": run, "meta": meta, "path": path, "tmp": tmp_path}


def go(w, store, *, path=None, **kw):
    lines = []
    kw.setdefault("snapshot_id", NEW)
    kw.setdefault("jobs", 1)
    res = pub.publish(str(w["run"]), str(path or w["path"]), base_url=store.url, client=FakeS3(store),
                      out=lines.append, **kw)
    return res, lines


def code_of(w, store, **kw):
    with pytest.raises(pub.PublishError) as e:
        go(w, store, **kw)
    return e.value.code, str(e.value)


def rewrite(w, mutate):
    meta = copy.deepcopy(w["meta"])
    mutate(meta)
    w["path"].write_text(json.dumps(meta))


# ── the run ────────────────────────────────────────────────────────────────────


def test_a_code_run_is_read_with_no_base(world):
    run = pub.read_run(str(world["run"]))
    assert run.base_id is None and run.code == {"name": "wbm", "version": VERSION, "treeHash": world["full"]}


@pytest.mark.parametrize("code", [{"name": "other"}, {"version": ""}, {"treeHash": "xyz"}])
def test_a_code_run_with_a_bad_code_record_is_refused(world, code):
    rec = json.loads((world["run"] / "simulation.json").read_text())
    rec["code"].update(code)
    (world["run"] / "simulation.json").write_text(json.dumps(rec))
    with pytest.raises(pub.PublishError, match="not a published code version"):
        pub.read_run(str(world["run"]))


# ── the plan ───────────────────────────────────────────────────────────────────


def test_the_plan_copies_the_code_version_and_uploads_the_run(world, store, tmp_path):
    work = tmp_path / "work"
    work.mkdir()
    plan = pub.prepare(str(world["run"]), str(world["path"]), NEW, store.url, str(work))
    assert plan.base_id is None
    copies = {a.rel: a for a in plan.actions if a.kind == "copy"}
    assert set(copies) == {*FILES, *GDAL}
    assert all(a.source == PREFIX + a.rel and a.key == f"snapshots/{NEW}/{a.rel}" for a in copies.values())
    assert "model/_Inline/lib/auto/x.so" in copies                        # _Inline is shipped, as in a snapshot
    uploads = {a.rel for a in plan.actions if a.kind == "upload"}
    assert "wbm_init/wbm_test.init" in uploads and "metadata.json" in uploads and "SHA256SUMS" in uploads
    assert not any(r.startswith(("model/", "utilities/", "gdal_test_files/")) for r in uploads)
    sums = fetch.parse_sums(plan.sums_bytes.decode())
    code_sums = fetch.parse_sums(store.objects[PREFIX + "SHA256SUMS"].body.decode())
    assert {r: h for r, h in sums.items() if r in code_sums} == code_sums     # the code's own lines
    published = json.loads(plan.metadata_bytes)
    assert "isBasedOn" not in published["about"] and published["id"] == NEW


def test_a_fresh_publish_makes_a_snapshot_fetch_and_validate_accept(world, store, tmp_path):
    res, lines = go(world, store)
    assert lines[0].startswith("snapshot id: ") and res.counts.copy == len(FILES) + len(GDAL)
    assert res.verified == len(store.keys(f"snapshots/{NEW}/"))
    assert store.writes[-1][1].endswith("/metadata.json") and store.writes[-2][1].endswith("/SHA256SUMS")
    o = store.objects
    assert o[f"snapshots/{NEW}/model/wbm.pl"].meta["s3cmd-attrs"] == o[PREFIX + "model/wbm.pl"].meta["s3cmd-attrs"]
    assert all(o[k].public for k in store.keys(f"snapshots/{NEW}/"))
    dest = tmp_path / "fetched"
    cfg = Config(sif_dir=str(tmp_path / "sif"), model_input_dir=str(tmp_path / "mi"))
    got = fetch.fetch_snapshot(fetch.FetchOptions(snapshot_id=NEW, dest=str(dest), image=False, model_input=False,
                                                  base_url=store.url), cfg)
    assert got.ok, got.failed
    assert (dest / "model" / "wbm.pl").stat().st_mode & 0o777 == 0o755
    assert (dest / "gdal_test_files" / "probe.tif").is_file()
    check = spec.validate_folder(dest, spec="snapshot-spec")
    assert check.ok, (check.document.errors, check.layout.missing_required)
    fetched = json.loads((dest / "metadata.json").read_text())
    assert "isBasedOn" not in fetched["about"]
    # a snapshot pins the code without the fixtures: not the manifest's hash
    assert fetched["uses"]["modelCode"]["treeHash"] == wbm_code.tree_hash(dest) != world["full"]


def test_a_rerun_skips_every_key_and_other_metadata_is_never_written(world, store):
    go(world, store)
    again, _ = go(world, store)
    assert again.counts.copy == 0 and again.counts.upload == 0 and again.counts.skip == len(store.keys(f"snapshots/{NEW}/"))
    rewrite(world, lambda m: m["about"].update(name="Another name"))
    assert code_of(world, store)[0] == 4


def test_a_dry_run_writes_nothing_and_needs_no_credentials(world, store):
    out = CliRunner().invoke(cli, ["snapshot", "publish", str(world["run"]), "--metadata", str(world["path"]),
                                   "--id", NEW, "--base-url", store.url, "--dry-run", "--s3cfg", "/does/not/exist"])
    assert out.exit_code == 0, out.output
    assert f"plan: {len(FILES) + len(GDAL)} copy," in out.output and "dry run" in out.output
    assert store.writes[-1][0] != "put" or not store.keys(f"snapshots/{NEW}/")
    assert store.keys(f"snapshots/{NEW}/") == []


# ── what is refused, before anything is written ────────────────────────────────


@pytest.mark.parametrize("mutate,match", [
    (lambda m: m["about"].update(isBasedOn=[{"kind": "snapshot", "id": "a" * 64}]), "isBasedOn"),
    (lambda m: m["uses"]["container"].update(digest="sha256:" + "1" * 64), "uses.container"),
    (lambda m: m["uses"]["container"].update(oras="oras://other/x@sha256:" + "2" * 64), "uses.container"),
    (lambda m: m["uses"]["container"].update(https="https://elsewhere/x.sif"), "uses.container"),
    (lambda m: m["uses"]["modelCode"].update(version="9.9.9"), "uses.modelCode"),
    (lambda m: m["uses"]["modelCode"].update(treeHash="3" * 64), "tree hash"),
    (lambda m: m["simulation"].update(init="other.init"), "simulation.init"),
    (lambda m: m["uses"].update(modelInputs=m["uses"]["modelInputs"][:1]), "uses.modelInputs"),
])
def test_a_metadata_that_disagrees_with_the_run_or_the_code_is_bad_input(world, store, mutate, match):
    rewrite(world, mutate)
    code, message = code_of(world, store)
    assert code == 2 and match in message
    assert store.writes[-1:] == [] or not store.keys(f"snapshots/{NEW}/")
    assert store.keys(f"snapshots/{NEW}/") == []


def test_the_manifests_tree_hash_is_not_the_one_a_snapshot_pins(world, store):
    rewrite(world, lambda m: m["uses"]["modelCode"].update(treeHash=world["full"]))
    code, message = code_of(world, store)
    assert code == 2 and "tree hash" in message


def test_a_run_whose_recorded_code_is_not_the_published_one_is_refused(world, store):
    rec = json.loads((world["run"] / "simulation.json").read_text())
    rec["code"]["treeHash"] = "4" * 64
    (world["run"] / "simulation.json").write_text(json.dumps(rec))
    code, message = code_of(world, store)
    assert code == 2 and "simulation.json records" in message


def test_a_withdrawn_or_unpinned_or_unlisted_version_is_refused(world, store):
    good = store.objects[wm.MANIFEST_KEY].body
    doc = json.loads(good)
    entry = doc["code"]["wbm"]["versions"][VERSION]
    entry["status"], entry["reason"] = "withdrawn", "bad"
    store.add(wm.MANIFEST_KEY, json.dumps(doc).encode())
    assert "withdrawn" in code_of(world, store)[1]
    del entry["status"], entry["reason"], entry["container"]
    entry["status"] = "current"
    store.add(wm.MANIFEST_KEY, json.dumps(doc).encode())
    assert "no container is pinned" in code_of(world, store)[1]
    doc["code"]["wbm"]["versions"], doc["code"]["wbm"]["aliases"] = {}, {}
    store.add(wm.MANIFEST_KEY, json.dumps(doc).encode())
    assert "is not in wbm-code/manifest.json" in code_of(world, store)[1]


def test_a_pin_the_containers_manifest_does_not_list_is_refused(world, store):
    other = copy.deepcopy(CONTAINERS)
    other["images"]["wbm-v2-lite"]["versions"]["2.0.0"]["sha256"] = "5" * 64
    store.add(wm.CONTAINERS_KEY, json.dumps(other).encode())
    assert "not in containers/manifest.json" in code_of(world, store)[1]


def test_a_code_tree_that_disagrees_with_its_own_sums_or_treehash_is_refused(world, store):
    store.add(PREFIX + "model/stray.pl", b"stray")
    assert "has no SHA256SUMS line" in code_of(world, store)[1]
    del store.objects[PREFIX + "model/stray.pl"]
    store.add(PREFIX + "TREEHASH", ("5" * 64 + "\n").encode())
    assert "tree hash" in code_of(world, store)[1]


def test_a_code_version_without_fixtures_is_published_without_them(tmp_path, store):
    tree, full = publish_code_into(store, tmp_path, files=FILES)
    run = make_code_run(tmp_path, full)
    meta = make_meta(tmp_path, tree)
    meta["uses"]["container"]["https"] = f"{store.url}/{KEY}"
    path = tmp_path / "metadata.json"
    path.write_text(json.dumps(meta))
    # gdal_test_files/ is optional in the layout since WBM 26.10.0 has none (ADR 0051)
    pub.publish(str(run), str(path), snapshot_id=NEW, base_url=store.url, client=FakeS3(store), jobs=1,
                out=lambda _l: None)
    assert store.keys(f"snapshots/{NEW}/") and not any("gdal_test_files" in k for k in store.keys(f"snapshots/{NEW}/"))


def test_incomplete_output_is_still_exit_3(world, store):
    (world["run"] / "wbm_output" / "sim-1" / "daily" / "wbm_2001.nc").unlink()
    assert code_of(world, store)[0] == 3


def test_a_snapshot_run_still_needs_its_base_id(tmp_path):
    run = make_run(tmp_path)
    rec = json.loads((run / "simulation.json").read_text())
    rec["snapshot"] = "not-hex"
    (run / "simulation.json").write_text(json.dumps(rec))
    with pytest.raises(pub.PublishError, match="not a published id"):
        pub.read_run(str(run))
