"""WBM 26.10.0 (the code of the WBM v3 release) in the parameter tree and the checks.

What differs from 23.9.0 was read in the release's `wbm.pl` and `lib_dir/RIMS/WBM.pm` (the release
is the OpenGHM/WBM repository, `wbm_storage_v3.0.0/`). The inits are the release's own example runs,
`Wyoming_tracking.init` and `Wyoming_tracking_Post.init`, in `fixtures/wbm_init/` with a `v3_` prefix.
The structure of the tree file is `test_wbm_init_tree.py`.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from app.wbm_init import cross_rules as cr
from app.wbm_init import model_input as mi
from app.wbm_init import output_vars_list, reader, tree

FIXTURES = Path(__file__).parent / "fixtures" / "wbm_init"
RUN = reader.read((FIXTURES / "v3_Wyoming_tracking.init").read_text())
POST = reader.read((FIXTURES / "v3_Wyoming_tracking_Post.init").read_text())
V = "26.10.0"


def walk(nodes):
    for n in nodes:
        yield n
        yield from walk(n.get("children", []))


def init_paths(values: dict, prefix: str = ""):
    """Every key path of an init: the blocks and the leaves."""
    for key, value in values.items():
        path = f"{prefix}{key}"
        yield path
        if isinstance(value, dict):
            yield from init_paths(value, path + ".")


# ---- the release's own inits ---------------------------------------------------------------------


@pytest.mark.parametrize("init", [RUN, POST], ids=["tracking", "tracking_post"])
def test_the_release_inits_have_no_key_the_tree_does_not_know(init):
    resolved = tree.resolve(V)
    known = set(resolved.fields) | set(resolved.refused)
    aliases = {a for n in resolved.fields.values() for a in n.aliases}
    prefixes = {p.rsplit(".", 1)[0] for p in known if "." in p}
    unknown = [
        p for p in init_paths(init)
        if p not in known and p not in aliases and p not in prefixes
    ]
    assert unknown == []


@pytest.mark.parametrize("init", [RUN, POST], ids=["tracking", "tracking_post"])
def test_the_release_inits_resolve_and_render(init):
    nodes = tree.render(tree.resolve(V), init)
    fields = {n["path"]: n for n in walk(nodes) if "path" in n}
    # the run init has the key commented out (upstream 9fa6d0a), the post-processing init sets it
    assert fields["wbmParam.snowSublimation"]["current"] == ("None" if init is POST else None)
    assert fields["Routing.method"]["current"] == "LRR"
    assert fields["Irrigation.ReturnCoeff"]["current"] == "0.5"
    assert fields["Irrigation.IrrSearchDist"]["current"] == "100"  # the init writes the alias SearchDist
    assert {"Glaciers", "Irrigation", "Reservoirs", "Runoff_mask"} <= {
        p for p, n in fields.items() if n["kind"] == "module" and n["state"] == "on"
    }


def test_the_release_inits_output_names_are_in_the_versions_list():
    names = set(output_vars_list.names(V))
    for init in (RUN, POST):
        assert set(init["Output_vars"].split()) - names == set()
    # and those of the post-processing block
    assert set(POST["PostProcessing"]["Var_list"].split()) - names == set()


def test_the_release_inits_are_ascii():
    for name in ("v3_Wyoming_tracking.init", "v3_Wyoming_tracking_Post.init"):
        assert (FIXTURES / name).read_text().isascii()


def test_an_init_round_trips_through_the_reader_and_the_tree_keeps_its_values():
    """What the tree shows as current is what the init says, for every field of the release's init."""
    nodes = [n for n in walk(tree.render(tree.resolve(V), RUN)) if n["kind"] == "field"]
    assert len(nodes) > 150
    for n in nodes:
        node = tree.resolve(V).fields[n["path"]]
        for path in (*node.aliases, n["path"]):
            value = reader.lookup(RUN, path)
            if value is not None:
                expected = tree.BLOCK_TEXT if isinstance(value, dict) else value
                assert n["current"] == expected, path
                break
        else:
            if n["path"] != "Routing.method":
                assert n["current"] is None, n["path"]


# ---- what the tree says for 26.10.0 -----------------------------------------------------------------

