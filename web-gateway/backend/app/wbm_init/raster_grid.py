"""The cell size of a model-input raster, read from its header over HTTP.

WBM opens the first file of some datasets at the start and compares their cell sizes
(`wbm.pl` 675-693: the glacier melt, area and volume of the `Glaciers` module must share one grid).
`cell_size` answers what that comparison needs for one published file, reading only the bytes that
hold it, by ranged `GET`s of the public bucket through `tree_browse.read_range`:

* ESRI ASCII grid (`.asc`, `.ascii`)   the `cellsize` (or `dx` and `dy`) of its header;
* GeoTIFF, classic and BigTIFF, either byte order   IFD 0's ModelPixelScale (33550), else the
                                       ModelTransformation (34264) tag;
* NetCDF classic (`CDF\\x01`, `\\x02`, `\\x05`)   the header is parsed, and the first and last value of the 1-D
                                       longitude and latitude (or x and y) variable are read;
* NetCDF-4 / HDF5   the same two coordinate variables, through h5py over a file-like object whose reads are
                                       blocks of the object (`RangeReader`), in a thread.

A cell size is `abs(last - first) / (n - 1)` of a coordinate, in the unit of the file (degrees for a
geographic grid). Anything else, or a file that cannot be read, has no cell size: `cell_size` returns None
and never raises, since a grid the gateway cannot read is a warning of the checks and not a failure of them.
What was read is kept like the other reads of `model_input`; so is a failure, for `_RETRY_AFTER` seconds.
"""

from __future__ import annotations

import asyncio
import io
import logging
import math
import re
import struct
from typing import NamedTuple

from app.services import tree_browse
from app.wbm_init import model_input
from app.wbm_init.model_input import Location

logger = logging.getLogger(__name__)

BLOCK = tree_browse.PREVIEW_BYTES
#: The most blocks one file may take, so a file the readers wander in is given up on.
MAX_BLOCKS = 96
#: How long a thread of h5py waits for one block.
_BLOCK_TIMEOUT = 60.0
#: The largest NetCDF header that is parsed.
_MAX_HEADER = 16 * 1024 * 1024

_NAMES_X = ("lon", "long", "longitude", "x", "xc", "easting")
_NAMES_Y = ("lat", "latitude", "y", "yc", "northing")

_HDF5_MAGIC = b"\x89HDF\r\n\x1a\n"


class CellSize(NamedTuple):
    """The size of a cell along x and along y, absolute, in the unit of the file's coordinates (degrees for a
    geographic grid)."""

    x: float
    y: float


class _Unreadable(Exception):
    """The file is not one whose cell size this reader can tell."""


# ---------------------------------------------------------------------------
# Ranged reads
# ---------------------------------------------------------------------------


class RangeReader:
    """Random access to a published object by blocks of `BLOCK` bytes, each read once. `read` is a coroutine; for a
    blocking caller (h5py in a thread) `FileLike` adapts it."""

    def __init__(self, location: Location):
        self.location = location
        self.size: int | None = None
        self._blocks: dict[int, bytes] = {}

    async def _block(self, index: int) -> bytes:
        found = self._blocks.get(index)
        if found is not None:
            return found
        if len(self._blocks) >= MAX_BLOCKS:
            raise _Unreadable("it takes too many reads to find the grid")
        loc = self.location
        try:
            data, size = await tree_browse.read_range(loc.kind, loc.artifact_id, loc.path, index * BLOCK, BLOCK)
        except tree_browse.PathNotFound:
            raise _Unreadable("it is not published") from None
        except tree_browse.PreviewUnavailable as exc:
            raise _Unreadable(str(exc)) from exc
        self.size = size
        self._blocks[index] = data
        return data

    async def read(self, start: int, length: int) -> bytes:
        """`length` bytes from `start`, fewer at the end of the object."""
        if start < 0 or length < 0:
            raise _Unreadable("a negative range")
        if self.size is not None:
            length = max(0, min(length, self.size - start))
        if length == 0:
            return b""
        first, last = start // BLOCK, (start + length - 1) // BLOCK
        parts = [await self._block(i) for i in range(first, last + 1)]
        data = b"".join(parts)
        offset = start - first * BLOCK
        return data[offset : offset + length]

    async def total(self) -> int:
        """The object's size in bytes."""
        if self.size is None:
            await self._block(0)
        assert self.size is not None
        return self.size


