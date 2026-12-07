"""Reading the files a run reads, from the published snapshot and model input.

A run init names its files as the container sees them (`/wbm/data/...`,
`/wbm/data_init/...`, `/wbm/wbm_init/...`, docs/reference/wbm-init.md section 6). The bytes
behind them are public objects of Anvil S3: `/wbm/data/x` and `/wbm/data_init/x` are the
model input's `x` and `data_init/x`, and `/wbm/wbm_init/x` is the snapshot's `wbm_init/x`.
This module maps a container path to its object and answers what the checks before a submit
(`cross_rules`) and the dataset choices after them need to know:

* `read_init`   a data `.init` or block file, parsed (and its raw text, for the checks of its
                bytes: ASCII, `Code_Name`);
* `read_text`   any small text file the run reads (a crop parameter CSV);
* `list_names`  which names a folder holds, files and sub-folders (`container_names`: the union
                over the linked model inputs);
* `file_exists` whether one file is there, from the listing of its folder;
* `metadata` / `datasets`  a model input's `metadata.json` and its `datasets[]`
                (`source_datasets`: the union over the linked model inputs);
* `conflicts`   the paths two inputs of a list hold with different bytes (their `SHA256SUMS` disagree),
                which a run refuses (ADR 0045 section 4, ADR 0046 section 2).

A snapshot links one or more model inputs (`uses.modelInputs`, ADR 0045). A path under
`/wbm/data/` or `/wbm/data_init/` is in whichever linked input holds it, decided by each input's
published `SHA256SUMS` (`resolve`; one input needs no index): the first in list order for a path
two hold, the first input for a path none holds (it is then missing there, as it would be with
one input).

It reads with `tree_browse`'s listing and ranged `GET`, with no credentials, as the file
browser does. Published artifacts are immutable by id, so what was read is kept for the life
of the process, bounded by count. An object that is not there is remembered for
`_RETRY_AFTER` seconds, and so is a read that failed, so a bucket that is down is not asked
again by every check in a row.

Every function raises `NotFound` (nothing is published at the path) or `Unavailable` (the
bucket could not be read), and `read_init` also `BadInit` (the file is not an init this reader
understands). They are all `ModelInputError`.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import re
import time
from collections import OrderedDict
from dataclasses import dataclass
from typing import Awaitable, Iterable, Mapping, NamedTuple, Sequence, TypeVar

from app.services import tree_browse
from app.wbm_init import reader

T = TypeVar("T")

#: How long a missing object, or a read that failed, is not asked for again.
_RETRY_AFTER = 60.0
#: How many reads of each kind are kept.
_CACHE_SIZE = 2048
#: A listing is read to its end, at most this many pages (1000 names each): a folder of more
#: names than that is not listed to its end for a yes or no.
_MAX_PAGES = 20
#: Requests in flight at once for `gather`: the bucket answers many (24 at once finish in under a
#: second), and the limit keeps one check from taking all of the shared client's connections.
PARALLEL = 24


class ModelInputError(Exception):
    """A file of the run could not be had."""


class NotFound(ModelInputError):
    """Nothing is published at the path."""


class Unavailable(ModelInputError):
    """The bucket could not be read, or answered with something unusable."""


class BadInit(ModelInputError):
    """The file is there but is not an init this reader understands."""


class Source(NamedTuple):
    """Where a run's files are published: the snapshot (its `wbm_init/`) and the model inputs
    (everything else it reads), in the snapshot's list order; none for a snapshot that names
    none. `index` is, per model input, the paths its `SHA256SUMS` lists (path -> sha256): set by
    `resolve`, and needed by `locate` only when there are several inputs."""

    snapshot_id: str
    model_input_ids: tuple[str, ...]
    index: tuple[Mapping[str, str], ...] | None = None


class Location(NamedTuple):
    """One object or folder of a published artifact: `kind` is `snapshots` or `model-inputs`,
    `path` is relative to the artifact's root (a folder ends with `/` or is empty)."""

    kind: tree_browse.Kind
    artifact_id: str
    path: str


def linked_ids(snapshot: dict) -> tuple[str, ...]:
    """The ids of a snapshot catalogue document's `uses.modelInputs`, in order, without repeats."""
    uses = snapshot.get("uses")
    linked = uses.get("modelInputs") if isinstance(uses, dict) else None
    ids: list[str] = []
    for entry in linked if isinstance(linked, list) else []:
        mi_id = entry.get("id") if isinstance(entry, dict) else None
        if isinstance(mi_id, str) and mi_id and mi_id not in ids:
            ids.append(mi_id)
    return tuple(ids)


