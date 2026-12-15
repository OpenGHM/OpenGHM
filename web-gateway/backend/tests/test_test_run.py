"""A draft's test run (ADR 0057): WBM's `-test` as a short job beside the draft.

The body it runs (rendered, and run with `bash` against a stub toolkit as `test_job_script_trap` does),
the verdict (`test_run.classify`), the routes that start, cancel and read it, the sweep that reaches its
result, the one for a submit that was lost, and the draft's delete. The route and the real auth
dependencies run against the in-memory Mongo (tests/conftest.py); the slurm service is faked, so no
SSH happens; the sweep runs slurmly's real client over its fake transport (`anvil`).
"""

from __future__ import annotations

import asyncio
import json
from datetime import datetime, timedelta, timezone

import pytest
from slurmly import SubmittedJob
from slurmly.exceptions import SbatchError, SSHTransportError
from slurmly.models import JobInfo

from app.api.v1 import jobs as jobs_router
from app.core.config import settings
from app.core.roles import Role
from app.services import job_script, slurm, test_run
from app.services.job_script import render_job_body

from conftest import REMOTE_BASE
from route_helpers import make_job, make_sent_job, make_user, token_for
from test_job_script_trap import SIM_ID, SNAPSHOT_ID, Job

OWNER = "owner"
HEADERS = token_for(OWNER)
START = "/api/v1/jobs/job-1/test-run"
TEST_DIR = f"{REMOTE_BASE}/jobs/slurmly-7e57ed01"
SUBMITTED = SubmittedJob(
    internal_job_id="slurmly-7e57ed01",
    slurm_job_id="777",
    remote_job_dir=TEST_DIR,
    remote_script_path=f"{TEST_DIR}/run.sh",
    stdout_path=f"{TEST_DIR}/stdout.log",
    stderr_path=f"{TEST_DIR}/stderr.log",
    submitted_at="2026-12-05T00:00:00Z",
)


def now() -> datetime:
    return datetime.now(timezone.utc)


# ---- the body ---------------------------------------------------------------


def _body(**overrides) -> str:
    kwargs = dict(
        snapshot_id=SNAPSHOT_ID,
        sim_id=SIM_ID,
        openghm_home="/home/x-openghm/apps/openghm/abc1234",
        cache_dir="/anvil/scratch/x-openghm/cache",
        fetch_lock="/home/x-openghm/apps/openghm/locks/fetch.lock",
        work_dir=f"/anvil/scratch/x-openghm/simulations/{SIM_ID}",
    )
    return render_job_body(**{**kwargs, **overrides})


def test_a_test_body_runs_wbm_dash_test_on_a_fresh_spool():
    body = _body(test=True, walltime="00:30:00")
    assert f"--id {SIM_ID} --walltime 00:30:00 --spool fresh --test" in body
    assert "--spool cache" not in body
    assert "outcome.json" in body and 'rm -rf -- "$OG_WORK_DIR"' in body


def test_a_run_body_is_not_a_test_body():
    body = _body()
    assert "--test" not in body and "--spool fresh" not in body
    assert "rm -rf" not in body


def test_a_test_body_keeps_the_changes_file_of_the_draft():
    body = _body(test=True, changes={"MT_Code_Name.Run_End": "2000-03-31"}, code_version="23.9.0")
    assert "changes.json" in body and "--changes" in body
    assert "--spool fresh --test" in body


@pytest.fixture
def stubbed(tmp_path) -> Job:
    return Job(tmp_path, test=True)


def _record(job: Job) -> dict:
    return job.record


def test_a_passing_test_leaves_a_record_that_says_so_and_no_work_directory(stubbed):
    # `-test` writes no output and no log: the stub does the same
    done = stubbed.run(STUB_NC=0, STUB_LOG="none")
    assert done.returncode == 0, done.stderr
    assert "outcome: ok" in done.stdout
    record = _record(stubbed)
    assert record["test"] is True and record["ok"] is True
    assert record["steps"] == {"fetch": {"exit_code": 0}, "run": {"exit_code": 0}}
    assert record["staged"] is True
    assert "output" not in record
    assert not stubbed.work_dir.exists(), "a test leaves nothing on scratch"


