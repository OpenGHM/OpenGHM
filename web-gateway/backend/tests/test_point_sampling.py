"""A finished run's point samplings (ADR 0060): `openghm sample` as a short job beside the run.

The request's checks, the body it runs (rendered, and run with `bash` against a stub toolkit), the verdict
(`point_sampling.classify`), the routes that start, cancel, read and delete one, the sweep that reaches
its result, the one for a submit that was lost, and the run's end (the delete route and the retention
sweep). The routes and the real auth dependencies run against the in-memory Mongo (tests/conftest.py); the
slurm service is faked, so no SSH happens; the sweep runs slurmly's real client over its fake transport
(`anvil`).
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError
from slurmly import SubmittedJob
from slurmly.exceptions import SbatchError, SSHTransportError
from slurmly.models import JobInfo

from app.api.v1 import jobs as jobs_router
from app.api.v1 import point_sampling as route_module
from app.core.config import settings
from app.core.roles import Role
from app.models.point_sampling import PointSamplingRequest
from app.services import anvil_files, job_script, point_sampling, retention, slurm

from conftest import REMOTE_BASE
from route_helpers import OUTPUT_BASE, make_sent_job, make_user, token_for

OWNER = "owner"
HEADERS = token_for(OWNER)
RUN = "job-1"
SIM = "sim-job-1"
BASE = f"/api/v1/jobs/{RUN}/point-sampling"
JOB_DIR = f"{REMOTE_BASE}/jobs/slurmly-5a3b1e01"
SUBMITTED = SubmittedJob(
    internal_job_id="slurmly-5a3b1e01",
    slurm_job_id="888",
    remote_job_dir=JOB_DIR,
    remote_script_path=f"{JOB_DIR}/run.sh",
    stdout_path=f"{JOB_DIR}/stdout.log",
    stderr_path=f"{JOB_DIR}/stderr.log",
    submitted_at="2026-12-15T00:00:00Z",
)
HOME = "/home/x-openghm/apps/openghm/abc1234"


def now() -> datetime:
    return datetime.now(timezone.utc)


def asked(**over) -> dict:
    return {
        "variable": "runoff_d",
        "start_date": "2000-01-01",
        "end_date": "2000-12-31",
        "snap_km": 5,
        "points": [{"id": "A", "lon": -105.5, "lat": 41.2}, {"id": "gauge-2", "lon": -106.0, "lat": 42.0}],
        **over,
    }


def request(**over) -> PointSamplingRequest:
    return PointSamplingRequest.model_validate(asked(**over))


# ---- the request ------------------------------------------------------------


@pytest.mark.parametrize(
    "over",
    [
        {"variable": "runoff"},  # no resolution
        {"variable": "runoff_x"},
        {"variable": "1runoff_d"},
        {"variable": "run off_d"},
        {"variable": "runoff_d; rm -rf /"},
        {"start_date": "2001-01-01"},  # after the end
        {"start_date": "not a date"},
        {"snap_km": -1},
        {"snap_km": 100.5},
        {"snap_km": "far"},
        {"points": []},
        {"points": [{"id": "A", "lon": 181, "lat": 0}]},
        {"points": [{"id": "A", "lon": -181, "lat": 0}]},
        {"points": [{"id": "A", "lon": 0, "lat": 90.5}]},
        {"points": [{"id": "A", "lon": 0, "lat": -91}]},
        {"points": [{"id": "A", "lon": float("nan"), "lat": 0}]},
        {"points": [{"id": "", "lon": 0, "lat": 0}]},
        {"points": [{"id": "x" * 41, "lon": 0, "lat": 0}]},
        {"points": [{"id": "a b", "lon": 0, "lat": 0}]},
        {"points": [{"id": "a,b", "lon": 0, "lat": 0}]},
        {"points": [{"id": "$(id)", "lon": 0, "lat": 0}]},
        {"points": [{"id": "a;b", "lon": 0, "lat": 0}]},
        {"points": [{"id": "A", "lon": 0, "lat": 0}, {"id": "A", "lon": 1, "lat": 1}]},  # twice
        {"points": [{"id": "A", "lon": 0, "lat": 0}, {"id": "a", "lon": 1, "lat": 1}]},  # twice, by case
        {"points": [{"id": f"p{i}", "lon": 0, "lat": 0} for i in range(settings.POINT_SAMPLING_MAX_POINTS + 1)]},
        {"extra": 1},
    ],
)
def test_a_bad_request_is_refused(over):
    with pytest.raises(ValidationError):
        request(**over)


def test_a_good_request_has_a_default_snap_and_takes_the_limits():
    body = asked()
    del body["snap_km"]
    assert PointSamplingRequest.model_validate(body).snap_km == 0
    edge = request(
        snap_km=100,
        points=[{"id": f"p{i}", "lon": 180, "lat": -90} for i in range(settings.POINT_SAMPLING_MAX_POINTS)],
    )
    assert len(edge.points) == 200
    assert request(start_date="2000-05-05", end_date="2000-05-05", variable="Qbar_m").variable == "Qbar_m"


# ---- the body ---------------------------------------------------------------


def _body(**over) -> str:
    kwargs = dict(
        sim_id=SIM,
        sampling_id="20261215-3fa9c01b",
        request=request(),
        openghm_home=HOME,
        work_dir=f"{OUTPUT_BASE}/{SIM}",
    )
    return point_sampling.render_body(**{**kwargs, **over})


def test_the_body_runs_the_toolkit_with_every_point_and_writes_a_record():
    body = _body()
    assert 'OPENGHM=' + HOME + "/bin/openghm" in body
    assert f"CONFIG={HOME}/gateway.toml" in body
    assert (
        f'"$OPENGHM" sample {OUTPUT_BASE}/{SIM} --id 20261215-3fa9c01b --var runoff_d --start 2000-01-01 '
        "--end 2000-12-31 --snap-km 5.0 --point A,-105.5,41.2 --point gauge-2,-106.0,42.0 "
        '--config "$CONFIG" --json || rc=$?'
    ) in body
    assert "outcome.json" in body and 'exit "$rc"' in body
    assert "scancel" not in body and "sbatch" not in body


def test_a_body_carries_no_quote_a_hostile_value_could_use():
    # the model refuses these ids and names; a body built from one that got past it still quotes them
    hostile = PointSamplingRequest.model_construct(
        variable="runoff_d",
        start_date=request().start_date,
        end_date=request().end_date,
        snap_km=0.0,
        points=[request().points[0].model_copy(update={"id": "x; touch /tmp/pwned"})],
    )
    with pytest.raises(ValidationError):
        _body(request=hostile)
    for bad in ("sim-1; touch x", "../x", "a b", "$(id)", "-rf"):
        with pytest.raises(job_script.SubmitInputError):
            _body(sampling_id=bad)
        with pytest.raises(job_script.SubmitInputError):
            _body(sim_id=bad, work_dir=f"{OUTPUT_BASE}/{bad}")
    with pytest.raises(job_script.SubmitInputError):
        _body(work_dir="relative/dir")
    with pytest.raises(job_script.SubmitInputError):
        _body(work_dir=f"{OUTPUT_BASE}/other")
    with pytest.raises(job_script.SubmitInputError):
        _body(openghm_home="not/absolute")


STUB = r"""#!/bin/bash
if [ "$1" = "--version" ]; then echo "0.0.0-stub"; exit 0; fi
printf '%s\n' "$@" > "$STUB_ARGS"
echo '{"ok": true}'
exit "${STUB_RC:-0}"
"""


@pytest.fixture
def stubbed(tmp_path):
    home = tmp_path / "abc1234"
    (home / "bin").mkdir(parents=True)
    (home / "venv" / "bin").mkdir(parents=True)
    (home / "bin" / "openghm").write_text(STUB)
    (home / "bin" / "openghm").chmod(0o755)
    (home / "venv" / "bin" / "python").symlink_to(sys.executable)
    (tmp_path / "jobdir").mkdir()
    return tmp_path


def _run_body(stubbed: Path, rc: int) -> tuple[subprocess.CompletedProcess, dict | None]:
    body = _body(openghm_home=str(stubbed / "abc1234"))
    env = {
        **os.environ,
        "SLURM_SUBMIT_DIR": str(stubbed / "jobdir"),
        "STUB_ARGS": str(stubbed / "args.txt"),
        "STUB_RC": str(rc),
    }
    done = subprocess.run(["bash", "-c", body], capture_output=True, text=True, env=env, timeout=60)
    outcome = stubbed / "jobdir" / "outcome.json"
    return done, json.loads(outcome.read_text()) if outcome.exists() else None


def test_the_body_passes_the_toolkit_what_was_asked_and_records_success(stubbed):
    done, outcome = _run_body(stubbed, 0)
    assert done.returncode == 0, done.stderr
    assert outcome["ok"] is True and outcome["exit_code"] == 0
    assert outcome["sampling_id"] == "20261215-3fa9c01b" and outcome["sim_id"] == SIM
    assert outcome["point_sampling"] is True and outcome["toolkit_commit"] == "abc1234"
    args = (stubbed / "args.txt").read_text().splitlines()
    assert args[:2] == ["sample", f"{OUTPUT_BASE}/{SIM}"]
    assert args.count("--point") == 2 and "A,-105.5,41.2" in args and "gauge-2,-106.0,42.0" in args
    assert args[args.index("--config") + 1].endswith("/abc1234/gateway.toml")


@pytest.mark.parametrize("rc", [1, 2, 3])
def test_the_body_exits_with_the_toolkits_code_and_records_it(stubbed, rc):
    done, outcome = _run_body(stubbed, rc)
    assert done.returncode == rc
    assert outcome["ok"] is False and outcome["exit_code"] == rc


# ---- the verdict ------------------------------------------------------------


def _result(**over) -> dict:
    return {
        "ok": True,
        "request": {"var": "runoff_d", "start": "2000-01-01", "end": "2000-12-31", "snap_km": 5, "points": 3},
        "points": [
            {"id": "A", "lon": -105.5, "lat": 41.2, "status": "ok", "snap_lon": -105.4, "snap_lat": 41.25, "snap_km": 6.1},
            {"id": "B", "lon": -106.0, "lat": 42.0, "status": "ok", "snap_lon": -106.0, "snap_lat": 42.0, "snap_km": 0.0},
            {"id": "C", "lon": 10.0, "lat": 10.0, "status": "outside", "snap_lon": None, "snap_lat": None, "snap_km": None},
        ],
        "counts": {"asked": 3, "ok": 2, "outside": 1},
        "series_file": "series.csv",
        "seconds": 11.2,
        "problems": [],
        "tail": [],
        "exit_code": 0,
        **over,
    }


def _record(**over) -> dict:
    return {"schema": 1, "point_sampling": True, "ok": True, "exit_code": 0, **over}


def _classify(**kw):
    args = dict(
        slurm_state="COMPLETED", cancel_requested=False, outcome=_record(), result=_result(), stderr_tail="",
        missing=False,
    )
    return point_sampling.classify(**{**args, **kw})


def test_a_record_and_a_result_that_say_ok_on_a_completed_job_are_done():
    state, summary = _classify()
    assert state == "done"
    assert summary.headline == "Sampled 2 of 3 points. 1 was outside the river network."
    assert summary.counts.model_dump() == {"asked": 3, "ok": 2, "outside": 1}
    assert [p.status for p in summary.points] == ["ok", "ok", "outside"]
    assert summary.points[0].snap_km == 6.1 and summary.seconds == 11.2


def test_a_job_slurm_forgot_is_done_on_its_files_alone():
    assert _classify(slurm_state=None, missing=True)[0] == "done"


def test_a_sampling_where_every_point_is_inside_says_so():
    result = _result(counts={"asked": 1, "ok": 1, "outside": 0}, points=_result()["points"][:1])
    assert _classify(result=result)[1].headline == "Sampled 1 of 1 point."


def test_no_result_is_not_done():
    state, summary = _classify(result=None)
    assert state == "failed" and "no result" in summary.headline


def test_a_result_that_says_not_ok_is_failed_with_the_toolkits_problems():
    result = _result(ok=False, problems=["the variable runoff_d is not in this run's output"], tail=["last line"])
    state, summary = _classify(
        slurm_state="FAILED", outcome=_record(ok=False, exit_code=2), result=result,
    )
    assert state == "failed"
    assert summary.exit_code == 2
    assert summary.headline == (
        "The request was refused, so nothing was sampled. the variable runoff_d is not in this run's output"
    )
    assert summary.lines == ["the variable runoff_d is not in this run's output", "last line"]


def test_a_missing_run_output_is_said_in_plain_words():
    state, summary = _classify(slurm_state="FAILED", outcome=_record(ok=False, exit_code=3), result=None)
    assert state == "failed" and "not on Anvil" in summary.headline


def test_another_failure_of_the_toolkit_names_its_code_and_shows_what_it_printed():
    result = _result(ok=False, problems=[], tail=["Traceback", "RuntimeError: boom"])
    state, summary = _classify(slurm_state="FAILED", outcome=_record(ok=False, exit_code=1), result=result)
    assert state == "failed" and "exit code 1" in summary.headline
    assert summary.lines == ["Traceback", "RuntimeError: boom"]


def test_a_toolkit_that_wrote_no_result_shows_stderr():
    state, summary = _classify(
        slurm_state="FAILED", outcome=_record(ok=False, exit_code=1), result=None,
        stderr_tail="openghm: something broke\n",
    )
    assert state == "failed" and summary.lines == ["openghm: something broke"]


def test_lines_are_cut():
    result = _result(ok=False, problems=[], tail=[f"line {i} " + "x" * 400 for i in range(40)])
    _, summary = _classify(slurm_state="FAILED", outcome=_record(ok=False, exit_code=1), result=result)
    assert len(summary.lines) == point_sampling.RESULT_LINES
    assert all(len(line) <= point_sampling.LINE_CHARS for line in summary.lines)


def test_a_timeout_names_the_walltime_and_the_lever():
    state, summary = _classify(slurm_state="TIMEOUT", outcome=None, result=None)
    assert state == "failed"
    assert "30 minutes" in summary.headline and "fewer points" in summary.headline


def test_an_out_of_memory_kill_is_named():
    state, summary = _classify(slurm_state="OUT_OF_MEMORY", outcome=None, result=None)
    assert state == "failed" and "ran out of memory" in summary.headline


def test_a_node_failure_is_not_the_requests_fault():
    state, summary = _classify(slurm_state="NODE_FAIL", outcome=None, result=None)
    assert state == "failed" and "not a problem with your request" in summary.headline


def test_a_cancel_is_cancelled_not_failed():
    state, summary = _classify(slurm_state="CANCELLED by 1", cancel_requested=True, outcome=None, result=None)
    assert state == "cancelled" and summary.headline == point_sampling.CANCELLED_HEADLINE


def test_a_job_with_no_record_and_not_known_to_slurm_is_failed():
    state, summary = _classify(slurm_state=None, outcome=None, result=None, missing=True)
    assert state == "failed" and "no record" in summary.headline


def test_a_completed_job_with_no_record_is_failed():
    state, summary = _classify(outcome=None, result=None, stderr_tail="boom\n")
    assert state == "failed" and "without reporting a result" in summary.headline and summary.lines == ["boom"]


def test_a_record_that_says_ok_does_not_make_a_failed_job_done():
    assert _classify(slurm_state="FAILED")[0] == "failed"


# ---- the series -------------------------------------------------------------


def test_series_has_numbers_and_null_where_nothing_was_written():
    dates, series = point_sampling.parse_series("date,A,B\n2000-01-01,1.50,\n2000-01-02,,0\n2000-01-03,nan,x\n")
    assert dates == ["2000-01-01", "2000-01-02", "2000-01-03"]
    assert series == {"A": [1.5, None, None], "B": [None, 0.0, None]}


@pytest.mark.parametrize("text", ["", "id,A\n1,2\n", "date,A\n2000-01-01\n", "date,A\n2000-01-01,1,2\n"])
def test_a_series_file_that_is_not_one_is_refused(text):
    with pytest.raises(ValueError):
        point_sampling.parse_series(text)


def test_a_series_with_no_rows_has_empty_columns():
    assert point_sampling.parse_series("date,A,B\n") == ([], {"A": [], "B": []})


# ---- the routes -------------------------------------------------------------


@pytest.fixture(autouse=True)
def _db_for_point_sampling(db, monkeypatch):
    """The fake Mongo, for the modules the shared `db` fixture does not patch."""
    from app.services import background_sync

    for module in (route_module, background_sync):
        monkeypatch.setattr(module, "get_db", lambda: db)


@pytest.fixture(autouse=True)
def owner(db):
    db.users.docs[OWNER] = make_user(OWNER, can_run_simulations=True)


@pytest.fixture
def run(db):
    # the conftest's snapshot runs WBM 23.9.0, which has no `wbm_site_data`; a run that can be sampled
    # is made with 26.x code
    db.datasets.docs["ds-1"]["document"]["uses"]["modelCode"]["version"] = "26.10.0"
    db.jobs.docs[RUN] = make_sent_job(RUN, OWNER, "COMPLETED", completed_at=now() - timedelta(days=1))
    return db.jobs.docs[RUN]


@pytest.fixture
def api(db) -> TestClient:
    app = FastAPI()
    app.include_router(jobs_router.router, prefix="/api/v1")
    app.include_router(route_module.router, prefix="/api/v1")
    return TestClient(app)


@pytest.fixture
def sent(monkeypatch) -> list:
    """What reaches slurmly for a sampling, answered with `SUBMITTED`."""
    specs: list = []

    async def submit(spec):
        specs.append(spec)
        return SUBMITTED

    monkeypatch.setattr(point_sampling, "submit", submit)
    return specs


def test_a_sampling_is_accepted_and_the_run_is_untouched(api, db, run, sent):
    before = dict(run)
    response = api.post(BASE, json=asked(), headers=HEADERS)
    assert response.status_code == 202, response.text
    body = response.json()
    assert body["state"] == "sampling" and body["job_id"] == RUN
    assert body["variable"] == "runoff_d" and body["snap_km"] == 5
    assert body["start_date"] == "2000-01-01" and body["end_date"] == "2000-12-31"
    assert [p["id"] for p in body["points"]] == ["A", "gauge-2"]
    assert body["slurm_job_id"] == "888" and body["cores"] == 1 and body["walltime"] == "00:30:00"
    assert body["result"] is None and body["cancel_requested"] is False

    (stored,) = db.point_samplings.docs.values()
    assert stored["_id"] == body["id"] and stored["user_id"] == OWNER and stored["sim_id"] == SIM
    assert stored["remote_job_dir"] == JOB_DIR and stored["attempts"] == 1
    assert stored["folder"] == f"{OUTPUT_BASE}/{SIM}/tools/point_sampling/{body['id']}"
    assert db.jobs.docs[RUN] == before  # the run is not edited

    (spec,) = sent
    assert spec.name == f"psamp-{body['id']}" and spec.cpus_per_task == 1
    assert spec.time_limit == "00:30:00" and spec.partition == settings.ANVIL_PARTITION
    assert f'"$OPENGHM" sample {OUTPUT_BASE}/{SIM} --id {body["id"]} --var runoff_d' in spec.command_template
    assert "--point A,-105.5,41.2 --point gauge-2,-106.0,42.0" in spec.command_template
    (event,) = [e for e in db.audit_events.docs.values() if e["action"] == "job_point_sampling_started"]
    assert event["target_id"] == RUN and event["actor_id"] == OWNER and event["detail"]["points"] == 2


@pytest.mark.parametrize("version, ok", [
    ("26.10.0", True), ("26.10.0-r1", True), ("26.6.0", True), ("27.1.0", True),
    ("25.12.0", False), ("23.9.0-r1", False), ("22.1.1", False), (None, False), ("garbage", False), ("26.10", False),
])
def test_which_code_versions_can_be_sampled(version, ok):
    supported, reason = point_sampling.code_supports_point_sampling(version)
    assert supported is ok
    assert (reason is None) is ok
    if not ok and version in ("22.1.1", "23.9.0-r1"):
        assert version in reason and "26.10.0 or later" in reason
    if not ok and version in (None, "garbage"):
        assert "not known" in reason


def test_a_run_made_with_old_code_is_refused_before_anything_else(api, db, run, sent):
    db.datasets.docs["ds-1"]["document"]["uses"]["modelCode"]["version"] = "22.1.1"
    response = api.post(BASE, json=asked(), headers=HEADERS)
    assert response.status_code == 409, response.text
    detail = response.json()["detail"]
    assert detail["code"] == "code_unsupported" and "22.1.1" in detail["message"]
    assert sent == [] and db.point_samplings.docs == {}


def test_a_code_basis_run_is_judged_by_its_code_version(api, db, run, sent):
    run["dataset_id"] = None
    run["basis"] = {"kind": "code", "name": "wbm", "version": "23.9.0"}
    assert api.post(BASE, json=asked(), headers=HEADERS).status_code == 409
    run["basis"]["version"] = "26.10.0-r1"
    assert api.post(BASE, json=asked(), headers=HEADERS).status_code == 202


def test_the_list_says_whether_the_run_can_be_sampled(api, db, run):
    body = api.get(BASE, headers=HEADERS).json()
    assert body == {"items": [], "total": 0, "supported": {"ok": True, "reason": None}}
    db.datasets.docs["ds-1"]["document"]["uses"]["modelCode"]["version"] = "22.1.1"
    supported = api.get(BASE, headers=HEADERS).json()["supported"]
    assert supported["ok"] is False and "22.1.1" in supported["reason"]


def test_a_sampling_is_the_owners_alone(api, db, run, sent):
    db.users.docs["other"] = make_user("other", can_run_simulations=True)
    other = token_for("other")
    assert api.post(BASE, json=asked(), headers=other).status_code == 404
    assert sent == [] and db.point_samplings.docs == {}
    sampling = api.post(BASE, json=asked(), headers=HEADERS).json()["id"]
    for method, path in [
        ("get", BASE), ("get", f"{BASE}/{sampling}"), ("post", f"{BASE}/{sampling}/cancel"),
        ("delete", f"{BASE}/{sampling}"), ("get", f"{BASE}/{sampling}/logs?stream=stdout"),
        ("get", f"{BASE}/{sampling}/result"), ("get", f"{BASE}/{sampling}/download?file=series.csv"),
    ]:
        assert getattr(api, method)(path, headers=other).status_code == 404, (method, path)


def test_an_admin_is_not_the_owner_either(api, db, run, sent):
    db.users.docs["root"] = make_user("root", Role.ADMIN)
    assert api.post(BASE, json=asked(), headers=token_for("root", Role.ADMIN)).status_code == 404


def test_a_missing_run_is_404(api, db, sent):
    assert api.post(BASE, json=asked(), headers=HEADERS).status_code == 404


def test_a_user_who_may_not_run_may_not_sample(api, db, run, sent):
    db.users.docs[OWNER] = make_user(OWNER, can_run_simulations=False)
    assert api.post(BASE, json=asked(), headers=HEADERS).status_code == 403
    assert sent == [] and db.point_samplings.docs == {}


@pytest.mark.parametrize("status_name", ["DRAFT", "SUBMITTED", "RUNNING", "FAILED", "CANCELLED"])
def test_only_a_finished_run_can_be_sampled(api, db, sent, status_name):
    db.jobs.docs[RUN] = make_sent_job(RUN, OWNER, status_name)
    response = api.post(BASE, json=asked(), headers=HEADERS)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "not_finished"
    assert sent == []


@pytest.mark.parametrize("files", ["purged", "expired"])
def test_a_run_whose_files_are_gone_cannot_be_sampled(api, db, run, sent, files):
    run["files"] = files
    response = api.post(BASE, json=asked(), headers=HEADERS)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "files_gone"
    assert sent == []


def test_a_run_whose_files_are_present_can_be_sampled(api, db, run, sent):
    run["files"] = "present"
    assert api.post(BASE, json=asked(), headers=HEADERS).status_code == 202


@pytest.mark.parametrize(
    "over",
    [
        {"variable": "runoff"},
        {"start_date": "2001-01-01"},
        {"snap_km": 101},
        {"points": []},
        {"points": [{"id": "A", "lon": 200, "lat": 0}]},
        {"points": [{"id": "A;b", "lon": 0, "lat": 0}]},
        {"points": [{"id": "A", "lon": 0, "lat": 0}, {"id": "A", "lon": 1, "lat": 1}]},
    ],
)
def test_a_bad_request_is_422_and_nothing_is_sent(api, db, run, sent, over):
    assert api.post(BASE, json=asked(**over), headers=HEADERS).status_code == 422
    assert sent == [] and db.point_samplings.docs == {}


def _going(db, sampling_id="20261215-aaaaaaaa", **over) -> dict:
    doc = {
        "_id": sampling_id, "job_id": RUN, "user_id": OWNER, "sim_id": SIM, "state": "sampling", "attempts": 1,
        "request": {
            "variable": "runoff_d", "start_date": "2000-01-01", "end_date": "2000-12-31", "snap_km": 5.0,
            "points": [{"id": "A", "lon": -105.5, "lat": 41.2}],
        },
        "slurm_job_id": "888", "remote_job_dir": JOB_DIR, "stdout_path": f"{JOB_DIR}/stdout.log",
        "stderr_path": f"{JOB_DIR}/stderr.log",
        "folder": f"{OUTPUT_BASE}/{SIM}/tools/point_sampling/{sampling_id}",
        "cores": 1, "walltime": "00:30:00", "cancel_requested": False, "created_at": now(),
        "submitted_at": now() - timedelta(minutes=30), "finished_at": None, "result": None, "submitted_by": OWNER,
        **over,
    }
    db.point_samplings.docs[sampling_id] = doc
    return doc


def _done(db, sampling_id="20261215-dddddddd", **over) -> dict:
    return _going(
        db, sampling_id, state="done", finished_at=now(),
        result={"headline": "Sampled 2 of 3 points. 1 was outside the river network.", "lines": [],
                "exit_code": 0, "counts": {"asked": 3, "ok": 2, "outside": 1}, "seconds": 1.0,
                "points": _result()["points"]},
        **over,
    )


def test_a_user_may_have_only_so_many_samplings_going(api, db, run, sent, monkeypatch):
    monkeypatch.setattr(settings, "POINT_SAMPLING_MAX_ACTIVE_PER_USER", 1)
    db.jobs.docs["job-2"] = make_sent_job("job-2", OWNER, "COMPLETED")
    _going(db, job_id="job-2", sim_id="sim-job-2")
    response = api.post(BASE, json=asked(), headers=HEADERS)
    assert response.status_code == 429
    detail = response.json()["detail"]
    assert detail["code"] == "point_sampling_limit" and detail["active"] == 1 and detail["limit"] == 1
    assert sent == []


def test_a_finished_sampling_does_not_count_against_the_active_limit(api, db, run, sent, monkeypatch):
    monkeypatch.setattr(settings, "POINT_SAMPLING_MAX_ACTIVE_PER_USER", 1)
    _done(db)
    assert api.post(BASE, json=asked(), headers=HEADERS).status_code == 202


def test_an_admin_is_not_held_to_the_active_limit(api, db, sent, monkeypatch):
    monkeypatch.setattr(settings, "POINT_SAMPLING_MAX_ACTIVE_PER_USER", 0)
    db.users.docs[OWNER] = make_user(OWNER, Role.ADMIN)
    db.datasets.docs["ds-1"]["document"]["uses"]["modelCode"]["version"] = "26.10.0"
    db.jobs.docs[RUN] = make_sent_job(RUN, OWNER, "COMPLETED")
    assert api.post(BASE, json=asked(), headers=token_for(OWNER, Role.ADMIN)).status_code == 202


def test_a_run_keeps_only_so_many_samplings(api, db, run, sent, monkeypatch):
    monkeypatch.setattr(settings, "POINT_SAMPLING_MAX_PER_RUN", 2)
    _done(db, "20261215-d0000001")
    _done(db, "20261215-d0000002")
    response = api.post(BASE, json=asked(), headers=HEADERS)
    assert response.status_code == 429 and response.json()["detail"]["code"] == "point_sampling_per_run_limit"
    assert sent == []
    # admin included: the room is the run's
    db.users.docs[OWNER] = make_user(OWNER, Role.ADMIN)
    assert api.post(BASE, json=asked(), headers=token_for(OWNER, Role.ADMIN)).status_code == 429


def test_an_sbatch_that_is_refused_leaves_no_record(api, db, run, monkeypatch):
    async def refuse(spec):
        raise SbatchError(command="sbatch run.sh", exit_status=1, stderr="Invalid account")

    monkeypatch.setattr(point_sampling, "submit", refuse)
    response = api.post(BASE, json=asked(), headers=HEADERS)
    assert response.status_code == 502 and response.json()["detail"]["code"] == "sbatch_rejected"
    assert db.point_samplings.docs == {}
    assert any(call[0] == "remove_failed_submit_dirs" and call[1].startswith("psamp-") for call in db.cleanup_calls)


def test_an_unreachable_anvil_cancels_by_name_and_leaves_no_record(api, db, run, monkeypatch):
    async def lost(spec):
        raise SSHTransportError("connection reset")

    monkeypatch.setattr(point_sampling, "submit", lost)
    response = api.post(BASE, json=asked(), headers=HEADERS)
    assert response.status_code == 503 and response.json()["detail"]["code"] == "anvil_unreachable"
    assert db.point_samplings.docs == {}
    (call,) = [c for c in db.cleanup_calls if c[0] == "scancel_by_name"]
    assert call[1].startswith("psamp-")


def test_when_the_cancel_by_name_cannot_run_the_record_stays_for_the_sweep(api, db, run, monkeypatch):
    async def lost(spec):
        raise SSHTransportError("connection reset")

    async def cannot(name):
        return False

    monkeypatch.setattr(point_sampling, "submit", lost)
    monkeypatch.setattr(slurm, "scancel_by_name", cannot)
    assert api.post(BASE, json=asked(), headers=HEADERS).status_code == 503
    (record,) = db.point_samplings.docs.values()
    assert record["state"] == "sampling" and record["slurm_job_id"] is None


def test_the_run_deleted_during_the_submit_cancels_the_job(api, db, run, monkeypatch):
    async def submit(spec):
        db.point_samplings.docs.clear()  # the run's delete took the record
        return SUBMITTED

    monkeypatch.setattr(point_sampling, "submit", submit)
    response = api.post(BASE, json=asked(), headers=HEADERS)
    assert response.status_code == 404
    assert any(call[0] == "scancel_by_name" for call in db.cleanup_calls)


def test_a_gateway_with_no_toolkit_says_so(api, db, run, sent, monkeypatch):
    monkeypatch.setattr(settings, "ANVIL_OPENGHM_HOME", "")
    response = api.post(BASE, json=asked(), headers=HEADERS)
    assert response.status_code == 503 and response.json()["detail"]["code"] == "anvil_not_configured"


# ---- list and one -----------------------------------------------------------


def test_the_list_is_the_runs_newest_first(api, db, run):
    _done(db, "20261214-d0000001", created_at=now() - timedelta(days=1))
    _going(db, "20261215-a0000002", created_at=now())
    _done(db, "20261215-d0000003", created_at=now() - timedelta(hours=1), job_id="job-2")  # another run's
    db.jobs.docs["job-2"] = make_sent_job("job-2", OWNER, "COMPLETED")
    body = api.get(BASE, headers=HEADERS).json()
    assert [i["id"] for i in body["items"]] == ["20261215-a0000002", "20261214-d0000001"]
    assert body["total"] == 2
    one = body["items"][1]
    assert one["state"] == "done" and one["result"]["counts"] == {"asked": 3, "ok": 2, "outside": 1}
    assert one["result"]["points"][2]["status"] == "outside"
    assert set(one) >= {
        "id", "job_id", "state", "variable", "start_date", "end_date", "snap_km", "points", "slurm_job_id",
        "cancel_requested", "cores", "walltime", "created_at", "submitted_at", "finished_at", "result",
    }


def test_one_sampling_and_a_wrong_id(api, db, run):
    _going(db)
    assert api.get(f"{BASE}/20261215-aaaaaaaa", headers=HEADERS).json()["state"] == "sampling"
    response = api.get(f"{BASE}/nope", headers=HEADERS)
    assert response.status_code == 404 and response.json()["detail"]["code"] == "point_sampling_not_found"
    db.jobs.docs["job-2"] = make_sent_job("job-2", OWNER, "COMPLETED")
    assert api.get("/api/v1/jobs/job-2/point-sampling/20261215-aaaaaaaa", headers=HEADERS).status_code == 404


# ---- cancel, logs, delete -----------------------------------------------------


def test_cancel_asks_slurm_and_marks_the_request(api, db, run, monkeypatch):
    _going(db)
    cancelled: list[str] = []

    async def cancel_job(slurm_job_id):
        cancelled.append(slurm_job_id)
        return True

    monkeypatch.setattr(slurm, "cancel_job", cancel_job)
    response = api.post(f"{BASE}/20261215-aaaaaaaa/cancel", headers=HEADERS)
    assert response.status_code == 200, response.text
    assert cancelled == ["888"] and response.json()["cancel_requested"] is True
    assert db.point_samplings.docs["20261215-aaaaaaaa"]["state"] == "sampling"  # the sweep ends it
    assert [e for e in db.audit_events.docs.values() if e["action"] == "job_point_sampling_cancelled"]


def test_cancel_with_nothing_going_or_not_yet_sent_is_refused(api, db, run):
    _done(db)
    response = api.post(f"{BASE}/20261215-dddddddd/cancel", headers=HEADERS)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "point_sampling_not_active"
    _going(db, "20261215-bbbbbbbb", slurm_job_id=None)
    response = api.post(f"{BASE}/20261215-bbbbbbbb/cancel", headers=HEADERS)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "point_sampling_starting"


def test_cancel_when_anvil_cannot_be_asked_takes_the_mark_back(api, db, run, monkeypatch):
    _going(db)

    async def cancel_job(slurm_job_id):
        raise SSHTransportError("down")

    monkeypatch.setattr(slurm, "cancel_job", cancel_job)
    assert api.post(f"{BASE}/20261215-aaaaaaaa/cancel", headers=HEADERS).status_code == 503
    assert db.point_samplings.docs["20261215-aaaaaaaa"]["cancel_requested"] is False


def test_the_log_is_the_samplings_own_stdout(api, db, run, monkeypatch):
    _going(db)
    seen: list[dict] = []

    async def read_log(doc, stream, offset, limit):
        seen.append(doc)
        return {"exists": True, "data": "openghm 0.2.0", "offset": 0, "next_offset": 13, "size": 13, "eof": False}

    monkeypatch.setattr(slurm, "read_log", read_log)
    response = api.get(f"{BASE}/20261215-aaaaaaaa/logs", params={"stream": "stdout"}, headers=HEADERS)
    assert response.status_code == 200 and response.json()["data"] == "openghm 0.2.0"
    assert seen[0]["remote_job_dir"] == JOB_DIR and seen[0]["_id"] == "20261215-aaaaaaaa"
    assert seen[0]["stdout_path"].endswith("stdout.log") and seen[0]["status"] == "RUNNING"
    bad = api.get(f"{BASE}/20261215-aaaaaaaa/logs", params={"stream": "wbm"}, headers=HEADERS)
    assert bad.status_code == 422


@pytest.fixture
def removals(monkeypatch) -> list:
    """The remote commands and job-directory removals a delete makes, recorded."""
    seen: list = []

    async def run_remote(command, *, operation, retry_safe=False, timeout=None):
        seen.append(("run_remote", command))
        return type("R", (), {"exit_status": 0, "stdout": "", "stderr": ""})()

    async def remove_job_files(doc):
        seen.append(("remove_job_files", doc))
        return [doc["remote_job_dir"]]

    monkeypatch.setattr(slurm, "run_remote", run_remote)
    monkeypatch.setattr(slurm, "remove_job_files", remove_job_files)
    return seen


def test_deleting_a_finished_sampling_removes_its_folder_its_job_directory_and_the_record(api, db, run, removals):
    _done(db)
    response = api.delete(f"{BASE}/20261215-dddddddd", headers=HEADERS)
    assert response.status_code == 204, response.text
    folder = f"{OUTPUT_BASE}/{SIM}/tools/point_sampling/20261215-dddddddd"
    assert removals[0] == (
        "run_remote", f"[ -L {OUTPUT_BASE}/{SIM} ] && exit 3; [ -L {folder} ] && exit 3; rm -rf -- {folder}"
    )
    kind, doc = removals[1]
    assert kind == "remove_job_files" and doc["remote_job_dir"] == JOB_DIR and doc["work_dir"] is None
    assert db.point_samplings.docs == {}
    assert [e for e in db.audit_events.docs.values() if e["action"] == "job_point_sampling_deleted"]


def test_a_sampling_still_going_is_not_deleted(api, db, run, removals):
    _going(db)
    response = api.delete(f"{BASE}/20261215-aaaaaaaa", headers=HEADERS)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "point_sampling_active"
    assert removals == [] and "20261215-aaaaaaaa" in db.point_samplings.docs


def test_a_folder_that_is_not_where_the_ids_say_is_refused_and_nothing_is_removed(api, db, run, removals):
    _done(db, folder="/anvil/scratch/someone-else/precious")
    response = api.delete(f"{BASE}/20261215-dddddddd", headers=HEADERS)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "refused_path"
    assert removals == [] and "20261215-dddddddd" in db.point_samplings.docs


def test_a_failed_removal_keeps_the_record(api, db, run, monkeypatch):
    _done(db)

    async def run_remote(command, *, operation, retry_safe=False, timeout=None):
        return type("R", (), {"exit_status": 1, "stdout": "", "stderr": "Permission denied"})()

    monkeypatch.setattr(slurm, "run_remote", run_remote)
    response = api.delete(f"{BASE}/20261215-dddddddd", headers=HEADERS)
    assert response.status_code == 502 and response.json()["detail"]["code"] == "cleanup_failed"
    assert "20261215-dddddddd" in db.point_samplings.docs


def test_a_symbolic_link_is_refused(api, db, run, monkeypatch):
    _done(db)

    async def run_remote(command, *, operation, retry_safe=False, timeout=None):
        return type("R", (), {"exit_status": 3, "stdout": "", "stderr": ""})()

    monkeypatch.setattr(slurm, "run_remote", run_remote)
    assert api.delete(f"{BASE}/20261215-dddddddd", headers=HEADERS).status_code == 409
    assert "20261215-dddddddd" in db.point_samplings.docs


def test_an_unreachable_anvil_keeps_the_record_on_delete(api, db, run, monkeypatch):
    _done(db)

    async def run_remote(command, *, operation, retry_safe=False, timeout=None):
        raise SSHTransportError("down")

    monkeypatch.setattr(slurm, "run_remote", run_remote)
    assert api.delete(f"{BASE}/20261215-dddddddd", headers=HEADERS).status_code == 503
    assert "20261215-dddddddd" in db.point_samplings.docs


# ---- result and download -----------------------------------------------------

SERIES = "date,A,B\n2000-01-01,1.50,\n2000-01-02,,0.25\n"
FOLDER = f"{OUTPUT_BASE}/{SIM}/tools/point_sampling/20261215-dddddddd"


@pytest.fixture
def files(monkeypatch) -> dict:
    """The files of the sampling's folder, by path, as `stat_file` and `read_file` find them."""
    held: dict[str, bytes] = {FOLDER + "/series.csv": SERIES.encode()}
    streamed: list[str] = []

    async def stat_file(path):
        if path not in held:
            raise point_sampling.ResultUnavailable("not there", missing=True)
        return len(held[path])

    async def read_file(path, cap=None):
        size = await stat_file(path)
        if size > settings.POINT_SAMPLING_RESULT_MAX_BYTES:
            raise point_sampling.ResultTooLarge(size)
        return held[path]

    async def stream_file(path, *, chunk_size=1024 * 1024):
        streamed.append(path)
        data = held[path]
        for i in range(0, len(data), 7):
            yield data[i : i + 7]

    monkeypatch.setattr(point_sampling, "stat_file", stat_file)
    monkeypatch.setattr(point_sampling, "read_file", read_file)
    monkeypatch.setattr(anvil_files, "stream_file", stream_file)
    held["streamed"] = streamed  # type: ignore[assignment]
    return held


