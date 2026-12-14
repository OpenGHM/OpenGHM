"""A draft that starts from a WBM code version: its composed init (`app.wbm_init.compose`) and the
checklist of what it still lacks (`app.wbm_init.required`), ADR 0050 sections 3 and 4.

Pure, no network. The composed changes are also run through the toolkit's own reader of a changes file and
its editor (`openghm.wbm_init`, installed for the tests like `openghm.spec`): the file the gateway will send
with `"base": "empty"` must pass `check_changes` and build the init the gateway says it builds.
"""

from __future__ import annotations

import copy
import json

import pytest

from openghm import wbm_init as toolkit

from app.models.job import DatasetFork, JobParameters
from app.services import job_script
from app.wbm_init import compose, reader, required, tree

from model_input_docs import published
from s3_fake import MODEL_INPUTS

VERSIONS = ["22.1.1", "23.9.0", "26.10.0"]

CLIMATE = MODEL_INPUTS["7571ae79"]
SOIL = MODEL_INPUTS["d2f5a290"]
NETWORK_IN = MODEL_INPUTS["4f39c9fa"]
NETWORK = "/wbm/data/network/hyd_5m_CONUS_mississippi_patched.asc"
PRECIP = "/wbm/data_init/climate/merra2_prectotcorr_d.init"  # 1980-01-01 to 2024-12-31
AIR = "/wbm/data_init/climate/merra2_t2m_d.init"  # 1980-01-01 to 2024-12-31
#: a precipitation descriptor the recorded Climate input does not hold (its 2000-2015 copy was deleted
#: 2026-12-15): added to the catalogue below so the common coverage of the chosen datasets is still tried
PRECIP_SHORT = "/wbm/data_init/climate/short_precip_d.init"  # 2000-01-01 to 2015-12-31
AWC = "/wbm/data_init/soil/harmonized_AWC_5min.init"
ROOT = "/wbm/data_init/soil/Effective_Rooting_Depth_mod.init"

#: the recorded model inputs, as `model_parameters.read_catalogue` gives them
CATALOGUE = tuple((m["id"], m) for m in (published(p) for p in ("7571ae79", "d2f5a290", "4f39c9fa")))


def _catalogue_with_short_precip():
    climate = copy.deepcopy(published("7571ae79"))
    precip = next(d for d in climate["datasets"] if d["init"].endswith("merra2_prectotcorr_d.init"))
    climate["datasets"].append(
        {**precip, "code": "short_precip_d", "init": "data_init/climate/short_precip_d.init",
         "temporalCoverage": {"start": "2000-01-01", "end": "2015-12-31"}}
    )
    return ((climate["id"], climate), *CATALOGUE[1:])


def params(**kw) -> JobParameters:
    return JobParameters(temporal_range_start="", temporal_range_end="", variables=[], **kw)


def complete(**custom) -> JobParameters:
    """A draft with every required input and a period inside the 1980-2024 forcing."""
    return JobParameters(
        temporal_range_start="2001-01-01",
        temporal_range_end="2005-12-31",
        variables=["runoff", "discharge"],
        custom_params={
            "Network": NETWORK,
            "MT_Precip.Primary": PRECIP,
            "MT_airT.Primary": AIR,
            "soilAWCapacity": AWC,
            "rootingDepth": ROOT,
            **custom,
        },
    )


def composed_of(parameters: JobParameters, version: str = "23.9.0", choices=None) -> compose.Composed:
    return compose.compose(parameters, version, choices=choices)


# ---- the tree's own values -----------------------------------------------------------------------


@pytest.mark.parametrize("version", VERSIONS)
def test_the_locked_values_are_the_run_id_the_output_folder_and_the_projection(version):
    assert dict(tree.locked_values(version)) == {
        "ID": "{user}_{run_id}",
        "MT_Code_Name.Output_dir": "/wbm/wbm_output/{ID}/",
        "Projection": "epsg:4326",
    }


def test_a_version_the_tree_does_not_know_is_a_value_error():
    with pytest.raises(ValueError):
        tree.locked_values("1.0.0")
    with pytest.raises(ValueError):
        compose.base_init("1.0.0")


@pytest.mark.parametrize("version", VERSIONS)
def test_the_output_variables_default_is_runoff_and_discharge(version):
    assert tree.default_of(version, "Output_vars") == ["runoff", "discharge"]
    assert tree.default_of(version, "Nothing") is None


# ---- the base ------------------------------------------------------------------------------------


