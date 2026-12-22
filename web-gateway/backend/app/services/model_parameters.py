"""A snapshot's model parameters: the tree resolved for its WBM version, and its init's values.

The one place both the endpoint (`GET /repository/datasets/{id}/model-parameters`) and the
draft routes (PATCH and submit validate `custom_params`) get them from, so they cannot read
a snapshot differently. The init is the text `run_start.read_init_text` keeps (a public S3
read, cached by snapshot id); `app.wbm_init` does the rest and touches no network.

The datasets of the snapshot's model input (or the draft's own list of them, ADR 0046), which a module switched on is given its files from
(`choices`), are read separately: only a draft that touches a module the snapshot has off needs
them, so `load` does not wait for them. `read_choices` reads the model input's `datasets[]` and
each data init once (`app.wbm_init.model_input` keeps what it read), and says which the
snapshot's WBM version cannot read and which lack the data files a run must have (the
first file of a climatology, and for a field that opens the first file of a dated dataset, that one).
Given the catalogue (`read_catalogue`), the datasets of the catalogue's other inputs are read too, for the
fields the tree marks `subcategory` (ADR 0046).
"""

from __future__ import annotations

import asyncio
import dataclasses
import logging
from dataclasses import dataclass
from typing import Sequence

from app.services import job_script, run_start
from app.wbm_init import choices as choices_mod
from app.wbm_init import compose, model_input, reader, table_header, tree

logger = logging.getLogger(__name__)