def test_the_result_is_dates_numbers_and_null_with_the_points(api, db, run, files):
    _done(db)
    response = api.get(f"{BASE}/20261215-dddddddd/result", headers=HEADERS)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["id"] == "20261215-dddddddd" and body["variable"] == "runoff_d"
    assert body["start_date"] == "2000-01-01" and body["end_date"] == "2000-12-31"
    assert body["dates"] == ["2000-01-01", "2000-01-02"]
    assert body["series"] == {"A": [1.5, None], "B": [None, 0.25]}
    assert [(p["id"], p["status"]) for p in body["points"]] == [("A", "ok"), ("B", "ok"), ("C", "outside")]
    assert body["points"][0]["snap_km"] == 6.1


def test_a_result_before_the_sampling_is_done_is_refused(api, db, run, files):
    for state in ("sampling", "failed", "cancelled"):
        db.point_samplings.docs.clear()
        _going(db, state=state)
        response = api.get(f"{BASE}/20261215-aaaaaaaa/result", headers=HEADERS)
        assert response.status_code == 409 and response.json()["detail"]["code"] == "not_done"
        assert api.get(f"{BASE}/20261215-aaaaaaaa/download?file=series.csv", headers=HEADERS).status_code == 409


def test_a_result_over_the_cap_is_413(api, db, run, files, monkeypatch):
    _done(db)
    monkeypatch.setattr(settings, "POINT_SAMPLING_RESULT_MAX_BYTES", 10)
    response = api.get(f"{BASE}/20261215-dddddddd/result", headers=HEADERS)
    assert response.status_code == 413
    detail = response.json()["detail"]
    assert detail["code"] == "result_too_large" and detail["bytes"] == len(SERIES) and detail["limit_bytes"] == 10


