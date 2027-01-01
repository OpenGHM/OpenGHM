"""``openghm sample`` (ADR 0060): the request checks, the init and container command, and what is made of
what networkTools writes, with the container replaced by a stub that copies the fixtures.

The fixtures in ``fixtures/point_sampling/`` are trimmed copies of what networkTools wrote on Anvil on 2026-12-15
for the published Wyoming run (``simulation.json`` and the MT likewise, the changes file left out): eleven points,
the first (ID 1) in Alaska; the series has ten id columns (networkTools dropped ID 1 without a word) and, with
snapping, the snap table's ``Lon``, ``Lat`` and ``Snap_Dist`` are shifted one row against ``Site_ID``. ``log_c.txt``
is the first lines of the run that gave ``var_names`` the run's name.
"""

from __future__ import annotations

import json
import math
import shutil
from datetime import date
from pathlib import Path

import pytest
from click.testing import CliRunner

from openghm import sample
from openghm.cli.main import cli

FIX = Path(__file__).parent / "fixtures" / "point_sampling"
SIM_ID = "wyoming_tracking_post_v3"
BOUNDS = (-112.0, 40.0, -104.0, 46.0)          # Wyoming, more or less; Alaska is outside
EXTENT = {"bounds": BOUNDS, "periods": {"daily": ("2000-01-01", "2009-12-31"), "monthly": ("2000-01-16", "2009-12-16")}}


REAL_READ_RUN_EXTENT = sample.read_run_extent


@pytest.fixture(autouse=True)
def _grid(monkeypatch):
    """The run's grid and period come from h5py files; here they are given (one test reads real files)."""
    monkeypatch.setattr(sample, "read_run_extent", lambda sim_dir, sim_id: EXTENT)


@pytest.fixture
def run(tmp_path):
    """A finished run's work directory; the tools-lite image is ``tmp_path/tools-lite.sif`` (see :func:`sample_cli`)."""
    sim = tmp_path / "sims" / SIM_ID
    (sim / "wbm_output" / SIM_ID).mkdir(parents=True)
    (tmp_path / "tools-lite.sif").write_text("sif")
    shutil.copy(FIX / "Wyoming_tracking_Post.MT.csv", sim / "wbm_output" / SIM_ID)
    (sim / "simulation.json").write_text((FIX / "simulation.json").read_text())
    return sim


class Stub:
    """Stands for the container: copies a case of the fixtures into ``raw/`` as networkTools would write it."""

    def __init__(self, monkeypatch, case="out_a", code=0, series=None):
        self.calls = []
        self.case, self.code, self.series = case, code, series
        self.seen = {}
        self.version_calls = []
        self.version_line = "our $THIS_VERSION = '26.6.0';\n"
        monkeypatch.setattr(sample, "_run_logged", self)

    def __call__(self, argv, log_path):
        folder = Path(log_path).parent
        if "-ne" in argv:                      # the version probe: image only, no binds
            self.version_calls.append(argv)
            assert "-B" not in argv
            Path(log_path).write_text(self.version_line)
            return 0
        self.calls.append(argv)
        binds = [argv[i + 1] for i, a in enumerate(argv) if a == "-B"]
        assert len(binds) == 2 and "--env" not in argv and "-e" not in argv[4:]
        assert binds[0].endswith("/wbm_output:/wbm/wbm_output:ro") and binds[1] == f"{folder}:/work"
        assert argv[argv.index("/wbm/utilities/networkTools") - 1] == "perl"
        self.seen = {"result_yet": (folder / "result.json").exists(), "init": (folder / "networktools.init").read_text(),
                     "points": (folder / "input_points.csv").read_text()}
        if self.code:
            shutil.copy(FIX / "log_c.txt", log_path)
            return self.code
        Path(log_path).write_text("done\n")
        text = (FIX / self.case / "series_runoff_d.csv").read_text()
        (folder / "raw" / "series_runoff_d.csv").write_text(self.series(text) if self.series else text)
        if "snap_distance\t=> 0\n" not in self.seen["init"]:
            shutil.copy(FIX / "out_b" / "points_snap.csv", folder / "raw" / "input_points_snap.csv")
        return 0


