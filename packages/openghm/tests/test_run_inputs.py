"""``openghm sim fetch-inputs`` and the check ``sim run`` makes of a cache that holds some of the days (ADR 0062)."""

from __future__ import annotations

import dataclasses
import hashlib
import json
from pathlib import Path

import pytest
from click.testing import CliRunner

from openghm import fetch
from openghm.cli.main import cli
from openghm.errors import OpenghmError
from openghm.run_inputs import fetch_run_inputs
from openghm.sim import SubmitOptions, build_run
from openghm.wbm_init import load_changes
from test_fetch import Bucket
from test_sim import _METADATA, _config, _make_snapshot

A, B = "a" * 64, "b" * 64
RUN = """{
  Network => '/wbm/data/network/net.asc',
  MT_Precip => { Primary => '/wbm/data_init/p.init' },
  MT_Code_Name => { Output_dir => 'wbm/wbm_output/WBM_test', spool_dir => 'spool/', Run_Start => '2010-03-01', Run_End => '2010-03-31' },
}
"""
DS = """{ Code_Name => 'p', Time_Series => 'daily', Start_Date => '2000-01-01', End_Date => '2012-12-31',
  File_Path => '/wbm/data/climate/_YEAR_/P._YEAR_-_MONTH_-_DAY_.nc;' }
"""
#: the published days, one a month
DAYS = [f"climate/{y}/P.{y}-{m:02d}-01.nc" for y in range(2000, 2013) for m in range(1, 13)]
KEPT = [d for d in DAYS if d[8:12] == "2001" or "2010-02" <= d[-13:-6] <= "2010-04"
        or d.endswith("2000-01-01.nc")]


def _publish(bucket, mid, files):
    files = {"metadata.json": json.dumps({"id": mid}), **files}
    files["SHA256SUMS"] = "".join(f"{hashlib.sha256(b.encode()).hexdigest()}  ./{r}\n" for r, b in sorted(files.items()))
    from test_fetch import _Obj
    for rel, body in files.items():
        bucket.objects[f"model-inputs/{mid}/{rel}"] = _Obj(body.encode())


@pytest.fixture
def world(tmp_path, monkeypatch):
    monkeypatch.setattr(fetch, "_BACKOFF", 0.0)
    bucket = Bucket()
    _publish(bucket, A, {"data_init/p.init": DS, **{d: d for d in DAYS}})
    _publish(bucket, B, {"network/net.asc": "net", "data_init/net.init":
                         "{ Code_Name => 'net', File_Path => '/wbm/data/network/net.asc' }"})
    meta = {**_METADATA, "uses": {**_METADATA["uses"], "modelInputs": [{"id": A}, {"id": B}]}}
    snap = _make_snapshot(tmp_path, metadata=meta)
    (snap / "wbm_init" / "wbm_test.init").write_text(RUN)
    cfg = dataclasses.replace(_config(tmp_path), s3_base_url=bucket.url)
    yield bucket, snap, cfg
    bucket.close()


def _opts(snap, **kw):
    return SubmitOptions(snapshot_dir=str(snap), simulation_id="sim1", spool="fresh", **kw)


def _cached(cfg, mid=A):
    root = Path(cfg.model_input_path(mid))
    return sorted(p.relative_to(root).as_posix() for p in (root / "climate").rglob("*.nc"))


def _changes(snap, start, end):
    version = json.loads((snap / "metadata.json").read_text())["uses"]["modelCode"]["version"]
    return {"code_version": version, "set": {"MT_Code_Name.Run_Start": start, "MT_Code_Name.Run_End": end}}


def test_only_the_days_the_run_needs_are_fetched_and_the_run_starts(world):
    bucket, snap, cfg = world
    result = fetch_run_inputs(_opts(snap), cfg)
    assert result.ok and _cached(cfg) == sorted(KEPT)
    assert result.left_out == len(DAYS) - len(KEPT)
    assert result.model_input_paths == [cfg.model_input_path(A), cfg.model_input_path(B)]
    assert (Path(cfg.model_input_path(B)) / "network" / "net.asc").read_text() == "net"
    assert "not needed by the run" in fetch.summary_line(result)
    build_run(_opts(snap), cfg)


def test_a_second_run_downloads_only_its_own_new_days_and_nothing_is_removed(world):
    bucket, snap, cfg = world
    fetch_run_inputs(_opts(snap), cfg)
    del bucket.gets[:]
    changes = load_changes(_changes(snap, "2006-01-01", "2006-01-31"))
    result = fetch_run_inputs(_opts(snap, changes=changes), cfg)
    new = {f"climate/{m[:4]}/P.{m}-01.nc" for m in ("2005-12", "2006-01", "2006-02")}
    assert result.ok and result.downloaded == 3
    assert {k.split("/", 2)[2] for k in bucket.gets} == new
    assert set(_cached(cfg)) == set(KEPT) | new