def test_a_result_whose_file_is_gone_or_unreadable(api, db, run, files):
    _done(db)
    del files[FOLDER + "/series.csv"]
    response = api.get(f"{BASE}/20261215-dddddddd/result", headers=HEADERS)
    assert response.status_code == 404 and response.json()["detail"]["code"] == "result_missing"
    files[FOLDER + "/series.csv"] = b"id,A\n"
    response = api.get(f"{BASE}/20261215-dddddddd/result", headers=HEADERS)
    assert response.status_code == 502 and response.json()["detail"]["code"] == "result_unreadable"


def test_an_unreachable_anvil_is_503_on_a_result(api, db, run, files, monkeypatch):
    _done(db)

    async def down(path, cap=None):
        raise point_sampling.ResultUnavailable("connection lost")

    monkeypatch.setattr(point_sampling, "read_file", down)
    assert api.get(f"{BASE}/20261215-dddddddd/result", headers=HEADERS).status_code == 503


@pytest.mark.parametrize(
    "name,media",
    [("series.csv", "text/csv"), ("points.csv", "text/csv"), ("result.json", "application/json")],
)
def test_a_file_of_the_allowlist_is_streamed_with_its_name_and_size(api, db, run, files, name, media):
    _done(db)
    files[f"{FOLDER}/{name}"] = b"hello,world\n" * 3
    response = api.get(f"{BASE}/20261215-dddddddd/download", params={"file": name}, headers=HEADERS)
    assert response.status_code == 200, response.text
    assert response.content == b"hello,world\n" * 3
    assert response.headers["content-type"].startswith(media)
    assert response.headers["content-length"] == "36"
    assert f"point-sampling_20261215-dddddddd_{name}" in response.headers["content-disposition"]
    assert response.headers["content-disposition"].startswith("attachment;")
    assert files["streamed"] == [f"{FOLDER}/{name}"]  # type: ignore[comparison-overlap]


