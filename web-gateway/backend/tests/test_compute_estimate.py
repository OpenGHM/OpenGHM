"""A draft asks for the compute its run needs (ADR 0048, mission 2026-11-24-a-draft-asks-for-its-compute):
the estimate from the snapshot's `measured.first`, the request `resolve_compute` makes from it, the
shape of a stored draft (days, network cells), MaxRSS from a sacct row, and the entry a publish writes.
"""

from __future__ import annotations

import asyncio
import copy
import math

import pytest

from app.models.job import JobParameters, SlurmConfig
from app.models.generated.snapshot import OpenGHMSnapshotMetadata
from app.services import compute_estimate as ce
from app.services import job_script, publish, slurm
from app.wbm_init import cross_rules, model_input

from model_input_docs import published
from test_publish import ABOUT, BASE, NEW_ID, NOW, SITE, job as publish_job
from test_job_checks import api, bucket, owner, snapshots  # noqa: F401  (fixtures)
from test_wbm_cross_rules import snapshot_of

# The measured Wyoming run (toolkit 681cadb, SLURM 22370486.0): 41 simulated days, 5:07, 2638092K.
FIRST = {
    "period": {"start": "2000-01-01", "end": "2000-01-31"}, "simulatedDays": 41, "cores": 4,
    "elapsedWalltime": "5:07", "maxRss": "2638092K", "slurmJobId": "22370486.0",
}
WYOMING = "/wbm/data/network/Wyoming_05min_flwdir.asc"
GLOBAL = "/wbm/data/network/05min_flwdir.tif"
MERRIMACK = "/wbm/data/network/Merrimack_stn210_Subset.tif"
CELLS = {WYOMING: 67480, GLOBAL: 2302331, MERRIMACK: 154}
MIB = 1024 * 1024


def snapshot(**compute) -> dict:
    return {"simulation": {"recommendedCompute": {"cores": 4, "walltime": "4:30:00", "measured": {"first": FIRST}, **compute}}}


def shape(days=41, network=WYOMING) -> ce.DraftShape:
    return ce.DraftShape(days, CELLS[network], CELLS[WYOMING], network == WYOMING)


def seconds(walltime: str) -> int:
    return job_script.parse_slurm_time(walltime)


# ---- the estimate -----------------------------------------------------------------------------


def test_one_month_of_wyoming_asks_for_one_point_eight_times_its_measured_five_minutes():
    found = ce.estimate(snapshot(), shape())
    assert found.walltime == "24:13"  # 1.8 x 307 s = 552.6 s, up to a whole second, and 900 s for the fetch
    assert (found.time_seconds, found.basis) == (307, "measured")
    # 2638092 KiB x 1.25 / 1896 MiB = 1.7 cores
    assert found.cores == 2 and found.memory_bytes == 2638092 * 1024
    assert (found.simulated_days, found.reference_days, found.capped) == (41, 41, False)


# Wyoming's own reference run: 2000-2009 with its spin-up, 7307 days, 4:01:06 (14466 s).
REF_DAYS = 7307


def with_reference(elapsed="4:01:06") -> dict:
    snap = snapshot()
    snap["runtime"] = {"execution": {"elapsedWalltime": elapsed}}
    return snap


def test_a_long_draft_follows_the_line_through_the_first_run_and_the_reference_run():
    snap = with_reference()

    def at(days, **kw):
        return ce.estimate(snap, ce.DraftShape(days, reference_run_days=REF_DAYS, **kw)).time_seconds

    assert abs(at(REF_DAYS) - 14466) <= 1
    assert at(41) == 307
    assert at(10) == 307
    year = at(366 + 1827)  # 2000 with a 2000-2004 spin-up
    assert 307 < year < 14466
    assert at(REF_DAYS) < 15 * 3600 + 11 * 60  # proportional scaling asked 15 h 11 min


def test_without_a_reference_run_or_its_days_time_stays_proportional():
    prop = ce.estimate(snapshot(), ce.DraftShape(410, reference_run_days=REF_DAYS)).time_seconds
    assert prop == 3070
    assert ce.estimate(with_reference(), ce.DraftShape(410)).time_seconds == 3070
    assert ce.estimate({**with_reference(), "runtime": {"execution": {}}}, ce.DraftShape(410, reference_run_days=REF_DAYS)).time_seconds == 3070


def test_a_reference_run_no_longer_or_no_slower_than_the_first_is_not_a_second_point():
    for days, elapsed in ((41, "9:00:00"), (30, "9:00:00"), (REF_DAYS, "5:07"), (REF_DAYS, "3:00")):
        found = ce.estimate(with_reference(elapsed), ce.DraftShape(410, reference_run_days=days))
        assert found.time_seconds == 3070


def test_a_reference_run_a_few_days_longer_never_makes_a_steeper_line_than_proportional():
    # 13:53 one day after a 10:26 first run would be 207 s a day: the rate is held to the first run's.
    found = ce.estimate(with_reference("9:00:00"), ce.DraftShape(4100, reference_run_days=42))
    assert found.time_seconds == ce.estimate(snapshot(), ce.DraftShape(4100)).time_seconds == 30700


def test_the_network_term_is_added_to_the_two_point_time():
    snap = with_reference()
    plain = ce.estimate(snap, ce.DraftShape(2000, reference_run_days=REF_DAYS)).time_seconds
    found = ce.estimate(snap, ce.DraftShape(2000, CELLS[GLOBAL], CELLS[WYOMING], False, REF_DAYS))
    assert found.time_seconds == pytest.approx(plain + 3.7e-5 * (CELLS[GLOBAL] - CELLS[WYOMING]) * 2000, abs=1)


# The measured Wyoming run that linked the spool: 41 days, 2:55.
AGAIN = {**FIRST, "elapsedWalltime": "2:55", "slurmJobId": "22370486.1"}


def with_again(snap: dict | None = None, entry=AGAIN) -> dict:
    snap = copy.deepcopy(snap or snapshot())
    snap["simulation"]["recommendedCompute"]["measured"]["again"] = entry
    return snap


