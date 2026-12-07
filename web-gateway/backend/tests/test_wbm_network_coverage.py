"""Whether a dataset lies over the river network (`app.wbm_init.network_coverage`) and the rules built on it
(`network_not_covered`, `network_partly_covered`, `network_coverage_unread` of `app.wbm_init.cross_rules`).

The extents are the ones measured on the published model inputs (2026-12-07, from the headers of the files and the
`networks[]` entries of the inputs' `metadata.json`), so a combination that is legitimate there is a case here. The
files themselves are synthetic (`test_wbm_raster_grid`); no test reads the network.
"""

from __future__ import annotations

import asyncio

import pytest

from app.wbm_init import cross_rules as cr
from app.wbm_init import network_coverage as nc
from app.wbm_init import raster_grid, tree
from app.wbm_init.raster_grid import CellSize, Extent, Grid

from s3_fake import MODEL_INPUTS, FakeBucket
from test_wbm_cross_rules import make_ctx

#: the published networks, as `networks[].spatialCoverage` declares them, and their cells
GLOBAL = (Extent(-180.0, 180.0, -60.0, 85.0), CellSize(1 / 12, 1 / 12))
MERRIMACK = (Extent(-72.3, -70.6, 42.2, 44.2), CellSize(0.1, 0.1))
WYOMING = (Extent(-123.75, -77.8333, 28.9167, 52.9167), CellSize(1 / 12, 1 / 12))
CONUS = (Extent(-127.8333, -60.5833, 21.75, 57.1667), CellSize(1 / 12, 1 / 12))

#: the first file of published datasets, by what is measured of it: (extent, cell)
MERRA2 = (Extent(-180.3125, 179.6875, -90.25, 90.25), CellSize(0.625, 0.5))
ROOTING = (Extent(-180.25, 179.75, -90.25, 89.75), CellSize(0.5, 0.5))
ERA5_GLACIERS = (Extent(-180.0, 180.0, -60.0, 85.0), CellSize(1 / 12, 1 / 12))
GLACIERS_1KM = (Extent(-180.0, 179.99999856, -89.99999928, 90.0), CellSize(1 / 120, 1 / 120))
AWC_5MIN = (Extent(-180.0, 179.99856, -89.9928, 90.0), CellSize(1 / 12, 1 / 12))
AWC_MERRIMACK = (Extent(-72.333764, -70.633764, 42.1685, 44.1685), CellSize(0.1, 0.1))
STATES_6MIN = (Extent(-178.2176, -66.9176, 18.9248, 71.4248), CellSize(0.1, 0.1))
FROM_ZERO = (Extent(0.0, 360.0, -90.0, 90.0), CellSize(0.5, 0.5))  # a file whose longitudes run 0 to 360


def verdict(data, network) -> nc.Verdict | None:
    return nc.assess(data[0], data[1], network[0], network[1])


# ---- the tolerance ------------------------------------------------------------------------------


@pytest.mark.parametrize("data", [MERRA2, ROOTING, ERA5_GLACIERS, GLACIERS_1KM, AWC_5MIN, FROM_ZERO])
def test_a_global_dataset_covers_the_global_network_however_its_edges_are_written(data):
    assert verdict(data, GLOBAL).state == nc.COVERS


@pytest.mark.parametrize("network", [GLOBAL, MERRIMACK, WYOMING, CONUS])
@pytest.mark.parametrize("data", [MERRA2, ROOTING, ERA5_GLACIERS, GLACIERS_1KM, AWC_5MIN, FROM_ZERO])
def test_a_global_dataset_covers_every_published_network(data, network):
    assert verdict(data, network).state == nc.COVERS


def test_the_merrimack_soil_file_covers_the_merrimack_network_it_was_made_for():
    # it stops 0.03 degrees short of the box on two sides: less than its 0.1 degree cell
    assert verdict(AWC_MERRIMACK, MERRIMACK).state == nc.COVERS


def test_the_merrimack_soil_file_on_the_global_network_clearly_fails_to_cover_it():
    found = verdict(AWC_MERRIMACK, GLOBAL)
    assert found.state == nc.SMALLER and found.share < 0.001


def test_the_merrimack_soil_file_on_a_network_that_does_not_hold_the_basin_covers_none_of_it_and_on_one_that_does_a_sliver():
    found = verdict(AWC_MERRIMACK, WYOMING)
    assert found.state == nc.SMALLER and found.share == 0
    found = verdict(AWC_MERRIMACK, CONUS)  # the Merrimack is in the CONUS box, a small part of it
    assert found.state == nc.SMALLER and 0 < found.share < 0.01


def test_the_us_state_mask_covers_less_than_half_of_the_global_network_and_most_of_the_conus_one():
    assert verdict(STATES_6MIN, GLOBAL).state == nc.SMALLER
    assert verdict(STATES_6MIN, WYOMING).state == nc.COVERS  # it holds all of Wyoming's box
    found = verdict(STATES_6MIN, CONUS)  # and not the box's southern edge or its eastern one
    assert found.state == nc.PARTIAL and 0.5 < found.share < 1


