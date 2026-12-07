"""The cell size and the extent of a model-input raster, read from its header (`app.wbm_init.raster_grid`), on small synthetic files in
the formats a published input holds: ESRI ASCII, GeoTIFF (classic and BigTIFF, both byte orders, the georeferencing
tag behind the first block of the file), NetCDF classic (CDF-1, 2 and 5) and NetCDF-4 / HDF5 written with h5py. The
files are served by the in-memory bucket (`tests/s3_fake.py`); no test reads the network.
"""

from __future__ import annotations

import asyncio
import io
import struct

import pytest

from app.wbm_init import model_input, raster_grid
from app.wbm_init.model_input import Location
from s3_fake import FakeBucket

ID = "a" * 64


@pytest.fixture
def bucket(monkeypatch) -> FakeBucket:
    return FakeBucket().install(monkeypatch)


def run(coro):
    return asyncio.run(coro)


def read(bucket: FakeBucket, name: str, data: bytes) -> raster_grid.CellSize | None:
    bucket.put(f"model-inputs/{ID}/{name}", data)
    return run(raster_grid.cell_size(Location("model-inputs", ID, name)))


def approx(found: raster_grid.CellSize | None, x: float, y: float | None = None) -> None:
    assert found is not None
    assert found.x == pytest.approx(x, rel=1e-9) and found.y == pytest.approx(x if y is None else y, rel=1e-9)


# ---- ESRI ASCII grid ----------------------------------------------------------------------------


@pytest.mark.parametrize("name", ["a.asc", "a.ascii", "A.ASC"])
def test_an_ascii_grid_has_the_cellsize_of_its_header(bucket, name):
    text = "ncols 3\nnrows 2\nxllcorner -180\nyllcorner -90\nCELLSIZE 0.083333333\nNODATA_value -9999\n1 2 3\n4 5 6\n"
    approx(read(bucket, name, text.encode()), 0.083333333)


def test_an_ascii_grid_may_give_dx_and_dy_and_has_no_cell_size_without_either(bucket):
    approx(read(bucket, "dx.asc", b"ncols 3\nnrows 2\nxllcorner 0\nyllcorner 0\ndx 0.5\ndy 0.25\n1 2 3\n"), 0.5, 0.25)
    assert read(bucket, "none.asc", b"ncols 3\nnrows 2\nxllcorner 0\nyllcorner 0\n1 2 3\n") is None
    assert read(bucket, "zero.asc", b"ncols 3\nnrows 2\ncellsize 0\n1 2 3\n") is None


# ---- GeoTIFF ------------------------------------------------------------------------------------

#: where the georeferencing data sits in a file whose first block is full: past the first 256 KiB
FAR = 300_000


def tiff(
    order: str, big: bool, *, scale=None, matrix=None, far: bool = False, size=None, tie=None, point: bool = False
) -> bytes:
    """A TIFF of IFD 0 with the georeferencing tags given (ModelPixelScale, else ModelTransformation) and an image
    width, as `order` is `II` or `MM` and `big` makes it a BigTIFF. `size` is `(width, length)` of the image (the
    width alone is 3 without it, and no length), `tie` a ModelTiepoint (six numbers), `point` a GeoKeyDirectory that
    says PixelIsPoint."""
    e = "<" if order == "II" else ">"
    tags: list[tuple[int, int, bytes]] = [(256, 3, struct.pack(e + "H", size[0] if size else 3) + b"\x00\x00")]  # ImageWidth, a SHORT
    if size:
        tags.append((257, 4, struct.pack(e + "I", size[1])))  # ImageLength, a LONG
    blobs: list[tuple[int, int, int, bytes]] = []  # (tag, count, type, payload)
    if tie is not None:
        blobs.append((33922, 6, 12, struct.pack(e + "6d", *tie)))
    if point:  # GeoKeyDirectory: version 1.1.0, one key: GTRasterTypeGeoKey (1025) = 2, PixelIsPoint
        blobs.append((34735, 8, 3, struct.pack(e + "8H", 1, 1, 0, 1, 1025, 0, 1, 2)))
    if scale is not None:
        blobs.append((33550, 3, 12, struct.pack(e + "3d", *scale)))
    if matrix is not None:
        blobs.append((34264, 16, 12, struct.pack(e + "16d", *matrix)))
    value_size, entry_size = (8, 20) if big else (4, 12)
    header_size = 16 if big else 8
    ifd_size = (8 if big else 2) + entry_size * (len(tags) + len(blobs)) + (8 if big else 4)
    data_at = FAR if far else header_size + ifd_size
    out = bytearray(order.encode())
    out += struct.pack(e + "H", 43 if big else 42)
    out += struct.pack(e + "HHQ", 8, 0, header_size) if big else struct.pack(e + "I", header_size)
    out += struct.pack(e + ("Q" if big else "H"), len(tags) + len(blobs))
    entries: list[tuple[int, bytes]] = [(t, struct.pack(e + ("HHQ" if big else "HHI"), t, k, 1) + v.ljust(value_size, b"\x00")) for t, k, v in tags]
    payload = bytearray()
    for tag, count, kind, data in blobs:
        offset = data_at + len(payload)
        entries.append((tag, struct.pack(e + ("HHQ" if big else "HHI"), tag, kind, count) + struct.pack(e + ("Q" if big else "I"), offset)))
        payload += data
    for _, entry in sorted(entries):
        out += entry
    out += struct.pack(e + ("Q" if big else "I"), 0)
    assert len(out) == header_size + ifd_size
    out += b"\x00" * (data_at - len(out))
    return bytes(out + payload)