async def source_of(
    snapshot_id: str, snapshot: dict, model_input_ids: Sequence[str] | None = None
) -> Source:
    """The resolved `Source` of a snapshot's catalogue document, with the snapshot's own model inputs or,
    for a draft that has a list of its own (ADR 0046), `model_input_ids`. Raises `Unavailable` when
    several inputs are listed and a `SHA256SUMS` cannot be read."""
    ids = linked_ids(snapshot) if model_input_ids is None else tuple(model_input_ids)
    return await resolve(Source(snapshot_id, ids))


#: SHA256SUMS of a model input is read whole; the largest published one is about 3 MB.
_SUMS_MAX_BYTES = 32 * 1024 * 1024
#: How many model inputs' path lists are kept (each is tens of thousands of paths).
_SUMS_CACHE_SIZE = 16
_SUMS_LINE = re.compile(r"^[0-9a-fA-F]{64} [ *](?:\./)?(.+)$")

#: Model input id -> the paths its `SHA256SUMS` lists, each with its sha256. Only successful reads.
_sums: OrderedDict[str, Mapping[str, str]] = OrderedDict()


def parse_sums(text: str) -> dict[str, str]:
    """The `{path: sha256}` of a `sha256sum` manifest (the hash lower-cased; a path listed twice
    keeps its last line)."""
    sums: dict[str, str] = {}
    for line in text.splitlines():
        found = _SUMS_LINE.match(line)
        if found:
            sums[found.group(1)] = line[:64].lower()
    return sums


#: Model input id -> the read of its `SHA256SUMS` that is under way, shared by every caller.
_reading: dict[str, asyncio.Task[Mapping[str, str]]] = {}


async def paths_of(model_input_id: str) -> Mapping[str, str]:
    """Every path a model input's `SHA256SUMS` lists, with its sha256 (inputs are immutable by id, so
    it is read once, and callers that arrive during the read wait for it). Raises `Unavailable` for an
    input with no manifest or one that cannot be read."""
    if model_input_id in _sums:
        _sums.move_to_end(model_input_id)
        return _sums[model_input_id]
    failed = _recently_failed(("model-inputs", model_input_id, "SHA256SUMS"))
    if failed is not None:
        raise failed
    task = _reading.get(model_input_id)
    if task is None:
        task = asyncio.ensure_future(_read_sums(model_input_id))
        _reading[model_input_id] = task
        task.add_done_callback(lambda done, i=model_input_id: _reading.pop(i, None))
        # A read nobody waits for any more must not log "exception never retrieved".
        task.add_done_callback(lambda done: done.cancelled() or done.exception())
    # shield: a waiter that is cancelled leaves the read to the others.
    return await asyncio.shield(task)


async def _read_sums(model_input_id: str) -> Mapping[str, str]:
    key = ("model-inputs", model_input_id, "SHA256SUMS")
    try:
        data = await tree_browse.read_object(
            "model-inputs", model_input_id, "SHA256SUMS", max_bytes=_SUMS_MAX_BYTES
        )
    except tree_browse.PathNotFound:
        raise _fail(key, Unavailable(f"model input {model_input_id[:8]} has no SHA256SUMS")) from None
    except tree_browse.PreviewUnavailable as exc:
        raise _fail(key, Unavailable(str(exc))) from exc
    try:
        paths = parse_sums(data.decode("utf-8"))
    except UnicodeDecodeError as exc:
        raise _fail(key, Unavailable(f"SHA256SUMS of {model_input_id[:8]} is not text")) from exc
    _failed.pop(key, None)
    _sums[model_input_id] = paths
    if len(_sums) > _SUMS_CACHE_SIZE:
        _sums.popitem(last=False)
    return paths


#: Root-level files of a model input that are not part of what a run sees (the toolkit's view leaves them
#: out: every input has its own).
_ROOT_EXCLUDED = ("metadata.json", "SHA256SUMS")


def _not_in_view(path: str) -> bool:
    return "/" not in path and (path in _ROOT_EXCLUDED or "readme" in path.lower())


@dataclass(frozen=True)
class Conflict:
    """A path that two inputs of a list hold with different bytes."""

    path: str
    first: str
    second: str


async def conflicts(model_input_ids: Sequence[str]) -> list[Conflict]:
    """The paths two of the listed inputs hold with different bytes, as the toolkit's view refuses them (a
    root-level `metadata.json`, `SHA256SUMS` and readme are not part of the view). Each pair is reported
    once per path, the earlier input first, in the order of the earlier input's manifest. Raises
    `Unavailable` when a `SHA256SUMS` cannot be read."""
    ids = list(dict.fromkeys(model_input_ids))
    if len(ids) < 2:
        return []
    sums = dict(zip(ids, await gather(paths_of(i) for i in ids)))
    found: list[Conflict] = []
    for n, first in enumerate(ids):
        for second in ids[n + 1 :]:
            other = sums[second]
            for path, digest in sums[first].items():
                theirs = other.get(path)
                if theirs is not None and theirs != digest and not _not_in_view(path):
                    found.append(Conflict(path, first, second))
    return found