@pytest.mark.parametrize(
    "name",
    ["request.json", "networktools.init", "networktools.log", "../series.csv", "series.csv/..", "/etc/passwd",
     "a/series.csv", "SERIES.CSV", "series.csv ", ""],
)
def test_nothing_outside_the_allowlist_is_downloaded(api, db, run, files, name):
    _done(db)
    response = api.get(f"{BASE}/20261215-dddddddd/download", params={"file": name}, headers=HEADERS)
    assert response.status_code == 422
    assert files["streamed"] == []  # type: ignore[comparison-overlap]


def test_a_download_of_a_file_that_is_not_there_is_404(api, db, run, files):
    _done(db)
    response = api.get(f"{BASE}/20261215-dddddddd/download", params={"file": "points.csv"}, headers=HEADERS)
    assert response.status_code == 404 and response.json()["detail"]["code"] == "result_missing"


def test_a_download_of_a_record_whose_folder_is_not_its_own_is_refused(api, db, run, files):
    _done(db, folder="/anvil/scratch/someone-else")
    response = api.get(f"{BASE}/20261215-dddddddd/download", params={"file": "series.csv"}, headers=HEADERS)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "refused_path"
    assert api.get(f"{BASE}/20261215-dddddddd/result", headers=HEADERS).status_code == 409


