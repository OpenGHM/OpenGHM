"""Bounds that follow from a parameter's physical meaning (docs/architecture/model-parameters.md,
"Physical bounds"). They live in param_tree.yaml as `min` or `range`; the backend check and the
frontend input read them from the resolved tree, so this file tests the tree and the backend check."""

from __future__ import annotations

import pytest

from app.wbm_init import tree, validate

VERSIONS = ["22.1.1", "23.9.0", "26.10.0"]

#: path -> (low, high); None is no bound on that side.
BOUNDS = {
    "Routing.velocity": (0, None),
    "rootingDepth": (0, 100000),
    "Irrigation.IrrSearchDist": (0, None),
    "Irrigation.ricePaddyDepth": (0, None),
    "Reservoirs.search_dist": (0, None),
    "DIN.WWTP.search_dist": (0, None),
    "wbmParam.endorheicBuffer": (0, None),
    "wbmParam.groundWatBETA": (0, None),
    "DIN.luSub": (0, 1),
    "DIN.luAgr": (0, 1),
    "Impervious": (0, 1),
}


@pytest.mark.parametrize("version", VERSIONS)
@pytest.mark.parametrize("path", BOUNDS)
def test_the_tree_carries_the_bound(version, path):
    node = tree.resolve(version).fields[path]
    assert (node.min, node.max) == BOUNDS[path]


def _node(path):
    return tree.resolve("26.10.0").fields[path]


@pytest.mark.parametrize("path", BOUNDS)
def test_a_value_beyond_the_bound_is_refused_and_the_edge_is_accepted(path):
    node = _node(path)
    low, high = BOUNDS[path]
    assert validate._check_number(node, str(low)) is None
    assert validate._check_number(node, str(low + 1 if high is None else high)) is None
    assert validate._check_number(node, "-0.1") is not None
    if high is not None:
        assert validate._check_number(node, str(high * 1.5)) is not None
        assert validate._check_number(node, str(high * 1.0001)) is not None


def test_a_save_with_a_negative_value_gets_one_message_at_the_key():
    from tests.test_wbm_init_validate import M, WYOMING, check

    out = check({"wbmParam.endorheicBuffer": "-50", "wbmParam.groundWatBETA": "-0.5"}, M, WYOMING)
    assert out["wbmParam.endorheicBuffer"] == "Must be at least 0."
    assert out["wbmParam.groundWatBETA"] == "Must be at least 0."
    assert check({"wbmParam.endorheicBuffer": "0"}, M, WYOMING).get("wbmParam.endorheicBuffer") is None


def test_a_module_that_takes_a_constant_serves_its_bounds():
    """The input box of `Impervious` (a module that is itself a dataset) reads its bounds from the served module."""
    def modules(nodes):
        for n in nodes:
            if n.get("kind") == "module":
                yield n
            yield from modules(n.get("children") or [])

    served = {m["path"]: m for m in modules(tree.render(tree.resolve("26.10.0"), {}))}
    assert (served["Impervious"]["min"], served["Impervious"]["max"]) == (0, 1)