def test_the_again_time_is_the_shorter_time_with_the_spool_cached_and_asks_for_nothing_else():
    found = ce.estimate(with_again(), shape())
    assert (found.time_seconds, found.time_seconds_again) == (307, 175)
    plain = ce.estimate(snapshot(), shape())
    assert (found.walltime, found.cores, found.memory_bytes) == (plain.walltime, plain.cores, plain.memory_bytes)


def test_the_again_walltime_is_the_same_rule_as_the_first_and_none_without_an_again_time():
    found = ce.estimate(with_again(), shape())
    assert found.walltime_again == ce.job_script.format_slurm_time(math.ceil(1.8 * 175) + 900) == "20:15"
    assert ce.estimate(snapshot(), shape()).walltime_again is None
    long = ce.estimate(with_again(), ce.DraftShape(simulated_days=41 * 2000))
    assert long.walltime_again is not None and job_script.parse_slurm_time(long.walltime_again) <= 96 * 3600


def test_no_again_entry_or_one_that_is_not_shorter_or_unusable_gives_none():
    assert ce.estimate(snapshot(), shape()).time_seconds_again is None
    assert ce.estimate(with_again(entry={**AGAIN, "elapsedWalltime": "5:07"}), shape()).time_seconds_again is None
    assert ce.estimate(with_again(entry={**AGAIN, "elapsedWalltime": "9:00"}), shape()).time_seconds_again is None
    assert ce.estimate(with_again(entry={**AGAIN, "elapsedWalltime": "soon"}), shape()).time_seconds_again is None
    assert ce.estimate(with_again(entry={**AGAIN, "simulatedDays": 0}), shape()).time_seconds_again is None
    assert ce.estimate(with_again(entry={"period": {}}), shape()).time_seconds_again is None


def test_the_network_term_and_post_processing_apply_to_both_figures():
    snap = with_again()
    snap["simulation"]["recommendedCompute"]["postProcessingWalltime"] = "10:00"
    plain = ce.estimate(with_again(), shape(days=2000, network=WYOMING))
    found = ce.estimate(snap, shape(days=2000, network=GLOBAL), post_processing=True)
    term = 3.7e-5 * (CELLS[GLOBAL] - CELLS[WYOMING]) * 2000
    assert found.time_seconds == pytest.approx(plain.time_seconds + term + 600, abs=1)
    assert found.time_seconds_again == pytest.approx(plain.time_seconds_again + term + 600, abs=1)
    assert found.time_seconds_again < found.time_seconds


def test_a_ten_year_wyoming_draft_has_a_shorter_again_time():
    snap = with_again(with_reference())
    found = ce.estimate(snap, ce.DraftShape(3653, reference_run_days=REF_DAYS))
    assert 307 < found.time_seconds_again < found.time_seconds


# ---- a first run builds the spool days of each date it steps through for the first time ---------
#
# Measured 2026-12-15 (SLURM 22763237, 22764146, 22764939, 22765760, 22766489): a one-year first run of
# Wyoming on 4 cores stepped 7.5 to 9.8 s a day and was killed at the 23:31 the line through the first and
# the reference run asked for. That run (4:01:06 over 7,307 days) spun up 2000-2004 twice before 2000-2009:
# more than half its days read a spool the first pass built, so its rate is the cached one.

WARM_FIXED = 175 - (14466 - 175) / (REF_DAYS - 41) * 41  # the again line's fixed part
WARM_RATE = (14466 - 175) / (REF_DAYS - 41)
NEW_DAY = (307 - 175) / 31  # the 31 dates of 2000-01 that both measured runs stepped through


def cold(days, distinct=None, snap=None):
    snap = snap or with_again(with_reference())
    return ce.estimate(snap, ce.DraftShape(days, reference_run_days=REF_DAYS, distinct_days=distinct))


def test_a_one_year_first_run_adds_the_spool_cost_of_each_new_date_to_the_cached_line():
    found = cold(366, 366)
    assert found.time_seconds == pytest.approx(WARM_FIXED + WARM_RATE * 366 + NEW_DAY * 366, abs=1)
    assert found.time_seconds > 2 * 941  # the line through the first and the reference run said 941 s
    assert found.time_seconds_again == pytest.approx(WARM_FIXED + WARM_RATE * 366, abs=1)


def test_dates_stepped_through_again_cost_the_cached_rate_only():
    # 2000-2009 after a 2000-2004 spin-up of two loops: 7,307 days, 3,653 of them new dates
    once = cold(REF_DAYS, 3653).time_seconds
    assert once == pytest.approx(WARM_FIXED + WARM_RATE * REF_DAYS + NEW_DAY * 3653, abs=1)
    assert cold(REF_DAYS, None).time_seconds > once  # unknown: every day is a new date


def test_a_draft_whose_spool_nobody_published_counts_building_it():
    # the v2 CONUS snapshot: 10:26 with the published spool downloaded, 9:14 cached; a run that built its own took
    # 17:32 (SLURM 23112745)
    period = {"start": "2000-01-01", "end": "2001-12-31"}
    first = {**FIRST, "period": period, "simulatedDays": 1096, "elapsedWalltime": "10:26"}
    snap = {"simulation": {"recommendedCompute": {"measured": {"first": first, "again": {**first, "elapsedWalltime": "9:14"}}}}}
    published = ce.estimate(snap, ce.DraftShape(1096, distinct_days=731))
    built = ce.estimate(snap, ce.DraftShape(1096, distinct_days=731, new_spool=True))
    assert published.time_seconds == 626
    assert built.time_seconds == pytest.approx(554 + 0.65 * 731, abs=1)
    assert built.time_seconds_again == published.time_seconds_again == 554
    # an entry whose own difference is larger keeps it
    ours = with_again(with_reference())
    assert ce.estimate(ours, ce.DraftShape(366, reference_run_days=REF_DAYS, distinct_days=366, new_spool=True)).time_seconds == cold(366, 366).time_seconds