# ---- reading a file over SFTP ------------------------------------------------


class _Attrs:
    def __init__(self, size: int, mode: int = 0o100644) -> None:
        self.size = size
        self.permissions = mode


@pytest.fixture
def sftp(monkeypatch):
    """An SFTP channel whose `lstat` answers from a dict of path -> attrs."""
    attrs: dict[str, _Attrs] = {}
    data: dict[str, bytes] = {}

    class Channel:
        async def lstat(self, path):
            import asyncssh

            if path not in attrs:
                raise asyncssh.SFTPNoSuchFile("no such file")
            return attrs[path]

    @contextlib.asynccontextmanager
    async def session():
        yield Channel()

    async def stream_file(path, *, chunk_size=1024 * 1024):
        yield data[path]

    monkeypatch.setattr(anvil_files, "sftp_session", session)
    monkeypatch.setattr(anvil_files, "stream_file", stream_file)
    return attrs, data


def test_a_file_is_read_up_to_the_cap(sftp, monkeypatch):
    attrs, data = sftp
    attrs["/f"] = _Attrs(5)
    data["/f"] = b"hello"
    assert asyncio.run(point_sampling.read_file("/f")) == b"hello"
    monkeypatch.setattr(settings, "POINT_SAMPLING_RESULT_MAX_BYTES", 4)
    with pytest.raises(point_sampling.ResultTooLarge) as caught:
        asyncio.run(point_sampling.read_file("/f"))
    assert caught.value.size == 5


