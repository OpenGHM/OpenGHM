"""``model-input publish`` against the in-memory bucket of ``test_publish`` (no network, no credentials)."""

from __future__ import annotations

import hashlib
import json
import os

import pytest
from click.testing import CliRunner

from openghm import model_input_publish as mip, publish as pub
from openghm.cli.main import cli
from test_model_input import good_tree, init, manifest, put
from test_publish import FakeS3, Store, _no_backoff  # noqa: F401  (the fixture is autouse)

NEW = "d1" * 32
SRC = "5e" * 32


def pman() -> dict:
    """The derive tests' manifest without ``about.url``: the publish builds it from the minted id."""
    m = manifest()
    m["about"].pop("url", None)
    return m


def sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


@pytest.fixture
def store():
    s = Store()
    yield s
    s.close()


def add_source(store, files, src=SRC):
    """Publish ``files`` ({rel: bytes}) as an existing model input with its SHA256SUMS."""
    for rel, body in files.items():
        store.add(f"model-inputs/{src}/{rel}", body)
    sums = "".join(f"{sha(b)}  ./{rel}\n" for rel, b in sorted(files.items()))
    store.add(f"model-inputs/{src}/SHA256SUMS", sums.encode())


def make_case(tmp_path, store, *, copy_data=True):
    """A folder holding the temperature dataset, and a source input holding the precipitation one."""
    folder = tmp_path / "folder"
    put(folder, "climate/t.init", init("t", subcategory="Mean daily air temperature",
        file_path="/wbm/data/climate/t.nc",
        extra="Start_Date => '1990-01-00', End_Date => '2019-02-00', Units => '',"))
    put(folder, "climate/t.nc", "temperature bytes")
    put(folder, "README.md", "readme")
    put(folder, "metadata.json", "{}")        # made by the command, never uploaded from here
    put(folder, "SHA256SUMS", "junk")
    p_init = init("p", subcategory="Precipitation", file_path="/wbm/data/climate/precip/_YEAR_/P._YEAR_.nc;",
                  extra="Start_Date => '2000-01-01', End_Date => '2001-12-31', Units => 'mm/day', Time_Series => 'daily',").encode()
    src = {"climate/precip/p.init": p_init, "climate/precip/2000/P.2000.nc": b"p2000",
           "climate/precip/2001/P.2001.nc": b"p2001"}
    add_source(store, src)
    copies = [{"path": rel, "from": SRC, "sha256": sha(b)} for rel, b in sorted(src.items())]
    man = tmp_path / "manifest.json"
    man.write_text(json.dumps(pman()))
    cp = tmp_path / "copies.json"
    cp.write_text(json.dumps(copies))
    return folder, man, cp, src


def go(folder, man, cp, store, *, client=None, **kw):
    lines = []
    kw.setdefault("model_input_id", NEW)
    kw.setdefault("jobs", 1)
    result = mip.publish(str(folder), str(man), copy_path=str(cp) if cp else None, base_url=store.url,
                         client=client or FakeS3(store), out=lines.append, **kw)
    return result, lines


def code_of(folder, man, cp, store, **kw):
    with pytest.raises(pub.PublishError) as e:
        go(folder, man, cp, store, **kw)
    return e.value.code


def new_keys(store):
    return store.keys(f"model-inputs/{NEW}/")


def test_a_fresh_publish_uploads_copies_and_writes_the_manifest_last(tmp_path, store):
    folder, man, cp, src = make_case(tmp_path, store)
    client = FakeS3(store)
    result, lines = go(folder, man, cp, store, client=client)
    p = f"model-inputs/{NEW}/"
    assert new_keys(store) == sorted(p + r for r in [*src, "climate/t.init", "climate/t.nc", "README.md", "SHA256SUMS", "metadata.json"])
    assert (result.counts.copy, result.counts.upload, result.counts.skip) == (3, 5, 0)
    assert result.verified == 8 and lines[0] == f"model input id: {NEW}"
    assert store.writes[-2:] == [("put", p + "SHA256SUMS"), ("put", p + "metadata.json")]
    assert [w for w in store.writes if w[0] == "copy"] == [("copy", p + r) for r in sorted(src)]
    assert store.writes.index(("copy", p + "climate/precip/p.init")) < store.writes.index(("put", p + "README.md"))
    # the folder's own metadata.json and SHA256SUMS were not uploaded
    assert store.objects[p + "SHA256SUMS"].body != b"junk"
    meta = json.loads(store.objects[p + "metadata.json"].body)
    assert meta["id"] == NEW and meta["category"] == "Climate"
    assert [d["init"] for d in meta["datasets"]] == ["climate/precip/p.init", "climate/t.init"]


