"""Reading, checking and describing a model input's folder (ADR 0045).

A model input is a tree of data files and the ``.init`` files that describe them. Every ``.init``
anywhere in the tree is a dataset: it names its data (``File_Path``), its ``Code_Name`` and, in
keys WBM does not read, its ``category``, ``subcategory`` and ``citation``. This module

* reads those datasets out of the tree (:func:`read_datasets`),
* checks the tree against the rules of ADR 0045 section 2 (:func:`check_tree`), and
* derives the ``metadata.json`` the tree implies from them and a manifest of the facts a person
  supplies (:func:`derive_metadata`).

How a dataset's fields are read is documented in ``docs/reference/metadata-format.md``, "Where
``datasets`` comes from".
"""

from __future__ import annotations

import calendar
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Optional

from . import network_files, spec, wbm_init
from .errors import OpenghmError

#: Where a run sees the model input's tree. A ``File_Path`` entry starts with it.
DATA_PREFIX = "/wbm/data/"

#: A WBM ``File_Path`` entry may begin with ``(a,b):`` (valid-range limits, WBM 26.10.0: ``(1e20,1e5):/wbm/data/...``);
#: it is not part of the path.
_RANGE_PREFIX = re.compile(r"^\(\s*[^()]*\)\s*:\s*")

#: A DOI: ``10.`` and a registrant code, a slash, and a suffix.
_DOI_RE = re.compile(r"10\.\d{4,9}/\S+")

#: ``File_Path`` placeholders: each stands for any run of characters.
_PLACEHOLDERS = re.compile(r"(_YEAR_|_MONTH_|_DAY_)")

#: Files that need no dataset: ``metadata.json`` and ``SHA256SUMS`` at the root, every ``.init``,
#: and a readme at the root.
_ROOT_FILES = ("metadata.json", "SHA256SUMS")


@dataclass
class Dataset:
    """One ``.init`` of the tree, as read. ``problems`` are what is wrong with the file itself;
    the tree-wide checks are :func:`check_tree`'s."""

    init: str
    code: Optional[str] = None
    category: Optional[str] = None
    subcategory: Optional[str] = None
    citation: Optional[str] = None
    name: Optional[str] = None
    unit: Optional[str] = None
    time_series: Optional[str] = None
    temporal_coverage: Optional[Dict[str, str]] = None
    project: Optional[str] = None
    metadata_link: Optional[str] = None
    #: The ``File_Path`` entries, split, stripped and without the ``/wbm/data/`` prefix.
    file_paths: List[str] = field(default_factory=list)
    problems: List[str] = field(default_factory=list)

    def as_metadata(self) -> dict:
        """The dataset's entry in ``metadata.json``, keys in the schema's order."""
        out: dict = {"code": self.code, "init": self.init, "category": self.category}
        for key, value in (
            ("subcategory", self.subcategory),
            ("name", self.name),
            ("unit", self.unit),
            ("timeSeries", self.time_series),
            ("temporalCoverage", self.temporal_coverage),
            ("project", self.project),
            ("metadataLink", self.metadata_link),
            ("citation", self.citation),
        ):
            if value:
                out[key] = value
        return out


def _date(text: Optional[str], *, end: bool) -> Optional[str]:
    """``YYYY-MM-DD`` for a ``Start_Date``/``End_Date`` value. A ``0000`` year is WBM's "no real
    date" and gives ``None`` whatever follows. A ``-00`` day is the monthly marker: the first day
    of the month for a start, the last for an end. A ``-00-00`` month and day is the yearly one:
    1 January for a start, 31 December for an end. Raises ``ValueError`` on anything else."""
    if not text:
        return None
    m = re.fullmatch(r"(\d{4})-(\d{2})-(\d{2})", text.strip())
    if not m:
        raise ValueError(f"{text!r} is not YYYY-MM-DD")
    year, month, day = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if year == 0:
        return None
    if month == 0 and day == 0:
        return f"{year:04d}-12-31" if end else f"{year:04d}-01-01"
    if not 1 <= month <= 12:
        raise ValueError(f"{text!r} has no real month")
    last = calendar.monthrange(year, month)[1]
    if day == 0:
        day = last if end else 1
    if not 1 <= day <= last:
        raise ValueError(f"{text!r} is not a date")
    return f"{year:04d}-{month:02d}-{day:02d}"


def _split_file_paths(value: str) -> List[str]:
    return [p.strip() for p in value.split(";") if p.strip()]