@pytest.mark.parametrize("parameters, ids, new", [
    ({}, None, False),
    ({"custom_params": {"wbmParam.infiltrFrac": "0.55", "Spinup.Loops": "2", "MT_Code_Name.File_Size": "month"}}, ["b", "a"], False),
    ({"custom_params": {"MT_Precip.Primary": "x.init"}}, None, True),
    ({"custom_params": {"Routing": "LRR"}}, None, True),
    ({}, ["a", "c"], True),
])
def test_what_gives_a_draft_a_spool_of_its_own(parameters, ids, new):
    given = JobParameters(temporal_range_start="2000-01-01", temporal_range_end="2000-12-31", **parameters)
    assert ce.changes_spool(given, ids, ["a", "b"]) is new


def test_the_keys_that_keep_a_spool_are_the_toolkits():
    import ast
    from pathlib import Path

    source = Path(__file__).resolve().parents[3] / "packages/openghm/src/openghm/spool.py"
    tree = ast.parse(source.read_text(encoding="utf-8"))
    value = next(n.value for n in tree.body if isinstance(n, ast.AnnAssign) and getattr(n.target, "id", "") == "STRIPPED_KEYS")
    keys = ast.literal_eval(value)
    assert set(keys) == {"", "MT_Code_Name"}
    assert set(keys[""]) == ce.SPOOL_FREE_KEYS and set(keys["MT_Code_Name"]) == ce.SPOOL_FREE_CODE_NAME_KEYS


def test_the_cold_term_needs_an_again_entry_of_the_same_run():
    line = ce.estimate(with_reference(), ce.DraftShape(366, reference_run_days=REF_DAYS, distinct_days=366))
    assert line.time_seconds == pytest.approx(941, abs=1)
    other = {**AGAIN, "period": {"start": "2000-01-01", "end": "2000-02-29"}}
    assert cold(366, 366, with_again(with_reference(), other)).time_seconds == line.time_seconds


def test_a_draft_no_longer_than_the_measured_run_keeps_its_measured_time():
    assert cold(41, 31).time_seconds == 307
    assert cold(20, 20).time_seconds == 307



def test_a_draft_shorter_than_the_entry_is_not_scaled_down():
    assert ce.estimate(snapshot(), shape(days=10)).time_seconds == 307


def test_a_draft_longer_than_the_entry_scales_its_time_and_not_its_memory():
    found = ce.estimate(snapshot(), shape(days=410))
    assert found.time_seconds == 3070 and found.walltime == job_script.format_slurm_time(5526 + 900)
    assert found.cores == 2


def test_a_walltime_over_one_jobs_limit_is_capped_and_the_run_continues():
    found = ce.estimate(snapshot(), shape(days=41 * 1000))
    assert found.walltime == "96:00:00" and found.capped is True


def test_wyoming_on_the_global_network_adds_the_per_cell_difference():
    found = ce.estimate(snapshot(), shape(network=GLOBAL))
    more = CELLS[GLOBAL] - CELLS[WYOMING]
    assert found.basis == "scaled_network"
    assert found.time_seconds == pytest.approx(307 + 3.7e-5 * more * 41, abs=1)
    # about the 58 min 20 s WBM took on Global, more than an hour once the entry's fixed 5 minutes are in
    assert 3500 < found.time_seconds < 3800
    assert found.memory_bytes == pytest.approx(2638092 * 1024 + 14.3e3 * more, abs=1)
    assert found.cores == 22  # 34.7 GB x 1.25 / 1896 MiB = 21.8
    assert seconds(found.walltime) == pytest.approx(1.8 * found.time_seconds + 900, abs=1)


def test_a_network_smaller_than_the_snapshots_is_never_below_its_own_cost():
    own = ce.estimate(snapshot(), shape())
    smaller = ce.estimate(snapshot(), shape(network=MERRIMACK))
    # it is not "scaled": nothing was raised, the measured run is kept
    assert smaller.basis == "network_not_larger"
    assert (smaller.cores, smaller.walltime, smaller.memory_bytes) == (own.cores, own.walltime, own.memory_bytes)


def test_another_network_whose_cells_are_not_recorded_is_asked_for_as_measured_and_says_so():
    for unknown in (ce.DraftShape(41, None, 67480, False), ce.DraftShape(41, 2302331, None, False)):
        found = ce.estimate(snapshot(), unknown)
        assert found.basis == "network_not_estimated" and found.walltime == "24:13"


def test_post_processing_time_is_added_when_the_run_post_processes():
    snap = snapshot(postProcessingWalltime="2:00")
    assert ce.estimate(snap, shape(), False).walltime == "24:13"
    found = ce.estimate(snap, shape(), True)
    assert found.time_seconds == 307 + 120 and found.walltime == job_script.format_slurm_time(769 + 900)  # ceil(1.8 x 427), and the fetch


def test_the_drafts_own_cores_stand_when_larger_and_never_below_what_memory_needs():
    assert ce.estimate(snapshot(), shape(), draft_cores=8).cores == 8
    assert ce.estimate(snapshot(), shape(), draft_cores=1).cores == 2
    # what memory needs is kept apart from what was asked, so the wizard's "recommended" does not follow what was typed
    assert ce.estimate(snapshot(), shape(), draft_cores=8).needed_cores == 2
    assert ce.estimate(snapshot(), shape(), draft_cores=1).needed_cores == 2


def test_a_snapshot_without_a_measured_first_has_no_estimate():
    assert ce.estimate({"simulation": {"recommendedCompute": {"cores": 4, "walltime": "4:30:00"}}}) is None
    again_only = {"simulation": {"recommendedCompute": {"cores": 4, "walltime": "1:00", "measured": {"again": FIRST}}}}
    assert ce.estimate(again_only) is None
    assert ce.estimate(snapshot(measured={"first": {**FIRST, "maxRss": "lots"}})) is None


def test_maxrss_is_read_in_powers_of_1024_as_sacct_writes_it():
    assert ce.parse_max_rss("2638092K") == 2638092 * 1024
    assert ce.parse_max_rss("35G") == 35 * 1024**3 and ce.parse_max_rss("12") == 12
    assert ce.parse_max_rss("x") is None
    assert ce.format_max_rss(2638092 * 1024 + 1) == "2638093K"