async def resolve(source: Source) -> Source:
    """`source` with its `index`: one path list per linked input, read in parallel. A source
    with a single input has no use for it and is returned as it is."""
    if source.index is not None or len(source.model_input_ids) < 2:
        return source
    index = await gather(paths_of(i) for i in source.model_input_ids)
    return source._replace(index=tuple(index))


def _owner(source: Source, relative: str) -> str | None:
    """The linked input that holds `relative` (a path inside the model input): the first that
    lists it, else the first input. None when no input is linked."""
    ids = source.model_input_ids
    if not ids:
        return None
    if len(ids) > 1:
        if source.index is None:
            raise ValueError("Source.index is not set: call `resolve` first.")
        for artifact_id, paths in zip(ids, source.index):
            if relative in paths:
                return artifact_id
    return ids[0]


#: Container prefix -> (artifact it is bound from, the path inside it that the prefix stands for).
#: `/wbm/data/` is the model input's root, which holds `data_init/`, so `/wbm/data/data_init/x`
#: and `/wbm/data_init/x` are one object.
_PREFIXES: tuple[tuple[str, tuple[tree_browse.Kind, str]], ...] = (
    ("/wbm/data_init/", ("model-inputs", "data_init/")),
    ("/wbm/data/", ("model-inputs", "")),
    ("/wbm/wbm_init/", ("snapshots", "wbm_init/")),
)


def locate(source: Source, container_path: str, *, folder: bool = False) -> Location | None:
    """The object a container path reads, or None when it is not one of the published
    artifacts: another `/wbm/` folder (the run's own spool and output, the snapshot's model),
    a relative path, a snapshot with no model input, or a path that climbs out with `..`. With
    several linked inputs the source has to be resolved (`source_of`, `resolve`).
    `folder` says the path is a folder."""
    for prefix, (kind, base) in _PREFIXES:
        if container_path.startswith(prefix):
            rest = container_path[len(prefix) :]
            try:
                path = tree_browse.validate_path(base + rest, file=not folder)
            except tree_browse.InvalidPath:
                return None
            # for a folder the input is only the first: `container_names` lists them all
            artifact_id = source.snapshot_id if kind == "snapshots" else _owner(source, path)
            if not artifact_id:
                return None
            return Location(kind, artifact_id, path)
    return None


def parent_of(location: Location) -> tuple[Location, str]:
    """The folder that holds a file, and the file's name in it."""
    folder, _, name = location.path.rpartition("/")
    return Location(location.kind, location.artifact_id, folder + "/" if folder else ""), name


# ---------------------------------------------------------------------------
# What was read
# ---------------------------------------------------------------------------

_Key = tuple[str, str, str]

#: Location -> the file's text. Only successful reads.
_texts: OrderedDict[_Key, str] = OrderedDict()
#: Location -> the parsed init, from `_texts`.
_inits: OrderedDict[_Key, "InitFile"] = OrderedDict()
#: Folder -> its names. Only complete, successful listings of a folder that holds something.
_folders: OrderedDict[_Key, "FolderNames"] = OrderedDict()
#: Location -> the cell size and extent of the raster there (`raster_grid.grid`): `((x, y), (west, east, south, north)
#: or None)`. Only successful reads.
_grids: OrderedDict[_Key, tuple[tuple[float, float], tuple[float, float, float, float] | None]] = OrderedDict()
#: Location -> the header of the table there (`table_header.header`). Only reads that got the bytes.
_headers: OrderedDict[_Key, tuple[tuple[str, ...], str]] = OrderedDict()
#: (kind, id, path or folder) -> monotonic time of the last failed read or missing object.
_failed: dict[_Key, tuple[float, ModelInputError]] = {}


def reset() -> None:
    """Forget what was read (tests)."""
    _sums.clear()
    _reading.clear()
    _texts.clear()
    _inits.clear()
    _folders.clear()
    _grids.clear()
    _headers.clear()
    _failed.clear()


def _remember(cache: OrderedDict, key: _Key, value) -> None:
    cache[key] = value
    if len(cache) > _CACHE_SIZE:
        cache.popitem(last=False)