@pytest.mark.parametrize("order", ["II", "MM"])
@pytest.mark.parametrize("big", [False, True])
@pytest.mark.parametrize("far", [False, True])
def test_a_geotiff_has_the_pixel_scale_of_its_first_directory(bucket, order, big, far):
    approx(read(bucket, "g.tif", tiff(order, big, scale=(0.1, 0.1, 0.0), far=far)), 0.1)
    approx(read(bucket, "h.tiff", tiff(order, big, scale=(0.0083333333, 0.0083333334, 0.0), far=far)), 0.0083333333, 0.0083333334)


@pytest.mark.parametrize("order", ["II", "MM"])
def test_a_geotiff_without_a_pixel_scale_has_the_cell_size_of_its_transformation(bucket, order):
    matrix = (0.0, -0.25, 0.0, 10.0, 0.5, 0.0, 0.0, 20.0, 0, 0, 1, 0, 0, 0, 0, 1)  # rotated: a cell is 0.5 by 0.25
    approx(read(bucket, "m.tif", tiff(order, False, matrix=matrix)), 0.5, 0.25)


def test_a_geotiff_with_no_georeferencing_or_cut_short_has_none(bucket):
    assert read(bucket, "plain.tif", tiff("II", False)) is None
    assert read(bucket, "cut.tif", tiff("II", False, scale=(0.1, 0.1, 0.0))[:30]) is None
    assert read(bucket, "bad.tif", b"II*\x00" + struct.pack("<I", 10**9)) is None


# ---- NetCDF classic -----------------------------------------------------------------------------


def nc_classic(version: int, lon: list[float], lat: list[float], *, lat_name: str = "lat", order=("lon", "lat")) -> bytes:
    """A classic NetCDF file (`version` 1, 2 or 5) with the 1-D coordinate variables `lon` and `lat` as doubles, a
    global attribute and a 2-D variable `v(lat, lon)` of floats, as the writers of the published files lay it out."""
    wide = version == 5
    big = ">Q" if wide else ">I"

    def num(n: int) -> bytes:
        return struct.pack(big, n)

    def name(text: str) -> bytes:
        raw = text.encode()
        return num(len(raw)) + raw + b"\x00" * (-len(raw) % 4)

    dims = {"lat": len(lat), "lon": len(lon)}
    dim_names = ["lat", "lon"]
    offsets = {"lon": 0, "lat": 0, "v": 0}

    def header(offsets) -> bytes:
        out = b"CDF" + bytes([version]) + num(0)
        out += struct.pack(">I", 10) + num(2) + b"".join(name(d) + num(dims[d]) for d in dim_names)
        title = b"grid"
        out += struct.pack(">I", 12) + num(1) + name("title") + struct.pack(">I", 2) + num(4) + title
        out += struct.pack(">I", 11) + num(3)
        for var, ids, kind, size in (("lon", [1], 6, 8 * len(lon)), ("lat", [0], 6, 8 * len(lat)), ("v", [0, 1], 5, 4 * len(lat) * len(lon))):
            out += name(var if var != "lat" else lat_name) + num(len(ids)) + b"".join(num(i) for i in ids)
            out += struct.pack(">I", 0) + num(0)  # no attributes
            out += struct.pack(">I", kind) + num(size)
            out += struct.pack(">Q" if version >= 2 else ">I", offsets[var])
        return out

    size = len(header(offsets))
    offsets["lon"] = size
    offsets["lat"] = size + 8 * len(lon)
    offsets["v"] = offsets["lat"] + 8 * len(lat)
    body = struct.pack(f">{len(lon)}d", *lon) + struct.pack(f">{len(lat)}d", *lat) + b"\x00" * (4 * len(lat) * len(lon))
    return header(offsets) + body


