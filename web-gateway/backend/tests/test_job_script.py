"""The bash body a gateway job runs (ADR 0025): a golden for the default v2
draft, the changes file (ADR 0038) a changed draft adds, and hostile inputs.

Pure: no Mongo, no request, no SSH.
"""

from __future__ import annotations

import json
import shlex
import subprocess
from pathlib import Path

import pytest

from app.models.job import JobParameters, SlurmConfig, SpatialDomain
from app.services import job_script
from app.services.job_script import SubmitInputError, render_job_body
from route_helpers import changes_in

EXAMPLE = (
    Path(__file__).parents[3]
    / "schemas/snapshot-spec/examples/wbm_storage_v2.0.0.json"
)
HOME = "/home/x-openghm/apps/openghm/abc1234"
CACHE = "/anvil/scratch/x-openghm/cache"
LOCK = "/home/x-openghm/apps/openghm/locks/fetch.lock"
SNAPSHOT_ID = "fc66a2cdeee9d456f83bc0b0a6f00cd447b0194c124a3bb4008a02990779ec89"
SIM_ID = "sim-20260930-0a1b2c"
WORK_DIR = f"/anvil/scratch/x-openghm/simulations/{SIM_ID}"
CODE_VERSION = "23.9.0"


@pytest.fixture(scope="module")
def v2() -> dict:
    return json.loads(EXAMPLE.read_text())


def _body(**overrides) -> str:
    kwargs = dict(
        snapshot_id=SNAPSHOT_ID,
        sim_id=SIM_ID,
        openghm_home=HOME,
        cache_dir=CACHE,
        fetch_lock=LOCK,
        work_dir=WORK_DIR,
    )
    return render_job_body(**{**kwargs, **overrides})


def _params(snapshot: dict, **changes) -> JobParameters:
    return job_script.snapshot_defaults(snapshot).model_copy(update=changes)


# ---- golden ----------------------------------------------------------------


def test_default_v2_draft_renders_the_golden_body_with_no_overrides(v2):
    overrides = job_script.run_overrides(_params(v2), v2)
    assert overrides == job_script.RunOverrides(None, None, None)
    assert overrides.changes == {}
    body = _body(changes=overrides.changes, code_version=CODE_VERSION)
    assert body == f"""\
set -euo pipefail
OPENGHM={HOME}/bin/openghm
CONFIG={HOME}/gateway.toml
CACHE={CACHE}
PY={HOME}/venv/bin/python
export OG_SNAPSHOT_ID={SNAPSHOT_ID} OG_SIM_ID={SIM_ID} OG_COMMIT=abc1234
export OG_WORK_DIR={WORK_DIR}
OG_STARTED=$(date -u +%Y-%m-%dT%H:%M:%SZ)
OG_PHASE=fetch OG_SIGNAL= STEP_RC=0
export OG_STARTED OG_PHASE OG_SIGNAL OG_RC_fetch OG_RC_run
step() {{
  OG_PHASE=$1; shift
  eval "OG_RC_$OG_PHASE="
  local rc=0
  "$@" || rc=$?
  eval "OG_RC_$OG_PHASE=$rc"
  [ "$rc" -eq 0 ] || STEP_RC=$rc
  return "$rc"
}}
finish() {{
  local status=$?
  set +e
  trap - EXIT
  "$PY" - <<'PYEOF'
{job_script.OUTCOME_PY}PYEOF
  local verdict=$?
  if [ "$verdict" -ne 0 ] && [ "$verdict" -ne 10 ]; then
    echo "openghm: outcome.json was not written" >&2
  fi
  [ "$status" -ne 0 ] && exit "$status"
  [ "$STEP_RC" -ne 0 ] && exit "$STEP_RC"
  case $verdict in
    0) exit 0 ;;
    10) exit 3 ;;
    *) exit 4 ;;
  esac
}}
trap finish EXIT
trap 'OG_SIGNAL=TERM; exit 143' TERM
trap 'OG_SIGNAL=INT; exit 130' INT
trap 'OG_SIGNAL=HUP; exit 129' HUP
if [ "${{SLURM_RESTART_COUNT:-0}}" != 0 ]; then
  echo "openghm: SLURM requeued this job (restart count $SLURM_RESTART_COUNT); not running it again" >&2
  exit 75
fi
if [ -n "${{SLURM_JOB_ID:-}}" ]; then
  scontrol update JobId="$SLURM_JOB_ID" Requeue=0 \\
    || echo "openghm: warning: could not turn requeueing off for this job" >&2
fi
echo "openghm $("$OPENGHM" --version) commit abc1234"
mkdir -p "$CACHE/snapshots"
step fetch flock {LOCK} bash -euc '"$0" snapshot fetch --config "$1" {SNAPSHOT_ID} --dest "$2/{SNAPSHOT_ID}" --no-model-input && "$0" sim fetch-inputs --config "$1" "$2/{SNAPSHOT_ID}"' "$OPENGHM" "$CONFIG" "$CACHE/snapshots"
step run "$OPENGHM" sim run --config "$CONFIG" "$CACHE/snapshots/{SNAPSHOT_ID}" --id {SIM_ID} --spool cache
OG_PHASE=check"""


