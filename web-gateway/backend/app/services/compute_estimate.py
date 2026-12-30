"""What a draft asks SLURM for, estimated from what runs of its snapshot measured (ADR 0048).

The snapshot's `simulation.recommendedCompute.measured.first` is one run on Anvil: the days it
simulated (`D`), its elapsed time (`E`), its peak memory (`M`), on the snapshot's own river
network (`C` cells). A draft simulates `d` days on a network of `c` cells:

    time    T = time_for(d) + max(0, SECONDS_PER_CELL_DAY * (c - C) * d)
    memory  R = M + max(0, BYTES_PER_CELL * (c - C))

where `time_for(d)` is `E` for `d <= D`. A one-month run carries a large fixed start-up cost, so
beyond `D` the snapshot's own reference run (`runtime.execution.elapsedWalltime` `E_ref` over its
`D_ref` simulated days, with `D_ref > D` and `E_ref > E`) is the second point of a line: per-day
rate `p = (E_ref - E) / (D_ref - D)`, fixed cost `F = max(0, E - p * D)`, `time_for(d) = F + p * d`.
Without that second point it is `E * d / D`. That line is a cached rate (the reference run reads
its later spin-up loops from the spool its first pass built), so with a `measured.again` entry of
the same period a first run is at least the same line through `again` plus `(E - E_again) / u_e`
for each of the draft's `u` new dates (`_cold_seconds`), and a draft whose inputs nobody has published as spool
counts at least `BUILD_SECONDS_PER_NEW_DATE` for each.

and a run that post-processes adds the snapshot's `postProcessingWalltime` to `T`. The request is
`cores = max(1, ceil(1.25 * R / 1896 MiB))` (the draft's own cores when set and larger) and a
walltime of `TIME_HEADROOM * T` (1.8) plus `job_script.FETCH_ALLOWANCE_SECONDS`, at most one job's limit; a run that needs longer continues in a next job
(ADR 0037), which `slurm.build_continuation_spec` asks for from what the first submit stored.

A draft that starts from a WBM code version has no snapshot and no measured run (ADR 0050 section 5):
`estimate_from_cells` costs it from the cells of its network, its simulated days and the modules it
switches on, with constants measured on module-free runs. `code_shape` gathers those three.

Nothing here but `code_shape` reads a file or the network: `estimate` is a function of the snapshot document and a
`DraftShape`, `estimate_from_cells` of a `CodeShape`. `draft_shape` and `code_shape` gather the shape of a
stored draft.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import date
from typing import Any, Literal, Mapping, Sequence

from app.models.job import MAX_CORES, MAX_WALLTIME_SECONDS
from app.services import job_script

# Every constant below was measured on WBM 22.1.1 and 23.9.0, and holds for WBM 26.10.0 within the
# headrooms: its code-basis runs through the gateway (toolkit 4d5c0bb, 2026-11-27) took, against the
# cells estimate, Global 31 days 7 cores 389 s WBM / 10.3 GB MaxRSS (estimate 375 s / 9.9 GB, SLURM
# 22437593), Wyoming 366 days 180 s / 0.50 GB (142 s / 0.97 GB, SLURM 22437494) and Wyoming 31 days
# 17 s / 0.50 GB (29 s, SLURM 22437414). Nothing here is specific to a version.
#: What WBM 22.1.1, in the water-tracking configuration, costs per cell more than a smaller
#: network, measured with toolkit 681cadb on Anvil (2026-11-23) over 41 simulated days:
#: Wyoming (67,480 cells, SLURM 22370486, WBM 3 min 21 s, `wbm.pl` 2.0 GB) against Global
#: (2,302,331 cells, SLURM 22367937, WBM 58 min 20 s, `wbm.pl` 34.0 GB), 2,234,851 cells apart.
#: Merrimack (154 cells) lies below the line, so a difference is never taken below zero.
#: Seconds more per cell and simulated day: 3,346 s / 2,234,851 cells / 41 days = 3.7e-5.
SECONDS_PER_CELL_DAY = 3.7e-5
#: Bytes more per cell: (34.0 GB - 2.0 GB) / 2,234,851 = 14.3 KB, with KB = 1000 bytes.
BYTES_PER_CELL = 14.3e3
#: What building one new date's spool takes at least, in seconds, when nobody has published the draft's inputs as WBM
#: spool: `measured.first` may be a run that downloaded a published one, which costs far less. Measured on the v2 CONUS
#: snapshot (186,615 cells, precipitation and temperature a day, 731 dates): 331 s more than the cached run on
#: 2026-10 (SLURM 21652124 against 21652123) and about 470 s on 2026-12-30 (SLURM 23112745), taken as 0.65 s a date.
#: A larger network or more daily datasets cost more; the entry's own difference is used where it is the larger.
BUILD_SECONDS_PER_NEW_DATE = 0.65
#: The init's top-level keys that leave a run on its snapshot's spool: the toolkit's `spool.STRIPPED_KEYS` and spin-up
#: keys (a test holds the two together). `MT_Code_Name` only for these of its keys.
SPOOL_FREE_KEYS = frozenset({"ID", "Comment", "Project", "Output_dir", "Output_vars", "PostProcessing", "spool_dir", "wbmParam"})
SPOOL_FREE_CODE_NAME_KEYS = frozenset({"MT_ID", "Output_dir", "Run_Start", "Run_End", "File_Size", "spool_dir"})
#: Anvil's `shared` partition grants at most this much memory with each core.
MEMORY_PER_CORE_BYTES = 1896 * 1024 * 1024
MEMORY_HEADROOM = 1.25
#: The walltime asked is the estimate times this. The same run on the same `shared` nodes (identical hardware) steps
#: up to about 1.6 times slower when its node is busy: a one-year first run of Wyoming went 7.5 to 9.8 s a day on five
#: nodes on 2026-12-15, and the 41-day run measured 5:07 on 2026-11-23 took 6:45 on 2026-12-16 (SLURM 22767544.0).
#: 1.5 left those on the busier nodes short of their walltime.
TIME_HEADROOM = 1.8

#: A code-basis run (ADR 0050 section 5), measured on Anvil on 2026-11-25 (toolkit 681cadb,
#: `ops/anvil/param-tests/code-basis/`), one month, no module, cold spool. Global network (2.3 million
#: cells, 26 cores asked): WBM 22.1.1 5 min 55 s and 10.0 GB MaxRSS, WBM 23.9.0 5 min 29 s and 9.9 GB;
#: Wyoming (67,480 cells): 28 s and about 2 GB. Seconds per cell and simulated day, and bytes per cell:
CELLS_SECONDS_PER_CELL_DAY = 5.0e-6
CELLS_BYTES_PER_CELL = 4.0e3
#: What does not grow with the network. The time: Wyoming's 28 s less its 67,480 x 30 x 5.0e-6 = 10 s; the
#: line lands within 3 s of both runs. The memory was refitted on 2026-11-26 to the first two runs through
#: the gateway (batch-step MaxRSS: Wyoming, WBM 22.1.1, 31 days, 2 cores: 967 MB, SLURM 22423480; Global,
#: WBM 23.9.0-r1, 31 days, 8 cores: 9.89 GB, SLURM 22424233): the line through them is 0.70 GB + 3.99 KB per
#: cell. (The earlier 1.7 GB base came from `wbm.pl` of a tracking run and over-asked a small network about
#: 2x; the headroom of `MEMORY_HEADROOM` comes on top.)
CELLS_FIXED_SECONDS = 18
CELLS_BASE_BYTES = 0.7e9
#: A module the draft switches on costs what ADR 0048's constants say of the tracking configuration,
#: less the module-free ones above: the time of a module with no term of its own below (`MODULE_SECONDS_PER_CELL_DAY`)
#: is that whole difference, added once for all such modules (an upper bound: it over-estimated the measured modules
#: 1.6 to 6.7 times on Global).
MODULES_SECONDS_PER_CELL_DAY = SECONDS_PER_CELL_DAY - CELLS_SECONDS_PER_CELL_DAY
#: The memory of a module that has no term of its own below (Reservoirs, openWaterEvap, Impervious,
#: LandCover, ...): not measured, so one or more such modules on add ADR 0048's whole difference per cell once,
#: an upper bound until a measurement of each says otherwise.
MODULES_BYTES_PER_CELL = BYTES_PER_CELL - CELLS_BYTES_PER_CELL
#: The modules with measured memory terms (init keys, `Node.path`), WBM 26.10.0, batch-step MaxRSS of runs through the
#: gateway (toolkit 3012e74, 31 days, `05min_flwdir.tif`). Global is 2,302,331 cells in a 4320 x 1740 = 7,516,800 pixel box,
#: Wyoming 67,480 cells in a 551 x 288 = 158,688 pixel box. Measured:
#:
#:   Global    none 10,079,392K = 10.32 GB (SLURM 22437593); Glaciers 10,264,560K = 10.51 GB (22585042);
#:             Irrigation 15,661,648K = 16.04 GB (22579973); Glaciers + Runoff_mask + Irrigation 40,932,936K =
#:             41.91 GB (22579798)
#:   Wyoming   none 484,724K (22437414); Glaciers 707,576K (22442834); Runoff_mask 912,844K (22443040);
#:             Glaciers + Runoff_mask 908,788K (22443133); Irrigation 625,724K (22443974)
#:
#: Each term is fitted so that the estimate (module-free line `CELLS_BASE_BYTES + CELLS_BYTES_PER_CELL * cells`, which is 9.91 GB
#: on Global, 0.41 GB under its measured 10.32 GB, plus the terms) lies at or just above the measurement on Global:
#:
#: Irrigation, bytes per network cell: Global (16.04 - 9.91) GB / 2,302,331 cells = 2.66 KB, taken as 2.7 KB (+0.5%).
#: Measured as a difference of the runs themselves it is (16.04 - 10.32) GB / 2,302,331 = 2.48 KB; Wyoming's
#: (625,724K - 484,724K) / 67,480 = 2.1 KB. Wyoming is over-estimated (1.15 GB against 0.64 GB).
#: Glaciers, bytes per network cell: Global (10.51 - 9.91) GB / 2,302,331 = 0.26 KB, taken as 0.27 KB (+0.2%). The run's own
#: difference is only (10.51 - 10.32) GB = 0.19 GB, 82 B per cell; Wyoming's 0.23 GB is about 3.4 KB per cell, so the
#: cost looks mostly fixed (about 0.2 GB): the per-cell form covers Global to within 0.2% and Wyoming (1.0 GB against 0.72 GB).
MODULE_BYTES_PER_CELL: Mapping[str, float] = {"Irrigation": 2.7e3, "Glaciers": 0.27e3}
#: Runoff_mask (init key `Runoff_mask`, the polygon form) builds one full-grid double layer for each polygon of its mask
#: (the IDs in the mask raster and the attribute file, plus "Unknown"), stacked as a 3-D piddle, and holds about 7 copies
#: of that (`wbm.pl` `runoffMask_init` near 5137 and 1151-1156). Its memory is `pixels x polygons x bytes` of the network's
#: grid box, not of its cells. Fit on Global: 41.91 GB (Glaciers + Runoff_mask + Irrigation, SLURM 22579798) less the three
#: other terms of the line above (9.91 + 6.22 + 0.62 GB) is 25.2 GB at the least, over 7,516,800 pixels x 52 polygons
#: (`masks/state.txt`: 51 data rows plus "Unknown") = 64 B; the runs' own differences give 65.7 B (41.91 - 10.32 - 5.72 - 0.19
#: = 25.7 GB). Taken as 68 B: WBM's own count is about 66 B, plus the 3% the module-free line falls short of Global.
#: Wyoming (SLURM 22443040, +0.43 GB over its none run) implies about 42 polygons inside its box; the attribute file's rows
#: are an upper bound, which is wanted.
RUNOFF_MASK_BYTES_PER_PIXEL_POLYGON = 68.0
#: The time of the measured modules, from the same runs (2026-12-06 and 07). Only the SLURM job's elapsed time is on
#: record for most, so WBM's own time is taken as that less the job's overhead of the module-free run of the same network
#: (Global 446 s job, 389 s WBM: 57 s; Wyoming 86 s job, 17 s WBM: 69 s). WBM seconds more than the module-free run, 31 days:
#:
#:   Global    Glaciers 399 s job (none); Irrigation 939 s job, +493 s; Runoff_mask 986 s job, +540 s;
#:             Glaciers + Runoff_mask + Irrigation 1,617 s job, +1,171 s
#:   Wyoming   Glaciers 79 s job, Runoff_mask 71 s, both 83 s (none of them more than the 86 s module-free job);
#:             Irrigation 185 s job, +99 s
#:
#: Irrigation is a fixed part (its tables and crop datasets) and a part per cell and day: through Wyoming's 99 s and
#: Global's 493 s, (493 - 99) / ((2,302,331 - 67,480) cells x 31 days) = 5.7e-6 s, and 99 - 5.7e-6 x 67,480 x 31 = 87 s,
#: taken as 90 s. Glaciers costs no time that can be told apart from a run's spread: 0. Runoff_mask is per pixel of the
#: box, polygon and day, as its memory is, fitted as the memory is to lie at the three-module run: 1,171 - 493 = 678 s over
#: 7,516,800 x 52 x 31 = 5.6e-8 s, which puts its run alone at 678 s against 540 s measured (Wyoming: 14 s, within its spread).
MODULE_FIXED_SECONDS: Mapping[str, float] = {"Irrigation": 90.0, "Glaciers": 0.0}
MODULE_SECONDS_PER_CELL_DAY: Mapping[str, float] = {"Irrigation": 5.7e-6, "Glaciers": 0.0}
RUNOFF_MASK_SECONDS_PER_PIXEL_POLYGON_DAY = 5.6e-8
#: Used when the polygons cannot be counted (no attribute file: the sub-pixel form, an unreadable or longer-than-read table):
#: 100, twice the 51 states of the catalogue's `masks/state.txt` plus "Unknown". Not measured: a conservative guess.
RUNOFF_MASK_FALLBACK_POLYGONS = 100
#: Used when the pixels of the network's box cannot be told (neither `networks[]` nor the raster's header gives them): the
#: box of the Global 5 arc-minute network, the largest the catalogue has.
RUNOFF_MASK_FALLBACK_PIXELS = 7_516_800

Basis = Literal["measured", "scaled_network", "network_not_larger", "network_not_estimated", "cells"]

_RSS_RE = re.compile(r"^(\d+(?:\.\d+)?)([KMGT]?)$")
_UNITS = {"": 1, "K": 1024, "M": 1024**2, "G": 1024**3, "T": 1024**4}


def parse_max_rss(value: str) -> int | None:
    """Bytes in sacct's MaxRSS form (`2638092K`; K, M, G and T are powers of 1024, a bare number
    is bytes). None when it is not one."""
    m = _RSS_RE.match(str(value).strip().upper())
    return int(float(m[1]) * _UNITS[m[2]]) if m else None


def format_max_rss(nbytes: int) -> str:
    """sacct's form for `nbytes`: whole KiB, rounded up (`2638092K`)."""
    return f"{max(1, math.ceil(nbytes / 1024))}K"


