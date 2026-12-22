"""The parameter tree, resolved for a WBM code version, and rendered with an init's values.

`param_tree.yaml` is data (its header says what each attribute means; the design is
docs/architecture/model-parameters.md). `resolve(version)` turns it into `Node`s for one code
version, once, and is cached:

* a node whose `versions` leaves the version out is dropped, as is everything under it;
* a version-keyed `default`, `pattern`, `doc` or option map takes the version's side;
* a node's tier is its own, else its parent's, else `basic` at the top of the tree and
  `module` inside a module (the rule the structure test of the tree uses). `module` is
  shown as `basic`: the wizard shows a module's fields while the module is on;
* what a custom parameter may not name is left out of the nodes and recorded in
  `Resolved.refused` with the reason: a `locked` tier, `write: never`, an `inert` key, a key owned
  by a `draft_field`, a key outside the version. Nodes that are not an init key (`ui_only`,
  command-line options, the derived modules) are left out altogether;
* a `dataset` field whose `accepts` lists `number` is editable as a constant number
  (`edit_as: "number"`): WBM reads a number for it as that value in every grid cell;
* groups left with no children are dropped.

`switch_on_decisions` says which modules the snapshot has off can be switched on by the wizard
(everything they require can be chosen from the draft's model input, `choices`), and `render`
serves the answer with the candidates of the dataset fields it opens.

`Resolved.fields` is the index from init key path to the field or module, which is what
validation reads. `render` gives the contract's JSON (docs/architecture/model-parameters.md):
the nodes with `current` and module `state` read from a snapshot's init values (`reader.read`).
"""

from __future__ import annotations

import functools
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping, Sequence

import yaml

from app.wbm_init import categories
from app.wbm_init.choices import Candidate, Choices, field_reason, file_ref, reads_file, same_dataset_path, unit_fits, unit_matches
from app.wbm_init.reader import lookup

TREE_FILE = Path(__file__).with_name("param_tree.yaml")

#: The types a custom parameter may carry. Every other type is shown read-only.
SCALAR_TYPES = ("number", "int", "enum", "bool01", "string", "date")

#: The four driver datasets the `availability` section calls `drivers`.
_DRIVERS = ("MT_cloudFr", "MT_windU", "MT_windV", "MT_humidity")

#: `current` of a key that holds a block, which has no text.
BLOCK_TEXT = "{...}"

#: A block WBM also reads as a plain string that stands for one of its keys: `Routing => 'LRR'`
#: is `Routing => { method => 'LRR' }`. The string is shown as that key's current value; the
#: key is editable all the same (`block_is_file`).
_PLAIN_STRING_FORM = {"Routing.method": "Routing"}

#: The blocks that have that form. A string in one of them is not a block file: its keys are editable, and a
#: change to one writes the block with the string kept as its method (`validate.typed_changes`).
PLAIN_STRING_BLOCKS = frozenset(_PLAIN_STRING_FORM.values())


def plain_string_keys() -> dict[str, str]:
    """`{the key a plain string stands for: its block}`, `{"Routing.method": "Routing"}`."""
    return dict(_PLAIN_STRING_FORM)


@dataclass(frozen=True)
class Node:
    kind: str  # group | module | field
    key: str
    label: str  # a module's name
    doc: str | None
    tier: str  # basic | advanced
    children: tuple["Node", ...] = ()
    #: The init key path of a field or module.
    path: str | None = None
    type: str | None = None
    #: A field: the tree lets the wizard edit it (a scalar type, `editable: true`). A
    #: module: it may be switched off (`editable: switch_off`).
    editable: bool = False
    default: Any = None
    #: The init key whose value is the default when this key is absent.
    default_from: str | None = None
    unit: str | None = None
    options: tuple[tuple[str, str], ...] | None = None
    #: option value -> the init keys the option needs present (`availability`).
    needs: tuple[tuple[str, tuple[str, ...]], ...] = ()
    min: float | None = None
    max: float | None = None
    #: `min` itself is not allowed (the value must be greater than it).
    min_exclusive: bool = False
    calibration: tuple[float, float] | None = None
    #: Where the calibration range comes from, shown with it.
    calibration_source: str | None = None
    show_if: str | None = None
    #: A string field's pattern for this version.
    pattern: str | None = None
    #: Other init keys WBM reads for the same setting; when the init has one, it wins.
    aliases: tuple[str, ...] = ()
    #: The init paths of the modules this node is inside, outermost first.
    modules: tuple[str, ...] = ()
    #: A `dataset` field that WBM also accepts as a constant number (`accepts` lists `number`):
    #: `"number"`, and the wizard edits it as a number. None for every other field.
    edit_as: str | None = None
    #: A module: the output variables that need it (`unlocks_outputs`), so it cannot be
    #: switched off while the draft still lists one.
    unlocks_outputs: tuple[str, ...] = ()
    #: The value kinds a dataset or file field (or a module whose own key is one) takes: `init`,
    #: `number`, `raster`, `file`.
    accepts: tuple[str, ...] = ()
    #: The tree marks the field `required: true`: a module that is on has it set.
    required: bool = False
    #: A dataset field: the text the chosen dataset's Units must contain, for this version.
    unit_contains: str | None = None
    #: What says which datasets of the model input fit this dataset field or module: `unit` (those
    #: in `unit`). None: the tree does not say, and no dataset is offered.
    fit: str | None = None
    #: A dataset field: WBM opens the dataset's first file at the start, to read its grid. True; or the
    #: init path of the module the run needs on for it to (`MT_airT.Primary` with `lapseDownscale`).
    reads_first_file: bool | str = False
    #: A module: the init paths of its dataset fields that this version needs on one grid.
    same_grid: tuple[str, ...] = ()
    #: A dataset field, or a module whose dataset fields all are: the data is meant to cover part of the river network
    #: only (a mask, the aquifers), so `network_not_covered` does not judge it.
    covers_part: bool = False
    #: A module that reads data the category list (`schemas/model-input-spec/categories`) has no label for: it is not
    #: offered, and the wizard does not show it while it is off. Remove the mark when the list has a label for what it reads.
    no_category: bool = False
    #: A dataset field, or a module that is itself a dataset: the label of the category list whose datasets
    #: (and those of any label under it) it is offered while its module is on, from every model input of the
    #: catalogue (ADR 0046). None: no choice is offered. Independent of `fit`.
    subcategory: str | None = None
    #: A dataset field or module the category list has no label for: the top-level category (`Climate`) whose datasets
    #: that have no subcategory it is offered, in place of `subcategory`. None for every other node.
    category: str | None = None
    #: A file field marked `subcategory`: the init path of the field that is chosen together with it from one
    #: descriptor (the mask's raster and its table, ADR 0047). None for every other field.
    pair: str | None = None
    #: A table file field marked `subcategory` whose `Group` column WBM reads together with an init key
    #: (`Irrigation.CropParFile` and `landCollapse`): the key's path. A table whose groups end in `_av` sets it to
    #: `average` when it is chosen (the candidate's `with`). None for every other field.
    groups_set: str | None = None
    #: A `type: column` field: the init path of the table file field whose header names the columns it is chosen
    #: among (`Runoff_mask.attFile` for `colID` and `colName`). None for every other field.
    column_of: str | None = None


@dataclass(frozen=True)
class SwitchOn:
    """Whether the wizard can switch a module the snapshot has off on."""

    offered: bool
    #: Why not, as a sentence for the module's card.
    reason: str | None = None


@dataclass(frozen=True)
class Resolved:
    version: str
    groups: tuple[Node, ...]
    #: init key path -> the field or module that carries it.
    fields: dict[str, Node]
    #: init key path -> why a custom parameter may not name it: `version`, `draft_field`,
    #: `inert` or `locked`.
    refused: dict[str, str]
    #: The derived modules of this version (no init key; on when an output name matches their trigger):
    #: `{key, name, doc, on_if}` in the tree's order. `derived_modules` serves them.
    derived: tuple[dict, ...] = ()