def _pattern(path: str) -> "re.Pattern[str]":
    """The regex a ``File_Path`` entry (prefix already removed) stands for."""
    parts = _PLACEHOLDERS.split(path)
    return re.compile("".join(".*" if _PLACEHOLDERS.fullmatch(p) else re.escape(p) for p in parts), re.DOTALL)


def _tree_files(folder: Path) -> List[str]:
    """Every file of the tree as a posix path relative to ``folder``, sorted."""
    return sorted(p.relative_to(folder).as_posix() for p in folder.rglob("*") if p.is_file())


def _is_exempt(rel: str) -> bool:
    """True for a file that needs no dataset to describe it."""
    if rel.endswith(".init"):
        return True
    if "/" not in rel and (rel in _ROOT_FILES or "readme" in rel.lower()):
        return True
    return False


def _read_one(folder: Path, rel: str) -> Dataset:
    ds = Dataset(init=rel)
    raw = (folder / rel).read_bytes()
    if not raw.isascii():
        bad = next(b for b in raw if b > 127)
        line = raw[: raw.index(bytes([bad]))].count(b"\n") + 1
        ds.problems.append(
            f"{rel}: not ASCII (byte 0x{bad:02X}, line {line}); WBM 23.9.0 refuses a non-ASCII .init "
            "(write the plain letter, ADR 0039)"
        )
    text = raw.decode("ascii", errors="replace")
    try:
        values = wbm_init.to_python(text)
    except wbm_init.InitSyntaxError as e:
        ds.problems.append(f"{rel}: {e}")
        return ds
    # category, subcategory and citation are matched whatever their case; the rest are WBM's keys.
    lowered = {k.lower(): v for k, v in values.items()}

    def string(key: str, source: Optional[dict] = None) -> Optional[str]:
        v = (values if source is None else source).get(key)
        return v.strip() if isinstance(v, str) and v.strip() else None

    ds.code = string("Code_Name")
    ds.category = string("category", lowered)
    ds.subcategory = string("subcategory", lowered)
    ds.citation = string("citation", lowered)
    if ds.citation is None:
        comment = string("Comment")
        if comment and _DOI_RE.search(comment):
            ds.citation = comment
    ds.name = string("Name")
    ds.unit = string("Units")
    ds.time_series = string("Time_Series")
    ds.project = string("Project")
    ds.metadata_link = string("MetadataLink")
    try:
        start = _date(string("Start_Date"), end=False)
        end = _date(string("End_Date"), end=True)
    except ValueError as e:
        ds.problems.append(f"{rel}: Start_Date/End_Date: {e}")
    else:
        if start and end:
            ds.temporal_coverage = {"start": start, "end": end}
    paths = values.get("File_Path")
    if isinstance(paths, str):
        for entry in _split_file_paths(paths):
            entry = _RANGE_PREFIX.sub("", entry, count=1)
            if entry.startswith(DATA_PREFIX):
                ds.file_paths.append(entry[len(DATA_PREFIX):])
            else:
                ds.problems.append(f"{rel}: File_Path {entry!r} does not start with {DATA_PREFIX}")
    return ds


def read_datasets(folder: Path) -> List[Dataset]:
    """Every ``*.init`` anywhere under ``folder``, read, sorted by path."""
    folder = Path(folder)
    inits = [r for r in _tree_files(folder) if r.endswith(".init")]
    return [_read_one(folder, r) for r in inits]


def check_tree(folder: Path) -> List[str]:
    """The problems of the model input at ``folder`` (ADR 0045 section 2), each naming its file.
    Empty when the tree is publishable."""
    folder = Path(folder)
    cats = {c["label"]: c for c in spec.load_categories()}
    files = _tree_files(folder)
    datasets = read_datasets(folder)
    problems: List[str] = []
    if not datasets:
        problems.append("the tree has no .init file, so it describes no dataset")

    for ds in datasets:
        problems.extend(ds.problems)
        if not ds.code:
            problems.append(f"{ds.init}: no Code_Name")
        if not ds.category:
            problems.append(f"{ds.init}: no category")
        elif ds.category not in cats:
            problems.append(f"{ds.init}: category {ds.category!r} is not a top-level category ({', '.join(cats)})")
        elif ds.subcategory and ds.subcategory not in spec.category_labels(cats[ds.category]):
            problems.append(f"{ds.init}: subcategory {ds.subcategory!r} is not a subcategory of {ds.category!r}")
        if not ds.citation:
            problems.append(f"{ds.init}: no citation (a citation field, or a Comment with a DOI)")

    seen = {ds.category for ds in datasets if ds.category}
    if len(seen) > 1:
        problems.append("the datasets have more than one category: " + ", ".join(sorted(seen))
                        + "; a model input holds one")

    # which datasets describe which file
    patterns = []  # (dataset, [(entry, regex)])
    for ds in datasets:
        compiled = [(e, _pattern(e)) for e in ds.file_paths]
        patterns.append((ds, compiled))
        for entry, rx in compiled:
            if not any(rx.fullmatch(f) for f in files):
                problems.append(f"{ds.init}: File_Path {DATA_PREFIX}{entry} matches no file")
    for rel in files:
        if _is_exempt(rel):
            continue
        # Two .init files may describe one file: the v1 and v2 descriptors of the MERRA-2 days differ
        # in their dates and Polygon_Aggregation, and each snapshot reads its own (ADR 0045).
        if not any(any(rx.fullmatch(rel) for _, rx in compiled) for _, compiled in patterns):
            problems.append(f"{rel}: described by no .init")
    return problems


