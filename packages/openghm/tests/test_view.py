"""One tree from several model inputs (ADR 0045 section 5): the view ``sim`` builds and checks."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path

import pytest

from openghm import spool, view
from openghm.errors import OpenghmError
from openghm.run import stage_files
from openghm.sim import SubmitOptions, build_run, build_submit
from openghm.wbm_init import Changes, Fork, to_python as w_to_python

from test_sim import _METADATA, _config, _find, _make_snapshot

A, B = "a1" * 32, "b2" * 32


def _put(root: Path, rel: str, body: str = "x") -> None:
    f = root / rel
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(body)


def _sums(root: Path) -> None:
    """``SHA256SUMS`` of every file under ``root``."""
    lines = []
    for f in sorted(p for p in root.rglob("*") if p.is_file() and p.name != "SHA256SUMS"):
        lines.append(f"{hashlib.sha256(f.read_bytes()).hexdigest()}  ./{f.relative_to(root).as_posix()}\n")
    (root / "SHA256SUMS").write_text("".join(lines))


def _inputs(tmp_path, a_files, b_files):
    out = []
    for mid, files in ((A, a_files), (B, b_files)):
        root = tmp_path / "mi" / mid
        root.mkdir(parents=True)
        for rel, body in files.items():
            _put(root, rel, body)
        _put(root, "metadata.json", mid)
        _put(root, "README.md", mid)
        _sums(root)
        out.append((mid, str(root)))
    return out


def _target(v, rel):
    return dict(v.links).get(rel)


# ── the plan ──────────────────────────────────────────────────────────────────


def test_a_directory_only_one_input_has_is_linked_whole_and_a_shared_one_by_file(tmp_path):
    a, b = _inputs(tmp_path, {
        "climate/precip/2000/p.nc": "p0", "climate/precip/2001/p.nc": "p1",
        "network/net.asc": "n", "soil/awc.nc": "awc",
    }, {
        "climate/airTemp/2000/t.nc": "t0",
        "soil/rooting.init": "{}", "network/net2.asc": "n2",
    })
    v = view.plan_view([a, b])
    root_a, root_b = a[1], b[1]
    # climate/ is in both, so it is recursed into: each side's own subdirectory is one link
    assert _target(v, "climate") is None
    assert _target(v, "climate/precip") == f"{root_a}/climate/precip"
    assert _target(v, "climate/airTemp") == f"{root_b}/climate/airTemp"
    # network/ and soil/ are in both too: files are linked
    assert _target(v, "network/net.asc") == f"{root_a}/network/net.asc"
    assert _target(v, "network/net2.asc") == f"{root_b}/network/net2.asc"
    assert _target(v, "soil/awc.nc") == f"{root_a}/soil/awc.nc"
    assert _target(v, "soil/rooting.init") == f"{root_b}/soil/rooting.init"
    assert "network" not in dict(v.links) and "soil" not in dict(v.links)
    # root-level metadata.json, SHA256SUMS and the readme are not part of the view
    assert not {"metadata.json", "SHA256SUMS", "README.md"} & set(v.files)
    assert v.empty_dirs == ["data_init"]


def test_a_directory_in_one_input_costs_one_link(tmp_path):
    a, b = _inputs(tmp_path, {f"climate/precip/d{i}.nc": "x" for i in range(50)}, {"soil/awc.nc": "s"})
    v = view.plan_view([a, b])
    assert sorted(v.links) == [("climate", f"{a[1]}/climate"), ("soil", f"{b[1]}/soil")]
    assert len(v.files) == 51


def test_data_init_is_not_made_empty_when_an_input_has_one(tmp_path):
    a, b = _inputs(tmp_path, {"data_init/x.init": "{}"}, {"soil/awc.nc": "s"})
    v = view.plan_view([a, b])
    assert v.empty_dirs == [] and _target(v, "data_init") == f"{a[1]}/data_init"


def test_the_same_file_in_both_inputs_is_linked_from_the_first(tmp_path):
    a, b = _inputs(tmp_path, {"crops/CDF_av/x.nc": "same", "crops/a.nc": "a"},
                   {"crops/CDF_av/x.nc": "same", "crops/b.nc": "b"})
    v = view.plan_view([b, a])
    assert _target(v, "crops/CDF_av/x.nc") == f"{b[1]}/crops/CDF_av/x.nc"
    assert v.owner("crops/CDF_av/x.nc") == B
    assert v.owner("crops/a.nc") == A and v.owner("crops/b.nc") == B


def test_two_different_files_at_one_path_are_refused_naming_both_inputs(tmp_path):
    a, b = _inputs(tmp_path, {"crops/x.nc": "one"}, {"crops/x.nc": "two"})
    with pytest.raises(OpenghmError) as e:
        view.plan_view([a, b])
    msg = str(e.value)
    assert "crops/x.nc" in msg and A in msg and B in msg


def test_a_shared_path_without_a_sums_line_is_a_conflict(tmp_path):
    a, b = _inputs(tmp_path, {"crops/x.nc": "same"}, {"crops/x.nc": "same"})
    os.unlink(Path(b[1]) / "SHA256SUMS")
    with pytest.raises(OpenghmError, match="crops/x.nc"):
        view.plan_view([a, b])


def test_a_file_in_one_input_and_a_directory_in_another_is_refused(tmp_path):
    a, b = _inputs(tmp_path, {"soil": "a file"}, {"soil/awc.nc": "s"})
    with pytest.raises(OpenghmError, match="soil"):
        view.plan_view([a, b])


# ── what a run init may name ──────────────────────────────────────────────────

_INIT = """{
  Network => '/wbm/data/network/net.asc',
  soilAWCapacity => 'NETCDF:/wbm/data/soil/awc.nc:layer',
  MT_Precip => { Primary => '/wbm/data/climate/precip.init' },
  rootingDepth => '/wbm/data_init/soil/rooting.init',
  Output_dir => '/wbm/wbm_output/x',
}
"""


def test_the_paths_an_init_names_lose_their_band_selector():
    assert view.referenced_paths(_INIT) == [
        "/wbm/data/network/net.asc", "/wbm/data/soil/awc.nc", "/wbm/data/climate/precip.init",
        "/wbm/data_init/soil/rooting.init"]


def test_data_init_paths_are_the_data_init_folder_of_the_view():
    assert view.container_to_rel("/wbm/data_init/x.init") == view.container_to_rel("/wbm/data/data_init/x.init")


def test_a_path_in_none_of_the_inputs_is_listed(tmp_path):
    a, b = _inputs(tmp_path, {"network/net.asc": "n", "climate/precip.init": "{}"},
                   {"soil/awc.nc": "s", "data_init/soil/rooting.init": "{}"})
    v = view.plan_view([a, b])
    assert v.missing([_INIT]) == []
    (Path(b[1]) / "soil" / "awc.nc").unlink()
    v = view.plan_view([a, b])
    with pytest.raises(OpenghmError) as e:
        v.check([_INIT])
    assert "/wbm/data/soil/awc.nc" in str(e.value) and "/wbm/data/network/net.asc" not in str(e.value)


def test_a_dataset_init_whose_file_path_matches_nothing_is_refused(tmp_path):
    ds = "{ Code_Name => 'p', File_Path => '/wbm/data/climate/precip/_YEAR_/P._YEAR_-_MONTH_-_DAY_.nc;' }\n"
    a, b = _inputs(tmp_path, {"climate/precip.init": ds, "climate/precip/2000/P.2000-01-01.nc": "x"},
                   {"soil/awc.nc": "s"})
    init = "{ MT_Precip => { Primary => '/wbm/data/climate/precip.init' } }"
    view.plan_view([a, b]).check([init])               # a day of 2000 matches the pattern
    (Path(a[1]) / "climate" / "precip" / "2000" / "P.2000-01-01.nc").unlink()
    with pytest.raises(OpenghmError, match="File_Path /wbm/data/climate/precip/_YEAR_/P._YEAR_-_MONTH_-_DAY_.nc matches no file"):
        view.plan_view([a, b]).check([init])


def test_a_dataset_whose_file_is_in_the_other_input_is_found(tmp_path):
    ds = "{ Code_Name => 'p', File_Path => '/wbm/data/soil/awc.nc' }\n"
    a, b = _inputs(tmp_path, {"soil/awc.init": ds}, {"soil/awc.nc": "s"})
    view.plan_view([a, b]).check(["{ rootingDepth => '/wbm/data/soil/awc.init' }"])


# ── the input set's id ────────────────────────────────────────────────────────


def test_the_input_set_id_does_not_depend_on_the_order():
    assert spool.input_set_id([A, B]) == spool.input_set_id([B, A])
    assert spool.input_set_id([A]) != spool.input_set_id([A, B])
    assert spool.input_set_id([A, B]) == hashlib.sha256(f"{A}\n{B}".encode()).hexdigest()


# ── in a run ──────────────────────────────────────────────────────────────────

_RUN_INIT = """{
  Network => '/wbm/data/network/net.asc',
  MT_Precip => { Primary => '/wbm/data/climate/precip.init' },
  MT_Code_Name => { Output_dir => 'wbm/wbm_output/WBM_test', spool_dir => 'spool/', Run_Start => '2000-01-01', Run_End => '2000-12-31' },
  Spinup => { Start => '2000-01-01', End => '2000-12-31', Loops => 1 },
}
"""


def _two_input_snapshot(tmp_path, a_files, b_files, init=_RUN_INIT):
    meta = {**_METADATA, "uses": {**_METADATA["uses"], "modelInputs": [{"id": A}, {"id": B}]}}
    snap = _make_snapshot(tmp_path, metadata=meta)
    (snap / "wbm_init" / "wbm_test.init").write_text(init)
    cfg = _config(tmp_path)
    for mid, files in ((A, a_files), (B, b_files)):
        root = Path(cfg.model_input_path(mid))
        root.mkdir(parents=True, exist_ok=True)
        for rel, body in files.items():
            _put(root, rel, body)
        _put(root, "metadata.json", mid)
        _sums(root)
    return snap, cfg


_DS = "{ Code_Name => 'p', File_Path => '/wbm/data/climate/precip/_YEAR_/P._YEAR_.nc' }\n"


def _files():
    return ({"network/net.asc": "n", "climate/precip.init": _DS, "climate/precip/2000/P.2000.nc": "x"},
            {"soil/awc.nc": "s", "crops/c.nc": "c"})


@pytest.mark.parametrize("build", [build_submit, build_run])
def test_a_run_of_two_inputs_binds_one_view_and_the_cache(tmp_path, build):
    snap, cfg = _two_input_snapshot(tmp_path, *_files())
    _ctx, built = build(SubmitOptions(snapshot_dir=str(snap), simulation_id="sim1", spool="fresh"), cfg)
    view_root = str(tmp_path / "out" / "sim1" / "data")
    assert _find(built, "/wbm/data").host == view_root and _find(built, "/wbm/data").readonly
    assert _find(built, "/wbm/data_init").host == view_root + "/data_init"
    cache = str(tmp_path / "model-inputs")
    assert _find(built, cache).host == cache and _find(built, cache).readonly
    [tree] = built.staged_trees
    assert tree.root == view_root and tree.empty_dirs == ["data_init"]
    stage_files(built)
    data = Path(view_root)
    assert (data / "network" / "net.asc").read_text() == "n"            # from A
    assert (data / "soil" / "awc.nc").read_text() == "s"                # from B
    assert (data / "data_init").is_dir() and not any((data / "data_init").iterdir())
    assert os.path.islink(data / "soil") and os.readlink(data / "soil") == str(Path(cfg.model_input_path(B)) / "soil")
    assert not (data / "metadata.json").exists()
    # staging again rebuilds the view from nothing
    (data / "stray").write_text("x")
    stage_files(built)
    assert not (data / "stray").exists()


def test_a_run_whose_init_names_a_path_no_input_has_is_refused_before_anything_is_staged(tmp_path):
    a_files, b_files = _files()
    del a_files["network/net.asc"]
    snap, cfg = _two_input_snapshot(tmp_path, a_files, b_files)
    with pytest.raises(OpenghmError, match="/wbm/data/network/net.asc"):
        build_submit(SubmitOptions(snapshot_dir=str(snap), simulation_id="sim1"), cfg)
    assert not (tmp_path / "out").exists()


def test_a_run_whose_dataset_init_matches_no_file_is_refused(tmp_path):
    a_files, b_files = _files()
    del a_files["climate/precip/2000/P.2000.nc"]
    snap, cfg = _two_input_snapshot(tmp_path, a_files, b_files)
    with pytest.raises(OpenghmError, match="matches no file"):
        build_run(SubmitOptions(snapshot_dir=str(snap), simulation_id="sim1"), cfg)


def test_the_changes_file_decides_which_paths_are_checked(tmp_path):
    a_files, b_files = _files()
    snap, cfg = _two_input_snapshot(tmp_path, a_files, b_files)
    changes = Changes(code_version=_METADATA["uses"]["modelCode"]["version"],
                      set={"Network": "/wbm/data/network/gone.asc"})
    with pytest.raises(OpenghmError, match="gone.asc"):
        build_run(SubmitOptions(snapshot_dir=str(snap), simulation_id="sim1", changes=changes), cfg)


def test_two_inputs_with_different_bytes_at_a_path_stop_the_run(tmp_path):
    a_files, b_files = _files()
    b_files["network/net.asc"] = "another network"
    snap, cfg = _two_input_snapshot(tmp_path, a_files, b_files)
    with pytest.raises(OpenghmError, match="network/net.asc") as e:
        build_run(SubmitOptions(snapshot_dir=str(snap), simulation_id="sim1"), cfg)
    assert A in str(e.value) and B in str(e.value)


def test_the_identical_file_in_both_inputs_is_accepted(tmp_path):
    a_files, b_files = _files()
    b_files["network/net.asc"] = "n"
    snap, cfg = _two_input_snapshot(tmp_path, a_files, b_files)
    _ctx, built = build_run(SubmitOptions(snapshot_dir=str(snap), simulation_id="sim1"), cfg)
    stage_files(built)
    assert os.readlink(tmp_path / "out" / "sim1" / "data" / "network" / "net.asc") == \
        str(Path(cfg.model_input_path(A)) / "network" / "net.asc")


def test_the_record_and_the_spool_plan_carry_every_input(tmp_path):
    import json
    snap, cfg = _two_input_snapshot(tmp_path, *_files())
    _ctx, built = build_submit(SubmitOptions(snapshot_dir=str(snap), simulation_id="sim1"), cfg)
    side = json.loads(next(f for f in built.generated_files if f.host_path.endswith("simulation.json")).content)
    assert side["model_inputs"] == [A, B]
    assert side["spool_plan"]["model_input_ids"] == [A, B]
    assert built.spool.model_input_paths == [cfg.model_input_path(A), cfg.model_input_path(B)]


def test_a_missing_cache_of_one_input_names_it(tmp_path):
    snap, cfg = _two_input_snapshot(tmp_path, *_files())
    import shutil
    shutil.rmtree(cfg.model_input_path(B))
    with pytest.raises(OpenghmError) as e:
        build_submit(SubmitOptions(snapshot_dir=str(snap), simulation_id="sim1"), cfg)
    assert cfg.model_input_path(B) in str(e.value) and cfg.model_input_path(A) not in str(e.value)
    _ctx, built = build_submit(SubmitOptions(snapshot_dir=str(snap), simulation_id="sim1"), cfg, check_assets=False)
    assert built.staged_trees == []


def test_a_fork_is_resolved_through_both_inputs(tmp_path):
    a_files, b_files = _files()
    b_files["data_init/soil/rooting.init"] = "{ Code_Name => 'rooting', Var_Scale => 1, File_Path => '/wbm/data/soil/awc.nc' }\n"
    a_files["data_init/climate/p.init"] = "{ Code_Name => 'p', File_Path => '/wbm/data/climate/precip/_YEAR_/P._YEAR_.nc' }\n"
    init = _RUN_INIT.replace("Spinup", "rootingDepth => '/wbm/wbm_init/datasets/r2.init',\n  Spinup")
    snap, cfg = _two_input_snapshot(tmp_path, a_files, b_files, init=init)
    forks = [Fork("/wbm/data_init/soil/rooting.init", "/wbm/wbm_init/datasets/r2.init", {"Var_Scale": 2}),
             Fork("/wbm/data/data_init/climate/p.init", "/wbm/wbm_init/datasets/p2.init")]
    changes = Changes(code_version=_METADATA["uses"]["modelCode"]["version"], forks=forks)
    _ctx, built = build_run(SubmitOptions(snapshot_dir=str(snap), simulation_id="sim1", changes=changes), cfg)
    staged = {Path(f.host_path).name: f.content for f in built.generated_files}
    assert w_to_python(staged["r2.init"])["Var_Scale"] == "2"           # from B
    assert w_to_python(staged["p2.init"])["Code_Name"] == "p2"          # from A


def test_a_fork_of_a_file_no_input_has_is_refused(tmp_path):
    snap, cfg = _two_input_snapshot(tmp_path, *_files())
    changes = Changes(code_version=_METADATA["uses"]["modelCode"]["version"],
                      forks=[Fork("/wbm/data_init/soil/none.init", "/wbm/wbm_init/datasets/n.init")])
    with pytest.raises(OpenghmError, match="not a file of the linked model inputs"):
        build_run(SubmitOptions(snapshot_dir=str(snap), simulation_id="sim1", changes=changes), cfg)


# ── sim run --model-input (ADR 0046 section 3) ────────────────────────────────

C = "c3" * 32


def _add_input(cfg, mid, files):
    root = Path(cfg.model_input_path(mid))
    root.mkdir(parents=True, exist_ok=True)
    for rel, body in files.items():
        _put(root, rel, body)
    _put(root, "metadata.json", mid)
    _sums(root)


def _run(snap, cfg, *ids, **kw):
    return build_run(SubmitOptions(snapshot_dir=str(snap), simulation_id="sim1", spool="cache",
                                   model_inputs=list(ids) or None, **kw), cfg)


def _sidecar(built):
    return json.loads(next(f for f in built.generated_files if f.host_path.endswith("simulation.json")).content)


def test_model_inputs_given_replace_the_snapshots_in_the_run_and_its_spool_key(tmp_path):
    snap, cfg = _two_input_snapshot(tmp_path, *_files())
    _add_input(cfg, C, {"soil/other.nc": "o"})
    _c, same = _run(snap, cfg)
    _c, over = _run(snap, cfg, A, C)
    assert _sidecar(same)["model_inputs"] == [A, B]
    side = _sidecar(over)
    assert side["model_inputs"] == [A, C]
    assert side["model_input_paths"] == [cfg.model_input_path(A), cfg.model_input_path(C)]
    assert over.spool.model_input_ids == [A, C]
    assert spool.input_set_id(over.spool.model_input_ids) != spool.input_set_id(same.spool.model_input_ids)
    [tree] = over.staged_trees
    assert dict(tree.links)["soil"] == f"{cfg.model_input_path(C)}/soil"      # C's soil, not B's


def test_the_given_order_is_kept(tmp_path):
    snap, cfg = _two_input_snapshot(tmp_path, *_files())
    _c, built = _run(snap, cfg, B, A)
    assert _sidecar(built)["model_inputs"] == [B, A]


def test_no_option_is_the_snapshots_list(tmp_path):
    snap, cfg = _two_input_snapshot(tmp_path, *_files())
    _c, built = _run(snap, cfg)
    assert _sidecar(built)["model_inputs"] == [A, B]
    assert built.spool.model_input_ids == [A, B]


def test_a_given_list_need_not_match_the_snapshot_metadata_list(tmp_path):
    snap, cfg = _two_input_snapshot(tmp_path, *_files())
    (snap / "metadata.json").write_text(json.dumps({**_METADATA, "uses": {"container": _METADATA["uses"]["container"]}}))
    _c, built = _run(snap, cfg, A, B)
    assert _sidecar(built)["model_inputs"] == [A, B]


def test_a_given_list_that_leaves_out_a_path_the_init_names_is_refused(tmp_path):
    snap, cfg = _two_input_snapshot(tmp_path, *_files())
    with pytest.raises(OpenghmError, match="/wbm/data/network/net.asc"):
        _run(snap, cfg, B)                       # the network is in A only


def test_given_inputs_that_disagree_on_a_path_are_refused_naming_both(tmp_path):
    snap, cfg = _two_input_snapshot(tmp_path, *_files())
    _add_input(cfg, C, {"network/net.asc": "a different network"})
    with pytest.raises(OpenghmError) as e:
        _run(snap, cfg, A, C)
    assert "network/net.asc" in str(e.value) and A in str(e.value) and C in str(e.value)


def test_a_given_input_that_is_not_cached_is_named_with_the_fetch_command(tmp_path):
    snap, cfg = _two_input_snapshot(tmp_path, *_files())
    with pytest.raises(OpenghmError) as e:
        _run(snap, cfg, A, C)
    assert f"openghm model-input fetch {C}" in str(e.value) and cfg.model_input_path(C) in str(e.value)


def test_a_given_input_that_is_not_cached_is_fine_in_a_dry_run(tmp_path):
    snap, cfg = _two_input_snapshot(tmp_path, *_files())
    _c, built = build_run(SubmitOptions(snapshot_dir=str(snap), simulation_id="sim1", model_inputs=[A, C]),
                          cfg, check_assets=False)
    assert _sidecar(built)["model_inputs"] == [A, C] and built.staged_trees == []


@pytest.mark.parametrize("ids, match", [
    ([A, A], "twice"),
    (["nope"], "not a model input id"),
    ([A.upper()], "not a model input id"),
    ([A[:-1]], "not a model input id"),
    ([], "no model input id"),
])
def test_given_ids_that_repeat_or_are_not_ids_are_refused(tmp_path, ids, match):
    snap, cfg = _two_input_snapshot(tmp_path, *_files())
    with pytest.raises(OpenghmError, match=match):
        build_run(SubmitOptions(snapshot_dir=str(snap), simulation_id="sim1", model_inputs=ids), cfg)


def test_the_cli_option_repeats_and_a_bad_id_exits_2(tmp_path):
    from click.testing import CliRunner
    from openghm.cli.main import cli
    snap, cfg = _two_input_snapshot(tmp_path, *_files())
    conf = tmp_path / "config.toml"
    conf.write_text(f'output_base = "{tmp_path / "out"}"\nsif_dir = "{tmp_path / "sif"}"\n'
                    f'model_input_dir = "{tmp_path / "model-inputs"}"\n')
    base = ["sim", "run", str(snap), "--id", "sim1", "--config", str(conf), "--dry-run", "--json"]
    ok = CliRunner().invoke(cli, [*base, "--model-input", B, "--model-input", A])
    assert ok.exit_code == 0, ok.output
    files = {Path(f["hostPath"]).name: f["content"] for f in json.loads(ok.stdout)["generatedFiles"]}
    assert json.loads(files["simulation.json"])["model_inputs"] == [B, A]
    bad = CliRunner().invoke(cli, [*base, "--model-input", "xyz"])
    assert bad.exit_code == 2