def is_marked(node: "Node") -> bool:
    """Whether the tree marks the node with a label of the category list (`subcategory`) or a category (`category`)."""
    return bool(node.subcategory or node.category)


def fits(node: "Node", candidate: Candidate) -> bool:
    """Whether `candidate` is a dataset of the kind the node is marked with (`categories.fits`). A dataset with no
    subcategory says only its category, which holds many quantities (evaporation and wind speed are both `Climate`), so
    it fits only a field that states a unit and the dataset has that unit (`unit_matches`)."""
    if not categories.fits(node.subcategory, node.category, candidate.subcategory, candidate.category):
        return False
    return bool(candidate.subcategory) or unit_matches(node.unit, candidate)


def mark_of(node: "Node") -> str:
    """The label or category the node is marked with, empty for none."""
    return node.subcategory or node.category or ""


def _marks(nodes: list[dict]):
    """`(node, label)` for every node of the raw tree that carries `subcategory`."""
    for raw in nodes:
        if "subcategory" in raw:
            yield raw, raw["subcategory"]
        yield from _marks(raw.get("children") or [])


def _all_raw(nodes: list[dict]):
    """Every node of the raw tree, depth first."""
    for raw in nodes:
        yield raw
        yield from _all_raw(raw.get("children") or [])


def kind_of_file(type_: str | None, accepts: Sequence[str]) -> str | None:
    """`raster` or `table` for a field that takes a file and no data `.init` (`type: dataset` that accepts
    `raster`, `type: file` that accepts `file`, ADR 0047); `block` for a module whose key holds the path of a
    descriptor that holds its block (`type: file` that accepts `block`: `Reservoirs`); None for any other field."""
    if type_ == "file" and "block" in accepts:
        return "block"
    if type_ not in ("dataset", "file") or "init" in accepts:
        return None
    if "raster" in accepts:
        return "raster"
    return "table" if "file" in accepts else None


def file_kind(node: "Node") -> str | None:
    """`kind_of_file` of a resolved node."""
    return kind_of_file(node.type, node.accepts)


def check_marks(doc: dict) -> None:
    """Raises `ValueError` for a `subcategory` that is not a label of the category list
    (`categories.labels`), or that sits on a node that takes neither a dataset from a data `.init` nor a file
    (ADR 0047), or a `pair` that is not on such a file field."""
    known = categories.labels()
    for raw, label in _marks(doc["tree"]):
        where = raw.get("wbm") or raw.get("key") or raw.get("module") or "?"
        if label not in known:
            raise ValueError(
                f"The parameter tree marks {where} with subcategory {label!r}, which is not a label of "
                "schemas/model-input-spec/categories/1.0.0.json."
            )
        accepts = raw.get("accepts") or ()
        takes_init = raw.get("type") == "dataset" and "init" in accepts
        if not takes_init and kind_of_file(raw.get("type"), accepts) is None and raw.get("type") != "flag":
            raise ValueError(
                f"The parameter tree marks {where} with a subcategory, but it takes neither a data .init nor a file."
            )
        if raw.get("pair") and kind_of_file(raw.get("type"), accepts) is None:
            raise ValueError(f"The parameter tree gives {where} a pair, but it is not a file field.")
    for raw in _all_raw(doc["tree"]):
        if "category" not in raw:
            continue
        where = raw.get("wbm") or raw.get("key") or raw.get("module") or "?"
        if raw["category"] not in categories.tops():
            raise ValueError(f"The parameter tree marks {where} with category {raw['category']!r}, which is not a top-level label of the category list.")
        if raw.get("subcategory"):
            raise ValueError(f"The parameter tree marks {where} with both a subcategory and a category.")
        if not (raw.get("type") == "dataset" and "init" in (raw.get("accepts") or ())):
            raise ValueError(f"The parameter tree marks {where} with a category, but it does not take a data .init.")
    tables = {
        raw["wbm"]: raw for raw in _all_raw(doc["tree"])
        if raw.get("wbm") and raw.get("subcategory") and kind_of_file(raw.get("type"), raw.get("accepts") or ()) == "table"
    }
    for raw in _all_raw(doc["tree"]):
        if "column_of" in raw and (raw.get("type") != "column" or raw["column_of"] not in tables):
            raise ValueError(
                f"The parameter tree gives {raw.get('wbm') or raw.get('key')} column_of {raw['column_of']!r}: "
                "it must be a type: column field, and name a table file field the tree marks with a subcategory."
            )


def load_doc(path: Path) -> dict:
    """The tree file as data, its marks checked (`check_marks`)."""
    with path.open(encoding="utf-8") as f:
        doc = yaml.safe_load(f)
    check_marks(doc)
    return doc


@functools.lru_cache(maxsize=1)
def _doc() -> dict:
    return load_doc(TREE_FILE)


def code_versions() -> list[str]:
    return list(_doc()["code_versions"])


_REVISION = re.compile(r"[1-9][0-9]*")


def tree_version(version: str) -> str:
    """The WBM version of the parameter tree a published code version reads: a code version published
    again under a revision (`22.1.1-r1`, `openghm code publish --revision 1`) is the same WBM, so it
    reads the tree of `22.1.1`. A version that is not `<known>-r<N>` is returned as it is; `N` is
    what `openghm code publish --revision` writes (1 or more, ASCII digits, no leading zero), so
    `-r0`, `-r01` and `-r٣` name no published code and are not a known version."""
    base, sep, rev = version.rpartition("-r")
    if sep and _REVISION.fullmatch(rev) and base in _doc()["code_versions"]:
        return base
    return version


def feature(version: str, name: str) -> bool:
    """Whether the code `version` has the fact `name` of the tree's `features` section (a fact about a
    version that code, and not a node of the tree, needs). A revision (`22.1.1-r1`) has its WBM's.
    Raises `KeyError` for a name the tree does not list, so a misspelt one is never silently false."""
    return tree_version(version) in _doc()["features"][name]


def _pick(value: Any, version: str) -> Any:
    """A version-keyed map's side for `version`; any other value as it is."""
    if isinstance(value, dict) and value and all(k in _doc()["code_versions"] for k in value):
        return value.get(version)
    return value


def _label(key: str) -> str:
    text = key.replace("_", " ")
    return text[:1].upper() + text[1:]


def _options(raw: Any, version: str) -> tuple[tuple[str, str], ...] | None:
    raw = _pick(raw, version)
    if raw is None:
        return None
    if isinstance(raw, dict):
        return tuple((str(v), str(label)) for v, label in raw.items())
    return tuple((str(v), str(v)) for v in raw)


def _needs(path: str, doc: dict) -> tuple[tuple[str, tuple[str, ...]], ...]:
    """What each option of the field at `path` needs: the entries of the `availability`
    section written `<path> = <option>`."""
    out = []
    for entry in doc["availability"]["options"]:
        head, sep, option = entry["option"].partition(" = ")
        if sep and head == path:
            keys: list[str] = []
            for need in entry["needs"]:
                keys.extend(_DRIVERS if need == "drivers" else [need])
            out.append((option, tuple(keys)))
    return tuple(out)


def _paths(node: dict) -> list[str]:
    out = [node["wbm"]] if "wbm" in node else []
    for child in node.get("children") or []:
        out.extend(_paths(child))
    return out


def _bounds(raw: dict) -> tuple[float | None, float | None]:
    if isinstance(raw.get("range"), list):
        return raw["range"][0], raw["range"][1]
    return raw.get("min"), raw.get("max")