BASE = ["--id", "t1", "--var", "runoff_d", "--start", "2000-01-01", "--end", "2000-01-03",
        "--points-file", str(FIX / "points.csv"), "--id-col", "ID", "--x-col", "Lon", "--y-col", "Lat"]


def sample_cli(run, tmp_path, *args):
    runner = CliRunner(mix_stderr=False) if "mix_stderr" in CliRunner.__init__.__code__.co_varnames else CliRunner()
    sif = [] if "--sif" in args else ["--sif", str(tmp_path / "tools-lite.sif")]
    return runner.invoke(cli, ["sample", str(run), *args, *sif, "--config", str(tmp_path / "c.toml")])


def folder(run, sid="t1"):
    return run / "tools" / "point_sampling" / sid


def result(run, sid="t1"):
    return json.loads((folder(run, sid) / "result.json").read_text())


def spherical(lon1, lat1, lon2, lat2):
    a1, a2 = math.radians(lat1), math.radians(lat2)
    c = math.sin(a1) * math.sin(a2) + math.cos(a1) * math.cos(a2) * math.cos(math.radians(lon2 - lon1))
    return 6371.0088 * math.acos(c)


# ── done ───────────────────────────────────────────────────────────────────────


def test_snap_0_takes_the_nearest_cell_and_names_the_point_outside_the_grid(run, tmp_path, monkeypatch):
    stub = Stub(monkeypatch, "out_a")
    r = sample_cli(run, tmp_path, *BASE, "--snap-km", "0")
    assert r.exit_code == 0, r.stderr
    res = result(run)
    assert res["ok"] is True and res["exit_code"] == 0 and res["series_file"] == "series.csv"
    assert res["counts"] == {"asked": 11, "ok": 10, "outside": 1, "no_data": 0}
    by_id = {p["id"]: p for p in res["points"]}
    assert by_id["1"]["status"] == "outside" and by_id["1"]["snap_km"] is None
    assert by_id["369"] == {"id": "369", "lon": -107.213542, "lat": 44.568126, "status": "ok",
                            "snap_lon": None, "snap_lat": None, "snap_km": None}
    # only the points inside the grid are sent, with networkTools' own header
    assert stub.seen["points"].splitlines()[:2] == ["ID,Lon,Lat", "369,-107.213542,44.568126"]
    assert "\n1," not in stub.seen["points"]
    assert "snap_distance\t=> 0\n" in stub.seen["init"]
    csv_text = (folder(run) / "series.csv").read_text().splitlines()
    assert csv_text[0] == "date,369,371,373,378,379,381,384,385,398,399"
    tsv = (FIX / "out_a" / "series_runoff_d.csv").read_text().splitlines()
    assert csv_text[1:] == [",".join(line.split("\t")) for line in tsv[1:]]
    assert (folder(run) / "points.csv").read_text().splitlines()[:3] == [
        "id,lon,lat,status,snap_lon,snap_lat,snap_km",
        "1,-153.026649,57.651485,outside,,,",
        "369,-107.213542,44.568126,ok,,,",
    ]
    assert (folder(run) / "request.json").is_file() and (folder(run) / "networktools.log").is_file()


def test_snap_20_computes_the_distance_itself_from_the_shifted_snap_table(run, tmp_path, monkeypatch):
    Stub(monkeypatch, "out_b")
    r = sample_cli(run, tmp_path, *BASE, "--snap-km", "20", "--json")
    assert r.exit_code == 0, r.stderr
    res = result(run)
    by_id = {p["id"]: p for p in res["points"]}
    # the table's own row for 369 says Lon -153.03 and Snap_Dist 3424.9 (the dropped point's); neither is used
    p = by_id["369"]
    assert (p["snap_lon"], p["snap_lat"]) == (-107.124999999992, 44.7083333333535)
    assert p["snap_km"] == pytest.approx(spherical(-107.213542, 44.568126, -107.124999999992, 44.7083333333535), abs=0.01)
    assert 10 < p["snap_km"] < 25
    assert by_id["398"]["snap_km"] == pytest.approx(spherical(-109.044413, 43.209951, -108.874999999992, 43.2083333333533), abs=0.01)
    assert by_id["1"]["status"] == "outside" and by_id["1"]["snap_lon"] is None
    assert res["counts"]["ok"] == 10
    # --json is result.json
    assert json.loads(r.stdout) == res


