"""The init edits of a run, as the gateway builds them: init key path -> a value, or `UNSET` to remove
the key (the changes file's `unset`, which the toolkit applies before every `set`)."""

from __future__ import annotations

from typing import Mapping, TypeVar, Union


class Unset:
    """The value of a path the changes remove from the init."""

    _instance: "Unset | None" = None

    def __new__(cls) -> "Unset":
        if cls._instance is None:
            cls._instance = super().__new__(cls)
        return cls._instance

    def __repr__(self) -> str:
        return "UNSET"


UNSET = Unset()

ChangeValue = Union[str, int, float, Unset]

V = TypeVar("V")


def split(changes: Mapping[str, V | Unset]) -> tuple[dict[str, V], list[str]]:
    """`(set, unset)`: the entries that write a value, in order, and the paths to remove."""
    sets = {p: v for p, v in changes.items() if not isinstance(v, Unset)}
    return sets, [p for p, v in changes.items() if isinstance(v, Unset)]
