"""What a draft that starts from a WBM code version must still be given before it can run (ADR 0050
section 4).

A snapshot draft inherits a complete init, so nothing is ever missing from it; a code-basis draft starts
empty. WBM stops on the first key it lacks and names only that one, so a form has to check them all. The
gateway's validation judges no root key as required (`required_if` is evaluated nowhere; `tree.py` uses
`required: true` only to decide whether a module can be switched on), so this is new code, and it is a
fixed list:

* `Network`, `MT_Precip.Primary`, `soilAWCapacity` and `rootingDepth`;
* air temperature, in one of its two forms: `MT_airT.Primary` (the mean), or `MT_airT.airTmin` and
  `MT_airT.airTmax` together;
* a run period, two real dates, whose start is the first day of an output file (WBM writes a run's first
  step into band 1), inside the common coverage of the chosen precipitation and air-temperature datasets as
  the model inputs' metadata declare it (the files are the truth, and the tree's `dataset_file_coverage`
  rule reads them; this is the early, cheap answer the wizard shows while the period is picked).

The soil's second form (`FieldCap` and `WiltingPoint`) is not offered: no dataset of either is published.

Each problem is one `Problem` in the shape of a cross-rule finding (`rule`, `message`, the init key `paths`
the wizard shows it beside). `problems` is pure: the composed init (`app.wbm_init.compose`) and the catalogue
(`(id, metadata.json)` of the published model inputs) are its inputs.
"""

from __future__ import annotations

import calendar
from dataclasses import dataclass
from datetime import date
from typing import Sequence

from app.models.job import JobParameters
from app.wbm_init import model_input
from app.wbm_init.choices import same_dataset_path
from app.wbm_init.compose import RUN_END, RUN_START, Composed
from app.wbm_init.reader import lookup

NETWORK = "Network"
PRECIP = "MT_Precip.Primary"
AIR_MEAN = "MT_airT.Primary"
AIR_MIN = "MT_airT.airTmin"
AIR_MAX = "MT_airT.airTmax"
SOIL = "soilAWCapacity"
ROOTING = "rootingDepth"
FILE_SIZE = "MT_Code_Name.File_Size"
TIME_SERIES = "MT_Code_Name.Time_Series"
SPINUP_START = "Spinup.Start"
SPINUP_END = "Spinup.End"

#: The rule ids of the findings this module gives (the wizard keys its messages on them).
REQUIRED_INPUT = "required_input"
PERIOD_REQUIRED = "run_period_required"
PERIOD_OUTSIDE = "run_period_outside_forcing"
START_NOT_ALIGNED = "run_start_not_aligned"

_REQUIRED = (
    (NETWORK, "river network"),
    (PRECIP, "precipitation dataset"),
    (SOIL, "soil available water capacity dataset"),
    (ROOTING, "rooting depth dataset"),
)


#: The tree's cross rules that only say, of a code-basis draft, what the checklist already says about
#: the same key: a run with no start, no end, no network or no soil. `superseded` drops them when the
#: checklist reports one of their keys, so the person is not told the same thing twice.
SUPERSEDED_RULES = frozenset({
    "run_start_or_spinup_start", "run_end_airT", "network_routing", "soil_fc_wp",
    # the snapshot drafts' own forcing-coverage finding (`cross_rules.check`), which this module gives too
    PERIOD_OUTSIDE,
})


@dataclass(frozen=True)
class Problem:
    rule: str
    message: str
    #: The init key paths it concerns.
    paths: tuple[str, ...]


def _set(parameters: JobParameters, composed: Composed, path: str) -> bool:
    """Whether the draft gave `path` a value. A value the tree refused (`Composed.refused`) still counts: it
    was given, and the save said what is wrong with it; reporting it missing as well would say two things of
    one field, and would blame the person when the model inputs could not be read to check it."""
    if path in composed.refused and (parameters.custom_params or {}).get(path, "").strip():
        return True
    value = lookup(composed.values, path)
    return isinstance(value, str) and value.strip() != ""


