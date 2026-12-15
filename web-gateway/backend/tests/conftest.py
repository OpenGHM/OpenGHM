"""Fixtures for route-level tests: the fake Mongo (tests/route_helpers.py)
injected through `get_db`, the slurm service faked so no SSH happens, and a
FastAPI app with only the job and user routers mounted (no lifespan, so
nothing connects to Mongo or Anvil).
"""

from __future__ import annotations

import contextlib
import copy

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
import base64
import re
import shlex
from dataclasses import dataclass, field

from slurmly import SlurmSSHClient, SubmittedJob, get_preset
from slurmly.testing import FakeTransport
from route_helpers import AccountDB, FakeDB

from app.api.v1 import auth as auth_router
from app.api.v1 import jobs as jobs_router
from app.api.v1 import users as users_router
from app.core import audit, authz, pending_sso, security, sessions
from app.core.config import settings
from app.services import job_live, point_sampling, published_answer, retention, run_start, slurm, tree_browse, wbm_code
from app.wbm_init import model_input


@pytest.fixture(autouse=True)
def _account_db(monkeypatch):
    """get_current_user checks the account behind every token in the newest fake
    Mongo, whichever fixture made it (a test with none sees an empty one)."""
    FakeDB.latest = None
    monkeypatch.setattr(security, "get_db", lambda: AccountDB(FakeDB.latest or FakeDB()))
    yield
    FakeDB.latest = None


@pytest.fixture(autouse=True)
def _fresh_account_cache():
    """get_current_user's 10 s account cache is process-wide; a test starts without
    another's answers."""
    security.reset_account_cache()
    yield
    security.reset_account_cache()


@pytest.fixture(autouse=True)
def _fresh_job_live():
    """The SLURM answers and reads job_live shares are process-wide; a test
    starts without another's."""
    job_live.reset()
    yield
    job_live.reset()


@pytest.fixture(autouse=True)
def _no_extent_reads(request, monkeypatch):
    """The model-input files of most fixtures are placeholders (a byte, not a raster), so the extent of a dataset's first
    file (`cross_rules.read_extents`) would read nothing and every check would carry the rule's "could not read" warning.
    Only a module that sets `READS_EXTENTS = True` (test_wbm_network_coverage) gets real reads."""
    if not getattr(request.module, "READS_EXTENTS", False):
        from app.wbm_init import cross_rules

        async def none(source, ctx, catalogue):
            return None

        monkeypatch.setattr(cross_rules, "read_extents", none)
    yield


@pytest.fixture(autouse=True)
def _no_s3_read(monkeypatch):
    """No test reaches Anvil S3: reading a snapshot's init (run_start) fails, which
    the code takes as "could not check" and blocks nothing. A test that wants an
    init replaces `run_start._fetch_init`. The rules it read stay process-wide,
    so each test starts without another's."""

    async def no_network(url: str) -> str:
        raise OSError("no network in tests")

    monkeypatch.setattr(run_start, "_fetch_init", no_network)
    run_start.reset()
    yield
    run_start.reset()


@pytest.fixture(autouse=True)
def _no_s3_listing(monkeypatch):
    """No test lists Anvil S3 either: listing a snapshot's published output
    fails, which a submit takes as "answer unknown" and blocks nothing. A test
    that wants a listing replaces `published_answer._fetch_page`
    (tests/test_published_answer.py)."""

    async def no_network(client, prefix, token):
        raise OSError("no network in tests")

    monkeypatch.setattr(published_answer, "_fetch_page", no_network)
    published_answer.reset()
    yield
    published_answer.reset()


@pytest.fixture(autouse=True)
def _no_model_input_read(monkeypatch):
    """No test reads a model input from Anvil S3 either: the checks before a submit
    (`app.wbm_init.cross_rules`) then report dataset coverage as not checked, which refuses
    nothing. A test that wants files replaces `tree_browse._get` and `_get_head`
    (tests/test_wbm_model_input.py), or the readers of `model_input` itself. What it read stays
    process-wide, so each test starts without another's."""

    async def no_network(*args, **kwargs):
        raise OSError("no network in tests")

    monkeypatch.setattr(tree_browse, "_get", no_network)
    monkeypatch.setattr(tree_browse, "_get_head", no_network)
    model_input.reset()
    tree_browse.reset()
    yield
    model_input.reset()
    tree_browse.reset()


