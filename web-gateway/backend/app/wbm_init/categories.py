"""The category list of a model input (`schemas/model-input-spec/categories/1.0.0.json`): the labels a
dataset's `subcategory` may take, and the tree under them.

The gateway image holds `web-gateway/backend/` only, so it carries a copy of the list,
`app/models/generated/categories.json`, written by `just codegen` (`tests/test_wbm_init_tree.py` fails when it differs from the spec's file, which is the
source). The tree of the parameter tree names a label for a field (`subcategory:`); a label with labels under
it stands for all of them (`matching`).
"""

from __future__ import annotations

import functools
import json
from pathlib import Path

CATEGORIES_FILE = Path(__file__).resolve().parents[1] / "models" / "generated" / "categories.json"


@functools.lru_cache(maxsize=1)
def _children() -> dict[str, tuple[str, ...]]:
    """label -> the labels directly under it, for every label of the list at any depth."""
    doc = json.loads(CATEGORIES_FILE.read_text(encoding="utf-8"))
    out: dict[str, tuple[str, ...]] = {}

    def walk(nodes: list[dict]) -> None:
        for node in nodes:
            subs = node.get("subcategories") or []
            out[node["label"]] = tuple(s["label"] for s in subs)
            walk(subs)

    walk(doc["categories"])
    return out


def tops() -> frozenset[str]:
    """The top-level labels (the categories) of the list."""
    doc = json.loads(CATEGORIES_FILE.read_text(encoding="utf-8"))
    return frozenset(n["label"] for n in doc["categories"])


def tops_in_order() -> tuple[str, ...]:
    """The top-level labels in the order the list reads."""
    doc = json.loads(CATEGORIES_FILE.read_text(encoding="utf-8"))
    return tuple(n["label"] for n in doc["categories"])


@functools.lru_cache(maxsize=1)
def label_order() -> dict[str, int]:
    """label -> its position in the list read top to bottom, depth first (a category, then what is under it)."""
    doc = json.loads(CATEGORIES_FILE.read_text(encoding="utf-8"))
    out: dict[str, int] = {}

    def walk(nodes: list[dict]) -> None:
        for node in nodes:
            out.setdefault(node["label"], len(out))
            walk(node.get("subcategories") or [])

    walk(doc["categories"])
    return out


def distinct_subcategories(datasets: list[dict]) -> list[str]:
    """The distinct non-empty `subcategory` values of a model input's `datasets[]`, in order of first appearance."""
    seen: dict[str, None] = {}
    for entry in datasets:
        sub = entry.get("subcategory")
        if sub:
            seen.setdefault(sub, None)
    return list(seen)


@functools.lru_cache(maxsize=1)
def _roots() -> dict[str, str]:
    """label -> the top-level label above it (itself for a top-level one)."""
    doc = json.loads(CATEGORIES_FILE.read_text(encoding="utf-8"))
    out: dict[str, str] = {}

    def walk(nodes: list[dict], root: str | None) -> None:
        for node in nodes:
            out[node["label"]] = root or node["label"]
            walk(node.get("subcategories") or [], root or node["label"])

    walk(doc["categories"], None)
    return out


def top_of(label: str) -> str:
    """The category a label belongs to: the top-level label above it, the label itself when it is one. Empty for a
    label the list does not have."""
    return _roots().get(label, "")


def fits(field_sub: str | None, field_cat: str | None, sub: str, cat: str) -> bool:
    """Whether a dataset (its `subcategory` `sub`, empty when it has none, and its `category` `cat`) is of the kind a
    field is marked with: `field_sub` (a label of the list) or `field_cat` (a category, for a field the list has no
    label for). UNH's scheme requires the category and leaves the subcategory optional, so a dataset fits when its
    subcategory is the field's label or under it, or when it has no subcategory and its category is the field's. A
    dataset with another subcategory never fits. A field with no mark is fit by nothing."""
    if field_sub:
        if sub:
            return sub in matching(field_sub)
        return bool(cat) and cat == top_of(field_sub)
    if field_cat:
        return not sub and cat == field_cat
    return False


def fits_file(field_sub: str | None, sub: str, cat: str) -> bool:
    """Whether a descriptor's files are offered a file field marked `field_sub`: its subcategory is the field's label
    or under it, or it has none and its category is (a mask, `Masks`). Narrower than `fits` for a descriptor with no
    subcategory: a field marked with a label under its category does not read it (the crop tables)."""
    return bool(field_sub) and (sub or cat) in matching(field_sub)


def labels() -> frozenset[str]:
    """Every label of the list, top level and below."""
    return frozenset(_children())


def matching(label: str) -> frozenset[str]:
    """`label` and every label under it: the subcategories of a dataset that a field marked with `label`
    is offered. Empty for a label the list does not have."""
    children = _children()
    if label not in children:
        return frozenset()
    found: set[str] = set()
    stack = [label]
    while stack:
        current = stack.pop()
        if current not in found:
            found.add(current)
            stack.extend(children[current])
    return frozenset(found)
