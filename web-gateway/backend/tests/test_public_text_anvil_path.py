from app.core.public_text import public_reason
from app.models.job import JobFailure


def test_an_anvil_path_in_a_cause_line_keeps_its_file_name():
    text = "image not found: /anvil/scratch/x-openghm/cache/sif/wbm-v3-lite/3.0.0/wbm-v3-lite-3.0.0.sif"
    assert public_reason(text) == "image not found: wbm-v3-lite-3.0.0.sif"


def test_failure_message_is_cut_but_the_excerpt_is_the_log_as_written():
    path = "/anvil/scratch/x-openghm/cache/a.sif"
    failure = JobFailure(cause="gateway_setup", message=f"image not found: {path}", excerpt=f"FATAL: {path}")
    assert failure.message == "image not found: a.sif"
    assert failure.excerpt == f"FATAL: {path}"