def test_a_point_networktools_dropped_is_outside_too(run, tmp_path, monkeypatch):
    def without_385(text):
        rows = [ln.split("\t") for ln in text.splitlines()]
        i = rows[0].index("385")
        return "\n".join("\t".join(c for j, c in enumerate(r) if j != i) for r in rows) + "\n"

    Stub(monkeypatch, "out_a", series=without_385)
    r = sample_cli(run, tmp_path, *BASE)
    assert r.exit_code == 0, r.stderr
    res = result(run)
    assert res["ok"] is True
    assert {p["id"]: p["status"] for p in res["points"]}["385"] == "outside"
    assert res["counts"]["outside"] == 2
    assert any("river network" in p and "385" in p for p in res["problems"])
    assert "385" not in (folder(run) / "series.csv").read_text().splitlines()[0]


def test_result_json_is_written_last_and_no_scratch_is_left(run, tmp_path, monkeypatch):
    stub = Stub(monkeypatch)
    written = []
    real = sample._write_json_atomic
    monkeypatch.setattr(sample, "_write_json_atomic", lambda path, data: (
        written.append(sorted(p.name for p in Path(path).parent.iterdir())), real(path, data))[1])
    assert sample_cli(run, tmp_path, *BASE).exit_code == 0
    assert stub.seen["result_yet"] is False
    assert {"request.json", "input_points.csv", "networktools.init", "networktools.log", "raw", "series.csv",
            "points.csv"} <= set(written[0]) and "result.json" not in written[0]
    assert not list(folder(run).glob("*.tmp")) and not (folder(run) / "_version.txt").exists()


def test_a_points_file_may_be_tab_separated(run, tmp_path, monkeypatch):
    Stub(monkeypatch)
    f = tmp_path / "p.tsv"
    f.write_text("site\tx\ty\tname\n369\t-107.2\t44.5\tone\n371\t-110.8\t44.1\ttwo\n")
    r = sample_cli(run, tmp_path, "--id", "t1", "--var", "runoff_d", "--start", "2000-01-01", "--end", "2000-01-03",
                   "--points-file", str(f), "--id-col", "site", "--x-col", "x", "--y-col", "y")
    assert r.exit_code == 0, r.stderr
    assert [p["id"] for p in result(run)["points"]] == ["369", "371"]


def test_point_options(run, tmp_path, monkeypatch):
    stub = Stub(monkeypatch)
    r = sample_cli(run, tmp_path, "--id", "t1", "--var", "runoff_d", "--start", "2000-01-01", "--end", "2000-01-03",
                   "--point", "369,-107.213542,44.568126", "--point", "371,-106.781869,44.513870")
    assert r.exit_code == 0, r.stderr
    assert stub.seen["points"] == "ID,Lon,Lat\n369,-107.213542,44.568126\n371,-106.78186900000001,44.51387\n" or \
        stub.seen["points"].startswith("ID,Lon,Lat\n369,-107.213542,44.568126\n371,-106.781869,44.51387")


# ── dry run ────────────────────────────────────────────────────────────────────


