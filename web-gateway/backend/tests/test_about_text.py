"""The text of an `about` (a draft's save and a publish) holds no control character, and a publish's license
is a bare identifier. Found in browser test round 4: a name with a NUL or a newline and a license of "" or a
URL passed `validate_about`, and a published snapshot is immutable."""
import pytest

from app.models.job import PartialAbout
from app.services import publish

BASE = {
    "name": "n",
    "description": "d\nsecond line\twith a tab",
    "creator": [{"name": "A", "email": "a@example.org", "orcid": "0000-0002-1825-0097"}],
    "license": "CC-BY-4.0",
    "keywords": ["k"],
    "tags": ["test"],
}


@pytest.mark.parametrize(
    "change, field",
    [
        ({"name": "a\x00b"}, "about.name"),
        ({"name": "a\nb"}, "about.name"),
        ({"description": "x\x07y"}, "about.description"),
        ({"description": "x\x1b[31m"}, "about.description"),
        ({"keywords": ["ok", "a\x1b[31m"]}, "about.keywords.1"),
        ({"creator": [{"name": "A\x00"}]}, "about.creator.0.name"),
        ({"creator": [{"name": "A", "orcid": "0000-0002-1825-009\x00"}]}, "about.creator.0.orcid"),
        ({"license": "MIT\x00"}, "about.license"),
        ({"license": ""}, "about.license"),
        ({"license": "MIT License"}, "about.license"),
        ({"license": "https://opensource.org/license/mit"}, "about.license"),
    ],
)
def test_a_publish_refuses_control_characters_and_a_license_that_is_not_an_identifier(change, field):
    with pytest.raises(publish.ComposeError) as exc:
        publish.validate_about({**BASE, **change})
    assert exc.value.errors[0]["field"].startswith(field)


def test_a_description_may_hold_newlines_and_tabs():
    assert publish.validate_about(BASE)["description"] == BASE["description"]


@pytest.mark.parametrize(
    "about",
    [{"name": "a\nb"}, {"keywords": ["a\x00"]}, {"description": "x\x07"}, {"creator": [{"name": "A\x1b"}]}],
)
def test_a_drafts_about_refuses_control_characters_too(about):
    from pydantic import ValidationError

    from app.models.job import SimulationUpdateRequest

    with pytest.raises(ValidationError):
        SimulationUpdateRequest(about=about)
    assert PartialAbout  # the model the request's `about` is built from


def test_a_publish_refuses_a_repeated_tag():
    with pytest.raises(publish.ComposeError) as exc:
        publish.validate_about({**BASE, "tags": ["test", "tutorial", "test"]})
    assert exc.value.errors[0]["field"] == "about.tags"


def test_a_drafts_about_refuses_a_repeated_tag_and_keeps_distinct_ones():
    from pydantic import ValidationError

    from app.models.job import SimulationUpdateRequest

    with pytest.raises(ValidationError):
        SimulationUpdateRequest(about={"tags": ["test", "test"]})
    assert SimulationUpdateRequest(about={"tags": ["test", "tutorial"]}).about is not None