def _recently_failed(key: _Key) -> ModelInputError | None:
    failed = _failed.get(key)
    if failed is None:
        return None
    if time.monotonic() - failed[0] >= _RETRY_AFTER:
        del _failed[key]
        return None
    return failed[1]


def _fail(key: _Key, exc: ModelInputError) -> ModelInputError:
    _failed[key] = (time.monotonic(), exc)
    return exc


async def gather(coros: Iterable[Awaitable[T]], limit: int = PARALLEL) -> list[T]:
    """The results of `coros` in order, at most `limit` running at once. The first exception
    is raised and the rest are cancelled, which is what a check wants when the bucket is down:
    one answer, not one timeout per file."""
    semaphore = asyncio.Semaphore(limit)

    async def run(coro: Awaitable[T]) -> T:
        async with semaphore:
            return await coro

    pending = list(coros)
    tasks = [asyncio.ensure_future(run(c)) for c in pending]
    try:
        return list(await asyncio.gather(*tasks))
    except BaseException:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        for coro in pending:  # one that never got to start would warn that it was never awaited
            if inspect.iscoroutine(coro) and inspect.getcoroutinestate(coro) == inspect.CORO_CREATED:
                coro.close()
        raise


# ---------------------------------------------------------------------------
# Files
# ---------------------------------------------------------------------------


async def read_text(location: Location) -> str:
    """The text of a small file: at most `tree_browse.PREVIEW_BYTES`, which no data init or
    parameter table is near. Raises `NotFound`, `Unavailable`, and `BadInit` for a file that
    is binary or larger than that."""
    key = (location.kind, location.artifact_id, location.path)
    if key in _texts:
        _texts.move_to_end(key)
        return _texts[key]
    failed = _recently_failed(key)
    if failed is not None:
        raise failed
    try:
        preview = await tree_browse.preview(location.kind, location.artifact_id, location.path)
    except tree_browse.PathNotFound:
        raise _fail(key, NotFound(location.path)) from None
    except tree_browse.PreviewUnavailable as exc:
        raise _fail(key, Unavailable(str(exc))) from exc
    if preview.kind != "text" or preview.truncated or preview.text is None:
        raise BadInit(
            f"{location.path} is not a text file of at most {tree_browse.PREVIEW_BYTES // 1024} KiB."
        )
    _failed.pop(key, None)
    _remember(_texts, key, preview.text)
    return preview.text


@dataclass(frozen=True)
class InitFile:
    """A data `.init` or block file as read: where it is, its text and its values."""

    location: Location
    text: str
    #: The init as nested dicts of strings (`reader.read`).
    values: dict

    @property
    def name(self) -> str:
        """The file's name without `.init`, which WBM 23.9.0 and later require `Code_Name` to equal."""
        base = self.location.path.rsplit("/", 1)[-1]
        return base.removesuffix(".init")

    @property
    def is_ascii(self) -> bool:
        """Whether every byte is ASCII, which WBM 23.9.0 and later require of any init they read."""
        return self.text.isascii()

    def get(self, key: str) -> str:
        """A top-level key's text; empty when it is absent or holds a block."""
        value = self.values.get(key)
        return value if isinstance(value, str) else ""

    def has(self, key: str) -> bool:
        """Whether a top-level key is there, even empty."""
        return key in self.values


#: The keys WBM requires a data init to have (`MT_reqParams()`; an empty value is accepted):
#: docs/reference/wbm-init.md, "Required keys". A file without them describes data for the
#: catalogue but aborts a run ("MT parameter ... is required").
WBM_REQUIRED_KEYS = (
    "Code_Name", "Time_Series", "Start_Date", "End_Date", "Var_Name", "Bands", "Projection", "File_Path",
)
#: What WBM 26.10.0 also requires of a data init (the tree's feature `data_init_scale_offset_keys`): the keys, an
#: empty value being accepted.
WBM_REQUIRED_KEYS_SCALE = ("Var_Scale", "Var_Offset")


async def read_init(location: Location) -> InitFile:
    """The init at `location`, parsed. Raises `NotFound`, `Unavailable`, `BadInit`."""
    key = (location.kind, location.artifact_id, location.path)
    cached = _inits.get(key)
    if cached is not None:
        _inits.move_to_end(key)
        return cached
    text = await read_text(location)
    try:
        values = reader.read(text)
    except reader.InitSyntaxError as exc:
        raise BadInit(f"{location.path}: {exc}") from exc
    found = InitFile(location, text, values)
    _remember(_inits, key, found)
    return found


async def read_container_init(source: Source, container_path: str) -> InitFile:
    """`read_init` of a container path. Raises `NotFound` also for a path that is not a
    published artifact (`locate` is None)."""
    location = locate(source, container_path)
    if location is None:
        raise NotFound(container_path)
    return await read_init(location)


