"""A user's run storage on Anvil scratch (ADR 0058): the estimate of a run's size, the ledger of what
a user's runs hold, the refusal of a submit that would pass the limit, the retention sweep that deletes
a finished run's files after `RUN_RETENTION_DAYS` while keeping its document, and an administrator's
limit for one user."""

from __future__ import annotations

import asyncio
import json
from datetime import datetime, timedelta, timezone

import pytest
from slurmly.exceptions import SSHTransportError

from app.api.v1 import jobs as jobs_router
from app.core.config import settings
from app.core.roles import Role
from app.models.job import expire_at
from app.services import retention, run_storage, slurm

from conftest import REMOTE_BASE
from route_helpers import OUTPUT_BASE, SUCCESS_OUTCOME, make_job, make_sent_job, make_user, token_for

OWNER = "owner"
HEADERS = token_for(OWNER)
ADMIN = "boss"
ADMIN_HEADERS = token_for(ADMIN, Role.ADMIN)
GB = 10**9
TB = 10**12
NOW = datetime.now(timezone.utc)
GLOBAL_CELLS = 2_302_331


@pytest.fixture(autouse=True)
def accounts(db):
    db.users.docs[OWNER] = make_user(OWNER, can_run_simulations=True)
    db.users.docs[ADMIN] = make_user(ADMIN, Role.ADMIN)


def run_of(db, job_id, status="COMPLETED", *, owner=OWNER, ended_days_ago=0.0, size=None, files=None, **extra):
    """A job document with its footprint measured (`size` bytes, `files` files) when given."""
    doc = make_sent_job(job_id, owner, status, files="present", **extra)
    doc["completed_at"] = NOW - timedelta(days=ended_days_ago)
    if size is not None:
        doc["files_usage"] = {"bytes": size, "files": files or 0, "measured_at": NOW}
    db.jobs.docs[job_id] = doc
    return doc


# ---- the estimate ------------------------------------------------------------


def test_the_estimate_is_calibrated_on_the_global_runs():
    ten_years = run_storage.estimate(GLOBAL_CELLS, 3650, 52)
    assert ten_years.files == 1100  # measured: about 1,100 files
    assert 531 * GB <= ten_years.bytes <= TB  # the Global decade fits the 1 TB default
    month = run_storage.estimate(GLOBAL_CELLS, 31, 2)
    assert month.bytes >= 233 * 10**6 + 1.2 * GB  # output and run state of the measured Global month
    wyoming = run_storage.estimate(67_480, 3653, 54)
    assert 20 * GB <= wyoming.bytes < 43 * GB  # Wyoming's decade is under-estimated (see the constants)


def test_monthly_only_variables_cost_a_month_not_a_day_each():
    daily = run_storage.estimate(GLOBAL_CELLS, 3650, 10, 0)
    monthly = run_storage.estimate(GLOBAL_CELLS, 3650, 0, 10)
    assert monthly.bytes < daily.bytes / 10
    assert monthly.files < daily.files


@pytest.mark.parametrize("args", [(0, 365, 2, 0), (1000, 0, 2, 0), (1000, 365, 0, 0), (None, 365, 2, 0)])
def test_a_run_that_cannot_be_sized_has_no_estimate(args):
    assert run_storage.estimate(*args) is None


def test_output_names_count_a_name_in_both_lists_once_as_daily():
    values = {"Output_vars": "runoff discharge", "Output_vars_m": "discharge soilMoist"}
    assert run_storage.output_names(values, True) == (2, 1)
    assert run_storage.output_names(values, False) == (2, 0)  # a version without the monthly list
    assert run_storage.output_names({}, True) == (0, 0)


# ---- the ledger --------------------------------------------------------------


def test_what_a_run_holds_depends_on_how_far_it_got():
    est = {"bytes": 5 * GB, "files": 50}
    done = {"bytes": 3 * GB, "files": 30, "measured_at": NOW}
    held = lambda **d: run_storage.footprint({"files": "present", **d})  # noqa: E731
    assert run_storage.footprint({"status": "DRAFT", "storage_estimate": est}) == (0, 0)
    assert held(status="RUNNING", storage_estimate=est) == (5 * GB, 50)
    assert held(status="COMPLETED", storage_estimate=est, files_usage=done) == (3 * GB, 30)  # measured wins
    assert held(status="FAILED", storage_estimate=est) == (5 * GB, 50)  # no record: the estimate
    assert held(status="COMPLETED") == (0, 0)
    for gone in ("purged", "expired"):
        assert run_storage.footprint({"status": "COMPLETED", "files": gone, "files_usage": done}) == (0, 0)
    # cancelled while queued: nothing ever staged
    assert run_storage.footprint({"status": "CANCELLED", "files": None, "storage_estimate": est}) == (0, 0)


