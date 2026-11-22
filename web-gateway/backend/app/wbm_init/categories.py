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