class Unavailable(Exception):
    """The parameters of a snapshot cannot be given. `code` is the API's reason code and
    `message` is meant for the person who asked."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class Loaded:
    resolved: tree.Resolved
    #: The init as nested dicts of strings (`reader.read`).
    values: dict
    #: The datasets of the model input, once `with_choices` has read them; None when it has not,
    #: or when the model input could not be read (`choices_read` tells which).
    choices: choices_mod.Choices | None = None
    choices_read: bool = False
    #: Whether `choices` was read with the catalogue's other model inputs (`with_choices`).
    catalogue_read: bool = False

    @property
    def code_version(self) -> str:
        return self.resolved.version


def code_version_missing() -> Unavailable:
    return Unavailable(
        "model_code_version_missing",
        "This snapshot does not say which WBM version it runs (uses.modelCode.version), so "
        "its model parameters cannot be shown or changed.",
    )


async def load(snapshot: dict, snapshot_id: str) -> Loaded:
    """Raises `Unavailable`: `model_code_version_missing` for a snapshot with no WBM version
    or one the tree does not know, `init_unavailable` for an init that cannot be read."""
    version = job_script.model_code_version(snapshot)
    # A snapshot published from a revised code version (`22.1.1-r1`) reads the tree of its WBM.
    version = tree.tree_version(version) if version is not None else None
    if version is None or version not in tree.code_versions():
        raise code_version_missing()
    text = await run_start.read_init_text(snapshot, snapshot_id)
    if text is None:
        raise Unavailable(
            "init_unavailable",
            "The snapshot's WBM init could not be read right now, so its model parameters "
            "cannot be shown or checked. Try again in a few minutes.",
        )
    try:
        values = reader.read(text)
    except reader.InitSyntaxError as exc:
        raise Unavailable("init_unavailable", f"The snapshot's WBM init could not be read: {exc}")
    return Loaded(tree.resolve(version), values)


def load_code(version: str) -> Loaded:
    """The parameters of a draft that starts from the WBM code `version` (ADR 0050): the tree with the
    values of `compose.base_init`, the locked ones and `Routing` and `Output_vars` at their defaults, as a
    snapshot's own init is the values of a snapshot draft before its changes. Raises `Unavailable`
    (`model_code_version_missing`) for a version the tree does not know. No network."""
    version = tree.tree_version(version)
    if version not in tree.code_versions():
        raise Unavailable(
            "model_code_version_missing",
            f"WBM {version} is not a version whose model parameters the gateway knows.",
        )
    return Loaded(tree.resolve(version), compose.base_init(version))


def _unreadable_by(version: str, init: model_input.InitFile) -> tuple[str | None, str | None]:
    """`(reason, repair)` for the data init under WBM `version`. `reason` is why it cannot be used at
    all: it is no descriptor (no `Code_Name`), or it lacks a key WBM requires of a data init (a
    descriptor written only for the catalogue). `repair` is what a copy of it fixes, when that is all that
    is wrong: from 23.9.0 on a `Code_Name` that differs from its file name, or a non-ASCII byte, which WBM
    refuses (docs/reference/wbm-init.md section 8) and a fork rewrites (ADR 0039)."""
    if not init.get("Code_Name"):
        return "It has no Code_Name, so it is not a dataset.", None
    required = model_input.WBM_REQUIRED_KEYS
    if tree.feature(version, "data_init_scale_offset_keys"):
        required = (*required, *model_input.WBM_REQUIRED_KEYS_SCALE)
    missing = [k for k in required if not init.has(k)]
    if missing:
        return (
            f"Its init lacks {', '.join(missing)}, which WBM requires of a data init: it describes the "
            "files for the catalogue but WBM cannot read it.",
            None,
        )
    faults = []
    if tree.feature(version, "data_init_code_name_and_ascii"):
        if init.get("Code_Name") != init.name:
            faults.append(f"its Code_Name ({init.get('Code_Name')}) differs from its file name")
        if not init.is_ascii:
            faults.append("it holds a character that is not ASCII")
    if faults:
        text = " and ".join(faults)
        return None, f"{text[0].upper()}{text[1:]}, which WBM {version} refuses. A copy made for the run repairs it."
    return None, None


def _box_of(coverage: object) -> tuple[float, float, float, float] | None:
    """`(north, south, east, west)` of a `spatialCoverage` object (`northlimit`...), or None when it is absent or
    lacks a limit."""
    if not isinstance(coverage, dict):
        return None
    limits = [coverage.get(k) for k in ("northlimit", "southlimit", "eastlimit", "westlimit")]
    if not all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in limits):
        return None
    return (float(limits[0]), float(limits[1]), float(limits[2]), float(limits[3]))


def _described(meta: dict) -> tuple[str, str, tuple[float, float, float, float] | None]:
    """The `(name, category, box)` of a model input's `metadata.json`: `box` is the extent the input declares as a
    whole (`coverage.spatialCoverage`, the union of its networks and datasets), None when it declares none."""
    about = meta.get("about") if isinstance(meta.get("about"), dict) else {}
    coverage = meta.get("coverage") if isinstance(meta.get("coverage"), dict) else {}
    return str(about.get("name") or ""), str(meta.get("category") or ""), _box_of(coverage.get("spatialCoverage"))


def network_box(path: str, networks: object) -> tuple[float, float, float, float] | None:
    """The `spatialCoverage` of the `networks[]` entry for the file at `path` within the input, or None when no entry
    lists it or the entry states none."""
    for e in networks if isinstance(networks, list) else []:
        if isinstance(e, dict) and e.get("file") == path:
            return _box_of(e.get("spatialCoverage"))
    return None


async def _candidate(
    source: model_input.Source,
    version: str,
    mi_id: str,
    entry: dict,
    info: tuple[str, str, tuple[float, float, float, float] | None],
    linked: bool,
) -> choices_mod.Candidate | None:
    """One `datasets[]` entry of the input `mi_id` as a candidate, read through `source` (the snapshot's
    linked inputs, or for a model input it does not link, that input alone)."""
    relative = entry.get("init")
    if not isinstance(relative, str) or not relative:
        return None
    location = model_input.Location("model-inputs", mi_id, relative)
    path = model_input.container_path(location)
    if path is None:
        return None
    where = "the snapshot's model inputs" if linked else f"its model input ({info[0] or mi_id[:8]})"
    code, unit = str(entry.get("code") or ""), str(entry.get("unit") or "")
    name = str(entry.get("name") or code or relative.rsplit("/", 1)[-1]).strip()
    series = str(entry.get("timeSeries") or "")
    repair, first_missing = None, ()
    file = var = ""
    try:
        init = await model_input.read_init(location)
    except model_input.NotFound:
        reason = f"Its init file is not in {where}."
    except model_input.BadInit as exc:
        reason = f"Its init file cannot be read ({exc})."
    else:
        from app.wbm_init import cross_rules  # here: cross_rules imports this module

        reason, repair = _unreadable_by(version, init)
        if reason is None:
            found = await cross_rules.missing_first_files(source, init)
            reason = choices_mod.missing_data(found.static, where) if found.static else None
            first_missing = found.first
        code = init.get("Code_Name") or code
        series = init.get("Time_Series") or series
        unit = init.get("Units") or unit
        file, var = init.get("File_Path").strip(), init.get("Var_Name").strip()
    covered = entry.get("temporalCoverage")
    coverage = (
        (str(covered["start"]), str(covered["end"]))
        if isinstance(covered, dict) and covered.get("start") and covered.get("end")
        else None
    )
    return choices_mod.Candidate(
        path, code, name, series, unit, reason, repair, first_missing,
        mi_id, info[0], info[1], str(entry.get("subcategory") or ""), coverage, linked,
        category=str(entry.get("category") or ""), spatial=info[2], file=file, var=var,
    )


#: What a candidate's reason says when its files could not be read at this moment (the bucket failed, not the
#: dataset): `UNREADABLE_PHRASE` is what a save looks for to answer 503, retryable, rather than 422.
UNREADABLE_PHRASE = "could not be read right now"


async def _candidate_or_unreadable(
    source: model_input.Source,
    version: str,
    mi_id: str,
    entry: dict,
    info: tuple[str, str, tuple[float, float, float, float] | None],
    linked: bool,
) -> choices_mod.Candidate | None:
    """`_candidate`, except that a read that fails at the bucket costs only this dataset: it is still
    listed, with a reason, so one bad read does not take every choice away."""
    try:
        return await _candidate(source, version, mi_id, entry, info, linked)
    except model_input.ModelInputError as exc:
        relative = entry.get("init")
        path = (
            model_input.container_path(model_input.Location("model-inputs", mi_id, relative))
            if isinstance(relative, str) and relative
            else None
        )
        if path is None:
            return None
        logger.warning("Could not read the dataset %s of model input %s: %s", relative, mi_id[:8], exc)
        code = str(entry.get("code") or "")
        return choices_mod.Candidate(
            path, code, str(entry.get("name") or code or relative.rsplit("/", 1)[-1]).strip(), "",
            str(entry.get("unit") or ""), f"Its files {UNREADABLE_PHRASE}. Try again in a few minutes.", None, (),
            mi_id, info[0], info[1], str(entry.get("subcategory") or ""), None, linked,
            category=str(entry.get("category") or ""), spatial=info[2],
        )


def _label_of(entry: dict) -> str:
    """A dataset's label: its subcategory, else its category (what a file field is matched by)."""
    return str(entry.get("subcategory") or entry.get("category") or "")