class FileLike(io.RawIOBase):
    """A read-only, seekable file over a `RangeReader`, for code that wants a file (h5py). Its reads block, so it is
    used from a thread other than the event loop's, which it asks for each block."""

    def __init__(self, reader: RangeReader, loop: asyncio.AbstractEventLoop, size: int):
        super().__init__()
        self._reader, self._loop, self._size = reader, loop, size
        self._pos = 0

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self._pos

    def seek(self, offset: int, whence: int = io.SEEK_SET) -> int:
        base = {io.SEEK_SET: 0, io.SEEK_CUR: self._pos, io.SEEK_END: self._size}[whence]
        self._pos = max(0, base + offset)
        return self._pos

    def readinto(self, buffer) -> int:
        view = memoryview(buffer).cast("B")
        future = asyncio.run_coroutine_threadsafe(self._reader.read(self._pos, len(view)), self._loop)
        data = future.result(_BLOCK_TIMEOUT)
        view[: len(data)] = data
        self._pos += len(data)
        return len(data)


def _cell(x: float, y: float) -> CellSize:
    x, y = abs(x), abs(y)
    if not (math.isfinite(x) and math.isfinite(y)) or x <= 0 or y <= 0:
        raise _Unreadable("its cell size is not a positive number")
    return CellSize(x, y)


def _spacing(first: float, last: float, n: int) -> float:
    return abs(last - first) / (n - 1)


# ---------------------------------------------------------------------------
# ESRI ASCII grid
# ---------------------------------------------------------------------------


async def _ascii_grid(reader: RangeReader) -> CellSize:
    head = (await reader.read(0, 4096)).decode("ascii", "replace")
    keys: dict[str, float] = {}
    for line in head.splitlines():
        parts = line.split()
        if len(parts) != 2 or not parts[0][:1].isalpha():
            break
        try:
            keys[parts[0].lower()] = float(parts[1])
        except ValueError:
            break
    if "cellsize" in keys:
        dx = dy = keys["cellsize"]
    elif "dx" in keys and "dy" in keys:
        dx, dy = keys["dx"], keys["dy"]
    else:
        raise _Unreadable("its header has no cellsize")
    return _cell(dx, dy)


# ---------------------------------------------------------------------------
# GeoTIFF
# ---------------------------------------------------------------------------

_TIFF_PIXEL_SCALE = 33550
_TIFF_TRANSFORMATION = 34264
_TIFF_DOUBLE = 12
_MAX_TIFF_ENTRIES = 4096


async def _geotiff(reader: RangeReader) -> CellSize:
    head = await reader.read(0, 16)
    if head[:2] == b"II":
        end = "<"
    elif head[:2] == b"MM":
        end = ">"
    else:
        raise _Unreadable("it is not a TIFF")
    version = struct.unpack_from(end + "H", head, 2)[0]
    if version == 42:
        big, offset = False, struct.unpack_from(end + "I", head, 4)[0]
    elif version == 43:
        if len(head) < 16 or struct.unpack_from(end + "H", head, 4)[0] != 8:
            raise _Unreadable("a BigTIFF with offsets that are not 8 bytes")
        big, offset = True, struct.unpack_from(end + "Q", head, 8)[0]
    else:
        raise _Unreadable("it is not a TIFF")
    count_size, entry_size, value_size = (8, 20, 8) if big else (2, 12, 4)
    raw = await reader.read(offset, count_size)
    if len(raw) < count_size:
        raise _Unreadable("its first directory is cut short")
    count = struct.unpack(end + ("Q" if big else "H"), raw)[0]
    if count > _MAX_TIFF_ENTRIES:
        raise _Unreadable("its first directory is too large")
    table = await reader.read(offset + count_size, count * entry_size)
    if len(table) < count * entry_size:
        raise _Unreadable("its first directory is cut short")
    tags: dict[int, tuple[int, int, bytes]] = {}
    for n in range(count):
        entry = table[n * entry_size : (n + 1) * entry_size]
        tag, kind, items = struct.unpack_from(end + ("HHQ" if big else "HHI"), entry, 0)
        tags[tag] = (kind, items, entry[entry_size - value_size :])

    async def doubles(tag: int) -> list[float] | None:
        found = tags.get(tag)
        if found is None:
            return None
        kind, items, value = found
        if kind != _TIFF_DOUBLE or not 0 < items <= 16:
            raise _Unreadable("its georeferencing tag is not a list of doubles")
        if items * 8 <= value_size:
            data = value[: items * 8]
        else:
            data = await reader.read(struct.unpack(end + ("Q" if big else "I"), value)[0], items * 8)
        if len(data) < items * 8:
            raise _Unreadable("its georeferencing tag is cut short")
        return list(struct.unpack(end + f"{items}d", data))

    scale = await doubles(_TIFF_PIXEL_SCALE)
    if scale is not None and len(scale) >= 2:
        return _cell(scale[0], scale[1])
    matrix = await doubles(_TIFF_TRANSFORMATION)
    if matrix is not None and len(matrix) == 16:
        return _cell(math.hypot(matrix[0], matrix[4]), math.hypot(matrix[1], matrix[5]))
    raise _Unreadable("it has no georeferencing tag")