def test_dry_run_prints_the_init_and_the_command_and_writes_nothing(run, tmp_path, monkeypatch):
    stub = Stub(monkeypatch)
    r = sample_cli(run, tmp_path, *BASE, "--snap-km", "20", "--dry-run", "--json")
    assert r.exit_code == 0, r.stderr
    out = json.loads(r.stdout)
    assert out["dry_run"] is True and not stub.calls and not (run / "tools").exists()
    assert out["init"] == (
        "{\n  wbm_site_data => {\n"
        f"\tWBM_dir\t\t=> '/wbm/wbm_output/{SIM_ID}',\n"
        "\tvar_names\t=> 'runoff_d',\n\tfile_base_out\t=> '/work/raw/series',\n"
        "\tpoints_file\t=> '/work/input_points.csv',\n\tpoints_ID\t=> 'ID',\n\tpoints_X\t=> 'Lon',\n"
        "\tpoints_Y\t=> 'Lat',\n\tstart_date\t=> '2000-01-01',\n\tend_date\t=> '2000-01-03',\n"
        "\tsnap_distance\t=> 20\n  },\n}\n")
    argv = out["argv"]
    sif = str(tmp_path / "tools-lite.sif")
    assert argv == ["singularity", "exec", "-c", "-e", "-B", f"{run}/wbm_output:/wbm/wbm_output:ro",
                    "-B", f"{folder(run)}:/work", sif, "perl", "/wbm/utilities/networkTools", "/work/networktools.init"]
    assert out["container"]["image"] == sif
    assert out["outside_grid"] == ["1"]


def test_dry_run_with_docker(run, tmp_path):
    r = sample_cli(run, tmp_path, *BASE, "--dry-run", "--json", "--runtime", "docker")
    argv = json.loads(r.stdout)["argv"]
    assert argv[:3] == ["docker", "run", "--rm"] and "-c" not in argv
    assert argv.count("-v") == 2 and "--env" not in argv and "-e" not in argv


# ── refused (exit 2) ───────────────────────────────────────────────────────────


@pytest.mark.parametrize("change,message", [
    (["--id", "a/b"], "--id"),
    (["--id", ".."], "--id"),
    (["--var", "runoff d"], "--var"),
    (["--var", "Wyoming_tracking_Post_runoff_d"], "use --var runoff_d"),
    (["--var", "nonsense_d"], "not an output of this run"),
    (["--var", "runoff_dc"], "not an output of this run"),
    (["--start", "2000-1-1"], "YYYY-MM-DD"),
    (["--end", "1999-12-31"], "before --start"),
    (["--start", "1999-12-31"], "not inside the run's daily output"),
    (["--end", "2010-01-01"], "not inside the run's daily output"),
    (["--snap-km", "-1"], "--snap-km"),
    (["--x-col", "Nope"], "no column 'Nope'"),
])
def test_refusals_exit_2_and_leave_nothing(run, tmp_path, monkeypatch, change, message):
    stub = Stub(monkeypatch)
    args = list(BASE)
    if change[0] in args:
        args[args.index(change[0]) + 1] = change[1]
    else:
        args += change
    r = sample_cli(run, tmp_path, *args)
    assert r.exit_code == 2, (r.stdout, r.stderr)
    assert message in r.stderr
    assert not stub.calls and not (run / "tools").exists()


def test_point_checks(run, tmp_path, monkeypatch):
    stub = Stub(monkeypatch)
    common = ["--id", "t1", "--var", "runoff_d", "--start", "2000-01-01", "--end", "2000-01-03"]
    cases = [
        ([], "no points"),
        (["--point", "a,1,2", "--point", "a,3,4"], "unique"),
        (["--point", "a,181,2"], "longitude"),
        (["--point", "a,1,91"], "latitude"),
        (["--point", "a,x,2"], "not a number"),
        (["--point", "a\tb,1,2"], "may not contain"),
        (["--point", "Date,1,2"], "may not contain"),
        (["--point", "a,1"], "expected ID,LON,LAT"),
        (["--point", "a,1,2", "--points-file", str(FIX / "points.csv")], "not both"),
        (["--points-file", str(FIX / "points.csv")], "--id-col"),
        ([a for i in range(sample.SAMPLE_MAX_POINTS + 1) for a in ("--point", f"p{i},-107,44")], "limit of 200"),
    ]
    for extra, message in cases:
        r = sample_cli(run, tmp_path, *common, *extra)
        assert r.exit_code == 2 and message in r.stderr, (extra[:2], r.stderr)
    assert not stub.calls and not (run / "tools").exists()


def test_exactly_the_limit_is_allowed(run, tmp_path, monkeypatch):
    Stub(monkeypatch)
    pts = [a for i in range(sample.SAMPLE_MAX_POINTS) for a in ("--point", f"p{i},-107,44")]
    r = sample_cli(run, tmp_path, "--id", "t1", "--var", "runoff_d", "--start", "2000-01-01", "--end", "2000-01-03",
                   *pts, "--dry-run")
    assert r.exit_code == 0, r.stderr


