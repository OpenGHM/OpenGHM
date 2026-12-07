"""Which datasets of the chooser lie over the draft's river network (`POST /repository/dataset-coverage`).

A dataset's metadata has no extent, only its model input has (`coverage.spatialCoverage`, the union of everything it
holds), so the extent is the one of the dataset's first file, read from its header over ranged `GET`s
(`raster_grid.grid`, kept after the first read). The verdict is `network_coverage.assess`, the same call the rules
`network_not_covered` and `network_partly_covered` make, so the chooser's mark and the submit's refusal never differ.
`unknown` is a dataset the gateway cannot judge (not a raster it reads, a file the model input lacks, a grid not in
degrees, a network whose extent it cannot tell): it carries no mark.

The same read gives the cell size of the first file (`raster_grid.grid`'s `cell`), which the chooser shows as the
dataset's grid and compares across the fields the tree says share one grid (`same_grid`, `cross_rules._same_grid_issues`).
It is told whether or not the network's extent is known; None when the gateway cannot read it, which carries no chip.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence

from app.services.draft_basis import NO_SNAPSHOT_ID
from app.wbm_init import cross_rules, model_input, network_coverage

logger = logging.getLogger(__name__)

UNKNOWN = "unknown"

#: `(state, share, (cell x, cell y))` of one dataset: the cell size is in the unit of the file's coordinates.
Result = tuple[str, float | None, tuple[float, float] | None]


class Ref:
    """A choice of the chooser: the model input that holds it and its value (a data `.init`, or a raster file for
    a field that takes a file), both as the candidate lists them."""

    __slots__ = ("model_input_id", "value")

    def __init__(self, model_input_id: str, value: str):
        self.model_input_id, self.value = model_input_id, value


async def _one(item: Ref, network: cross_rules.NetworkRead | None) -> Result:
    source = model_input.Source(NO_SNAPSHOT_ID, (item.model_input_id,))
    try:
        file = item.value
        if file.endswith(".init"):
            location = model_input.locate(source, item.value)
            if location is None:
                return UNKNOWN, None, None
            file = cross_rules.first_opened_file(await model_input.read_init(location)) or ""
        read = await cross_rules.first_file_grid(source, file) if file else None
    except model_input.ModelInputError as exc:
        logger.info("No extent for %s: %s", item.value, exc)
        return UNKNOWN, None, None
    if read is None or read.grid is None:
        return UNKNOWN, None, None
    cell = (read.grid.cell.x, read.grid.cell.y)
    if read.grid.extent is None or network is None or network.extent is None:
        return UNKNOWN, None, cell
    verdict = network_coverage.assess(read.grid.extent, read.grid.cell, network.extent, network.cell)
    return (verdict.state, verdict.share, cell) if verdict else (UNKNOWN, None, cell)


async def coverage(
    network: Ref, items: Sequence[Ref], catalogue: Sequence[tuple[str, dict]]
) -> tuple[bool, list[Result]]:
    """`(whether the network's extent is known, [(state, share, cell) for each item])`: `state` is `covers`,
    `partial`, `smaller` or `unknown`, `share` the part of the network's box the dataset reaches, None when unknown,
    and `cell` the size of its cells, None when its grid cannot be read."""
    try:
        read = await cross_rules.read_network(
            model_input.Source(NO_SNAPSHOT_ID, (network.model_input_id,)), network.value, catalogue
        )
    except model_input.ModelInputError as exc:
        logger.info("No extent for the network %s: %s", network.value, exc)
        read = None
    known = read is not None and read.extent is not None
    return known, await model_input.gather(_one(i, read if known else None) for i in items)