NEW_IN_V3 = (
    "wbmParam.snowSublimation", "wbmParam.saveEndoMask", "Output_vars_m", "Routing.InstreamFlag",
    "Routing.SinuosityFlag", "WaterDemand.stkUseGrossDrink", "WaterDemand.stkUseGrossService",
    "WaterDemand.stkDrinkReturnFr", "WaterDemand.stkServiceReturnFr", "Glaciers.glVolScaleDS",
    "Glaciers.glVolScaleDate", "Aquifers.DC_coef",
)
KEPT = (
    "Spinup.Save_Vars", "PET.Scale", "Aquifers", "Springs", "USGS", "wbmParam.ncDouble",
    "Irrigation.ExtraAqfCoeff",
)


def test_the_new_keys_are_26_10_0_only_and_the_kept_ones_are_on_23_9_0_and_26_10_0():
    v22, v23, v3 = (tree.resolve(v).fields for v in ("22.1.1", "23.9.0", V))
    for path in NEW_IN_V3:
        assert path in v3, path
        assert path not in v22 and path not in v23, path
    for path in KEPT:
        assert path in v3 and path in v23 and path not in v22, path
    # the 22.1.1-only keys stay away from 26.10.0
    assert "Irrigation.AqfCoeff" not in v3 and "Irrigation.AqfCoeff" in v22


def test_the_endorheic_mask_key_is_renamed_and_each_name_is_read_by_its_versions():
    v22, v23, v3 = (tree.resolve(v) for v in ("22.1.1", "23.9.0", V))
    assert "wbmParam.saveEndorhMask" in v22.fields and "wbmParam.saveEndorhMask" in v23.fields
    assert "wbmParam.saveEndorhMask" not in v3.fields and v3.refused["wbmParam.saveEndorhMask"] == "version"
    assert "wbmParam.saveEndoMask" in v3.fields and "wbmParam.saveEndoMask" not in v23.fields
    assert v23.refused["wbmParam.saveEndoMask"] == "version"


def test_the_defaults_that_changed_are_keyed_by_version():
    for version, beta, rhrt2 in (("22.1.1", 60, 0.56), ("23.9.0", 60, 0.2), (V, 3, 0.2)):
        fields = tree.resolve(version).fields
        assert fields["wbmParam.HBV_Beta"].default == beta, version
        assert fields["wbmParam.RhRt2"].default == rhrt2, version
    assert tree.resolve(V).fields["wbmParam.snowSublimation"].default == "Hamon"
    assert [v for v, _ in tree.resolve(V).fields["wbmParam.snowSublimation"].options] == ["Hamon", "Kuzmin", "None"]
    assert tree.resolve(V).fields["Aquifers.DC_coef"].default == 0.1
    assert (tree.resolve(V).fields["Aquifers.DC_coef"].min, tree.resolve(V).fields["Aquifers.DC_coef"].max) == (0, 0.9)
    assert tree.resolve(V).fields["WaterDemand.stkDrinkReturnFr"].default == 0.2
    assert tree.resolve(V).fields["WaterDemand.stkServiceReturnFr"].default == 0.95


def test_the_help_of_return_coeff_says_where_it_has_no_effect():
    docs = {v: tree.resolve(v).fields["Irrigation.ReturnCoeff"].doc for v in ("22.1.1", "23.9.0", V)}
    assert "no effect" in docs[V] and "no effect" not in docs["23.9.0"] and "no effect" not in docs["22.1.1"]
    assert tree.resolve(V).fields["Irrigation.ReturnCoeff"].editable  # the key is kept, as the init has it


def test_the_time_series_and_glacier_checks_carry_over_to_26_10_0():
    fields = tree.resolve(V).fields
    assert "daily\\[" in fields["MT_Code_Name.Time_Series"].pattern
    assert fields["Glaciers"].same_grid == ("Glaciers.glMelt", "Glaciers.glArea", "Glaciers.glVolume")
    assert fields["Glaciers.glArea"].unit_contains == "frac" and fields["Glaciers.glArea"].reads_first_file is True
    assert fields["Glaciers.glVolScaleDate"].type == "date"


