"""A block module that is on (`Reservoirs`) shows the settings of the descriptor it reads now, which the run uses
as they are: the module carries them as `block`, and nothing else is offered for it."""

from __future__ import annotations

import dataclasses

from app.wbm_init import tree
from app.wbm_init.choices import Candidate, Choices

from test_wbm_cross_rules import snapshot_of

BLOCK = (("File", "/wbm/data/dams/dams.csv"), ("SkipLines", "1"), ("ID", "GRAND_ID"), ("Lon", "Lon"))


def descriptor(path: str, block=BLOCK) -> Candidate:
    return Candidate(
        path, "dams", "Global dams", "", "", subcategory="Reservoirs", category="Hydroinfrastructure",
        file_kind="block", block=block, input_id="hydro", input_name="Hydroinfrastructure",
    )


def served_module(values: dict, choices: Choices | None, path: str = "Reservoirs") -> dict:
    found = {}

    def walk(items):
        for n in items:
            if n.get("path"):
                found[n["path"]] = n
            walk(n.get("children", []))

    _, _, loaded = snapshot_of("wyoming")
    walk(tree.render(loaded.resolved, values, choices))
    return found[path]


def wyoming():
    _, _, loaded = snapshot_of("wyoming")
    return dict(loaded.values)


def test_reservoirs_that_is_on_carries_the_settings_of_the_descriptor_it_reads():
    values = wyoming()
    module = served_module(values, Choices(files=(descriptor(values["Reservoirs"]),)))
    assert module["state"] == "on" and module["candidates"] is None
    assert module["block"] == {"name": "Global dams", "values": dict(BLOCK)}


def test_no_block_when_the_descriptor_is_not_among_the_files_read_or_holds_nothing():
    values = wyoming()
    assert served_module(values, Choices(files=(descriptor("/wbm/data_init/dams/other.init"),)))["block"] is None
    assert served_module(values, Choices(files=(descriptor(values["Reservoirs"], block=()),)))["block"] is None
    assert served_module(values, None)["block"] is None


def test_no_block_for_a_module_that_is_off_or_is_no_block_module():
    values = {k: v for k, v in wyoming().items() if k != "Reservoirs"}
    choices = Choices(files=(descriptor("/wbm/data_init/dams/x.init"),))
    assert served_module(values, choices)["block"] is None
    assert served_module(wyoming(), choices, "Irrigation")["block"] is None
