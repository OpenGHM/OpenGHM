"""Describing a river-network grid from the file itself (ADR 0047, 0048).

A model input's ``networks[]`` entry says where a network lies (``spatialCoverage``), how fine it
is (``resolution``) and how many cells WBM simulates on it (``cells``). All three are in the file:

* an ESRI ASCII grid (``.asc``) carries ``ncols``, ``nrows``, a lower-left corner (``xllcorner`` /
  ``yllcorner``, or ``xllcenter`` / ``yllcenter``), ``cellsize`` and ``NODATA_value`` in its header;
* a GeoTIFF (``.tif``) carries ``ModelPixelScale`` and ``ModelTiepoint`` and, for GDAL, a
  ``GDAL_NODATA`` tag.

``cells`` is the number of cells that are not nodata. Measured 2026-11-24 against the four
networks of the Digital river network input, it equals WBM's logged "WBM Network cells" for each:
Wyoming 67480, CONUS 186615, Merrimack 154 and the global 5 arc-minute grid 2302331.

The TIFF reader is pure Python on purpose (the toolkit installs from pure-Python wheels on
Anvil). It reads classic little- or big-endian TIFF with strips, uncompressed or LZW, one sample
per pixel at 8, 16 or 32 bits, with no predictor or the horizontal one. Anything else raises
:class:`OpenghmError` rather than guessing.
"""

from __future__ import annotations

import struct
import sys
from array import array
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from .errors import OpenghmError

#: File suffixes (lower case) that are network grids.
NETWORK_SUFFIXES = (".asc", ".tif", ".tiff")

_DEGREES = 4  # decimals kept in a coverage limit: 0.0001 degree is about 11 m


def is_network_file(rel: str) -> bool:
    """True for a file under ``network/`` that is a grid this module reads."""
    return rel.startswith("network/") and rel.lower().endswith(NETWORK_SUFFIXES)


def describe_network(path: Path) -> dict:
    """``{"spatialCoverage", "resolution", "cells"}`` of the grid at ``path``."""
    path = Path(path)
    suffix = path.suffix.lower()
    try:
        if suffix == ".asc":
            west, south, ncols, nrows, sx, sy, cells = _read_asc(path)
        elif suffix in (".tif", ".tiff"):
            west, south, ncols, nrows, sx, sy, cells = _read_tiff(path)
        else:
            raise OpenghmError("not a network grid (.asc, .tif)")
    except OpenghmError as e:
        raise OpenghmError(f"{path.name}: {e}") from None
    if abs(sx - sy) > 1e-6 * max(sx, sy):
        raise OpenghmError(f"{path.name}: cells are not square ({sx} by {sy} degrees)")
    east = west + ncols * sx
    north = south + nrows * sy
    if not (-180.0 - 1e-6 <= west < east <= 180.0 + 1e-6 and -90.0 - 1e-6 <= south < north <= 90.0 + 1e-6):
        raise OpenghmError(
            f"{path.name}: the grid lies outside the longitude/latitude range "
            f"(W{west} E{east} S{south} N{north}); only EPSG:4326 networks are read"
        )
    return {
        "spatialCoverage": {
            "northlimit": round(north, _DEGREES),
            "southlimit": round(south, _DEGREES),
            "eastlimit": round(east, _DEGREES),
            "westlimit": round(west, _DEGREES),
            "units": "Decimal degrees",
            "projection": "EPSG:4326",
        },
        "resolution": _resolution(sx),
        "cells": cells,
    }


def _resolution(cellsize_deg: float) -> dict:
    """Arc-minutes when the cell is a whole number of them, else degrees."""
    arcmin = cellsize_deg * 60.0
    if abs(arcmin - round(arcmin)) <= 1e-4 * arcmin and round(arcmin) >= 1:
        return {"value": int(round(arcmin)), "unit": "arc-minute"}
    return {"value": round(cellsize_deg, 6), "unit": "degree"}


# --- ESRI ASCII grid ------------------------------------------------------------------------------