def test_a_climate_dataset_that_stops_at_60_south_under_a_network_that_reaches_the_pole_is_a_partial_cover_not_a_failure():
    antarctica = (Extent(-180.0, 180.0, -90.0, 85.0), CellSize(1 / 12, 1 / 12))
    found = nc.assess(ERA5_GLACIERS[0], ERA5_GLACIERS[1], antarctica[0], antarctica[1])
    assert found.state == nc.PARTIAL and found.share == pytest.approx(145 / 175)


def test_one_cell_is_the_tolerance_and_more_than_one_is_not():
    network = Extent(0.0, 10.0, 0.0, 10.0)
    cell = CellSize(1.0, 1.0)
    assert nc.assess(Extent(1.0, 10.0, 0.0, 10.0), cell, network).state == nc.COVERS  # one cell short on the west
    assert nc.assess(Extent(1.5, 10.0, 0.0, 10.0), cell, network).state == nc.PARTIAL  # one and a half
    # the coarser of the two grids sets it: a 2 degree network cell forgives a file that is 2 degrees short
    assert nc.assess(Extent(2.0, 10.0, 0.0, 10.0), cell, network, CellSize(2.0, 2.0)).state == nc.COVERS
    assert nc.assess(Extent(2.5, 10.0, 0.0, 10.0), cell, network, CellSize(2.0, 2.0)).state == nc.PARTIAL


def test_a_dataset_on_the_other_side_of_the_dateline_covers_by_its_longitudes_modulo_360():
    network = Extent(-179.0, -170.0, 0.0, 10.0)
    assert nc.assess(Extent(181.0, 191.0, 0.0, 10.0), CellSize(0.5, 0.5), network).state == nc.COVERS  # 181 is -179


def test_a_grid_that_is_not_in_degrees_or_a_box_with_no_area_cannot_be_judged():
    projected = Extent(500000.0, 800000.0, 4000000.0, 4200000.0)
    assert nc.assess(projected, CellSize(30.0, 30.0), GLOBAL[0]) is None
    assert nc.assess(Extent(0, 1, 0, 1), CellSize(0.1, 0.1), Extent(5.0, 5.0, 0.0, 1.0)) is None


def test_an_extent_is_told_as_a_person_reads_a_box():
    assert nc.describe(AWC_MERRIMACK[0]) == "72.33°W to 70.63°W and 42.17°N to 44.17°N"
    assert nc.describe(MERRA2[0]) == "every longitude and 90°S to 90°N"
    assert nc.describe(Extent(190.0, 200.0, -10.0, 5.0)) == "170°W to 160°W and 10°S to 5°N"


# ---- the rules ----------------------------------------------------------------------------------

SOIL = "soilAWCapacity"
ROOT = "rootingDepth"
PRECIP = "MT_Precip.Primary"


def ctx_with(network: tuple | None, extents: dict[str, tuple[str, tuple | None]], version: str = "23.9.0") -> cr.Ctx:
    """A context whose network and first-file extents are as given: `network` is `(file, (extent, cell))`, a dataset
    `(file, (extent, cell))` or None for a file the gateway could not read."""
    ctx = make_ctx({}, version)
    if network is not None:
        file, found = network
        ctx.network = cr.NetworkRead(file, found[0] if found else None, found[1] if found else None)
    ctx.extents = {
        path: cr.ExtentRead(file, Grid(found[1], found[0]) if found else None) for path, (file, found) in extents.items()
    }
    return ctx


GLOBAL_FILE = "/wbm/data/network/05min_flwdir.tif"
MER_AWC = "/wbm/data/soil/Harmonized-SoilMap_AWC-mm_5min_mer.nc"


def found(ctx: cr.Ctx) -> dict[str, list[cr.Issue]]:
    return {r: list(cr.EVALUATORS[r](ctx)) for r in ("network_not_covered", "network_partly_covered", "network_coverage_unread")}


def test_the_merrimack_soil_file_on_the_global_network_is_an_error_in_plain_words():
    ctx = ctx_with((GLOBAL_FILE, GLOBAL), {SOIL: (MER_AWC, AWC_MERRIMACK), ROOT: ("/wbm/data/soil/root.nc", (ROOTING[0], ROOTING[1]))})
    said = found(ctx)
    (issue,) = said["network_not_covered"]
    assert issue.message == (
        f"Available water capacity (soilAWCapacity) reads {MER_AWC}, which only covers 72.33°W to 70.63°W and "
        f"42.17°N to 44.17°N, under 1% of the river network ({GLOBAL_FILE}), which covers every longitude and "
        "60°S to 85°N. That is a smaller area than the network: WBM does not stop, it fills the rest of the "
        "network with 0 or no data and the run completes with wrong results."
    )
    assert issue.paths == (SOIL, "Network")
    assert said["network_partly_covered"] == [] and said["network_coverage_unread"] == []