def test_usage_sums_the_users_runs_only_and_names_the_largest(db):
    run_of(db, "a", size=300 * GB, files=100)
    run_of(db, "b", size=12 * GB, files=20)
    run_of(db, "c", "RUNNING", storage_estimate={"bytes": 50 * GB, "files": 60}, files=None)
    run_of(db, "gone", size=900 * GB, files=5, ended_days_ago=20)
    db.jobs.docs["gone"]["files"] = "expired"
    run_of(db, "theirs", owner="someone", size=7 * TB, files=1)
    db.jobs.docs["draft"] = make_job("draft", OWNER, "DRAFT")
    usage = asyncio.run(run_storage.usage_of(db, OWNER))
    assert (usage.bytes, usage.files, usage.runs) == (362 * GB, 180, 3)
    assert [r["id"] for r in usage.largest] == ["a", "c", "b"]
    assert asyncio.run(run_storage.usage_of(db, OWNER, exclude_job_id="a")).bytes == 62 * GB


def test_the_limit_is_the_default_unless_the_user_has_their_own():
    assert run_storage.quota_of(None) == run_storage.Quota(TB, 10_000, False)
    assert run_storage.quota_of({"storage_quota_bytes": 5 * TB}) == run_storage.Quota(5 * TB, 10_000, True)
    assert run_storage.quota_of({"storage_quota_files": 500}) == run_storage.Quota(TB, 500, True)
    assert run_storage.quota_of({"storage_quota_bytes": None, "storage_quota_files": None}).custom is False


def test_the_outcome_work_measure_is_read_and_a_missing_one_is_none():
    assert run_storage.usage_from_outcome({"work": {"bytes": 10, "files": 2}}) == {"bytes": 10, "files": 2}
    for bad in (None, {}, {"work": None}, {"work": {"bytes": "1", "files": 2}}, {"work": {"bytes": -1, "files": 0}}):
        assert run_storage.usage_from_outcome(bad) is None


def test_the_message_says_what_is_left_and_what_to_delete(db):
    run_of(db, "a", size=700 * GB, files=100)
    found = run_storage.estimate(GLOBAL_CELLS, 3650, 52)
    check = asyncio.run(run_storage.check(db, OWNER, found))
    assert check.refused
    message = check.message()
    assert "300 GB left" in message and "700 GB of 1 TB used" in message
    assert "Delete finished runs" in message and "Dataset one (700 GB)" in message


def test_file_count_is_a_limit_too(db):
    run_of(db, "a", size=GB, files=9_990)
    check = asyncio.run(run_storage.check(db, OWNER, run_storage.estimate(1000, 365, 2)))
    assert check.over_files and not check.over_bytes
    assert "files" in check.message()


# ---- the submit --------------------------------------------------------------

SUBMIT = "/api/v1/jobs/job-1/submit"


@pytest.fixture
def draft(db):
    db.jobs.docs["job-1"] = make_job("job-1", OWNER, "DRAFT")
    return db.jobs.docs["job-1"]


@pytest.fixture
def estimate_of(monkeypatch):
    """What the draft is estimated to hold: set `box["found"]`."""
    box = {"found": None}

    async def fake(*_args, **_kw):
        return box["found"]

    monkeypatch.setattr(run_storage, "snapshot_estimate", fake)
    return box


def test_a_submit_that_would_pass_the_limit_is_refused_before_anything_is_claimed(client, db, draft, estimate_of, monkeypatch):
    run_of(db, "old", size=700 * GB, files=100)
    estimate_of["found"] = run_storage.estimate(GLOBAL_CELLS, 3650, 52)

    async def never(*_a, **_k):
        raise AssertionError("nothing may reach Anvil")

    monkeypatch.setattr(slurm, "submit_job", never)
    response = client.post(SUBMIT, headers=HEADERS)
    assert response.status_code == 409, response.text
    detail = response.json()["detail"]
    assert detail["code"] == "storage_quota_exceeded"
    assert "300 GB left" in detail["message"] and "Delete finished runs" in detail["message"]
    assert detail["used_bytes"] == 700 * GB and detail["quota_bytes"] == TB
    assert detail["estimated_bytes"] == estimate_of["found"].bytes
    assert detail["largest_runs"][0]["id"] == "old"
    stored = db.jobs.docs["job-1"]
    assert stored["status"] == "DRAFT" and "sim_id" not in stored
    assert stored["last_submit_error"]["code"] == "storage_quota_exceeded"


