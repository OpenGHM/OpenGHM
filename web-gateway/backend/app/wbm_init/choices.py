"""The datasets a draft can choose from: the entries of its model input, and whether a WBM
version can read each.

A dataset field that accepts a data `.init` is given one from the draft's model input
(`metadata.json` `datasets[]`, docs/architecture/model-parameters.md section 6). A `Candidate`
is one entry, keyed by the container path of its init as a run init writes it
(`/wbm/data_init/glaciers/x.init`), since `Code_Name` is not unique within a model input.
`reason` is why the snapshot's WBM version cannot read it, or None. This module is data and the
rules about one candidate; reading the model input is `app.services.model_parameters`, and
which modules can be switched on is `app.wbm_init.tree`.

Which datasets a module being switched on offers a field is decided by unit (and, for the catalogue's other
inputs, the field's subcategory), because the tree says nothing else about what data fits a field: a field
whose tree node has a `unit` is offered the datasets of that unit (`Choices.for_unit`), and a field with no
unit is offered none.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass


@dataclass(frozen=True)
class NetworkFacts:
    """What the model input's `networks[]` entry states about a river network file: its resolution as
    `(value, unit)` and the cells WBM simulates on it, each None when the entry does not say."""

    resolution: tuple[float, str] | None = None
    cells: int | None = None


@dataclass(frozen=True)
class Candidate:
    #: The init as a run init writes it: `/wbm/data_init/glaciers/x.init`.
    path: str
    #: The descriptor's `Code_Name` (empty when the file has none).
    code: str
    #: The model input's name for it (`metadata.json`), else its `Code_Name`.
    name: str
    #: `Time_Series` of the descriptor: `monthly`, `yearly_clim`...
    time_series: str
    #: `Units` of the descriptor, else the metadata's unit.
    unit: str
    #: Why this dataset cannot be used, or None: its file is not a descriptor, the snapshot's WBM
    #: version cannot read it, or it has no dates (a climatology) and the model input lacks its data.
    reason: str | None = None
    #: What a copy repairs (the file's `Code_Name` is not its file name, or it holds a non-ASCII byte,
    #: which WBM 23.9.0 refuses, ADR 0039), or None. A candidate with a `repair` is usable only as a
    #: copy: the draft chooses it together with a fork that has no values to set.
    repair: str | None = None
    #: A dated dataset: the files of its own first date that the model input lacks. A run reads the
    #: files of its own dates, so this stops only a field that WBM opens the first file of, to read the
    #: grid (`reads_first_file` of the tree): `field_reason`.
    first_missing: tuple[str, ...] = ()
    #: The model input that publishes it (id, name, category of its `metadata.json`): the wizard says
    #: where a choice comes from. Empty for a candidate built without one.
    input_id: str = ""
    input_name: str = ""
    input_category: str = ""
    #: The dataset's `subcategory` label (`metadata.json`), empty when it has none: what a field the tree marks
    #: `subcategory` is offered by.
    subcategory: str = ""
    #: `temporalCoverage` as the metadata declares it, `(start, end)`; None for a climatology. The files are the
    #: truth (the coverage rule), this is what is shown.
    coverage: tuple[str, str] | None = None
    #: Whether the snapshot links the model input that publishes it. A run reads only linked inputs
    #: until the draft's own list holds this one (ADR 0046 section 2).
    linked: bool = True
    #: A file candidate (ADR 0047): `raster` or `table`, the kind of file `path` is. Empty for a dataset candidate.
    file_kind: str = ""
    #: A file candidate: the descriptor's label, its subcategory else its category (what a field marked
    #: `subcategory` matches), and the descriptor itself (`<input id>/<init path>`), which says that the mask's
    #: raster and its table come from one.
    label: str = ""
    group: str = ""
    #: A file candidate that is a river network the model input lists in `networks[]`: its facts, else None.
    network: NetworkFacts | None = None
    #: A table candidate: the names of the columns of its header (`table_header`), in order; None when they could
    #: not be had, and `columns_note` says why. A column field of the tree (`column_of`) is chosen among them.
    columns: tuple[str, ...] | None = None
    columns_note: str = ""
    #: A table candidate of a field the tree gives `groups_set`: the values of its `Group` column, in order; empty
    #: when they could not be had.
    groups: tuple[str, ...] = ()
    #: The dataset's `category` label (`metadata.json`, required there): a dataset with no `subcategory` is of the field's kind
    #: when this is the category the field is marked with (`categories.fits`).
    category: str = ""
    #: Where it is, `(north, south, east, west)` in degrees, as the metadata declares it: the model input's whole
    #: extent for a dataset, the `networks[]` entry's own box for a river network (None when the entry has none).
    spatial: tuple[float, float, float, float] | None = None
    #: A dataset candidate: the descriptor's `File_Path` and `Var_Name` ("" when it states none), what a field
    #: that holds the data file itself (`NETCDF:<file>:<variable>`) is matched to it by (`reads_file`).
    file: str = ""
    var: str = ""
    #: A block candidate (`Reservoirs`): the descriptor's top-level keys that hold text, in file order: the settings the
    #: run reads from it, which the wizard shows and does not edit. Empty for any other candidate.
    block: tuple[tuple[str, str], ...] = ()


@dataclass(frozen=True)
class Choices:
    """The datasets of the model inputs a snapshot links, in the order their `metadata.json` lists them
    (`candidates`: what a module being switched on is offered), and `catalogue`: the datasets of the other
    inputs of the catalogue that a field the tree marks `subcategory` can be offered (ADR 0046); `files`: the
    files the descriptors of every input name for a file field (ADR 0047), one candidate per descriptor and kind."""

    candidates: tuple[Candidate, ...] = ()
    catalogue: tuple[Candidate, ...] = ()
    files: tuple[Candidate, ...] = ()

    def paths(self) -> frozenset[str]:
        return frozenset(c.path for c in self.candidates)

    def get(self, path: str) -> Candidate | None:
        return next((c for c in self.candidates if c.path == path), None)

    def every(self) -> tuple[Candidate, ...]:
        """The linked inputs' datasets, then the catalogue's."""
        return self.candidates + self.catalogue

    def for_unit(self, unit: str | None, fits: Callable[[Candidate], bool] | None = None) -> list[Candidate]:
        """The datasets a module being switched on offers a field of the tree's `unit`: those of the linked
        inputs in that unit, in the model input's order, then the catalogue's other inputs' in that unit
        (choosing one of those adds its input to the draft, ADR 0046), the ones of a subcategory in `labels`
        only when it is given (`fits`: the dataset is of the kind the field is marked with). A field with no unit is
        offered none."""
        linked = [c for c in self.candidates if unit_matches(unit, c)]
        added = [c for c in self.catalogue if unit_matches(unit, c) and (fits is None or fits(c))]
        return linked + added


#: The suffixes of the two kinds of file a file field reads (ADR 0047): a GDAL raster, or a table.
RASTER_SUFFIXES = (".tif", ".tiff", ".asc", ".ascii", ".nc", ".nc4", ".grd", ".img")
TABLE_SUFFIXES = (".csv", ".txt")


def file_kind_of(path: str) -> str:
    """`raster`, `table`, or empty for a file of neither kind (a `.ods`)."""
    name = path.strip().lower()
    if name.endswith(RASTER_SUFFIXES):
        return "raster"
    return "table" if name.endswith(TABLE_SUFFIXES) else ""


def missing_data(missing: tuple[str, ...] | list[str], where: str = "the snapshot's model inputs") -> str:
    """The sentence for data files the model input lacks."""
    noun = "file is" if len(missing) == 1 else "files are"
    return f"Its data {noun} not in {where}: {', '.join(missing)}."


def field_reason(
    candidate: Candidate, unit_contains: str | None, reads_first_file: bool = False
) -> str | None:
    """Why `candidate` cannot be the value of a field whose tree says its Units must contain
    `unit_contains` and, when `reads_first_file`, that WBM opens the dataset's first file at the start: the
    file's own reason first, then those rules. None when it can."""
    if candidate.reason:
        return candidate.reason
    if unit_contains and unit_contains.lower() not in candidate.unit.lower():
        return (
            f"Its Units ({candidate.unit or 'none'}) must contain '{unit_contains}': "
            "WBM stops at the start otherwise."
        )
    if reads_first_file and candidate.first_missing:
        return (
            "WBM opens the first data file when it starts, to read the grid, and it is not in the "
            f"snapshot's model inputs: {', '.join(candidate.first_missing)}."
        )
    return None