@pytest.mark.parametrize("version", VERSIONS)
def test_the_base_is_the_locked_values_routing_and_output_vars_and_nothing_else(version):
    assert compose.base_init(version, "r1") == {
        "ID": "r1",
        "MT_Code_Name": {"Output_dir": "/wbm/wbm_output/r1/"},
        "Projection": "epsg:4326",
        "Routing": {"method": "LRR"},
        "Output_vars": "runoff discharge",
    }


def test_a_run_id_is_letters_digits_and_underscores():
    with pytest.raises(ValueError):
        compose.base_init("23.9.0", "bad id")
    with pytest.raises(ValueError):
        compose.compose(params(), "23.9.0", run_id="a/b")


# ---- compose -------------------------------------------------------------------------------------


@pytest.mark.parametrize("version", VERSIONS)
def test_an_empty_draft_composes_the_base_with_the_default_outputs(version):
    got = composed_of(params(), version)
    assert got.values == compose.base_init(version)
    assert got.forks == [] and got.refused == {}
    # the locked values in the tree's order (the steps of the wizard: Region and period, ..., Review), then the rest
    assert list(got.changes) == ["Projection", "MT_Code_Name.Output_dir", "ID", "Routing.method", "Output_vars"]


@pytest.mark.parametrize("version", VERSIONS)
def test_the_period_and_the_draft_outputs_are_written_and_the_end_is_always_there(version):
    got = composed_of(
        JobParameters(temporal_range_start="2001-01-01", temporal_range_end="2002-12-31", variables=["runoff", "runoff_mm"]),
        version,
    )
    assert got.changes["MT_Code_Name.Run_Start"] == "2001-01-01"
    assert got.changes["MT_Code_Name.Run_End"] == "2002-12-31"
    assert got.changes["Output_vars"] == "runoff runoff_mm"
    assert got.values["MT_Code_Name"] == {
        "Output_dir": "/wbm/wbm_output/draft/",
        "Run_Start": "2001-01-01",
        "Run_End": "2002-12-31",
    }


def test_a_period_that_is_not_set_is_left_out_not_written_empty():
    got = composed_of(params())
    assert "MT_Code_Name.Run_Start" not in got.changes and "MT_Code_Name.Run_End" not in got.changes


def test_a_custom_parameter_is_typed_and_written_after_the_defaults():
    got = composed_of(params(custom_params={"Routing.velocity_unused": "1"}), "23.9.0")
    assert got.refused == {"Routing.velocity_unused": "WBM 23.9.0 does not read this parameter."}
    got = composed_of(params(custom_params={"Spinup.Loops": "10", "Routing.method": "Muskingum", "Routing.velocity": "2.5"}))
    assert got.refused == {}
    assert got.changes["Spinup.Loops"] == 10 and isinstance(got.changes["Spinup.Loops"], int)
    assert got.changes["Routing.velocity"] == 2.5
    # a key the draft sets replaces the default where the default was, so Routing is still one block
    assert got.changes["Routing.method"] == "Muskingum"
    assert list(got.changes).index("Routing.method") == 3
    assert got.values["Routing"] == {"method": "Muskingum", "velocity": "2.5"}
    assert got.values["Spinup"] == {"Loops": "10"}


def test_what_the_tree_refuses_is_named_and_left_out():
    got = composed_of(
        params(custom_params={"MT_Code_Name.Run_End": "2002-12-31", "Spinup.Loops": "-2", "Projection": "x"})
    )
    assert set(got.refused) == {"MT_Code_Name.Run_End", "Spinup.Loops", "Projection"}
    assert "own field" in got.refused["MT_Code_Name.Run_End"]
    assert "gateway sets" in got.refused["Projection"]
    assert "Spinup.Loops" not in got.changes and got.changes["Projection"] == "epsg:4326"


def test_a_dataset_is_refused_without_the_model_inputs_to_check_it_against():
    got = composed_of(params(custom_params={"Network": NETWORK}))
    assert "Network" in got.refused and "Network" not in got.changes


def test_a_fork_points_its_field_at_the_copy():
    original = "/wbm/data_init/climate/merra2_prectotcorr_d.init"
    fork = DatasetFork(path="MT_Precip.Primary", original=original, set={"Var_Scale": "1.1"})
    choices = _choices_of(PRECIP)
    got = composed_of(params(custom_params={"MT_Precip.Primary": original}, forks=[fork]), choices=choices)
    (entry,) = got.forks
    assert entry["from"] == original and entry["set"] == {"Var_Scale": 1.1}
    assert got.changes["MT_Precip.Primary"] == entry["to"] and entry["to"].startswith("/wbm/wbm_init/")