def _read_asc(path: Path) -> Tuple[float, float, int, int, float, float, int]:
    header: Dict[str, str] = {}
    keys = ("ncols", "nrows", "xllcorner", "yllcorner", "xllcenter", "yllcenter", "cellsize", "nodata_value")
    with path.open("r", encoding="ascii", errors="replace") as fh:
        while True:
            pos = fh.tell()
            line = fh.readline()
            if not line:
                break
            parts = line.split()
            if len(parts) == 2 and parts[0].lower() in keys:
                header[parts[0].lower()] = parts[1]
                continue
            if not parts:
                continue
            fh.seek(pos)
            break
        try:
            ncols, nrows = int(header["ncols"]), int(header["nrows"])
            cellsize = float(header["cellsize"])
            if "xllcorner" in header and "yllcorner" in header:
                west, south = float(header["xllcorner"]), float(header["yllcorner"])
            else:
                west = float(header["xllcenter"]) - cellsize / 2
                south = float(header["yllcenter"]) - cellsize / 2
        except (KeyError, ValueError):
            raise OpenghmError("not an ESRI ASCII grid: the header lacks ncols, nrows, cellsize or a lower-left corner")
        if ncols < 1 or nrows < 1 or cellsize <= 0:
            raise OpenghmError("the grid header has a non-positive size")
        nodata = float(header["nodata_value"]) if "nodata_value" in header else -9999.0
        cells = 0
        total = 0
        for line in fh:
            tokens = line.split()
            if not tokens:
                continue
            total += len(tokens)
            nd = 0
            for tok in set(tokens):
                try:
                    is_nodata = float(tok) == nodata
                except ValueError:
                    raise OpenghmError(f"not an ESRI ASCII grid: {tok!r} is not a number")
                if is_nodata:
                    nd += tokens.count(tok)
            cells += len(tokens) - nd
    if total != ncols * nrows:
        raise OpenghmError(f"the header says {ncols} x {nrows} = {ncols * nrows} cells, the body has {total}")
    return west, south, ncols, nrows, cellsize, cellsize, cells


# --- GeoTIFF --------------------------------------------------------------------------------------

_TYPES = {1: ("B", 1), 2: ("c", 1), 3: ("H", 2), 4: ("I", 4), 5: ("II", 8), 8: ("h", 2), 9: ("i", 4),
          11: ("f", 4), 12: ("d", 8)}


def _tags(data: bytes) -> Tuple[str, Dict[int, tuple]]:
    if data[:2] == b"II":
        bo = "<"
    elif data[:2] == b"MM":
        bo = ">"
    else:
        raise OpenghmError("not a TIFF file")
    magic, ifd = struct.unpack(bo + "HI", data[2:8])
    if magic != 42:
        raise OpenghmError("only classic TIFF is read (not BigTIFF)")
    (n,) = struct.unpack_from(bo + "H", data, ifd)
    tags: Dict[int, tuple] = {}
    for i in range(n):
        tag, typ, count, raw = struct.unpack_from(bo + "HHI4s", data, ifd + 2 + 12 * i)
        if typ not in _TYPES:
            continue
        code, size = _TYPES[typ]
        if typ == 5:
            continue
        nbytes = size * count
        buf = raw[:nbytes] if nbytes <= 4 else data[struct.unpack(bo + "I", raw)[0]:][:nbytes]
        if typ == 2:
            tags[tag] = (buf.rstrip(b"\x00").decode("ascii", "replace"),)
        else:
            tags[tag] = struct.unpack(bo + code * count, buf)
    return bo, tags


def _lzw_decode(src: bytes) -> bytes:
    """TIFF LZW (MSB-first, early change)."""
    out = bytearray()
    table: List[bytes] = []

    def reset() -> None:
        table.clear()
        table.extend(bytes([i]) for i in range(256))
        table.extend((b"", b""))  # 256 clear, 257 end

    reset()
    bits = 9
    acc = 0
    nacc = 0
    prev: Optional[bytes] = None
    for byte in src:
        acc = (acc << 8) | byte
        nacc += 8
        while nacc >= bits:
            code = (acc >> (nacc - bits)) & ((1 << bits) - 1)
            nacc -= bits
            acc &= (1 << nacc) - 1
            if code == 257:
                return bytes(out)
            if code == 256:
                reset()
                bits = 9
                prev = None
                continue
            if prev is None:
                entry = table[code]
            elif code < len(table):
                entry = table[code]
                table.append(prev + entry[:1])
            elif code == len(table):
                entry = prev + prev[:1]
                table.append(entry)
            else:
                raise OpenghmError("corrupt LZW data")
            out += entry
            prev = entry
            n = len(table)
            bits = 9 if n < 511 else 10 if n < 1023 else 11 if n < 2047 else 12
    return bytes(out)