def _unit_key(text: str) -> str:
    """A unit written so that the spellings of one unit agree: `m3/sec` is `m3/s`, and a volume
    per pixel is a volume."""
    return text.strip().lower().replace(" ", "").replace("/sec", "/s").replace("/pixel", "")


def unit_matches(field_unit: str | None, candidate: Candidate) -> bool:
    """Whether the dataset's unit is the field's, spellings of one unit agreeing (`_unit_key`). It decides
    what a field is offered: a dataset in another unit is not listed, and a field with no unit
    (`field_unit` empty) matches nothing, since the tree does not say which data fits it."""
    return bool(field_unit) and _unit_key(field_unit or "") == _unit_key(candidate.unit)


def unit_fits(expected: str | None, candidate: Candidate) -> bool:
    """Whether `candidate` can stand for a dataset in `expected` unit: the same unit (`unit_matches`), or one that
    declares none (a descriptor without `Units`, which the metadata does not give either), or no unit is
    expected. Used for a field chosen by its subcategory, where the unit only guards against the wrong
    quantity; `unit_matches` is the stricter rule that a module being switched on is offered by."""
    return not expected or not candidate.unit.strip() or unit_matches(expected, candidate)


def same_dataset_path(a: str, b: str) -> bool:
    """Whether two container paths name one object: `/wbm/data/data_init/x` is `/wbm/data_init/x`."""
    def norm(p: str) -> str:
        return "/wbm/data_init/" + p[len("/wbm/data/data_init/"):] if p.startswith("/wbm/data/data_init/") else p
    return norm(a) == norm(b)


