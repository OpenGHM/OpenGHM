"""The outcome record a gateway job writes when its body ends (ADR 0026).

Renders the real body, runs it with `bash` against a stub `openghm` whose exit
codes and output are chosen per test, and reads the `outcome.json` and the exit
code it leaves. No Anvil, no SLURM: `SLURM_SUBMIT_DIR` is a temp directory and
`flock` is a stub when the machine has none (macOS does not).

Bash 3.2 (macOS) and 4+ (Anvil) must both run the body, so nothing in it may
need a newer one: this file runs on whichever `bash` is on PATH.
"""

from __future__ import annotations

import json
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from app.services.job_script import render_job_body

SIM_ID = "sim-20260930-0a1b2c"
SNAPSHOT_ID = "fc66a2cdeee9d456f83bc0b0a6f00cd447b0194c124a3bb4008a02990779ec89"

# A stand-in for `openghm`, steered by STUB_* variables. It writes what the
# real `sim run` writes once it has staged: simulation.json (its exit_code is
# null until the container has run), the init WBM reads, WBM's log and the
# `.nc` files.
STUB = r"""#!/bin/bash
W="$STUB_WORK_DIR"
if [ "$1" = "--version" ]; then echo "0.0.0-stub"; exit 0; fi
if [ "$1 $2" = "snapshot fetch" ]; then
  rc="${STUB_FETCH_RC:-0}"
  if [ "$rc" = 1 ]; then printf 'failed:\n  data/runoff.nc: HTTP 500\n' >&2; fi
  if [ "$rc" = 2 ]; then echo "openghm: snapshot id is not valid" >&2; fi
  exit "$rc"
fi
if [ "$1 $2" = "sim fetch-inputs" ]; then exit "${STUB_INPUTS_RC:-0}"; fi
if [ "$1 $2" = "sim run" ]; then
  rc="${STUB_RUN_RC:-0}"
  if [ "${STUB_STAGED:-1}" != 1 ]; then echo "openghm: the config has no output_base" >&2; exit "$rc"; fi
  sim=$(basename "$W")
  mkdir -p "$W/wbm_init" "$W/wbm_output/$sim/daily" "$W/wbm_output/$sim/monthly"
  printf "ID\t\t=> 'wbm_test',\n" > "$W/wbm_init/wbm_test.init"
  printf '{"init": "wbm_test.init", "exit_code": null}' > "$W/simulation.json"
  if [ -n "${STUB_SLEEP:-}" ]; then touch "$W/.running"; sleep "$STUB_SLEEP" & wait $!; fi
  log="$W/wbm_output/$sim/wbm_test.log"
  case "${STUB_LOG:-ok}" in
    ok) printf 'Start\nTime used for the job - 12s\nAll Done!\n' > "$log" ;;
    nodone) printf 'Start\nrunning\n' > "$log" ;;
    # WBM prints "Failed to warp" to its stderr (WBM.pm), not to its log.
    warp) printf 'Start\n' > "$log"; printf '\nFailed to warp /m/precip.nc\n\tErrors = out of memory\n' >&2 ;;
    warp_done) printf 'All Done!\n' > "$log"; printf '\nFailed to warp /m/precip.nc\n' >&2 ;;
    nothing) printf 'Start\nNothing to do\n' > "$log" ;;
    hostile) printf 'say "hi" \\ \xff\xfe {"a": 1}\nAll Done!\n' > "$log" ;;
    none) ;;
  esac
  i=0
  while [ "$i" -lt "${STUB_NC:-2}" ]; do
    printf 'xxxx' > "$W/wbm_output/$sim/daily/wbm_$i.nc"; i=$((i + 1))
  done
  # The toolkit's own record of post-processing, when the init asked for it.
  case "${STUB_PP:-none}" in
    pass) pp=', "post_processing": {"requested": true, "ok": true, "tail": ["All Done!"]}' ;;
    fail) pp=', "post_processing": {"requested": true, "ok": false, "tail": ["Can'"'"'t exec temporal_aggregation.pl"]}' ;;
    garbage) pp=', "post_processing": "not an object"' ;;
    *) pp="" ;;
  esac
  printf '{"init": "wbm_test.init", "exit_code": %s%s}' "$rc" "$pp" > "$W/simulation.json"
  exit "$rc"
fi
echo "stub: unexpected arguments: $*" >&2
exit 99
"""


