"""Validate a document or a folder against a published OpenGHM spec version.

Two specs exist under ``schemas/`` — ``snapshot-spec`` and ``model-input-spec``
(ADR 0015) — each with a ``metadata/<version>.json`` (checked against
``metadata.json``, JSON Schema) and a ``layout/<version>.json`` (checked against
the folder itself, a plain path list). ADR 0006 is why they are two files and
two kinds of check; this module is what actually runs both.

``schemas/`` is bundled into this package as a symlinked directory
(``src/openghm/schemas`` -> the repository's top-level ``schemas/``), so
validation here needs no network and no repository checkout — the wheel
carries its own copy. A schema's ``$ref`` to a shared definition under
``schemas/common/`` is resolved from that same bundled tree, keyed by each
schema's own ``$id`` (ADR 0018); nothing is ever fetched over HTTPS.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

import jsonschema
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

from . import code as wbm_code
from .errors import OpenghmError

#: The two published specs, by the directory name under schemas/.
SPECS = ("snapshot-spec", "model-input-spec")


def schemas_root() -> Path:
    """The ``schemas/`` tree this install validates against."""
    return Path(__file__).parent / "schemas"


def _read_json(path: Path) -> dict:
    return json.loads(path.read_text())


def _spec_dir(spec: str) -> Path:
    if spec not in SPECS:
        raise OpenghmError(f"unknown spec {spec!r} (expected one of {', '.join(SPECS)})")
    d = schemas_root() / spec
    if not d.is_dir():
        raise OpenghmError(
            f"spec {spec!r} not found under {schemas_root()}: the schemas are missing from this "
            "install, so it is broken. The wheel's schemas/ is a symlink into the repository, "
            "and pip older than 21.3 builds from a copy where it dangles. Fix: "
            "`python -m pip install --upgrade pip`, then reinstall from the checkout "
            "(`pip install packages/openghm`); or keep the old pip and pass "
            "`--use-feature=in-tree-build`. (On Anvil see the package README's Install: "
            "the module's PYTHONPATH pip shadows an upgraded venv pip.)"
        )
    return d


def current_version(spec: str) -> str:
    """The version ``index.json`` names current, for callers that don't pin one."""
    index = _read_json(_spec_dir(spec) / "index.json")
    return index["current"]


def _registry() -> Registry:
    """Every schema under ``schemas/`` (both specs, plus ``common/``), keyed by
    its own ``$id``. Built fresh per call — these are small files read from
    disk, not worth caching against a process that runs once and exits."""
    resources = []
    for f in schemas_root().rglob("*.json"):
        if f.name == "index.json":
            continue
        doc = _read_json(f)
        if "$id" not in doc:
            continue
        resources.append(Resource.from_contents(doc, default_specification=DRAFT202012))
    return Registry().with_resources((r.contents["$id"], r) for r in resources)


@dataclass
class DocumentResult:
    """The outcome of checking one document against ``metadata/<version>.json``."""

    ok: bool
    #: One line per failure: "<dotted.path.to.field>: <message>", sorted by path.
    #: The path is "$" for an error with no field to point at (e.g. the
    #: document is not an object at all).
    errors: list = field(default_factory=list)


@dataclass
class LayoutResult:
    """The outcome of checking one folder against ``layout/<version>.json``."""

    ok: bool
    missing_required: list = field(default_factory=list)


@dataclass
class CodeResult:
    """The outcome of comparing a snapshot folder's WBM code with the pin in its
    ``metadata.json`` (``uses.modelCode.treeHash``, ADR 0032)."""

    ok: bool
    #: The tree hash of the folder's ``model/`` and ``utilities/``.
    tree_hash: str
    #: What ``metadata.json`` pins.
    pinned: str

    @property
    def message(self) -> str:
        return wbm_code.mismatch_message("the folder", self.tree_hash, self.pinned)