def test_a_failing_test_exits_with_the_runs_code_and_still_cleans_up(stubbed):
    done = stubbed.run(STUB_NC=0, STUB_LOG="none", STUB_RUN_RC=2)
    assert done.returncode == 2
    record = _record(stubbed)
    assert record["ok"] is False and record["steps"]["run"] == {"exit_code": 2}
    assert not stubbed.work_dir.exists()


def test_a_failed_fetch_ends_the_test_and_cleans_up(stubbed):
    done = stubbed.run(STUB_FETCH_RC=1)
    assert done.returncode == 1
    record = _record(stubbed)
    assert record["ok"] is False and "run" not in record["steps"]
    assert not stubbed.work_dir.exists()


def test_a_marker_in_the_log_fails_a_test_that_exited_0(stubbed):
    done = stubbed.run(STUB_NC=0, STUB_LOG="nothing")
    assert done.returncode == 3
    record = _record(stubbed)
    assert record["ok"] is False and record["wbm"]["markers"] == ["Nothing to do"]


# ---- the verdict ------------------------------------------------------------


def _ok_record(**over) -> dict:
    return {
        "schema": 1, "test": True, "ok": True, "phase": "check", "signal": None, "restart_count": 0,
        "steps": {"fetch": {"exit_code": 0}, "run": {"exit_code": 0}}, "staged": True,
        "wbm": {"log": None, "markers": [], "tail": []},
        **over,
    }


def _classify(**kw):
    args = dict(slurm_state="COMPLETED", cancel_requested=False, outcome=_ok_record(), stderr_tail="", missing=False)
    return test_run.classify(**{**args, **kw})


def test_a_record_that_says_ok_on_a_completed_job_passes():
    state, result = _classify()
    assert state == "passed"
    assert result.headline == test_run.PASSED_HEADLINE and result.lines == []


def test_a_job_slurm_forgot_passes_on_its_record_alone():
    state, _ = _classify(slurm_state=None, missing=True)
    assert state == "passed"


def test_a_run_record_is_not_a_test_record():
    state, _ = _classify(outcome=_ok_record(test=None))
    assert state == "failed"


def test_wbm_failing_to_warp_on_stderr_fails_a_test_that_exited_0():
    state, result = _classify(stderr_tail="\nFailed to warp /m/precip.nc\n")
    assert state == "failed"
    assert "Failed to warp" in "\n".join(result.lines)


def test_a_wbm_error_fails_and_shows_its_last_lines():
    stderr = "\n".join(f"noise {i}" for i in range(30)) + '\nDate 1999-01-01 does not exist in "merra2_t2m_d" dataset\n'
    state, result = _classify(
        slurm_state="FAILED",
        outcome=_ok_record(ok=False, steps={"fetch": {"exit_code": 0}, "run": {"exit_code": 2}}),
        stderr_tail=stderr,
    )
    assert state == "failed"
    assert result.exit_code == 2
    assert result.lines[-1] == 'Date 1999-01-01 does not exist in "merra2_t2m_d" dataset'
    assert len(result.lines) <= test_run.RESULT_LINES
    assert result.headline


def test_a_cancel_the_owner_asked_for_is_cancelled():
    state, result = _classify(slurm_state="CANCELLED by 1", cancel_requested=True, outcome=None)
    assert state == "cancelled" and result.headline == test_run.CANCELLED_HEADLINE


def test_the_walltime_is_named_when_the_test_ran_out_of_it():
    state, result = _classify(slurm_state="TIMEOUT", outcome=None)
    assert state == "failed"
    assert "30 minutes" in result.headline or "0.5 hour" in result.headline or "time" in result.headline.lower()


def test_a_job_with_no_record_and_not_known_to_slurm_is_failed():
    state, result = _classify(slurm_state=None, outcome=None, missing=True)
    assert state == "failed" and result.headline


# ---- start -------------------------------------------------------------------


@pytest.fixture(autouse=True)
def _db_for_test_run(db, monkeypatch):
    """The fake Mongo, for the two modules the shared `db` fixture does not patch."""
    from app.services import background_sync

    for module in (test_run, background_sync):
        monkeypatch.setattr(module, "get_db", lambda: db)


@pytest.fixture(autouse=True)
def owner(db):
    db.users.docs[OWNER] = make_user(OWNER, can_run_simulations=True)


@pytest.fixture
def draft(db):
    db.jobs.docs["job-1"] = make_job("job-1", OWNER, "DRAFT")
    return db.jobs.docs["job-1"]