def sacct_max_rss(raw: Mapping[str, Any] | None) -> str | None:
    """The peak resident memory of a job from its sacct row (`slurmly.JobInfo.raw`), in sacct's
    form: the largest `mem` of the steps' `tres` maxima in a JSON row (`tres.requested.max` or
    `tres.consumed.max`, in bytes, by Slurm version), or `MaxRSS` of a parsable row. None when the
    row has none. Not verified against Anvil's Slurm: a row of another shape gives None, and
    publish then keeps the base's numbers."""
    if not isinstance(raw, Mapping):
        return None
    best = 0
    plain = raw.get("MaxRSS")
    if isinstance(plain, str) and (parsed := parse_max_rss(plain)):
        best = parsed
    for step in raw.get("steps") or []:
        tres = step.get("tres") if isinstance(step, Mapping) else None
        for kind in ("requested", "consumed"):
            block = (tres or {}).get(kind) if isinstance(tres, Mapping) else None
            maxima = block.get("max") if isinstance(block, Mapping) else None
            for item in maxima or []:
                if isinstance(item, Mapping) and item.get("type") == "mem":
                    count = item.get("count")
                    if isinstance(count, int) and count > 0:
                        best = max(best, count)
    return format_max_rss(best) if best else None


@dataclass(frozen=True)
class DraftShape:
    """What of a draft sets its cost: the days its run simulates (None when its dates cannot be
    told: the snapshot's own are then assumed), the cells of its river network and of the
    snapshot's own (None when the model input does not say), and whether the two are one file."""

    simulated_days: int | None = None
    cells: int | None = None
    snapshot_cells: int | None = None
    same_network: bool = True
    #: The days the snapshot's own run simulated (its init with no draft changes), the `D_ref` of
    #: the reference run's `elapsedWalltime`. None when they cannot be told.
    reference_run_days: int | None = None
    #: The draft's dates that WBM steps through for the first time in its run (`cross_rules.distinct_days`):
    #: those a first run builds its spool days for. None when they cannot be told: then every simulated day.
    distinct_days: int | None = None
    #: Whether the draft changes what WBM's spool is made from (`changes_spool`), so that its days are on S3 for no
    #: one and the run builds them, unless an earlier run of the same settings left them in the cache.
    new_spool: bool = False