def test_a_submit_that_fits_stores_its_estimate_on_the_run(client, db, draft, estimate_of):
    run_of(db, "old", size=100 * GB, files=100)
    estimate_of["found"] = run_storage.estimate(1000, 365, 2)
    response = client.post(SUBMIT, headers=HEADERS)
    assert response.status_code == 202, response.text
    assert db.jobs.docs["job-1"]["storage_estimate"] == {
        "bytes": estimate_of["found"].bytes,
        "files": estimate_of["found"].files,
    }
    assert response.json()["storage_bytes"] == estimate_of["found"].bytes  # a run going counts its estimate


def test_a_run_that_cannot_be_sized_is_not_refused(client, db, draft, estimate_of):
    run_of(db, "old", size=TB, files=1)  # at the limit already
    estimate_of["found"] = None
    assert client.post(SUBMIT, headers=HEADERS).status_code == 202
    assert db.jobs.docs["job-1"]["storage_estimate"] is None


@pytest.mark.parametrize("role", [Role.ADMIN, Role.STAFF])
def test_admin_and_staff_are_never_refused(client, db, estimate_of, role):
    db.users.docs["big"] = make_user("big", role)
    db.jobs.docs["job-1"] = make_job("job-1", "big", "DRAFT")
    run_of(db, "old", owner="big", size=TB, files=1)
    estimate_of["found"] = run_storage.estimate(GLOBAL_CELLS, 3650, 52)
    assert client.post(SUBMIT, headers=token_for("big", role)).status_code == 202


def test_a_users_own_limit_decides_instead_of_the_default(client, db, draft, estimate_of):
    run_of(db, "old", size=700 * GB, files=100)
    estimate_of["found"] = run_storage.estimate(GLOBAL_CELLS, 3650, 52)  # about 0.7 TB
    db.users.docs[OWNER]["storage_quota_bytes"] = 3 * TB
    assert client.post(SUBMIT, headers=HEADERS).status_code == 202


def test_the_drafts_own_earlier_footprint_is_not_counted_twice(db):
    run_of(db, "job-1", size=600 * GB, files=10)
    found = run_storage.estimate(GLOBAL_CELLS, 3650, 20)
    assert asyncio.run(run_storage.check(db, OWNER, found, exclude_job_id="job-1")).used_bytes == 0


# ---- the runs' list header and the response ----------------------------------


def test_the_users_usage_is_one_call(client, db):
    run_of(db, "a", size=312 * GB, files=40)
    body = client.get("/api/v1/jobs/storage", headers=HEADERS).json()
    assert body["used_bytes"] == 312 * GB and body["quota_bytes"] == TB
    assert body["used_files"] == 40 and body["quota_files"] == 10_000
    assert body["estimated_bytes"] is None and body["exempt"] is False and body["runs"] == 1


def test_a_finished_run_says_when_its_files_go(client, db):
    run_of(db, "job-1", ended_days_ago=4, size=GB, files=3)
    body = client.get("/api/v1/jobs/job-1", headers=HEADERS).json()
    expected = db.jobs.docs["job-1"]["completed_at"] + timedelta(days=settings.RUN_RETENTION_DAYS)
    assert datetime.fromisoformat(body["files_expire_at"]) == expected
    assert body["storage_bytes"] == GB and body["storage_files"] == 3
    assert body["retention_hold"] is False and body["files_expired_at"] is None


def test_no_day_is_given_for_a_run_that_is_held_going_or_gone(db):
    base = run_of(db, "a")
    assert expire_at(base) is not None
    assert expire_at({**base, "retention_hold": True}) is None
    assert expire_at({**base, "status": "RUNNING"}) is None
    assert expire_at({**base, "files": "expired"}) is None


# ---- the sweep ----------------------------------------------------------------

WORK = f"{OUTPUT_BASE}/sim-job-1"
DIR = f"{REMOTE_BASE}/jobs/slurmly-1a2b3c4d"


def sweep():
    asyncio.run(retention.expire_run_files())