def _kind_of(entry: dict) -> tuple[str, str]:
    """`(subcategory, category)` of a dataset entry of a `metadata.json`, empty for one it lacks."""
    return str(entry.get("subcategory") or ""), str(entry.get("category") or "")


def _network_facts(path: str, networks: object) -> choices_mod.NetworkFacts | None:
    """The facts of the `networks[]` entry (of the model input's `metadata.json`) for the file at `path` within
    the input, or None when no entry lists it or it states neither a resolution nor cells."""
    for e in networks if isinstance(networks, list) else []:
        if not (isinstance(e, dict) and e.get("file") == path):
            continue
        r = e.get("resolution")
        resolution = (r["value"], str(r["unit"])) if isinstance(r, dict) and "value" in r and "unit" in r else None
        cells = e.get("cells") if isinstance(e.get("cells"), int) else None
        return choices_mod.NetworkFacts(resolution, cells) if resolution or cells else None
    return None


async def _block_candidate(
    version: str, own: model_input.Source, mi_id: str, relative: str, entry: dict, info: tuple[str, str, tuple[float, float, float, float] | None], linked: bool
) -> choices_mod.Candidate | None:
    """The descriptor of a block (`Reservoirs => '/wbm/data_init/dams/x.init'`) as a candidate for a module whose key
    holds the path of such a file: valued by the descriptor's container path, with the reason WBM cannot use it:
    its block lacks `File` or `SkipLines` (`add_reservoirs` stops on "wrong format"), the table it names is not in its
    model input, or the table's header lacks a column the block names (WBM would read the first column instead)."""
    location = model_input.Location("model-inputs", mi_id, relative)
    path = model_input.container_path(location)
    if path is None:
        return None
    where = "the snapshot's model inputs" if linked else f"its model input ({info[0] or mi_id[:8]})"
    code = str(entry.get("code") or "")
    name = str(entry.get("name") or code or relative.rsplit("/", 1)[-1]).strip()
    reason: str | None = None
    block: tuple[tuple[str, str], ...] = ()
    try:
        init = await model_input.read_init(location)
    except model_input.NotFound:
        return None
    except model_input.BadInit as exc:
        init, reason = None, f"Its init file cannot be read ({exc})."
    if init is not None:
        code = init.get("Code_Name") or code
        block = tuple((k, v) for k, v in init.values.items() if isinstance(v, str))
        if tree.feature(version, "data_init_code_name_and_ascii") and (
            (init.has("Code_Name") and init.get("Code_Name") != init.name) or not init.is_ascii
        ):
            reason = f"Its Code_Name differs from its file name, or it holds a character that is not ASCII, which WBM {version} refuses."
        elif not init.get("File") or not init.has("SkipLines"):
            reason = "Its block lacks File or SkipLines, which WBM requires of the reservoir block."
        else:
            table = model_input.locate(own, init.get("File"))
            if table is None or not await model_input.file_exists(table):
                reason = f"Its data file ({init.get('File')}) is not in {where}."
            else:
                try:
                    skip = int(init.get("SkipLines"))
                except ValueError:
                    skip = -1
                if skip < 0:
                    reason = "Its SkipLines is not a whole number of lines."
                else:
                    head = await table_header.header(table, skip, ascii_only=False)
                    if head.error:
                        reason = f"Its table cannot be read: {head.error}."
                    else:
                        lacking = [f"{k} ({init.get(k)})" for k in tree.block_columns(version, *_kind_of(entry)) if init.get(k) and init.get(k) not in head.columns]
                        if lacking:
                            reason = (
                                "Its table has no column for " + ", ".join(lacking)
                                + ": WBM reads the first column instead."
                            )
    return choices_mod.Candidate(
        path, code, name, "", "", reason, None, (), mi_id, info[0], info[1],
        str(entry.get("subcategory") or ""), None, linked, "block", _label_of(entry), f"{mi_id}/{relative}",
        category=str(entry.get("category") or ""), spatial=info[2], block=block,
    )