def test_a_key_that_wbm_tests_with_defined_is_never_written_empty():
    raw = {n["wbm"]: n for n in _raw_nodes() if "wbm" in n}
    for path in ("Glaciers.glVolScaleDS", "Glaciers.glVolScaleDate"):
        assert raw[path]["empty_is_value"] is True


def _raw_nodes():
    def go(nodes):
        for n in nodes:
            yield n
            yield from go(n.get("children") or [])

    return go(tree._doc()["tree"])


def test_permafrost_is_not_a_key_of_the_tree():
    # It only writes attribute rows to the Magic Table (RIMS/WBM.pm permafrost_MT); wbm.pl has no process.
    for version in tree.code_versions():
        resolved = tree.resolve(version)
        assert not [p for p in (*resolved.fields, *resolved.refused) if p.split(".")[0] == "Permafrost"]


def test_the_monthly_output_list_is_served_editable_with_the_versions_names():
    node = tree.resolve(V).fields["Output_vars_m"]
    assert node.type == "list" and node.editable
    assert "Output_vars_m" not in tree.resolve("23.9.0").fields


def test_the_features_of_a_version():
    assert tree.feature(V, "data_init_scale_offset_keys") and not tree.feature("23.9.0", "data_init_scale_offset_keys")
    assert tree.feature("23.9.0", "data_init_code_name_and_ascii") and tree.feature(V, "data_init_code_name_and_ascii")
    assert not tree.feature("22.1.1", "data_init_code_name_and_ascii")
    # a revision is the same WBM
    assert tree.feature("26.10.0-r1", "humidity_hpa") and not tree.feature("23.9.0-r1", "humidity_hpa")
    with pytest.raises(KeyError):
        tree.feature(V, "no_such_feature")


def test_a_revision_of_the_version_reads_its_tree():
    assert tree.tree_version("26.10.0-r1") == V
    assert tree.tree_version("9.9.9-r1") == "9.9.9-r1"


# ---- the output list ---------------------------------------------------------------------------------


def test_the_output_names_of_26_10_0():
    names = output_vars_list.names(V)
    assert len(names) == 323 and list(names) == sorted(set(names))
    assert {"snowEvap", "airTmax", "airTmin", "evapDIL", "strDlt"} <= set(names)
    assert {"endoArea", "endoStrg_mm"}.isdisjoint(names)  # dropped by WBM 26.10.0
    older = set(output_vars_list.names("23.9.0"))
    assert {"runoff", "discharge", "runoff_pg", "dischMsk"} <= set(names) & older


def test_the_generator_builds_the_crop_suffixes_from_the_csv(tmp_path):
    import importlib.util

    spec = importlib.util.spec_from_file_location(
        "gen_output_vars", Path(__file__).parent.parent / "scripts" / "gen_output_vars.py"
    )
    gen = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(gen)
    csv = tmp_path / "t.csv"
    csv.write_text("Rank\tVar\n1\trunoff\n2\tCROP_irrigation\n3\tCROP_rfd_AET\n4\tCROP_LAND_PET\n5\tCROP_LAND_soilMoistFrac\n")
    # the CROP_ rows give their suffix after CROP; the CROP_LAND_ rows give theirs after CROP_LAND
    assert gen.crop_suffixes(str(csv)) == ["_PET", "_irrigation", "_rfd_AET", "_soilMoistFrac"]
    assert "26.10.0" in gen.SOURCES and "26.10.0" in gen.CROP_FROM_CSV and "23.9.0" not in gen.CROP_FROM_CSV


# ---- the rules ----------------------------------------------------------------------------------------


def ctx_of(values: dict, version: str = V, inits=None, tables=None) -> cr.Ctx:
    names = cr.output_names(values.get("Output_vars") or "")
    ctx = cr.Ctx(cr.Run(version, tree.resolve(version), values, names, frozenset()), values, inits or {})
    ctx.tables = tables or []
    return ctx


def run_rule(rule: str, values: dict, **kw) -> list[cr.Issue]:
    return list(cr.EVALUATORS[rule](ctx_of(values, **kw)))