def test_maxrss_of_a_sacct_row_is_the_largest_step_memory():
    row = {"steps": [
        {"tres": {"requested": {"max": [{"type": "cpu", "count": 9}, {"type": "mem", "count": 2 * 1024 * 1024}]}}},
        {"tres": {"consumed": {"max": [{"type": "mem", "count": 4 * 1024 * 1024}]}}},
    ]}
    assert ce.sacct_max_rss(row) == "4096K"
    assert ce.sacct_max_rss({"MaxRSS": "100K"}) == "100K"
    assert ce.sacct_max_rss({"steps": []}) is None and ce.sacct_max_rss(None) is None


# ---- the request ------------------------------------------------------------------------------


def test_resolve_compute_asks_from_the_estimate_when_the_snapshot_measured_a_first_run():
    assert slurm.resolve_compute(SlurmConfig(), snapshot(), False, shape()) == (2, "24:13")
    # without a shape: the snapshot's own run
    assert slurm.resolve_compute(SlurmConfig(), snapshot()) == (2, "24:13")
    assert slurm.resolve_compute(SlurmConfig(cores=6), snapshot(), False, shape())[0] == 6


def test_resolve_compute_keeps_todays_request_without_a_measured_first():
    snap = {"simulation": {"recommendedCompute": {"cores": 8, "walltime": "4:30:00"}}}
    assert slurm.resolve_compute(SlurmConfig(), snap) == (8, "7:00:00")
    assert slurm.resolve_compute(SlurmConfig(cores=2), snap, False, shape()) == (2, "7:00:00")


# ---- a stored draft's shape -------------------------------------------------------------------


class Collection:
    def __init__(self, docs):
        self.docs = docs

    async def find_one(self, query):
        doc = self.docs.get(query["_id"])
        return {"document": doc} if doc else None


class Db:
    def __init__(self, docs):
        self.model_inputs = Collection(docs)


def with_cells(doc: dict) -> dict:
    doc = copy.deepcopy(doc)
    for entry in doc["networks"]:
        for path, cells in CELLS.items():
            if entry["file"].endswith(path.rsplit("/", 1)[-1]):
                entry["cells"] = cells
    return doc


@pytest.fixture
def wyoming(monkeypatch):
    snapshot_id, doc, loaded = snapshot_of("wyoming")
    from app.services import model_parameters

    async def load(snap, sid):
        return loaded

    monkeypatch.setattr(model_parameters, "load", load)
    network_input = with_cells(published("4f39c9fa"))
    ids = {entry["id"]: None for entry in doc["uses"]["modelInputs"]}
    nid = next(i for i in ids if i.startswith("4f39c9fa"))
    return snapshot_id, doc, Db({nid: network_input})


def shape_of(wyoming, **parameters):
    snapshot_id, doc, db = wyoming
    base = job_script.snapshot_defaults(doc).model_dump()
    return asyncio.run(ce.draft_shape(doc, snapshot_id, JobParameters(**{**base, **parameters}), None, db))


ONE_MONTH = {
    "temporal_range_start": "2000-01-01", "temporal_range_end": "2000-01-31",
    "custom_params": {"Spinup.End": "2000-01-10", "Spinup.Loops": "1"},
}


def test_the_days_of_a_draft_are_its_spinup_loops_and_its_run(wyoming):
    assert shape_of(wyoming, **ONE_MONTH).simulated_days == 41  # 10 + 31, as measured
    # the snapshot's own: two loops of 2000-2004 (1827 days) and 2000-2009 (3653)
    assert shape_of(wyoming).simulated_days == 2 * 1827 + 3653


def test_the_new_dates_of_a_draft_are_the_union_of_its_spinup_and_its_run(wyoming):
    assert shape_of(wyoming, **ONE_MONTH).distinct_days == 31  # the spin-up is inside January
    assert shape_of(wyoming).distinct_days == 3653  # 2000-2004 twice, inside 2000-2009
    no_loops = {"custom_params": {"Spinup.Loops": "0"}}
    assert shape_of(wyoming, **no_loops).distinct_days == 3653
    before = {"custom_params": {"Spinup.Start": "1999-01-01", "Spinup.End": "1999-12-31", "Spinup.Loops": "3"}}
    assert shape_of(wyoming, **before).distinct_days == 3653 + 365


def test_the_snapshots_own_run_days_are_the_reference_days(wyoming):
    assert shape_of(wyoming, **ONE_MONTH).reference_run_days == REF_DAYS
    assert shape_of(wyoming).reference_run_days == REF_DAYS


def test_a_one_month_wyoming_draft_asks_for_minutes(wyoming):
    _, doc, _ = wyoming
    found = shape_of(wyoming, **ONE_MONTH)
    assert slurm.resolve_compute(SlurmConfig(), doc, False, found) == (2, "24:13")
    assert found.same_network is True


@pytest.mark.parametrize("network,cells", [(GLOBAL, 2302331), (MERRIMACK, 154)])
def test_the_network_a_draft_chooses_brings_its_cells(wyoming, network, cells):
    found = shape_of(wyoming, **{**ONE_MONTH, "custom_params": {**ONE_MONTH["custom_params"], "Network": network}})
    assert (found.cells, found.snapshot_cells, found.same_network) == (cells, 67480, False)


def test_a_network_the_model_input_does_not_describe_is_not_estimated(wyoming):
    found = shape_of(wyoming, **{**ONE_MONTH, "custom_params": {**ONE_MONTH["custom_params"], "Network": "/wbm/data/network/x.asc"}})
    assert found.cells is None
    assert ce.estimate(wyoming[1], found).basis == "network_not_estimated"


# ---- publish ----------------------------------------------------------------------------------


def composed(run, **job_changes):
    return publish.compose_metadata(
        base=copy.deepcopy(BASE), job=publish_job(**job_changes), about=copy.deepcopy(ABOUT),
        snapshot_id=NEW_ID, now=NOW, site_url=SITE, cores=4, run=run,
    )