@pytest.mark.parametrize("version", [1, 2, 5])
def test_a_classic_netcdf_has_the_spacing_of_its_longitude_and_latitude(bucket, version):
    lon = [-179.95 + 0.1 * i for i in range(3600)]
    lat = [89.95 - 0.1 * i for i in range(1800)]  # north to south
    approx(read(bucket, f"c{version}.nc", nc_classic(version, lon, lat)), 0.1)


def test_a_classic_netcdf_may_name_its_coordinates_latitude_and_have_cells_that_are_not_square(bucket):
    found = read(bucket, "r.nc", nc_classic(1, [0.0, 0.5, 1.0], [10.0, 9.9, 9.8, 9.7], lat_name="latitude"))
    approx(found, 0.5, 0.1)


def test_a_classic_netcdf_without_coordinates_or_with_one_value_has_none(bucket):
    assert read(bucket, "n.nc", nc_classic(1, [0.0, 1.0], [0.0, 1.0], lat_name="row")) is None
    assert read(bucket, "one.nc", nc_classic(1, [0.0], [0.0, 1.0])) is None


# ---- NetCDF-4 / HDF5 ----------------------------------------------------------------------------


def hdf5(lon: list[float], lat: list[float], *, big: bool = False) -> bytes:
    h5py = pytest.importorskip("h5py")
    numpy = pytest.importorskip("numpy")
    buf = io.BytesIO()
    with h5py.File(buf, "w") as f:
        f.create_dataset("lon", data=numpy.array(lon, dtype="f8"))
        f.create_dataset("latitude", data=numpy.array(lat, dtype="f4"))
        if big:  # the coordinates are read from a file much larger than a block
            f.create_dataset("v", shape=(len(lat), len(lon), 4), dtype="f4", chunks=(10, 10, 4))
            f["v"][:, :, :] = numpy.random.default_rng(1).random((len(lat), len(lon), 4)).astype("f4")
    return buf.getvalue()


def test_an_hdf5_netcdf_has_the_spacing_of_its_coordinate_variables(bucket):
    lon = [-179.95 + 0.1 * i for i in range(3600)]
    lat = [89.95 - 0.1 * i for i in range(1800)]
    found = read(bucket, "h.nc", hdf5(lon, lat))
    assert found is not None and found.x == pytest.approx(0.1, rel=1e-9) and found.y == pytest.approx(0.1, rel=1e-6)


def test_an_hdf5_file_larger_than_its_blocks_is_read_by_a_few_ranged_requests(bucket):
    data = hdf5([0.5 * i for i in range(720)], [90.0 - 0.5 * i for i in range(360)], big=True)
    assert len(data) > 4 * raster_grid.BLOCK  # a file this size is not fetched whole
    approx(read(bucket, "big.nc", data), 0.5)
    gets = [call for call in bucket.calls if call[0] == "get"]
    assert 0 < len(gets) <= 6 and len(gets) < len(data) // raster_grid.BLOCK


def test_an_hdf5_file_without_coordinates_has_none(bucket):
    h5py = pytest.importorskip("h5py")
    buf = io.BytesIO()
    with h5py.File(buf, "w") as f:
        f.create_dataset("v", data=[1.0, 2.0])
    assert read(bucket, "none.nc", buf.getvalue()) is None


# ---- what is not read -----------------------------------------------------------------------------