# A stand-in for SLURM's `scontrol`: records its arguments, and fails when
# STUB_SCONTROL_RC says so. The body calls it to turn requeueing off.
SCONTROL = r"""#!/bin/bash
echo "$*" >> "$STUB_SCONTROL_LOG"
if [ "${STUB_SCONTROL_RC:-0}" != 0 ]; then echo "scontrol: error: Access denied" >&2; fi
exit "${STUB_SCONTROL_RC:-0}"
"""


class Job:
    """One rendered body, its temp tree and how to run it."""

    def __init__(self, root: Path, **render) -> None:
        self.root = root
        self.home = root / "apps/openghm/abc1234"
        (self.home / "bin").mkdir(parents=True)
        (self.home / "venv/bin").mkdir(parents=True)
        (self.home / "bin/openghm").write_text(STUB)
        (self.home / "bin/openghm").chmod(0o755)
        (self.home / "venv/bin/python").symlink_to(sys.executable)
        self.submit_dir = root / "submit"
        self.submit_dir.mkdir()
        # A real flock (Linux) opens the lock file for writing, so its directory
        # must exist, as it does on Anvil; the stub below ignores it (macOS).
        (root / "locks").mkdir()
        self.work_dir = root / "simulations" / SIM_ID
        self.body = render_job_body(
            **{
                **dict(
                    snapshot_id=SNAPSHOT_ID,
                    sim_id=SIM_ID,
                    openghm_home=str(self.home),
                    cache_dir=str(root / "cache"),
                    fetch_lock=str(root / "locks/fetch.lock"),
                    work_dir=str(self.work_dir),
                ),
                **render,
            }
        )
        self.script = root / "run.sh"
        # slurmly puts the shebang and `set -euo pipefail` above the body.
        self.script.write_text("#!/bin/bash\nset -euo pipefail\n" + self.body + "\n")
        self.bin = root / "bin"
        self.bin.mkdir()
        scontrol = self.bin / "scontrol"
        scontrol.write_text(SCONTROL)
        scontrol.chmod(0o755)
        self.scontrol_log = root / "scontrol.log"
        if shutil.which("flock") is None:
            flock = self.bin / "flock"
            flock.write_text('#!/bin/sh\nshift\nexec "$@"\n')  # no lock, same command
            flock.chmod(0o755)

    def env(self, **extra) -> dict:
        env = {
            **os.environ,
            "PATH": f"{self.bin}:{os.environ['PATH']}",
            "SLURM_SUBMIT_DIR": str(self.submit_dir),
            "SLURM_JOB_ID": "4242",
            "STUB_WORK_DIR": str(self.work_dir),
            "STUB_SCONTROL_LOG": str(self.scontrol_log),
        }
        # A first run: the variable is set only in a run SLURM requeued.
        env.pop("SLURM_RESTART_COUNT", None)
        env.update({k: str(v) for k, v in extra.items()})
        return env

    def run(self, **extra) -> subprocess.CompletedProcess:
        return subprocess.run(
            ["bash", str(self.script)],
            env=self.env(**extra),
            capture_output=True,
            text=True,
            timeout=60,
        )

    @property
    def record(self) -> dict:
        return json.loads((self.submit_dir / "outcome.json").read_text())


@pytest.fixture
def job(tmp_path) -> Job:
    return Job(tmp_path)