# ---------------------------------------------------------------------------
# NetCDF classic
# ---------------------------------------------------------------------------

#: nc_type -> (struct code, size)
_NC_TYPES = {
    1: ("b", 1), 2: ("c", 1), 3: ("h", 2), 4: ("i", 4), 5: ("f", 4), 6: ("d", 8),
    7: ("B", 1), 8: ("H", 2), 9: ("I", 4), 10: ("q", 8), 11: ("Q", 8),
}


class _Short(Exception):
    """The header is longer than what was read."""


class _Header:
    """A cursor over the bytes of a classic NetCDF header (big-endian)."""

    def __init__(self, data: bytes, wide: bool):
        self.data, self.pos, self.wide = data, 0, wide

    def take(self, n: int) -> bytes:
        if self.pos + n > len(self.data):
            raise _Short
        out = self.data[self.pos : self.pos + n]
        self.pos += n
        return out

    def u32(self) -> int:
        return struct.unpack(">I", self.take(4))[0]

    def count(self) -> int:
        """A non-negative number: 32 bits, 64 in CDF-5."""
        return struct.unpack(">Q", self.take(8))[0] if self.wide else self.u32()

    def name(self) -> str:
        n = self.count()
        raw = self.take(n)
        self.take(-n % 4)
        return raw.decode("utf-8", "replace")

    def attributes(self) -> None:
        tag, n = self.u32(), self.count()
        if tag not in (0, 12) or (tag == 0 and n):
            raise _Unreadable("its attribute list is not one")
        for _ in range(n):
            self.name()
            kind = self.u32()
            if kind not in _NC_TYPES:
                raise _Unreadable("an attribute type it does not know")
            size = self.count() * _NC_TYPES[kind][1]
            self.take(size + (-size % 4))


class _Variable(NamedTuple):
    name: str
    dims: tuple[int, ...]
    kind: int
    begin: int


def _parse_classic(data: bytes) -> tuple[list[tuple[str, int]], list[_Variable]]:
    header = _Header(data, data[3] == 5)
    header.take(4)
    header.count()  # the number of records
    tag, n = header.u32(), header.count()
    if tag not in (0, 10) or (tag == 0 and n):
        raise _Unreadable("its dimension list is not one")
    dims = [(header.name(), header.count()) for _ in range(n)]
    header.attributes()
    tag, n = header.u32(), header.count()
    if tag not in (0, 11) or (tag == 0 and n):
        raise _Unreadable("its variable list is not one")
    variables = []
    for _ in range(n):
        name = header.name()
        ids = tuple(header.count() for _ in range(header.count()))
        header.attributes()
        kind = header.u32()
        if kind not in _NC_TYPES:
            raise _Unreadable("a variable type it does not know")
        header.count()  # vsize
        begin = struct.unpack(">Q", header.take(8))[0] if data[3] >= 2 else header.u32()
        variables.append(_Variable(name, ids, kind, begin))
    return dims, variables


def _coordinate(variables: list[_Variable], dims: list[tuple[str, int]], names: tuple[str, ...]) -> _Variable | None:
    found = [v for v in variables if v.name.lower() in names and len(v.dims) == 1 and v.dims[0] < len(dims)]
    # the variable of the dimension of its own name first (the netCDF convention for a coordinate)
    found.sort(key=lambda v: dims[v.dims[0]][0] != v.name)
    return found[0] if found else None