def test_the_requeue_guard_comes_before_the_fetch_and_after_the_traps(v2):
    body = _body()
    guard = body.index('if [ "${SLURM_RESTART_COUNT')
    assert body.index("trap 'OG_SIGNAL=HUP") < guard < body.index("step fetch")
    assert body.index("Requeue=0") < body.index("step fetch")


def test_the_outcome_writer_is_python_3_9_stdlib_only():
    """It runs in the toolkit venv on Anvil (3.9): no `X | Y`, no `match`, and
    nothing outside the standard library."""
    import ast

    tree = ast.parse(job_script.OUTCOME_PY, feature_version=(3, 9))
    imported = {
        alias.name.split(".")[0]
        for node in ast.walk(tree)
        if isinstance(node, (ast.Import, ast.ImportFrom))
        for alias in (node.names if isinstance(node, ast.Import) else [ast.alias(node.module)])
    }
    assert imported <= {"json", "os", "re", "socket", "stat", "sys", "tempfile", "collections", "datetime"}


def test_a_changed_period_and_variables_become_one_changes_file(v2):
    params = _params(
        v2,
        temporal_range_start="2000-06-01",
        temporal_range_end="2001-06-30",
        variables=["runoff", "discharge"],
    )
    overrides = job_script.run_overrides(params, v2)
    assert overrides == job_script.RunOverrides(
        "2000-06-01", "2001-06-30", "runoff discharge"
    )
    assert overrides.changes == {
        "MT_Code_Name.Run_Start": "2000-06-01",
        "MT_Code_Name.Run_End": "2001-06-30",
        "Output_vars": "runoff discharge",
    }
    body = _body(changes=overrides.changes, code_version=CODE_VERSION)
    assert changes_in(body) == {
        "code_version": CODE_VERSION,
        "set": {
            "MT_Code_Name.Run_Start": "2000-06-01",
            "MT_Code_Name.Run_End": "2001-06-30",
            "Output_vars": "runoff discharge",
        },
    }
    run_line = body.splitlines()[-2]
    assert run_line == (
        f'step run "$OPENGHM" sim run --config "$CONFIG" "$CACHE/snapshots/{SNAPSHOT_ID}" '
        f'--id {SIM_ID} --changes "$OG_WORK_DIR/changes.json" --spool cache'
    )
    for removed in ("--run-start", "--run-end", "--output-vars", "--post-processing"):
        assert removed not in body


def test_the_changes_file_is_written_before_the_fetch_by_the_script_itself(v2):
    """A continuation (ADR 0037) runs the stored script again, so the file comes from
    the script, into the work directory, through a heredoc nothing expands in."""
    body = _body(changes={"Output_vars": "runoff"}, code_version=CODE_VERSION)
    lines = body.splitlines()
    assert lines[-1] == "OG_PHASE=check"
    assert lines[-2].startswith('step run "$OPENGHM" sim run ')
    assert lines[-3].startswith("step fetch ")
    assert lines[-3].endswith('--changes "$3"\' "$OPENGHM" "$CONFIG" "$CACHE/snapshots" "$OG_WORK_DIR/changes.json"')
    assert lines[-4] == "OPENGHM_CHANGES"
    assert lines[-5] == "}"
    opening = lines.index("cat > \"$OG_WORK_DIR/changes.json\" <<'OPENGHM_CHANGES'")
    assert lines[opening - 1] == 'mkdir -p "$OG_WORK_DIR"'