@pytest.fixture(autouse=True)
def _no_code_manifest_read(monkeypatch):
    """No test reads the WBM code manifest from Anvil S3 either: it is then unreadable, every
    snapshot's `codeState` is `unknown` and nothing is refused because of it. A test that
    wants a manifest uses the `serve_manifest` fixture. What was read stays process-wide, so
    each test starts without another's."""

    async def no_network(url: str):
        raise OSError("no network in tests")

    monkeypatch.setattr(wbm_code, "_fetch", no_network)
    monkeypatch.setattr(wbm_code, "_fetch_text", no_network)
    wbm_code.reset()
    yield
    wbm_code.reset()


@pytest.fixture
def serve_manifest(monkeypatch):
    """`serve(manifest)` makes `wbm-code/manifest.json` answer with that JSON value (or raise
    it, when it is an exception); `serve.calls` counts the fetches. Forgets what was read."""

    def serve(answer):
        async def fetch(url: str):
            serve.calls += 1
            if isinstance(answer, Exception):
                raise answer
            return copy.deepcopy(answer)

        monkeypatch.setattr(wbm_code, "_fetch", fetch)
        wbm_code.reset()

    serve.calls = 0
    return serve


@pytest.fixture
def db(monkeypatch) -> FakeDB:
    fake = FakeDB()
    get_fake = lambda: fake  # noqa: E731
    for module in (jobs_router, users_router, audit, authz, slurm, retention, point_sampling):
        monkeypatch.setattr(module, "get_db", get_fake)
    fake.datasets.docs["ds-1"] = {
        "_id": "ds-1",
        "document": {
            "about": {"name": "Dataset one"},
            "uses": {"modelCode": {"name": "wbm", "version": "23.9.0", "treeHash": "0" * 64}},
            "simulation": {
                "spatialCoverage": {
                    "northlimit": 57.1667, "southlimit": 21.75,
                    "eastlimit": -60.5833, "westlimit": -127.8333,
                },
                "temporalCoverage": {"start": "2000-01-01", "end": "2000-12-31"},
                "outputVariables": [{"name": "runoff"}, {"name": "discharge"}],
                "recommendedCompute": {"cores": 16, "walltime": "15:00"},
            },
        },
    }

    # No SSH: stand-ins for the four slurm service calls the job routes make.
    # The submit route does its own bookkeeping, so the fake only answers with
    # what slurmly would (tests/test_job_submit.py swaps it to make it fail).
    async def submit_job(job, snapshot, body, post_processing=False, shape=None, compute=None):
        return SubmittedJob(
            internal_job_id="slurmly-1a2b3c4d",
            slurm_job_id="12345",
            remote_job_dir="/anvil/scratch/x-openghm/openghm/slurmly-1a2b3c4d",
            remote_script_path="/anvil/scratch/x-openghm/openghm/slurmly-1a2b3c4d/run.sh",
            stdout_path="/anvil/scratch/x-openghm/openghm/slurmly-1a2b3c4d/stdout.log",
            stderr_path="/anvil/scratch/x-openghm/openghm/slurmly-1a2b3c4d/stderr.log",
            submitted_at="2026-09-30T00:00:00Z",
        )

    # The publish job (ADR 0031): what it was asked to write and run, and the id
    # SLURM answers. A test that makes it fail replaces `slurm.submit_publish`.
    async def submit_publish(name, body, *, job_id, snapshot_id, metadata_path, metadata_text):
        publish_calls.append(
            {
                "name": name,
                "body": body,
                "job_id": job_id,
                "snapshot_id": snapshot_id,
                "metadata_path": metadata_path,
                "metadata_text": metadata_text,
            }
        )
        return SubmittedJob(
            internal_job_id="slurmly-9f8e7d6c",
            slurm_job_id="67890",
            remote_job_dir="/anvil/scratch/x-openghm/openghm/jobs/slurmly-9f8e7d6c",
            remote_script_path="/anvil/scratch/x-openghm/openghm/jobs/slurmly-9f8e7d6c/run.sh",
            stdout_path="/anvil/scratch/x-openghm/openghm/jobs/slurmly-9f8e7d6c/stdout.log",
            stderr_path="/anvil/scratch/x-openghm/openghm/jobs/slurmly-9f8e7d6c/stderr.log",
            submitted_at="2026-10-07T00:00:00Z",
        )

    publish_calls: list[dict] = []
    fake.publish_calls = publish_calls

    async def update_job_status(job_id: str) -> dict:
        return await fake.jobs.find_one({"_id": job_id})

    async def cancel_job(slurm_job_id: str) -> bool:
        return True

    async def read_log(doc: dict, stream: str, offset, limit) -> dict:
        return {"exists": True, "data": "out", "offset": 0, "next_offset": 3, "size": 3, "eof": True}

    # What a submit that may have reached SLURM does to clean up after itself,
    # recorded rather than run. A test that cares reads or replaces them.
    async def scancel_by_name(sim_id: str) -> bool:
        cleanup_calls.append(("scancel_by_name", sim_id))
        return True

    async def remove_failed_submit_dirs(sim_id: str, keep=()) -> None:
        cleanup_calls.append(("remove_failed_submit_dirs", sim_id))

    cleanup_calls: list[tuple[str, str]] = []
    fake.cleanup_calls = cleanup_calls

    monkeypatch.setattr(slurm, "submit_job", submit_job)
    monkeypatch.setattr(slurm, "submit_publish", submit_publish)
    monkeypatch.setattr(slurm, "update_job_status", update_job_status)
    monkeypatch.setattr(slurm, "cancel_job", cancel_job)
    monkeypatch.setattr(slurm, "read_log", read_log)
    monkeypatch.setattr(slurm, "scancel_by_name", scancel_by_name)
    monkeypatch.setattr(slurm, "remove_failed_submit_dirs", remove_failed_submit_dirs)

    monkeypatch.setattr(settings, "JOB_MAX_ACTIVE_PER_USER", 2)
    monkeypatch.setattr(settings, "ANVIL_OPENGHM_HOME", "/home/x-openghm/apps/openghm/abc1234")
    # A developer's local .env turns the X-Mock-Role bypass on; a test that
    # wants it says so, every other one runs as production.
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(settings, "ALLOW_MOCK_AUTH", False)
    # Off is the default; a test of the choice itself turns it on.
    monkeypatch.setattr(settings, "CLIMATOLOGY_ENABLED", False)
    return fake