def test_the_rules_of_26_10_0_are_the_ones_of_23_9_0_and_the_new_ones():
    v23 = {r["id"] for r in tree.cross_rules("23.9.0")}
    v3 = {r["id"] for r in tree.cross_rules(V)}
    assert v23 <= v3
    assert v3 - v23 == {
        "hbv_with_tracking", "snow_sublimation_kuzmin_inputs", "glacier_volume_scale_pairing",
        "data_init_scale_offset_keys",
    }
    assert not {"hbv_with_tracking", "data_init_scale_offset_keys"} & {r["id"] for r in tree.cross_rules("22.1.1")}
    assert "muskingum_fallback_22" not in v3 and "springs_need_aquifers" in v3


def test_the_release_inits_pass_the_rules_that_need_no_file():
    """No rule that reads only the init fails for the release's own Wyoming runs (the file rules, the
    coverage of the data, need the model input, which tests/test_wbm_cross_rules.py has for the v1 runs)."""
    for init in (RUN, POST):
        for entry in tree.cross_rules(V):
            rule = cr.EVALUATORS.get(entry["id"])
            if rule is None:
                continue
            found = list(rule(ctx_of(init)))
            # an `error` of the release's own example run would be a defect of the rule or the tree
            if entry["level"] == "error":
                assert found == [], (entry["id"], found)


def test_hbv_stops_with_tracking_on_26_10_0():
    values = {"wbmParam": {"Infiltration": "HBV"}, "Output_vars": "runoff discharge"}
    assert run_rule("hbv_with_tracking", values) == []
    for name in ("runoff_ps", "discharge_pg", "runoff_irr", "streamAge", "runoff_gm", "discharge_twt", "DIN_Load", "strDlt"):
        issues = run_rule("hbv_with_tracking", {**values, "Output_vars": f"runoff {name}"})
        assert len(issues) == 1 and name in issues[0].message, name
    assert run_rule("hbv_with_tracking", {**values, "Runoff_mask": {"maskFile": "x"}})
    assert run_rule("hbv_with_tracking", {"wbmParam": {"Infiltration": "FrAMES"}, "Output_vars": "runoff_ps"}) == []


def test_kuzmin_sublimation_needs_wind_humidity_and_an_elevation():
    base = {"wbmParam": {"snowSublimation": "Kuzmin"}}
    issues = run_rule("snow_sublimation_kuzmin_inputs", base)
    assert len(issues) == 1
    for path in ("MT_windU.Primary", "MT_windV.Primary", "MT_humidity.Primary", "Elevation"):
        assert path in issues[0].message
    full = {**base, "MT_windU": {"Primary": "u"}, "MT_windV": {"Primary": "v"}, "MT_humidity": {"Primary": "h"}, "Elevation": "/wbm/data/e.tif"}
    assert run_rule("snow_sublimation_kuzmin_inputs", full) == []
    assert run_rule("snow_sublimation_kuzmin_inputs", {"wbmParam": {"snowSublimation": "Hamon"}}) == []


def test_a_glacier_volume_to_match_needs_a_date_and_the_volume():
    glaciers = {"glMelt": "m", "glArea": "a", "glVolScaleDS": "/wbm/data_init/glaciers/v.init"}
    only_ds = run_rule("glacier_volume_scale_pairing", {"Glaciers": glaciers})
    assert len(only_ds) == 1 and "glVolScaleDate" in only_ds[0].message and "glVolume" in only_ds[0].message
    bad_date = {**glaciers, "glVolume": "/wbm/data_init/glaciers/g.init", "glVolScaleDate": "last year"}
    assert "date like" in run_rule("glacier_volume_scale_pairing", {"Glaciers": bad_date})[0].message
    good = {**bad_date, "glVolScaleDate": "2000-01-01"}
    assert run_rule("glacier_volume_scale_pairing", {"Glaciers": good}) == []
    assert run_rule("glacier_volume_scale_pairing", {"Glaciers": {"glMelt": "m"}}) == []


