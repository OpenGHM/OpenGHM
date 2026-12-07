"""The column names of a model-input table, read from its header line over HTTP.

A column field of a module (`Runoff_mask.colID` and `colName`) names a column of a table WBM reads with
`read_table_hash` (`lib_dir/RIMS.pm`, `read_table`, `read_table_hash`), by the name in the header, not by
position. `parse` reads the first line the way `read_table` does, so that what the wizard offers is what WBM
finds:

* the table is ASCII throughout (`check_ascii_file`: WBM stops at the first byte that is not, and a UTF-8
  byte-order mark is one). Only the head of the file is read here, so a later byte is not seen;
* the first line has its leading blanks (spaces only) and its first carriage return removed, and its
  trailing white space trimmed;
* the separator is a tab when that line holds one, else a comma. WBM is not told another separator for these
  tables, so a table of columns separated by blanks is one column named by the whole line;
* a cell is a double-quoted text (no escapes) or the text up to the next separator, with its leading and
  trailing white space trimmed (`split_csv_line`);
* the same name twice stops WBM (`Duplicate header name`).

`header` reads the first `HEAD_BYTES` of a published file with one ranged `GET` and keeps the answer like the other
reads of `model_input`. It never raises: a table that cannot be read has an `error` as a sentence.
"""

from __future__ import annotations

import logging
import re
from typing import NamedTuple

from app.services import tree_browse
from app.wbm_init import model_input
from app.wbm_init.model_input import Location

logger = logging.getLogger(__name__)

#: How much of a table is read: its header line is in the first of it.
HEAD_BYTES = 64 * 1024
#: How much of a crop parameter table is read for its groups (the published one is a few hundred bytes).
GROUP_BYTES = 256 * 1024
#: The subcategory of the descriptors of crop parameter tables, whose `Group` column the gateway reads.
CROP_TABLE_LABEL = "Crop parameter file"

# Perl's `\s` and a space-only left trim, written out (Python's `\s` also holds the separators \x1c-\x1f).
_BLANK = " \t\n\r\f\v"


class TableHeader(NamedTuple):
    """The names of a table's columns, in order, or why they cannot be had (`error`)."""

    columns: tuple[str, ...] = ()
    error: str = ""


def _trim(text: str) -> str:
    return text.strip(_BLANK)


def _cells(line: str, separator: str) -> list[str]:
    """The cells of one line of a table (`split_csv_line`): a double-quoted text or the text up to the next
    separator, each trimmed."""
    pattern = re.compile(r'(?:^|%s)(?:"([^"]*)"|([^%s]*))' % (re.escape(separator), re.escape(separator)))
    out: list[str] = []
    for found in pattern.finditer(line):
        value = found.group(1) if found.group(1) is not None else found.group(2)
        out.append(_trim(value or ""))
    return out


def _header_cells(first_line: str) -> tuple[list[str], str]:
    """The cells of the header line and the separator the table is read with: a tab when the line holds one, else
    a comma."""
    line = first_line.lstrip(" ").replace("\r", "", 1)
    separator = "\t" if "\t" in line else ","
    return _cells(line.rstrip(_BLANK), separator), separator


def parse(data: bytes, complete: bool = True, skip: int = 0, ascii_only: bool = True) -> TableHeader:
    """The header of a table whose first bytes are `data`; `complete` is false when the file goes on past them. `skip`
    lines at the top are not part of the table (`read_table`'s SKIP: the header is the line after them);
    `ascii_only` is false for a table WBM reads without its ASCII check (the reservoir table)."""
    bad = next((i for i, b in enumerate(data) if b > 0x7F), None) if ascii_only else None
    if bad is not None:
        return TableHeader(
            error=(
                f"it holds a character that is not ASCII (byte {bad + 1}): WBM refuses such a table "
                "(a byte-order mark counts), and it must be saved as plain ASCII"
            )
        )
    text = data.decode("ascii" if ascii_only else "utf-8", errors="replace")
    lines = text.split("\n")
    if len(lines) <= skip + 1 and not complete:
        where = "its first line is longer than" if skip == 0 else "its header line is beyond the first"
        return TableHeader(error=f"{where} {HEAD_BYTES // 1024} KiB")
    lines = lines[skip:]
    # WBM drops the blank lines at the bottom and takes the first line as the header; an empty table has none
    if not any(_trim(line) for line in lines):
        return TableHeader(error="it is empty" if not skip else f"it has no line after the {skip} it skips")
    names, _ = _header_cells(lines[0])
    seen: set[str] = set()
    for name in names:
        if name in seen:
            shown = f'"{name}"' if name else "an empty name"
            return TableHeader(error=f"its header names {shown} twice, and WBM stops at a repeated name")
        seen.add(name)
    # an empty name cannot be chosen as a column
    named = tuple(n for n in names if n)
    if not named:
        return TableHeader(error="its first line names no column")
    return TableHeader(named)