def test_a_run_past_its_time_loses_its_files_and_keeps_its_document(db, anvil):
    run_of(db, "job-1", ended_days_ago=settings.RUN_RETENTION_DAYS + 1, size=GB, files=3)
    sweep()
    assert anvil.commands == [f"[ -L {WORK} ] && exit 3; rm -rf -- {WORK}", f"rm -rf -- {DIR}"]
    doc = db.jobs.docs["job-1"]
    assert doc["files"] == "expired" and doc["files_expired_at"] is not None
    assert doc["status"] == "COMPLETED" and doc["files_usage"]["bytes"] == GB  # the record stays
    (event,) = [e for e in db.audit_events.docs.values() if e["action"] == "job_files_expired"]
    assert event["detail"]["user_id"] == OWNER and event["detail"]["removed"] == [WORK, DIR]
    # and the user's ledger no longer counts it
    assert asyncio.run(run_storage.usage_of(db, OWNER)).bytes == 0


@pytest.mark.parametrize("status", ["COMPLETED", "FAILED", "CANCELLED"])
def test_every_finished_status_expires(db, anvil, status):
    run_of(db, "job-1", status, ended_days_ago=settings.RUN_RETENTION_DAYS + 1)
    sweep()
    assert db.jobs.docs["job-1"]["files"] == "expired"


def test_a_run_inside_its_time_is_left_alone(db, anvil):
    run_of(db, "job-1", ended_days_ago=settings.RUN_RETENTION_DAYS - 1)
    sweep()
    assert anvil.commands == [] and db.jobs.docs["job-1"]["files"] == "present"


@pytest.mark.parametrize(
    "extra",
    [
        {"retention_hold": True},
        {"publish": {"state": "publishing", "snapshot_id": "x", "attempts": 1}},
        {"continuation": {"number": 2}},
    ],
    ids=["held by an administrator", "being published", "continuing"],
)
def test_a_run_that_something_needs_is_never_removed(db, anvil, extra):
    run_of(db, "job-1", ended_days_ago=settings.RUN_RETENTION_DAYS + 26, **extra)
    sweep()
    assert anvil.commands == [] and db.jobs.docs["job-1"]["files"] == "present"


def test_a_running_job_is_never_removed_however_old(db, anvil):
    run_of(db, "job-1", "RUNNING", ended_days_ago=90)
    sweep()
    assert anvil.commands == []


def test_a_failed_publish_gets_its_own_window_from_when_it_failed(db, anvil):
    failed = {"state": "failed", "snapshot_id": "x", "attempts": 1, "finished_at": NOW - timedelta(days=2)}
    run_of(db, "job-1", ended_days_ago=settings.RUN_RETENTION_DAYS + 16, publish=failed)
    sweep()
    assert anvil.commands == []  # two days after its publish failed, the owner may still retry
    db.jobs.docs["job-1"]["publish"]["finished_at"] = NOW - timedelta(days=settings.RUN_RETENTION_DAYS + 6)
    sweep()
    assert db.jobs.docs["job-1"]["files"] == "expired"


def test_a_work_dir_that_is_not_the_runs_own_is_refused_and_the_document_is_not_marked(db, anvil):
    run_of(db, "job-1", ended_days_ago=settings.RUN_RETENTION_DAYS + 16, work_dir=f"{OUTPUT_BASE}/someone-elses")
    sweep()
    assert anvil.commands == []
    doc = db.jobs.docs["job-1"]
    assert doc["files"] == "present" and doc["retention_attempted_at"] is not None


def test_a_failed_removal_is_tried_again_only_after_the_wait(db, anvil):
    run_of(db, "job-1", ended_days_ago=settings.RUN_RETENTION_DAYS + 16)
    anvil.results.append((lambda c: c.startswith("[ -L"), (1, "", "Permission denied")))
    sweep()
    assert db.jobs.docs["job-1"]["files"] == "present"
    assert db.jobs.docs["job-1"]["retention_attempted_at"] is not None
    tried = len(anvil.commands)
    sweep()
    assert len(anvil.commands) == tried  # not yet
    db.jobs.docs["job-1"]["retention_attempted_at"] = NOW - timedelta(seconds=settings.RUN_RETENTION_RETRY_SECONDS + 5)
    anvil.results.clear()
    sweep()
    assert db.jobs.docs["job-1"]["files"] == "expired"
    assert "retention_attempted_at" not in db.jobs.docs["job-1"]


def test_an_anvil_that_cannot_be_reached_ends_the_pass_and_marks_nothing(db, anvil):
    run_of(db, "job-1", ended_days_ago=settings.RUN_RETENTION_DAYS + 16)
    run_of(db, "job-2", ended_days_ago=settings.RUN_RETENTION_DAYS + 16, work_dir=f"{OUTPUT_BASE}/sim-job-2")
    anvil.results.append((lambda c: True, SSHTransportError("no route")))
    sweep()
    assert all(d["files"] == "present" for d in db.jobs.docs.values())
    assert all("retention_attempted_at" not in d for d in db.jobs.docs.values())