def test_a_clean_run_exits_0_and_records_a_manifest(job):
    done = job.run()
    assert done.returncode == 0, done.stderr
    assert "outcome: ok" in done.stdout
    r = job.record
    assert r["schema"] == 1
    assert r["ok"] is True
    assert r["sim_id"] == SIM_ID and r["snapshot_id"] == SNAPSHOT_ID
    assert r["toolkit_commit"] == "abc1234"
    assert r["slurm_job_id"] == "4242"
    assert r["host"]
    assert r["started_at"] <= r["ended_at"]
    assert r["phase"] == "check" and r["signal"] is None
    assert r["steps"] == {"fetch": {"exit_code": 0}, "run": {"exit_code": 0}}
    assert r["staged"] is True
    assert r["wbm"]["log"] == f"wbm_output/{SIM_ID}/wbm_test.log"
    assert r["wbm"]["all_done"] is True and r["wbm"]["markers"] == []
    assert r["wbm"]["tail"][-1] == "All Done!"
    out = r["output"]
    assert out["nc_count"] == 2 and out["truncated"] is False
    assert out["file_count"] == 3  # two .nc and the log
    assert out["total_bytes"] == 8 + len(job.work_dir.joinpath(r["wbm"]["log"]).read_bytes())
    paths = {f["path"] for f in out["files"]}
    assert paths == {
        f"wbm_output/{SIM_ID}/wbm_test.log",
        f"wbm_output/{SIM_ID}/daily/wbm_0.nc",
        f"wbm_output/{SIM_ID}/daily/wbm_1.nc",
    }
    assert {f["bytes"] for f in out["files"] if f["path"].endswith(".nc")} == {4}


def test_a_first_run_turns_requeueing_off_for_its_own_job(job):
    done = job.run()
    assert done.returncode == 0, done.stderr
    assert job.scontrol_log.read_text().splitlines() == ["update JobId=4242 Requeue=0"]
    assert job.record["restart_count"] == 0


def test_a_zero_restart_count_is_a_first_run(job):
    done = job.run(SLURM_RESTART_COUNT=0)
    assert done.returncode == 0, done.stderr
    assert job.scontrol_log.read_text().splitlines() == ["update JobId=4242 Requeue=0"]


