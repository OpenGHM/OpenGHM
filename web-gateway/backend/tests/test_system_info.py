"""What GET /admin/system reports about the runtime settings."""

from __future__ import annotations

import asyncio

import asyncssh
import pytest
from slurmly.exceptions import RemoteCommandError, SSHTransportError
from slurmly.testing.fake_transport import FakeTransport

from app.core.config import settings
from app.services import slurm, system_info
from app.services.anvil_transport import RecordingTransport


def test_the_sweep_is_reported_with_both_its_intervals(monkeypatch):
    monkeypatch.setattr(settings, "JOB_BACKGROUND_SYNC_ACTIVE_INTERVAL", 10)
    monkeypatch.setattr(settings, "JOB_BACKGROUND_SYNC_INTERVAL", 60)
    summary = system_info._settings_summary()
    assert summary.job_status_sweep == "every 10 s while a job is active, every 60 s otherwise"


def test_the_shared_answer_window_is_reported(monkeypatch):
    monkeypatch.setattr(settings, "JOB_LIVE_TTL_SECONDS", 5)
    assert system_info._settings_summary().job_live_ttl_seconds == 5


def test_the_intervals_follow_the_settings(monkeypatch):
    monkeypatch.setattr(settings, "JOB_BACKGROUND_SYNC_ACTIVE_INTERVAL", 3)
    monkeypatch.setattr(settings, "JOB_BACKGROUND_SYNC_INTERVAL", 120)
    assert "every 3 s while" in system_info._settings_summary().job_status_sweep
    assert "every 120 s otherwise" in system_info._settings_summary().job_status_sweep


# --- SLURM: what the last use of the connection said ---------------------------


@pytest.fixture
def anvil_ssh(monkeypatch):
    """The shared transport over a fake one, whose `run` raises what `fail` says."""
    monkeypatch.setattr(settings, "ANVIL_SSH_USERNAME", "x-test")
    monkeypatch.setattr(settings, "ANVIL_SSH_KEY_CONTENT", "key")
    transport = RecordingTransport(FakeTransport())
    monkeypatch.setattr(slurm, "_transport", transport)

    def use(error: Exception | None = None, cause: Exception | None = None):
        def handler(_command):
            if error is not None:
                raise error from cause
            return (0, "", "")

        transport._inner.handler = handler
        try:
            asyncio.run(transport.run("true"))
        except Exception as exc:
            assert exc is error
        return asyncio.run(system_info._check_slurm())

    return use


def test_a_refused_login_is_an_error_not_ok(anvil_ssh):
    refused = SSHTransportError("failed to connect to anvil.example: Permission denied for user x-test")
    health = anvil_ssh(refused, asyncssh.PermissionDenied("Permission denied"))
    assert health.status == "error"
    assert health.detail.startswith("Could not connect to Anvil at the last try, ")
    # The exception's own words stay in the log.
    assert "denied" not in health.detail and "x-test" not in health.detail


def test_an_answer_is_ok_and_clears_an_earlier_failure(anvil_ssh):
    assert anvil_ssh(SSHTransportError("failed to connect to anvil.example: timed out")).status == "error"
    health = anvil_ssh()
    assert health.status == "ok" and health.detail.startswith("Anvil last answered ")


def test_a_dropped_connection_is_an_error(anvil_ssh):
    assert anvil_ssh().status == "ok"
    lost = SSHTransportError("failed to run command: Connection lost")
    assert anvil_ssh(lost, asyncssh.ConnectionLost("Connection lost")).status == "error"


def test_a_command_or_file_that_fails_on_anvil_still_means_it_answered(anvil_ssh):
    assert anvil_ssh(RemoteCommandError("false", 1)).status == "ok"
    missing = SSHTransportError("sftp read of /x failed: No such file")
    assert anvil_ssh(missing, asyncssh.SFTPNoSuchFile("No such file")).status == "ok"


def test_a_command_that_ran_out_of_time_does_not_change_the_answer(anvil_ssh):
    slow = SSHTransportError("failed to run command: timed out")
    assert anvil_ssh(slow, TimeoutError()).status == "degraded"
    assert anvil_ssh().status == "ok"
    assert anvil_ssh(slow, TimeoutError()).status == "ok"


def test_before_any_use_it_says_so(monkeypatch):
    monkeypatch.setattr(settings, "ANVIL_SSH_USERNAME", "x-test")
    monkeypatch.setattr(settings, "ANVIL_SSH_KEY_CONTENT", "key")
    monkeypatch.setattr(slurm, "_transport", None)
    health = asyncio.run(system_info._check_slurm())
    assert health.status == "degraded"
    assert health.detail == "Anvil has not been contacted since the gateway started."


def test_without_credentials_it_is_unconfigured(monkeypatch):
    monkeypatch.setattr(settings, "ANVIL_SSH_USERNAME", "")
    assert asyncio.run(system_info._check_slurm()).status == "unconfigured"


def test_the_shared_client_uses_the_recording_transport(monkeypatch):
    monkeypatch.setattr(settings, "ANVIL_SSH_USERNAME", "x-test")
    monkeypatch.setattr(settings, "ANVIL_SSH_KEY_CONTENT", "key")
    monkeypatch.setattr(settings, "ANVIL_SSH_KEY_PATH", "")
    monkeypatch.setattr(slurm, "_client", None)
    monkeypatch.setattr(slurm, "_transport", None)

    async def scenario():
        await slurm.get_slurm_client()
        assert isinstance(slurm._transport, RecordingTransport)
        assert slurm.last_contact() is None
        await slurm.close_slurm_client()
        assert slurm._client is None and slurm._transport is None

    asyncio.run(scenario())
