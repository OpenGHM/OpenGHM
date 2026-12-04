"""What a user's runs hold on Anvil scratch, what a draft's run would add, and the limit between
them (ADR 0058).

Every run executes as the one shared account and writes to `ANVIL_OUTPUT_BASE/<sim_id>`, so Anvil's
own quota is shared and says nothing about a person. The gateway keeps the ledger:

* **A run's footprint** is what its work directory held when the job ended: bytes and regular files,
  measured by the job script (`job_script`, `outcome.work`) and stored on the document as
  `files_usage`. A run still going, or one that ended without a record, counts the estimate stored at
  its submit (`storage_estimate`). A run whose directories are gone (`files` `purged` or `expired`)
  and a draft count nothing; a test run (ADR 0057) writes no output and is not here at all.
* **The estimate** of a draft's run is, for `d` days of output (the run period, not the spin-up: it writes state only) on a river network of `c` cells with
  `v` daily and `m` monthly-only output variables (`Output_vars`, `Output_vars_m`):

      output  = BYTES_PER_CELL_DAY_VARIABLE * c * (v * d + m * ceil(d / 30.4375))
      state   = RUN_STATE_BYTES_PER_CELL * c
      bytes   = output + state
      files   = FILES_FIXED + (2 * v + m) * ceil(d / 365)

  Calibrated on measured runs (2026-12-05, see the constants). Nothing here reads a file or the network: `estimate` is a function of its
  arguments, `snapshot_estimate` and `code_estimate` gather them for a stored draft.
* **The limit** is `RUN_STORAGE_QUOTA_BYTES` and `RUN_STORAGE_QUOTA_FILES` unless the user's document
  holds `storage_quota_bytes` or `storage_quota_files` (an administrator's choice, null is the
  default). admin and staff are measured but never refused.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Mapping, Sequence

from app.core.config import settings
from app.core.roles import Role
from app.models.job import ACTIVE_STATUSES, TERMINAL_STATUSES, JobParameters, StorageCheckResponse, StorageRunResponse
from app.services import compute_estimate, draft_basis

# Constants, from the runs measured on Anvil on 2026-12-05 with the gateway's own job body (the Global
# network has 2,302,331 cells, Wyoming's 67,480):
#   * Global, 10 years of daily tracking: 531 GB, about 52 GB a year for its 52-variable set, which is
#     about 1 GB per variable and year: 1.2 bytes per network cell, variable and day. 1,100 files.
#   * Global, one month, 2 variables: 233 MB of output (1.6 bytes) and 1.2 GB of run state. The
#     tracking run's state was 9 GB.
#   * Wyoming, 10 years of tracking (54 variables): 43 GB, which is 3.2 bytes per network cell,
#     variable and day. The output is written on the grid's rectangle, so a network that fills less of
#     its rectangle (Global: oceans) costs less per cell than one that fills more.
#   * CONUS, 2 years, snapshot output: 2.1 GB.
# The per-cell constant is Global's dearest measure (1.6, the month), chosen by the user on 2026-12-05: the large
# runs are the ones that fill the disk, and it puts a Global decade of 52 variables at about 0.7 TB against
# 531 GB measured, inside the 1 TB default. A small network that fills more of its rectangle is
# under-estimated (Wyoming's decade: about 22 GB against 43 GB); a finished run counts what it measured. The run state takes the tracking run's 9 GB (3.9 kB a cell), rounded up.
#: Bytes one variable writes per river-network cell and simulated day (daily output).
BYTES_PER_CELL_DAY_VARIABLE = 1.6
#: Bytes of run state (`WBM_run_state/`) per river-network cell.
RUN_STATE_BYTES_PER_CELL = 4.0e3
#: Files: the Global 10-year run held 1,100 = 60 + 2 * 52 * 10, a daily variable writing about two
#: files a year (daily and its aggregate) and a monthly-only one writing one.
FILES_FIXED = 60
FILES_PER_DAILY_VARIABLE_YEAR = 2
FILES_PER_MONTHLY_VARIABLE_YEAR = 1
DAYS_PER_MONTH = 30.4375
DAYS_PER_YEAR = 365


@dataclass(frozen=True)
class StorageEstimate:
    """What a run is estimated to hold on scratch, and what it was estimated from."""

    bytes: int
    files: int
    cells: int
    days: int
    daily_variables: int
    monthly_variables: int


def estimate(cells: int, days: int, daily: int, monthly: int = 0) -> StorageEstimate | None:
    """The estimate of one run, or None when the network's cells or the days are not known (or no
    variable is chosen): the run cannot be sized, which refuses nothing."""
    if not cells or cells < 1 or not days or days < 1 or daily + monthly < 1:
        return None
    months = math.ceil(days / DAYS_PER_MONTH)
    years = math.ceil(days / DAYS_PER_YEAR)
    output = BYTES_PER_CELL_DAY_VARIABLE * cells * (daily * days + monthly * months)
    state = RUN_STATE_BYTES_PER_CELL * cells
    files = FILES_FIXED + (FILES_PER_DAILY_VARIABLE_YEAR * daily + FILES_PER_MONTHLY_VARIABLE_YEAR * monthly) * years
    return StorageEstimate(math.ceil(output + state), files, cells, days, daily, monthly)


def output_names(values: Mapping[str, Any], monthly_supported: bool) -> tuple[int, int]:
    """`(daily, monthly-only)` output variable counts of an init's values. WBM adds `Output_vars_m` to
    `Output_vars` before it reads either, so a name in both is daily."""
    daily_text = values.get("Output_vars")
    daily = list(dict.fromkeys(daily_text.split())) if isinstance(daily_text, str) else []
    monthly: list[str] = []
    if monthly_supported:
        text = values.get("Output_vars_m")
        monthly = [n for n in dict.fromkeys(text.split() if isinstance(text, str) else []) if n not in daily]
    return len(daily), len(monthly)


async def snapshot_estimate(
    snapshot: dict, snapshot_id: str, parameters: JobParameters, model_input_ids: Sequence[str] | None, db
) -> StorageEstimate | None:
    """The estimate for a draft of a snapshot: its days and variables from the snapshot's init with the
    draft's changes applied, the cells of the network it runs on from `networks[]` of the model inputs
    it lists (the snapshot's own network unless the draft chose another). None when any cannot be read."""
    from app.services import model_parameters
    from app.wbm_init import cross_rules, model_input, tree

    try:
        loaded = await model_parameters.load(snapshot, snapshot_id)
    except model_parameters.Unavailable:
        return None
    run = cross_rules.effective_run(snapshot, loaded, parameters)
    days = cross_rules.output_days(cross_rules.Ctx(run, run.values))
    daily, monthly = output_names(run.values, tree.feature(loaded.code_version, "output_vars_monthly"))
    own = loaded.values.get("Network")
    chosen = (parameters.custom_params or {}).get("Network")
    path = chosen if isinstance(chosen, str) and chosen else own if isinstance(own, str) else None
    if not path:
        return None
    linked = list(model_input.linked_ids(snapshot))
    ids = list(model_input_ids or linked)
    documents: dict[str, dict] = {}
    for mi_id in dict.fromkeys([*linked, *ids]):
        found = await db.model_inputs.find_one({"_id": mi_id})
        if found:
            documents[mi_id] = found["document"]
    cells = compute_estimate._cells_of(path, ids, documents)
    if cells is None and path == own:
        cells = compute_estimate._cells_of(path, linked, documents)
    return estimate(cells or 0, days or 0, daily, monthly)


async def code_estimate(
    version: str, parameters: JobParameters, model_input_ids: Sequence[str] | None, loaded, db
) -> StorageEstimate | None:
    """The estimate for a draft that starts from a WBM code version (ADR 0050): the shape the compute
    estimate reads (`compute_estimate.code_shape`) and the variables of the composed init."""
    from app.wbm_init import cross_rules, tree

    shape = await compute_estimate.code_shape(version, parameters, model_input_ids, loaded, db)
    run = cross_rules.effective_run(
        draft_basis.snapshot_of(draft_basis.CodeBasis(name="wbm", version=version)), loaded, parameters
    )
    daily, monthly = output_names(run.values, tree.feature(loaded.code_version, "output_vars_monthly"))
    days = cross_rules.output_days(cross_rules.Ctx(run, run.values))
    return estimate(shape.cells or 0, days or 0, daily, monthly)


# ---------------------------------------------------------------------------
# the ledger
# ---------------------------------------------------------------------------

#: `files` states that mean the directories are gone.
FILES_GONE = ("purged", "expired")


def usage_from_outcome(outcome: Mapping[str, Any] | None) -> dict[str, int] | None:
    """`{"bytes", "files"}` from the work directory's measure in a job's `outcome.json`
    (`outcome.work`), or None when the record has none (an older job, or a record that was lost)."""
    work = outcome.get("work") if isinstance(outcome, Mapping) else None
    if not isinstance(work, Mapping):
        return None
    size, count = work.get("bytes"), work.get("files")
    if not all(isinstance(v, int) and not isinstance(v, bool) and v >= 0 for v in (size, count)):
        return None
    return {"bytes": size, "files": count}


def estimate_to_record(found: StorageEstimate | None) -> dict[str, int] | None:
    """What a submit stores of its estimate: `{"bytes", "files"}`, null when it was not estimable."""
    return {"bytes": found.bytes, "files": found.files} if found else None


def footprint(doc: Mapping[str, Any]) -> tuple[int, int]:
    """`(bytes, files)` a job document holds on scratch now. A draft, a run whose directories are gone
    and a finished run that never staged hold nothing; a run going counts its estimate; a finished run
    counts what was measured, else its estimate."""
    status = doc.get("status")
    if status == "DRAFT" or doc.get("files") in FILES_GONE:
        return 0, 0
    measured = doc.get("files_usage")
    estimated = doc.get("storage_estimate")
    if status in TERMINAL_STATUSES:
        if doc.get("files") != "present":
            return 0, 0
        source = measured if isinstance(measured, Mapping) else estimated
    elif status in ACTIVE_STATUSES:
        source = estimated
    else:
        return 0, 0
    if not isinstance(source, Mapping):
        return 0, 0
    return int(source.get("bytes") or 0), int(source.get("files") or 0)


@dataclass(frozen=True)
class Usage:
    bytes: int
    files: int
    runs: int
    #: The runs that hold the most, largest first: `{id, name, bytes, files, finished}`.
    largest: tuple[dict, ...] = ()


_FIELDS = {
    "status": 1,
    "files": 1,
    "files_usage": 1,
    "storage_estimate": 1,
    "dataset_title": 1,
    "about.name": 1,
}


async def usage_of(db, user_id: str, *, exclude_job_id: str | None = None, top: int = 3) -> Usage:
    """The user's runs still on scratch, summed. `exclude_job_id` leaves one document out (a submit
    measures the draft it is about to claim, which holds nothing yet)."""
    total_bytes = total_files = runs = 0
    held: list[dict] = []
    query: dict[str, Any] = {"user_id": user_id, "status": {"$ne": "DRAFT"}, "files": {"$nin": list(FILES_GONE)}}
    async for doc in db.jobs.find(query, _FIELDS):
        if doc["_id"] == exclude_job_id:
            continue
        size, count = footprint(doc)
        if not size and not count:
            continue
        runs += 1
        total_bytes += size
        total_files += count
        held.append(
            {
                "id": doc["_id"],
                "name": ((doc.get("about") or {}).get("name") or doc.get("dataset_title") or "").strip(),
                "bytes": size,
                "files": count,
                "finished": doc.get("status") in TERMINAL_STATUSES,
            }
        )
    held.sort(key=lambda r: r["bytes"], reverse=True)
    return Usage(total_bytes, total_files, runs, tuple(held[:top]))


@dataclass(frozen=True)
class Quota:
    bytes: int
    files: int
    #: An administrator set either limit for this user.
    custom: bool


def quota_of(user_doc: Mapping[str, Any] | None) -> Quota:
    """The user's limits: their document's `storage_quota_bytes` and `storage_quota_files` where set,
    the settings' defaults otherwise."""
    doc = user_doc or {}
    size, count = doc.get("storage_quota_bytes"), doc.get("storage_quota_files")
    size_set = isinstance(size, int) and not isinstance(size, bool) and size >= 0
    count_set = isinstance(count, int) and not isinstance(count, bool) and count >= 0
    return Quota(
        size if size_set else settings.RUN_STORAGE_QUOTA_BYTES,
        count if count_set else settings.RUN_STORAGE_QUOTA_FILES,
        size_set or count_set,
    )


def is_exempt(role: Any) -> bool:
    """admin and staff are never refused, as for `JOB_MAX_ACTIVE_PER_USER`."""
    return str(role) in (Role.ADMIN.value, Role.STAFF.value)


def describe_bytes(value: float) -> str:
    """`312 GB`, `1.2 TB`, `45 MB`: decimal units, as Anvil and the disks count."""
    for unit, size in (("TB", 1e12), ("GB", 1e9), ("MB", 1e6), ("kB", 1e3)):
        if value >= size:
            number = value / size
            return f"{number:.0f} {unit}" if number >= 100 or unit in ("kB", "MB") else f"{number:.1f} {unit}".replace(".0 ", " ")
    return f"{int(value)} B"


@dataclass(frozen=True)
class StorageCheck:
    """The ledger against a draft's estimate: what the Review card says and a submit decides on."""

    used_bytes: int
    used_files: int
    quota_bytes: int
    quota_files: int
    custom_quota: bool
    exempt: bool
    runs: int
    estimate: StorageEstimate | None
    largest: tuple[dict, ...]

    @property
    def over_bytes(self) -> bool:
        return self.estimate is not None and self.used_bytes + self.estimate.bytes > self.quota_bytes

    @property
    def over_files(self) -> bool:
        return self.estimate is not None and self.used_files + self.estimate.files > self.quota_files

    @property
    def exceeds(self) -> bool:
        """The run would not fit. An exempt account's is still said, never refused."""
        return self.over_bytes or self.over_files

    @property
    def refused(self) -> bool:
        return self.exceeds and not self.exempt

    def message(self) -> str | None:
        """The plain-words reason, with what to delete; None when the run fits or cannot be sized."""
        if not self.exceeds or self.estimate is None:
            return None
        if self.over_bytes:
            need = (
                f"This simulation is estimated to need about {describe_bytes(self.estimate.bytes)} of run storage, "
                f"and you have {describe_bytes(max(0, self.quota_bytes - self.used_bytes))} left "
                f"({describe_bytes(self.used_bytes)} of {describe_bytes(self.quota_bytes)} used)."
            )
        else:
            need = (
                f"This simulation is estimated to write about {self.estimate.files:,} files, "
                f"and you have {max(0, self.quota_files - self.used_files):,} left "
                f"({self.used_files:,} of {self.quota_files:,} used)."
            )
        advice = " Delete finished runs you no longer need, or choose fewer variables or a shorter period."
        if self.largest:
            names = ", ".join(
                f"{r['name'] or r['id']} ({describe_bytes(r['bytes'])})" for r in self.largest if r["finished"]
            )
            if names:
                advice = f" Delete finished runs you no longer need; the largest are {names}. You can also choose fewer variables or a shorter period."
        return need + advice


async def check(
    db, user_id: str, found: StorageEstimate | None, *, exclude_job_id: str | None = None
) -> StorageCheck:
    """The ledger of `user_id` against `found`."""
    account = await db.users.find_one({"_id": user_id})
    usage = await usage_of(db, user_id, exclude_job_id=exclude_job_id)
    quota = quota_of(account)
    return StorageCheck(
        usage.bytes,
        usage.files,
        quota.bytes,
        quota.files,
        quota.custom,
        is_exempt((account or {}).get("role")),
        usage.runs,
        found,
        usage.largest,
    )


def to_response(found: StorageCheck) -> StorageCheckResponse:
    """The `StorageCheck` as the API answers it."""
    return StorageCheckResponse(
        estimated_bytes=found.estimate.bytes if found.estimate else None,
        estimated_files=found.estimate.files if found.estimate else None,
        used_bytes=found.used_bytes,
        used_files=found.used_files,
        quota_bytes=found.quota_bytes,
        quota_files=found.quota_files,
        custom_quota=found.custom_quota,
        runs=found.runs,
        exceeds=found.exceeds,
        exempt=found.exempt,
        message=found.message(),
        largest_runs=[StorageRunResponse(**r) for r in found.largest],
    )


async def check_response(db, user_id: str, make_estimate) -> StorageCheckResponse | None:
    """The ledger against the estimate `make_estimate()` (an async callable) gives, as the checks endpoints
    answer it; None when either cannot be read (the Review card then says nothing, and a submit decides
    for itself)."""
    try:
        return to_response(await check(db, user_id, await make_estimate()))
    except Exception:  # noqa: BLE001 - a display, never a reason to fail the checks
        import logging

        logging.getLogger(__name__).warning("Run storage could not be read for %s", user_id, exc_info=True)
        return None