def date_of(text: str, *, end: bool) -> date | None:
    """`YYYY-MM-DD`, `YYYY-MM` or `YYYY` as a date; a period given by month or year starts on its first day
    and ends on its last. None when it is none of them."""
    parts = text.strip().split("-")
    try:
        numbers = [int(p) for p in parts]
        if len(parts) == 3:
            return date(*numbers)
        if len(parts) == 2:
            year, month = numbers
            return date(year, month, calendar.monthrange(year, month)[1] if end else 1)
        if len(parts) == 1:
            return date(numbers[0], 12, 31) if end else date(numbers[0], 1, 1)
    except (ValueError, OverflowError):
        pass
    return None


def _coverage_of(path: str, catalogue: Sequence[tuple[str, dict]]) -> tuple[str, date, date] | None:
    """`(name, start, end)` of the published dataset a run init names with the container path `path`, as its
    model input's metadata declares its `temporalCoverage`; None when no dataset is that path or it declares
    none (a climatology)."""
    for mi_id, doc in catalogue:
        for entry in doc.get("datasets") or []:
            relative = entry.get("init") if isinstance(entry, dict) else None
            if not isinstance(relative, str) or not relative:
                continue
            container = model_input.container_path(model_input.Location("model-inputs", mi_id, relative))
            if container is None or not same_dataset_path(container, path):
                continue
            covered = entry.get("temporalCoverage")
            start = date_of(str(covered.get("start") or ""), end=False) if isinstance(covered, dict) else None
            end = date_of(str(covered.get("end") or ""), end=True) if isinstance(covered, dict) else None
            if start is None or end is None:
                return None
            name = str(entry.get("name") or entry.get("code") or relative.rsplit("/", 1)[-1])
            return name, start, end
    return None


def _forcing_coverage(
    parameters: JobParameters, composed: Composed, catalogue: Sequence[tuple[str, dict]]
) -> tuple[date, date, str] | None:
    """The common coverage `(start, end, who)` of the forcing the draft chose (precipitation and the
    air-temperature dataset or datasets), `who` naming the two limits; None when no chosen dataset declares
    one."""
    return forcing_coverage(composed.values, _set(parameters, composed, AIR_MEAN), catalogue)


def forcing_coverage(
    values: dict, air_mean: bool, catalogue: Sequence[tuple[str, dict]]
) -> tuple[date, date, str] | None:
    """`_forcing_coverage` for an init's `values`; `air_mean` says whether air temperature is given as a mean
    (else as a minimum and a maximum). The datasets are named by their init paths."""
    paths = [PRECIP, AIR_MEAN] if air_mean else [PRECIP, AIR_MIN, AIR_MAX]
    found = []
    for path in paths:
        value = lookup(values, path)  # a refused value is not in the init: its coverage is not judged
        covered = _coverage_of(value, catalogue) if isinstance(value, str) and value else None
        if covered is not None:
            found.append(covered)
    if not found:
        return None
    start = max(found, key=lambda c: c[1])
    end = min(found, key=lambda c: c[2])
    who = start[0] if start[0] == end[0] else f"{start[0]} and {end[0]}"
    return start[1], end[2], who


def outside_forcing(
    covered: tuple[date, date, str],
    run: tuple[date | None, date | None],
    spinup: tuple[date | None, date | None],
) -> list[Problem]:
    """A `run_period_outside_forcing` problem for each of the run's and the spin-up's dates (start, end) that
    is given and lies outside the common coverage `covered`."""
    low, high, who = covered
    span = f"{low.isoformat()} to {high.isoformat()}"
    out: list[Problem] = []
    for name, dates, paths in (("run", run, (RUN_START, RUN_END)), ("spin-up", spinup, (SPINUP_START, SPINUP_END))):
        for side, d, path in zip(("start", "end"), dates, paths):
            if d is not None and not low <= d <= high:
                out.append(Problem(
                    PERIOD_OUTSIDE,
                    f"The {name} {side} date {d.isoformat()} is outside the chosen forcing's common coverage "
                    f"({span}, limited by {who}).",
                    (path,),
                ))
    return out