async def _netcdf_classic(reader: RangeReader) -> CellSize:
    size = await reader.total()
    want = BLOCK
    while True:
        data = await reader.read(0, min(want, size))
        try:
            dims, variables = _parse_classic(data)
            break
        except _Short:
            if len(data) >= size or want >= _MAX_HEADER:
                raise _Unreadable("its header is cut short") from None
            want *= 4
        except struct.error:
            raise _Unreadable("its header is malformed") from None
    spacings = []
    for names in (_NAMES_X, _NAMES_Y):
        var = _coordinate(variables, dims, names)
        if var is None:
            raise _Unreadable("it has no longitude and latitude variable")
        length = dims[var.dims[0]][1]
        if length < 2:  # the record dimension has length 0 in the header
            raise _Unreadable("a coordinate with fewer than two values, or along the record dimension")
        code, width = _NC_TYPES[var.kind]
        if code == "c":
            raise _Unreadable("a coordinate of characters")
        raw_first = await reader.read(var.begin, width)
        raw_last = await reader.read(var.begin + (length - 1) * width, width)
        if len(raw_first) < width or len(raw_last) < width:
            raise _Unreadable("a coordinate beyond the end of the file")
        spacings.append(
            _spacing(struct.unpack(">" + code, raw_first)[0], struct.unpack(">" + code, raw_last)[0], length)
        )
    return _cell(spacings[0], spacings[1])


# ---------------------------------------------------------------------------
# NetCDF-4 / HDF5
# ---------------------------------------------------------------------------


def _hdf5_cell_size(file_like: FileLike) -> CellSize:
    """The cell size from the coordinate variables of an HDF5 file (blocking: run it in a thread)."""
    try:
        import h5py
    except ImportError as exc:  # the dependency is in requirements.txt; a bare checkout may lack it
        raise _Unreadable("h5py is not installed") from exc
    try:
        with h5py.File(file_like, "r") as h5:
            spacings = []
            for names in (_NAMES_X, _NAMES_Y):
                candidates = [
                    k for k in h5.keys()
                    if k.lower() in names and isinstance(h5[k], h5py.Dataset) and len(h5[k].shape) == 1
                ]
                candidates.sort(key=lambda k: names.index(k.lower()))
                if not candidates:
                    raise _Unreadable("it has no longitude and latitude variable")
                ds = h5[candidates[0]]
                n = ds.shape[0]
                if n < 2:
                    raise _Unreadable("a coordinate with fewer than two values")
                spacings.append(_spacing(float(ds[0]), float(ds[n - 1]), n))
    except _Unreadable:
        raise
    except Exception as exc:  # h5py raises OSError, KeyError, ValueError... for what it cannot read
        raise _Unreadable(f"h5py could not read it ({exc})") from exc
    return _cell(spacings[0], spacings[1])


async def _hdf5(reader: RangeReader) -> CellSize:
    size = await reader.total()
    return await asyncio.to_thread(_hdf5_cell_size, FileLike(reader, asyncio.get_running_loop(), size))


# ---------------------------------------------------------------------------
# The entry point
# ---------------------------------------------------------------------------

_ASCII_SUFFIX = re.compile(r"\.(asc|ascii)$", re.IGNORECASE)


async def _read(location: Location) -> CellSize:
    reader = RangeReader(location)
    if _ASCII_SUFFIX.search(location.path):
        return await _ascii_grid(reader)
    magic = await reader.read(0, 8)
    if magic[:4] in (b"II*\x00", b"MM\x00*", b"II+\x00", b"MM\x00+"):
        return await _geotiff(reader)
    if magic[:3] == b"CDF" and magic[3:4] in (b"\x01", b"\x02", b"\x05"):
        return await _netcdf_classic(reader)
    if magic == _HDF5_MAGIC:
        return await _hdf5(reader)
    raise _Unreadable("it is not a raster format whose grid the gateway reads")


async def cell_size(location: Location) -> CellSize | None:
    """The cell size of the raster at `location`, or None when the gateway cannot tell it (a format it does not
    read, a file that is absent or cannot be read). Never raises."""
    key = (location.kind, location.artifact_id, location.path)
    cached = model_input._grids.get(key)
    if cached is not None:
        model_input._grids.move_to_end(key)
        return CellSize(*cached)
    failed_key = (location.kind, location.artifact_id, location.path + "\0grid")
    if model_input._recently_failed(failed_key) is not None:
        return None
    try:
        found = await _read(location)
    except _Unreadable as exc:
        logger.info("No cell size for %s: %s", location.path, exc)
        model_input._fail(failed_key, model_input.Unavailable(str(exc)))
        return None
    except (struct.error, ValueError, OSError, asyncio.TimeoutError, TimeoutError) as exc:
        logger.warning("Could not read the grid of %s: %s", location.path, exc)
        model_input._fail(failed_key, model_input.Unavailable(str(exc)))
        return None
    model_input._remember(model_input._grids, key, tuple(found))
    return found
