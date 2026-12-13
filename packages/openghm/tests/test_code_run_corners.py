"""Corner cases of ``sim run --code`` on a WBM code basis: the ``pol_key_dir`` bind
(``_polygon_keys_bind``), the changes file's ``code_version``, reruns and sim ids."""

from __future__ import annotations

import json

import pytest
from click.testing import CliRunner

from openghm import wbm_init
from openghm.cli.main import cli
from openghm.errors import OpenghmError
from openghm.run import stage_files
from openghm.sim import _polygon_keys_bind, build_run
from test_code_basis import MID, WBM, changes_file, code_config, listed, make_code, opts  # noqa: F401


def bind(tmp_path, conf: str):
    """The bind ``_polygon_keys_bind`` plans for a code tree whose RIMS.conf is ``conf``."""
    root = tmp_path / "tree"
    (root / "model").mkdir(parents=True, exist_ok=True)
    (root / "model" / "RIMS.conf").write_bytes(conf.encode())
    return _polygon_keys_bind(str(root))


def test_windows_line_endings_still_bind(tmp_path):
    conf = "{\r\n  names_file => '/wbm/data/x.csv',\r\n  pol_key_dir\t=> '/wbm/utilities/keys/',\r\n};\r\n"
    assert bind(tmp_path, conf) == "/wbm/utilities/keys"


def test_double_quotes_and_no_whitespace_around_the_arrow(tmp_path):
    assert bind(tmp_path, '{ pol_key_dir=>"/wbm/utilities/keys/", }') == "/wbm/utilities/keys"


def test_the_last_assignment_wins_as_in_perl(tmp_path):
    conf = "{\n pol_key_dir => '/wbm/utilities/a/',\n pol_key_dir => '/elsewhere/b/',\n};\n"
    assert bind(tmp_path, conf) is None
    conf = "{\n pol_key_dir => '/elsewhere/b/',\n pol_key_dir => '/wbm/utilities/a/',\n};\n"
    assert bind(tmp_path, conf) == "/wbm/utilities/a"


def test_a_quoted_hash_key_is_still_the_key(tmp_path):
    assert bind(tmp_path, "{ 'pol_key_dir' => '/wbm/utilities/k/', };") == "/wbm/utilities/k"
    assert bind(tmp_path, '{ "pol_key_dir" => "/wbm/utilities/k/", };') == "/wbm/utilities/k"


def test_dotdot_and_double_slashes_are_resolved_before_the_prefix_check(tmp_path):
    assert bind(tmp_path, "{ pol_key_dir => '/wbm/utilities/../tmp/k/', };") is None
    assert bind(tmp_path, "{ pol_key_dir => '/wbm/utilities/../model/k/', };") == "/wbm/model/k"
    assert bind(tmp_path, "{ pol_key_dir => '//wbm//utilities/./k/', };") == "/wbm/utilities/k"
    assert bind(tmp_path, "{ pol_key_dir => '/wbm/utilities/..', };") is None


def test_a_pol_key_dir_that_is_a_mount_root_or_a_lookalike_is_not_bound(tmp_path):
    # binding over the mount root would hide the code itself
    for root in ("/wbm/utilities", "/wbm/utilities/", "/wbm/model/", "/wbm/lib_dir"):
        assert bind(tmp_path, f"{{ pol_key_dir => '{root}', }};") is None
    assert bind(tmp_path, "{ pol_key_dir => '/wbm/utilities2/k/', };") is None
    assert bind(tmp_path, "{ pol_key_dir => '/wbm/utilities_x', };") is None


def test_a_changes_file_for_another_revision_of_the_code_is_refused(tmp_path, listed):
    make_code(tmp_path)
    for version in (f"{WBM}-r1", f" {WBM}", f"{WBM}.0"):
        changes = wbm_init.Changes(code_version=version, base="empty", set={"ID": "x"})
        with pytest.raises(OpenghmError, match="code_version"):
            build_run(opts(tmp_path, changes=changes), code_config(tmp_path))


def test_a_rerun_into_an_existing_workdir_plans_the_same_run(tmp_path, listed):
    root = make_code(tmp_path)
    (root / "model" / "RIMS.conf").write_text("{ pol_key_dir => '/wbm/utilities/RIMS_polygon_keys/', };\n")
    cfg = code_config(tmp_path)
    _c, first = build_run(opts(tmp_path), cfg)
    stage_files(first)
    stale = tmp_path / "out/sim1/polygon_keys/old.key"
    stale.write_text("k")
    _c, second = build_run(opts(tmp_path), cfg)
    stage_files(second)
    assert [(m.host, m.container, m.readonly) for m in second.mounts] == \
        [(m.host, m.container, m.readonly) for m in first.mounts]
    assert second.staged_dirs == first.staged_dirs
    assert stale.read_text() == "k"          # keys of the earlier run are the run's own state, kept


@pytest.mark.parametrize("sim_id", [".", "..", ""])
def test_a_sim_id_that_names_a_directory_is_refused(tmp_path, listed, sim_id):
    make_code(tmp_path)
    with pytest.raises(OpenghmError, match="--id"):
        build_run(opts(tmp_path, simulation_id=sim_id), code_config(tmp_path))


def test_dry_run_lists_the_polygon_keys_bind_after_the_utilities_mount(tmp_path, listed):
    root = make_code(tmp_path)
    (root / "model" / "RIMS.conf").write_text("{ pol_key_dir => '/wbm/utilities/RIMS_polygon_keys/', };\n")
    cfg = tmp_path / "config.toml"
    cfg.write_text(f'output_base = "{tmp_path / "out"}"\nsif_dir = "{tmp_path / "sif"}"\n'
                   f'model_input_dir = "{tmp_path / "model-inputs"}"\ncode_dir = "{tmp_path / "code"}"\n')
    r = CliRunner().invoke(cli, ["sim", "run", "--code", f"wbm/{WBM}", "--id", "a.b-c_1", "--model-input",
                                 MID, "--cores", "4", "--walltime", "01:00:00", "--changes",
                                 changes_file(tmp_path), "--config", str(cfg), "--dry-run", "--json"])
    assert r.exit_code == 0, r.output
    line = " ".join(json.loads(r.stdout)["argv"])
    keys = f"{tmp_path}/out/a.b-c_1/polygon_keys:/wbm/utilities/RIMS_polygon_keys"
    assert keys in line and not keys + ":ro" in line
    assert line.index("/wbm/utilities:ro") < line.index(keys)
