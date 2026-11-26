"""The names `Output_vars` accepts for a WBM version (ADR 0050): the generated lists under
`output_vars/` (`scripts/gen_output_vars.py`, from the version's own `wbm.pl` and data cube CSV), which the
parameter tree names as `options_from`. The list carries names only: WBM publishes no words or units for
them, so a draft that starts from a code version is offered names, where a snapshot's draft has the
descriptions its metadata states."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

DIR = Path(__file__).with_name("output_vars")


@lru_cache(maxsize=8)
def names(version: str) -> tuple[str, ...]:
    """The names for `version`, sorted as the file has them; empty for a version with no list. The caller
    has checked `version` against the parameter tree, so it is never a path."""
    path = DIR / f"{version}.txt"
    if path.parent != DIR or not path.is_file():
        return ()
    lines = (line.strip() for line in path.read_text(encoding="utf-8").splitlines())
    return tuple(dict.fromkeys(line for line in lines if line and not line.startswith("#")))
