"""Stored failure text never reaches a user with a server path or a raw connection error."""

from datetime import datetime, timezone

from app.core.public_text import ANVIL_UNREACHABLE_TEXT, public_reason
from app.models.job import JobFailure, JobStatusResponse, SubmitError

LEGACY = (
    "failed to connect to anvil.rcac.purdue.edu: [Errno 2] No such file or directory: "
    "'/root/.ssh/openghm_anvil_ed25519'"
)


def test_a_raw_connection_error_becomes_a_plain_sentence():
    assert public_reason(LEGACY) == ANVIL_UNREACHABLE_TEXT
    assert public_reason("Could not read /home/x/.ssh/id_rsa") == ANVIL_UNREACHABLE_TEXT


def test_ordinary_text_is_left_alone():
    text = "The simulation ran out of memory. Ask for more cores."
    assert public_reason(text) == text
    assert public_reason(None) is None


def test_the_status_response_and_the_stored_verdict_are_sanitized_on_the_way_out():
    status = JobStatusResponse(job_id="j", status="FAILED", status_reason=LEGACY)
    assert status.status_reason == ANVIL_UNREACHABLE_TEXT
    failure = JobFailure(cause="wbm_error", message=LEGACY)
    assert "ssh" not in failure.message
    error = SubmitError(code="anvil_unreachable", message=LEGACY, at=datetime.now(timezone.utc))
    assert "ssh" not in error.message