def _choices_of(*paths: str):
    """Choices holding the precipitation and temperature datasets of the recorded Climate input as
    usable candidates (what `model_parameters.read_choices` builds, without the reads)."""
    from app.wbm_init.choices import Candidate, Choices

    def candidate(path, subcategory, unit, series="daily"):
        return Candidate(
            path, path.rsplit("/", 1)[-1][:-5], path.rsplit("/", 1)[-1], series, unit,
            input_id=CLIMATE, input_name="Climate", input_category="Climate", subcategory=subcategory, linked=False,
        )

    known = {
        PRECIP: candidate(PRECIP, "Precipitation", "mm/d"),
        PRECIP_SHORT: candidate(PRECIP_SHORT, "Precipitation", "mm/d"),
        AIR: candidate(AIR, "Mean daily air temperature", "C"),
    }
    return Choices((), tuple(known[p] for p in paths), ())


@pytest.mark.parametrize("version", VERSIONS)
def test_the_changes_pass_the_toolkits_check_and_build_the_init_the_gateway_says(version):
    choices = _choices_of(PRECIP, AIR)
    got = composed_of(
        complete(**{"Spinup.Loops": "10", "Spinup.Start": "2001-01-01", "Spinup.End": "2001-12-31"}),
        version,
        choices=choices,
    )
    custom_refused = {p: m for p, m in got.refused.items() if p in ("MT_Precip.Primary", "MT_airT.Primary")}
    assert custom_refused == {}, custom_refused
    text = job_script.render_changes_file(got.changes, version, got.forks, base="empty")
    document = json.loads(text)
    assert document["base"] == "empty" and document["code_version"] == version
    changes = toolkit.load_changes(document)
    assert changes.base == toolkit.BASE_EMPTY and not changes.unset
    toolkit.check_changes(changes, version)
    built = toolkit.apply_changes(toolkit.EMPTY_INIT, changes)
    assert reader.read(built) == got.values


def test_a_changes_file_without_a_base_is_what_a_snapshot_draft_sends():
    assert "base" not in json.loads(job_script.render_changes_file({"Output_vars": "runoff"}, "23.9.0"))
    with pytest.raises(job_script.SubmitInputError):
        job_script.render_changes_file({}, "23.9.0", base="snapshot")


# ---- the checklist -------------------------------------------------------------------------------


def problems_of(
    parameters: JobParameters, version: str = "23.9.0", catalogue=CATALOGUE, choices=None
) -> list[required.Problem]:
    choices = choices or _choices_of(PRECIP, AIR)
    return required.problems(parameters, composed_of(parameters, version, choices), catalogue)


def by_path(found: list[required.Problem]) -> dict[str, required.Problem]:
    return {p: problem for problem in found for p in problem.paths}


def test_a_complete_draft_has_nothing_missing():
    assert problems_of(complete()) == []


def test_an_empty_draft_lacks_every_input_and_the_period_in_the_order_the_wizard_asks_for_them():
    found = problems_of(params())
    assert [(p.rule, p.paths) for p in found] == [
        ("required_input", ("Network",)),
        ("required_input", ("MT_Precip.Primary",)),
        ("required_input", ("soilAWCapacity",)),
        ("required_input", ("rootingDepth",)),
        ("required_input", ("MT_airT.Primary",)),
        ("run_period_required", ("MT_Code_Name.Run_Start", "MT_Code_Name.Run_End")),
    ]


@pytest.mark.parametrize(
    "key, expected",
    [
        ("Network", "Network"),
        ("MT_Precip.Primary", "MT_Precip.Primary"),
        ("MT_airT.Primary", "MT_airT.Primary"),
        ("soilAWCapacity", "soilAWCapacity"),
        ("rootingDepth", "rootingDepth"),
    ],
)
def test_each_missing_input_is_reported_alone_at_its_key(key, expected):
    parameters = complete()
    del parameters.custom_params[key]
    (only,) = problems_of(parameters)
    assert only.rule == "required_input" and only.paths == (expected,)


def test_an_empty_value_is_a_missing_one():
    (only,) = problems_of(complete(Network="  "))
    assert only.paths == ("Network",)


def test_air_temperature_is_complete_as_a_mean_or_as_a_minimum_and_a_maximum():
    both = complete()
    del both.custom_params["MT_airT.Primary"]
    both.custom_params.update({"MT_airT.airTmin": AIR, "MT_airT.airTmax": AIR})
    assert [p for p in problems_of(both) if p.rule == "required_input"] == []
    assert [p for p in problems_of(complete()) if p.rule == "required_input"] == []