@pytest.fixture
def sent(monkeypatch) -> list:
    """What reaches slurmly for a test run, answered with `SUBMITTED`."""
    specs: list = []

    async def submit(spec):
        specs.append(spec)
        return SUBMITTED

    monkeypatch.setattr(test_run, "submit", submit)
    return specs


def _stored(db) -> dict:
    return db.jobs.docs["job-1"]


def test_a_test_run_is_accepted_and_the_draft_stays_a_draft(client, db, draft, sent):
    before = draft["updated_at"]
    response = client.post(START, headers=HEADERS)
    assert response.status_code == 202, response.text
    body = response.json()
    assert body["status"] == "DRAFT" and body["slurm_job_id"] is None
    record = body["test_run"]
    assert record["state"] == "testing"
    assert record["slurm_job_id"] == "777" and record["attempts"] == 1
    assert record["sim_id"].startswith("sim-") and record["walltime"] == settings.TEST_RUN_WALLTIME
    assert record["submitted_by"] == OWNER

    stored = _stored(db)
    # not the draft's run: nothing of a submit is recorded on it
    assert "sim_id" not in stored and "work_dir" not in stored and "submit_script" not in stored
    assert stored["status"] == "DRAFT" and stored["updated_at"] == before
    assert stored["test_run"]["remote_job_dir"] == TEST_DIR
    assert stored["test_run"]["draft_updated_at"] == before
    assert stored["test_run"]["work_dir"].endswith(record["sim_id"])

    (spec,) = sent
    assert spec.name == f"test-{record['sim_id']}"
    assert spec.time_limit == settings.TEST_RUN_WALLTIME
    assert spec.cpus_per_task == record["cores"]
    assert "--spool fresh --test" in spec.command_template
    assert f'OG_WORK_DIR={stored["test_run"]["work_dir"]}' in spec.command_template
    (event,) = [e for e in db.audit_events.docs.values() if e["action"] == "job_test_run_started"]
    assert event["target_id"] == "job-1" and event["actor_id"] == OWNER


def test_a_test_asks_for_the_cores_its_memory_needs_and_not_the_drafts_higher_choice(client, db, draft, sent):
    first = {
        "period": {"start": "2000-01-01", "end": "2000-01-31"}, "simulatedDays": 41, "cores": 4,
        "elapsedWalltime": "5:07", "maxRss": "2638092K", "slurmJobId": "22370486.0",
    }
    db.datasets.docs["ds-1"]["document"]["simulation"]["recommendedCompute"]["measured"] = {"first": first}
    draft["slurm_config"] = {"cores": 64}
    assert client.post(START, headers=HEADERS).status_code == 202
    assert sent[0].cpus_per_task == 2  # ceil(1.25 x 2.52 GiB / 1896 MiB); the run itself would ask 64


def test_a_snapshot_with_no_estimate_keeps_the_drafts_cores_for_a_test(client, db, draft, sent):
    draft["slurm_config"] = {"cores": 8}
    assert client.post(START, headers=HEADERS).status_code == 202
    assert sent[0].cpus_per_task == 8


def test_the_test_runs_partition_is_the_gateways_unless_named(client, db, draft, sent, monkeypatch):
    client.post(START, headers=HEADERS)
    assert sent[0].partition == settings.ANVIL_PARTITION
    _stored(db).pop("test_run")
    monkeypatch.setattr(settings, "TEST_RUN_PARTITION", "debug")
    assert client.post(START, headers=HEADERS).status_code == 202
    assert sent[1].partition == "debug"


def test_a_test_run_is_the_owners_alone(client, db, draft, sent):
    db.users.docs["other"] = make_user("other", can_run_simulations=True)
    response = client.post(START, headers=token_for("other"))
    assert response.status_code == 404
    assert sent == []


def test_a_user_who_may_not_run_may_not_test(client, db, draft, sent):
    db.users.docs[OWNER] = make_user(OWNER, can_run_simulations=False)
    assert client.post(START, headers=HEADERS).status_code == 403
    assert sent == [] and "test_run" not in _stored(db)


@pytest.mark.parametrize("status_name", ["SUBMITTED", "RUNNING", "COMPLETED", "FAILED"])
def test_only_a_draft_can_be_tested(client, db, sent, status_name):
    db.jobs.docs["job-1"] = make_job("job-1", OWNER, status_name)
    response = client.post(START, headers=HEADERS)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "not_a_draft"
    assert sent == []