def test_one_pass_removes_at_most_a_batch(db, anvil, monkeypatch):
    monkeypatch.setattr(settings, "RUN_RETENTION_BATCH", 2)
    for n in range(4):
        run_of(db, f"job-{n}", ended_days_ago=settings.RUN_RETENTION_DAYS + 16, work_dir=f"{OUTPUT_BASE}/sim-job-{n}")
    sweep()
    assert sorted(d["files"] for d in db.jobs.docs.values()) == ["expired", "expired", "present", "present"]


def test_the_shared_caches_are_never_named_in_a_removal(db, anvil):
    run_of(db, "job-1", ended_days_ago=settings.RUN_RETENTION_DAYS + 16)
    sweep()
    assert all(settings.ANVIL_CACHE_DIR not in c for c in anvil.commands)


def test_an_expired_run_says_so_where_it_is_read(client, db):
    run_of(db, "job-1", ended_days_ago=settings.RUN_RETENTION_DAYS + 16)
    db.jobs.docs["job-1"]["files"] = "expired"
    db.jobs.docs["job-1"]["files_expired_at"] = NOW
    body = client.get("/api/v1/jobs/job-1", headers=HEADERS).json()
    assert body["files"] == "expired" and body["files_expire_at"] is None
    assert body["files_expired_at"] is not None and body["storage_bytes"] is None


def test_only_an_admin_can_hold_a_run(client, db):
    run_of(db, "job-1", ended_days_ago=1)
    assert client.put("/api/v1/jobs/job-1/retention-hold", json={"hold": True}, headers=HEADERS).status_code == 403
    response = client.put("/api/v1/jobs/job-1/retention-hold", json={"hold": True}, headers=ADMIN_HEADERS)
    assert response.status_code == 200, response.text
    assert response.json()["retention_hold"] is True and response.json()["files_expire_at"] is None
    assert db.jobs.docs["job-1"]["retention_hold"] is True
    assert any(e["action"] == "job_retention_hold_set" for e in db.audit_events.docs.values())


# ---- the sweep is part of the background sync ----------------------------------


def test_the_retention_step_is_in_the_background_sync(monkeypatch):
    from app.services import background_sync

    seen = []

    async def noop():
        return None

    async def mark():
        seen.append("expired files")

    for name in ("sync_active_jobs", "backfill_slurm_end", "reconcile_interrupted_submits", "sync_publishes",
                 "reconcile_interrupted_publishes", "clear_orphans", "detect_purged_files"):
        monkeypatch.setattr(slurm, name, noop)
    monkeypatch.setattr(background_sync.test_run, "sync_test_runs", noop)
    monkeypatch.setattr(background_sync.test_run, "reconcile_interrupted_test_runs", noop)
    monkeypatch.setattr(retention, "expire_run_files", mark)
    asyncio.run(background_sync._sync_once())
    assert seen == ["expired files"]


# ---- the job script measures the work directory --------------------------------


def test_the_outcome_snippet_measures_regular_files_once_and_skips_links(tmp_path):
    import subprocess
    import sys

    from app.services import job_script

    work = tmp_path / "work"
    (work / "wbm_output" / "sim-x").mkdir(parents=True)
    (work / "wbm_output" / "sim-x" / "a.nc").write_bytes(b"x" * 100)
    (work / "state").mkdir()
    (work / "state" / "s.dat").write_bytes(b"y" * 40)
    (work / "state" / "hard.dat").hardlink_to(work / "state" / "s.dat")
    (work / "state" / "soft.dat").symlink_to(work / "state" / "s.dat")
    (work / "linkdir").symlink_to(work / "state", target_is_directory=True)
    dest = tmp_path / "submit"
    dest.mkdir()
    env = {
        "OG_SIM_ID": "sim-x", "OG_WORK_DIR": str(work), "OG_SNAPSHOT_ID": "s", "OG_COMMIT": "abc",
        "OG_STARTED": "2026-01-01T00:00:00Z", "OG_PHASE": "run", "SLURM_SUBMIT_DIR": str(dest), "PATH": "/usr/bin:/bin",
    }
    subprocess.run([sys.executable, "-c", job_script.OUTCOME_PY], env=env, capture_output=True)
    record = json.loads((dest / "outcome.json").read_text())
    assert record["work"] == {"bytes": 140, "files": 2}  # a.nc and s.dat (its hard link once)