def test_only_one_of_minimum_and_maximum_asks_for_the_other():
    parameters = complete()
    del parameters.custom_params["MT_airT.Primary"]
    parameters.custom_params["MT_airT.airTmin"] = AIR
    (only,) = [p for p in problems_of(parameters) if p.rule == "required_input"]
    assert only.paths == ("MT_airT.airTmax",) and "maximum" in only.message
    del parameters.custom_params["MT_airT.airTmin"]
    parameters.custom_params["MT_airT.airTmax"] = AIR
    (only,) = [p for p in problems_of(parameters) if p.rule == "required_input"]
    assert only.paths == ("MT_airT.airTmin",) and "minimum" in only.message


def test_the_soils_second_form_is_not_offered_so_field_capacity_alone_does_not_complete_it():
    parameters = complete()
    del parameters.custom_params["soilAWCapacity"]
    parameters.custom_params.update({"FieldCap": "0.3", "WiltingPoint": "0.1"})
    assert [p.paths for p in problems_of(parameters) if p.rule == "required_input"] == [("soilAWCapacity",)]


def test_a_missing_period_names_the_missing_dates():
    for start, end, paths in (
        ("", "2005-12-31", ("MT_Code_Name.Run_Start",)),
        ("2001-01-01", "", ("MT_Code_Name.Run_End",)),
        ("2001-01-01", "2001-02-30", ("MT_Code_Name.Run_End",)),
        ("", "", ("MT_Code_Name.Run_Start", "MT_Code_Name.Run_End")),
    ):
        parameters = complete()
        parameters.temporal_range_start, parameters.temporal_range_end = start, end
        (only,) = problems_of(parameters)
        assert only.rule == "run_period_required" and only.paths == paths, (start, end)


def test_a_run_outside_the_common_coverage_of_the_chosen_forcing_is_reported_at_the_date():
    # precipitation and temperature both 1980-2024: a run past either end is reported at that date
    parameters = complete()
    parameters.temporal_range_start, parameters.temporal_range_end = "1979-01-01", "2025-06-30"
    found = problems_of(parameters)
    assert [(p.rule, p.paths) for p in found] == [
        ("run_period_outside_forcing", ("MT_Code_Name.Run_Start",)),
        ("run_period_outside_forcing", ("MT_Code_Name.Run_End",)),
    ]
    assert "1980-01-01 to 2024-12-31" in found[0].message and "MERRA2 Total Surface Precipitation" in found[0].message


def test_the_coverage_is_the_common_one_of_the_datasets_actually_chosen():
    # the 2000-2015 descriptor of the precipitation: the common coverage with the 1980-2024 temperature is its own
    parameters = complete(**{"MT_Precip.Primary": PRECIP_SHORT})
    parameters.temporal_range_start, parameters.temporal_range_end = "2001-01-01", "2016-12-31"
    found = problems_of(parameters, catalogue=_catalogue_with_short_precip(), choices=_choices_of(PRECIP_SHORT, AIR))
    assert [(p.rule, p.paths) for p in found] == [("run_period_outside_forcing", ("MT_Code_Name.Run_End",))]
    assert "2000-01-01 to 2015-12-31" in found[0].message
    assert problems_of(complete(), choices=_choices_of(PRECIP, AIR)) == []


def test_the_spin_up_is_held_to_the_same_coverage():
    parameters = complete(**{"Spinup.Loops": "10", "Spinup.Start": "1970-01-01", "Spinup.End": "1970-12-31"})
    found = problems_of(parameters)
    assert [(p.rule, p.paths) for p in found] == [
        ("run_period_outside_forcing", ("Spinup.Start",)),
        ("run_period_outside_forcing", ("Spinup.End",)),
    ]


def test_the_run_must_start_on_the_first_day_of_an_output_file():
    parameters = complete()
    parameters.temporal_range_start = "2001-02-01"
    (only,) = problems_of(parameters)
    assert only.rule == "run_start_not_aligned" and only.paths == ("MT_Code_Name.Run_Start",)
    assert "January 1" in only.message
    parameters.custom_params["MT_Code_Name.File_Size"] = "month"
    assert problems_of(parameters) == []
    parameters.temporal_range_start = "2001-02-15"
    (only,) = problems_of(parameters)
    assert only.rule == "run_start_not_aligned" and "first day of a month" in only.message


def test_a_dataset_the_catalogue_does_not_declare_a_coverage_for_is_not_judged():
    parameters = complete()
    parameters.temporal_range_start, parameters.temporal_range_end = "1900-01-01", "2100-12-31"
    assert problems_of(parameters, catalogue=()) == []