def test_the_livestock_use_layers_stand_in_for_the_parameter_file_on_26_10_0_only():
    demand = {"PopDensity": "p.init", "DomDemandPP": "1", "IndDemandPP": "1"}
    assert "LivestockParam" in run_rule("water_demand_required", {"WaterDemand": demand})[0].message
    gross = {**demand, "stkUseGrossDrink": "/wbm/data/a.tif", "stkUseGrossService": "/wbm/data/b.tif"}
    assert run_rule("water_demand_required", {"WaterDemand": gross}) == []
    # one layer is not enough, and 23.9.0 knows neither
    one = {**demand, "stkUseGrossDrink": "/wbm/data/a.tif"}
    assert run_rule("water_demand_required", {"WaterDemand": one})
    assert run_rule("water_demand_required", {"WaterDemand": gross}, version="23.9.0")


def test_a_humidity_in_hpa_is_read_on_26_10_0_only():
    def humidity(units):
        return mi.InitFile(mi.Location("model-inputs", "x", "h.init"), "", {"Units": units})

    init = {"/wbm/data_init/h.init": humidity("hPa")}
    values = {"MT_humidity": {"Primary": "/wbm/data_init/h.init"}}
    assert run_rule("humidity_units", values, inits=init) != []  # an elevation is needed, as for kg/kg
    assert "elevation" in run_rule("humidity_units", values, inits=init)[0].message
    assert run_rule("humidity_units", {**values, "Elevation": "/wbm/data/e.tif"}, inits=init) == []
    old = run_rule("humidity_units", values, version="23.9.0", inits=init)
    assert old and "not ones WBM reads" in old[0].message


def test_a_data_init_without_var_scale_and_var_offset_is_refused_on_26_10_0():
    def init(**keys):
        return mi.InitFile(mi.Location("model-inputs", "x", "p.init"), "", keys)

    path = "/wbm/data_init/climate/p.init"
    values = {"MT_Precip": {"Primary": path}}
    bare = {path: init(Code_Name="p")}
    issues = run_rule("data_init_scale_offset_keys", values, inits=bare)
    assert len(issues) == 1 and "Var_Scale and Var_Offset" in issues[0].message and issues[0].paths == ("MT_Precip.Primary",)
    empty_ok = {path: init(Code_Name="p", Var_Scale="", Var_Offset="")}  # an empty value is accepted
    assert run_rule("data_init_scale_offset_keys", values, inits=empty_ok) == []
    half = {path: init(Code_Name="p", Var_Scale="1")}
    assert "Var_Offset" in run_rule("data_init_scale_offset_keys", values, inits=half)[0].message


def test_output_vars_m_triggers_what_a_name_in_output_vars_does():
    from app.services import job_script
    from app.services import model_parameters

    from s3_fake import example_doc

    examples = Path(__file__).parents[3] / "schemas" / "snapshot-spec" / "examples"
    doc = example_doc(examples / "wbm_storage_v1.0.0_Wyoming.json")
    values = {**RUN, "Output_vars_m": "runoff_pg   discharge_ps"}
    loaded = model_parameters.Loaded(tree.resolve(V), values)
    params = job_script.snapshot_defaults(doc)
    run = cr.effective_run(doc, loaded, params)
    assert "runoff_pg" in run.outputs and "discharge_ps" in run.outputs
    assert run.outputs[: len(RUN["Output_vars"].split())] == tuple(dict.fromkeys(RUN["Output_vars"].split()))
    # 23.9.0 does not read the key: it adds nothing there
    old = cr.effective_run(doc, model_parameters.Loaded(tree.resolve("23.9.0"), values), params)
    assert "runoff_pg" in old.outputs  # in the init's own Output_vars already
    only = {**values, "Output_vars": "runoff", "Output_vars_m": "snowEvap"}
    assert cr.effective_run(doc, model_parameters.Loaded(tree.resolve(V), only), params).outputs == ("runoff", "snowEvap")
    assert cr.effective_run(doc, model_parameters.Loaded(tree.resolve("23.9.0"), only), params).outputs == ("runoff",)


# ---- the monthly-only output list as a custom parameter ------------------------------------------------------


def _check_monthly(value: str, variables=("runoff",), values=RUN):
    from app.wbm_init import validate

    return validate.validate({"Output_vars_m": value}, tree.resolve(V), values, variables).get("Output_vars_m")