def test_the_changes_file_is_ascii_sorted_json():
    body = _body(
        changes={"Output_vars": "runoff", "MT_Code_Name.Run_End": "2000-12-31", "wbmParam.alpha": 0.5},
        code_version=CODE_VERSION,
    )
    start = body.index("<<'OPENGHM_CHANGES'\n") + len("<<'OPENGHM_CHANGES'\n")
    text = body[start : body.index("\nOPENGHM_CHANGES\n", start)]
    assert text.isascii()
    assert text == json.dumps(json.loads(text), sort_keys=True, indent=2)
    assert list(json.loads(text)["set"]) == sorted(json.loads(text)["set"])


def test_a_draft_with_no_difference_writes_no_changes_file_and_passes_no_flag():
    for body in (_body(), _body(changes={}, code_version=CODE_VERSION), _body(changes=None)):
        assert "OPENGHM_CHANGES" not in body
        assert "changes.json" not in body
        assert "--changes" not in body


def test_only_what_differs_from_the_snapshot_is_in_the_changes(v2):
    only_end = job_script.run_overrides(_params(v2, temporal_range_end="2000-12-31"), v2)
    assert only_end == job_script.RunOverrides(None, "2000-12-31", None)
    assert only_end.changes == {"MT_Code_Name.Run_End": "2000-12-31"}
    only_vars = job_script.run_overrides(_params(v2, variables=["runoff"]), v2)
    assert only_vars == job_script.RunOverrides(None, None, "runoff")
    assert only_vars.changes == {"Output_vars": "runoff"}


@pytest.mark.parametrize(
    "choice, run", [("standard", 0), ("climatology", 1)]
)
def test_the_post_processing_choice_is_the_integer_run_of_its_block(choice, run):
    changes = job_script.RunOverrides(post_processing=choice).changes
    assert changes == {"PostProcessing.Run": run}
    assert type(changes["PostProcessing.Run"]) is int
    body = _body(changes=changes, code_version=CODE_VERSION)
    assert changes_in(body)["set"] == {"PostProcessing.Run": run}


def test_the_changes_need_the_snapshots_code_version():
    with pytest.raises(SubmitInputError, match="modelCode"):
        _body(changes={"Output_vars": "runoff"})
    with pytest.raises(SubmitInputError, match="modelCode"):
        _body(changes={"Output_vars": "runoff"}, code_version="")


def test_the_code_version_is_read_from_uses_model_code(v2):
    assert job_script.model_code_version(v2) == v2["uses"]["modelCode"]["version"] == CODE_VERSION
    assert job_script.model_code_version({}) is None
    assert job_script.model_code_version({"uses": {}}) is None
    assert job_script.model_code_version({"uses": {"modelCode": {"version": ""}}}) is None


def test_the_body_is_valid_bash(v2):
    body = _body(
        changes={"MT_Code_Name.Run_Start": "2000-06-01", "Output_vars": "runoff discharge"},
        code_version=CODE_VERSION,
    )
    subprocess.run(["bash", "-n"], input=body, text=True, check=True)


def test_bash_writes_the_changes_file_exactly(tmp_path):
    """Run the heredoc itself: the file bash writes is the JSON, byte for byte, even
    with `$`, backticks, quotes and a line that is the delimiter's prefix in a value."""
    changes = {
        "Output_vars": "runoff discharge",
        "Odd.Value": "$(touch /tmp/x) `id` \"q\" 'q' \\ OPENGHM_CHANGES é",
        "PostProcessing.Run": 1,
    }
    body = _body(changes=changes, code_version=CODE_VERSION)
    script = body[body.index('mkdir -p "$OG_WORK_DIR"') : body.index("step fetch")]
    work = tmp_path / "work"
    subprocess.run(
        ["bash", "-c", "set -euo pipefail\n" + script],
        env={"OG_WORK_DIR": str(work), "PATH": "/usr/bin:/bin"},
        check=True,
    )
    written = (work / "changes.json").read_text()
    assert json.loads(written) == {"code_version": CODE_VERSION, "set": changes}
    assert written == job_script.render_changes_file(changes, CODE_VERSION) + "\n"
    assert written.isascii()


# ---- the changes file's own checks ------------------------------------------