def test_a_file_that_grew_past_its_size_is_still_capped(sftp, monkeypatch):
    attrs, data = sftp
    attrs["/f"] = _Attrs(3)  # said 3, holds more
    data["/f"] = b"hello"
    monkeypatch.setattr(settings, "POINT_SAMPLING_RESULT_MAX_BYTES", 4)
    with pytest.raises(point_sampling.ResultTooLarge):
        asyncio.run(point_sampling.read_file("/f"))


def test_a_file_that_is_missing_or_not_regular_is_unavailable(sftp):
    attrs, _ = sftp
    with pytest.raises(point_sampling.ResultUnavailable) as missing:
        asyncio.run(point_sampling.stat_file("/nope"))
    assert missing.value.missing is True
    attrs["/link"] = _Attrs(1, 0o120777)
    with pytest.raises(point_sampling.ResultUnavailable) as link:
        asyncio.run(point_sampling.stat_file("/link"))
    assert link.value.missing is True


# ---- the sweep -----------------------------------------------------------------


def info(state: str, lifecycle: str, slurm_id: str = "888") -> JobInfo:
    return JobInfo(
        slurm_job_id=slurm_id, lifecycle=lifecycle, raw_state=state, exit_code="0:0",
        start_time="2026-12-15T10:00:00Z", end_time="2026-12-15T10:00:14Z", source="sacct",
    )