def test_what_the_reader_does_not_know_or_cannot_read_has_no_cell_size_and_is_not_an_error(bucket):
    assert read(bucket, "x.nc", b"x") is None  # what the recorded inputs hold for a data file
    assert read(bucket, "t.nc", b"not a raster at all") is None
    assert read(bucket, "e.tif", b"") is None
    assert run(raster_grid.cell_size(Location("model-inputs", ID, "missing.tif"))) is None
    bucket.fail = OSError("the bucket is down")
    bucket.put(f"model-inputs/{ID}/down.tif", tiff("II", False, scale=(0.1, 0.1, 0.0)))
    assert run(raster_grid.cell_size(Location("model-inputs", ID, "down.tif"))) is None


def test_a_read_is_kept_and_so_is_a_failure(bucket):
    name = "k.tif"
    approx(read(bucket, name, tiff("II", False, scale=(0.1, 0.1, 0.0))), 0.1)
    calls = len(bucket.calls)
    approx(run(raster_grid.cell_size(Location("model-inputs", ID, name))), 0.1)
    assert len(bucket.calls) == calls  # published files are immutable by id: read once
    assert read(bucket, "bad.nc", b"not a raster at all") is None
    calls = len(bucket.calls)
    assert run(raster_grid.cell_size(Location("model-inputs", ID, "bad.nc"))) is None
    assert len(bucket.calls) == calls  # not asked again within the retry time
    model_input.reset()
    assert run(raster_grid.cell_size(Location("model-inputs", ID, "bad.nc"))) is None
    assert len(bucket.calls) > calls


# ---- the extent ---------------------------------------------------------------------------------


def edges(found: raster_grid.Extent | None, west: float, east: float, south: float, north: float, tol: float = 1e-9) -> None:
    assert found is not None
    assert tuple(found) == pytest.approx((west, east, south, north), abs=tol)


def extent_of(bucket: FakeBucket, name: str, data: bytes) -> raster_grid.Extent | None:
    bucket.put(f"model-inputs/{ID}/{name}", data)
    return run(raster_grid.extent(Location("model-inputs", ID, name)))


def test_an_ascii_grid_has_the_extent_of_its_corner_and_its_size(bucket):
    text = "ncols 4\nnrows 2\nxllcorner -10\nyllcorner 40\ncellsize 0.5\n1 2 3 4\n5 6 7 8\n"
    edges(extent_of(bucket, "a.asc", text.encode()), -10, -8, 40, 41)
    # a grid given by its centre starts half a cell out; dx and dy may differ
    text = "ncols 4\nnrows 2\nxllcenter -10\nyllcenter 40\ndx 0.5\ndy 1\n1 2 3 4\n5 6 7 8\n"
    edges(extent_of(bucket, "c.asc", text.encode()), -10.25, -8.25, 39.5, 41.5)
    # a header without a size or a corner has a cell size and no extent
    text = "ncols 4\nnrows 2\ncellsize 0.5\n1 2 3 4\n"
    approx(read(bucket, "n.asc", text.encode()), 0.5)
    assert extent_of(bucket, "n.asc", text.encode()) is None


@pytest.mark.parametrize("order", ["II", "MM"])
@pytest.mark.parametrize("big", [False, True])
def test_a_geotiff_has_the_extent_of_its_tie_point_and_its_size(bucket, order, big):
    # 360 by 145 cells of 5 arc-minutes... in tenths: 3600 x 1450 at 0.1, the corner of the first pixel at (-180, 85)
    data = tiff(order, big, scale=(0.1, 0.1, 0.0), size=(3600, 1450), tie=(0, 0, 0, -180.0, 85.0, 0.0))
    edges(extent_of(bucket, f"g{order}{big}.tif", data), -180, 180, -60, 85)


def test_a_pixel_is_point_geotiff_starts_half_a_cell_out(bucket):
    data = tiff("II", False, scale=(0.5, 0.5, 0.0), size=(720, 360), tie=(0, 0, 0, -179.75, 89.75, 0.0), point=True)
    edges(extent_of(bucket, "p.tif", data), -180, 180, -90, 90)