@pytest.mark.parametrize(
    "key", ["", "a b", "a..b", ".a", "a.", "1a", "a-b", "a;b", "a\nb", "$(id)", "a.b c"]
)
def test_a_key_that_is_not_an_init_key_path_is_refused(key):
    with pytest.raises(SubmitInputError, match="init key path"):
        job_script.render_changes_file({key: 1}, CODE_VERSION)


@pytest.mark.parametrize("value", [None, True, [1], {"a": 1}, float("nan"), float("inf")])
def test_a_value_that_is_not_a_string_or_a_number_is_refused(value):
    with pytest.raises(SubmitInputError):
        job_script.render_changes_file({"wbmParam.alpha": value}, CODE_VERSION)


@pytest.mark.parametrize("value", [2, -1, True, "1", 0.5])
def test_post_processing_run_is_zero_or_one(value):
    with pytest.raises(SubmitInputError):
        job_script.render_changes_file({"PostProcessing.Run": value}, CODE_VERSION)


# ---- the period and variables a draft may ask for ---------------------------


@pytest.mark.parametrize(
    "changes",
    [
        {"temporal_range_start": "2001-13-01"},  # not a date
        {"temporal_range_start": "2000-1-1"},  # not YYYY-MM-DD
        {"temporal_range_end": "2000-01-01; rm -rf ~"},
        {"temporal_range_start": "2002-01-01"},  # after the end
        {"variables": []},
        {"variables": ["runoff", "x; rm -rf ~"]},
        {"variables": ["run off"]},
        {"variables": ["$(id)"]},
    ],
)
def test_a_draft_that_is_not_a_run_is_refused(v2, changes):
    with pytest.raises(SubmitInputError):
        job_script.run_overrides(_params(v2, **changes), v2)


# ---- hostile inputs reaching the renderer -----------------------------------


@pytest.mark.parametrize(
    "bad",
    ["", "a b", "x;rm -rf ~", "$(id)", "a'b", 'a"b', "../etc", "..", ".", "-rf", "a/b", "a\nb"],
)
@pytest.mark.parametrize("field", ["snapshot_id", "sim_id"])
def test_a_bad_id_is_refused(field, bad):
    with pytest.raises(SubmitInputError):
        _body(**{field: bad})


@pytest.mark.parametrize(
    "field, bad",
    [
        ("openghm_home", "relative/path"),
        ("openghm_home", "/home/x/apps/openghm/abc;id"),
        ("openghm_home", '/home/x/apps/openghm/a"b'),
        ("openghm_home", "/home/x/apps/openghm/$(id)"),
        ("cache_dir", "cache"),
        ("cache_dir", "/cache\nrm -rf ~"),
        ("fetch_lock", "fetch.lock"),
        ("fetch_lock", "/locks/"),
        ("fetch_lock", "/"),
        ("fetch_lock", "/locks/a\nb"),
    ],
)
def test_a_bad_path_is_refused(field, bad):
    with pytest.raises(SubmitInputError):
        _body(**{field: bad})


def test_paths_with_shell_metacharacters_are_quoted_not_executed():
    """A path may contain a space or a `$`; it reaches bash as one word."""
    body = _body(cache_dir="/scratch/my cache/$HOME")
    (assign,) = [l for l in body.splitlines() if l.startswith("CACHE=")]
    assert shlex.split(assign) == ["CACHE=/scratch/my cache/$HOME"]


def test_the_fetch_lock_is_outside_the_cache_and_quoted():
    """The lock is the path given, not `$CACHE/fetch.lock` (flock on scratch does
    not lock across nodes), and a path with a space or `$` stays one word."""
    body = _body()
    assert '"$CACHE/fetch.lock"' not in body
    assert f"step fetch flock {LOCK} " in body
    hostile = _body(fetch_lock="/home/x/my locks/$HOME/fetch.lock")
    (line,) = [l for l in hostile.splitlines() if l.startswith("step fetch flock ")]
    assert shlex.split(line)[3] == "/home/x/my locks/$HOME/fetch.lock"


@pytest.mark.parametrize(
    "key, value",
    [
        ("MT_Code_Name.Run_Start", "2000-01-01'; touch /tmp/x; echo '"),
        ("MT_Code_Name.Run_End", "$(touch /tmp/x)"),
        ("Output_vars", "runoff; touch /tmp/x"),
        ("Output_vars", ""),
    ],
)
def test_a_hostile_changes_value_is_refused(key, value):
    with pytest.raises(SubmitInputError):
        _body(changes={key: value}, code_version=CODE_VERSION)


