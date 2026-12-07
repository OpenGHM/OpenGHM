"""Which datasets of the chooser lie over the draft's river network (`POST /repository/dataset-coverage`).

A dataset's metadata has no extent, only its model input has (`coverage.spatialCoverage`, the union of everything it
holds), so the extent is the one of the dataset's first file, read from its header over ranged `GET`s
(`raster_grid.grid`, kept after the first read). The verdict is `network_coverage.assess`, the same call the rules
`network_not_covered` and `network_partly_covered` make, so the chooser's mark and the submit's refusal never differ.
`unknown` is a dataset the gateway cannot judge (not a raster it reads, a file the model input lacks, a grid not in
degrees, a network whose extent it cannot tell): it carries no mark.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence

from app.services.draft_basis import NO_SNAPSHOT_ID
from app.wbm_init import cross_rules, model_input, network_coverage

logger = logging.getLogger(__name__)

UNKNOWN = "unknown"


class Ref:
    """A choice of the chooser: the model input that holds it and its value (a data `.init`, or a raster file for
    a field that takes a file), both as the candidate lists them."""

    __slots__ = ("model_input_id", "value")

    def __init__(self, model_input_id: str, value: str):
        self.model_input_id, self.value = model_input_id, value


async def _one(
    item: Ref, network: cross_rules.NetworkRead
) -> tuple[str, float | None]:
    source = model_input.Source(NO_SNAPSHOT_ID, (item.model_input_id,))
    try:
        file = item.value
        if file.endswith(".init"):
            location = model_input.locate(source, item.value)
            if location is None:
                return UNKNOWN, None
            file = cross_rules.first_opened_file(await model_input.read_init(location)) or ""
        read = await cross_rules.first_file_grid(source, file) if file else None
    except model_input.ModelInputError as exc:
        logger.info("No extent for %s: %s", item.value, exc)
        return UNKNOWN, None
    if read is None or read.grid is None or read.grid.extent is None or network.extent is None:
        return UNKNOWN, None
    verdict = network_coverage.assess(read.grid.extent, read.grid.cell, network.extent, network.cell)
    return (verdict.state, verdict.share) if verdict else (UNKNOWN, None)


async def coverage(
    network: Ref, items: Sequence[Ref], catalogue: Sequence[tuple[str, dict]]
) -> tuple[bool, list[tuple[str, float | None]]]:
    """`(whether the network's extent is known, [(state, share) for each item])`: `state` is `covers`, `partial`,
    `smaller` or `unknown` and `share` the part of the network's box the dataset reaches, None when unknown."""
    try:
        read = await cross_rules.read_network(
            model_input.Source(NO_SNAPSHOT_ID, (network.model_input_id,)), network.value, catalogue
        )
    except model_input.ModelInputError as exc:
        logger.info("No extent for the network %s: %s", network.value, exc)
        read = None
    if read is None or read.extent is None:
        return False, [(UNKNOWN, None)] * len(items)
    return True, await model_input.gather(_one(i, read) for i in items)