@functools.lru_cache(maxsize=None)
def resolve(version: str) -> Resolved:
    """The tree for one WBM code version. Raises `ValueError` for a version the tree does not know."""
    doc = _doc()
    if version not in doc["code_versions"]:
        raise ValueError(f"The parameter tree has no WBM version {version!r}.")
    fields: dict[str, Node] = {}
    refused: dict[str, str] = {}
    derived: list[dict] = []

    def build(raws, parent_tier, in_module, owned, inert, modules) -> list[Node]:
        out: list[Node] = []
        for raw in raws:
            own = raw.get("tier")
            tier = own or parent_tier or ("module" if in_module else "basic")
            is_owned = owned or "draft_field" in raw
            is_inert = inert or bool(raw.get("inert"))
            if "versions" in raw and version not in raw["versions"]:
                reason = "version"
            elif is_owned:
                reason = "draft_field"
            elif is_inert:
                reason = "inert"
            elif tier == "locked" or raw.get("write") == "never":
                reason = "locked"
            else:
                reason = None
            if reason:
                for path in _paths(raw):
                    refused.setdefault(path, reason)
                continue
            children_raw = raw.get("children") or []
            if raw.get("ui_only") and not children_raw:
                continue
            shown = "advanced" if tier == "advanced" else "basic"
            path = raw.get("wbm")
            is_module = path is not None and ("module" in raw or raw.get("editable") == "switch_off")
            if "module" in raw and path is None:
                # derived from an output name: no init key to show or switch off
                if raw.get("derived") and raw.get("on_if"):
                    derived.append({
                        "key": raw["module"], "name": raw.get("name") or _label(raw["module"]),
                        "doc": _pick(raw.get("doc"), version), "on_if": raw["on_if"],
                        "suggested_outputs": list(raw.get("suggested_outputs") or ()),
                        "_requires": list(raw.get("requires") or ()),
                        "_requires_for_output": dict(raw.get("requires_for_output") or {}),
                        "_warn_unless": list(raw.get("warn_unless") or ()),
                    })
                continue
            if is_module or children_raw or "group" in raw:
                inner = modules + ((path,) if is_module else ())
                children = build(
                    children_raw, own or parent_tier, in_module or "module" in raw, is_owned,
                    is_inert, inner,
                )
                key = raw.get("group") or raw.get("module") or raw.get("key") or ""
                label = raw.get("name") or raw.get("label") or _label(key)
                if is_module:
                    mod_low, mod_high = _bounds(raw)
                    node = Node(
                        "module", key, label, _pick(raw.get("doc"), version), shown, tuple(children), path,
                        raw.get("type"), editable=raw.get("editable") == "switch_off",
                        modules=modules, unlocks_outputs=tuple(raw.get("unlocks_outputs") or ()),
                        accepts=tuple(raw.get("accepts") or ()),
                        unit=raw.get("unit"), fit=raw.get("fit"), subcategory=raw.get("subcategory"), category=raw.get("category"),
                        same_grid=tuple(_pick(raw.get("same_grid"), version) or ()),
                        no_category=raw.get("no_category") is True,
                        covers_part=raw.get("covers_part") is True,
                        # a module that is itself a dataset taking a number (`Impervious`) bounds its constant
                        min=mod_low,
                        max=mod_high,
                    )
                    fields[path] = node
                elif children:
                    node = Node("group", key, label, _pick(raw.get("doc"), version), shown, tuple(children))
                else:
                    continue
                out.append(node)
                continue
            if path is None:
                continue  # a command-line option or other setting that is not an init key
            kind_type = raw.get("type") or "string"
            low, high = _bounds(raw)
            default = _pick(raw.get("default"), version)
            pattern = _pick(raw.get("pattern"), version)
            edit_as = (
                "number"
                if kind_type == "dataset" and raw.get("editable") is not False
                and "number" in (raw.get("accepts") or ())
                else None
            )
            node = Node(
                "field", raw["key"], raw.get("label") or _label(raw["key"]), _pick(raw.get("doc"), version), shown,
                path=path,
                type=kind_type,
                editable=(raw.get("editable") is True and kind_type in (*SCALAR_TYPES, "list"))
                or edit_as is not None,
                edit_as=edit_as,
                default=default if isinstance(default, (str, int, float)) else None,
                default_from=raw.get("default_from"),
                unit=raw.get("unit"),
                options=_options(raw.get("options"), version),
                needs=_needs(path, doc) if raw.get("options_available_if") else (),
                min=low,
                max=high,
                min_exclusive=raw.get("min_exclusive") is True,
                calibration=tuple((raw.get("calibration") or {}).get("range") or ()) or None,
                calibration_source=(raw.get("calibration") or {}).get("source"),
                show_if=raw.get("show_if"),
                pattern=pattern if isinstance(pattern, str) else None,
                aliases=tuple(raw.get("aliases") or ()),
                modules=modules,
                accepts=tuple(raw.get("accepts") or ()),
                required=raw.get("required") is True,
                unit_contains=_pick(raw.get("unit_contains"), version),
                fit=raw.get("fit"),
                subcategory=raw.get("subcategory"),
                category=raw.get("category"),
                no_category=raw.get("no_category") is True,
                pair=raw.get("pair"),
                groups_set=raw.get("groups_set"),
                column_of=raw.get("column_of"),
                reads_first_file=_pick(raw.get("reads_first_file"), version) or False,
                covers_part=raw.get("covers_part") is True,
            )
            fields[path] = node
            out.append(node)
        return out

    groups = build(doc["tree"], None, False, False, False, ())
    return Resolved(version, tuple(groups), fields, refused, tuple(derived))


def _raw_nodes(nodes: list[dict], tier: str | None = None, in_module: bool = False):
    """`(raw node, tier, inside a module)` for every node of the raw tree, the tier inherited as `resolve` does."""
    for raw in nodes:
        own = raw.get("tier") or tier
        yield raw, own, in_module
        yield from _raw_nodes(raw.get("children") or [], own, in_module or "module" in raw or bool(raw.get("switch")))


@functools.lru_cache(maxsize=None)
def locked_values(version: str) -> tuple[tuple[str, str], ...]:
    """`(init key path, text)` of the values the gateway itself writes into a run init that has none
    (ADR 0050): the `locked` fields of `version` outside any module or switch group (their keys exist only while it is
    on) that carry a `value` template or are `required` with a `default`, in the tree's order, and not those
    WBM treats as a value when empty (`empty_is_value`) or that are never written (`write: never`). A
    template is still a template (`{user}_{run_id}`, `{ID}`): `app.wbm_init.compose` fills it. Raises
    `ValueError` for a version the tree does not know."""
    if version not in _doc()["code_versions"]:
        raise ValueError(f"The parameter tree has no WBM version {version!r}.")
    out: list[tuple[str, str]] = []
    for raw, tier, in_module in _raw_nodes(_doc()["tree"]):
        if tier != "locked" or in_module or "wbm" not in raw or raw.get("children") or raw.get("write") == "never":
            continue
        if "versions" in raw and version not in raw["versions"]:
            continue
        if "value" in raw and not raw.get("empty_is_value"):
            text = raw["value"]
        elif raw.get("required") is True and "default" in raw:
            text = _pick(raw["default"], version)
        else:
            continue
        if isinstance(text, (str, int, float)):
            out.append((raw["wbm"], str(text)))
    return tuple(out)


def default_of(version: str, path: str) -> Any:
    """The tree's `default` for the init key `path` in `version`, read from the raw tree, so a key a draft
    field owns (`Output_vars`, which `resolve` leaves out) has one too. None when the key has none or is
    not in the tree."""
    for raw, _tier, _in_module in _raw_nodes(_doc()["tree"]):
        if raw.get("wbm") == path and "default" in raw:
            return _pick(raw["default"], version)
    return None


def cross_rules(version: str) -> list[dict]:
    """The `cross_rules` of the tree that apply to a code version, in file order: each is
    `{id, level, rule, versions?}` as the file states it (`level` is error, warn or info)."""
    return [
        r for r in _doc()["cross_rules"] if "versions" not in r or version in r["versions"]
    ]