def test_a_second_test_while_one_is_going_is_refused(client, db, draft, sent):
    assert client.post(START, headers=HEADERS).status_code == 202
    response = client.post(START, headers=HEADERS)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "test_run_active"
    assert len(sent) == 1


def test_a_user_may_have_only_so_many_tests_going(client, db, draft, sent, monkeypatch):
    monkeypatch.setattr(settings, "TEST_RUN_MAX_ACTIVE_PER_USER", 1)
    db.jobs.docs["job-2"] = make_job("job-2", OWNER, "DRAFT")
    db.jobs.docs["job-2"]["test_run"] = {"state": "testing", "attempts": 1, "sim_id": "sim-x"}
    response = client.post(START, headers=HEADERS)
    assert response.status_code == 429 and response.json()["detail"]["code"] == "test_run_limit"
    assert sent == []


def test_an_admin_is_not_held_to_the_limit(client, db, draft, sent, monkeypatch):
    monkeypatch.setattr(settings, "TEST_RUN_MAX_ACTIVE_PER_USER", 0)
    db.users.docs[OWNER] = make_user(OWNER, Role.ADMIN)
    assert client.post(START, headers=token_for(OWNER, Role.ADMIN)).status_code == 202


def test_a_new_test_replaces_the_old_one_and_removes_its_files(client, db, draft, sent, monkeypatch):
    removed: list[dict] = []

    async def remove(doc):
        removed.append(doc["test_run"])
        return []

    monkeypatch.setattr(test_run, "remove_files", remove)
    draft["test_run"] = {
        "state": "failed", "sim_id": "sim-old", "attempts": 3, "slurm_job_id": "1",
        "remote_job_dir": f"{REMOTE_BASE}/jobs/slurmly-0ld0ld00", "work_dir": None, "cores": 1,
        "walltime": "00:30:00", "submitted_by": OWNER,
    }
    response = client.post(START, headers=HEADERS)
    assert response.status_code == 202
    assert [r["sim_id"] for r in removed] == ["sim-old"]
    assert response.json()["test_run"]["attempts"] == 4
    assert response.json()["test_run"]["result"] is None


def test_a_test_does_not_touch_the_spool_or_a_runs_state(client, db, draft, sent):
    client.post(START, headers=HEADERS)
    script = sent[0].command_template
    assert "--spool cache" not in script and "--spool fresh --test" in script
    assert "continuation" not in _stored(db) and "previous_jobs" not in _stored(db)


def test_a_draft_that_would_not_run_is_refused_before_anything_is_sent(client, db, draft, sent):
    draft["dataset_id"] = "gone"
    response = client.post(START, headers=HEADERS)
    assert response.status_code == 422 and response.json()["detail"]["code"] == "snapshot_not_found"
    assert sent == [] and "test_run" not in _stored(db)


def test_a_draft_changed_during_the_checks_is_not_tested_half_rendered(client, db, draft, sent, monkeypatch):
    original = jobs_router._prepare_snapshot_test

    async def prepare(job):
        plan = await original(job)
        db.jobs.docs["job-1"]["updated_at"] = now()  # a PATCH lands
        return plan

    monkeypatch.setattr(jobs_router, "_prepare_snapshot_test", prepare)
    response = client.post(START, headers=HEADERS)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "job_changed"
    assert sent == [] and "test_run" not in _stored(db)


def test_an_sbatch_that_is_refused_leaves_no_test_run(client, db, draft, monkeypatch):
    async def refuse(spec):
        raise SbatchError(command="sbatch run.sh", exit_status=1, stderr="Invalid account")

    monkeypatch.setattr(test_run, "submit", refuse)
    response = client.post(START, headers=HEADERS)
    assert response.status_code == 502 and response.json()["detail"]["code"] == "sbatch_rejected"
    assert "test_run" not in _stored(db)
    assert any(call[0] == "remove_failed_submit_dirs" for call in db.cleanup_calls)


def test_an_unreachable_anvil_cancels_by_name_and_leaves_no_test_run(client, db, draft, monkeypatch):
    async def lost(spec):
        raise SSHTransportError("connection reset")

    monkeypatch.setattr(test_run, "submit", lost)
    response = client.post(START, headers=HEADERS)
    assert response.status_code == 503 and response.json()["detail"]["code"] == "anvil_unreachable"
    assert "test_run" not in _stored(db)
    (call,) = [c for c in db.cleanup_calls if c[0] == "scancel_by_name"]
    assert call[1].startswith("test-sim-")