def test_an_id_that_is_taken_is_refused_unless_forced(run, tmp_path, monkeypatch):
    stub = Stub(monkeypatch)
    assert sample_cli(run, tmp_path, *BASE).exit_code == 0
    r = sample_cli(run, tmp_path, *BASE)
    assert r.exit_code == 2 and "--force" in r.stderr and len(stub.calls) == 1
    assert sample_cli(run, tmp_path, *BASE, "--force").exit_code == 0 and len(stub.calls) == 2


def test_the_image_must_be_there_exit_3_naming_it(run, tmp_path, monkeypatch):
    stub = Stub(monkeypatch)
    (tmp_path / "tools-lite.sif").unlink()
    r = sample_cli(run, tmp_path, *BASE)
    assert r.exit_code == 3 and str(tmp_path / "tools-lite.sif") in r.stderr and "sif pull wbm-tools-lite" in r.stderr
    assert not stub.calls and not (run / "tools").exists()


def test_the_image_defaults_to_the_configs_sif_like_network(run, tmp_path, monkeypatch):
    Stub(monkeypatch)
    cfg = tmp_path / "c.toml"
    cfg.write_text(f'sif = "{tmp_path / "tools-lite.sif"}"\n')
    r = CliRunner().invoke(cli, ["sample", str(run), *BASE, "--dry-run", "--json", "--config", str(cfg)])
    assert r.exit_code == 0, r.output
    assert json.loads(r.stdout)["argv"][-4] == str(tmp_path / "tools-lite.sif")


def test_the_run_s_own_code_and_image_are_not_needed(run, tmp_path, monkeypatch):
    """simulation.json is read for the run's id only: its image, code and mounts may be gone or nonsense."""
    stub = Stub(monkeypatch)
    (run / "simulation.json").write_text(json.dumps({"simulation_id": SIM_ID}))
    assert sample_cli(run, tmp_path, *BASE).exit_code == 0 and len(stub.calls) == 1


def test_result_says_what_container_ran(run, tmp_path, monkeypatch):
    stub = Stub(monkeypatch)
    assert sample_cli(run, tmp_path, *BASE).exit_code == 0
    c = result(run)["container"]
    sif = tmp_path / "tools-lite.sif"
    assert c["image"] == str(sif) and c["networkTools"] == "26.6.0"
    assert c["image_size"] == 3 and c["image_mtime"].endswith("Z") and c["image_sha256"] is None
    assert len(stub.version_calls) == 1 and stub.version_calls[0][-1] == "/wbm/utilities/networkTools"


def test_an_unreadable_networktools_version_is_null_not_fatal(run, tmp_path, monkeypatch):
    stub = Stub(monkeypatch)
    stub.version_line = "nothing here\n"
    assert sample_cli(run, tmp_path, *BASE).exit_code == 0
    assert result(run)["container"]["networkTools"] is None


def test_the_manifest_digest_is_recorded_for_the_cached_catalogue_copy(tmp_path, monkeypatch):
    from dataclasses import replace

    from openghm import assets
    from openghm.config import Config

    spec = replace(assets.BUILTIN_MANIFEST["wbm-tools-lite:2026-05-31"], size=4)    # a small stand-in file
    monkeypatch.setattr(assets, "BUILTIN_MANIFEST", {spec.key: spec})
    cfg = Config(sif_dir=str(tmp_path / "sif"))
    path = Path(assets.cache_path(cfg, spec))
    path.parent.mkdir(parents=True)
    path.write_bytes(b"xxxx")
    assert sample.image_identity(cfg, "singularity", str(path))["image_sha256"] == spec.sha256
    other = tmp_path / "other.sif"
    other.write_bytes(b"xxxx")
    assert sample.image_identity(cfg, "singularity", str(other))["image_sha256"] is None


# ── ran and failed (exit 1) ────────────────────────────────────────────────────


