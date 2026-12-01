"""A module that the snapshot has on and whose own key holds a dataset (`openWaterEvap`, `Impervious`) can be given
another dataset, keeping it on (docs/architecture/model-parameters.md, section 4). The key is the only thing of the
module that changes: its other settings keep the tree's `editable`, a module that holds a block (`Reservoirs`) is
only switched off, and the checks across fields run on the result like on any other change.

The snapshots are the published ones the toolkit's fixtures hold (v2 on 23.9.0 with `openWaterEvap` on; Wyoming on
22.1.1 with `Reservoirs` on); the second dataset is a candidate built here, since the recorded Climate input holds one
evaporation dataset only.
"""

from __future__ import annotations

import dataclasses
import json

import pytest

from openghm import wbm_init as toolkit

from app.services import job_script, model_parameters
from app.wbm_init import cross_rules as cr
from app.wbm_init import reader, tree, validate
from app.wbm_init.choices import Candidate, Choices

from test_wbm_cross_rules import SNAPSHOTS, defaults, snapshot_of

EVAPORATION = "/wbm/data/climate/evwater/merra2_evwater_dc.init"
ALTERNATIVE = "/wbm/data/climate/evwater/other_evwater_d.init"
IMPERVIOUS_A = "/wbm/data_init/landcover/impervious_a.init"
IMPERVIOUS_B = "/wbm/data_init/landcover/impervious_b.init"
OWN = "/wbm/data/evap/freeWaterEvap/merra_evwater_d.init"  # what a published snapshot holds that the repository does not


def candidate(path: str, unit: str, subcategory: str, category: str, linked: bool, input_id: str) -> Candidate:
    name = path.rsplit("/", 1)[-1].removesuffix(".init")
    return Candidate(
        path, name, name, "daily", unit, subcategory=subcategory, category=category, linked=linked,
        input_id=input_id, input_name=f"Input {input_id}", input_category=category,
    )


#: the linked evaporation dataset, one of another input of the catalogue, and two impervious-cover datasets
CHOICES = Choices(
    (candidate(EVAPORATION, "mm/day", "", "Climate", True, "linked"),),
    (
        candidate(ALTERNATIVE, "mm/day", "", "Climate", False, "other"),
        candidate(IMPERVIOUS_A, "fraction", "Impervious surfaces", "Land cover", False, "cover"),
        candidate(IMPERVIOUS_B, "fraction", "Impervious surfaces", "Land cover", False, "cover"),
        candidate("/wbm/data/climate/wind_d.init", "m/s", "Wind speed", "Climate", False, "other"),
    ),
    (),
)


def v2(**init) -> tuple[str, dict, model_parameters.Loaded]:
    snapshot_id, doc, loaded = snapshot_of("v2")
    values = {**loaded.values, **init}
    return snapshot_id, doc, dataclasses.replace(loaded, values=values, choices=CHOICES, choices_read=True)


def check(loaded, custom, variables=()):
    return validate.validate(custom, loaded.resolved, loaded.values, variables, loaded.choices)


def module(loaded, path):
    nodes = {}

    def walk(items):
        for n in items:
            if n.get("path"):
                nodes[n["path"]] = n
            walk(n.get("children", []))

    walk(tree.render(loaded.resolved, loaded.values, loaded.choices))
    return nodes[path]


# ---- what the wizard is served --------------------------------------------------------------------------------


def test_a_module_that_is_on_is_served_with_the_dataset_it_reads_and_the_datasets_it_can_read_instead():
    _, _, loaded = v2()
    node = module(loaded, "openWaterEvap")
    assert node["state"] == "on" and node["switch_off"] is True
    assert node["current"] == EVAPORATION
    assert [(c["value"], c["current"], c["linked"]) for c in node["candidates"]] == [
        (EVAPORATION, True, True),
        (ALTERNATIVE, False, False),
    ]


def test_a_module_that_is_off_has_no_current_dataset():
    _, _, loaded = v2()
    node = module(loaded, "Impervious")
    assert node["state"] == "off" and node["current"] is None


def test_the_snapshots_own_dataset_is_served_though_the_repository_does_not_offer_it():
    _, _, loaded = v2(openWaterEvap=OWN)
    node = module(loaded, "openWaterEvap")
    assert node["current"] == OWN
    assert OWN not in [c["value"] for c in node["candidates"]]
    assert not any(c["current"] for c in node["candidates"])


def test_an_impervious_module_that_is_on_is_served_with_the_datasets_of_its_mark_and_a_constant_current():
    _, _, loaded = v2(Impervious=IMPERVIOUS_A)
    node = module(loaded, "Impervious")
    assert node["current"] == IMPERVIOUS_A and node["edit_as"] == "number"
    assert [(c["value"], c["current"]) for c in node["candidates"]] == [(IMPERVIOUS_A, True), (IMPERVIOUS_B, False)]
    _, _, constant = v2(Impervious="0.25")
    assert module(constant, "Impervious")["current"] == "0.25"


def test_a_module_that_holds_a_block_is_served_no_candidates_while_it_is_on():
    _, _, wyoming = snapshot_of("wyoming")
    wyoming = dataclasses.replace(wyoming, choices=CHOICES, choices_read=True)
    node = module(wyoming, "Reservoirs")
    assert node["state"] == "on" and node["current"] is None and node["candidates"] is None


# ---- saving a choice --------------------------------------------------------------------------------------------


