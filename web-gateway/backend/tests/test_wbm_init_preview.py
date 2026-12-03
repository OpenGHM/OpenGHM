"""The display renderer of a draft's init (app/wbm_init/preview.py): the lines, their numbers, the flags,
and that the text it shows reads the same as the file the toolkit's editor (`openghm.wbm_init`, a dev
dependency like in tests/test_wbm_compose.py) writes from the same changes.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from openghm import wbm_init as toolkit

from app.models.job import JobParameters
from app.wbm_init import compose, preview, reader

FIXTURES = Path(__file__).parent / "fixtures"
INITS = [
    FIXTURES / "wbm_init" / "Wyoming_tracking.init",
    FIXTURES / "wbm_init" / "v3_Wyoming_tracking.init",
    FIXTURES / "wbm_init" / "v3_Wyoming_tracking_Post.init",
    FIXTURES / "post_processing" / "fc66a2cd_wbm_test.init",
    FIXTURES / "post_processing" / "v1_Global_tracking.init",
    FIXTURES / "post_processing" / "v1_test.init",
]
CHANGE_SETS = {
    "period": {"MT_Code_Name.Run_Start": "2001-01-01", "MT_Code_Name.Run_End": "2003-12-31"},
    "output vars": {"Output_vars": "runoff discharge"},
    "a nested number": {"wbmParam.alpha": 5},
    "a small number": {"wbmParam.RhRt2": 0.0167, "wbmParam.newRate": 2.5},
    "a new nested block key": {"Brand.New.key": 3, "wbmParam.newKey": "it's a\\b"},
    "post-processing on": {"PostProcessing.Run": 1},
    "an empty string": {"Comment": ""},
}


def agree(text: str, changes: dict) -> preview.Preview:
    """The preview of `changes` on `text` reads as the toolkit's edit of it does."""
    shown = preview.render(text, changes)
    built = toolkit.apply_changes(text, toolkit.Changes(code_version="22.1.1", set=dict(changes)))
    assert reader.read(shown.text()) == reader.read(built)
    return shown


@pytest.mark.parametrize("path", INITS, ids=lambda p: p.name)
@pytest.mark.parametrize("name", CHANGE_SETS)
def test_the_text_reads_as_the_toolkits_edit_does(path, name):
    agree(path.read_text(), CHANGE_SETS[name])


@pytest.mark.parametrize("path", INITS, ids=lambda p: p.name)
def test_every_change_set_at_once_and_a_module_switched_off(path):
    text = path.read_text()
    blocks = [k for k, v in reader.read(text).items() if isinstance(v, dict) and k not in ("MT_Code_Name", "wbmParam")]
    off = {blocks[0]: ""} if blocks else {}
    everything = {k: v for s in CHANGE_SETS.values() for k, v in s.items()}
    agree(text, {**everything, **off})
    agree(text, off)


@pytest.mark.parametrize("path", INITS, ids=lambda p: p.name)
def test_a_key_path_through_an_empty_value_builds_the_block(path):
    text = path.read_text()
    empty = [k for k, v in reader.read(text).items() if v == ""]
    for key in empty[:2]:
        agree(text, {f"{key}.Run": 1, f"{key}.Name": "x"})


def test_without_changes_every_line_is_the_original_and_numbered():
    text = INITS[0].read_text()
    shown = preview.render(text, {})
    assert shown.changed == 0
    assert all(x.kind == "same" for x in shown.lines)
    assert [x.no for x in shown.lines] == list(range(1, len(shown.lines) + 1))


def test_a_replaced_value_is_a_del_with_its_number_then_an_add_and_the_rest_keeps_its_numbers():
    text = "{\n  a => 1,\n  b => 'x', # kept\n  c => 3,\n}\n"
    shown = preview.render(text, {"b": "y'z"})
    assert [(x.no, x.kind, x.text) for x in shown.lines] == [
        (1, "same", "{"),
        (2, "same", "  a => 1,"),
        (3, "del", "  b => 'x', # kept"),
        (None, "add", "  b => 'y\\'z', # kept"),
        (4, "same", "  c => 3,"),
        (5, "same", "}"),
    ]
    assert shown.changed == 1