def module_requirements(version: str, form: bool = False) -> dict[str, tuple[str, ...]]:
    """module init path -> the init paths of the children it always needs once it is on: a
    `required: true` leaf directly under the module or under a group of it that has no
    `show_if`. A group with a `show_if` holds one of several forms of the block (the polygon
    or the sub-pixel form of `Runoff_mask`, the aquifer types), so its requirements belong to
    the form and not to the module. A child outside the version is not counted. With `form`, a module the tree
    gives a `switch_on_form` (the key of one of those groups: the form the wizard switches the module on in) also
    needs the required children of that group, in the tree's order (`switch_on_requirements`)."""
    out: dict[str, tuple[str, ...]] = {}

    def leaves(raws, chosen: str | None = None) -> list[str]:
        found: list[str] = []
        for raw in raws:
            if "versions" in raw and version not in raw["versions"]:
                continue
            if "children" in raw:
                if "show_if" not in raw or (chosen is not None and raw.get("group") == chosen):
                    found.extend(leaves(raw["children"]))
            elif raw.get("required") is True and raw.get("wbm"):
                found.append(raw["wbm"])
        return found

    def walk(raws) -> None:
        for raw in raws:
            if "versions" in raw and version not in raw["versions"]:
                continue
            if raw.get("wbm") and ("module" in raw or raw.get("editable") == "switch_off"):
                out[raw["wbm"]] = tuple(
                    leaves(raw.get("children") or [], raw.get("switch_on_form") if form else None)
                )
            walk(raw.get("children") or [])

    walk(_doc()["tree"])
    return out


def switch_on_requirements(version: str) -> dict[str, tuple[str, ...]]:
    """`module_requirements` for switching a module on: what the form the wizard switches it on in also requires
    (the polygon form of `Runoff_mask`: its mask raster and its attribute table)."""
    return module_requirements(version, form=True)


# ---------------------------------------------------------------------------
# Values read from an init
# ---------------------------------------------------------------------------


def _filled(value: Any) -> bool:
    """Whether an init value is something: not missing, '', '0' or an empty block."""
    return value not in (None, "", "0", {})


def filled(value: Any) -> bool:
    """Whether an init value is something: not missing, '', '0' or an empty block."""
    return _filled(value)


def module_state(path: str, values: dict) -> str:
    """`on` when the init holds the module's key with a value (the tree's `on_if: key_present`)."""
    return "on" if _filled(lookup(values, path)) else "off"


def current_text(node: Node, values: dict) -> str | None:
    """The init's value of a field as text; None when the key is absent. A key the init holds
    under an alias is read from the alias, which is the one WBM uses."""
    for path in (*node.aliases, node.path):
        value = lookup(values, path)
        if value is not None:
            return BLOCK_TEXT if isinstance(value, dict) else value
    plain = lookup(values, _PLAIN_STRING_FORM.get(node.path, ""))
    return plain if isinstance(plain, str) and plain != "" else None


def write_path(node: Node, values: dict) -> str:
    """The init key a change to `node` is written to: the alias the init uses, else its own path."""
    return next((a for a in node.aliases if lookup(values, a) is not None), node.path)


def available_options(node: Node, values: dict) -> tuple[tuple[str, str], ...] | None:
    """A field's options, less those the init's own datasets cannot support. The init is the
    proxy for the model input: an option that needs a dataset is offered when the init names
    it, and always when it is the option the init already has."""
    if node.options is None or not node.needs:
        return node.options
    need = dict(node.needs)
    current = current_text(node, values)
    return tuple(
        (value, label)
        for value, label in node.options
        if value == current or all(_filled(lookup(values, key)) for key in need.get(value, ()))
    )


def block_is_file(path: str, values: dict) -> bool:
    """Whether a block above `path` is a string in the init (`Reservoirs => '/wbm/...'`, a block
    file), so the keys inside it are not in the init to change. An empty string (`wbmParam =>
    ''`) is no block yet: a change to a key in it writes the block. Nor is the plain-string form of a
    block (`Routing => 'LRR'`, `PLAIN_STRING_BLOCKS`): it is a block that holds its method."""
    names = path.split(".")
    for i in range(1, len(names)):
        name = ".".join(names[:i])
        above = lookup(values, name)
        if isinstance(above, str) and above != "" and name not in PLAIN_STRING_BLOCKS:
            return True
    return False


def editable_now(
    resolved: Resolved,
    node: Node,
    values: dict,
    pending_off: frozenset = frozenset(),
    switchable: frozenset = frozenset(),
) -> bool:
    """Whether a custom parameter may set `node`: the tree allows it, every module it is inside is
    on (and not being switched off in the same save, `pending_off`) or is one the same save can
    switch on (`switchable`), and no block above it is a file reference."""
    if not node.editable:
        return False
    if node.kind == "module":
        return module_state(node.path, values) == "on"
    return (
        all(
            (module_state(m, values) == "on" or m in switchable) and m not in pending_off
            for m in node.modules
        )
        and not block_is_file(node.path, values)
    )


# ---------------------------------------------------------------------------
# Switching a module on
# ---------------------------------------------------------------------------

_UNREADABLE = "The snapshot's model inputs could not be read right now, so their datasets cannot be offered."

#: What a required child can lack, from `_lacks`.
_NEEDS_DEFAULT, _NEEDS_DATASET, _NEEDS_FIT, _NEEDS_RASTER, _NEEDS_FILE, _NEEDS_PART, _NEEDS_FILE_LABEL, _NEEDS_COLUMNS = (
    "default", "dataset", "fit", "raster", "file", "part", "file_label", "columns",
)


def offered_candidates(node: Node, choices: Choices | None) -> list[Candidate]:
    """The datasets that `node` (a dataset field, or a module whose own key is a dataset) is offered when its
    module is switched on: where the tree states `fit: unit`, those in the node's `unit` of the inputs the
    snapshot links, then those of the catalogue's other inputs (of the node's subcategory, when it has one;
    choosing one adds its input to the draft, ADR 0046); none otherwise, since the tree then does not say
    which dataset fits. A field the tree marks `subcategory` with no `fit` is offered the datasets of that
    subcategory (`chosen_by_label`), as it is once its module is on (`field_choices`). Some may be disabled
    (`candidate_reason`)."""
    if choices is None or "init" not in node.accepts:
        return []
    if chosen_by_label(node):
        return [c for c in choices.every() if fits(node, c) and unit_fits(node.unit, c)]
    if node.fit != "unit":
        return []
    # A marked field is offered only the datasets of its mark, the linked inputs' too: a snapshot that links crop
    # fractions does not offer them as impervious surfaces because they share the unit.
    found = choices.for_unit(node.unit, (lambda c: fits(node, c)) if is_marked(node) else None)
    return [c for c in found if fits(node, c)] if is_marked(node) else found


def chosen_by_label(node: Node) -> bool:
    """Whether a dataset field is offered by its `subcategory` alone, even while its module is off: it takes a data
    `.init`, the tree marks it, and it has no `fit: unit` (which offers the linked inputs' datasets of its unit)."""
    return is_marked(node) and node.type == "dataset" and "init" in node.accepts and node.fit != "unit"


def candidate_reason(candidate: Candidate, node: Node) -> str | None:
    """Why `candidate` cannot be the value of `node`: its own reason, `node`'s Units rule, and for a
    field that opens the first file of its dataset (`reads_first_file`, always, not only under a
    condition) the dataset's first file. None when it can."""
    return field_reason(candidate, node.unit_contains, node.reads_first_file is True)


def usable_candidates(node: Node, choices: Choices | None) -> list[Candidate]:
    """The offered datasets that `node`'s WBM version reads and its own rule allows."""
    return [c for c in offered_candidates(node, choices) if candidate_reason(c, node) is None]


# ---------------------------------------------------------------------------
# Choosing a dataset for a field of a module that is on
# ---------------------------------------------------------------------------