def test_sha256sums_is_the_recipe(tmp_path, store):
    folder, man, cp, src = make_case(tmp_path, store)
    go(folder, man, cp, store)
    p = f"model-inputs/{NEW}/"
    text = store.objects[p + "SHA256SUMS"].body.decode()
    lines = text.splitlines()
    assert lines == sorted(lines, key=lambda l: l.split("  ./", 1)[1].encode())
    got = {l.split("  ./", 1)[1]: l.split("  ", 1)[0] for l in lines}
    expect = {rel: sha(b) for rel, b in src.items()}
    expect.update({"climate/t.init": sha((folder / "climate/t.init").read_bytes()), "climate/t.nc": sha(b"temperature bytes"),
                   "README.md": sha(b"readme"), "metadata.json": sha(store.objects[p + "metadata.json"].body)})
    assert got == expect       # metadata.json listed, SHA256SUMS itself not
    assert all(l.count("  ./") == 1 for l in lines)


def test_copies_keep_their_source_metadata(tmp_path, store):
    folder, man, cp, src = make_case(tmp_path, store)
    go(folder, man, cp, store)
    k = "climate/precip/2000/P.2000.nc"
    assert store.objects[f"model-inputs/{NEW}/{k}"].meta == store.objects[f"model-inputs/{SRC}/{k}"].meta