def test_a_published_snapshot_carries_its_runs_entry_not_the_bases_numbers():
    doc = composed(publish.RunFacts(366, "1048576K", first=True))
    OpenGHMSnapshotMetadata.model_validate(doc)
    compute = doc["simulation"]["recommendedCompute"]
    assert compute["measured"] == {"first": {
        "period": {"start": "2000-01-01", "end": "2000-12-31"}, "simulatedDays": 366, "cores": 4,
        "elapsedWalltime": "12:47", "maxRss": "1048576K", "slurmJobId": "21094200",
    }}
    # 1 GiB x 1.25 / 1896 MiB: one core; the walltime is the run's own elapsed time
    assert (compute["cores"], compute["walltime"]) == (1, "12:47")
    assert compute != BASE["simulation"]["recommendedCompute"]


def test_a_run_that_linked_its_spool_is_filed_under_again():
    compute = composed(publish.RunFacts(366, "1048576K", first=False))["simulation"]["recommendedCompute"]
    assert set(compute["measured"]) == {"again"}


def test_an_again_run_keeps_the_first_run_estimate_it_was_submitted_with():
    entry = {"period": {"start": "2000-01-01", "end": "2000-01-31"}, "simulatedDays": 41, "cores": 4,
             "elapsedWalltime": "2:55", "maxRss": "2130064K", "slurmJobId": "22370486.1"}
    # asked 24:13 (1.8 x the first-run estimate 5:07, and 15 minutes): the recommendation is not below 5:07
    assert publish.run_compute({}, entry, False, "24:13")["walltime"] == "5:08"
    # a first run, or a job whose asked walltime is not known, records its own elapsed time
    assert publish.run_compute({}, entry, True, "24:13")["walltime"] == "2:55"
    assert publish.run_compute({}, entry, False, None)["walltime"] == "2:55"
    # an again run longer than its estimate keeps its own time
    assert publish.run_compute({}, entry, False, "3:00")["walltime"] == "2:55"


def test_the_bases_post_processing_walltime_is_kept():
    base = copy.deepcopy(BASE)
    base["simulation"]["recommendedCompute"]["postProcessingWalltime"] = "3:00"
    doc = publish.compose_metadata(
        base=base, job=publish_job(), about=copy.deepcopy(ABOUT), snapshot_id=NEW_ID, now=NOW, site_url=SITE,
        cores=4, run=publish.RunFacts(366, "1048576K"),
    )
    assert doc["simulation"]["recommendedCompute"]["postProcessingWalltime"] == "3:00"


@pytest.mark.parametrize("run", [None, publish.RunFacts(366, None), publish.RunFacts(None, "1048576K")])
def test_a_run_whose_memory_or_days_are_not_known_keeps_the_bases_numbers(run):
    assert composed(run)["simulation"]["recommendedCompute"] == BASE["simulation"]["recommendedCompute"]


def test_a_run_with_no_end_time_keeps_the_bases_numbers():
    doc = composed(publish.RunFacts(366, "1048576K"), slurm_end=None)
    assert doc["simulation"]["recommendedCompute"] == BASE["simulation"]["recommendedCompute"]


# ---- the API the wizard reads -----------------------------------------------------------------


def test_the_checks_carry_the_estimate_the_wizard_shows(api, db, snapshots):
    from test_job_checks import ask

    body = ask(api, db, snapshots, "wyoming", temporal_range_end="2000-01-31").json()["compute"]
    assert set(body) == {
        "cores", "needed_cores", "walltime", "walltime_seconds", "estimated_seconds", "estimated_seconds_again", "memory_bytes", "basis",
        "simulated_days", "reference_days", "capped", "reference",
    }
    assert body["basis"] == "measured" and body["reference"]["slurmJobId"] == "22370486.0"
    assert body["walltime_seconds"] == seconds(body["walltime"]) and body["cores"] >= 2


def test_the_sweep_records_the_jobs_peak_memory_from_its_sacct_row():
    from slurmly.models import JobInfo

    row = {"steps": [{"tres": {"requested": {"max": [{"type": "mem", "count": 3 * 1024 * 1024}]}}}]}
    info = JobInfo(slurm_job_id="1", lifecycle="succeeded", source="sacct", end_time="2026-11-24T10:00:00Z", raw=row)
    assert slurm._sacct_end_fields(info, {})["slurm_max_rss"] == "3072K"
    assert "slurm_max_rss" not in slurm._sacct_end_fields(info, {"slurm_max_rss": "1K"})


def test_a_publish_reads_the_runs_first_flag_and_largest_memory_over_its_jobs(monkeypatch):
    from app.api.v1 import jobs as jobs_router

    async def fake_shape(*args):
        return ce.DraftShape(41)

    monkeypatch.setattr(ce, "draft_shape", fake_shape)
    doc = {
        "dataset_id": "d", "parameters": {"temporal_range_start": "2000-01-01", "temporal_range_end": "2000-01-31", "variables": []}, "slurm_max_rss": "2000K",
        "previous_jobs": [{"slurm_max_rss": "9000K"}, {}], "outcome": {"spool_first": False},
    }
    found = asyncio.run(jobs_router._run_facts(doc, {}))
    assert (found.simulated_days, found.max_rss, found.first) == (41, "9000K", False)
    # absent counts as first
    found = asyncio.run(jobs_router._run_facts({**doc, "outcome": {}, "previous_jobs": []}, {}))
    assert (found.max_rss, found.first) == ("2000K", True)


# ---- a draft that starts from a WBM code version: the estimate from cells (ADR 0050 section 5) --------


GLOBAL_CELLS, WYOMING_CELLS = 2302331, 67480


def test_the_module_free_constants_reproduce_the_runs_they_were_measured_on():
    month = 30
    wyoming = ce.estimate_from_cells(ce.CodeShape(month, WYOMING_CELLS))
    # measured: 28 s; 967 MB MaxRSS (SLURM 22423480)
    assert wyoming.time_seconds == math.ceil(18 + 5.0e-6 * WYOMING_CELLS * month) == 29
    assert abs(wyoming.memory_bytes - 0.97e9) < 0.05e9
    whole = ce.estimate_from_cells(ce.CodeShape(month, GLOBAL_CELLS))
    # measured: 5 min 55 s (22.1.1) and 5 min 29 s (23.9.0); 10.0 GB. The memory is over-asked, never under.
    assert abs(whole.time_seconds - 355) < 15 and 329 <= whole.time_seconds
    assert whole.memory_bytes == math.ceil(0.7e9 + 4.0e3 * GLOBAL_CELLS)
    assert 9.89e9 <= whole.memory_bytes <= 10.9e9      # 9.89 GB measured (SLURM 22424233): over-asked a little, never under
    assert whole.basis == "cells" and whole.entry == {} and whole.cells == GLOBAL_CELLS and whole.modules == ()


