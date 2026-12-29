"""Which files of its model inputs a run needs (ADR 0062).

Almost all of a climate input is one file a day: 32,874 of its 32,882 files. A run reads the days of its own
period, so the days it cannot read are left out of its fetch. Everything else in a model input is always needed:
a file is left out only when a **dated daily** dataset describes it (``Time_Series`` ``daily`` or ``daily{N}``, a
``File_Path`` with ``_YEAR_``), nothing else does, and its date is none of these, which are what WBM 22.1.1,
23.9.0 and 26.10.0 can ask such a dataset for:

* a day of the run or of its spin-up, both widened to a whole month and one more on each side;
* the first day of a dataset (``Start_Date``): WBM opens a dataset's first file to read its grid, whatever the
  run's dates (``lapseDownscale``, ``Glaciers``);
* a day of 2001: the date WBM reads a dataset at where it wants one undated layer (``read_Layer``), and the year
  it takes the smallest and largest leaf area from (``scale_MinMax``);
* the month of any other date the run init names.

When the dates cannot be read with certainty, every file is needed.
"""

from __future__ import annotations

import calendar
import os
import re
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Dict, Iterable, Iterator, List, Optional, Set, Tuple

from . import fetch, model_input, view, wbm_init
from .errors import OpenghmError

Span = Tuple[date, date]

#: A series with one file a day (or a part of one). ``daily_clim`` has no year; a ``daily:/path`` list of dates
#: and anything else unusual is not trimmed.
_DAILY = re.compile(r"^daily(\{\d+\})?$", re.IGNORECASE)
_DATE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$")
#: The date parts a ``File_Path`` may hold, and what each looks like in a file name.
_PARTS = {"_YEAR_": r"\d{4}", "_MONTH_": r"\d{2}", "_DAY_": r"\d{2}", "_HOUR_": r"\d{2}", "_MIN_": r"\d{2}"}
_PART = re.compile("(" + "|".join(_PARTS) + ")")
#: See the module docstring.
_UNDATED_YEAR: Span = (date(2001, 1, 1), date(2001, 12, 31))


class _Unclear(Exception):
    """The dates of the run, or the datasets, cannot be read with certainty."""


@dataclass
class Needed:
    """What a run needs of its model inputs: :meth:`needs` a file or not."""

    #: The dates a dated daily file is needed for; ``None`` when they are not known: every file is needed.
    spans: Optional[List[Span]]
    #: Why ``spans`` is ``None``.
    unclear: Optional[str] = None
    dated: List["re.Pattern[str]"] = field(default_factory=list)
    #: Paths, and patterns of paths, that some other kind of dataset describes.
    other_paths: Set[str] = field(default_factory=set)
    other_patterns: List["re.Pattern[str]"] = field(default_factory=list)

    def _span(self, rel: str) -> Optional[Span]:
        """The days the dated daily file ``rel`` holds; ``None`` when it is not one, or is something else too."""
        m = next((m for m in (rx.fullmatch(rel) for rx in self.dated) if m), None)
        if m is None or rel in self.other_paths or any(rx.fullmatch(rel) for rx in self.other_patterns):
            return None
        parts = m.groupdict()
        return _span_of(parts["YEAR"], parts.get("MONTH") or "00", parts.get("DAY") or "00")

    def is_dated(self, rel: str) -> bool:
        return self._span(rel) is not None

    def needs(self, rel: str) -> bool:
        if self.spans is None:
            return True
        span = self._span(rel)
        return span is None or any(first <= span[1] and span[0] <= last for first, last in self.spans)


def _span_of(year: str, month: str, day: str) -> Optional[Span]:
    """The days ``YYYY-MM-DD`` stands for: a ``00`` day is the month, a ``00`` month the year. ``None`` for the
    year 0000 (no real date) and for what is no date."""
    y, m, d = int(year), int(month), int(day)
    try:
        if m == 0:
            return date(y, 1, 1), date(y, 12, 31)
        if d == 0:
            return date(y, m, 1), date(y, m, calendar.monthrange(y, m)[1])
        return date(y, m, d), date(y, m, d)
    except ValueError:
        return None


def _parse(value: object) -> Optional[Span]:
    m = _DATE.match(value.strip()) if isinstance(value, str) else None
    return _span_of(*m.groups()) if m else None


def _widen(first: date, last: date) -> Span:
    """Whole months, and one more on each side."""
    before = first.replace(day=1) - timedelta(days=1)
    after = last.replace(day=calendar.monthrange(last.year, last.month)[1]) + timedelta(days=1)
    return before.replace(day=1), after.replace(day=calendar.monthrange(after.year, after.month)[1])


