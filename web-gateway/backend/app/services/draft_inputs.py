"""A draft's list of model inputs (ADR 0046 section 2): what a save does to it.

A draft stores `model_input_ids`, its own list of model inputs in order, or none for its base
snapshot's `uses.modelInputs`. The client does not maintain the list; the server does, on every
save, from the parameters being saved. Everything here is pure (ids, dicts and the tree in, ids and
dicts out) except `read_conflicts`, so each rule is tested directly.

* **Add.** A dataset chosen from an input the list lacks adds that input, at the end (`reads`,
  `reconcile`).
* **Remove.** An input the draft added, that no choice reads any more, is dropped. A base input is
  never dropped implicitly.
* **Replace.** The client may send a list that swaps a base input for another input of the SAME
  category (`plan`). The swap stands in the base input's place. Every marked field whose value reads a
  dataset of the old input is repointed, here on the server and in the same save (`repoint`), to the
  dataset of the input now in that slot that has the same subcategory (and a unit that agrees) when
  exactly one does; a field with no single match keeps its value, which is then a path the list's
  inputs do not hold, and the submit checks report it. The updated `custom_params` and forks are
  what the save stores and returns, so the client never has to compute a repoint.
* **Refuse.** A repeat, an id the catalogue does not hold, a base input removed without a replacement, a
  replacement of another category, and two inputs that hold one path with different bytes
  (`read_conflicts`: their `SHA256SUMS` disagree, as the toolkit's view refuses).

An input the draft *replaced* a base input with is kept whether or not a choice reads it: it is
the base input's slot, not a choice. It is told from an input a choice added by the base list
alone: a base input absent from the list, and a non-base input of its category present in it
(`standing_replacements`), so no extra state is stored.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Mapping, Sequence

from app.models.job import DatasetFork
from app.wbm_init import choices as choices_mod
from app.wbm_init import model_input, tree

#: The field a problem with the list itself is reported at.
LIST_FIELD = "model_input_ids"


class ListError(Exception):
    """A list or a choice that cannot be saved. `field` is the key the 422 names the problem at: a
    parameter path for a choice, `model_input_ids` for the list as sent."""

    def __init__(self, field: str, message: str):
        super().__init__(message)
        self.field = field
        self.message = message


@dataclass(frozen=True)
class Catalogue:
    """The published model inputs, `(id, metadata.json)` each (`model_parameters.read_catalogue`)."""

    documents: Mapping[str, dict]

    @classmethod
    def of(cls, entries: Sequence[tuple[str, dict]]) -> "Catalogue":
        return cls({i: d for i, d in entries})

    def category(self, model_input_id: str) -> str:
        return str(self.documents.get(model_input_id, {}).get("category") or "")

    def name(self, model_input_id: str) -> str:
        about = self.documents.get(model_input_id, {}).get("about")
        name = about.get("name") if isinstance(about, dict) else None
        return str(name or model_input_id[:8])

    def datasets(self, model_input_id: str) -> list[dict]:
        found = self.documents.get(model_input_id, {}).get("datasets")
        return [d for d in found if isinstance(d, dict)] if isinstance(found, list) else []


def container_path_of(model_input_id: str, entry: dict) -> str | None:
    """The path a run init writes for a `datasets[]` entry's init, or None when it has none."""
    relative = entry.get("init")
    if not isinstance(relative, str) or not relative:
        return None
    return model_input.container_path(model_input.Location("model-inputs", model_input_id, relative))


# ---------------------------------------------------------------------------
# The list as sent
# ---------------------------------------------------------------------------