@dataclass
class ValidationResult:
    """The halves of one spec version's check, kept separate on purpose
    (ADR 0006): a folder can have a perfectly valid ``metadata.json`` and a
    missing required directory, and collapsing that into one pass/fail message
    would lose which half actually failed."""

    spec: str
    version: str
    document: DocumentResult
    #: None when only the document was checked (no folder given).
    layout: Optional[LayoutResult]
    #: A snapshot folder's code against its pin. None when there is nothing to compare: another
    #: spec, a ``metadata.json`` that is not valid (there is no pin to read), or no ``model/`` or
    #: ``utilities/`` (the layout half reports that).
    code: Optional[CodeResult] = None

    @property
    def ok(self) -> bool:
        return (self.document.ok and (self.layout is None or self.layout.ok)
                and (self.code is None or self.code.ok))


def _duplicate_key_errors(data: dict, *, path: list, key: str) -> list:
    """JSON Schema cannot say "unique by this field" for an array of objects —
    only ``uniqueItems`` (whole-item equality). ``role`` in a snapshot's
    ``inputVariables`` and ``init`` in a model input's ``datasets`` are each
    documented in their own schema as enforced by "the generator and the
    validator" rather than the schema itself; this is that enforcement."""
    node = data
    for p in path:
        if not isinstance(node, dict) or p not in node:
            return []
        node = node[p]
    if not isinstance(node, list):
        return []
    seen: dict = {}
    errors = []
    dotted = ".".join(path)
    for i, item in enumerate(node):
        if not isinstance(item, dict) or key not in item:
            continue
        value = item[key]
        if value in seen:
            errors.append(f"{dotted}[{i}].{key}: duplicate {key} {value!r} (first seen at [{seen[value]}])")
        else:
            seen[value] = i
    return errors


#: Per-spec uniqueness rules the schema documents but cannot itself enforce.
_UNIQUENESS_RULES = {
    "snapshot-spec": [(["simulation", "inputVariables"], "role"), (["uses", "modelInputs"], "id")],
    "model-input-spec": [(["datasets"], "init")],
}


def category_labels(node: dict) -> list:
    """Every label under ``node`` (a category or the file's root), at any depth, in file order."""
    out = []
    for sub in node.get("subcategories", []):
        out.append(sub["label"])
        out.extend(category_labels(sub))
    return out


def load_categories() -> list:
    """The top-level entries of ``schemas/model-input-spec/categories/<current>.json`` (ADR 0045):
    ``{"label": ..., "subcategories": [...]}``, nested to any depth."""
    path = _spec_dir("model-input-spec") / "categories" / f"{current_version('model-input-spec')}.json"
    if not path.is_file():
        raise OpenghmError(f"the category list is missing from this install: {path}")
    return _read_json(path)["categories"]


def _category_errors(data: dict) -> list:
    """A model input's ``category`` is a top-level label, each dataset's equals it, and a
    ``subcategory`` is a label under that category at any depth (ADR 0045)."""
    cats = {c["label"]: c for c in load_categories()}
    category = data.get("category")
    errors = []
    if category not in cats:
        errors.append(f"category: {category!r} is not a top-level category ({', '.join(cats)})")
    for i, ds in enumerate(data.get("datasets", [])):
        if ds.get("category") != category:
            errors.append(f"datasets[{i}].category: {ds.get('category')!r} differs from the input's {category!r}")
        sub = ds.get("subcategory")
        if sub is not None and (category not in cats or sub not in category_labels(cats[category])):
            errors.append(f"datasets[{i}].subcategory: {sub!r} is not a subcategory of {category!r}")
    return errors