def test_networktools_failing_is_exit_1_with_its_message_in_the_record(run, tmp_path, monkeypatch):
    Stub(monkeypatch, code=255)
    r = sample_cli(run, tmp_path, *BASE, "--json")
    assert r.exit_code == 1
    res = result(run)
    assert json.loads(r.stdout) == res
    assert res["ok"] is False and res["exit_code"] == 255 and res["series_file"] is None
    assert "Error in get_datasetID" in res["tail"][0] and any("255" in p for p in res["problems"])
    # asked of networkTools and not answered: not "outside"
    assert res["counts"]["outside"] == 1 and res["counts"]["no_data"] == 10
    assert not (folder(run) / "series.csv").exists()


def test_a_series_that_lacks_requested_days_is_not_ok(run, tmp_path, monkeypatch):
    Stub(monkeypatch)
    r = sample_cli(run, tmp_path, *BASE[:BASE.index("--end") + 1], "2000-01-05", *BASE[BASE.index("--end") + 2:])
    assert r.exit_code == 1
    res = result(run)
    assert res["ok"] is False and any("lacks 2 of the requested days" in p for p in res["problems"])


def test_every_point_outside_the_grid_runs_nothing(run, tmp_path, monkeypatch):
    stub = Stub(monkeypatch)
    r = sample_cli(run, tmp_path, "--id", "t1", "--var", "runoff_d", "--start", "2000-01-01", "--end", "2000-01-03",
                   "--point", "1,-153.0,57.6", "--point", "2,10,10")
    assert r.exit_code == 1 and not stub.calls
    res = result(run)
    assert res["ok"] is False and res["counts"] == {"asked": 2, "ok": 0, "outside": 2, "no_data": 0}
    assert res["exit_code"] is None and any("inside the run's grid" in p for p in res["problems"])


def test_every_point_dropped_by_networktools_is_not_ok(run, tmp_path, monkeypatch):
    Stub(monkeypatch, series=lambda text: text.splitlines()[0].split("\t")[0] + "\n")
    r = sample_cli(run, tmp_path, *BASE)
    assert r.exit_code == 1
    res = result(run)
    assert res["ok"] is False and res["counts"]["ok"] == 0 and res["counts"]["outside"] == 11


def test_networktools_stopping_because_no_point_is_left_names_them_outside(run, tmp_path, monkeypatch):
    stub = Stub(monkeypatch)

    def none_left(argv, log_path):
        code = stub(argv, log_path)
        if "-ne" in argv:
            return code
        Path(log_path).write_text("\n   No points to extract are in the WBM spatial domain. Aborting...\n")
        return 255

    monkeypatch.setattr(sample, "_run_logged", none_left)
    r = sample_cli(run, tmp_path, *BASE)
    assert r.exit_code == 1
    res = result(run)
    assert res["counts"] == {"asked": 11, "ok": 0, "outside": 11, "no_data": 0}
    assert res["problems"][0].startswith("none of the points is on the model's river network")


@pytest.mark.parametrize("written, wanted", [("2000-02-00", "2000-02"), ("2000-00-00", "2000"), ("2000-10-20", "2000-10-20")])
def test_a_month_and_a_year_are_written_as_dates_a_reader_takes(tmp_path, written, wanted):
    (tmp_path / "s.csv").write_text(f"Date\tA\n{written}\t1.50\n")
    assert sample.read_series(str(tmp_path / "s.csv")) == (["A"], [[wanted, "1.50"]])


def test_a_variable_with_no_files_at_that_resolution_is_refused(run, tmp_path, monkeypatch):
    monkeypatch.setattr(sample, "read_run_extent", lambda *a: {**EXTENT, "files": {"runoff_m"}})
    stub = Stub(monkeypatch)
    r = sample_cli(run, tmp_path, *BASE)
    assert r.exit_code == 2 and not stub.calls and "no files of runoff_d" in r.stderr


def test_an_unexpected_error_still_leaves_a_result(run, tmp_path, monkeypatch):
    def boom(argv, log_path):
        raise MemoryError("no memory")

    monkeypatch.setattr(sample, "_run_logged", boom)
    r = sample_cli(run, tmp_path, *BASE)
    assert r.exit_code == 1
    res = result(run)
    assert res["ok"] is False and any("MemoryError" in p for p in res["problems"])
    assert res["container"]["networkTools"] is None