def _union_coverage(datasets: List[Dataset]) -> Optional[Dict[str, str]]:
    spans = [d.temporal_coverage for d in datasets if d.temporal_coverage]
    if not spans:
        return None
    return {"start": min(s["start"] for s in spans), "end": max(s["end"] for s in spans)}


def derive_networks(folder: Path, overrides: Optional[list] = None) -> List[dict]:
    """The ``networks[]`` of the model input at ``folder``: one entry per ``.asc`` / ``.tif`` under
    ``network/``, sorted by path, its ``spatialCoverage`` and ``resolution`` read from the file
    (:func:`openghm.network_files.describe_network`).

    ``cells`` is never derived: the file cannot say which grids are flow-direction networks, and
    a count of the non-nodata cells of any other grid (an ID grid, say) is a number WBM never logs.
    The manifest states it for the networks that need it (ADR 0048).

    ``overrides`` is the manifest's ``networks`` list. An entry naming a derived file adds or
    replaces the fields it states (``null`` drops a field). An entry naming no such file is kept
    as written.
    """
    folder = Path(folder)
    if overrides is not None and not (isinstance(overrides, list) and all(isinstance(o, dict) for o in overrides)):
        raise OpenghmError("the manifest's networks must be a list of objects")
    by_file: Dict[str, dict] = {}
    for rel in _tree_files(folder):
        if network_files.is_network_file(rel):
            described = network_files.describe_network(folder / rel)
            described.pop("cells")
            by_file[rel] = {"file": rel, **described}
    for o in overrides or []:
        entry = by_file.setdefault(o.get("file"), {"file": o.get("file")})
        entry.update(o)
        for k in [k for k, v in entry.items() if v is None]:
            del entry[k]
    return [by_file[k] for k in sorted(by_file, key=lambda k: (k is None, k))]


def derive_metadata(folder: Path, manifest: dict) -> dict:
    """The ``metadata.json`` of the model input at ``folder``.

    ``manifest`` carries what the tree cannot say: ``id`` (64 hex), ``slug``, ``about``,
    ``coverage.spatialCoverage`` and, optionally, ``networks`` overrides. Everything else is derived,
    including each network grid's coverage and resolution (:func:`derive_networks`). Raises
    :class:`OpenghmError` listing the problems when the tree breaks a rule of :func:`check_tree`,
    or when the result is not a valid model-input document.
    """
    folder = Path(folder)
    if not isinstance(manifest, dict):
        raise OpenghmError("the manifest must be a JSON object")
    problems = check_tree(folder)
    if problems:
        raise OpenghmError("the tree has problems:\n  " + "\n  ".join(problems))
    datasets = sorted(read_datasets(folder), key=lambda d: d.init)
    coverage: dict = {}
    if "spatialCoverage" in (manifest.get("coverage") or {}):
        coverage["spatialCoverage"] = manifest["coverage"]["spatialCoverage"]
    temporal = _union_coverage(datasets)
    if temporal:
        coverage["temporalCoverage"] = temporal
    doc: dict = {
        "$schema": f"https://schemas.openghm.org/model-input-spec/metadata/{spec.current_version('model-input-spec')}.json",
        "id": manifest.get("id"),
        "slug": manifest.get("slug"),
        "category": datasets[0].category,
        "about": manifest.get("about"),
        "coverage": coverage,
    }
    networks = derive_networks(folder, manifest.get("networks"))
    if networks:
        doc["networks"] = networks
    doc["datasets"] = [d.as_metadata() for d in datasets]
    result = spec.validate_document(doc, spec="model-input-spec")
    if not result.ok:
        raise OpenghmError("the derived metadata.json is not valid:\n  " + "\n  ".join(result.errors))
    return doc