def _strings(node: object) -> Iterator[str]:
    if isinstance(node, dict):
        for v in node.values():
            yield from _strings(v)
    elif isinstance(node, (list, tuple)):
        for v in node:
            yield from _strings(v)
    elif isinstance(node, str):
        yield node


def _period(what: str, start: object, end: object) -> Span:
    first, last = _parse(start), _parse(end)
    if first is None or last is None:
        raise _Unclear(f"{what} are not two dates in the run init")
    if last[1] < first[0]:
        raise _Unclear(f"{what}: it ends before it starts")
    return _widen(first[0], last[1])


def _run_spans(init: dict) -> List[Span]:
    """The dates the run init asks for."""
    run, spinup = init.get("MT_Code_Name"), init.get("Spinup") or {}
    for name, block in (("MT_Code_Name", run), ("Spinup", spinup)):
        if not isinstance(block, dict):
            raise _Unclear(f"{name} is not a block in the run init")
    # WBM starts a run with no Run_Start at Spinup.Start; one with no Run_End goes on to the end of the air
    # temperature, which is left unclear
    spans = [_period("MT_Code_Name.Run_Start and Run_End", run.get("Run_Start") or spinup.get("Start"),
                     run.get("Run_End"))]
    if spinup.get("Start") and spinup.get("End"):
        spans.append(_period("Spinup.Start and End", spinup["Start"], spinup["End"]))
    elif spinup.get("End"):
        raise _Unclear("Spinup has an End and no Start in the run init")
    for text in _strings(init):
        named = _parse(text)
        if named is not None:
            spans.append(_widen(*named))
    return spans


def _dated_pattern(rel: str) -> "re.Pattern[str]":
    """The files of a dated ``File_Path`` as a pattern with a group per date part."""
    out, seen = [], set()
    for piece in _PART.split(rel):
        if piece not in _PARTS:
            out.append(re.escape(piece))
        elif piece in seen:
            out.append(f"(?P={piece.strip('_')})")
        else:
            seen.add(piece)
            out.append(f"(?P<{piece.strip('_')}>{_PARTS[piece]})")
    return re.compile("".join(out), re.DOTALL)


def _descriptors(node: object) -> Iterator[dict]:
    """Every dataset descriptor in ``node``: the file itself, or a block written inside a run init."""
    if isinstance(node, dict):
        if isinstance(node.get("File_Path"), str):
            yield node
        for v in node.values():
            yield from _descriptors(v)


def select(run_init: str, others: Iterable[str]) -> Needed:
    """What the run of ``run_init`` needs. ``others`` are the texts of the ``.init`` files of its model inputs and
    of the copies its changes make: they say which files are dated and daily. Never raises."""
    result = Needed(spans=None)
    try:
        init = wbm_init.to_python(run_init)
        nodes = [init, *(wbm_init.to_python(t) for t in others)]
        starts: List[Span] = []
        for ds in (d for node in nodes for d in _descriptors(node)):
            start = _parse(ds.get("Start_Date"))
            daily = start is not None and _DAILY.match(str(ds.get("Time_Series") or "").strip()) is not None
            for entry in model_input._split_file_paths(ds["File_Path"]):
                for path in view._paths_in(entry):
                    rel = view.container_to_rel(path)
                    if not _PART.search(rel):
                        result.other_paths.add(rel)
                    elif daily and "_YEAR_" in rel:
                        result.dated.append(_dated_pattern(rel))
                    else:
                        result.other_patterns.append(model_input._pattern(rel))
            if daily and start is not None:
                starts.append(start)
        result.spans = [*_run_spans(init), *starts, _UNDATED_YEAR]
    except (_Unclear, OpenghmError) as e:
        result.unclear = str(e)
    return result


def init_texts(inputs: Iterable[str], sums: Optional[Dict[str, Dict[str, str]]] = None) -> List[str]:
    """The text of every published ``.init`` file of the model inputs cached at ``inputs`` (those their
    ``SHA256SUMS`` lists; ``sums`` gives it by path). One that is not there is an :class:`OpenghmError`."""
    texts = []
    for root in inputs:
        for rel in sorted((sums or {}).get(root) or view._sums(root)):
            if rel.endswith(".init") and fetch._safe_rel(rel):
                try:
                    with open(os.path.join(root, *rel.split("/")), "rb") as fh:
                        texts.append(fh.read().decode("utf-8", errors="replace"))
                except OSError as e:
                    raise OpenghmError(f"cannot read {rel} of the model input at {root}: {e}")
    return texts


def for_run(run_init: str, copies: Iterable[str], inputs: Iterable[str]) -> Needed:
    """:func:`select` with the ``.init`` files read from the cached ``inputs``."""
    try:
        texts = init_texts(inputs)
    except OpenghmError as e:
        return Needed(spans=None, unclear=str(e))
    return select(run_init, [*copies, *texts])