@dataclass(frozen=True)
class ComputeEstimate:
    cores: int
    #: SLURM `--time` syntax (`9:13`), `TIME_HEADROOM` times `time_seconds` plus
    #: `job_script.FETCH_ALLOWANCE_SECONDS`, at most one job's limit.
    walltime: str
    #: What the run is estimated to take, without headroom (post-processing included).
    time_seconds: int
    #: What the run is estimated to need at its peak.
    memory_bytes: int
    basis: Basis
    #: The snapshot's `measured.first` this was estimated from; empty for the `cells` basis.
    entry: Mapping[str, Any]
    #: The days the estimate scaled to, and the days of the entry.
    simulated_days: int
    reference_days: int
    #: Whether the walltime was cut to one job's limit (the run continues in a next job).
    capped: bool = False
    #: What the run is estimated to take when the toolkit's spool cache already holds the draft's
    #: variant, from the snapshot's `measured.again` by the same rule as `time_seconds`. None when
    #: there is no usable `again` entry or it gives no shorter time. Asked of SLURM only by a submit
    #: that found the cache holding the draft's days (`walltime_again`), never
    #: held against the run limit, and memory is not derived from it.
    time_seconds_again: int | None = None
    #: `time_seconds_again` as a request, by the rule of `walltime`: at most one job's limit. What a submit asks SLURM for when the spool cache holds the draft's days (ADR 0049
    #: section 4); cores are never derived from it.
    walltime_again: str | None = None
    #: The `cells` basis only: the cells of the draft's network and the init keys of the modules it
    #: switches on (which added their cost).
    cells: int | None = None
    modules: tuple[str, ...] = ()
    #: The cores the memory estimate needs, whatever the draft asked for: `cores` is the larger of this and the draft's own
    #: figure, so this is what the wizard calls recommended.
    needed_cores: int | None = None
    #: The `cells` basis only: what the memory estimate assumed where it could not know (a fallback used), as sentences
    #: for the person; empty when every term rested on a known figure.
    memory_notes: tuple[str, ...] = ()

    @property
    def over_memory(self) -> bool:
        """The run needs more memory than one job may have (`MAX_CORES` cores of `MEMORY_PER_CORE_BYTES`)
        even with every core."""
        return self.memory_bytes > MAX_CORES * MEMORY_PER_CORE_BYTES