def _read_tiff(path: Path) -> Tuple[float, float, int, int, float, float, int]:
    data = path.read_bytes()
    bo, t = _tags(data)

    def one(tag: int, default=None):
        return t[tag][0] if tag in t else default

    width, height = one(256), one(257)
    if width is None or height is None:
        raise OpenghmError("not a TIFF image: no width or height")
    scale, tie = t.get(33550), t.get(33922)
    if not scale or not tie or len(tie) < 6:
        raise OpenghmError("not a GeoTIFF: no ModelPixelScale / ModelTiepoint")
    sx, sy = scale[0], scale[1]
    west, north = tie[3] - tie[0] * sx, tie[4] + tie[1] * sy
    if 34735 in t:  # GeoKeyDirectory: header of 4, then (key, location, count, value) x n
        g = t[34735]
        keys = {g[4 + 4 * i]: g[7 + 4 * i] for i in range(g[3]) if g[5 + 4 * i] == 0}
        if keys.get(3072) not in (None, 32767):
            raise OpenghmError("the GeoTIFF is in a projected CRS; only EPSG:4326 networks are read")
        if keys.get(2048) not in (None, 4326, 32767):
            raise OpenghmError(f"the GeoTIFF is in EPSG:{keys.get(2048)}; only EPSG:4326 networks are read")
        if keys.get(1025) == 2:  # PixelIsPoint: the tiepoint is a cell centre
            west, north = west - sx / 2, north + sy / 2
    south = north - height * sy

    if one(277, 1) != 1:
        raise OpenghmError("only one sample per pixel is read")
    bits = one(258, 1)
    if bits not in (8, 16, 32):
        raise OpenghmError(f"{bits}-bit samples are not read")
    fmt = one(339, 1)
    code = {(8, 1): "B", (8, 2): "b", (16, 1): "H", (16, 2): "h", (32, 1): "I", (32, 2): "i", (32, 3): "f"}.get((bits, fmt))
    if code is None:
        raise OpenghmError(f"sample format {fmt} at {bits} bits is not read")
    compression, predictor = one(259, 1), one(317, 1)
    if compression not in (1, 5) or predictor not in (1, 2) or (predictor == 2 and fmt == 3):
        raise OpenghmError(f"TIFF compression {compression} with predictor {predictor} is not read")
    if 273 not in t or 279 not in t:
        raise OpenghmError("only stripped TIFF is read (not tiled)")
    rows_per_strip = min(one(278, height), height)
    typecode = {"B": "B", "b": "b", "H": "H", "h": "h", "I": "I", "i": "i", "f": "f"}[code]
    nodata_raw = one(42113)
    nodata: Optional[float] = None
    if nodata_raw is not None:
        try:
            nodata = float(nodata_raw.strip())
        except ValueError:
            raise OpenghmError(f"GDAL_NODATA {nodata_raw!r} is not a number")

    itemsize = bits // 8
    cells = 0
    row = 0
    for off, size in zip(t[273], t[279]):
        raw = data[off:off + size]
        if compression == 5:
            raw = _lzw_decode(raw)
        nrows = min(rows_per_strip, height - row)
        row += nrows
        raw = raw[: nrows * width * itemsize]
        if len(raw) != nrows * width * itemsize:
            raise OpenghmError("a strip is shorter than the image says")
        if itemsize == 1:
            vals = array(typecode, raw)
        else:
            vals = array(typecode, raw)
            if (bo == "<") != (sys.byteorder == "little"):
                vals.byteswap()
        if predictor == 2:
            mask = (1 << bits) - 1
            signed = typecode in "bhi"
            for r in range(nrows):
                base = r * width
                acc = 0
                for i in range(base, base + width):
                    acc = (acc + vals[i]) & mask
                    vals[i] = acc - (1 << bits) if signed and acc >> (bits - 1) else acc
        if nodata is None:
            cells += len(vals)
        else:
            nd = array(typecode, [nodata])[0] if typecode == "f" else nodata
            if typecode != "f" and nd != int(nd):
                cells += len(vals)  # an integer grid cannot hold a fractional nodata
            elif typecode == "f":
                cells += len(vals) - vals.count(nd)
            else:
                try:
                    cells += len(vals) - vals.count(int(nd))
                except OverflowError:
                    cells += len(vals)
    return west, south, width, height, sx, sy, cells