def _marked_nodes(version: str, kind: str) -> tuple["Node", ...]:
    """The nodes of the tree for `version` that are offered datasets (`kind` `dataset`), files (`file`) or whose key holds
    a descriptor's path (`block`)."""
    out = []
    for node in resolve(version).fields.values():
        fk = file_kind(node)
        if kind == "dataset" and is_marked(node) and fk is None:
            out.append(node)
        elif kind == "file" and node.subcategory and fk is not None:
            out.append(node)
        elif kind == "block" and node.subcategory and fk == "block":
            out.append(node)
    return tuple(out)


def wants_dataset(version: str, subcategory: str, category: str) -> bool:
    """Whether a data field of the tree for `version` is offered a dataset with this `subcategory` (empty for none) and
    `category` (`categories.fits`)."""
    return any(categories.fits(n.subcategory, n.category, subcategory, category) for n in _marked_nodes(version, "dataset"))


def wants_file(version: str, subcategory: str, category: str) -> bool:
    """Whether a file field of the tree for `version` is offered the files of a descriptor of this kind (ADR 0047;
    `categories.fits_file`)."""
    return any(categories.fits_file(n.subcategory, subcategory, category) for n in _marked_nodes(version, "file"))


def is_block_descriptor(version: str, subcategory: str, category: str) -> bool:
    """Whether a module of the tree for `version` whose key holds a descriptor's path (`accepts: [block]`) is offered a
    descriptor of this kind: it is offered as that one block, not as a data file."""
    return any(categories.fits_file(n.subcategory, subcategory, category) for n in _marked_nodes(version, "block"))


def block_columns(version: str, subcategory: str, category: str) -> tuple[str, ...]:
    """The keys of the block of the module that a descriptor of this kind is offered to that name columns of its table:
    the module's `type: column` children, by the last part of their init path (`ID`, `Lon`, `Lat`, ... for Reservoirs)."""
    found: list[str] = []
    for module in _marked_nodes(version, "block"):
        if module.kind != "module" or not categories.fits_file(module.subcategory, subcategory, category):
            continue
        found += [
            n.path.rsplit(".", 1)[-1] for n in resolve(version).fields.values()
            if n.kind == "field" and n.type == "column" and module.path in n.modules
        ]
    return tuple(found)


def chooses(node: Node, values: dict) -> bool:
    """Whether the field (or module that is itself a dataset) is offered a choice among the datasets of its
    subcategory: the tree marks it, it takes a data `.init`, every module it is in is on, and no block above it
    is a file. A field of a module the snapshot has off is given its dataset by switching the module on
    (`offered_candidates`) and not by this."""
    if not is_marked(node) or not (
        (node.type == "dataset" and "init" in node.accepts) or file_kind(node) is not None
    ):
        return False
    modules = (*node.modules, *([node.path] if node.kind == "module" else []))
    return all(module_state(m, values) == "on" for m in modules) and not block_is_file(node.path, values)


def module_dataset_choice(node: Node, values: dict) -> bool:
    """Whether `node` is a module that is on, whose own key holds a dataset (`openWaterEvap`, `Impervious`: a
    `type: dataset` module, not a block descriptor like `Reservoirs`) and that is offered a choice among the datasets
    of its mark (`chooses`): the draft may give it another one, keeping it on."""
    return node.kind == "module" and node.type == "dataset" and chooses(node, values)


def partner_of(node: Node, candidate: Candidate, choices: Choices, resolved: "Resolved") -> Candidate | None:
    """The candidate of the field `node` is paired with (`pair`) that comes from the same descriptor, or None when
    the descriptor names no file of its kind. For a field with no pair, None."""
    other = resolved.fields.get(node.pair) if node.pair else None
    if other is None:
        return None
    return next(
        (c for c in choices.files if c.group == candidate.group and c.file_kind == file_kind(other)), None
    )


def file_choices(node: Node, choices: Choices, resolved: "Resolved | None" = None) -> list[Candidate]:
    """The files a file field is offered (ADR 0047): those of the descriptors whose label is the field's or under
    it, of the field's kind, the linked inputs' first. With `resolved`, a paired field is offered the files of the
    descriptors that name the partner's file too."""
    kind = file_kind(node)
    found = [c for c in choices.files if c.file_kind == kind and categories.fits_file(node.subcategory, c.subcategory, c.category)]
    if resolved is not None and node.pair:
        found = [c for c in found if partner_of(node, c, choices, resolved) is not None]
    return sorted(found, key=lambda c: not c.linked)


def file_reason(node: Node, candidate: Candidate, choices: Choices, resolved: "Resolved | None") -> str | None:
    """Why a file candidate cannot be the value of `node`: its own reason, else its partner's."""
    if candidate.reason:
        return candidate.reason
    if resolved is not None and node.pair:
        partner = partner_of(node, candidate, choices, resolved)
        if partner is not None and partner.reason:
            return partner.reason
    return None


def field_choices(
    node: Node, values: dict, choices: Choices | None, resolved: "Resolved | None" = None
) -> list[Candidate]:
    """The datasets a field that `chooses` is offered: those of the model inputs the snapshot links and of the
    catalogue's other inputs (`Choices.every`) whose subcategory is the field's or under it, in the unit of the
    dataset the field reads now (else the field's `unit`; a dataset that declares none fits any,
    `unit_fits`). Linked inputs' datasets come first. Some may be disabled (`candidate_reason`)."""
    if choices is None or not is_marked(node):
        return []
    if file_kind(node) is not None:
        return file_choices(node, choices, resolved)
    every = choices.every()
    unit = node.unit
    current = current_text(node, values)
    if current:
        reading = next((c for c in every if same_dataset_path(c.path, current)), None)
        if reading is not None and reading.unit.strip():
            unit = reading.unit
    return [c for c in every if fits(node, c) and unit_fits(unit, c)]


def is_current(candidate: Candidate, node: Node, values: dict) -> bool:
    """Whether the field reads this dataset now."""
    current = current_text(node, values)
    return bool(current) and same_dataset_path(candidate.path, current)


def current_candidate(found: list[Candidate], node: Node, values: dict) -> Candidate | None:
    """The one candidate the field reads now: the one whose init is the field's value, else, when the value is
    the data file itself (a plain path or `NETCDF:<file>:<variable>`), the one whose descriptor names that file,
    preferring one whose `Var_Name` is the value's variable, else the first."""
    current = current_text(node, values)
    if not current:
        return None
    by_init = next((c for c in found if same_dataset_path(c.path, current)), None)
    if by_init is not None:
        return by_init
    same = [c for c in found if reads_file(c, current)]
    var = file_ref(current)[1]
    return next((c for c in same if var and c.var == var), same[0] if same else None)


def column_tables(
    node: Node, choices: Choices | None, resolved: "Resolved", readable: bool = True
) -> tuple[Node | None, list[Candidate]]:
    """For a column field (`column_of`): the table file field it is chosen from and the table files that field is
    offered and can be used, the linked inputs' first; with `readable`, only those whose header could be read.
    `(None, [])` for any other field."""
    table = resolved.fields.get(node.column_of) if node.column_of else None
    if table is None or choices is None:
        return None, []
    found = [
        c for c in file_choices(table, choices, resolved)
        if file_reason(table, c, choices, resolved) is None and (c.columns or not readable)
    ]
    return table, found


def table_candidate(table: Node, value: str | None, choices: Choices | None) -> Candidate | None:
    """The table file candidate whose file is `value` (a container path), or None."""
    if choices is None or not value:
        return None
    return next(
        (c for c in choices.files if c.file_kind == file_kind(table) and same_dataset_path(c.path, value)), None
    )