def measured_first(snapshot: Mapping[str, Any]) -> Mapping[str, Any] | None:
    recommended = (snapshot.get("simulation") or {}).get("recommendedCompute") or {}
    entry = (recommended.get("measured") or {}).get("first")
    return entry if isinstance(entry, Mapping) else None


def measured_again(snapshot: Mapping[str, Any]) -> Mapping[str, Any] | None:
    recommended = (snapshot.get("simulation") or {}).get("recommendedCompute") or {}
    entry = (recommended.get("measured") or {}).get("again")
    return entry if isinstance(entry, Mapping) else None


def _reference_elapsed(snapshot: Mapping[str, Any]) -> int | None:
    """Seconds the snapshot's own run took (`runtime.execution.elapsedWalltime`), or None."""
    execution = (snapshot.get("runtime") or {}).get("execution")
    value = execution.get("elapsedWalltime") if isinstance(execution, Mapping) else None
    try:
        return job_script.parse_slurm_time(str(value)) if value else None
    except (ValueError, job_script.SubmitInputError):
        return None


def _run_time(
    snapshot: Mapping[str, Any], elapsed: int, first_days: int, days: int, reference_run_days: int | None
) -> float:
    """Seconds for `days` simulated days: `elapsed` up to `first_days`; beyond it the line through
    the first run and the snapshot's reference run when that is a longer, slower run, else
    `elapsed` in proportion to the days. Never below `elapsed`, and never above the proportional
    rule: the line's rate per day is at most the first run's (`elapsed / first_days`), so two runs
    a few days apart cannot make a steep line."""
    if days <= first_days:
        return float(elapsed)
    ref = _reference_elapsed(snapshot)
    if ref is not None and reference_run_days is not None and reference_run_days > first_days and ref > elapsed:
        rate = min((ref - elapsed) / (reference_run_days - first_days), elapsed / first_days)
        fixed = max(0.0, elapsed - rate * first_days)
        return max(float(elapsed), fixed + rate * days)
    return elapsed * days / first_days