def test_another_dataset_is_accepted_for_the_module_that_is_on_and_the_switch_off_still_is():
    _, _, loaded = v2()
    assert check(loaded, {"openWaterEvap": ALTERNATIVE}) == {}
    assert check(loaded, {"openWaterEvap": ""}) == {}
    _, _, impervious = v2(Impervious=IMPERVIOUS_A)
    assert check(impervious, {"Impervious": IMPERVIOUS_B}) == {}
    assert check(impervious, {"Impervious": "0.25"}) == {}
    assert check(impervious, {"Impervious": ""}) == {}


@pytest.mark.parametrize(
    "path, value, says",
    [
        ("openWaterEvap", "/wbm/data/climate/nowhere.init", "not a dataset this field is offered"),
        ("openWaterEvap", "/wbm/data/climate/wind_d.init", "not a dataset this field is offered"),  # a unit that does not fit
        ("openWaterEvap", "3", "not a dataset this field is offered"),  # no constant: it reads a Magic-Table ID and aborts
    ],
)
def test_a_dataset_the_module_is_not_offered_is_refused(path, value, says):
    _, _, loaded = v2()
    assert says in check(loaded, {path: value})[path]


def test_a_constant_of_zero_is_refused_because_it_means_off():
    _, _, loaded = v2(Impervious=IMPERVIOUS_A)
    assert "switches this module off" in check(loaded, {"Impervious": "0"})["Impervious"]


def test_a_module_that_holds_a_block_still_only_switches_off():
    _, _, wyoming = snapshot_of("wyoming")
    wyoming = dataclasses.replace(wyoming, choices=CHOICES, choices_read=True)
    message = check(wyoming, {"Reservoirs": "/wbm/data_init/dams/other.init"})["Reservoirs"]
    assert message == "A module can only be switched off here: leave the value empty."
    assert check(wyoming, {"Reservoirs": ""}) == {}


def test_a_module_that_does_not_read_a_mark_still_only_switches_off():
    _, _, loaded = v2(MT_LAI="/wbm/data_init/climate/lai.init")
    assert check(loaded, {"MT_LAI": "/wbm/data_init/climate/other.init"})["MT_LAI"] == (
        "A module can only be switched off here: leave the value empty."
    )


def test_the_snapshots_own_dataset_is_not_a_change():
    _, _, loaded = v2()
    assert validate.drop_unchanged({"openWaterEvap": EVAPORATION}, loaded.resolved, loaded.values) == {}
    assert validate.drop_unchanged({"openWaterEvap": ALTERNATIVE}, loaded.resolved, loaded.values) == {
        "openWaterEvap": ALTERNATIVE
    }


def test_the_other_settings_of_the_module_keep_the_trees_rule():
    """A module's own key is the only thing this opens: the open-water coefficient is a field of another module."""
    _, _, loaded = v2()
    for path, node in loaded.resolved.fields.items():
        if node.kind == "field" and "openWaterEvap" in node.modules:
            raise AssertionError(f"{path} would be a setting of the module")
    assert check(loaded, {"openWaterEvap.x": "1"})["openWaterEvap.x"] == "This is not a model parameter of this snapshot."


# ---- the run the choice makes -----------------------------------------------------------------------------------


def test_the_run_init_holds_the_new_dataset_when_the_toolkit_applies_the_changes_file():
    _, doc, loaded = v2()
    custom = {"openWaterEvap": ALTERNATIVE}
    assert check(loaded, custom) == {}
    changes = validate.typed_changes(custom, loaded.resolved, loaded.values)
    assert changes == {"openWaterEvap": ALTERNATIVE}
    text = job_script.render_changes_file(changes, "23.9.0")
    assert json.loads(text) == {"code_version": "23.9.0", "set": {"openWaterEvap": ALTERNATIVE}}

    parsed = toolkit.load_changes(json.loads(text))
    toolkit.check_changes(parsed, "23.9.0")
    snapshot_init = SNAPSHOTS["v2"][1].read_text()
    staged = toolkit.apply_changes(snapshot_init, parsed)
    after = reader.read(staged)
    assert after["openWaterEvap"] == ALTERNATIVE
    assert reader.read(snapshot_init)["openWaterEvap"] == EVAPORATION
    # nothing else of the init moved
    assert {k: v for k, v in after.items() if k != "openWaterEvap"} == {
        k: v for k, v in reader.read(snapshot_init).items() if k != "openWaterEvap"
    }


def test_the_run_init_holds_a_dataset_chosen_for_a_module_that_was_on_with_a_constant():
    _, _, loaded = v2(Impervious="0.25")
    changes = validate.typed_changes({"Impervious": IMPERVIOUS_B}, loaded.resolved, loaded.values)
    assert changes == {"Impervious": IMPERVIOUS_B}
    assert validate.typed_changes({"Impervious": "0.5"}, loaded.resolved, loaded.values) == {"Impervious": 0.5}


def test_the_checks_across_fields_run_on_the_result():
    snapshot_id, doc, loaded = v2()
    parameters = defaults(doc, custom_params={"openWaterEvap": ALTERNATIVE})
    effective = cr.effective_run(doc, loaded, parameters)
    assert effective.values["openWaterEvap"] == ALTERNATIVE
    assert "openWaterEvap" in effective.changed
    # the dataset a module reads is a target of the coverage check like a field's
    targets = cr.dataset_targets(cr.Ctx(effective, effective.values, {}))
    assert [t.container_path for t in targets if t.field == "openWaterEvap"] == [ALTERNATIVE]


def test_switching_the_module_off_after_a_choice_writes_the_empty_value_as_before():
    _, doc, loaded = v2()
    assert check(loaded, {"openWaterEvap": ""}) == {}
    assert validate.typed_changes({"openWaterEvap": ""}, loaded.resolved, loaded.values) == {"openWaterEvap": ""}