async def header(location: Location, skip: int = 0, ascii_only: bool = True) -> TableHeader:
    """`parse` of the first `HEAD_BYTES` of the table at `location`. Never raises."""
    key = (location.kind, location.artifact_id, location.path + (f"\0skip{skip}{'' if ascii_only else 'u'}" if skip or not ascii_only else ""))
    cached = model_input._headers.get(key)
    if cached is not None:
        model_input._headers.move_to_end(key)
        return cached
    failed_key = (location.kind, location.artifact_id, location.path + "\0header")
    failed = model_input._recently_failed(failed_key)
    if failed is not None:
        return TableHeader(error=str(failed))
    try:
        data, size = await tree_browse.read_range(location.kind, location.artifact_id, location.path, 0, HEAD_BYTES)
    except tree_browse.PathNotFound:
        return TableHeader(error="it is not published")
    except tree_browse.PreviewUnavailable as exc:
        logger.warning("Could not read the header of %s: %s", location.path, exc)
        model_input._fail(failed_key, model_input.Unavailable("its header could not be read right now"))
        return TableHeader(error="its header could not be read right now")
    found = parse(data, complete=size <= len(data), skip=skip, ascii_only=ascii_only)
    model_input._remember(model_input._headers, key, found)
    return found


class TableGroups(NamedTuple):
    """The values of a table's `Group` column and how many rows each has, in order of first appearance, or why they
    cannot be had (`error`). `complete` is false when the file goes on past what was read."""

    groups: dict[str, int] = {}
    error: str = ""
    complete: bool = True


def parse_groups(data: bytes, complete: bool = True) -> TableGroups:
    """The groups of a crop parameter table, read the way `read_land_param` does (wbm.pl: `read_table`, then every row
    with a `Group` cell is kept under that group; a row without one is skipped). The header decides the separator
    and which cell is `Group`; the table is ASCII throughout, as for `parse`."""
    head = parse(data, complete)
    if head.error:
        return TableGroups(error=head.error)
    lines = data.decode("ascii").split("\n")
    names, separator = _header_cells(lines[0])
    if "Group" not in names:
        return TableGroups(error="its header has no Group column")
    index = names.index("Group")
    groups: dict[str, int] = {}
    body = lines[1:] if complete else lines[1:-1]  # the last line of a cut-off read may be partial
    for line in body:
        if not _trim(line):
            continue
        cells = _cells(line.replace("\r", "", 1).rstrip(_BLANK), separator)
        name = cells[index] if index < len(cells) else ""
        if name:
            groups[name] = groups.get(name, 0) + 1
    return TableGroups(groups, "", complete)


async def read_groups(location: Location) -> TableGroups:
    """`parse_groups` of the table at `location`, read in one ranged `GET` of at most `GROUP_BYTES`. Never raises."""
    key = (location.kind, location.artifact_id, location.path + "\0groups")
    cached = model_input._headers.get(key)
    if cached is not None:
        model_input._headers.move_to_end(key)
        return cached  # type: ignore[return-value]
    try:
        data, size = await tree_browse.read_range(location.kind, location.artifact_id, location.path, 0, GROUP_BYTES)
    except tree_browse.PathNotFound:
        return TableGroups(error="it is not published")
    except tree_browse.PreviewUnavailable as exc:
        logger.warning("Could not read the groups of %s: %s", location.path, exc)
        return TableGroups(error="it could not be read right now")
    found = parse_groups(data, complete=size <= len(data))
    model_input._remember(model_input._headers, key, found)
    return found


async def count_rows(location: Location) -> int | None:
    """How many data rows (the non-blank lines after the header) the table at `location` has, from one ranged `GET` of at
    most `GROUP_BYTES`, kept like the other reads. None when it cannot be told: the table is absent, cannot be read right
    now, is empty, or goes on past what was read (a count of its head would be a lower bound). Never raises."""
    key = (location.kind, location.artifact_id, location.path + "\0rows")
    cached = model_input._headers.get(key)
    if cached is not None:
        model_input._headers.move_to_end(key)
        return cached or None  # type: ignore[return-value]
    try:
        data, size = await tree_browse.read_range(location.kind, location.artifact_id, location.path, 0, GROUP_BYTES)
    except (tree_browse.PathNotFound, tree_browse.PreviewUnavailable) as exc:
        logger.info("Could not count the rows of %s: %s", location.path, exc)
        return None
    if size > len(data):
        return None
    lines = data.decode("utf-8", errors="replace").split("\n")
    rows = sum(1 for line in lines[1:] if _trim(line))
    model_input._remember(model_input._headers, key, rows)  # type: ignore[arg-type]
    return rows or None