def problems(
    parameters: JobParameters, composed: Composed, catalogue: Sequence[tuple[str, dict]] = ()
) -> list[Problem]:
    """Everything the draft still lacks, in the order the wizard asks for it: the inputs, then the period."""
    out: list[Problem] = []
    for path, what in _REQUIRED:
        if not _set(parameters, composed, path):
            out.append(Problem(REQUIRED_INPUT, f"Choose a {what}: WBM cannot run without one.", (path,)))
    if not _set(parameters, composed, AIR_MEAN):
        has_min, has_max = _set(parameters, composed, AIR_MIN), _set(parameters, composed, AIR_MAX)
        if has_min != has_max:
            missing = AIR_MAX if has_min else AIR_MIN
            out.append(Problem(
                REQUIRED_INPUT,
                f"Air temperature given as a minimum and a maximum needs both: choose the "
                f"{'maximum' if has_min else 'minimum'} dataset too.",
                (missing,),
            ))
        elif not has_min:
            out.append(Problem(
                REQUIRED_INPUT,
                "Choose an air temperature dataset: a mean, or both a minimum and a maximum. "
                "WBM cannot run without one.",
                (AIR_MEAN,),
            ))
    out.extend(_period(parameters, composed, catalogue))
    return out


def _period(
    parameters: JobParameters, composed: Composed, catalogue: Sequence[tuple[str, dict]]
) -> list[Problem]:
    start = date_of(parameters.temporal_range_start, end=False) if parameters.temporal_range_start else None
    end = date_of(parameters.temporal_range_end, end=True) if parameters.temporal_range_end else None
    unset = [(RUN_START, "start"), (RUN_END, "end")]
    missing = [(path, name) for (path, name), d in zip(unset, (start, end)) if d is None]
    if missing:
        names = " and ".join(name for _path, name in missing)
        return [Problem(
            PERIOD_REQUIRED,
            f"Choose the run's {names} date: a run has no default period, and without an end WBM "
            "goes on to the end of the air temperature data.",
            tuple(path for path, _name in missing),
        )]
    out: list[Problem] = []
    if start and not _set(parameters, composed, TIME_SERIES):
        size = lookup(composed.values, FILE_SIZE)
        size = size if isinstance(size, str) and size else "year"
        if (size == "year" and (start.month, start.day) != (1, 1)) or (size == "month" and start.day != 1):
            first = "January 1" if size == "year" else "the first day of a month"
            out.append(Problem(
                START_NOT_ALIGNED,
                f"WBM writes one output file per {size}, so a run must start on {first}.",
                (RUN_START,),
            ))
    covered = _forcing_coverage(parameters, composed, catalogue)
    if covered is None:
        return out
    out.extend(outside_forcing(
        covered,
        (start, end),
        (_spinup_date(composed, SPINUP_START, end=False), _spinup_date(composed, SPINUP_END, end=True)),
    ))
    return out


def _spinup_date(composed: Composed, path: str, *, end: bool) -> date | None:
    value = lookup(composed.values, path)
    return date_of(value, end=end) if isinstance(value, str) and value.strip() else None


def superseded(rule: str, paths: Sequence[str], found: Sequence[Problem]) -> bool:
    """Whether a cross-rule finding (`rule`, the init key `paths` it concerns) repeats what `found` (the
    checklist's problems) already says: it is one of `SUPERSEDED_RULES` and the checklist reports a key of it."""
    reported = {p for problem in found for p in problem.paths}
    return rule in SUPERSEDED_RULES and bool(reported & set(paths))