def test_a_new_key_is_an_add_only_after_the_last_entry_and_a_missing_comma_is_added():
    shown = preview.render("{\n  a => 1,\n  b => 2\n}\n", {"c": 0.0167, "d.e": 4})
    assert [(x.no, x.kind, x.text) for x in shown.lines] == [
        (1, "same", "{"),
        (2, "same", "  a => 1,"),
        (3, "del", "  b => 2"),
        (None, "add", "  b => 2,"),
        (None, "add", "  c => 0.0167,"),
        (None, "add", "  d => {"),
        (None, "add", "    e => 4,"),
        (None, "add", "  },"),
        (4, "same", "}"),
    ]
    assert shown.changed == 2


def test_a_block_on_one_line_an_empty_block_and_a_block_value_replaced():
    for text, changes in [
        ("{ a => 1, b => { c => 2 } }\n", {"b.d": 3}),
        ("{ a => 1, b => {} }\n", {"b.d": 3}),
        ("{\n  a => 1,\n  b => {\n    c => 2,\n  },\n  e => 5,\n}\n", {"b": "", "e": 6}),
    ]:
        agree(text, changes)
    shown = preview.render("{\n  b => {\n    c => 2,\n  },\n  e => 5,\n}\n", {"b": ""})
    assert [(x.no, x.kind) for x in shown.lines] == [(1, "same"), (2, "del"), (3, "del"), (4, "del"), (None, "add"), (5, "same"), (6, "same")]
    assert shown.lines[4].text == "  b => '',"


def test_the_lines_the_run_staging_writes_are_flagged_and_the_others_are_not():
    text = INITS[0].read_text()
    shown = preview.render(text, {"MT_Code_Name.Run_Start": "2001-01-01", "MT_Code_Name.Output_dir": "/x/"})
    flagged = [x.text for x in shown.lines if x.gateway]
    assert any("Output_dir" in t for t in flagged) and any("spool_dir" in t for t in flagged)
    assert any("Forks" in t for t in flagged)
    assert not any("Run_Start" in x.text for x in shown.lines if x.gateway)
    assert [x.kind for x in shown.lines if "Output_dir" in x.text and x.gateway] == ["del", "add"]
    assert not any(x.gateway for x in preview.render("{ a => 1 }\n", {"a": 2}).lines)


def test_a_new_key_that_the_gateway_writes_is_flagged():
    shown = preview.render_empty({"ID": "x", "Output_vars": "r"})
    assert [(x.text, x.gateway) for x in shown.lines if "ID" in x.text] == [("  ID => 'x',", True)]


def test_the_empty_base_is_every_line_an_add_and_none_is_numbered():
    shown = preview.render_empty({"ID": "draft", "MT_Code_Name.Run_Start": "2001-01-01", "wbmParam.newRate": 2.5})
    assert all(x.kind == "add" and x.no is None for x in shown.lines)
    assert shown.changed == 3
    assert shown.text().startswith("{\n  ID => 'draft',\n  MT_Code_Name => {")
    assert preview.render_empty({}).changed == 0


@pytest.mark.parametrize("version", ["22.1.1", "23.9.0", "26.10.0"])
def test_a_composed_code_draft_reads_as_the_toolkits_empty_base_build_and_as_compose_says(version):
    composed = compose.compose(
        JobParameters(temporal_range_start="2001-01-01", temporal_range_end="2002-12-31", variables=["runoff", "discharge"]),
        version,
    )
    shown = preview.render_empty(composed.changes)
    built = toolkit.apply_changes(
        toolkit.EMPTY_INIT, toolkit.Changes(code_version=version, set=dict(composed.changes), base=toolkit.BASE_EMPTY)
    )
    assert reader.read(shown.text()) == reader.read(built) == composed.values


def test_what_cannot_be_shown_is_a_preview_error():
    with pytest.raises(preview.PreviewError):
        preview.render("{ a => 'x' }\n", {"a.b": 1})
    with pytest.raises(preview.PreviewError):
        preview.render("{ a => 1 }\n", {"a": True})
    with pytest.raises(preview.PreviewError):
        preview.render("{ a => 1 }\n", {"1a": 1})
    with pytest.raises(reader.InitSyntaxError):
        preview.render("not an init", {"a": 1})