def test_the_request_is_the_rule_of_adr_0048_over_the_cells_figures():
    found = ce.estimate_from_cells(ce.CodeShape(30, GLOBAL_CELLS))
    # cores for 1.25 x the memory at 1896 MiB each; 1.8 x the time as the walltime
    assert found.cores == math.ceil(1.25 * found.memory_bytes / (1896 * MIB)) == 7
    # the 1.8 applies to the time before it is rounded up to the whole second `time_seconds` shows
    raw = ce.CELLS_FIXED_SECONDS + ce.CELLS_SECONDS_PER_CELL_DAY * GLOBAL_CELLS * 30
    assert job_script.parse_slurm_time(found.walltime) == math.ceil(1.8 * raw) + job_script.FETCH_ALLOWANCE_SECONDS == 1555
    assert found.capped is False and found.over_memory is False
    assert found.simulated_days == found.reference_days == 30
    assert found.time_seconds_again is None and found.walltime_again is None


def test_the_drafts_own_cores_are_kept_when_larger():
    assert ce.estimate_from_cells(ce.CodeShape(30, WYOMING_CELLS), draft_cores=16).cores == 16
    assert ce.estimate_from_cells(ce.CodeShape(30, WYOMING_CELLS), draft_cores=16).needed_cores == ce.estimate_from_cells(ce.CodeShape(30, WYOMING_CELLS)).cores
    assert ce.estimate_from_cells(ce.CodeShape(30, GLOBAL_CELLS), draft_cores=2).cores == 7


def test_time_grows_with_days_and_cells_and_a_year_has_a_start_up_cost_once():
    one = ce.estimate_from_cells(ce.CodeShape(1, 100_000)).time_seconds
    ten = ce.estimate_from_cells(ce.CodeShape(10, 100_000)).time_seconds
    assert one == math.ceil(ce.CELLS_FIXED_SECONDS + 5.0e-6 * 100_000)
    assert ten - one == pytest.approx(5.0e-6 * 100_000 * 9, abs=1)
    assert ce.estimate_from_cells(ce.CodeShape(10, 200_000)).time_seconds > ten


def test_a_module_on_adds_adr_0048s_difference_to_the_per_cell_figures():
    plain = ce.estimate_from_cells(ce.CodeShape(30, GLOBAL_CELLS))
    with_module = ce.estimate_from_cells(ce.CodeShape(30, GLOBAL_CELLS, ("Reservoirs",)))
    assert with_module.modules == ("Reservoirs",)
    assert with_module.time_seconds == math.ceil(18 + ce.SECONDS_PER_CELL_DAY * GLOBAL_CELLS * 30)
    assert with_module.memory_bytes == math.ceil(0.7e9 + ce.BYTES_PER_CELL * GLOBAL_CELLS)
    assert with_module.time_seconds > 5 * plain.time_seconds and with_module.cores > plain.cores
    # the time of one module or several: the difference is added once
    assert ce.estimate_from_cells(ce.CodeShape(30, GLOBAL_CELLS, ("Reservoirs", "Glaciers"))).time_seconds == with_module.time_seconds
    # Reservoirs has no memory term of its own: the unmeasured bound, said in the notes
    assert with_module.memory_notes == ("A module that is on has not been measured yet, so its memory and time are upper bounds.",)
    # two unmeasured modules add the bound once
    two = ce.estimate_from_cells(ce.CodeShape(30, GLOBAL_CELLS, ("Reservoirs", "openWaterEvap")))
    assert two.memory_bytes == with_module.memory_bytes


GLOBAL_PIXELS, WYOMING_PIXELS = 4320 * 1740, 551 * 288
GB = 1e9


def _memory(cells, modules, pixels=None, polygons=None):
    return ce.estimate_from_cells(ce.CodeShape(31, cells, tuple(modules), pixels, polygons)).memory_bytes


def test_irrigation_and_glaciers_add_a_term_per_network_cell():
    base = _memory(GLOBAL_CELLS, ())
    assert _memory(GLOBAL_CELLS, ("Irrigation",)) - base == pytest.approx(2.7e3 * GLOBAL_CELLS, abs=1)
    assert _memory(GLOBAL_CELLS, ("Glaciers",)) - base == pytest.approx(0.27e3 * GLOBAL_CELLS, abs=1)
    assert ce.estimate_from_cells(ce.CodeShape(31, GLOBAL_CELLS, ("Glaciers", "Irrigation"))).memory_notes == ()


def test_global_glaciers_only_and_irrigation_only_lie_just_above_what_was_measured():
    # SLURM 22585042 (10,264,560K) and 22579973 (15,661,648K)
    for modules, measured in ((("Glaciers",), 10264560 * 1024), (("Irrigation",), 15661648 * 1024)):
        found = _memory(GLOBAL_CELLS, modules)
        assert measured <= found <= 1.10 * measured


def test_runoff_mask_is_pixels_times_polygons_times_bytes_and_not_cells():
    base = _memory(GLOBAL_CELLS, ())
    one = _memory(GLOBAL_CELLS, ("Runoff_mask",), GLOBAL_PIXELS, 52)
    assert one - base == pytest.approx(ce.RUNOFF_MASK_BYTES_PER_PIXEL_POLYGON * GLOBAL_PIXELS * 52, abs=1)
    # twice the polygons or the pixels, twice the term; the network's cells do not enter it
    assert _memory(GLOBAL_CELLS, ("Runoff_mask",), GLOBAL_PIXELS, 104) - base == pytest.approx(2 * (one - base), abs=2)
    assert _memory(GLOBAL_CELLS, ("Runoff_mask",), 2 * GLOBAL_PIXELS, 52) - base == pytest.approx(2 * (one - base), abs=2)
    assert _memory(10_000, ("Runoff_mask",), GLOBAL_PIXELS, 52) - _memory(10_000, ()) == pytest.approx(one - base, abs=1)
    assert ce.estimate_from_cells(ce.CodeShape(31, GLOBAL_CELLS, ("Runoff_mask",), GLOBAL_PIXELS, 52)).memory_notes == ()