# ---- SLURM time and the walltime headroom -----------------------------------


@pytest.mark.parametrize(
    "value, seconds",
    [("15", 900), ("15:00", 900), ("01:30:00", 5400), ("111:30:00", 401400),
     ("1-12", 129600), ("1-12:30:15", 131415)],
)
def test_slurm_time_is_read_the_way_slurm_reads_it(value, seconds):
    assert job_script.parse_slurm_time(value) == seconds


def test_a_non_time_is_refused():
    with pytest.raises(SubmitInputError):
        job_script.parse_slurm_time("soon")


@pytest.mark.parametrize(
    "recommended, with_headroom",
    [
        ("15:00", "37:30"),
        ("20:00", "45:00"),  # the v2 snapshot: 15:20 measured with a spool WBM builds
        ("4:30:00", "7:00:00"),
        ("04:30:00", "7:00:00"),
        ("10:00", "30:00"),
        ("1:00", "16:30"),
        ("60", "1:45:00"),  # bare number: 60 minutes
        ("1-00:00:00", "36:15:00"),
        ("0:01", "15:02"),  # 1 s -> 1.5 s, rounded up
        ("80:00:00", "96:00:00"),  # 120 h would be over the limit: capped
        ("64:00:00", "96:00:00"),  # the limit without the allowance
        ("111:30:00", "96:00:00"),  # the recommendation alone is over it
    ],
)
def test_headroom_is_half_again_and_the_fetch_allowance_in_slurms_format_and_never_over_the_limit(
    recommended, with_headroom
):
    assert job_script.with_headroom(recommended) == with_headroom


def _recommending(walltime, step=None):
    compute = {"cores": 16, "walltime": walltime}
    if step is not None:
        compute["postProcessingWalltime"] = step
    return {"simulation": {"recommendedCompute": compute}}


def test_the_recommended_walltime_adds_the_post_processing_time_only_when_the_run_has_it():
    snapshot = _recommending("15:00", "1:30:00")
    assert job_script.recommended_walltime(snapshot) == "15:00"
    assert job_script.recommended_walltime(snapshot, True) == "1:45:00"
    assert job_script.recommended_walltime(_recommending("15:00"), True) == "15:00"
    assert job_script.recommended_walltime({"simulation": {}}, True) is None
    assert job_script.post_processing_walltime(snapshot) == "1:30:00"
    assert job_script.post_processing_walltime(_recommending("15:00")) is None
    assert job_script.post_processing_walltime(_recommending("15:00", "soon")) is None


@pytest.mark.parametrize(
    "walltime, step, post_processing, seconds",
    [
        ("15:00", None, False, 15 * 60),
        ("111:30:00", None, False, 111 * 3600 + 30 * 60),
        ("120:00:00", None, False, 120 * 3600),  # not capped at one job's 96 h
        ("80:00:00", "20:00:00", True, 100 * 3600),
        ("80:00:00", "20:00:00", False, 80 * 3600),
        ("0:00:01", None, False, 1),
        ("not a time", None, False, None),
    ],
)
def test_the_estimated_run_time_is_the_recommendation_as_it_is_and_not_capped(
    walltime, step, post_processing, seconds
):
    assert job_script.estimated_run_seconds(_recommending(walltime, step), post_processing) == seconds
    assert job_script.estimated_run_seconds({"simulation": {}}, post_processing) is None


def test_a_run_is_over_the_limit_only_above_two_weeks():
    assert job_script.run_over_limit(_recommending("336:00:00")) is None  # 336 h exactly
    assert job_script.run_over_limit(_recommending("336:00:01")) == 336 * 3600 + 1
    assert job_script.run_over_limit(_recommending("300:00:00", "40:00:00"), True) == 340 * 3600
    assert job_script.run_over_limit(_recommending("300:00:00", "40:00:00")) is None
    assert job_script.run_over_limit({"simulation": {}}) is None


@pytest.mark.parametrize(
    "seconds, text",
    [(111 * 3600 + 30 * 60, "111 h 30 min"), (4 * 3600, "4 h"), (22 * 60 + 30, "22 min 30 s"), (45, "45 s")],
)
def test_hours_are_written_however_long(seconds, text):
    assert job_script.describe_hours(seconds) == text