def test_the_monthly_output_list_takes_known_names_that_are_not_daily():
    assert _check_monthly("discharge") is None
    assert _check_monthly("discharge   snowEvap") is None
    assert "nope" in _check_monthly("discharge nope")
    assert "daily" in _check_monthly("runoff discharge")
    assert "twice" in _check_monthly("discharge discharge")
    assert _check_monthly("   ") is not None
    assert "single line" in _check_monthly("discharge\nrunoff")


def test_the_monthly_output_list_may_be_longer_than_a_scalar_value():
    names = " ".join(output_vars_list.names(V)[:60])
    assert len(names) > 256
    assert _check_monthly(names, variables=("runoff",) if "runoff" not in names.split() else ("zzz",)) is None


def test_the_monthly_output_list_is_removed_with_an_empty_value_only_when_the_init_has_it():
    from app.wbm_init import validate

    resolved = tree.resolve(V)
    with_list = {**RUN, "Output_vars_m": "discharge"}
    assert validate.validate({"Output_vars_m": ""}, resolved, with_list, ("runoff",)) == {}
    assert validate.drop_unchanged({"Output_vars_m": ""}, resolved, RUN) == {}
    assert validate.drop_unchanged({"Output_vars_m": "discharge"}, resolved, with_list) == {}


def test_the_monthly_output_list_is_not_read_by_23_9_0():
    from app.wbm_init import validate

    errors = validate.validate({"Output_vars_m": "discharge"}, tree.resolve("23.9.0"), RUN, ("runoff",))
    assert "Output_vars_m" in errors


def test_a_monthly_output_counts_when_a_module_is_switched_off():
    from app.wbm_init import validate

    resolved = tree.resolve(V)
    values = {**RUN, "Output_vars": "runoff"}
    errors = validate.validate({"Irrigation": "", "Output_vars_m": "irrigationGross"}, resolved, values, ("runoff",))
    assert "irrigationGross" in errors["Irrigation"]
    assert "Irrigation" not in validate.validate({"Irrigation": ""}, resolved, values, ("runoff",))


# ---- the data inits a copy is made of ----------------------------------------------------------------------


def _init(text_name: str, **keys) -> mi.InitFile:
    keys.setdefault("Code_Name", text_name)
    return mi.InitFile(mi.Location("model-inputs", "x", f"data_init/{text_name}.init"), "", keys)


def test_a_data_init_without_the_scale_keys_is_unreadable_on_26_10_0_only():
    from app.services import model_parameters

    base = dict(Time_Series="daily", Start_Date="2000-01-01", End_Date="2000-12-31", Var_Name="x", Bands="1",
                Projection="epsg:4326", File_Path="/f")
    bare = _init("p", **base)
    reason, repair = model_parameters._unreadable_by(V, bare)
    assert reason and "Var_Scale, Var_Offset" in reason and repair is None
    assert model_parameters._unreadable_by("23.9.0", bare) == (None, None)
    assert model_parameters._unreadable_by("22.1.1", bare) == (None, None)
    full = _init("p", **base, Var_Scale="", Var_Offset="")
    assert model_parameters._unreadable_by(V, full) == (None, None)


def test_the_code_name_and_ascii_repair_is_offered_on_23_9_0_and_26_10_0_not_on_22_1_1():
    from app.services import model_parameters

    base = dict(Time_Series="daily", Start_Date="2000-01-01", End_Date="2000-12-31", Var_Name="x", Bands="1",
                Projection="epsg:4326", File_Path="/f", Var_Scale="", Var_Offset="")
    renamed = _init("p", **{**base, "Code_Name": "q"})
    for version in ("23.9.0", V):
        reason, repair = model_parameters._unreadable_by(version, renamed)
        assert reason is None and f"WBM {version} refuses" in repair, version
    assert model_parameters._unreadable_by("22.1.1", renamed) == (None, None)


def test_the_two_keys_26_10_0_requires_are_the_ones_a_fork_may_set():
    from app.wbm_init import forks

    assert forks.EDITABLE_KEYS == ("Var_Scale", "Var_Offset", "Units")
    assert mi.WBM_REQUIRED_KEYS_SCALE == ("Var_Scale", "Var_Offset")