def test_without_a_slurm_job_id_scontrol_is_not_called(job):
    env = job.env()
    del env["SLURM_JOB_ID"]
    done = subprocess.run(["bash", str(job.script)], env=env, capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    assert not job.scontrol_log.exists()


def test_a_scontrol_that_fails_warns_and_does_not_fail_the_job(job):
    done = job.run(STUB_SCONTROL_RC=1)
    assert done.returncode == 0, done.stderr
    assert "could not turn requeueing off" in done.stderr
    assert job.record["ok"] is True


def test_a_scontrol_that_is_not_there_warns_and_does_not_fail_the_job(job):
    (job.bin / "scontrol").unlink()
    done = job.run()
    assert done.returncode == 0, done.stderr
    assert "could not turn requeueing off" in done.stderr
    assert job.record["ok"] is True


def test_a_requeued_run_fetches_and_runs_nothing_and_says_so(job):
    done = job.run(SLURM_RESTART_COUNT=1)
    assert done.returncode == 75
    assert "requeued" in done.stderr
    assert not job.scontrol_log.exists()
    assert not job.work_dir.exists()
    assert not (job.root / "cache").exists()  # not even the cache directory
    r = job.record
    assert r["restart_count"] == 1
    assert r["ok"] is False
    assert r["steps"] == {}
    assert r["phase"] == "fetch" and r["staged"] is False
    assert "outcome: fail" in done.stdout


def test_a_requeued_run_leaves_the_first_attempts_output_alone(job):
    job.run()
    before = sorted(p.relative_to(job.work_dir) for p in job.work_dir.rglob("*"))
    (job.submit_dir / "outcome.json").unlink()
    done = job.run(SLURM_RESTART_COUNT=2)
    assert done.returncode == 75
    assert sorted(p.relative_to(job.work_dir) for p in job.work_dir.rglob("*")) == before
    assert job.record["restart_count"] == 2


def test_the_verdict_reads_a_requeued_runs_record_as_a_node_failure(job):
    from app.services.job_verdict import classify

    done = job.run(SLURM_RESTART_COUNT=1)
    verdict = classify(
        slurm_state="FAILED",
        cancel_requested=False,
        outcome=job.record,
        stderr_tail=done.stderr,
        missing=False,
    )
    assert verdict.status == "FAILED"
    assert verdict.failure.cause == "node_failure"


def test_the_body_adds_nothing_of_its_own_to_stderr(job):
    # The logs are shown as written: no banner or marker line of ours.
    done = job.run()
    assert done.stderr == ""


def test_the_record_is_written_atomically(job):
    job.run()
    assert sorted(p.name for p in job.submit_dir.iterdir()) == ["outcome.json"]


@pytest.mark.parametrize("rc", [1, 2])
def test_a_failed_fetch_exits_with_its_code_and_never_runs(job, rc):
    done = job.run(STUB_FETCH_RC=rc)
    assert done.returncode == rc
    assert "outcome: fail" in done.stdout
    r = job.record
    assert r["ok"] is False
    assert r["phase"] == "fetch"
    assert r["steps"] == {"fetch": {"exit_code": rc}}
    assert r["staged"] is False
    assert r["output"]["nc_count"] == 0
    assert not job.work_dir.exists()
    # What the gateway shows as the excerpt is still on stderr.
    assert ("failed:" if rc == 1 else "openghm: snapshot id") in done.stderr


def test_a_run_refused_before_staging_is_not_staged(job):
    done = job.run(STUB_RUN_RC=2, STUB_STAGED=0)
    assert done.returncode == 2
    r = job.record
    assert r["phase"] == "run" and r["ok"] is False
    assert r["steps"] == {"fetch": {"exit_code": 0}, "run": {"exit_code": 2}}
    assert r["staged"] is False
    assert r["wbm"] == {"log": None, "all_done": False, "markers": [], "tail": []}


def test_the_same_exit_code_after_staging_is_recorded_as_staged(job):
    done = job.run(STUB_RUN_RC=2, STUB_LOG="nodone", STUB_NC=0)
    assert done.returncode == 2
    r = job.record
    assert r["steps"]["run"] == {"exit_code": 2}
    assert r["staged"] is True
    assert r["wbm"]["tail"] == ["Start", "running"]


def test_a_killed_container_exits_137_and_is_staged(job):
    done = job.run(STUB_RUN_RC=137, STUB_LOG="nodone", STUB_NC=0)
    assert done.returncode == 137
    r = job.record
    assert r["steps"]["run"] == {"exit_code": 137}
    assert r["staged"] is True and r["ok"] is False


def test_exit_0_without_all_done_is_a_failed_check(job):
    done = job.run(STUB_LOG="nodone")
    assert done.returncode == 3
    r = job.record
    assert r["phase"] == "check" and r["ok"] is False
    assert r["steps"]["run"] == {"exit_code": 0}
    assert r["wbm"]["all_done"] is False and r["wbm"]["markers"] == []


def test_exit_0_with_a_failure_marker_in_the_log_is_a_failed_check(job):
    done = job.run(STUB_LOG="nothing")
    assert done.returncode == 3
    r = job.record
    assert r["ok"] is False
    assert r["wbm"]["markers"] == ["Nothing to do"] and r["wbm"]["all_done"] is False


def test_the_markers_are_the_ones_the_verdict_looks_for():
    from app.services.job_script import OUTCOME_PY, WBM_MARKERS

    assert 'MARKERS = ("Failed to warp", "Nothing to do")' in OUTCOME_PY
    assert WBM_MARKERS == ("Failed to warp", "Nothing to do")


@pytest.mark.parametrize("mode, all_done", [("warp", False), ("warp_done", True)])
def test_failed_to_warp_is_on_stderr_where_the_record_does_not_look(job, mode, all_done):
    """WBM prints it to stderr and exits 0. The script only reads WBM's log, so
    its record has no marker (and, with "All Done!" in the log, says ok and exits
    0): the gateway's verdict is what finds the line, in the stderr tail."""
    from app.services.job_verdict import classify

    done = job.run(STUB_LOG=mode)
    assert "Failed to warp" in done.stderr
    r = job.record
    assert r["wbm"]["markers"] == [] and r["wbm"]["all_done"] is all_done
    assert r["ok"] is all_done and done.returncode == (0 if all_done else 3)

    verdict = classify(
        slurm_state="COMPLETED" if all_done else "FAILED",
        cancel_requested=False,
        outcome=r,
        stderr_tail=done.stderr,
        missing=False,
    )
    assert verdict.status == "FAILED"
    assert verdict.failure.cause == "wbm_silent_failure"
    assert "Failed to warp" in verdict.failure.message
    assert "Failed to warp /m/precip.nc" in verdict.failure.excerpt


def test_exit_0_with_no_nc_files_is_a_failed_check(job):
    done = job.run(STUB_NC=0)
    assert done.returncode == 3
    r = job.record
    assert r["ok"] is False
    assert r["wbm"]["all_done"] is True
    assert r["output"]["nc_count"] == 0


def test_the_record_carries_the_post_processing_record_of_the_run(job):
    done = job.run(STUB_PP="pass")
    assert done.returncode == 0, done.stderr
    assert job.record["post_processing"] == {"requested": True, "ok": True, "tail": ["All Done!"]}


def test_a_failed_post_processing_step_is_carried_and_the_verdict_names_it(job):
    done = job.run(STUB_PP="fail", STUB_RUN_RC=1)
    assert done.returncode == 1
    r = job.record
    assert r["ok"] is False and r["staged"] is True
    assert r["post_processing"]["ok"] is False
    from app.services.job_verdict import classify

    verdict = classify(
        slurm_state="FAILED", cancel_requested=False, outcome=r, stderr_tail="", missing=False
    )
    assert verdict.failure.cause == "post_processing_failed"
    assert "temporal_aggregation.pl" in verdict.failure.excerpt


def test_a_failed_post_processing_makes_the_record_not_ok_even_if_the_run_exited_0(job):
    done = job.run(STUB_PP="fail", STUB_RUN_RC=0)
    assert done.returncode == 3, done.stderr  # the steps passed, the check did not
    r = job.record
    assert r["ok"] is False
    assert r["steps"]["run"] == {"exit_code": 0}
    from app.services.job_verdict import classify

    verdict = classify(
        slurm_state="FAILED", cancel_requested=False, outcome=r, stderr_tail="", missing=False
    )
    assert verdict.failure.cause == "post_processing_failed"


def test_a_passing_or_malformed_post_processing_does_not_change_ok(job):
    for mode in ("pass", "garbage"):
        (job.submit_dir / "outcome.json").unlink(missing_ok=True)
        done = job.run(STUB_PP=mode)
        assert done.returncode == 0, done.stderr
        assert job.record["ok"] is True


def test_a_run_without_post_processing_records_null(job):
    job.run()
    assert job.record["post_processing"] is None


def test_a_post_processing_that_is_not_an_object_is_recorded_as_null(job):
    done = job.run(STUB_PP="garbage")
    assert done.returncode == 0, done.stderr
    assert job.record["post_processing"] is None


def test_a_log_line_that_breaks_naive_json_still_makes_a_record(job):
    done = job.run(STUB_LOG="hostile")
    assert done.returncode == 0, done.stderr
    tail = job.record["wbm"]["tail"]
    assert tail[-1] == "All Done!"
    assert tail[0].startswith('say "hi" \\ ')


def test_the_log_is_found_without_the_init_when_it_is_the_only_one(job):
    job.run()
    (job.work_dir / "wbm_init/wbm_test.init").unlink()
    (job.submit_dir / "outcome.json").unlink()
    done = job.run(STUB_LOG="none")  # stage again; the old log stays
    assert done.returncode == 0
    assert job.record["wbm"]["log"] == f"wbm_output/{SIM_ID}/wbm_test.log"


def test_a_long_log_line_is_cut_and_the_tail_is_40_lines(job, tmp_path):
    job.run()
    log = job.work_dir / f"wbm_output/{SIM_ID}/wbm_test.log"
    log.write_text("\n".join(f"line {i} " + "x" * 600 for i in range(100)) + "\nAll Done!\n")
    (job.submit_dir / "outcome.json").unlink()
    done = job.run(STUB_LOG="none", STUB_RUN_RC=0)
    assert done.returncode == 0
    tail = job.record["wbm"]["tail"]
    assert len(tail) == 40 and tail[-1] == "All Done!"
    assert all(len(line) <= 500 for line in tail)


def test_the_manifest_is_capped_and_says_so(job):
    done = job.run(STUB_NC=5003)
    assert done.returncode == 0
    out = job.record["output"]
    assert out["nc_count"] == 5003 and out["file_count"] == 5004
    assert len(out["files"]) == 5000 and out["truncated"] is True


def test_sigterm_mid_run_is_recorded_as_an_interrupted_step(job):
    proc = subprocess.Popen(
        ["bash", str(job.script)],
        env=job.env(STUB_SLEEP=30),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,  # a group of its own, like a SLURM step
    )
    try:
        running = job.work_dir / ".running"
        deadline = time.monotonic() + 30
        while not running.exists():
            assert time.monotonic() < deadline, "the stub never reached its sleep"
            assert proc.poll() is None
            time.sleep(0.05)
        os.killpg(proc.pid, signal.SIGTERM)  # what scancel sends the step
        stdout, stderr = proc.communicate(timeout=30)
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGKILL)
    assert proc.returncode == 143, stderr
    r = job.record
    assert r["signal"] == "TERM"
    assert r["phase"] == "run"
    assert r["steps"] == {"fetch": {"exit_code": 0}, "run": {"exit_code": None}}
    assert r["ok"] is False
    assert r["staged"] is False  # simulation.json has no exit_code yet
    assert "outcome: fail" in stdout