@pytest.mark.parametrize(
    "draft, own, expected",
    [
        ("climatology", "standard", True),
        ("climatology", None, True),
        (None, "climatology", True),
        ("climatology", "climatology", True),
        ("standard", "climatology", False),
        (None, "standard", False),
        (None, "none", False),
        (None, None, False),
    ],
)
def test_a_run_post_processes_when_the_draft_asks_or_asks_nothing_and_the_snapshot_does(draft, own, expected):
    parameters = JobParameters(
        temporal_range_start="2000-01-01", temporal_range_end="2000-12-31", post_processing=draft
    )
    assert job_script.runs_climatology(parameters, own) is expected


# ---- what the toolkit cannot do yet -----------------------------------------


def test_the_snapshots_own_defaults_have_no_unsupported_fields(v2):
    assert job_script.unsupported_fields(_params(v2), v2) == []


def test_each_unsupported_field_is_named(v2):
    coverage = v2["simulation"]["spatialCoverage"]
    same = SpatialDomain(
        north=coverage["northlimit"],
        south=coverage["southlimit"],
        east=coverage["eastlimit"],
        west=coverage["westlimit"],
    )
    smaller = same.model_copy(update={"north": coverage["northlimit"] - 1})
    assert job_script.unsupported_fields(_params(v2, spatial_domain=same), v2) == []
    assert job_script.unsupported_fields(_params(v2, spatial_domain=smaller), v2) == [
        "parameters.spatial_domain"
    ]
    # Custom parameters ride in the changes file (app.wbm_init), so they are not refused here.
    assert job_script.unsupported_fields(_params(v2, custom_params={"a": "1"}), v2) == []


# ---- the walltime the toolkit's spool lease lasts for ------------------------


@pytest.mark.parametrize("walltime", ["22:30", "96:00:00", "4-00:00:00", "1:05:09"])
def test_the_walltime_asked_of_slurm_is_passed_to_sim_run(walltime):
    run_line = _body(walltime=walltime).splitlines()[-2]
    assert run_line == (
        f'step run "$OPENGHM" sim run --config "$CONFIG" "$CACHE/snapshots/{SNAPSHOT_ID}" '
        f"--id {SIM_ID} --walltime {walltime} --spool cache"
    )


def test_the_walltime_comes_after_the_changes_and_before_the_spool():
    run_line = _body(
        changes={"Output_vars": "runoff"}, code_version=CODE_VERSION, walltime="22:30"
    ).splitlines()[-2]
    assert run_line.endswith('--changes "$OG_WORK_DIR/changes.json" --walltime 22:30 --spool cache')


def test_without_a_walltime_no_flag_is_passed():
    assert "--walltime" not in _body()


@pytest.mark.parametrize("walltime", ["22:30; rm -rf ~", "$(reboot)", "", "0", "0:00:00", "soon", "1 2"])
def test_a_walltime_that_is_not_a_slurm_time_is_refused(walltime):
    with pytest.raises(SubmitInputError):
        _body(walltime=walltime)


def test_the_flag_carries_the_value_the_submit_gives_sbatch(v2):
    """One resolution feeds both (`slurm.resolve_compute`): the snapshot's
    walltime with headroom, whatever a stored draft may still hold."""
    from app.services import slurm

    _, from_snapshot = slurm.resolve_compute(SlurmConfig(), v2)
    _, stored = slurm.resolve_compute(SlurmConfig(walltime="02:00:00"), v2)
    assert stored == from_snapshot
    assert f"--walltime {from_snapshot} " in _body(walltime=from_snapshot)


# ---- a draft with its own list of model inputs (ADR 0046) --------------------


OTHER_A, OTHER_B = "a" * 64, "b" * 64


def _own_inputs(v2: dict) -> list[str]:
    return [e["id"] for e in v2["uses"]["modelInputs"]]


def _fetch_line(body: str) -> str:
    return next(line for line in body.splitlines() if line.startswith("step fetch "))


def test_a_draft_that_keeps_the_snapshots_own_inputs_renders_the_body_it_always_did(v2):
    own = _own_inputs(v2)
    plain = _body()
    assert _body(model_input_ids=None, snapshot_model_input_ids=own) == plain
    assert _body(model_input_ids=own, snapshot_model_input_ids=own) == plain
    assert "--model-input " not in plain