def sweep():
    asyncio.run(point_sampling.sync_point_samplings())


def reconcile():
    asyncio.run(point_sampling.reconcile_interrupted_point_samplings())


def outcome_text(**over) -> str:
    return json.dumps(_record(**over))


SAMPLING = "20261215-aaaaaaaa"
RESULT_PATH = f"{OUTPUT_BASE}/{SIM}/tools/point_sampling/{SAMPLING}/result.json"


@pytest.fixture
def sweeping(db, run):
    return _going(db)


def test_a_sampling_that_completed_is_done_and_the_run_is_untouched(db, anvil, sweeping, run):
    before = dict(run)
    anvil.found["888"] = info("COMPLETED", "succeeded")
    anvil.files[f"{JOB_DIR}/outcome.json"] = outcome_text()
    anvil.files[RESULT_PATH] = json.dumps(_result())
    sweep()
    record = db.point_samplings.docs[SAMPLING]
    assert record["state"] == "done" and record["finished_at"] is not None
    assert record["result"]["headline"] == "Sampled 2 of 3 points. 1 was outside the river network."
    assert record["result"]["counts"] == {"asked": 3, "ok": 2, "outside": 1}
    assert db.jobs.docs[RUN] == before
    (event,) = [e for e in db.audit_events.docs.values() if e["action"] == "job_point_sampling_finished"]
    assert event["detail"]["state"] == "done" and event["target_id"] == RUN


def test_a_sampling_the_toolkit_refused_shows_why(db, anvil, sweeping):
    anvil.found["888"] = info("FAILED", "failed")
    anvil.files[f"{JOB_DIR}/outcome.json"] = outcome_text(ok=False, exit_code=2)
    anvil.files[RESULT_PATH] = json.dumps(_result(ok=False, problems=["the period is outside the run's"]))
    sweep()
    record = db.point_samplings.docs[SAMPLING]
    assert record["state"] == "failed"
    assert record["result"]["exit_code"] == 2
    assert record["result"]["lines"] == ["the period is outside the run's"]
    assert "the period is outside the run's" in record["result"]["headline"]


def test_a_sampling_that_timed_out_says_so(db, anvil, sweeping):
    anvil.found["888"] = info("TIMEOUT", "timeout")
    sweep()
    record = db.point_samplings.docs[SAMPLING]
    assert record["state"] == "failed" and "30 minutes" in record["result"]["headline"]


def test_a_cancelled_sampling_is_cancelled_not_failed(db, anvil, sweeping):
    sweeping["cancel_requested"] = True
    anvil.found["888"] = info("CANCELLED by 1", "cancelled")
    sweep()
    assert db.point_samplings.docs[SAMPLING]["state"] == "cancelled"


def test_a_sampling_still_going_is_left_alone(db, anvil, sweeping):
    anvil.found["888"] = info("RUNNING", "running")
    sweep()
    assert db.point_samplings.docs[SAMPLING]["state"] == "sampling"


def test_a_lookup_that_fails_skips_the_tick(db, anvil, sweeping):
    anvil.lookup_error = SSHTransportError("down")
    sweep()
    assert db.point_samplings.docs[SAMPLING]["state"] == "sampling"


def test_a_sampling_whose_record_cannot_be_read_waits_for_the_next_tick(db, anvil, sweeping):
    anvil.found["888"] = info("COMPLETED", "succeeded")
    anvil.results.append((lambda c: "outcome.json" in c, SSHTransportError("down")))
    sweep()
    assert db.point_samplings.docs[SAMPLING]["state"] == "sampling"


def test_a_sampling_whose_result_cannot_be_read_waits_for_the_next_tick(db, anvil, sweeping):
    anvil.found["888"] = info("COMPLETED", "succeeded")
    anvil.files[f"{JOB_DIR}/outcome.json"] = outcome_text()
    anvil.results.append((lambda c: "result.json" in c, SSHTransportError("down")))
    sweep()
    assert db.point_samplings.docs[SAMPLING]["state"] == "sampling"


def test_a_cancel_or_a_delete_while_the_result_is_read_is_never_overwritten(db, anvil, sweeping, monkeypatch):
    anvil.found["888"] = info("COMPLETED", "succeeded")
    anvil.files[f"{JOB_DIR}/outcome.json"] = outcome_text()
    anvil.files[RESULT_PATH] = json.dumps(_result())
    original = slurm.read_outcome

    async def settled_meanwhile(*args, **kwargs):
        result = await original(*args, **kwargs)
        db.point_samplings.docs[SAMPLING]["state"] = "cancelled"
        return result

    monkeypatch.setattr(slurm, "read_outcome", settled_meanwhile)
    sweep()
    assert db.point_samplings.docs[SAMPLING]["state"] == "cancelled"
    assert db.point_samplings.docs[SAMPLING]["result"] is None


def test_a_sampling_deleted_while_the_result_is_read_is_not_brought_back(db, anvil, sweeping, monkeypatch):
    anvil.found["888"] = info("COMPLETED", "succeeded")
    anvil.files[f"{JOB_DIR}/outcome.json"] = outcome_text()
    anvil.files[RESULT_PATH] = json.dumps(_result())
    original = slurm.read_outcome

    async def deleted_meanwhile(*args, **kwargs):
        result = await original(*args, **kwargs)
        db.point_samplings.docs.clear()
        return result

    monkeypatch.setattr(slurm, "read_outcome", deleted_meanwhile)
    sweep()
    assert db.point_samplings.docs == {}


def test_a_job_slurm_forgot_is_not_judged_before_it_has_been_gone_a_while(db, anvil, sweeping):
    sweeping["submitted_at"] = now()
    sweep()
    assert db.point_samplings.docs[SAMPLING]["state"] == "sampling"


def test_a_job_slurm_forgot_that_left_no_record_is_failed_once_it_has_been_gone_a_while(db, anvil, sweeping):
    sweep()
    record = db.point_samplings.docs[SAMPLING]
    assert record["state"] == "failed" and record["result"]["headline"]


def test_a_job_slurm_forgot_that_left_its_files_is_done(db, anvil, sweeping):
    anvil.files[f"{JOB_DIR}/outcome.json"] = outcome_text()
    anvil.files[RESULT_PATH] = json.dumps(_result())
    sweep()
    assert db.point_samplings.docs[SAMPLING]["state"] == "done"