def _labelled_found(node: Node, choices: Choices, resolved: Resolved | None) -> tuple[bool, list[str]]:
    """For a node marked `subcategory`: whether a usable candidate of its label is in the repository (the linked inputs'
    and the catalogue's datasets, and for a file the files of the descriptors), and the reasons the unusable ones give."""
    if file_kind(node) is not None:
        found = [c for c in file_choices(node, choices, resolved)]
        reasons = [file_reason(node, c, choices, resolved) for c in found]
    elif node.type == "flag":
        found = [
            c for c in (*choices.every(), *choices.files)
            if categories.fits_file(node.subcategory, c.subcategory, c.category)
        ]
        reasons = [c.reason for c in found]
    else:
        found = offered_candidates(node, choices)
        reasons = [candidate_reason(c, node) for c in found]
    usable = any(r is None for r in reasons)
    return usable, list(dict.fromkeys(r for r in reasons if r))


def _lacks(node: Node, choices: Choices | None, resolved: Resolved | None = None) -> str | None:
    """What `node` lacks to be given a value from the repository, or None when it can. The repository decides: a node
    the tree marks `subcategory` (a dataset, a file, a descriptor, a flag) can be given a value when a usable
    candidate of that label is in the linked inputs or the catalogue, and not otherwise, with no other condition. A
    scalar starts at WBM's default; a dataset that takes a number and has no label is a constant; a dataset with no
    label (and no `fit: unit`) cannot be chosen from anything, since the category list has no label for what it reads.
    `unreadable` when the model input is needed and could not be read."""
    if node.type in SCALAR_TYPES:
        return None if node.default is not None else _NEEDS_DEFAULT
    marked = is_marked(node)
    if node.type == "dataset" and "number" in node.accepts and (not marked or node.fit == "unit"):
        return None  # a constant is a value of its own (a module that states `fit: unit` is offered the unit's datasets besides)
    by_unit = node.fit == "unit" and file_kind(node) is None and node.type == "dataset"
    if marked and not by_unit and (node.kind in ("field", "module") and (file_kind(node) is not None or node.type in ("dataset", "flag"))):
        if node.type == "dataset" and file_kind(node) is None and "init" not in node.accepts:
            return _NEEDS_RASTER
        if choices is None:
            return "unreadable"
        usable, _ = _labelled_found(node, choices, resolved)
        if usable:
            return None
        return _NEEDS_FILE_LABEL if file_kind(node) is not None else _NEEDS_DATASET
    if node.kind == "field" and node.type == "column" and node.column_of and resolved is not None:
        if choices is None:
            return "unreadable"
        return None if column_tables(node, choices, resolved)[1] else _NEEDS_COLUMNS
    if node.type == "dataset":
        if "init" not in node.accepts:
            return _NEEDS_RASTER
        if node.fit != "unit":
            return _NEEDS_FIT
        if choices is None:
            return "unreadable"
        return None if usable_candidates(node, choices) else _NEEDS_DATASET
    return _NEEDS_FILE if node.type == "file" else _NEEDS_PART


def _join(names: list[str]) -> str:
    return names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]


def _lacking_phrase(node: Node, lacks: str, choices: Choices | None, resolved: Resolved) -> tuple[str, str]:
    """`(what the repository lacks, why a candidate it has cannot be used)` for a child or module that `_lacks` says
    cannot be given, in plain words from the node's label and subcategory."""
    label = f"{node.label} ({node.path})"
    sub = node.subcategory or ""
    if lacks == _NEEDS_DATASET and not sub and node.category:
        _, why = _labelled_found(node, choices, resolved) if choices else (False, [])
        what = f"'{node.category}' dataset without a subcategory in {node.unit}" if node.unit else f"'{node.category}' dataset without a subcategory"
        return (f"no usable {what}" if why else f"no {what}", " ".join(why))
    if lacks == _NEEDS_FILE_LABEL:
        _, why = _labelled_found(node, choices, resolved) if choices else (False, [])
        kind = {"raster": "raster", "table": "table", "block": "descriptor"}.get(file_kind(node) or "", "file")
        return (f"no usable '{sub}' {kind}", " ".join(why))
    if lacks == _NEEDS_DATASET:
        _, why = _labelled_found(node, choices, resolved) if choices and sub else (False, [])
        if sub:
            return (f"no usable '{sub}' dataset" if why else f"no '{sub}' dataset", " ".join(why))
        return (f"no dataset in {node.unit} for {label}", "")
    if lacks == _NEEDS_COLUMNS:
        unread = [c for c in column_tables(node, choices, resolved, readable=False)[1] if not c.columns] if choices else []
        return (f"no table whose header could be read for {label}", f"{unread[0].name}: {unread[0].columns_note}." if unread else "")
    if lacks == _NEEDS_DEFAULT:
        return (f"{label} has no default value in WBM, so the wizard cannot start it; and the data it leads to has no dataset category here", "")
    # nothing in the repository's categories says where this is read from
    return (f"a category for what {label} reads", "")


def _decide(node: Node, required: tuple[str, ...], resolved: Resolved, choices: Choices | None) -> SwitchOn:
    if node.type in ("dataset", "file", "flag"):  # the module's own key holds the value
        lacks = _lacks(node, choices, resolved)
        if lacks is None:
            if node.type == "flag":
                return SwitchOn(False, "It needs band files beside the network file, which the wizard cannot arrange.")
            return SwitchOn(True)
        required = ()
        lacking = {lacks: [node]}
    else:
        lacking = {}
        for path in required:
            field = resolved.fields.get(path)
            lacks = _lacks(field, choices, resolved) if field is not None else None
            if lacks is not None:
                lacking.setdefault(lacks, []).append(field)
    if "unreadable" in lacking:
        return SwitchOn(False, _UNREADABLE)
    if not lacking:
        return SwitchOn(True)
    missing: list[str] = []
    why: list[str] = []
    unlabelled: list[str] = []
    sentences_extra: list[str] = []
    for lacks, nodes in lacking.items():
        for n in nodes:
            phrase, reason = _lacking_phrase(n, lacks, choices, resolved)
            if lacks in (_NEEDS_FIT, _NEEDS_RASTER, _NEEDS_FILE, _NEEDS_PART):
                unlabelled.append(phrase.removeprefix("a category for what ").removesuffix(" reads"))
            elif lacks == _NEEDS_DEFAULT:
                sentences_extra.append(phrase[0].upper() + phrase[1:] + ".")
            else:
                missing.append(phrase)
            if reason:
                why.append(reason)
    sentences = []
    if missing:
        sentences.append("The repository has " + _join(missing) + " yet.")
    if why:
        sentences.append("What it has cannot be used: " + " ".join(dict.fromkeys(why)))
    if unlabelled:
        sentences.append(
            "It reads " + _join(unlabelled) + ", which the repository's dataset categories have no label for yet, so "
            "no dataset of the repository can be chosen for it."
        )
    return SwitchOn(False, " ".join([*sentences, *sentences_extra]))


def switch_on_decisions(
    resolved: Resolved, values: dict, choices: Choices | None
) -> dict[str, SwitchOn]:
    """For each module the snapshot's init has off and the tree lets the wizard switch (an
    `editable: switch_off` module): whether it can be switched on. It can when everything it
    requires can be given (`module_requirements`): a scalar starts at WBM's default, a dataset
    that accepts a data `.init` is chosen from the datasets of the snapshot's model inputs and of the catalogue's
    other inputs (`offered_candidates`: one in the field's unit must be there, when the tree gives it a unit), one that accepts a number takes WBM's default
    constant. A module the tree gives a `switch_on_form` also requires what that form requires (`switch_on_requirements`). A required file or raster is chosen from the model inputs' files of its label when the tree marks it
    (`subcategory`, ADR 0047) and one can be used, and a required column the tree gives `column_of` from the header of such
    a table, when a table whose header could be read is there. A required list, a column with no `column_of`, a file or raster the tree does not
    mark, a flag that needs files beside the network, and a required value WBM has no default for cannot be given. `choices`
    is None when the model input could not be read, which a module that needs a dataset is
    then refused for. A `required_if` child is not judged: it holds only for a form the wizard
    does not offer."""
    needs = switch_on_requirements(resolved.version)
    found = {
        path: _decide(node, needs.get(path, ()), resolved, choices)
        for path, node in resolved.fields.items()
        if node.kind == "module" and node.editable and module_state(path, values) == "off"
    }
    for path, decision in found.items():
        if resolved.fields[path].no_category and decision.offered:
            found[path] = SwitchOn(
                False, f"{resolved.fields[path].label} reads data the category list has no label for, so it is not offered."
            )
    return found