# ---------------------------------------------------------------------------
# Folders
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class FolderNames:
    """The names directly in a folder, not their paths. A folder with nothing in it, or that
    does not exist, has none."""

    files: frozenset[str]
    folders: frozenset[str]

    def __contains__(self, name: str) -> bool:
        return name in self.files or name in self.folders


async def list_names(location: Location) -> FolderNames:
    """The names in the folder at `location` (a folder path, `""` the root), read page by page
    to the end. Raises `Unavailable` also for a folder of more than `_MAX_PAGES` pages: what
    is not listed to its end cannot say a name is missing."""
    key = (location.kind, location.artifact_id, location.path)
    if key in _folders:
        _folders.move_to_end(key)
        return _folders[key]
    failed = _recently_failed(key)
    if failed is not None:
        raise failed
    files: set[str] = set()
    folders: set[str] = set()
    cursor: str | None = None
    for _ in range(_MAX_PAGES):
        try:
            page = await tree_browse.list_folder(
                location.kind, location.artifact_id, location.path, cursor
            )
        except tree_browse.PathNotFound:
            break  # nothing is published under it: no names
        except tree_browse.ListingUnavailable as exc:
            raise _fail(key, Unavailable(str(exc))) from exc
        files.update(f.name for f in page.files)
        folders.update(f.name for f in page.folders)
        cursor = page.nextCursor
        if not cursor:
            break
    else:
        raise _fail(key, Unavailable(f"{location.path} holds too many names to list."))
    names = FolderNames(frozenset(files), frozenset(folders))
    _failed.pop(key, None)
    if files or folders:  # nothing at a folder is not kept: it may be published later
        _remember(_folders, key, names)
    return names


async def container_names(source: Source, container_folder: str) -> FolderNames:
    """`list_names` of a container folder (`/wbm/data/climate/precip/`): the union of the names
    under it in every linked input. Raises `NotFound` for a path that is not a published
    artifact."""
    location = locate(source, container_folder, folder=True)
    if location is None:
        raise NotFound(container_folder)
    if location.kind != "model-inputs":
        return await list_names(location)
    found = await gather(
        list_names(Location(location.kind, i, location.path)) for i in source.model_input_ids
    )
    return FolderNames(
        frozenset().union(*(f.files for f in found)), frozenset().union(*(f.folders for f in found))
    )


async def file_exists(location: Location) -> bool:
    """Whether the file at `location` is published, from the listing of its folder (one read
    for every file of a folder)."""
    folder, name = parent_of(location)
    return name in (await list_names(folder)).files


# ---------------------------------------------------------------------------
# The model input's own description
# ---------------------------------------------------------------------------


async def metadata(model_input_id: str) -> dict:
    """The model input's `metadata.json`. Raises `NotFound`, `Unavailable`, `BadInit` for a
    file that is not a JSON object."""
    text = await read_text(Location("model-inputs", model_input_id, "metadata.json"))
    try:
        doc = json.loads(text)
    except ValueError as exc:
        raise BadInit(f"metadata.json of {model_input_id[:8]} is not JSON: {exc}") from exc
    if not isinstance(doc, dict):
        raise BadInit(f"metadata.json of {model_input_id[:8]} is not an object.")
    return doc


async def datasets(model_input_id: str) -> list[dict]:
    """The model input's `datasets[]`: `code`, `init` (relative to the model input's root, as
    `data_init/climate/x.init`), `timeSeries`, `temporalCoverage`, `unit`... as published. The
    entries declare what the model input is meant to hold; the files are the truth
    (`cross_rules` judges coverage from them, never from this)."""
    found = (await metadata(model_input_id)).get("datasets")
    return [d for d in found if isinstance(d, dict)] if isinstance(found, list) else []


async def source_datasets(source: Source) -> list[tuple[str, dict]]:
    """The `datasets[]` of every linked input, each with the id of the input that publishes it
    (its `init` is relative to that input's root), in list order."""
    found = await gather(datasets(i) for i in source.model_input_ids)
    return [(i, d) for i, entries in zip(source.model_input_ids, found) for d in entries]


def container_path(location: Location) -> str | None:
    """The path a run init writes for a model-input object (`/wbm/data/<path>`), the inverse of
    `locate` for the model input's files; None for any other artifact. `data_init/` is written
    `/wbm/data_init/` as the published inits do."""
    if location.kind != "model-inputs":
        return None
    if location.path.startswith("data_init/"):
        return "/wbm/" + location.path
    return "/wbm/data/" + location.path