def check_shape(ids: Sequence[str], catalogue: Catalogue) -> None:
    """Refuse a list with a repeat, an empty one, or an id the catalogue does not hold. A list that is
    empty would run nothing: to go back to the snapshot's own the client sends `null`."""
    if not ids:
        raise ListError(LIST_FIELD, "The list of model inputs cannot be empty: leave it out to use the snapshot's own.")
    seen: set[str] = set()
    for model_input_id in ids:
        if model_input_id in seen:
            raise ListError(LIST_FIELD, f"A model input can be in the list only once ({model_input_id[:8]} is there twice).")
        seen.add(model_input_id)
    unknown = [i for i in ids if i not in catalogue.documents]
    if unknown:
        raise ListError(
            LIST_FIELD, f"These are not published model inputs: {', '.join(i[:8] for i in unknown)}."
        )


def standing_replacements(base: Sequence[str], listed: Sequence[str], catalogue: Catalogue) -> dict[str, str]:
    """`{base input absent from `listed`: the non-base input of its category that stands in its place}`,
    each stand-in used once, in the order of both lists. A base input with none is not in the result."""
    standing: dict[str, str] = {}
    used: set[str] = set()
    for old in base:
        if old in listed:
            continue
        category = catalogue.category(old)
        for new in listed:
            if new not in base and new not in used and catalogue.category(new) == category:
                standing[old] = new
                used.add(new)
                break
    return standing


@dataclass(frozen=True)
class Plan:
    """What the list as sent asks for: `listed` (the list, checked), and `swaps`: `(old, new)` for each
    slot whose input changes from what the draft had to what it is now, the fields that read `old` being
    repointed to `new` (a slot reverted to its base input is a swap too)."""

    listed: tuple[str, ...]
    swaps: tuple[tuple[str, str], ...] = ()


def swaps_between(
    base: Sequence[str], previous: Sequence[str], now: Sequence[str], catalogue: Catalogue
) -> tuple[tuple[str, str], ...]:
    """`(was, now)` for each base input's slot whose occupant differs between the `previous` list and `now`: what a
    save repoints the fields of from `was` to `now`."""
    before = standing_replacements(base, previous, catalogue)
    after = standing_replacements(base, now, catalogue)
    return tuple(
        (before.get(old, old), after.get(old, old))
        for old in base
        if before.get(old, old) != after.get(old, old)
    )


def plan(
    base: Sequence[str], previous: Sequence[str], sent: Sequence[str], catalogue: Catalogue
) -> Plan:
    """Check the list the client sent against the snapshot's `base` list and what the draft had
    (`previous`, its effective list), and say what swapped. Raises `ListError` for a shape the list may
    not have (`check_shape`), or a base input that is absent with no input of its category to take its place."""
    check_shape(sent, catalogue)
    stands = standing_replacements(base, sent, catalogue)
    for old in base:
        if old not in sent and old not in stands:
            category = catalogue.category(old) or "its category"
            raise ListError(
                LIST_FIELD,
                f"{catalogue.name(old)} is one of the snapshot's model inputs, and it can only be removed by "
                f"replacing it with another model input of its category ({category}).",
            )
    return Plan(tuple(sent), swaps_between(base, previous, sent, catalogue))


# ---------------------------------------------------------------------------
# What the choices read
# ---------------------------------------------------------------------------


def reads(
    custom_params: Mapping[str, str],
    forks: Sequence[DatasetFork],
    candidates: Sequence[choices_mod.Candidate],
    listed: Sequence[str],
) -> dict[str, str]:
    """`{model input id: the first field that reads a dataset of it}` for the datasets the saved
    `custom_params` (and the forks' originals) name. A value that is not one of the candidates (a constant, a
    path of no catalogued input) reads none; a path two inputs hold is read from the one already in `listed`,
    else the first that holds it."""
    found: dict[str, str] = {}
    values = [(path, value) for path, value in custom_params.items()]
    values += [(f.path, f.original) for f in forks]
    for path, value in values:
        owners = [c.input_id for c in candidates if c.input_id and choices_mod.same_dataset_path(c.path, value)]
        if not owners:
            continue
        owner = next((o for o in owners if o in listed), owners[0])
        found.setdefault(owner, path)
    return found