# ── the run is not there (exit 3) ──────────────────────────────────────────────


def test_no_output_is_exit_3(run, tmp_path, monkeypatch):
    stub = Stub(monkeypatch)
    shutil.rmtree(run / "wbm_output")
    r = sample_cli(run, tmp_path, *BASE)
    assert r.exit_code == 3 and "holds no run" in r.stderr and not stub.calls


def test_no_simulation_json_is_exit_3(run, tmp_path, monkeypatch):
    Stub(monkeypatch)
    (run / "simulation.json").unlink()
    assert sample_cli(run, tmp_path, *BASE).exit_code == 3
    assert sample_cli(tmp_path / "nowhere", tmp_path, *BASE).exit_code == 3


# ── pieces ─────────────────────────────────────────────────────────────────────


def test_the_run_name_is_not_needed_to_find_the_variables():
    variables, codes = sample.read_mt_variables((FIX / "Wyoming_tracking_Post.MT.csv").read_text())
    # climatology and the input datasets after the blank line are not variables
    assert variables == {"runoff_d": "daily", "runoff_m": "monthly", "discharge_d": "daily"}
    assert "Wyoming_tracking_Post_runoff_d" in codes


def test_period_by_resolution():
    periods = EXTENT["periods"]
    sample.check_period("monthly", periods, date(2000, 1, 1), date(2009, 12, 31))   # inside by month
    sample.check_period("daily", periods, date(2000, 1, 1), date(2009, 12, 31))
    with pytest.raises(sample.Refused):
        sample.check_period("monthly", periods, date(1999, 12, 1), date(2000, 1, 31))


def test_haversine():
    assert sample.haversine_km(0, 0, 0, 1) == pytest.approx(111.195, abs=0.01)
    assert sample.haversine_km(-107.2, 44.5, -107.2, 44.5) == 0


def test_the_grid_and_period_are_read_from_the_runs_files(tmp_path, monkeypatch):
    monkeypatch.setattr(sample, "read_run_extent", REAL_READ_RUN_EXTENT)
    np = pytest.importorskip("numpy")
    h5py = pytest.importorskip("h5py")
    out = tmp_path / "sim" / "wbm_output" / "r1" / "daily"
    out.mkdir(parents=True)
    with h5py.File(out / "wbm_2000.nc", "w") as f:
        f["lat"] = 40.25 + 0.5 * np.arange(6)
        f["lon"] = -100.75 + 0.5 * np.arange(8)
        t = f.create_dataset("time", data=np.arange(36524, 36524 + 3))      # 2000-01-01 + days (days since 1900)
        t.attrs["units"] = "days since 1900-01-01"
        f.create_dataset("runoff", data=np.zeros((3, 6, 8), dtype="f4"))
    (tmp_path / "sim" / "wbm_output" / "r1" / "r1.MT.csv").write_text("Code_Name\tVar_Name\tTime_Series\n")
    ext = sample.read_run_extent(str(tmp_path / "sim"), "r1")
    assert ext["bounds"] == pytest.approx((-101.0, 40.0, -97.0, 43.0))
    assert ext["periods"]["daily"] == ("2000-01-01", "2000-01-03")
    assert ext["files"] == {"runoff_d"}


def test_without_the_extra_the_two_checks_are_skipped_and_said(run, tmp_path, monkeypatch):
    def missing(sim_dir, sim_id):
        raise RuntimeError("this command needs h5py")

    monkeypatch.setattr(sample, "read_run_extent", missing)
    stub = Stub(monkeypatch)
    r = sample_cli(run, tmp_path, *BASE)
    assert r.exit_code == 0, r.stderr
    res = result(run)
    assert any("could not be read" in p for p in res["problems"])
    assert "\n1," in stub.seen["points"].replace("ID,Lon,Lat\n", "\n")     # Alaska is sent; networkTools drops it
    assert {p["id"]: p["status"] for p in res["points"]}["1"] == "outside"