def validate_document(data: dict, *, spec: str, version: Optional[str] = None) -> DocumentResult:
    """Check ``data`` against ``schemas/<spec>/metadata/<version>.json``.

    Resolves every ``$ref`` — including into ``schemas/common/`` — from the
    bundled tree; no network access is attempted. Also enforces the
    uniqueness rules each schema documents but cannot express itself (see
    ``_duplicate_key_errors``).
    """
    version = version or current_version(spec)
    schema_path = _spec_dir(spec) / "metadata" / f"{version}.json"
    if not schema_path.is_file():
        raise OpenghmError(f"unknown {spec} version {version!r} (no {schema_path.name} under metadata/)")
    schema = _read_json(schema_path)
    # format_checker is not on by default in jsonschema — without it, "format":
    # "date" accepts a syntactically-string-shaped non-date like "1980-01-00"
    # silently. Found the hard way: two records in the model-input example
    # carried exactly that (a day-00 placeholder distinct from the year-0000
    # one already excluded), and nothing here caught it until a second,
    # stricter generator (Pydantic) choked on it.
    validator = jsonschema.Draft202012Validator(
        schema, registry=_registry(), format_checker=jsonschema.Draft202012Validator.FORMAT_CHECKER
    )
    found = sorted(validator.iter_errors(data), key=lambda e: [str(p) for p in e.absolute_path])
    errors = [
        f"{'.'.join(str(p) for p in e.absolute_path) or '$'}: {e.message}" for e in found
    ]
    if not errors:
        # Only meaningful once the document already matches the schema shape —
        # a schema failure on the same array would make these errors noise.
        for path, key in _UNIQUENESS_RULES.get(spec, []):
            errors.extend(_duplicate_key_errors(data, path=path, key=key))
        if spec == "model-input-spec":
            errors.extend(_category_errors(data))
    return DocumentResult(ok=not errors, errors=errors)


def validate_layout(folder: Path, *, spec: str, version: Optional[str] = None) -> LayoutResult:
    """Check that ``folder`` has every path ``schemas/<spec>/layout/<version>.json``
    marks required. Optional paths are not checked — their absence is never a
    failure."""
    version = version or current_version(spec)
    layout_path = _spec_dir(spec) / "layout" / f"{version}.json"
    if not layout_path.is_file():
        raise OpenghmError(f"unknown {spec} version {version!r} (no {layout_path.name} under layout/)")
    layout = _read_json(layout_path)
    missing = [p for p in layout["required"] if not (folder / p).exists()]
    return LayoutResult(ok=not missing, missing_required=missing)


def check_code(folder: Path, data: dict) -> Optional[CodeResult]:
    """Compare ``folder``'s WBM code with ``data``'s ``uses.modelCode.treeHash`` (ADR 0032).

    ``None`` when ``folder`` has no ``model/`` or ``utilities/``, or when ``data`` pins
    nothing (a spec version before ADR 0032).
    """
    if not all((folder / d).is_dir() for d in wbm_code.REQUIRED_DIRS):
        return None
    pinned = (((data.get("uses") or {}).get("modelCode")) or {}).get("treeHash")
    if not pinned:
        return None
    actual = wbm_code.tree_hash(folder)
    return CodeResult(ok=actual == pinned, tree_hash=actual, pinned=pinned)


def validate_folder(folder: Path, *, spec: str, version: Optional[str] = None) -> ValidationResult:
    """The full check a publish or a CI gate actually wants: ``metadata.json``
    against the schema, the folder against the layout, and, for a snapshot, its
    WBM code against the tree hash ``metadata.json`` pins (ADR 0032), reported separately.

    A missing ``metadata.json`` is a document failure (there is nothing to
    validate), not an exception — the same way an invalid one is.
    """
    version = version or current_version(spec)
    meta_path = folder / "metadata.json"
    data = None
    if not meta_path.is_file():
        document = DocumentResult(ok=False, errors=[f"$: {meta_path} not found"])
    else:
        try:
            data = _read_json(meta_path)
        except json.JSONDecodeError as e:
            document = DocumentResult(ok=False, errors=[f"$: {meta_path} is not valid JSON ({e})"])
        else:
            document = validate_document(data, spec=spec, version=version)
    layout = validate_layout(folder, spec=spec, version=version)
    code = check_code(folder, data) if spec == "snapshot-spec" and document.ok else None
    return ValidationResult(spec=spec, version=version, document=document, layout=layout, code=code)