def test_when_the_cancel_by_name_cannot_run_the_record_stays_for_the_sweep(client, db, draft, monkeypatch):
    async def lost(spec):
        raise SSHTransportError("connection reset")

    async def cannot(name):
        return False

    monkeypatch.setattr(test_run, "submit", lost)
    monkeypatch.setattr(slurm, "scancel_by_name", cannot)
    assert client.post(START, headers=HEADERS).status_code == 503
    record = _stored(db)["test_run"]
    assert record["state"] == "testing" and record["slurm_job_id"] is None


# ---- cancel, logs, delete ------------------------------------------------------


@pytest.fixture
def going(db):
    db.jobs.docs["job-1"] = make_job("job-1", OWNER, "DRAFT")
    db.jobs.docs["job-1"]["test_run"] = {
        "state": "testing", "sim_id": "sim-20261205-aaaaaa", "attempts": 1, "slurm_job_id": "777",
        "remote_job_dir": TEST_DIR, "stdout_path": f"{TEST_DIR}/stdout.log", "stderr_path": f"{TEST_DIR}/stderr.log",
        "work_dir": f"{settings.ANVIL_OUTPUT_BASE}/sim-20261205-aaaaaa", "cores": 4, "walltime": "00:30:00",
        "submitted_at": now(), "finished_at": None, "draft_updated_at": None, "result": None, "submitted_by": OWNER,
    }
    return db.jobs.docs["job-1"]


def test_cancel_asks_slurm_and_marks_the_request(client, db, going, monkeypatch):
    cancelled: list[str] = []

    async def cancel_job(slurm_job_id):
        cancelled.append(slurm_job_id)
        return True

    monkeypatch.setattr(slurm, "cancel_job", cancel_job)
    response = client.post(f"{START}/cancel", headers=HEADERS)
    assert response.status_code == 200, response.text
    assert cancelled == ["777"] and going["test_run"]["cancel_requested"] is True
    assert going["status"] == "DRAFT"


def test_cancel_with_nothing_going_is_refused(client, db, draft):
    response = client.post(f"{START}/cancel", headers=HEADERS)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "test_run_not_active"


def test_cancel_when_anvil_cannot_be_asked_takes_the_mark_back(client, db, going, monkeypatch):
    async def cancel_job(slurm_job_id):
        raise SSHTransportError("down")

    monkeypatch.setattr(slurm, "cancel_job", cancel_job)
    response = client.post(f"{START}/cancel", headers=HEADERS)
    assert response.status_code == 503
    assert going["test_run"]["cancel_requested"] is False


def test_the_log_is_the_tests_own_stdout(client, db, going, monkeypatch):
    seen: list[dict] = []

    async def read_log(doc, stream, offset, limit):
        seen.append(doc)
        return {"exists": True, "data": "openghm 0.2.0", "offset": 0, "next_offset": 13, "size": 13, "eof": False}

    monkeypatch.setattr(slurm, "read_log", read_log)
    response = client.get(f"{START}/logs", params={"stream": "stdout"}, headers=HEADERS)
    assert response.status_code == 200 and response.json()["data"] == "openghm 0.2.0"
    assert seen[0]["remote_job_dir"] == TEST_DIR and seen[0]["stdout_path"].endswith("stdout.log")
    assert seen[0]["status"] == "RUNNING"
    assert client.get(f"{START}/logs", params={"stream": "wbm"}, headers=HEADERS).status_code == 422


def test_the_log_is_the_owners_alone(client, db, going):
    db.users.docs["other"] = make_user("other", can_run_simulations=True)
    response = client.get(f"{START}/logs", params={"stream": "stdout"}, headers=token_for("other"))
    assert response.status_code == 404


def test_a_draft_with_no_test_has_no_log(client, db, draft):
    assert client.get(f"{START}/logs", params={"stream": "stdout"}, headers=HEADERS).status_code == 404


