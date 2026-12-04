"""Two edits of an init that need `unset` in the changes file (mission: init editing):

* `Routing => 'LRR'` is WBM's plain-string form of `Routing => { method => 'LRR' }`. Its keys are editable; a
  change to one writes `unset Routing`, `set Routing.method` (the string) and the key, which the toolkit applies
  to a valid block (it refuses to set a key inside a string).
* a field given `''` in `custom_params` removes its key (`UNSET`, the changes file's `unset`).

The changes file is read and applied by the toolkit itself (`openghm.wbm_init`) and the preview of the same
changes is compared with it.
"""

from __future__ import annotations

import json
from pathlib import Path

from openghm import wbm_init as toolkit

from app.models.job import JobParameters
from app.services import job_script
from app.wbm_init import compose, cross_rules, preview, reader, tree, validate
from app.wbm_init.changes import UNSET

FIXTURES = Path(__file__).parent / "fixtures"
WYOMING_TEXT = (FIXTURES / "wbm_init" / "Wyoming_tracking.init").read_text()
WYOMING = reader.read(WYOMING_TEXT)
W = tree.resolve("22.1.1")

SMALL = "{\n  ID => 'x',\n  Routing => 'LRR',\n  MT_Precip => { Primary => '/a', Extra => 1 },\n  Foo => 'bar',\n}\n"


def file_for(changes):
    return job_script.render_changes_file(changes, "22.1.1")


def built(text, changes):
    return toolkit.apply_changes(text, toolkit.load_changes(json.loads(file_for(changes))))


def test_routing_keys_are_editable_while_the_init_has_the_string_form():
    rendered = {n.path: n for n in W.fields.values() if n.path.startswith("Routing.")}
    assert rendered
    for path in rendered:
        assert tree.editable_now(W, rendered[path], WYOMING), path
    assert not tree.block_is_file("Routing.velocity", WYOMING)
    # a real block file still locks its keys
    assert tree.block_is_file("Reservoirs.search_dist", WYOMING)


def test_the_changes_file_unsets_routing_and_sets_the_method_before_the_key():
    typed = validate.typed_changes({"Routing.velocity": "2"}, W, WYOMING)
    assert json.loads(file_for(typed)) == {
        "code_version": "22.1.1",
        "set": {"Routing.method": "LRR", "Routing.velocity": 2.0},
        "unset": ["Routing"],
    }


def test_the_toolkit_applies_them_to_a_valid_block_and_the_preview_agrees():
    changes = {"Routing": UNSET, "Routing.method": "LRR", "Routing.velocity": 0.5}
    result = built(SMALL, changes)
    assert reader.read(result)["Routing"] == {"method": "LRR", "velocity": "0.5"}
    assert reader.read(result)["Foo"] == "bar"
    assert reader.read(preview.render(SMALL, changes).text()) == reader.read(result)
    # and on the real init
    typed = validate.typed_changes({"Routing.velocity": "2", "Routing.beta": "0.3"}, W, WYOMING)
    result = built(WYOMING_TEXT, typed)
    assert reader.read(result)["Routing"] == {"method": "LRR", "velocity": "2.0", "beta": "0.3"}
    assert reader.read(preview.render(WYOMING_TEXT, typed).text()) == reader.read(result)


def test_a_field_given_empty_is_an_unset_path_and_the_toolkit_removes_it():
    typed = validate.typed_changes({"Comment": ""}, W, WYOMING)
    assert typed == {"Comment": UNSET}
    assert json.loads(file_for(typed)) == {"code_version": "22.1.1", "set": {}, "unset": ["Comment"]}
    assert "Comment" not in reader.read(built(WYOMING_TEXT, typed))
    assert reader.read(preview.render(WYOMING_TEXT, typed).text()) == reader.read(built(WYOMING_TEXT, typed))


def test_unset_inside_a_block_on_one_line_and_on_its_own_line_are_previewed_like_the_toolkit():
    for text in (SMALL, "{ ID => 'x', MT_Precip => { Primary => '/a', Extra => 1 }, Foo => 'bar' }\n"):
        changes = {"MT_Precip.Extra": UNSET, "Foo": UNSET, "Added": "1"}
        result = built(text, changes)
        assert reader.read(result)["MT_Precip"] == {"Primary": "/a"}
        assert reader.read(preview.render(text, changes).text()) == reader.read(result)
    shown = preview.render(SMALL, {"Foo": UNSET})
    assert [(x.kind, x.text) for x in shown.lines if x.kind != "same"] == [("del", "  Foo => 'bar',")]
    assert shown.changed == 1


def test_the_runs_values_read_both_forms_of_routing():
    changes = validate.typed_changes({"Routing.velocity": "2", "Comment": ""}, W, WYOMING)
    values = cross_rules.apply_changes(WYOMING, changes)
    assert values["Routing"] == {"method": "LRR", "velocity": "2"}
    assert "Comment" not in values
    assert WYOMING["Routing"] == "LRR"  # the snapshot's own values are not touched


def test_a_changes_file_with_an_empty_base_has_nothing_to_unset():
    import pytest

    with pytest.raises(job_script.SubmitInputError):
        job_script.render_changes_file({"a": UNSET}, "22.1.1", base="empty")


def test_a_code_basis_draft_does_not_set_a_field_given_empty_and_does_not_refuse_it():
    parameters = JobParameters(
        temporal_range_start="", temporal_range_end="", variables=[],
        custom_params={"Comment": "", "wbmParam.alpha": "3"},
    )
    composed = compose.compose(parameters, "22.1.1")
    assert composed.refused == {}
    assert "Comment" not in composed.values
    assert composed.values["wbmParam"] == {"alpha": "3"}
    assert all(v is not UNSET for v in composed.changes.values())
