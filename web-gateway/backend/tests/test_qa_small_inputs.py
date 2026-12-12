"""Small input refusals found by the dev fuzz pass (2026-12-12)."""

import pytest
from pydantic import ValidationError

from app.models.job import CodeDeriveRequest
from app.models.user import UserUpdateRequest


@pytest.mark.parametrize("version", ["   ", "\t\r\n", "26.10.0 ", "../x", ""])
def test_a_blank_or_odd_code_version_is_refused_before_anything_is_read(version):
    with pytest.raises(ValidationError):
        CodeDeriveRequest(version=version)


def test_a_real_code_version_is_accepted():
    assert CodeDeriveRequest(version="22.1.1-r1").version == "22.1.1-r1"
    assert CodeDeriveRequest(version="26.10.0").name == "wbm"


@pytest.mark.parametrize("text", ["a\u0000b", "a\u0007", "x\u009fy", "line\nbreak"])
def test_profile_text_with_control_characters_is_refused(text):
    with pytest.raises(ValidationError):
        UserUpdateRequest(name=text)
    with pytest.raises(ValidationError):
        UserUpdateRequest(name="Ok", organization=text)


def test_ordinary_profile_text_still_passes():
    body = UserUpdateRequest(name="  Kim 김 ‮ ", organization="RCAC")
    assert body.name == "Kim 김 ‮"