def _total_time(
    snapshot: Mapping[str, Any],
    elapsed: int,
    entry_days: int,
    days: int,
    shape: DraftShape,
    extra_seconds: int,
) -> float:
    """Seconds a draft of `days` days takes from one measured entry (`elapsed` over `entry_days`):
    its `_run_time`, the network term when the draft's network is a scaled one, and the
    post-processing time `extra_seconds`."""
    time = _run_time(snapshot, elapsed, entry_days, days, shape.reference_run_days)
    if not shape.same_network and shape.cells is not None and shape.snapshot_cells is not None:
        more = max(0, shape.cells - shape.snapshot_cells)
        time += max(0.0, SECONDS_PER_CELL_DAY * more * days)
    return time + extra_seconds


def _entry_distinct_days(entry: Mapping[str, Any]) -> int | None:
    """The dates the measured run stepped through once: its `period`, at most its `simulatedDays` (a spin-up
    inside the period steps through its dates again)."""
    period = entry.get("period")
    try:
        start = date.fromisoformat(str(period["start"]))
        end = date.fromisoformat(str(period["end"]))
        days = int(entry["simulatedDays"])
    except (KeyError, TypeError, ValueError):
        return None
    if end < start or days < 1:
        return None
    return min(days, (end - start).days + 1)


def _cold_seconds(
    snapshot: Mapping[str, Any], first_elapsed: int, shape: DraftShape, days: int, extra_seconds: int
) -> float | None:
    """A first run as its two costs (ADR 0048 section 3): what the run takes with its spool in the cache (the
    `measured.again` line through the reference run), plus, for each date the draft steps through for the first
    time, what building that date's spool cost the measured first run: `(E_first - E_again) / u` over the `u`
    dates the two measured runs stepped through, at least `BUILD_SECONDS_PER_NEW_DATE` for a draft whose spool
    nobody has published (`shape.new_spool`). A later spin-up loop and a run day inside the spin-up add
    nothing: their days are built once. None when there is no `again` entry of the same period and days."""
    first, again = measured_first(snapshot), measured_again(snapshot)
    if first is None or again is None:
        return None
    try:
        again_elapsed = job_script.parse_slurm_time(str(again["elapsedWalltime"]))
        entry_days = int(again["simulatedDays"])
    except (KeyError, TypeError, ValueError, job_script.SubmitInputError):
        return None
    if entry_days < 1 or entry_days != first.get("simulatedDays") or again.get("period") != first.get("period"):
        return None
    entry_distinct = _entry_distinct_days(first)
    if entry_distinct is None:
        return None
    per_new_day = max(0.0, (first_elapsed - again_elapsed) / entry_distinct)
    if shape.new_spool:
        per_new_day = max(per_new_day, BUILD_SECONDS_PER_NEW_DATE)
    new_days = shape.distinct_days if shape.distinct_days is not None else days
    warm = _total_time(snapshot, again_elapsed, entry_days, days, shape, extra_seconds)
    return warm + per_new_day * min(new_days, days)


def _again_seconds(
    snapshot: Mapping[str, Any], shape: DraftShape, days: int, extra_seconds: int, first_seconds: int
) -> int | None:
    """The estimate from `measured.again`, or None when it is absent, unreadable or not shorter
    than `first_seconds`."""
    entry = measured_again(snapshot)
    if entry is None:
        return None
    try:
        elapsed = job_script.parse_slurm_time(str(entry["elapsedWalltime"]))
        entry_days = int(entry["simulatedDays"])
    except (KeyError, TypeError, ValueError, job_script.SubmitInputError):
        return None
    if entry_days < 1:
        return None
    again = math.ceil(_total_time(snapshot, elapsed, entry_days, days, shape, extra_seconds))
    return again if again < first_seconds else None


def _asked_seconds(time: float) -> int:
    """The walltime asked for a run estimated at `time` seconds, before one job's limit is applied."""
    return math.ceil(TIME_HEADROOM * time) + job_script.FETCH_ALLOWANCE_SECONDS


def estimated_seconds_of(walltime: str) -> int:
    """The estimate behind a `walltime` that was asked for by `_asked_seconds`: its margin and the fetch allowance taken
    off, never below 0. Raises `SubmitInputError` for what is not a SLURM time."""
    seconds = job_script.parse_slurm_time(walltime) - job_script.FETCH_ALLOWANCE_SECONDS
    return max(0, math.ceil(seconds / TIME_HEADROOM))


def _request_time(seconds: int) -> str:
    """`seconds` as a SLURM `--time`, at most one job's limit. Never 0, which SLURM reads as no limit: `seconds` is
    `_asked_seconds`'s, at least the fetch allowance."""
    return job_script.format_slurm_time(min(seconds, MAX_WALLTIME_SECONDS))