def test_deleting_a_draft_cancels_its_test_and_removes_its_files(client, db, going, monkeypatch):
    cancelled: list[str] = []
    removed: list[dict] = []

    async def cancel_job(slurm_job_id):
        cancelled.append(slurm_job_id)
        return True

    async def remove_job_files(doc):
        removed.append(doc)
        return [doc["remote_job_dir"]]

    monkeypatch.setattr(slurm, "cancel_job", cancel_job)
    monkeypatch.setattr(slurm, "remove_job_files", remove_job_files)
    response = client.delete("/api/v1/jobs/job-1", headers=HEADERS)
    assert response.status_code == 204, response.text
    assert cancelled == ["777"]
    assert removed[0]["remote_job_dir"] == TEST_DIR and removed[0]["sim_id"] == "sim-20261205-aaaaaa"
    assert removed[0]["work_dir"].endswith("sim-20261205-aaaaaa")
    assert "job-1" not in db.jobs.docs


def test_a_draft_whose_test_cannot_be_cancelled_is_not_deleted(client, db, going, monkeypatch):
    async def cancel_job(slurm_job_id):
        raise SSHTransportError("down")

    monkeypatch.setattr(slurm, "cancel_job", cancel_job)
    response = client.delete("/api/v1/jobs/job-1", headers=HEADERS)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "test_run_cancel_failed"
    assert "job-1" in db.jobs.docs


def test_a_draft_with_a_finished_test_removes_its_files_and_cancels_nothing(client, db, going, monkeypatch):
    going["test_run"]["state"] = "passed"
    cancelled: list[str] = []
    removed: list[dict] = []

    async def cancel_job(slurm_job_id):
        cancelled.append(slurm_job_id)
        return True

    async def remove_job_files(doc):
        removed.append(doc)
        return []

    monkeypatch.setattr(slurm, "cancel_job", cancel_job)
    monkeypatch.setattr(slurm, "remove_job_files", remove_job_files)
    assert client.delete("/api/v1/jobs/job-1", headers=HEADERS).status_code == 204
    assert cancelled == [] and len(removed) == 1


# ---- the sweep -----------------------------------------------------------------


def info(state: str, lifecycle: str, slurm_id: str = "777") -> JobInfo:
    return JobInfo(
        slurm_job_id=slurm_id, lifecycle=lifecycle, raw_state=state, exit_code="0:0",
        start_time="2026-12-05T10:00:00Z", end_time="2026-12-05T10:00:14Z", source="sacct",
    )


def sweep():
    asyncio.run(test_run.sync_test_runs())


def reconcile():
    asyncio.run(test_run.reconcile_interrupted_test_runs())


def outcome(**over) -> str:
    return json.dumps({
        "schema": 1, "test": True, "ok": True, "phase": "check", "signal": None, "restart_count": 0,
        "steps": {"fetch": {"exit_code": 0}, "run": {"exit_code": 0}}, "staged": True,
        "wbm": {"log": None, "markers": [], "tail": []}, **over,
    })


@pytest.fixture
def sweeping(db, going):
    going["test_run"]["submitted_at"] = now() - timedelta(minutes=30)
    return going


def test_a_test_that_completed_passes_and_the_draft_is_untouched(db, anvil, sweeping):
    before = dict(sweeping)
    anvil.found["777"] = info("COMPLETED", "succeeded")
    anvil.files[f"{TEST_DIR}/outcome.json"] = outcome()
    sweep()
    record = db.jobs.docs["job-1"]["test_run"]
    assert record["state"] == "passed" and record["result"]["headline"] == test_run.PASSED_HEADLINE
    assert record["finished_at"] is not None
    assert db.jobs.docs["job-1"]["status"] == "DRAFT"
    assert db.jobs.docs["job-1"]["updated_at"] == before["updated_at"]
    (event,) = [e for e in db.audit_events.docs.values() if e["action"] == "job_test_run_finished"]
    assert event["detail"]["state"] == "passed"


def test_a_test_that_failed_shows_what_wbm_said(db, anvil, sweeping):
    anvil.found["777"] = info("FAILED", "failed")
    anvil.files[f"{TEST_DIR}/outcome.json"] = outcome(
        ok=False, steps={"fetch": {"exit_code": 0}, "run": {"exit_code": 2}}
    )
    anvil.files[f"{TEST_DIR}/stderr.log"] = 'Date 1999-01-01 does not exist in "merra2_t2m_d" dataset\n'
    sweep()
    record = db.jobs.docs["job-1"]["test_run"]
    assert record["state"] == "failed"
    assert record["result"]["lines"][-1].startswith("Date 1999-01-01 does not exist")
    assert record["result"]["exit_code"] == 2


