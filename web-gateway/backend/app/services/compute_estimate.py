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
Without that second point it is `E * d / D`.

and a run that post-processes adds the snapshot's `postProcessingWalltime` to `T`. The request is
`cores = max(1, ceil(1.25 * R / 1896 MiB))` (the draft's own cores when set and larger) and a
walltime of `1.5 * T`, at most one job's limit; a run that needs longer continues in a next job
(ADR 0037), which `slurm.build_continuation_spec` asks for from what the first submit stored.

A draft that starts from a WBM code version has no snapshot and no measured run (ADR 0050 section 5):
`estimate_from_cells` costs it from the cells of its network, its simulated days and the modules it
switches on, with constants measured on module-free runs. `code_shape` gathers those three.

Nothing here reads a file or the network: `estimate` is a function of the snapshot document and a
`DraftShape`, `estimate_from_cells` of a `CodeShape`. `draft_shape` and `code_shape` gather the shape of a
stored draft.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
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
#: Anvil's `shared` partition grants at most this much memory with each core.
MEMORY_PER_CORE_BYTES = 1896 * 1024 * 1024
MEMORY_HEADROOM = 1.25
TIME_HEADROOM = 1.5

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
#: A code-basis job fetches the code tree (485 MB with `gdal_test_files/`) and the model inputs in the same
#: SLURM job before WBM starts, on a cold cache: the first real run (SLURM 22423362, 2026-11-26) spent
#: its whole 1 minute walltime there. The walltime asks for this on top of the margin; the estimate
#: (`time_seconds`) does not include it, as it is not WBM's time.
CELLS_FETCH_ALLOWANCE_SECONDS = 900
CELLS_BASE_BYTES = 0.7e9
#: A module the draft switches on costs what ADR 0048's constants say of the tracking configuration,
#: less the module-free ones above: not measured per module, so one or more modules on add the whole
#: difference once (an upper bound until a measurement of each says otherwise).
MODULES_SECONDS_PER_CELL_DAY = SECONDS_PER_CELL_DAY - CELLS_SECONDS_PER_CELL_DAY
MODULES_BYTES_PER_CELL = BYTES_PER_CELL - CELLS_BYTES_PER_CELL

Basis = Literal["measured", "scaled_network", "network_not_estimated", "cells"]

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


@dataclass(frozen=True)
class ComputeEstimate:
    cores: int
    #: SLURM `--time` syntax (`7:41`), 1.5 times `time_seconds`, at most one job's limit.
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
    #: `time_seconds_again` as a request, by the rule of `walltime`: 1.5 times it, at most one job's
    #: limit. What a submit asks SLURM for when the spool cache holds the draft's days (ADR 0049
    #: section 4); cores are never derived from it.
    walltime_again: str | None = None
    #: The `cells` basis only: the cells of the draft's network and the init keys of the modules it
    #: switches on (which added their cost).
    cells: int | None = None
    modules: tuple[str, ...] = ()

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
            basis = "scaled_network"
    extra = job_script.post_processing_walltime(dict(snapshot)) if post_processing else None
    extra_seconds = job_script.parse_slurm_time(extra) if extra is not None else 0
    time = _total_time(snapshot, elapsed, reference_days, days, shape, extra_seconds)
    needed = min(MAX_CORES, max(1, math.ceil(MEMORY_HEADROOM * memory / MEMORY_PER_CORE_BYTES)))
    cores = max(needed, draft_cores or 0)
    wanted = math.ceil(TIME_HEADROOM * time)
    again = _again_seconds(snapshot, shape, days, extra_seconds, math.ceil(time))
    return ComputeEstimate(
        cores=cores,
        walltime=job_script.format_slurm_time(min(wanted, MAX_WALLTIME_SECONDS)),
        time_seconds=math.ceil(time),
        memory_bytes=math.ceil(memory),
        basis=basis,
        entry=entry,
        simulated_days=days,
        reference_days=reference_days,
        capped=wanted > MAX_WALLTIME_SECONDS,
        time_seconds_again=again,
        walltime_again=(
            job_script.format_slurm_time(min(math.ceil(TIME_HEADROOM * again), MAX_WALLTIME_SECONDS))
            if again is not None
            else None
        ),
    )


def request_for(entry: Mapping[str, Any]) -> tuple[int, str] | None:
    """`(cores, walltime)` for a snapshot whose own run is `entry`: the rule of `estimate` for
    the entry's own period and network (publish records it as the new snapshot's `cores` and
    `walltime`, ADR 0048 section 4). None when the entry is not usable."""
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
    own = cross_rules.effective_run(snapshot, loaded, job_script.snapshot_defaults(snapshot))
    ref_days = cross_rules.simulated_days(cross_rules.Ctx(own, own.values))
    own_path = loaded.values.get("Network") if isinstance(loaded.values.get("Network"), str) else None
    chosen = (parameters.custom_params or {}).get("Network")
    path = chosen if isinstance(chosen, str) and chosen else own_path
    if not own_path or not path or path == own_path:
        return DraftShape(days, reference_run_days=ref_days)
    linked = list(model_input.linked_ids(snapshot))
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


def estimate_from_cells(shape: CodeShape, draft_cores: int | None = None) -> ComputeEstimate | None:
    """The estimate for a code-basis draft, or None when its days or its cells are not known (the run
    cannot be sized):

        time    T = CELLS_FIXED_SECONDS + p * cells * days,  p = CELLS_SECONDS_PER_CELL_DAY
        memory  R = CELLS_BASE_BYTES + q * cells,            q = CELLS_BYTES_PER_CELL

    with the per-cell terms raised by `MODULES_*` when a module is on. The request is the rule of
    `estimate`: cores for `MEMORY_HEADROOM` times the memory (the draft's own when set and larger),
    1.5 times the time plus `CELLS_FETCH_ALLOWANCE_SECONDS` as the walltime, at most one job's limit (`capped`). The `basis` is `cells`: no
    run of this draft or of a snapshot has been measured."""
    days, cells = shape.simulated_days, shape.cells
    if not days or days < 1 or not cells or cells < 1:
        return None
    per_day = CELLS_SECONDS_PER_CELL_DAY + (MODULES_SECONDS_PER_CELL_DAY if shape.modules else 0.0)
    per_cell = CELLS_BYTES_PER_CELL + (MODULES_BYTES_PER_CELL if shape.modules else 0.0)
    time = CELLS_FIXED_SECONDS + per_day * cells * days
    memory = CELLS_BASE_BYTES + per_cell * cells
    needed = min(MAX_CORES, max(1, math.ceil(MEMORY_HEADROOM * memory / MEMORY_PER_CORE_BYTES)))
    wanted = math.ceil(TIME_HEADROOM * time) + CELLS_FETCH_ALLOWANCE_SECONDS
    return ComputeEstimate(
        cores=max(needed, draft_cores or 0),
        walltime=job_script.format_slurm_time(min(wanted, MAX_WALLTIME_SECONDS)),
        time_seconds=math.ceil(time),
        memory_bytes=math.ceil(memory),
        basis="cells",
        entry={},
        simulated_days=days,
        reference_days=days,
        capped=wanted > MAX_WALLTIME_SECONDS,
        cells=cells,
        modules=tuple(shape.modules),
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
    return CodeShape(days, cells, modules)