async def _file_candidates(
    snapshot_id: str, mi_id: str, entry: dict, info: tuple[str, str, tuple[float, float, float, float] | None], linked: bool, networks: object = None,
    version: str | None = None,
) -> list[choices_mod.Candidate]:
    """The files a descriptor names (ADR 0047): one candidate per kind (the first `File_Path` entry that is a raster,
    the first that is a table), valued by the file's container path. The file must be in the descriptor's own model
    input, else the candidate is listed with a reason. The keys WBM requires of a data init are not asked: WBM
    never opens the descriptor. A descriptor that cannot be read names none."""
    relative = entry.get("init")
    if not isinstance(relative, str) or not relative:
        return []
    own = model_input.Source(snapshot_id, (mi_id,))
    if version and tree.is_block_descriptor(version, *_kind_of(entry)):
        block = await _block_candidate(version, own, mi_id, relative, entry, info, linked)
        return [block] if block is not None else []
    try:
        init = await model_input.read_init(model_input.Location("model-inputs", mi_id, relative))
    except (model_input.NotFound, model_input.BadInit) as exc:
        logger.warning("The descriptor %s of model input %s names no file: %s", relative, mi_id[:8], exc)
        return []
    entries = [e.strip() for e in init.get("File_Path").split(";") if e.strip()]
    where = "the snapshot's model inputs" if linked else f"its model input ({info[0] or mi_id[:8]})"
    code = init.get("Code_Name") or str(entry.get("code") or "")
    name = str(entry.get("name") or code or relative.rsplit("/", 1)[-1]).strip()
    covered = entry.get("temporalCoverage")
    out: list[choices_mod.Candidate] = []
    for kind in ("raster", "table"):
        text = next((e for e in entries if choices_mod.file_kind_of(e) == kind), None)
        location = model_input.locate(own, text) if text else None
        path = model_input.container_path(location) if location else None
        if location is None or path is None:
            continue
        reason = None if await model_input.file_exists(location) else f"Its file ({location.path}) is not in {where}."
        columns: tuple[str, ...] | None = None
        note = ""
        if kind == "table" and reason is None:
            head = await table_header.header(location)
            columns, note = (head.columns, "") if not head.error else (None, head.error)
        groups: tuple[str, ...] = ()
        if kind == "table" and reason is None and entry.get("subcategory") == table_header.CROP_TABLE_LABEL:
            groups = tuple((await table_header.read_groups(location)).groups)
        is_network = kind == "raster" and any(
            isinstance(e, dict) and e.get("file") == location.path for e in (networks if isinstance(networks, list) else [])
        )
        out.append(
            choices_mod.Candidate(
                path, code, name, "", "", reason, None, (), mi_id, info[0], info[1],
                str(entry.get("subcategory") or ""), None, linked, kind, _label_of(entry), f"{mi_id}/{relative}",
                _network_facts(location.path, networks) if kind == "raster" else None,
                columns, note, groups, str(entry.get("category") or ""),
                # A river network is placed by the entry that lists it, never by the input's union of them.
                network_box(location.path, networks) if is_network else info[2],
            )
        )
    return out