def test_a_run_whose_days_are_not_cached_is_refused_before_it_starts(world):
    _bucket, snap, cfg = world
    fetch_run_inputs(_opts(snap), cfg)
    later = load_changes(_changes(snap, "2006-01-01", "2006-01-31"))
    with pytest.raises(OpenghmError, match=r"3 files the run needs are not .*2005-12-01[\s\S]*fetch-inputs"):
        build_run(_opts(snap, changes=later), cfg)
    build_run(_opts(snap, changes=later), cfg, check_files=False)      # a question about the run is answered
    (Path(cfg.model_input_path(A)) / "climate/2010/P.2010-03-01.nc").unlink()        # scratch's purge
    with pytest.raises(OpenghmError, match="1 files the run needs"):
        build_run(_opts(snap), cfg)


def test_a_run_whose_dates_are_not_clear_gets_everything_and_says_why(world):
    _bucket, snap, cfg = world
    (snap / "wbm_init" / "wbm_test.init").write_text(RUN.replace(", Run_End => '2010-03-31'", ""))
    said = []
    result = fetch_run_inputs(_opts(snap), cfg, log=said.append)
    assert result.ok and result.left_out == 0 and _cached(cfg) == sorted(DAYS)
    assert "Run_End" in said[0]


def test_a_changes_file_the_run_refuses_gets_everything(world):
    _bucket, snap, cfg = world
    bad = load_changes({"code_version": "0.0.0", "set": {"ID": "x"}})
    said = []
    assert fetch_run_inputs(_opts(snap, changes=bad), cfg, log=said.append).ok
    assert said and _cached(cfg) == sorted(DAYS)


def test_a_copy_of_a_dataset_is_read_with_the_values_it_sets(world):
    _bucket, snap, cfg = world
    doc = _changes(snap, "", "")
    doc["set"] = {"MT_Precip.Primary": "/wbm/wbm_init/datasets/p__1.init"}
    doc["forks"] = [{"from": "/wbm/data_init/p.init", "to": "/wbm/wbm_init/datasets/p__1.init",
                     "set": {"Start_Date": "2004-01-01"}}]
    assert fetch_run_inputs(_opts(snap, changes=load_changes(doc)), cfg).ok
    assert _cached(cfg) == sorted([*KEPT, "climate/2004/P.2004-01-01.nc"])


def test_a_bad_file_is_a_failure_and_a_file_left_out_is_not_looked_at(world):
    bucket, snap, cfg = world
    bucket.objects[f"model-inputs/{A}/climate/2006/P.2006-07-01.nc"].body = b"other"       # not needed
    assert fetch_run_inputs(_opts(snap), cfg).ok
    (Path(cfg.model_input_path(A)) / "climate/2010/P.2010-03-01.nc").unlink()
    bucket.objects[f"model-inputs/{A}/climate/2010/P.2010-03-01.nc"].body = b"other"
    result = fetch_run_inputs(_opts(snap), cfg)
    assert [p for p, _why in result.failed] == [f"model-inputs/{A}/climate/2010/P.2010-03-01.nc"]
    assert result.model_input_paths == []


def test_a_whole_fetch_after_a_partial_one_completes_the_input(world):
    bucket, snap, cfg = world
    fetch_run_inputs(_opts(snap), cfg)
    result = fetch.fetch_model_input(fetch.ModelInputOptions(model_input_id=A, base_url=bucket.url), cfg)
    assert result.ok and result.downloaded == len(DAYS) - len(KEPT) and _cached(cfg) == sorted(DAYS)


def test_the_command_says_what_it_left_out_and_exits_by_the_result(world, monkeypatch):
    bucket, snap, cfg = world
    monkeypatch.setattr("openghm.cli.main.load_config", lambda path=None: type("L", (), {"config": cfg})())
    run = lambda *a: CliRunner().invoke(cli, ["sim", "fetch-inputs", *a])  # noqa: E731
    ok = run(str(snap))
    assert ok.exit_code == 0, ok.output
    assert f"{len(DAYS) - len(KEPT)} not needed by the run" in ok.output
    assert run(str(snap), "--model-input", A).exit_code == 0       # its network is in B: `sim run` says so
    assert run().exit_code == 2 and run(str(snap), "--code", "wbm/1.2.3").exit_code == 2
    del bucket.objects[f"model-inputs/{B}/SHA256SUMS"]
    assert run(str(snap)).exit_code == 1