def estimate(
    snapshot: Mapping[str, Any],
    shape: DraftShape | None = None,
    post_processing: bool = False,
    draft_cores: int | None = None,
) -> ComputeEstimate | None:
    """The estimate for a draft of `snapshot`, or None when the snapshot has no usable
    `measured.first` (the caller keeps `recommendedCompute.cores` and `walltime`). Time beyond the
    entry's days follows the line through the entry and the snapshot's reference run when
    `shape.reference_run_days` and `runtime.execution.elapsedWalltime` give a longer, slower one
    (the entry's one month carries a large fixed cost), else it is proportional to the days."""
    entry = measured_first(snapshot)
    if entry is None:
        return None
    try:
        elapsed = job_script.parse_slurm_time(str(entry["elapsedWalltime"]))
        rss = parse_max_rss(str(entry["maxRss"]))
        reference_days = int(entry["simulatedDays"])
    except (KeyError, TypeError, ValueError, job_script.SubmitInputError):
        return None
    if rss is None or reference_days < 1:
        return None
    shape = shape or DraftShape()
    days = shape.simulated_days or reference_days
    memory = float(rss)
    basis: Basis = "measured"
    if not shape.same_network:
        if shape.cells is None or shape.snapshot_cells is None:
            basis = "network_not_estimated"
        else:
            memory += max(0.0, BYTES_PER_CELL * max(0, shape.cells - shape.snapshot_cells))
            # a network with no more cells adds nothing: the run stays the snapshot's measured one, never scaled down
            basis = "scaled_network" if shape.cells > shape.snapshot_cells else "network_not_larger"
    extra = job_script.post_processing_walltime(dict(snapshot)) if post_processing else None
    extra_seconds = job_script.parse_slurm_time(extra) if extra is not None else 0
    time = _total_time(snapshot, elapsed, reference_days, days, shape, extra_seconds)
    if days > reference_days or shape.new_spool:
        cold = _cold_seconds(snapshot, elapsed, shape, days, extra_seconds)
        if cold is not None:
            time = max(time, cold)
    needed = min(MAX_CORES, max(1, math.ceil(MEMORY_HEADROOM * memory / MEMORY_PER_CORE_BYTES)))
    cores = max(needed, draft_cores or 0)
    wanted = _asked_seconds(time)
    again = _again_seconds(snapshot, shape, days, extra_seconds, math.ceil(time))
    return ComputeEstimate(
        cores=cores,
        needed_cores=needed,
        walltime=_request_time(wanted),
        time_seconds=math.ceil(time),
        memory_bytes=math.ceil(memory),
        basis=basis,
        entry=entry,
        simulated_days=days,
        reference_days=reference_days,
        capped=wanted > MAX_WALLTIME_SECONDS,
        time_seconds_again=again,
        walltime_again=_request_time(_asked_seconds(again)) if again is not None else None,
    )


def request_for(entry: Mapping[str, Any]) -> tuple[int, str] | None:
    """`(cores, walltime)` for a snapshot whose own run is `entry`: the rule of `estimate` for
    the entry's own period and network (publish records the `cores` as the new snapshot's, ADR 0048
    section 4; the walltime is what a job asks, not what the snapshot records). None when the entry is not usable."""
    found = estimate({"simulation": {"recommendedCompute": {"measured": {"first": entry}}}})
    return (found.cores, found.walltime) if found else None


# ---------------------------------------------------------------------------
# A stored draft's shape
# ---------------------------------------------------------------------------


def _cells_of(path: str | None, ids: Sequence[str], documents: Mapping[str, dict]) -> int | None:
    from app.services import publish  # publish imports job_script, not this module

    entry = publish.network_entry(path, ids, documents) if path else None
    cells = (entry or {}).get("cells")
    return cells if isinstance(cells, int) and cells > 0 else None


def changes_spool(parameters, model_input_ids: Sequence[str] | None, linked: Sequence[str]) -> bool:
    """Whether the draft's run has another spool than its snapshot's: a list of model inputs that is another set, a
    dataset copy, or an edit of an init key the toolkit's spool variant hashes. The period, the outputs, the spin-up
    and WBM's coefficients (`wbmParam`) are none of those."""
    if model_input_ids and set(model_input_ids) != set(linked):
        return True
    if parameters.forks:
        return True
    for key in parameters.custom_params or {}:
        top, _, rest = key.partition(".")
        if top in SPOOL_FREE_KEYS or re.fullmatch(r"spinup(_.*)?", top, re.IGNORECASE):
            continue
        if top == "MT_Code_Name" and rest in SPOOL_FREE_CODE_NAME_KEYS:
            continue
        return True
    return False


async def draft_shape(
    snapshot: dict,
    snapshot_id: str,
    parameters,
    model_input_ids: Sequence[str] | None,
    db,
) -> DraftShape:
    """The `DraftShape` of a draft: its simulated days from the snapshot's init with the draft's
    changes applied (`cross_rules.simulated_days`), its network's cells from `networks[]` of the
    model inputs it runs with and the snapshot's from those the snapshot links. Whatever cannot
    be read is left out, which `estimate` reads as no difference."""
    from app.services import model_parameters
    from app.wbm_init import cross_rules, model_input

    try:
        loaded = await model_parameters.load(snapshot, snapshot_id)
    except model_parameters.Unavailable:
        return DraftShape()
    run = cross_rules.effective_run(snapshot, loaded, parameters)
    days = cross_rules.simulated_days(cross_rules.Ctx(run, run.values))
    distinct = cross_rules.distinct_days(cross_rules.Ctx(run, run.values))
    own = cross_rules.effective_run(snapshot, loaded, job_script.snapshot_defaults(snapshot))
    ref_days = cross_rules.simulated_days(cross_rules.Ctx(own, own.values))
    linked = list(model_input.linked_ids(snapshot))
    new_spool = changes_spool(parameters, model_input_ids, linked)
    own_path = loaded.values.get("Network") if isinstance(loaded.values.get("Network"), str) else None
    chosen = (parameters.custom_params or {}).get("Network")
    path = chosen if isinstance(chosen, str) and chosen else own_path
    if not own_path or not path or path == own_path:
        return DraftShape(days, reference_run_days=ref_days, distinct_days=distinct, new_spool=new_spool)
    draft_ids = list(model_input_ids or linked)
    documents: dict[str, dict] = {}
    for mi_id in dict.fromkeys([*linked, *draft_ids]):
        found = await db.model_inputs.find_one({"_id": mi_id})
        if found:
            documents[mi_id] = found["document"]
    return DraftShape(
        days,
        _cells_of(path, draft_ids, documents),
        _cells_of(own_path, linked, documents),
        same_network=False,
        reference_run_days=ref_days,
        distinct_days=distinct,
        new_spool=new_spool,
    )