# ---- the administrator's limit for one user -------------------------------------


def test_an_admin_sets_and_clears_a_users_limit(client, db):
    path = f"/api/v1/users/{OWNER}"
    response = client.patch(path, json={"storage_quota_bytes": 3 * TB, "storage_quota_files": 50_000}, headers=ADMIN_HEADERS)
    assert response.status_code == 200, response.text
    assert response.json()["storage_quota_bytes"] == 3 * TB
    assert db.users.docs[OWNER]["storage_quota_files"] == 50_000
    assert run_storage.quota_of(db.users.docs[OWNER]) == run_storage.Quota(3 * TB, 50_000, True)
    cleared = client.patch(path, json={"storage_quota_bytes": None, "storage_quota_files": None}, headers=ADMIN_HEADERS)
    assert cleared.status_code == 200 and cleared.json()["storage_quota_bytes"] is None
    assert run_storage.quota_of(db.users.docs[OWNER]).custom is False
    (event, *_) = [e for e in db.audit_events.docs.values() if e["action"] == "user_admin_updated"]
    assert event["target_id"] == OWNER


def test_a_limit_below_zero_is_refused_and_a_user_cannot_set_their_own(client, db):
    path = f"/api/v1/users/{OWNER}"
    assert client.patch(path, json={"storage_quota_bytes": -1}, headers=ADMIN_HEADERS).status_code == 422
    assert client.patch(path, json={"storage_quota_bytes": 5 * TB}, headers=HEADERS).status_code == 403


def test_the_users_page_for_an_admin_shows_usage_against_the_limit(client, db):
    run_of(db, "a", size=250 * GB, files=77)
    db.users.docs[OWNER]["storage_quota_bytes"] = 2 * TB
    body = client.get(f"/api/v1/users/{OWNER}", headers=ADMIN_HEADERS).json()
    assert body["storage"] == {
        "used_bytes": 250 * GB, "used_files": 77, "quota_bytes": 2 * TB, "quota_files": 10_000,
        "runs": 1, "exempt": False,
    }
    assert body["storage_quota_bytes"] == 2 * TB and body["storage_quota_files"] is None


# ---- the Review card's answer ---------------------------------------------------


def test_the_checks_say_what_the_run_needs_against_what_is_left(db, monkeypatch):
    run_of(db, "a", size=700 * GB, files=10)
    found = run_storage.estimate(GLOBAL_CELLS, 3650, 52)

    async def make():
        return found

    answer = asyncio.run(run_storage.check_response(db, OWNER, make))
    assert answer.exceeds and not answer.exempt and answer.used_bytes == 700 * GB
    assert answer.estimated_bytes == found.bytes and "300 GB left" in answer.message

    async def broken():
        raise RuntimeError("no network")

    assert asyncio.run(run_storage.check_response(db, OWNER, broken)) is None  # a display never fails the checks


def test_a_job_that_ends_stores_what_it_measured(db, anvil):
    from test_job_sync import OUTCOME, info

    record = json.loads(json.dumps(SUCCESS_OUTCOME))
    record["work"] = {"bytes": 4_000_000, "files": 17}
    db.jobs.docs["job-1"] = make_sent_job("job-1", OWNER, "SUBMITTED")
    anvil.found["12345"] = info("COMPLETED", "succeeded")
    anvil.files[OUTCOME] = json.dumps(record)
    asyncio.run(slurm.sync_active_jobs())
    stored = db.jobs.docs["job-1"]
    assert stored["files"] == "present"
    assert (stored["files_usage"]["bytes"], stored["files_usage"]["files"]) == (4_000_000, 17)
    assert stored["files_usage"]["measured_at"] is not None


def test_a_job_whose_record_has_no_measure_keeps_no_usage_and_counts_its_estimate(db, anvil):
    from test_job_sync import OUTCOME, info

    db.jobs.docs["job-1"] = make_sent_job("job-1", OWNER, "SUBMITTED", storage_estimate={"bytes": 9 * GB, "files": 9})
    anvil.found["12345"] = info("COMPLETED", "succeeded")
    anvil.files[OUTCOME] = json.dumps(SUCCESS_OUTCOME)  # an older record: no `work`
    asyncio.run(slurm.sync_active_jobs())
    stored = db.jobs.docs["job-1"]
    assert "files_usage" not in stored
    assert run_storage.footprint(stored) == (9 * GB, 9)
