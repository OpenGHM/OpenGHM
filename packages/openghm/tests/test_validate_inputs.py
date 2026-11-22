"""``openghm snapshot validate`` checks the linked model inputs against the run init (ADR 0045 §4)."""

from __future__ import annotations

import copy
import hashlib
import json
from pathlib import Path

from click.testing import CliRunner

from openghm import code
from openghm.cli.main import cli

from test_code import SNAPSHOT_EXAMPLE, _snapshot_folder

_INIT = "{ Data => { File => '/wbm/data/climate/p.init', Dir => '/wbm/data_init/x/' } }\n"


def _setup(tmp_path: Path, ids=("a" * 64,), cached=True):
    (tmp_path / "snap").mkdir()
    folder = _snapshot_folder(tmp_path / "snap")
    doc = copy.deepcopy(SNAPSHOT_EXAMPLE)
    doc["uses"]["modelCode"]["treeHash"] = code.tree_hash(folder)
    doc["uses"]["modelInputs"] = [{"id": i} for i in ids]
    doc["simulation"]["init"] = "run.init"
    (folder / "metadata.json").write_text(json.dumps(doc))
    (folder / "wbm_init" / "run.init").write_text(_INIT)
    cache = tmp_path / "mi"
    cache.mkdir()
    cfg = tmp_path / "config.toml"
    cfg.write_text(f'model_input_dir = "{cache}"\n')
    if cached:
        for i in ids:
            (cache / i).mkdir()
    return folder, cache, cfg


def _put(cache: Path, mid: str, rel: str, data: bytes = b"x", sums: bool = True):
    f = cache / mid / rel
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(data)
    if sums:
        with open(cache / mid / "SHA256SUMS", "a") as fh:
            fh.write(f"{hashlib.sha256(data).hexdigest()}  ./{rel}\n")


def _validate(folder, cfg, *extra):
    return CliRunner().invoke(cli, ["snapshot", "validate", str(folder), "--config", str(cfg), *extra])


def test_all_inputs_cached_and_complete(tmp_path):
    folder, cache, cfg = _setup(tmp_path)
    _put(cache, "a" * 64, "climate/p.init")
    _put(cache, "a" * 64, "data_init/x/f")
    out = _validate(folder, cfg)
    assert out.exit_code == 0, out.output
    assert "model inputs: ok" in out.output
    body = json.loads(_validate(folder, cfg, "--json").output)
    assert body["ok"] and body["modelInputs"] == {"checked": True, "ok": True, "errors": [], "notCached": []}


def test_missing_path_fails(tmp_path):
    folder, cache, cfg = _setup(tmp_path)
    _put(cache, "a" * 64, "climate/p.init")
    out = _validate(folder, cfg)
    assert out.exit_code == 1
    assert "model inputs: FAILED" in out.output and "/wbm/data_init/x/" in out.output
    body = json.loads(_validate(folder, cfg, "--json").output)
    assert not body["ok"] and body["modelInputs"]["ok"] is False and body["modelInputs"]["errors"]


def test_conflicting_overlap_fails(tmp_path):
    ids = ("a" * 64, "b" * 64)
    folder, cache, cfg = _setup(tmp_path, ids)
    _put(cache, ids[0], "climate/p.init", b"one")
    _put(cache, ids[1], "climate/p.init", b"two")
    _put(cache, ids[1], "data_init/x/f")
    out = _validate(folder, cfg)
    assert out.exit_code == 1
    assert "model inputs: FAILED" in out.output and "not known to be the same bytes" in out.output


def test_same_bytes_overlap_is_fine(tmp_path):
    ids = ("a" * 64, "b" * 64)
    folder, cache, cfg = _setup(tmp_path, ids)
    _put(cache, ids[0], "climate/p.init", b"same")
    _put(cache, ids[1], "climate/p.init", b"same")
    _put(cache, ids[1], "data_init/x/f")
    assert _validate(folder, cfg).exit_code == 0


def test_uncached_input_is_not_checked_and_still_ok(tmp_path):
    folder, cache, cfg = _setup(tmp_path, cached=False)
    out = _validate(folder, cfg)
    assert out.exit_code == 0, out.output
    assert "model inputs: not checked" in out.output and "a" * 64 in out.output
    assert "openghm model-input fetch " + "a" * 64 in out.output
    body = json.loads(_validate(folder, cfg, "--json").output)
    assert body["ok"] and body["modelInputs"] == {
        "checked": False, "ok": None, "errors": [], "notCached": ["a" * 64]}


def test_folder_without_metadata_has_no_input_check(tmp_path):
    out = CliRunner().invoke(cli, ["snapshot", "validate", str(tmp_path), "--json",
                                   "--config", str(tmp_path / "none.toml")])
    assert out.exit_code in (1, 2)
    if out.exit_code == 1:
        assert json.loads(out.output)["modelInputs"] is None