def test_a_partial_cover_is_a_warning_and_a_complete_one_says_nothing():
    ctx = ctx_with(
        ("/wbm/data/network/conus.asc", CONUS),
        {SOIL: ("/wbm/data/soil/states.ascii", STATES_6MIN), ROOT: ("/wbm/data/soil/root.nc", ROOTING)},
    )
    said = found(ctx)
    assert said["network_not_covered"] == []
    (issue,) = said["network_partly_covered"]
    assert issue.message.startswith("Available water capacity (soilAWCapacity) reads /wbm/data/soil/states.ascii, which covers ")
    assert issue.message.endswith("WBM does not stop on the part it does not reach: it fills it with 0 or no data.")
    assert issue.paths == (SOIL, "Network")


def test_every_dataset_that_cannot_be_read_is_in_one_warning_that_names_them():
    ctx = ctx_with(
        (GLOBAL_FILE, GLOBAL),
        {
            SOIL: ("/wbm/data/soil/a.nc", None),
            ROOT: ("/wbm/data/soil/root.nc", ROOTING),
            PRECIP: ("/wbm/data/climate/p.tif", (Extent(5e5, 8e5, 4e6, 4.2e6), CellSize(30.0, 30.0))),  # in metres
        },
    )
    said = found(ctx)
    (issue,) = said["network_coverage_unread"]
    assert issue.message.startswith("The gateway could not read where Available water capacity (soilAWCapacity) (/wbm/data/soil/a.nc), ")
    assert "(/wbm/data/climate/p.tif) lie, so it cannot tell whether they cover the river network" in issue.message
    assert issue.paths == (SOIL, PRECIP)
    assert said["network_not_covered"] == [] and said["network_partly_covered"] == []


def test_a_network_whose_extent_is_not_known_gives_one_warning_and_no_verdict():
    ctx = ctx_with((GLOBAL_FILE, (None, None)), {SOIL: (MER_AWC, AWC_MERRIMACK)})
    ctx.network = cr.NetworkRead(GLOBAL_FILE, None, None)
    said = found(ctx)
    (issue,) = said["network_coverage_unread"]
    assert "the river network (/wbm/data/network/05min_flwdir.tif) lies" in issue.message
    assert said["network_not_covered"] == [] and said["network_partly_covered"] == []


def test_a_run_with_no_network_file_or_no_dataset_to_judge_says_nothing():
    assert found(ctx_with(None, {SOIL: (MER_AWC, AWC_MERRIMACK)})) == {r: [] for r in found(make_ctx({}))}
    assert all(not v for v in found(ctx_with((GLOBAL_FILE, GLOBAL), {})).values())


def test_the_three_rules_are_those_of_23_9_0_and_26_10_0_only():
    for rule_id in ("network_not_covered", "network_partly_covered", "network_coverage_unread"):
        versions = [v for v in tree.code_versions() if any(r["id"] == rule_id for r in tree.cross_rules(v))]
        assert versions == ["23.9.0", "26.10.0"], rule_id
    levels = {r["id"]: r["level"] for r in tree.cross_rules("26.10.0")}
    assert (levels["network_not_covered"], levels["network_partly_covered"], levels["network_coverage_unread"]) == ("error", "warn", "warn")


# ---- which fields are judged --------------------------------------------------------------------


def test_every_dataset_field_is_judged_except_the_network_the_masks_and_the_aquifers():
    values = {
        "Network": GLOBAL_FILE,
        SOIL: "/wbm/data_init/soil/harmonized_AWC_5min.init",
        ROOT: "7",  # a constant: no file
        "wbmParam": {"oceanMask_file": "/wbm/data/masks/ocean.tif", "endorheicMask": "/wbm/data/masks/endo.tif"},
        "Runoff_mask": {"maskFile": "/wbm/data/masks/states.ascii", "basinIDFile": "/wbm/data/network/ids.asc", "attFile": "/wbm/data/masks/s.csv"},
        "Aquifers": {"Type": "Lumped", "Aqf_ID_File": "/wbm/data/aquifers/ids.tif", "aqfInfiltFr": "/wbm/data/aquifers/f.tif"},
        "Glaciers": {"glMelt": "/wbm/data_init/glaciers/m.init", "glArea": "/wbm/data_init/glaciers/a.init", "glVolume": "/wbm/data_init/glaciers/v.init"},
    }
    ctx = make_ctx(values, "23.9.0")
    ctx.inits = {}
    fields = {t.field for t in cr.covered_fields(ctx)}
    assert fields == {SOIL, "Glaciers.glMelt", "Glaciers.glArea", "Glaciers.glVolume"}
    # and the tree says why each of the others is left out
    nodes = ctx.run.resolved.fields
    assert all(nodes[p].covers_part for p in ("wbmParam.oceanMask_file", "wbmParam.endorheicMask", "Runoff_mask.maskFile", "Runoff_mask.basinIDFile", "Aquifers"))
    assert not any(n.covers_part for p, n in nodes.items() if p.startswith(("MT_", "Glaciers")))


def test_the_tree_names_the_fields_that_share_one_grid_for_the_chooser():
    from app.wbm_init import tree

    group = ["Glaciers.glMelt", "Glaciers.glArea", "Glaciers.glVolume"]
    for version in ("23.9.0", "26.10.0"):
        fields = tree.resolve(version).fields
        assert all(tree.same_grid_peers(fields[p], fields) == group for p in group)
        assert tree.same_grid_peers(fields["MT_Precip.Primary"], fields) == []