def file_ref(value: str) -> tuple[str, str]:
    """`(file, variable)` a field value names when it is a data file rather than a descriptor: a plain path, or the
    GDAL netCDF subdataset form `NETCDF:<file>:<variable>` (the variable is "" for a plain path). `("", "")` for
    a descriptor (`.init`) or an empty value."""
    text = value.strip()
    var = ""
    if text.upper().startswith("NETCDF:"):
        body = text[len("NETCDF:"):].strip().strip('"')
        file, _, var = body.rpartition(":")
        if not file:  # no variable: the whole text is the file
            file, var = var, ""
    else:
        file = text
    file = file.strip().strip('"').strip("'")
    if not file or file.endswith(".init"):
        return "", ""
    return file, var.strip().strip('"')


def reads_file(candidate: "Candidate", value: str) -> bool:
    """Whether a field whose value is a data file (`file_ref`) reads the file the candidate's descriptor names
    (`File_Path`). A descriptor path with date patterns (`{year}`) names many files and matches none. When both
    sides name a variable they must agree."""
    file, var = file_ref(value)
    if not file or not candidate.file or "{" in candidate.file:
        return False
    if file_ref(candidate.file)[0] != file:
        return False
    return not (var and candidate.var and var != candidate.var)


def units_agree(a: str | None, b: str | None) -> bool:
    """Whether two units can be the same quantity: they are spelt alike (`unit_matches`' rule), or one of them
    is not declared. What a dataset repointed to another input's is judged by (ADR 0046 section 2)."""
    return not (a or "").strip() or not (b or "").strip() or _unit_key(a or "") == _unit_key(b or "")