# ---------------------------------------------------------------------------
# A draft that starts from a WBM code version (ADR 0050 section 5)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class CodeShape:
    """What of a code-basis draft sets its cost: the days its run simulates (spin-up included; None when
    its dates cannot be told), the cells of its river network (None when the model input does not say or
    no network is chosen) and the init keys of the modules it has on."""

    simulated_days: int | None = None
    cells: int | None = None
    modules: tuple[str, ...] = ()
    #: `Runoff_mask` on: the pixels of the network's grid box (None when they cannot be told) and the data rows of its
    #: attribute table (None when they cannot be counted).
    runoff_mask_pixels: int | None = None
    runoff_mask_polygons: int | None = None


def _mask_size(shape: CodeShape) -> tuple[int, int]:
    """The pixels and polygons `Runoff_mask` is costed on: the shape's own, else the fallbacks."""
    pixels = shape.runoff_mask_pixels if shape.runoff_mask_pixels is not None else RUNOFF_MASK_FALLBACK_PIXELS
    polygons = shape.runoff_mask_polygons if shape.runoff_mask_polygons is not None else RUNOFF_MASK_FALLBACK_POLYGONS
    return pixels, polygons


def module_time(shape: CodeShape, cells: int, days: int) -> float:
    """The seconds the modules of `shape` add (see `MODULE_FIXED_SECONDS`, `MODULE_SECONDS_PER_CELL_DAY` and
    `RUNOFF_MASK_SECONDS_PER_PIXEL_POLYGON_DAY`), and one unmeasured bound (`MODULES_SECONDS_PER_CELL_DAY`) if any
    other module is on. Its fallbacks are those of `module_memory`, whose notes say so."""
    extra = 0.0
    for module, per_cell_day in MODULE_SECONDS_PER_CELL_DAY.items():
        if module in shape.modules:
            extra += MODULE_FIXED_SECONDS.get(module, 0.0) + per_cell_day * cells * days
    if "Runoff_mask" in shape.modules:
        pixels, polygons = _mask_size(shape)
        extra += RUNOFF_MASK_SECONDS_PER_PIXEL_POLYGON_DAY * pixels * polygons * days
    if any(m not in MODULE_SECONDS_PER_CELL_DAY and m != "Runoff_mask" for m in shape.modules):
        extra += MODULES_SECONDS_PER_CELL_DAY * cells * days
    return extra


def module_memory(shape: CodeShape, cells: int) -> tuple[float, tuple[str, ...]]:
    """The memory the modules of `shape` add, and the notes on what it assumed (see `MODULE_BYTES_PER_CELL`,
    `RUNOFF_MASK_BYTES_PER_PIXEL_POLYGON` and `MODULES_BYTES_PER_CELL`): the per-cell term of each measured module, the
    pixels x polygons term of `Runoff_mask` with its fallbacks, and one unmeasured bound if any other module is on."""
    extra = 0.0
    notes: list[str] = []
    for module, per_cell in MODULE_BYTES_PER_CELL.items():
        if module in shape.modules:
            extra += per_cell * cells
    if "Runoff_mask" in shape.modules:
        pixels, polygons = shape.runoff_mask_pixels, shape.runoff_mask_polygons
        if pixels is None:
            pixels = RUNOFF_MASK_FALLBACK_PIXELS
            notes.append(
                "The pixels of the river network's grid could not be told, so the memory for source water tracking by land "
                f"area assumes {pixels:,} (the global 5 arc-minute grid)."
            )
        if polygons is None:
            polygons = RUNOFF_MASK_FALLBACK_POLYGONS
            notes.append(
                "The polygons of the source water tracking mask could not be counted, so its memory assumes "
                f"{polygons}."
            )
        extra += RUNOFF_MASK_BYTES_PER_PIXEL_POLYGON * pixels * polygons
    if any(m not in MODULE_BYTES_PER_CELL and m != "Runoff_mask" for m in shape.modules):
        extra += MODULES_BYTES_PER_CELL * cells
        notes.append("A module that is on has not been measured yet, so its memory and time are upper bounds.")
    return extra, tuple(notes)