def test_the_drafts_list_goes_to_the_fetch_under_one_lock_and_to_sim_run(v2):
    own = _own_inputs(v2)
    body = _body(model_input_ids=[*own, OTHER_A], snapshot_model_input_ids=own)
    listed = " ".join(f"--model-input {i}" for i in [*own, OTHER_A])
    quoted = (
        f'"$0" snapshot fetch --config "$1" {SNAPSHOT_ID} --dest "$2/{SNAPSHOT_ID}" --no-model-input '
        f'&& "$0" sim fetch-inputs --config "$1" "$2/{SNAPSHOT_ID}" {listed}'
    )
    assert _fetch_line(body) == (
        f"step fetch flock {LOCK} bash -euc {shlex.quote(quoted)} "
        '"$OPENGHM" "$CONFIG" "$CACHE/snapshots"'
    )
    run = next(line for line in body.splitlines() if line.startswith("step run "))
    assert run == (
        f'step run "$OPENGHM" sim run --config "$CONFIG" "$CACHE/snapshots/{SNAPSHOT_ID}" --id {SIM_ID} '
        f"{listed} --spool cache"
    )


def test_an_input_that_was_replaced_is_not_named(v2):
    own = _own_inputs(v2)
    swapped = [OTHER_A, *own[1:]]
    body = _body(model_input_ids=swapped, snapshot_model_input_ids=own)
    assert body.count(f"--model-input {OTHER_A} --model-input {own[1]}") == 2 and f"--model-input {own[0]}" not in body


def test_a_list_that_only_reorders_the_snapshots_inputs_is_passed(v2):
    own = _own_inputs(v2)
    body = _body(model_input_ids=own[::-1], snapshot_model_input_ids=own)
    assert body.count(" ".join(f"--model-input {i}" for i in own[::-1])) == 2  # order is the overlap precedence, so it is the run's


def test_the_list_goes_before_the_changes_flag_and_the_spool_and_the_body_is_valid_bash(v2):
    own = _own_inputs(v2)
    body = _body(
        model_input_ids=[*own, OTHER_A],
        snapshot_model_input_ids=own,
        changes={"MT_Precip.Primary": "/wbm/data_init/x.init"},
        code_version=CODE_VERSION,
        walltime="01:00:00",
    )
    run = next(line for line in body.splitlines() if line.startswith("step run "))
    assert run.index("--model-input") < run.index("--changes") < run.index("--walltime") < run.index("--spool")
    subprocess.run(["bash", "-n"], input=body, text=True, check=True)


@pytest.mark.parametrize("bad", ["x y", "a;rm -rf /", "$(id)", "a'b", "", "../x", "a\nb"])
def test_a_model_input_id_that_is_not_an_id_is_refused(v2, bad):
    own = _own_inputs(v2)
    with pytest.raises(SubmitInputError, match="not a valid id"):
        _body(model_input_ids=[*own, bad], snapshot_model_input_ids=own)


def test_the_fetch_step_runs_every_fetch_in_turn_and_stops_at_the_first_that_fails(v2, tmp_path):
    """Run the step against a stand-in `openghm` and `flock`: each fetch gets its own arguments, in order,
    and a failing one ends the step with its code."""
    own = _own_inputs(v2)
    body = _body(
        model_input_ids=[OTHER_A, OTHER_B], snapshot_model_input_ids=own,
        changes={"Output_vars": "runoff"}, code_version=CODE_VERSION,
    )
    (tmp_path / "flock").write_text('#!/bin/bash\nshift\nexec "$@"\n')
    (tmp_path / "openghm").write_text(
        '#!/bin/bash\necho "$@" >> "$LOG"\n[ "${FAIL_ON:-}" != "$1 $2" ] || exit 7\n'
    )
    for name in ("flock", "openghm"):
        (tmp_path / name).chmod(0o755)

    def run(fail_on: str = "") -> tuple[int, list[str]]:
        log = tmp_path / "log"
        log.write_text("")
        script = (
            f'step() {{ shift; "$@"; }}\nOPENGHM={tmp_path}/openghm\nCONFIG=/cfg.toml\nCACHE=/cache\nOG_WORK_DIR=/w\n'
            + _fetch_line(body)
        )
        env = {"PATH": f"{tmp_path}:/usr/bin:/bin", "LOG": str(log), "FAIL_ON": fail_on}
        done = subprocess.run(["bash", "-c", script], env=env, capture_output=True, text=True)
        return done.returncode, log.read_text().splitlines()

    code, lines = run()
    assert code == 0
    assert lines == [
        f"snapshot fetch --config /cfg.toml {SNAPSHOT_ID} --dest /cache/snapshots/{SNAPSHOT_ID} --no-model-input",
        f"sim fetch-inputs --config /cfg.toml /cache/snapshots/{SNAPSHOT_ID} --model-input {OTHER_A} "
        f"--model-input {OTHER_B} --changes /w/changes.json",
    ]
    code, lines = run(fail_on="snapshot fetch")
    assert code == 7 and len(lines) == 1  # the inputs were not fetched
    code, lines = run(fail_on="sim fetch-inputs")
    assert code == 7 and len(lines) == 2