@pytest.fixture
def client(db) -> TestClient:
    app = FastAPI()
    app.include_router(jobs_router.router, prefix="/api/v1")
    app.include_router(users_router.router, prefix="/api/v1")
    # Not entered as a context manager: that would run the lifespan.
    return TestClient(app)


# ---- the sign-in routes -------------------------------------------------------

SSO_SECRET = "internal-secret"


@pytest.fixture
def sent_emails() -> list[tuple[str, object]]:
    return []


@pytest.fixture
def auth_client(db, monkeypatch, sent_emails) -> TestClient:
    """The auth and user routers over the fake Mongo, with the internal secret
    `POST /auth/sso-login` wants set and every email recorded in `sent_emails`
    as (address, message) instead of sent."""
    for module in (auth_router, sessions, pending_sso):
        monkeypatch.setattr(module, "get_db", lambda: db)
    monkeypatch.setattr(settings, "INTERNAL_SERVICE_SECRET", SSO_SECRET)

    async def record_email(to, message):
        sent_emails.append((to, message))

    async def recaptcha_ok(token):
        return True

    monkeypatch.setattr(auth_router, "send_email", record_email)
    monkeypatch.setattr(auth_router, "verify_recaptcha", recaptcha_ok)
    app = FastAPI()
    app.include_router(auth_router.router, prefix="/api/v1")
    app.include_router(users_router.router, prefix="/api/v1")
    return TestClient(app)


# ---- a real slurmly client over a fake transport ------------------------------

REMOTE_BASE = "/anvil/scratch/x-openghm/openghm"


class _Raised:
    value: BaseException | None = None