def estimate_from_cells(shape: CodeShape, draft_cores: int | None = None) -> ComputeEstimate | None:
    """The estimate for a code-basis draft, or None when its days or its cells are not known (the run
    cannot be sized):

        time    T = CELLS_FIXED_SECONDS + p * cells * days,  p = CELLS_SECONDS_PER_CELL_DAY
        memory  R = CELLS_BASE_BYTES + q * cells + modules,  q = CELLS_BYTES_PER_CELL

    with the time raised by the module terms of `module_time` and the memory by those of `module_memory`. The request
    is the rule of
    `estimate`: cores for `MEMORY_HEADROOM` times the memory (the draft's own when set and larger),
    `TIME_HEADROOM` times the time plus `job_script.FETCH_ALLOWANCE_SECONDS` as the walltime, at most one job's limit (`capped`). The `basis` is `cells`: no
    run of this draft or of a snapshot has been measured."""
    days, cells = shape.simulated_days, shape.cells
    if not days or days < 1 or not cells or cells < 1:
        return None
    extra, notes = module_memory(shape, cells)
    time = CELLS_FIXED_SECONDS + CELLS_SECONDS_PER_CELL_DAY * cells * days + module_time(shape, cells, days)
    memory = CELLS_BASE_BYTES + CELLS_BYTES_PER_CELL * cells + extra
    needed = min(MAX_CORES, max(1, math.ceil(MEMORY_HEADROOM * memory / MEMORY_PER_CORE_BYTES)))
    wanted = _asked_seconds(time)
    return ComputeEstimate(
        cores=max(needed, draft_cores or 0),
        needed_cores=needed,
        walltime=_request_time(wanted),
        time_seconds=math.ceil(time),
        memory_bytes=math.ceil(memory),
        basis="cells",
        entry={},
        simulated_days=days,
        reference_days=days,
        capped=wanted > MAX_WALLTIME_SECONDS,
        cells=cells,
        modules=tuple(shape.modules),
        memory_notes=notes,
    )


async def code_shape(version: str, parameters, model_input_ids: Sequence[str] | None, loaded, db) -> CodeShape:
    """The `CodeShape` of a code-basis draft: days and modules from its run as the checks see it
    (`cross_rules.effective_run` on the stand-in snapshot, `loaded` being the composed base with the
    draft's datasets read), the cells of the network it chose from `networks[]` of the model inputs it
    lists. Whatever cannot be read is left out, which `estimate_from_cells` reads as not estimable."""
    from app.services import draft_basis
    from app.wbm_init import cross_rules, reader, tree

    run = cross_rules.effective_run(
        draft_basis.snapshot_of(draft_basis.CodeBasis(name="wbm", version=version)), loaded, parameters
    )
    days = cross_rules.simulated_days(cross_rules.Ctx(run, run.values))
    modules = tuple(
        path
        for path, node in run.resolved.fields.items()
        if node.kind == "module" and tree.module_state(path, run.values) == "on"
    )
    chosen = reader.lookup(run.values, "Network")
    ids = list(model_input_ids or [])
    documents: dict[str, dict] = {}
    for mi_id in ids:
        found = await db.model_inputs.find_one({"_id": mi_id})
        if found:
            documents[mi_id] = found["document"]
    cells = _cells_of(chosen, ids, documents) if isinstance(chosen, str) and chosen else None
    pixels = polygons = None
    if "Runoff_mask" in modules:
        pixels, polygons = await _runoff_mask_shape(run, chosen, ids, documents)
    return CodeShape(days, cells, modules, pixels, polygons)


def _pixels_of_entry(entry: Mapping[str, Any] | None) -> int | None:
    """The pixels of the grid box a `networks[]` entry describes: `spatialCoverage` over `resolution`."""
    try:
        box, res = entry["spatialCoverage"], entry["resolution"]  # type: ignore[index]
        step = {"arc-minute": 1 / 60, "arc-second": 1 / 3600, "degree": 1.0}[res["unit"]] * float(res["value"])
        cols = round((float(box["eastlimit"]) - float(box["westlimit"])) / step)
        rows = round((float(box["northlimit"]) - float(box["southlimit"])) / step)
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        return None
    return cols * rows if cols > 0 and rows > 0 else None


async def _runoff_mask_shape(run, chosen: Any, ids: Sequence[str], documents: Mapping[str, dict]) -> tuple[int | None, int | None]:
    """The pixels of the network's grid box and the polygons of the `Runoff_mask` table of a draft that has the module on,
    each None when it cannot be told (`module_memory` then uses its fallback). Pixels: the network's `networks[]` entry
    (`spatialCoverage` over `resolution`), else the raster's own extent and cell size. Polygons: the attribute file's data
    rows plus one for "Unknown"; None for the sub-pixel form (no attribute file)."""
    from app.services import draft_basis, publish
    from app.wbm_init import cross_rules, model_input, raster_grid, reader, table_header

    entry = publish.network_entry(chosen, ids, documents) if isinstance(chosen, str) and chosen else None
    pixels = _pixels_of_entry(entry)
    try:
        source = await model_input.source_of(draft_basis.NO_SNAPSHOT_ID, {}, ids)
    except model_input.ModelInputError:
        return pixels, None
    if pixels is None and isinstance(chosen, str) and chosen:
        location = model_input.locate(source, chosen)
        found = await raster_grid.grid(location) if location else None
        if found and found.extent and found.cell.x > 0 and found.cell.y > 0:
            ext = found.extent
            pixels = round((ext.east - ext.west) / found.cell.x) * round((ext.north - ext.south) / found.cell.y) or None
    table = reader.lookup(run.values, "Runoff_mask.attFile")
    kind = cross_rules._classify(table) if isinstance(table, str) else None
    rows = None
    if kind is not None and kind[0] == "file":
        location = model_input.locate(source, kind[1])
        rows = await table_header.count_rows(location) if location else None
    return pixels, rows + 1 if rows else None