def test_a_geotiff_with_a_transformation_has_its_corners(bucket):
    matrix = (0.25, 0.0, 0.0, 10.0, 0.0, -0.5, 0.0, 20.0, 0, 0, 1, 0, 0, 0, 0, 1)
    edges(extent_of(bucket, "m.tif", tiff("II", False, matrix=matrix, size=(8, 4))), 10, 12, 18, 20)
    rotated = (0.0, -0.25, 0.0, 10.0, 0.5, 0.0, 0.0, 20.0, 0, 0, 1, 0, 0, 0, 0, 1)
    approx(read(bucket, "r.tif", tiff("II", False, matrix=rotated, size=(8, 4))), 0.5, 0.25)
    assert extent_of(bucket, "r.tif", tiff("II", False, matrix=rotated, size=(8, 4))) is None


def test_a_geotiff_without_a_tie_point_or_a_length_has_a_cell_size_and_no_extent(bucket):
    approx(read(bucket, "no_tie.tif", tiff("II", False, scale=(0.1, 0.1, 0.0), size=(10, 10))), 0.1)
    assert extent_of(bucket, "no_tie.tif", tiff("II", False, scale=(0.1, 0.1, 0.0), size=(10, 10))) is None
    approx(read(bucket, "no_len.tif", tiff("II", False, scale=(0.1, 0.1, 0.0), tie=(0, 0, 0, 0.0, 1.0, 0.0))), 0.1)
    assert extent_of(bucket, "no_len.tif", tiff("II", False, scale=(0.1, 0.1, 0.0), tie=(0, 0, 0, 0.0, 1.0, 0.0))) is None


@pytest.mark.parametrize("version", [1, 2, 5])
def test_a_classic_netcdf_extends_half_a_cell_past_its_first_and_last_coordinate(bucket, version):
    lon = [-72.3 + 0.05 + 0.1 * i for i in range(17)]
    lat = [44.2 - 0.05 - 0.1 * i for i in range(20)]  # north to south
    edges(extent_of(bucket, f"c{version}.nc", nc_classic(version, lon, lat)), -72.3, -70.6, 42.2, 44.2)


def test_a_netcdf_that_names_its_longitude_and_latitude_the_wrong_way_round_is_read_by_what_they_hold(bucket):
    # the published RicePercolationRate.nc: 720 values from -179.75 named latitude, 360 from -89.75 named longitude
    swapped = nc_classic(1, [-89.75 + 0.5 * i for i in range(360)], [-179.75 + 0.5 * i for i in range(720)], lat_name="latitude")
    edges(extent_of(bucket, "swapped.nc", swapped), -180, 180, -90, 90)
    # a latitude whose cells reach half a cell past the pole (MERRA-2's 90.25) is not a mistake of names
    edges(extent_of(bucket, "pole.nc", nc_classic(1, [0.0, 0.625, 1.25], [89.0, 89.5, 90.0])), -0.3125, 1.5625, 88.75, 90.25)


def test_an_hdf5_netcdf_has_the_extent_of_its_coordinate_variables(bucket):
    lon = [-179.95 + 0.1 * i for i in range(3600)]
    lat = [89.95 - 0.1 * i for i in range(1800)]
    edges(extent_of(bucket, "h.nc", hdf5(lon, lat)), -180, 180, -90, 90, tol=1e-5)  # the latitude is stored in 4 bytes


def test_the_cell_size_and_the_extent_come_from_one_read(bucket):
    data = tiff("II", False, scale=(0.1, 0.1, 0.0), size=(10, 10), tie=(0, 0, 0, 0.0, 1.0, 0.0))
    edges(extent_of(bucket, "one.tif", data), 0, 1, 0, 1)
    calls = len(bucket.calls)
    approx(run(raster_grid.cell_size(Location("model-inputs", ID, "one.tif"))), 0.1)
    edges(run(raster_grid.extent(Location("model-inputs", ID, "one.tif"))), 0, 1, 0, 1)
    assert len(bucket.calls) == calls
    assert extent_of(bucket, "x.nc", b"x") is None  # what is not a raster has neither


def test_a_netcdf_with_one_coordinate_value_has_no_extent_because_it_has_no_cell_size(bucket):
    assert extent_of(bucket, "one.nc", nc_classic(1, [0.0], [0.0, 1.0])) is None