def offered(decisions: dict[str, SwitchOn]) -> frozenset[str]:
    """The init paths of the modules `decisions` offers."""
    return frozenset(path for path, d in decisions.items() if d.offered)


def covers_part(node: Node, fields: Mapping[str, Node]) -> bool:
    """Whether the dataset field is meant to cover only part of the river network: the tree marks it `covers_part`, or
    a module it is in (the aquifers). `network_not_covered` and the dataset chooser's marks leave such a field alone."""
    return node.covers_part or any(m in fields and fields[m].covers_part for m in node.modules)


def same_grid_peers(node: Node, fields: Mapping[str, Node]) -> list[str]:
    """The init key paths of the dataset fields that must share one grid with this one (the module's `same_grid`
    list, this field included): the chooser compares the cell sizes of their datasets. Empty for any other field."""
    for m in node.modules:
        group = fields[m].same_grid if m in fields else ()
        if node.path in group:
            return list(group)
    return []


def needs_choices(custom_params: Any, resolved: Resolved, values: dict) -> bool:
    """Whether `custom_params` names something of a module the snapshot has off (the module's own
    key, or a field inside it), a dataset field the tree marks `subcategory`, or a column of a table (`column_of`),
    which only the model inputs can say is allowed."""
    for path in custom_params:
        node = resolved.fields.get(path)
        if node is None:
            continue
        modules = (*node.modules, node.path) if node.kind == "module" else node.modules
        if any(module_state(m, values) == "off" for m in modules) or chooses(node, values) or node.column_of:
            return True
    return False


# ---------------------------------------------------------------------------
# The contract's JSON
# ---------------------------------------------------------------------------


def _spatial_json(c: Candidate) -> dict | None:
    """`spatial_coverage` of a candidate: `{north, south, east, west}`, or None when its metadata declares no box."""
    if c.spatial is None:
        return None
    return dict(zip(("north", "south", "east", "west"), c.spatial))


def _candidates_json(node: Node, choices: Choices) -> list[dict] | None:
    """The datasets `node` is offered when its module is switched on (`offered_candidates`: those in its unit, the
    linked inputs' first), in the shape of `_choices_json`'s, or None when there are none. `linked` says
    whether the snapshot links the input, else choosing the dataset adds it to the draft's model inputs."""
    found = offered_candidates(node, choices)
    return [
        {
            "value": c.path, "name": c.name, "code": c.code, "time_series": c.time_series,
            "unit": c.unit, "disabled": candidate_reason(c, node), "repair": c.repair,
            "model_input": {"id": c.input_id, "name": c.input_name, "category": c.input_category},
            "subcategory": c.subcategory,
            "temporal_coverage": {"start": c.coverage[0], "end": c.coverage[1]} if c.coverage else None,
            "spatial_coverage": _spatial_json(c),
            "current": False,
            "linked": c.linked,
        }
        for c in found
    ] or None


def _choices_json(node: Node, values: dict, choices: Choices, resolved: Resolved) -> list[dict] | None:
    """The datasets a field that `chooses` is offered (`field_choices`): the shape of a switch-on candidate
    and, for the wizard to say where a choice comes from, `model_input` (`id`, `name`, `category`),
    `subcategory`, `temporal_coverage` (`{start, end}` as the input declares it, null for a climatology),
    `current` (the field reads it now) and `linked` (the snapshot links its input). A file field's candidates
    (ADR 0047) have the file as `value`, its `kind` (`raster`, `table`) and, for a paired field, `with`:
    `{partner path: the partner's value}` from the same descriptor, which the save needs set with it. None
    when there are none."""
    found = field_choices(node, values, choices, resolved)
    out = []
    for c in found:
        item = {
            "value": c.path, "name": c.name, "code": c.code, "time_series": c.time_series,
            "unit": c.unit, "disabled": candidate_reason(c, node), "repair": c.repair,
            "model_input": {"id": c.input_id, "name": c.input_name, "category": c.input_category},
            "subcategory": c.subcategory,
            "temporal_coverage": {"start": c.coverage[0], "end": c.coverage[1]} if c.coverage else None,
            "spatial_coverage": _spatial_json(c),
            "current": c is current_candidate(found, node, values),
            "linked": c.linked,
        }
        if file_kind(node) is not None:
            item["disabled"] = file_reason(node, c, choices, resolved)
            item["kind"] = c.file_kind
            if c.file_kind == "block":
                # the settings the run reads from the descriptor, shown on the module and not edited
                item["block"] = dict(c.block)
            if c.network is not None:
                net = c.network
                item["network"] = {
                    "resolution": {"value": net.resolution[0], "unit": net.resolution[1]} if net.resolution else None,
                    "cells": net.cells,
                }
            partner = partner_of(node, c, choices, resolved)
            item["with"] = {node.pair: partner.path} if partner is not None and node.pair else None
            if node.groups_set and needs_average(c.groups):
                item["with"] = {**(item["with"] or {}), node.groups_set: "average"}
        out.append(item)
    return out or None


def under_block_choice(node: Node, resolved: Resolved) -> bool:
    """Whether `node` is inside a module whose block comes from a descriptor chosen as the module's value
    (`Reservoirs`): its settings are the descriptor's and are not edited."""
    return any(
        (module := resolved.fields.get(m)) is not None and file_kind(module) == "block" for m in node.modules
    )


def needs_average(groups: Sequence[str]) -> bool:
    """Whether a crop parameter table with these `Group` values can only be read with land collapse `average`: WBM looks
    for `Irrigated_av` and `Rainfed_av` then, for `Irrigated` and `Rainfed` otherwise (wbm.pl `$sfx`)."""
    return any(g in ("Irrigated_av", "Rainfed_av") for g in groups) and not any(
        g in ("Irrigated", "Rainfed") for g in groups
    )


def _requirement(resolved: Resolved, ref: str) -> dict:
    """One condition of a derived module as the frontend can judge it: `{path, kind, label}`. `ref` is the tree's
    text, a key (`...wind_u`, a field or a block that must have a value) or `<module>@enabled` (a module that must
    be on); the key after the last dot names the node, whatever group the text spells before it. `path` is its init
    key path (for a block, the key the paths of its fields start with: a value is set when one of them has one), or
    None when this version's tree has no such node (the frontend then counts the condition as not met)."""
    enabled = ref.endswith("@enabled")
    key = ref.removesuffix("@enabled").rsplit(".", 1)[-1]

    def leaves(node: Node) -> list[str]:
        return [node.path] if node.kind == "field" and node.path else [p for c in node.children for p in leaves(c)]

    def walk(nodes: Sequence[Node]):
        for node in nodes:
            yield node
            yield from walk(node.children)

    kinds = ("module",) if enabled else ("field", "group")
    found = next((n for n in walk(resolved.groups) if n.key == key and n.kind in kinds), None)
    path = None
    if found is not None:
        path = found.path or (leaves(found)[0].rsplit(".", 1)[0] if leaves(found) else None)
    return {"path": path, "kind": "module" if enabled else "field", "label": found.label if found else _label(key)}