def test_runoff_mask_falls_back_to_a_conservative_count_and_says_so():
    base = _memory(GLOBAL_CELLS, ())
    found = ce.estimate_from_cells(ce.CodeShape(31, WYOMING_CELLS, ("Runoff_mask",)))
    term = ce.RUNOFF_MASK_BYTES_PER_PIXEL_POLYGON * ce.RUNOFF_MASK_FALLBACK_PIXELS * ce.RUNOFF_MASK_FALLBACK_POLYGONS
    assert found.memory_bytes == pytest.approx(_memory(WYOMING_CELLS, ()) + term, abs=1)
    assert len(found.memory_notes) == 2 and "pixels" in found.memory_notes[0] and "polygons" in found.memory_notes[1]
    only_polygons = ce.estimate_from_cells(ce.CodeShape(31, WYOMING_CELLS, ("Runoff_mask",), WYOMING_PIXELS, None))
    assert len(only_polygons.memory_notes) == 1 and "polygons" in only_polygons.memory_notes[0]
    only_pixels = ce.estimate_from_cells(ce.CodeShape(31, WYOMING_CELLS, ("Runoff_mask",), None, 52))
    assert len(only_pixels.memory_notes) == 1 and "pixels" in only_pixels.memory_notes[0]
    assert found.memory_bytes > _memory(WYOMING_CELLS, ("Runoff_mask",), WYOMING_PIXELS, 52)


def test_the_three_module_global_run_is_estimated_at_least_as_high_as_measured():
    # SLURM 22579798: 40,932,936K = 41.91 GB
    found = _memory(GLOBAL_CELLS, ("Glaciers", "Runoff_mask", "Irrigation"), GLOBAL_PIXELS, 52)
    assert 40932936 * 1024 <= found <= 1.10 * 40932936 * 1024


@pytest.mark.parametrize(
    "modules, measured_kib",
    [
        ((), 484724),
        (("Glaciers",), 707576),
        (("Runoff_mask",), 912844),
        (("Glaciers", "Runoff_mask"), 908788),
        (("Irrigation",), 625724),
    ],
)
def test_wyoming_runs_are_never_under_estimated(modules, measured_kib):
    # 52 polygons: the attribute file's rows are an upper bound of the 42 inside Wyoming's box
    assert _memory(WYOMING_CELLS, modules, WYOMING_PIXELS, 52) >= measured_kib * 1024


def test_a_long_run_is_capped_at_one_jobs_limit_and_not_at_the_run_limit():
    found = ce.estimate_from_cells(ce.CodeShape(365 * 40, GLOBAL_CELLS, ("Reservoirs",)))
    assert found.capped is True
    assert job_script.parse_slurm_time(found.walltime) == 96 * 3600
    assert found.time_seconds > 14 * 24 * 3600  # the submit refuses it by this figure


def test_a_run_that_needs_more_memory_than_a_job_can_have_says_so():
    assert ce.estimate_from_cells(ce.CodeShape(30, 70_000_000)).over_memory is True
    assert ce.estimate_from_cells(ce.CodeShape(30, 70_000_000)).cores == 128
    assert ce.estimate_from_cells(ce.CodeShape(30, GLOBAL_CELLS)).over_memory is False


@pytest.mark.parametrize("shape", [ce.CodeShape(None, 1000), ce.CodeShape(30, None), ce.CodeShape(0, 1000), ce.CodeShape(30, 0), ce.CodeShape()])
def test_a_run_whose_days_or_cells_are_unknown_has_no_estimate(shape):
    assert ce.estimate_from_cells(shape) is None


def test_the_walltime_leaves_room_for_the_cold_fetch_a_code_basis_job_does_first():
    # SLURM 22423362 (2026-11-26) fetched 485 MB of code in the job and was out of its 1 minute
    found = ce.estimate_from_cells(ce.CodeShape(31, WYOMING_CELLS))
    assert found.time_seconds == 29                      # WBM's own time, without the fetch
    assert job_script.parse_slurm_time(found.walltime) >= 15 * 60


# ---- the run's disk (ADR 0058) ---------------------------------------------------------------


def storage_of(wyoming, **parameters):
    from app.services import run_storage

    snapshot_id, doc, db = wyoming
    base = job_script.snapshot_defaults(doc).model_dump()
    return asyncio.run(run_storage.snapshot_estimate(doc, snapshot_id, JobParameters(**{**base, **parameters}), None, db))


def test_a_drafts_storage_counts_its_run_days_not_its_spinup(wyoming):
    found = storage_of(wyoming)
    assert found.days == 3653 and found.cells == 67480  # the snapshot's own run, its own network
    assert found.daily_variables >= 1


def test_a_month_on_another_network_is_sized_by_that_networks_cells(wyoming):
    own = storage_of(wyoming, **ONE_MONTH)
    glob = storage_of(wyoming, **{**ONE_MONTH, "custom_params": {**ONE_MONTH["custom_params"], "Network": GLOBAL}})
    assert (own.days, glob.days) == (31, 31)
    assert glob.cells == 2302331 and own.cells == 67480
    assert glob.bytes > 30 * own.bytes  # cells 34 times as many


def test_fewer_variables_and_fewer_days_cost_less(wyoming):
    base = storage_of(wyoming, **ONE_MONTH)
    fewer = storage_of(wyoming, **{**ONE_MONTH, "variables": ["runoff", "discharge"]})
    assert fewer.daily_variables == 2 < base.daily_variables  # the snapshot writes 54
    assert fewer.bytes < base.bytes and fewer.files < base.files
    assert storage_of(wyoming).bytes > base.bytes