async def read_catalogue(db) -> tuple[tuple[str, dict], ...]:
    """The published model inputs of the catalogue (`model_inputs` collection): `(id, metadata.json)` each,
    which `with_choices` offers a field the tree marks `subcategory` the datasets of. Nothing filters on
    visibility, as the catalogue routes do not."""
    docs = await db["model_inputs"].find({}).to_list(length=None)
    return tuple((d["_id"], d["document"]) for d in docs if isinstance(d.get("document"), dict))


async def read_choices(
    snapshot: dict,
    snapshot_id: str,
    version: str,
    catalogue: Sequence[tuple[str, dict]] | None = None,
    model_input_ids: Sequence[str] | None = None,
) -> choices_mod.Choices | None:
    """The datasets of the snapshot's model inputs (the union, each as published by its own input),
    each with whether `version` can read it, or None when a model input could not be read. A
    snapshot that names no model input has none. With a `catalogue` (`read_catalogue`) the datasets of the
    other inputs it holds are read too, those whose subcategory a field of the tree is marked with
    (`Choices.catalogue`); an input of it that cannot be read is left out, not a failure. A draft that has a
    list of its own (ADR 0046) gives it as `model_input_ids`: those are the inputs it links, and the catalogue's
    others are the ones a choice would add."""
    try:
        source = await model_input.source_of(snapshot_id, snapshot, model_input_ids)
    except model_input.ModelInputError as exc:
        logger.warning("Could not read the model inputs of %s: %s", snapshot_id, exc)
        return None
    if not source.model_input_ids:
        found_linked: list[choices_mod.Candidate | None] = []
        linked: tuple[choices_mod.Candidate, ...] = ()
        files: tuple[choices_mod.Candidate, ...] = ()
    else:
        try:
            infos = await model_input.gather(model_input.metadata(i) for i in source.model_input_ids)
            docs = dict(zip(source.model_input_ids, infos))
            info = {i: _described(m) for i, m in zip(source.model_input_ids, infos)}
            entries = await model_input.source_datasets(source)
            found_linked = await model_input.gather(
                _candidate_or_unreadable(source, version, i, e, info[i], True) for i, e in entries
            )
        except model_input.ModelInputError as exc:
            logger.warning("Could not read the datasets of the model inputs of %s: %s", snapshot_id, exc)
            return None
        linked = tuple(c for c in found_linked if c is not None)
        try:
            found_files = await model_input.gather(
                _file_candidates(snapshot_id, i, e, info[i], True, docs[i].get("networks"), version)
                for i, e in entries if tree.wants_file(version, *_kind_of(e))
            )
        except model_input.ModelInputError as exc:
            logger.warning("Could not read the files of the model inputs of %s: %s", snapshot_id, exc)
            return None
        files = tuple(c for found in found_files for c in found)
    # The two catalogue reads are independent of each other.
    others, catalogue_files = await asyncio.gather(
        _read_catalogue_datasets(snapshot_id, version, source.model_input_ids, catalogue or ()),
        _read_catalogue_files(snapshot_id, version, source.model_input_ids, catalogue or ()),
    )
    return choices_mod.Choices(linked, others, files + catalogue_files)