def test_a_sampling_whose_submit_was_lost_is_cancelled_by_name_and_ended(db, run, monkeypatch):
    _going(db, slurm_job_id=None, submitted_at=now() - timedelta(hours=1))
    names: list[str] = []

    async def scancel(name):
        names.append(name)
        return True

    monkeypatch.setattr(slurm, "scancel_by_name", scancel)
    reconcile()
    assert names == [f"psamp-{SAMPLING}"]
    record = db.point_samplings.docs[SAMPLING]
    assert record["state"] == "failed" and "interrupted" in record["result"]["headline"]


def test_a_sampling_whose_cancel_by_name_cannot_run_is_tried_again(db, run, monkeypatch):
    _going(db, slurm_job_id=None, submitted_at=now() - timedelta(hours=1))

    async def cannot(name):
        return False

    monkeypatch.setattr(slurm, "scancel_by_name", cannot)
    reconcile()
    assert db.point_samplings.docs[SAMPLING]["state"] == "sampling"


def test_a_sampling_still_being_submitted_is_left_to_its_route(db, run, monkeypatch):
    _going(db, slurm_job_id=None, submitted_at=now())
    reconcile()
    assert db.point_samplings.docs[SAMPLING]["state"] == "sampling"


def test_the_sweeps_run_with_the_others(db, monkeypatch):
    from app.services import background_sync, test_run

    ran: list[str] = []

    async def noop():
        return None

    for name in ("sync_active_jobs", "backfill_slurm_end", "reconcile_interrupted_submits", "sync_publishes",
                 "reconcile_interrupted_publishes", "clear_orphans", "detect_purged_files"):
        monkeypatch.setattr(slurm, name, noop)
    monkeypatch.setattr(test_run, "sync_test_runs", noop)
    monkeypatch.setattr(test_run, "reconcile_interrupted_test_runs", noop)
    monkeypatch.setattr(retention, "expire_run_files", noop)

    async def sync():
        ran.append("sync")

    async def reconcile_():
        ran.append("reconcile")

    monkeypatch.setattr(point_sampling, "sync_point_samplings", sync)
    monkeypatch.setattr(point_sampling, "reconcile_interrupted_point_samplings", reconcile_)
    asyncio.run(background_sync._sync_once())
    assert ran == ["sync", "reconcile"]


def test_the_sweep_is_quick_while_a_sampling_is_going(db):
    from app.services import background_sync

    assert asyncio.run(background_sync._next_interval()) == settings.JOB_BACKGROUND_SYNC_INTERVAL
    _going(db)
    assert asyncio.run(background_sync._next_interval()) == settings.JOB_BACKGROUND_SYNC_ACTIVE_INTERVAL


# ---- the run's end: its delete and the retention sweep -------------------------


def test_deleting_a_run_cancels_its_samplings_removes_their_job_directories_and_the_records(api, db, run, monkeypatch):
    _going(db)
    _done(db, remote_job_dir=f"{REMOTE_BASE}/jobs/slurmly-0000d00e")
    cancelled: list[str] = []
    removed: list[dict] = []

    async def cancel_job(slurm_job_id):
        cancelled.append(slurm_job_id)
        return True

    async def remove_job_files(doc):
        removed.append(doc)
        return [doc.get("remote_job_dir") or doc.get("work_dir")]

    monkeypatch.setattr(slurm, "cancel_job", cancel_job)
    monkeypatch.setattr(slurm, "remove_job_files", remove_job_files)
    response = api.delete(f"/api/v1/jobs/{RUN}", headers=HEADERS)
    assert response.status_code == 204, response.text
    assert cancelled == ["888"]
    sampling_dirs = {d["remote_job_dir"] for d in removed if d.get("work_dir") is None}
    assert sampling_dirs == {JOB_DIR, f"{REMOTE_BASE}/jobs/slurmly-0000d00e"}
    assert any(d.get("work_dir") == f"{OUTPUT_BASE}/{SIM}" for d in removed)  # the run's own, with the folders
    assert db.point_samplings.docs == {} and RUN not in db.jobs.docs


def test_a_run_with_a_sampling_that_cannot_be_cancelled_is_not_deleted(api, db, run, monkeypatch):
    _going(db)

    async def cancel_job(slurm_job_id):
        raise SSHTransportError("down")

    monkeypatch.setattr(slurm, "cancel_job", cancel_job)
    response = api.delete(f"/api/v1/jobs/{RUN}", headers=HEADERS)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "point_sampling_cancel_failed"
    assert RUN in db.jobs.docs and SAMPLING in db.point_samplings.docs


def test_a_sampling_of_another_run_stays_when_a_run_is_deleted(api, db, run, monkeypatch):
    db.jobs.docs["job-2"] = make_sent_job("job-2", OWNER, "COMPLETED")
    _done(db, "20261215-d0000009", job_id="job-2", sim_id="sim-job-2")

    async def remove_job_files(doc):
        return []

    monkeypatch.setattr(slurm, "remove_job_files", remove_job_files)
    assert api.delete(f"/api/v1/jobs/{RUN}", headers=HEADERS).status_code == 204
    assert "20261215-d0000009" in db.point_samplings.docs


def test_a_run_with_no_samplings_is_deleted_as_before(api, db, run, monkeypatch):
    calls: list[dict] = []

    async def remove_job_files(doc):
        calls.append(doc)
        return []

    monkeypatch.setattr(slurm, "remove_job_files", remove_job_files)
    assert api.delete(f"/api/v1/jobs/{RUN}", headers=HEADERS).status_code == 204
    assert len(calls) == 1


def _expired_run(db) -> dict:
    db.jobs.docs[RUN] = make_sent_job(
        RUN, OWNER, "COMPLETED", completed_at=now() - timedelta(days=settings.RUN_RETENTION_DAYS + 1), files="present"
    )
    return db.jobs.docs[RUN]


def test_the_retention_sweep_removes_a_runs_samplings_with_its_files(db, anvil, monkeypatch):
    run = _expired_run(db)
    _going(db)
    _done(db)
    cancelled: list[str] = []

    async def cancel_job(slurm_job_id):
        cancelled.append(slurm_job_id)
        return True

    monkeypatch.setattr(slurm, "cancel_job", cancel_job)
    asyncio.run(retention.expire_run_files())
    assert db.jobs.docs[RUN]["files"] == "expired"
    assert db.point_samplings.docs == {}
    assert cancelled == ["888"]  # only the one still going
    commands = anvil.commands
    assert commands.count(f"rm -rf -- {JOB_DIR}") == 2  # slurmly's directory of each sampling
    # the samplings' directories and the cancels come before the work directory goes
    work = f"[ -L {OUTPUT_BASE}/{SIM} ] && exit 3; rm -rf -- {OUTPUT_BASE}/{SIM}"
    assert commands.index(work) > commands.index(f"rm -rf -- {JOB_DIR}")
    assert run["work_dir"] == f"{OUTPUT_BASE}/{SIM}"


def test_retention_leaves_a_run_whose_sampling_cannot_be_ended(db, anvil, monkeypatch):
    _expired_run(db)
    _going(db)

    async def cancel_job(slurm_job_id):
        raise SSHTransportError("down")

    monkeypatch.setattr(slurm, "cancel_job", cancel_job)
    asyncio.run(retention.expire_run_files())
    assert db.jobs.docs[RUN]["files"] == "present" and db.jobs.docs[RUN]["retention_attempted_at"] is not None
    assert SAMPLING in db.point_samplings.docs
    assert f"rm -rf -- {OUTPUT_BASE}/{SIM}" not in " ".join(anvil.commands)


def test_retention_with_no_samplings_does_what_it_did(db, anvil):
    _expired_run(db)
    asyncio.run(retention.expire_run_files())
    assert anvil.commands == [
        f"[ -L {OUTPUT_BASE}/{SIM} ] && exit 3; rm -rf -- {OUTPUT_BASE}/{SIM}",
        f"rm -rf -- {REMOTE_BASE}/jobs/slurmly-1a2b3c4d",
    ]