@contextlib.contextmanager
def raises_stream_error(exc_type: type[BaseException], match: str | None = None):
    """`pytest.raises` for an error a streamed response ends with.

    A response is streamed inside an anyio task group. anyio 3 re-raised the one
    error a task group's task raised; anyio 4 wraps it in an ExceptionGroup, and
    `requirements.txt` does not pin anyio. Either way the client sees the same
    thing (the connection ends), so a test names the error and not the wrapper.
    The yielded object's `.value` is the error itself.
    """
    got = _Raised()
    try:
        yield got
    except BaseExceptionGroup as group:
        if len(group.exceptions) != 1:
            raise
        error = group.exceptions[0]
    except exc_type as raised:
        error = raised
    else:
        pytest.fail(f"DID NOT RAISE {exc_type.__name__}")
    assert isinstance(error, exc_type), f"{error!r} is not a {exc_type.__name__}"
    if match is not None:
        assert re.search(match, str(error)), f"{str(error)!r} does not match {match!r}"
    got.value = error


@dataclass
class Anvil:
    """slurmly's real client, its SSH transport replaced by an in-memory one.
    `commands` is every remote command run, in order. `files` is what `cat`
    and `tail` find, by path; `results` overrides the answer to a command
    (first predicate that matches). `found` is what the batched lookup
    returns (`JobInfo` by SLURM id) and `lookups` the ids it was asked for."""

    client: SlurmSSHClient
    transport: FakeTransport
    files: dict[str, str] = field(default_factory=dict)
    results: list = field(default_factory=list)
    found: dict = field(default_factory=dict)
    lookups: list[list[str]] = field(default_factory=list)
    lookup_error: Exception | None = None

    @property
    def commands(self) -> list[str]:
        return [call.command for call in self.transport.runs]

    def answer(self, command: str):
        for matches, result in self.results:
            if matches(command):
                if isinstance(result, Exception):
                    raise result
                return result
        if command.startswith("sacct "):  # a working sacct that knows no such job
            return (0, '{"jobs": [], "errors": []}', "")
        if command.startswith("f=") and "base64" in command:
            return self._read_log(command)
        words = shlex.split(command) if command.startswith(("[ -f", "test -f")) else []
        if words[:2] in (["[", "-f"], ["test", "-f"]):
            path = words[2]
            if path not in self.files:
                return (1, "", "")
            text = self.files[path]
            if "tail" in words:
                lines = text.splitlines()[-int(words[words.index("-n") + 1]):]
                text = "\n".join(lines) + "\n"
            return (0, text, "")
        return (0, "", "")


    def _read_log(self, command: str):
        """`slurm.build_log_read_command`, as the shell would answer it for a
        file in `files` (text or bytes): the size, where the read started, and
        the bytes base64-encoded, from the end when it reads the tail."""
        path = shlex.split(command)[0][len("f="):].rstrip(";")
        if path not in self.files:
            return (3, "", "")
        data = self.files[path]
        data = data.encode() if isinstance(data, str) else data
        size = len(data)
        tail = re.search(r"start=\$\(\(size-(\d+)\)\)", command)
        fixed = re.search(r"start=(\d+);", command)
        start = max(size - int(tail.group(1)), 0) if tail else int(fixed.group(1))
        limit = int(re.search(r"head -c (\d+)", command).group(1))
        chunk = data[start:start + limit]
        return (0, f"{size}\n{start}\n{base64.b64encode(chunk).decode()}\n", "")


@pytest.fixture
def anvil(monkeypatch, db) -> Anvil:
    preset = get_preset("purdue_anvil")
    settings_patch = {
        "ANVIL_SSH_USERNAME": "x-openghm",
        "ANVIL_REMOTE_BASE_DIR": REMOTE_BASE,
        "ANVIL_OUTPUT_BASE": "/anvil/scratch/x-openghm/simulations",
    }
    for key, value in settings_patch.items():
        monkeypatch.setattr(settings, key, value)

    transport = FakeTransport()
    client = SlurmSSHClient(
        transport=transport,
        remote_base_dir=REMOTE_BASE,
        cluster_profile=preset.cluster_profile,
        execution_profiles=slurm.gateway_execution_profiles(),
    )
    fake = Anvil(client=client, transport=transport)
    transport.handler = fake.answer

    async def get_jobs(ids, **_kw):
        fake.lookups.append(list(ids))
        if fake.lookup_error is not None:
            raise fake.lookup_error
        return {i: fake.found[i] for i in ids if i in fake.found}

    async def get_client():
        return client

    monkeypatch.setattr(client, "get_jobs", get_jobs)
    monkeypatch.setattr(slurm, "get_slurm_client", get_client)
    return fake