# ---- a run that starts from a code version (ADR 0050) ------------------------------------------------


MI_A, MI_B = "a" * 64, "b" * 64


def _code_body(**overrides) -> str:
    kwargs = dict(
        snapshot_id="",
        code=CODE_VERSION,
        cores=4,
        walltime="14:09",
        model_input_ids=[MI_A, MI_B],
        changes={"ID": SIM_ID, "Routing.method": "LRR", "Output_vars": "runoff discharge"},
    )
    return _body(**{**kwargs, **overrides})


def test_a_code_run_fetches_the_code_and_every_input_and_runs_with_the_whole_init():
    body = _code_body()
    assert "snapshot fetch" not in body and "$2" not in body
    assert f"export OG_SNAPSHOT_ID= OG_SIM_ID={SIM_ID} OG_COMMIT=abc1234 OG_CODE=wbm/{CODE_VERSION}" in body
    lines = body.splitlines()
    fetch = next(line for line in lines if line.startswith("step fetch"))
    assert fetch == (
        f"step fetch flock {LOCK} bash -euc "
        + shlex.quote(
            f'"$0" code fetch --config "$1" wbm/{CODE_VERSION} && '
            f'"$0" sim fetch-inputs --config "$1" --code wbm/{CODE_VERSION} --model-input {MI_A} --model-input {MI_B} '
            '--changes "$3"'
        )
        + ' "$OPENGHM" "$CONFIG" "$CACHE/snapshots" "$OG_WORK_DIR/changes.json"'
    )
    run = next(line for line in lines if line.startswith("step run"))
    assert run == (
        f'step run "$OPENGHM" sim run --config "$CONFIG" --code wbm/{CODE_VERSION} --id {SIM_ID} '
        f'--model-input {MI_A} --model-input {MI_B} --cores 4 --changes "$OG_WORK_DIR/changes.json" '
        "--walltime 14:09 --spool cache"
    )
    assert lines.index(fetch) < lines.index(run)


def test_a_code_run_always_writes_its_changes_file_on_an_empty_init():
    body = _code_body()
    start = body.index("<<'OPENGHM_CHANGES'\n") + len("<<'OPENGHM_CHANGES'\n")
    document = json.loads(body[start : body.index("\nOPENGHM_CHANGES", start)])
    assert document == {
        "base": "empty",
        "code_version": CODE_VERSION,
        "set": {"ID": SIM_ID, "Routing.method": "LRR", "Output_vars": "runoff discharge"},
    }


def test_a_code_run_body_is_valid_bash():
    subprocess.run(["bash", "-n"], input=_code_body(), text=True, check=True)


@pytest.mark.parametrize(
    "overrides",
    [
        {"cores": None}, {"cores": 0}, {"model_input_ids": None}, {"code": "../x"}, {"code": "-x"},
        {"model_input_ids": ["a b"]},
    ],
)
def test_a_code_run_that_cannot_be_rendered_is_refused(overrides):
    with pytest.raises(SubmitInputError):
        _code_body(**overrides)


def test_a_code_run_with_no_input_still_runs_with_an_empty_list():
    body = _code_body(model_input_ids=[])
    assert "--model-input" not in body
    assert f'"$0" code fetch --config "$1" wbm/{CODE_VERSION}' in body