def test_without_slurm_submit_dir_the_record_goes_to_the_working_directory(job, tmp_path):
    env = job.env()
    del env["SLURM_SUBMIT_DIR"]
    cwd = tmp_path / "cwd"
    cwd.mkdir()
    done = subprocess.run(
        ["bash", str(job.script)], env=env, cwd=cwd, capture_output=True, text=True
    )
    assert done.returncode == 0, done.stderr
    assert json.loads((cwd / "outcome.json").read_text())["ok"] is True


def test_a_python_that_cannot_run_still_ends_the_job_non_zero(job):
    (job.home / "venv/bin/python").unlink()
    (job.home / "venv/bin/python").symlink_to("/nonexistent/python")
    done = job.run()
    assert done.returncode == 4
    assert "outcome.json was not written" in done.stderr
    assert not (job.submit_dir / "outcome.json").exists()


def test_a_python_that_cannot_run_keeps_a_failing_steps_code(job):
    (job.home / "venv/bin/python").unlink()
    (job.home / "venv/bin/python").symlink_to("/nonexistent/python")
    assert job.run(STUB_FETCH_RC=1).returncode == 1


def test_a_failure_outside_any_step_still_writes_a_record(tmp_path):
    (tmp_path / "a-file").write_text("")
    job = Job(tmp_path, cache_dir=str(tmp_path / "a-file/cache"))  # `mkdir -p` cannot work
    done = job.run()
    assert done.returncode != 0
    r = job.record
    assert r["ok"] is False and r["steps"] == {} and r["phase"] == "fetch"


@pytest.mark.parametrize(
    "work_dir",
    [
        "relative/" + SIM_ID,
        "/scratch/simulations/sim-other",
        "/scratch/../" + SIM_ID,
        "/scratch/simulations/",
        "/",
        "/scratch/" + SIM_ID + "\nrm -rf ~",
    ],
)
def test_a_work_dir_that_is_not_this_simulations_is_refused(work_dir):
    from app.services.job_script import SubmitInputError

    with pytest.raises(SubmitInputError):
        render_job_body(
            snapshot_id=SNAPSHOT_ID,
            sim_id=SIM_ID,
            openghm_home="/home/x/apps/openghm/abc1234",
            cache_dir="/cache",
            fetch_lock="/locks/fetch.lock",
            work_dir=work_dir,
        )