def test_the_dry_run_writes_nothing_needs_no_client_and_prints_the_metadata(tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    lines = []
    result = mip.publish(str(folder), str(man), copy_path=str(cp), model_input_id=NEW, base_url=store.url,
                         dry_run=True, out=lines.append, s3cfg=str(tmp_path / "no-such-cfg"), jobs=2)
    assert result.dry_run and store.writes == [] and new_keys(store) == []
    assert (result.counts.copy, result.counts.upload, result.counts.bytes_uploaded) == (3, 5, result.counts.bytes_uploaded)
    assert any(l.startswith("plan: 3 copy, 5 upload, 0 skip") for l in lines)
    doc = json.loads("\n".join(lines[lines.index("{"):]) if "{" in lines else lines[-1])
    assert doc["id"] == NEW


def test_the_cli_dry_run_exits_0(tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    r = CliRunner().invoke(cli, ["model-input", "publish", str(folder), "--manifest", str(man), "--copy", str(cp),
                                 "--id", NEW, "--base-url", store.url, "--dry-run"])
    assert r.exit_code == 0, r.output
    assert "dry run" in r.output and '"datasets"' in r.output and store.writes == []


def test_the_cli_maps_exit_codes(tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    r = CliRunner().invoke(cli, ["model-input", "publish", str(folder), "--manifest", str(man), "--id", "zz",
                                 "--base-url", store.url])
    assert r.exit_code == 2 and "not a model input id" in r.output
    r = CliRunner().invoke(cli, ["model-input", "publish", str(folder), "--manifest", str(man), "--id", NEW,
                                 "--base-url", store.url, "--s3cfg", str(tmp_path / "none")])
    assert r.exit_code == 5


def test_a_retry_with_the_same_id_skips_every_key(tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    go(folder, man, cp, store)
    n = len(store.writes)
    result, _ = go(folder, man, cp, store)
    assert (result.counts.copy, result.counts.upload, result.counts.skip) == (0, 0, 8) and len(store.writes) == n


def test_a_publish_that_dies_leaves_no_metadata_and_the_retry_completes(tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    client = FakeS3(store)
    client.fail_put.add(f"model-inputs/{NEW}/climate/t.nc")
    assert code_of(folder, man, cp, store, client=client) == pub.EXIT_UPLOAD_FAILED
    assert f"model-inputs/{NEW}/metadata.json" not in store.objects
    result, _ = go(folder, man, cp, store)
    assert result.counts.skip >= 3 and f"model-inputs/{NEW}/metadata.json" in store.objects


def test_a_key_with_other_bytes_stops_it_and_is_not_replaced(tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    store.add(f"model-inputs/{NEW}/climate/t.nc", b"other bytes entirely")
    assert code_of(folder, man, cp, store) == pub.EXIT_OTHER_BYTES
    assert store.objects[f"model-inputs/{NEW}/climate/t.nc"].body == b"other bytes entirely"
    assert f"model-inputs/{NEW}/metadata.json" not in store.objects


def test_a_copy_target_with_other_bytes_stops_it(tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    store.add(f"model-inputs/{NEW}/climate/precip/2000/P.2000.nc", b"zzzzz")
    assert code_of(folder, man, cp, store) == pub.EXIT_OTHER_BYTES


def test_a_copy_path_missing_at_the_source_is_bad_input(tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    entries = json.loads(cp.read_text()) + [{"path": "climate/precip/2002/P.2002.nc", "from": SRC, "sha256": sha(b"x")}]
    cp.write_text(json.dumps(entries))
    assert code_of(folder, man, cp, store) == 2
    assert new_keys(store) == []


def test_a_copy_with_another_sha256_than_the_source_is_bad_input(tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    entries = json.loads(cp.read_text())
    entries[1]["sha256"] = sha(b"not it")
    cp.write_text(json.dumps(entries))
    with pytest.raises(pub.PublishError, match="sha256 in model-inputs") as e:
        go(folder, man, cp, store)
    assert e.value.code == 2 and new_keys(store) == []


def test_a_copied_init_that_does_not_hash_as_listed_is_bad_input(tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    # the source's SHA256SUMS and the copy list agree, but the published bytes are other
    store.objects[f"model-inputs/{SRC}/climate/precip/p.init"].body = b"{ Code_Name => 'q', }\n"
    with pytest.raises(pub.PublishError, match="do not hash") as e:
        go(folder, man, cp, store)
    assert e.value.code == 2


def test_a_path_in_both_the_folder_and_the_copy_list_is_bad_input(tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    put(folder, "climate/precip/2000/P.2000.nc", "local")
    assert code_of(folder, man, cp, store) == 2


def test_an_unreadable_source_is_bad_input(tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    entries = [{**e, "from": "7a" * 32} for e in json.loads(cp.read_text())]
    cp.write_text(json.dumps(entries))
    assert code_of(folder, man, cp, store) == 2


@pytest.mark.parametrize("bad", [[{"path": "../x", "from": SRC, "sha256": "0" * 64}],
                                 [{"path": "metadata.json", "from": SRC, "sha256": "0" * 64}],
                                 [{"path": "a", "from": NEW, "sha256": "0" * 64}],
                                 [{"path": "a", "from": SRC}], {"not": "a list"}])
def test_a_malformed_copy_list_is_bad_input(bad, tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    cp.write_text(json.dumps(bad))
    assert code_of(folder, man, cp, store) == 2


def test_a_source_object_over_the_copy_threshold_is_refused(tmp_path, store, monkeypatch):
    folder, man, cp, _ = make_case(tmp_path, store)
    monkeypatch.setattr(mip, "COPY_THRESHOLD_MB", 0)
    with pytest.raises(pub.PublishError, match="plain copy") as e:
        go(folder, man, cp, store)
    assert e.value.code == 2


@pytest.mark.parametrize("drop", ["category", "citation"])
def test_a_tree_failing_the_model_input_checks_is_bad_input(drop, tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    text = (folder / "climate/t.init").read_text()
    text = "\n".join(l for l in text.splitlines() if not l.strip().startswith(drop))
    (folder / "climate/t.init").write_text(text + "\n")
    with pytest.raises(pub.PublishError, match=f"no {drop}") as e:
        go(folder, man, cp, store)
    assert e.value.code == 2 and new_keys(store) == []


def test_an_undescribed_file_is_bad_input(tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    put(folder, "climate/stray.nc")
    assert code_of(folder, man, cp, store) == 2


def test_a_copied_file_no_init_describes_is_bad_input(tmp_path, store):
    folder, man, cp, src = make_case(tmp_path, store)
    add_source(store, {**src, "stray.bin": b"s"})
    cp.write_text(json.dumps([*json.loads(cp.read_text()), {"path": "stray.bin", "from": SRC, "sha256": sha(b"s")}]))
    assert code_of(folder, man, cp, store) == 2


def test_a_symlink_out_of_the_folder_is_refused(tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    outside = tmp_path / "outside.nc"
    outside.write_bytes(b"x")
    os.symlink(str(outside), str(folder / "climate" / "link.nc"))
    assert code_of(folder, man, cp, store) == 2


def test_a_folder_alone_publishes_without_a_copy_list(tmp_path, store):
    folder = tmp_path / "f"
    good_tree(folder)
    man = tmp_path / "m.json"
    man.write_text(json.dumps(pman()))
    result, _ = go(folder, man, None, store)
    assert result.counts.copy == 0 and f"model-inputs/{NEW}/metadata.json" in store.objects


def test_the_id_is_minted_when_none_is_given(tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    result, lines = go(folder, man, cp, store, model_input_id=None)
    assert len(result.model_input_id) == 64 and lines[0] == f"model input id: {result.model_input_id}"


def test_verification_catches_a_private_upload(tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    client = FakeS3(store)
    client.private_put.add(f"model-inputs/{NEW}/README.md")
    assert code_of(folder, man, cp, store, client=client) == pub.EXIT_VERIFY_FAILED


def test_a_missing_s3cfg_stops_before_anything_is_read(tmp_path, store):
    folder, man, cp, _ = make_case(tmp_path, store)
    with pytest.raises(pub.PublishError) as e:
        mip.publish(str(folder), str(man), copy_path=str(cp), model_input_id=NEW, base_url=store.url,
                    s3cfg=str(tmp_path / "none"), out=lambda l: None)
    assert e.value.code == pub.EXIT_NO_CREDENTIALS


def test_the_real_client_reads_a_layered_config_with_a_raised_copy_threshold(tmp_path):
    cfg = tmp_path / "s3cfg"
    cfg.write_text("access_key = A\nsecret_key = S")      # no final newline
    out = mip.layer_config(str(cfg), str(tmp_path / "layered"))
    text = open(out).read()
    assert text == f"access_key = A\nsecret_key = S\nmultipart_copy_chunk_size_mb = {mip.COPY_THRESHOLD_MB}\n"
    assert os.stat(out).st_mode & 0o777 == 0o600 and cfg.read_text() == "access_key = A\nsecret_key = S"
    client = mip.make_client("s3cmd", str(cfg), "openghm", str(tmp_path))
    assert client.s3cfg == str(tmp_path / "s3cfg")


def test_a_manifest_without_a_url_gets_one_built_from_the_id(tmp_path, store):
    folder, man, cp, _src = make_case(tmp_path, store)
    m = manifest()
    m["about"].pop("url", None)
    man.write_text(json.dumps(m))
    result, _lines = go(folder, man, cp, store)
    assert result.metadata["about"]["url"] == f"https://openghm.org/model-inputs/{NEW}"


def test_a_manifest_url_naming_another_id_is_bad_input(tmp_path, store):
    folder, man, cp, _src = make_case(tmp_path, store)
    m = manifest()
    m["about"]["url"] = "https://openghm.org/model-inputs/" + "f" * 64
    man.write_text(json.dumps(m))
    assert code_of(folder, man, cp, store) == 2