def test_a_cancelled_test_is_cancelled_not_failed(db, anvil, sweeping):
    sweeping["test_run"]["cancel_requested"] = True
    anvil.found["777"] = info("CANCELLED by 1", "cancelled")
    sweep()
    assert db.jobs.docs["job-1"]["test_run"]["state"] == "cancelled"


def test_a_test_still_going_is_left_alone(db, anvil, sweeping):
    anvil.found["777"] = info("RUNNING", "running")
    sweep()
    assert db.jobs.docs["job-1"]["test_run"]["state"] == "testing"


def test_a_lookup_that_fails_skips_the_tick(db, anvil, sweeping):
    anvil.lookup_error = SSHTransportError("down")
    sweep()
    assert db.jobs.docs["job-1"]["test_run"]["state"] == "testing"


def test_a_test_whose_record_cannot_be_read_waits_for_the_next_tick(db, anvil, sweeping):
    anvil.found["777"] = info("COMPLETED", "succeeded")
    anvil.results.append((lambda c: "outcome.json" in c, SSHTransportError("down")))
    sweep()
    assert db.jobs.docs["job-1"]["test_run"]["state"] == "testing"


def test_a_newer_test_is_never_overwritten_by_an_older_verdict(db, anvil, sweeping, monkeypatch):
    anvil.found["777"] = info("COMPLETED", "succeeded")
    anvil.files[f"{TEST_DIR}/outcome.json"] = outcome()
    original = slurm.read_outcome

    async def replaced_meanwhile(*args, **kwargs):
        result = await original(*args, **kwargs)
        db.jobs.docs["job-1"]["test_run"]["attempts"] = 2  # a newer test claimed the record
        return result

    monkeypatch.setattr(slurm, "read_outcome", replaced_meanwhile)
    sweep()
    assert db.jobs.docs["job-1"]["test_run"]["state"] == "testing"


def test_a_job_slurm_forgot_is_not_judged_before_it_has_been_gone_a_while(db, anvil, sweeping):
    sweeping["test_run"]["submitted_at"] = now()
    sweep()
    assert db.jobs.docs["job-1"]["test_run"]["state"] == "testing"


def test_a_job_slurm_forgot_that_left_no_record_is_failed_once_it_has_been_gone_a_while(db, anvil, sweeping):
    sweep()
    record = db.jobs.docs["job-1"]["test_run"]
    assert record["state"] == "failed" and record["result"]["headline"]


def test_a_test_whose_submit_was_lost_is_cancelled_by_name_and_ended(db, monkeypatch, going):
    going["test_run"]["slurm_job_id"] = None
    going["test_run"]["submitted_at"] = now() - timedelta(hours=1)
    names: list[str] = []

    async def scancel(name):
        names.append(name)
        return True

    monkeypatch.setattr(slurm, "scancel_by_name", scancel)
    reconcile()
    assert names == ["test-sim-20261205-aaaaaa"]
    record = db.jobs.docs["job-1"]["test_run"]
    assert record["state"] == "failed" and "interrupted" in record["result"]["headline"]


def test_a_test_still_being_submitted_is_left_to_its_route(db, monkeypatch, going):
    going["test_run"]["slurm_job_id"] = None
    reconcile()
    assert db.jobs.docs["job-1"]["test_run"]["state"] == "testing"


def test_the_sweep_runs_with_the_others(db, monkeypatch):
    from app.services import background_sync

    ran: list[str] = []

    async def mark(name):
        ran.append(name)

    async def noop():
        return None

    for name in ("sync_active_jobs", "backfill_slurm_end", "reconcile_interrupted_submits", "sync_publishes",
                 "reconcile_interrupted_publishes", "clear_orphans", "detect_purged_files"):
        monkeypatch.setattr(slurm, name, noop)

    async def sync_tests():
        ran.append("sync")

    async def reconcile_tests():
        ran.append("reconcile")

    monkeypatch.setattr(test_run, "sync_test_runs", sync_tests)
    monkeypatch.setattr(test_run, "reconcile_interrupted_test_runs", reconcile_tests)
    asyncio.run(background_sync._sync_once())
    assert ran == ["sync", "reconcile"]


def test_a_going_test_makes_the_sweep_run_at_the_active_interval(db, going):
    from app.services import background_sync

    assert asyncio.run(background_sync._next_interval()) == settings.JOB_BACKGROUND_SYNC_ACTIVE_INTERVAL