def reconcile(
    base: Sequence[str], listed: Sequence[str], read: Mapping[str, str], catalogue: Catalogue
) -> tuple[str, ...]:
    """The list after a save: `listed` with the inputs the choices read added at its end, and each input the
    draft added that nothing reads, and that is not standing in a base input's place, dropped. The base
    inputs are never dropped."""
    grown = list(listed) + [i for i in read if i not in listed]
    stands = standing_replacements(base, grown, catalogue)
    keep = set(base) | set(stands.values()) | set(read)
    return tuple(i for i in grown if i in keep)


def stored_form(base: Sequence[str], final: Sequence[str]) -> list[str] | None:
    """What a draft stores: `None` when the list is its snapshot's own, in its order."""
    return None if tuple(final) == tuple(base) else list(final)


# ---------------------------------------------------------------------------
# Replacing an input
# ---------------------------------------------------------------------------


@dataclass
class Repointed:
    custom_params: dict[str, str]
    forks: list[DatasetFork]
    #: The fields that read a dataset of the old input and have no single match in the new one.
    unmatched: list[str] = field(default_factory=list)


def _entry_for(model_input_id: str, value: str, catalogue: Catalogue) -> dict | None:
    for entry in catalogue.datasets(model_input_id):
        path = container_path_of(model_input_id, entry)
        if path is not None and choices_mod.same_dataset_path(path, value):
            return entry
    return None


def repoint(
    swaps: Sequence[tuple[str, str]],
    custom_params: Mapping[str, str],
    forks: Sequence[DatasetFork],
    resolved: tree.Resolved,
    values: dict,
    catalogue: Catalogue,
) -> Repointed:
    """`custom_params` and `forks` with every marked field that reads a dataset of a swapped-out input
    pointed at the dataset of the same subcategory in the input that replaced it, when exactly one
    dataset of it has that subcategory and a unit that agrees with the old one's. What a field reads is
    its value in `custom_params`, else the snapshot's init (`values`). A fork of the field follows its
    original and keeps the values it sets. A field with no single match is left as it is and listed in
    `unmatched`."""
    custom = dict(custom_params)
    moved = list(forks)
    unmatched: list[str] = []
    for node in resolved.fields.values():
        if not tree.chooses(node, values):
            continue
        value = custom[node.path] if node.path in custom else tree.current_text(node, values)
        if not value:
            continue
        for old, new in swaps:
            entry = _entry_for(old, value, catalogue)
            if entry is None:
                continue
            label = entry.get("subcategory")
            # a dataset with no subcategory is of its category (the category list leaves the subcategory optional)
            kind = (label, "" if label else entry.get("category") or "")
            matches = [
                e
                for e in catalogue.datasets(new)
                if any(kind) and (e.get("subcategory"), "" if e.get("subcategory") else e.get("category") or "") == kind
                and choices_mod.units_agree(entry.get("unit"), e.get("unit"))
            ]
            target = container_path_of(new, matches[0]) if len(matches) == 1 else None
            if target is None:
                unmatched.append(node.path)
                break
            custom[node.path] = target
            moved = [f.model_copy(update={"original": target}) if f.path == node.path and f.original == value else f for f in moved]
            break
    return Repointed(custom, moved, unmatched)


# ---------------------------------------------------------------------------
# Two inputs that hold one path
# ---------------------------------------------------------------------------


async def read_conflicts(listed: Sequence[str]) -> list[model_input.Conflict]:
    """The paths two inputs of the list hold with different bytes. Raises `model_input.Unavailable` when a manifest
    cannot be read: a list that cannot be checked is not saved, since the run would refuse it."""
    return await model_input.conflicts(listed)


def conflict_message(found: model_input.Conflict, catalogue: Catalogue) -> str:
    return (
        f"{catalogue.name(found.first)} and {catalogue.name(found.second)} both hold {found.path} with "
        "different contents, which a run cannot use. Choose datasets of one of them."
    )
