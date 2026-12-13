"""Corner cases of ``snapshot publish``' output completeness check (``expected_output``/``check_output``)
and of a retry: PostProcessing's ``TA_depth``, ``Runtime_Aggregation``, ``Var_list``, ``Temporal_Aggregation``
spellings, comments in the init, a partial last year, a code-basis publish and a truncated leftover key.

The WBM semantics are those of ``post_processing`` in ``images/wbm-tools-lite/wbm/model/RIMS/WBM.pm``.
"""

from __future__ import annotations

import shutil

import pytest

from openghm import publish as pub
from test_publish import INIT, NEW, FakeS3, _no_backoff  # noqa: F401  (autouse fixture)
from test_publish_code import (  # noqa: F401  (fixtures)
    code_of as code_run_code_of, go as code_go, store, world)


def pp(extra: str) -> str:
    """INIT with ``extra`` keys added to its PostProcessing block."""
    return INIT.replace("Temporal_Aggregation => 1", "Temporal_Aggregation => 1, " + extra)


def vars_of(text: str):
    return pub.expected_output(text)[1]


# 1 ── TA_depth => 'day': WBM makes no monthly/ directory at all, so no monthly/<var>/ file is expected.
@pytest.mark.parametrize("depth", ["day", "Day", "DAY"])
def test_ta_depth_day_expects_no_monthly_files(depth):
    years, variables, notes = pub.expected_output(pp(f"TA_depth => '{depth}'"))
    assert years == [2000, 2001]
    assert not variables
    assert any("TA_depth" in n for n in notes)


# 2 ── TA_depth month/year and Runtime_Aggregation => 0: the post-processing still writes monthly/<var>/.
@pytest.mark.parametrize("extra", ["TA_depth => 'month'", "TA_depth => 'YEAR'", "Runtime_Aggregation => 0",
                                   "Runtime_Aggregation => 0, TA_depth => 'month'", "Runtime_Aggregation => 1"])
def test_ta_depth_month_year_and_runtime_aggregation_still_expect_monthly(extra):
    assert vars_of(pp(extra)) == ["runoff", "discharge"]


# 3 ── Temporal_Aggregation is a Perl truth value: '1', 1, "1", 'on', 'yes', 2 are on; 0, '0', '' and absent are off.
@pytest.mark.parametrize("value,on", [("1", True), ("'1'", True), ('"1"', True), ("'on'", True), ("yes", True),
                                      ("2", True), ("0", False), ("'0'", False), ("''", False)])
def test_temporal_aggregation_is_a_perl_truth_value(value, on):
    text = INIT.replace("Temporal_Aggregation => 1", f"Temporal_Aggregation => {value}")
    assert (vars_of(text) is not None) == on


# 4 ── Var_list with newlines, tabs and doubled spaces, and names that are not in Output_vars.
def test_var_list_whitespace_and_unknown_names():
    assert vars_of(pp("Var_list => '  discharge\n\t\tnotAVar   \n'")) == ["discharge"]
    assert vars_of(pp('Var_list => "runoff\ndischarge"')) == ["runoff", "discharge"]
    # WBM dies ("No requested variables") when nothing matches: nothing is expected, nothing is invented
    assert vars_of(pp("Var_list => 'notAVar'")) == []
    # a longer name is not a match for a shorter one in Var_list
    assert vars_of(pp("Var_list => 'runoff_x'")) == []


# 5 ── Var_list => '0' is false in Perl (`$ppParam{Var_list} ? [...] : 0`): every variable is aggregated.
def test_a_false_var_list_means_every_variable():
    assert vars_of(pp("Var_list => '0'")) == ["runoff", "discharge"]
    assert vars_of(pp("Var_list => 0")) == ["runoff", "discharge"]


# 6 ── A commented-out key is not the init's: a `#` line must not turn the check on, off or narrow it.
def test_commented_out_keys_are_ignored():
    text = INIT.replace("Temporal_Aggregation => 1", "Temporal_Aggregation => 0").replace(
        "PostProcessing =>", "# Temporal_Aggregation => 1,\n  # Var_list => 'runoff',\n  PostProcessing =>")
    assert vars_of(text) is None                       # the real value is 0
    text = pp("# Var_list => 'runoff',\n    Polygon => 1").replace("Run_End    =>", "# Run_End => '1999-12-31',\n    Run_End =>")
    years, variables, _ = pub.expected_output(text)
    assert variables == ["runoff", "discharge"] and years == [2000, 2001]


# 7 ── Msk_ variables are WBM's runoff masks: left out unless Runoff_mask asks for them (not knowable here),
#      so not expected, also when Var_list names them. A name that merely contains "Msk" is an ordinary variable.
def test_msk_variables_are_not_expected_but_lookalikes_are():
    text = pp("Var_list => 'Msk_basin runoff MskFlux'").replace("runoff\n", "runoff Msk_basin MskFlux\n")
    assert vars_of(text) == ["runoff", "MskFlux"]


# 8 ── A partial last year (Run_End mid-year) still has that year's daily and monthly file; a mid-year start too.
def test_a_partial_last_year_expects_that_years_files():
    text = INIT.replace("'2001-12-31'", "'2001-06-30'")
    assert pub.expected_output(text)[0] == [2000, 2001]
    text = text.replace("Run_End    =>", "Run_Start => '2000-07-01', Run_End =>")
    assert pub.expected_output(text)[0] == [2000, 2001]


# 9 ── A code-basis publish (no base snapshot) of a TA_depth=day run, which has no monthly/ files, publishes;
#      and the retry with the same --id after a partial upload completes with every landed key skipped.
def test_code_basis_publish_with_ta_depth_day_and_retry(world, store, tmp_path):
    w = world
    init = w["run"] / "wbm_init" / "wbm_test.init"
    init.write_text(pp("TA_depth => 'day'"))
    shutil.rmtree(w["run"] / "wbm_output" / "sim-1" / "monthly")
    before = len(store.writes)                   # the code version's own keys
    fake = FakeS3(store)
    victim = f"snapshots/{NEW}/wbm_output/sim-1/daily/wbm_2001.nc"
    fake.fail_put.add(victim)
    with pytest.raises(pub.PublishError) as e:
        pub.publish(str(w["run"]), str(w["path"]), snapshot_id=NEW, base_url=store.url, client=fake, jobs=1,
                    out=lambda _l: None)
    assert e.value.code == pub.EXIT_UPLOAD_FAILED
    landed = len(store.writes) - before
    fake.fail_put.clear()
    res, _ = code_go(w, store)
    assert res.counts.skip == landed and f"snapshots/{NEW}/metadata.json" in store.objects


# 10 ── A key left truncated by an interrupted upload holds "other bytes": the retry stops (exit 4) and
#       does not overwrite it. Intended: a published object is never replaced (here on a code-basis publish).
def test_a_truncated_leftover_key_stops_the_retry_and_is_kept(world, store):
    key = f"snapshots/{NEW}/wbm_output/sim-1/daily/wbm_2000.nc"
    full = b"content of daily/wbm_2000.nc"
    store.add(key, full[:5], meta={"sha256": "0" * 64})
    code, _ = code_run_code_of(world, store)
    assert code == pub.EXIT_OTHER_BYTES
    assert store.objects[key].body == full[:5] and f"snapshots/{NEW}/metadata.json" not in store.objects
