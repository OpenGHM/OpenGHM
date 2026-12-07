"""Whether a dataset's grid covers the river network.

WBM reads a dataset onto the network's grid and puts 0 (or no data) in every network cell the dataset's file does not
reach, without an error: the soil available-water-capacity file of the Merrimack basin read on the Global network
gives a run that completes and is wrong everywhere but the Merrimack (`wbm.pl` 2202-2205, `read_dateLayer` with
`RESAMPLE => 0` and `PPATCH_VALUE => 0`). `assess` is the one place that says whether a dataset's extent
(`raster_grid.Extent`, the edges of its cells) covers the network's box (the `spatialCoverage` of its `networks[]`
entry in the model input, else the network file's own header); the rules `network_not_covered` and
`network_partly_covered` of `cross_rules` and the dataset chooser's marks (`services/dataset_coverage`) both call it.

The tolerance is one cell: a file may stop one cell short of the box, whichever of the two grids is the coarser, because
a metadata box is rounded and a file may write its coordinates of cell centres where another writes edges. Measured on the
published model inputs (2026-12-07, the table in `docs/architecture/model-parameters.md`): the MERRA-2 files stop half
a cell (0.3125 degrees) short on the east, the 30 arc-minute rooting depth half a cell (0.25), the Merrimack soil file
0.03 degrees of its 0.1 degree cell, the other global files none. A file as wide as the world covers every longitude (its
west edge is a convention: MERRA-2 starts at -180.3125, others at 0). Latitudes past a pole are clipped to it.

Beyond the tolerance the dataset covers some of the network or none of it: `smaller` when it covers less than half of
the network's box, `partial` when it covers half or more. The share is of the box's area in degrees, and the box
includes the sea, so a share close to 1 may still leave no land uncovered; it is why a partial cover is a warning and
only a clear failure an error.
"""

from __future__ import annotations

from typing import NamedTuple

from app.wbm_init.raster_grid import CellSize, Extent

#: The share of the network's box below which a dataset "clearly fails to cover" it.
CLEAR_FAILURE_BELOW = 0.5

COVERS, PARTIAL, SMALLER = "covers", "partial", "smaller"


class Verdict(NamedTuple):
    """`state` is `covers`, `partial` or `smaller`; `share` the part of the network's box the dataset reaches
    (0 to 1)."""

    state: str
    share: float


def _overlap(low_a: float, high_a: float, low_b: float, high_b: float) -> float:
    return max(0.0, min(high_a, high_b) - max(low_a, low_b))


def in_degrees(extent: Extent, cell: CellSize) -> bool:
    """Whether the extent can be one in degrees (a longitude may use 0 to 360, even 720 for a file that wraps once):
    a projected grid has coordinates in metres, which cannot be compared with a box of degrees."""
    return (
        extent.west >= -360 - cell.x
        and extent.east <= 720 + cell.x
        and extent.south >= -90 - cell.y
        and extent.north <= 90 + cell.y
    )


def assess(data: Extent, cell: CellSize, network: Extent, network_cell: CellSize | None = None) -> Verdict | None:
    """How much of the network's box a dataset of extent `data` and cells `cell` covers, or None when that cannot be
    told: the dataset is not in degrees, or the box has no area."""
    if not in_degrees(data, cell):
        return None
    width, height = network.east - network.west, network.north - network.south
    if width <= 0 or height <= 0:
        return None
    tol_x = max(cell.x, network_cell.x if network_cell else 0.0)
    tol_y = max(cell.y, network_cell.y if network_cell else 0.0)
    if data.east - data.west >= 360 - tol_x:
        over_x = width  # as wide as the world: every longitude, wherever its edge is written
    else:
        over_x = max(_overlap(network.west, network.east, data.west + s, data.east + s) for s in (-360, 0, 360))
    over_y = _overlap(network.south, network.north, max(data.south, -90.0), min(data.north, 90.0))
    share = (over_x * over_y) / (width * height)
    if width - over_x <= tol_x and height - over_y <= tol_y:
        return Verdict(COVERS, share)
    return Verdict(SMALLER if share < CLEAR_FAILURE_BELOW else PARTIAL, share)


def _degrees(value: float, positive: str, negative: str) -> str:
    text = f"{abs(value):.2f}".rstrip("0").rstrip(".")
    return f"{text}°{positive if value >= 0 else negative}"


def describe(extent: Extent) -> str:
    """An extent as a person reads it: `72.33°W to 70.63°W and 42.17°N to 44.17°N`. A longitude past 180 is
    written as it is in the file's own convention, wrapped to -180..180."""

    def lon(value: float) -> float:
        return value - 360 if value > 180 else value

    north_south = f"{_degrees(max(extent.south, -90.0), 'N', 'S')} to {_degrees(min(extent.north, 90.0), 'N', 'S')}"
    if extent.east - extent.west >= 359:
        return f"every longitude and {north_south}"
    return f"{_degrees(lon(extent.west), 'E', 'W')} to {_degrees(lon(extent.east), 'E', 'W')} and {north_south}"