async def _read_catalogue_datasets(
    snapshot_id: str, version: str, linked: tuple[str, ...], catalogue: Sequence[tuple[str, dict]]
) -> tuple[choices_mod.Candidate, ...]:
    """The datasets of the catalogue's inputs the snapshot does not link, of the subcategories the tree
    marks for `version`. Each input is read on its own (its own files), so one that fails is skipped."""
    async def one(mi_id: str, doc: dict) -> list[choices_mod.Candidate]:
        entries = [
            e for e in (doc.get("datasets") or [])
            if isinstance(e, dict) and tree.wants_dataset(version, *_kind_of(e))
        ]
        if not entries:
            return []
        source = model_input.Source(snapshot_id, (mi_id,))
        try:
            found = await model_input.gather(
                _candidate(source, version, mi_id, e, _described(doc), False) for e in entries
            )
        except model_input.ModelInputError as exc:
            logger.warning("Could not read the datasets of model input %s: %s", mi_id[:8], exc)
            return []
        return [c for c in found if c is not None]

    results = await asyncio.gather(*(one(i, d) for i, d in catalogue if i not in linked))
    return tuple(c for found in results for c in found)


async def _read_catalogue_files(
    snapshot_id: str, version: str, linked: tuple[str, ...], catalogue: Sequence[tuple[str, dict]]
) -> tuple[choices_mod.Candidate, ...]:
    """The file candidates of the catalogue's inputs the snapshot does not link, for the labels the file fields of
    the tree for `version` are marked with. An input that cannot be read is skipped, as for its datasets."""
    async def one(mi_id: str, doc: dict) -> list[choices_mod.Candidate]:
        entries = [e for e in (doc.get("datasets") or []) if isinstance(e, dict) and tree.wants_file(version, *_kind_of(e))]
        if not entries:
            return []
        try:
            found = await model_input.gather(
                _file_candidates(snapshot_id, mi_id, e, _described(doc), False, doc.get("networks"), version) for e in entries
            )
        except model_input.ModelInputError as exc:
            logger.warning("Could not read the files of model input %s: %s", mi_id[:8], exc)
            return []
        return [c for f in found for c in f]

    results = await asyncio.gather(*(one(i, d) for i, d in catalogue if i not in linked))
    return tuple(c for found in results for c in found)


async def with_choices(
    snapshot: dict,
    snapshot_id: str,
    loaded: Loaded,
    catalogue: Sequence[tuple[str, dict]] | None = None,
    model_input_ids: Sequence[str] | None = None,
) -> Loaded:
    """`loaded` with the datasets of its model input read (once: a `Loaded` that has them is
    returned as it is, unless it was read without the `catalogue` that is now given). For a draft
    with its own list, `model_input_ids`: the datasets of those inputs are the linked ones."""
    if loaded.choices_read and (catalogue is None or loaded.catalogue_read):
        return loaded
    found = await read_choices(snapshot, snapshot_id, loaded.code_version, catalogue, model_input_ids)
    return dataclasses.replace(loaded, choices=found, choices_read=True, catalogue_read=catalogue is not None)