def test_a_network_the_model_input_does_not_describe_has_no_storage_estimate(wyoming):
    found = storage_of(wyoming, **{**ONE_MONTH, "custom_params": {**ONE_MONTH["custom_params"], "Network": "/wbm/data/network/x.asc"}})
    assert found is None


# ---- where the Runoff_mask figures come from ------------------------------------------------------


def _entry(west, east, south, north, value=5, unit="arc-minute"):
    return {
        "file": "network/x.tif",
        "spatialCoverage": {"westlimit": west, "eastlimit": east, "southlimit": south, "northlimit": north, "units": "Decimal degrees", "projection": "EPSG:4326"},
        "resolution": {"value": value, "unit": unit},
    }


def test_the_pixels_of_a_network_entry_are_its_box_over_its_resolution():
    assert ce._pixels_of_entry(_entry(-180, 180, -60, 85)) == GLOBAL_PIXELS
    assert ce._pixels_of_entry(_entry(-123.75, -77.8333, 28.9167, 52.9167)) == WYOMING_PIXELS
    assert ce._pixels_of_entry(_entry(-180, 180, -60, 85, 300, "arc-second")) == GLOBAL_PIXELS
    assert ce._pixels_of_entry({"file": "x"}) is None and ce._pixels_of_entry(None) is None


class _Run:
    values = {"Runoff_mask": {"attFile": "/wbm/data/masks/state.txt"}}


def _patch_files(monkeypatch, rows, grid=None):
    from app.wbm_init import model_input, raster_grid, table_header

    async def source_of(*_a, **_k):
        return model_input.Source("", ("mi",))

    async def count_rows(location):
        return rows

    async def grid_of(location):
        return grid

    monkeypatch.setattr(model_input, "source_of", source_of)
    monkeypatch.setattr(model_input, "locate", lambda source, path, **k: model_input.Location("model-inputs", "mi", path.split("/wbm/data/")[-1]))
    monkeypatch.setattr(table_header, "count_rows", count_rows)
    monkeypatch.setattr(raster_grid, "grid", grid_of)


def test_the_polygons_are_the_tables_data_rows_plus_unknown_and_the_pixels_come_from_networks(monkeypatch):
    _patch_files(monkeypatch, 51)
    documents = {"mi": {"networks": [_entry(-180, 180, -60, 85)]}}
    documents["mi"]["networks"][0]["file"] = "network/05min_flwdir.tif"
    assert asyncio.run(ce._runoff_mask_shape(_Run, "/wbm/data/network/05min_flwdir.tif", ["mi"], documents)) == (GLOBAL_PIXELS, 52)


def test_without_networks_pixels_the_rasters_own_extent_and_cell_size_are_used(monkeypatch):
    from app.wbm_init import raster_grid

    cell = 5 / 60
    grid = raster_grid.Grid(raster_grid.CellSize(cell, cell), raster_grid.Extent(-180, 180, -60, 85))
    _patch_files(monkeypatch, None, grid)
    assert asyncio.run(ce._runoff_mask_shape(_Run, "/wbm/data/network/05min_flwdir.tif", ["mi"], {"mi": {}})) == (GLOBAL_PIXELS, None)


def test_a_table_longer_than_what_is_read_or_absent_has_no_count():
    from app.wbm_init import table_header, model_input
    from app.services import tree_browse

    head = b"ID\tName\n" + b"".join(b"%d\ts%d\n" % (i, i) for i in range(51)) + b"\n"
    loc = model_input.Location("model-inputs", "mi-count", "masks/state.txt")

    async def whole(*_a):
        return head, len(head)

    async def cut(*_a):
        return head, len(head) + 1

    async def missing(*_a):
        raise tree_browse.PathNotFound("x")

    for read, expected in ((whole, 51), (cut, None), (missing, None)):
        model_input._headers.clear()
        orig = tree_browse.read_range
        tree_browse.read_range = read
        try:
            assert asyncio.run(table_header.count_rows(loc)) == expected
        finally:
            tree_browse.read_range = orig


def _time(cells, modules, pixels=None, polygons=None, days=31):
    return ce.estimate_from_cells(ce.CodeShape(days, cells, modules, pixels, polygons)).time_seconds


def test_measured_modules_time_lies_near_the_global_and_wyoming_runs():
    # WBM seconds: the SLURM job's elapsed less the module-free run's overhead (Global 57 s, Wyoming 69 s)
    glob = {(): 389, ("Glaciers",): 342, ("Irrigation",): 882, ("Runoff_mask",): 929,
            ("Glaciers", "Runoff_mask", "Irrigation"): 1560}
    for modules, measured in glob.items():
        found = _time(GLOBAL_CELLS, modules, GLOBAL_PIXELS, 52)
        assert 0.9 * measured <= found <= 1.3 * measured, (modules, found, measured)
    # Wyoming, Irrigation: 185 s job less 69 s
    assert 0.9 * 116 <= _time(WYOMING_CELLS, ("Irrigation",)) <= 1.3 * 116


def test_runoff_mask_time_is_pixels_times_polygons_times_days():
    base = _time(GLOBAL_CELLS, ())
    one = _time(GLOBAL_CELLS, ("Runoff_mask",), GLOBAL_PIXELS, 52)
    assert one - base == pytest.approx(ce.RUNOFF_MASK_SECONDS_PER_PIXEL_POLYGON_DAY * GLOBAL_PIXELS * 52 * 31, abs=1)
    assert _time(GLOBAL_CELLS, ("Runoff_mask",), GLOBAL_PIXELS, 104) - base == pytest.approx(2 * (one - base), abs=2)


def test_an_unmeasured_module_keeps_the_old_time_bound_once():
    plain = _time(GLOBAL_CELLS, (), days=30)
    bound = ce.MODULES_SECONDS_PER_CELL_DAY * GLOBAL_CELLS * 30
    assert _time(GLOBAL_CELLS, ("Reservoirs",), days=30) - plain == pytest.approx(bound, abs=1)
    assert _time(GLOBAL_CELLS, ("Reservoirs", "openWaterEvap"), days=30) - plain == pytest.approx(bound, abs=1)