def derived_modules(resolved: Resolved) -> list[dict]:
    """The derived modules of the version, as the `derived_modules` of GET .../model-parameters: each
    `{key, name, doc, on_if, suggested_outputs, requires, requires_for_output, warn_unless}`, `on_if` being
    `{output_match}` (a regex) or `{output_suffix}` (a list). They have no switch: an output variable of the draft
    turns them on. `suggested_outputs` are the names the Outputs section offers for it (none for a module whose
    names the tree does not list). `requires` must all hold for any of its outputs, `requires_for_output` maps a
    suffix to what that suffix also needs, and `warn_unless` holds what WBM cancels the process without; each
    condition is `_requirement`."""
    out = []
    for item in resolved.derived:
        item = dict(item)
        item["requires"] = [_requirement(resolved, r) for r in item.pop("_requires", [])]
        item["requires_for_output"] = {
            suffix: [_requirement(resolved, r) for r in ([refs] if isinstance(refs, str) else refs)]
            for suffix, refs in item.pop("_requires_for_output", {}).items()
        }
        item["warn_unless"] = [_requirement(resolved, r) for r in item.pop("_warn_unless", [])]
        out.append(item)
    return out


def render(resolved: Resolved, values: dict, choices: Choices | None = None) -> list[dict]:
    """The resolved nodes as the `groups` of GET .../model-parameters. `choices` are the datasets
    of the snapshot's model input (None when not read): a module the snapshot has off carries
    whether it can be switched on, and a dataset field of one that can carries its candidates. A field
    or module the tree marks `subcategory` whose modules are on carries the datasets of that subcategory
    (`_choices_json`), from the catalogue's model inputs when `choices` was read with them."""

    decisions = switch_on_decisions(resolved, values, choices)
    can_switch = offered(decisions)

    def default_of(node: Node):
        if node.default_from:
            ref = resolved.fields.get(node.default_from)
            if ref is not None:
                text = current_text(ref, values)
                return text if text is not None else default_of(ref)
        return node.default

    def picks(node: Node) -> bool:
        """Whether the field or module is given its dataset from the model input: it takes a
        data `.init`, and it sits in a module the same save switches on."""
        if choices is None or "init" not in node.accepts:
            return False
        off = [m for m in (*node.modules, *([node.path] if node.kind == "module" else [])) if module_state(m, values) == "off"]
        return bool(off) and all(m in can_switch for m in off)

    def forkable(node: Node) -> bool:
        """Whether the draft can edit this node's dataset as its own copy (a fork, ADR 0039): it takes a
        data `.init`, its modules are on or switched on by the same save, and no block above it is a
        file. Whether it holds one now is for the value to say."""
        if node.type != "dataset" or "init" not in node.accepts:
            return False
        modules = (*node.modules, *([node.path] if node.kind == "module" else []))
        return (
            all(module_state(m, values) == "on" or m in can_switch for m in modules)
            and not block_is_file(node.path, values)
        )

    def picks_file(node: Node) -> bool:
        """Whether the field is a file field of a module the same save switches on, which is chosen from the
        files of its label (`_lacks`, ADR 0047)."""
        if choices is None or not node.subcategory or file_kind(node) is None:
            return False
        off = [m for m in (*node.modules, *([node.path] if node.kind == "module" else [])) if module_state(m, values) == "off"]
        return bool(off) and all(m in can_switch for m in off)

    def column_view(node: Node) -> dict | None:
        """For a column field (`column_of`) of a module that is on or that the same save switches on, with no file
        block above it: the tables it is chosen from and their columns (`table_columns`, by the table's value, each
        `{names, note}`, the note saying why a table's columns could not be had), and the table the init reads now
        (`table`, None when it has none: the draft chooses the polygons first). None for any other field."""
        if choices is None or node.kind != "field" or not node.column_of:
            return None
        if not all(module_state(m, values) == "on" or m in can_switch for m in node.modules):
            return None
        if block_is_file(node.path, values):
            return None
        table, tables = column_tables(node, choices, resolved, readable=False)
        if table is None:
            return None
        return {
            "table_columns": {
                c.path: {"names": list(c.columns or ()), "note": c.columns_note or None} for c in tables
            },
            "table": current_text(table, values),
        }

    def module_candidates(node: Node) -> list[dict] | None:
        if choices is None or (node.type != "dataset" and file_kind(node) is None):
            return None
        # a block module that is on keeps its block: it is switched off, not given another descriptor
        if node.kind == "module" and module_state(node.path, values) == "on" and not module_dataset_choice(node, values):
            return None
        if picks(node):
            return _candidates_json(node, choices)
        if picks_file(node):
            return _choices_json(node, values, choices, resolved)
        return _choices_json(node, values, choices, resolved) if chooses(node, values) else None

    def module_block(node: Node) -> dict | None:
        """For a block module that is on (`Reservoirs`): the descriptor it reads now, as `{name, values}` (its
        block's settings), which the module shows and does not edit. None when the module is off, is no block
        module, or its descriptor is not among the model inputs read."""
        if choices is None or node.kind != "module" or file_kind(node) != "block":
            return None
        if module_state(node.path, values) != "on":
            return None
        current = current_candidate(file_choices(node, choices, resolved), node, values)
        if current is None or not current.block:
            return None
        return {"name": current.name, "values": dict(current.block)}

    def one(node: Node) -> dict:
        if node.kind == "group":
            return {
                "kind": "group", "key": node.key, "label": node.label, "doc": node.doc,
                "tier": node.tier, "children": [one(c) for c in node.children],
            }
        if node.kind == "module":
            state = module_state(node.path, values)
            decision = decisions.get(node.path)
            return {
                "kind": "module", "key": node.key, "name": node.label, "doc": node.doc,
                "tier": node.tier, "path": node.path, "state": state,
                "switch_off": node.editable and state == "on",
                "switch_on": decision.offered if decision else False,
                "switch_on_reason": decision.reason if decision else None,
                # the module reads data the category list has no label for: the wizard does not show it while it is off
                "switch_on_hidden": node.no_category and state == "off",
                "unlocks_outputs": list(node.unlocks_outputs),
                "edit_as": "number" if node.type == "dataset" and "number" in node.accepts else None,
                "min": node.min,
                "max": node.max,
                "forkable": forkable(node),
                # a module whose own key is the dataset (`openWaterEvap`) is switched on by choosing one;
                # one that is on and marked `subcategory` (`Impervious`) is offered the datasets of it
                "candidates": module_candidates(node),
                # a block module that is on: the descriptor it reads now and that descriptor's settings
                "block": module_block(node),
                # a module that is itself a dataset and is on: the dataset it reads now (the snapshot's own value,
                # which need not be one of the candidates), as text; a constant is its number
                "current": current_text(node, values) if state == "on" and node.type == "dataset" else None,
                "children": [one(c) for c in node.children],
            }
        options = available_options(node, values)
        candidates = module_candidates(node)
        columns = column_view(node)
        return {
            "kind": "field", "key": node.key, "label": node.label, "doc": node.doc,
            "tier": node.tier, "path": node.path, "type": node.type,
            "editable": not under_block_choice(node, resolved)
            and (candidates is not None
                 or columns is not None
                 or editable_now(resolved, node, values, switchable=can_switch)),
            "column_of": node.column_of,
            "table_columns": columns["table_columns"] if columns else None,
            "column_table": columns["table"] if columns else None,
            "edit_as": node.edit_as,
            "forkable": forkable(node),
            "covers_part": covers_part(node, resolved.fields),
            "same_grid": same_grid_peers(node, resolved.fields),
            "required": node.required and not under_block_choice(node, resolved),
            "candidates": candidates,
            "current": current_text(node, values),
            "default": default_of(node),
            "unit": node.unit,
            "options": [{"value": v, "label": label} for v, label in options] if options else None,
            "min": node.min, "max": node.max, "min_exclusive": node.min_exclusive,
            "calibration": list(node.calibration) if node.calibration else None,
            "calibration_source": node.calibration_source if node.calibration else None,
            "show_if": node.show_if,
        }

    return [one(g) for g in resolved.groups]

