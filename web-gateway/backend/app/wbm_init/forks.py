"""A draft's dataset forks: a data `.init` edited as the run's own copy (ADR 0039).

A draft keeps, per fork, the field that reads the dataset, the original and the values to set
(`app.models.job.DatasetFork`); never the descriptor's text. A submit turns each into a `forks`
entry of the changes file (`{"from", "to", "set"}`) and points the field's key at the copy, which the
run's toolkit then makes in the run's own `wbm_init/`. This module is the gateway's side of it, all pure
except `check_originals`:

* `copy_path`      the copy's name, `<original basename>__<8 hex>.init` under `/wbm/wbm_init/datasets/`,
                   a hash of the original's path and the values set, so the same edit has the same name
                   and another value another (the spool cache hashes every `.init` a run init names, so a
                   file is never edited under an old name);
* `validate`       what a save and a submit refuse, one message per field path;
* `plan`           the `forks` list of the changes file and the init keys that point at the copies;
* `check_originals` that each original is in the model input and is a descriptor.

Only `Var_Scale`, `Var_Offset` and `Units` are editable: `Code_Name` and ASCII are fixed by the toolkit
on every fork, and the dates, `File_Path` and the rest are not the draft's to change. WBM 26.10.0 stops at a
data init that lacks the keys `Var_Scale` and `Var_Offset` (an empty value is accepted): the gateway offers
only originals that have them (`model_parameters._unreadable_by`, rule `data_init_scale_offset_keys`), and the
copy the toolkit makes of one must keep them.
"""

from __future__ import annotations

import hashlib
import json
import math
import posixpath
import re
from typing import Mapping, Sequence

from app.models.job import DatasetFork
from app.wbm_init import model_input, tree
from app.wbm_init.validate import MAX_LENGTH, _CONTROL_RE, _NUMBER_RE

#: The descriptor keys a draft may set on a copy.
EDITABLE_KEYS = ("Var_Scale", "Var_Offset", "Units")
_NUMBER_KEYS = ("Var_Scale", "Var_Offset")

#: Where a copy is written, a gateway convention that WBM does not read.
COPY_FOLDER = "/wbm/wbm_init/datasets/"
#: The roots a descriptor is read from: the model input, as `/wbm/data/` and as `/wbm/data_init/`.
_ORIGIN_ROOTS = ("/wbm/data/", "/wbm/data_init/")
#: A copy's file name, which the toolkit also requires of `to`.
_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*\.init\Z")

SetValue = str | float


def typed_set(values: Mapping[str, str]) -> dict[str, SetValue]:
    """The values of a fork as the changes file carries them: `Var_Scale` and `Var_Offset` as numbers
    (the toolkit writes 1.1 or 1e-05), `Units` as text. `1.10` and `1.1` are the same number, so the
    same edit. Assumes the values passed `validate`."""
    return {
        key: float(value) if key in _NUMBER_KEYS else value
        for key, value in sorted(values.items())
    }


def copy_path(original: str, values: Mapping[str, str]) -> str:
    """The container path of the copy of `original` that sets `values`."""
    digest = hashlib.sha256(
        json.dumps({"original": original, "set": typed_set(values)}, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()[:8]
    stem = posixpath.basename(original).removesuffix(".init")
    return f"{COPY_FOLDER}{stem}__{digest}.init"


def _value_problem(key: str, value: object) -> str | None:
    if key not in EDITABLE_KEYS:
        return f"{key} cannot be edited here: a copy of a dataset sets only {', '.join(EDITABLE_KEYS)}."
    if not isinstance(value, str) or value.strip() == "":
        return f"{key} needs a value: leave it out to keep the original's."
    if not value.isascii():
        return f"{key}: use ASCII characters only, WBM cannot read anything else."
    if len(value) > MAX_LENGTH:
        return f"{key} is too long (at most {MAX_LENGTH} characters)."
    if key == "Units":
        return "Units must be a single line of text." if _CONTROL_RE.search(value) else None
    if not _NUMBER_RE.match(value):
        return f"{key} must be a number like 1.1 or 2e-3."
    number = float(value)
    if not math.isfinite(number):
        return f"{key} is too large."
    if key == "Var_Scale" and number == 0:
        return "WBM reads a Var_Scale of 0 as 1, so it cannot be used: use a small number."
    return None


def _effective(
    fork: DatasetFork, node: tree.Node, custom_params: Mapping[str, str], values: dict
) -> str | None:
    """The dataset the field reads in the draft without the fork: the draft's own choice, else the init's."""
    if fork.path in custom_params:
        return custom_params[fork.path]
    return tree.current_text(node, values)


def validate(
    forks: Sequence[DatasetFork],
    custom_params: Mapping[str, str],
    resolved: tree.Resolved,
    values: dict,
) -> dict[str, str]:
    """`{field path: message}` for every fork the draft cannot carry; empty when all are fine. A fork
    is for a field (or a module that is itself a dataset) that takes a data `.init`, whose modules are
    on in this draft, and that reads `original` directly: its value in the init, or the dataset the
    draft chooses for a module it switches on. A field that holds a constant number has no dataset to
    copy. `custom_params` is the draft's, as saved (what equals the snapshot's already dropped).
    Whether the original is in the model input is `check_originals`."""
    off_in_save = frozenset(
        p
        for p, v in custom_params.items()
        if v == "" and (n := resolved.fields.get(p)) is not None and n.kind == "module"
    )
    errors: dict[str, str] = {}
    seen: set[str] = set()
    for fork in forks:
        message = _check(fork, resolved, values, custom_params, off_in_save, fork.path in seen)
        seen.add(fork.path)
        if message:
            errors.setdefault(fork.path, message)
    return errors


def _check(
    fork: DatasetFork,
    resolved: tree.Resolved,
    values: dict,
    custom_params: Mapping[str, str],
    off_in_save: frozenset[str],
    repeated: bool,
) -> str | None:
    node = resolved.fields.get(fork.path)
    if node is None:
        return "This is not a field of this snapshot's model parameters."
    if repeated:
        return "A field has at most one copy of its dataset."
    if node.type != "dataset" or "init" not in node.accepts:
        return "This field does not read a data .init, so it has no dataset to copy."
    modules = (*node.modules, *([node.path] if node.kind == "module" else []))
    for module in modules:
        if module in off_in_save:
            return "Its module is being switched off."
        if tree.module_state(module, values) == "off" and fork.path not in custom_params:
            return "Its module is off in this snapshot: choose the dataset to switch it on first."
    if tree.block_is_file(node.path, values):
        return "The block that holds it is set from a file in the snapshot, which cannot be edited."
    effective = (_effective(fork, node, custom_params, values) or "").strip()
    if effective == "":
        return "This field has no dataset to copy."
    if _NUMBER_RE.match(effective):
        return "This field holds a constant number, so there is no dataset to copy."
    if not effective.startswith(_ORIGIN_ROOTS) or not effective.endswith(".init"):
        return "This field does not name a data .init that the run reads directly, so it cannot be copied."
    if fork.original != effective:
        return f"The original must be the dataset this field reads: {effective}."
    if posixpath.normpath(fork.original) != fork.original or not _NAME_RE.match(posixpath.basename(fork.original)):
        return "The original's file name is not one a copy can be made from."
    for key, value in fork.set.items():
        problem = _value_problem(key, value)
        if problem:
            return problem
    return None


def plan(
    forks: Sequence[DatasetFork] | None, resolved: tree.Resolved, values: dict
) -> tuple[list[dict], dict[str, str]]:
    """`(forks, repoint)` for a validated draft: the `forks` list of the changes file, one entry per
    distinct copy (two fields of one original and one edit share a copy), and the init key of each
    field (the alias the init uses, as `typed_changes` writes it) -> the copy's path. A fork does not
    repoint the run init by itself (ADR 0039): the key goes into the changes file's `set`."""
    entries: dict[str, dict] = {}
    repoint: dict[str, str] = {}
    for fork in forks or ():
        node = resolved.fields[fork.path]
        target = copy_path(fork.original, fork.set)
        entries.setdefault(target, {"from": fork.original, "to": target, "set": typed_set(fork.set)})
        repoint[tree.write_path(node, values) if node.kind == "field" else fork.path] = target
    return list(entries.values()), repoint


async def check_originals(
    source: model_input.Source, forks: Sequence[DatasetFork]
) -> dict[str, str]:
    """`{field path: message}` for each fork whose original is not a descriptor of the model input: not
    there, not an init, or with no `Code_Name`, which the toolkit also refuses. A model input that cannot
    be read refuses nothing: the toolkit checks again when the run stages the copy."""
    errors: dict[str, str] = {}
    for fork in forks:
        try:
            init = await model_input.read_container_init(source, fork.original)
        except model_input.NotFound:
            errors.setdefault(fork.path, f"{fork.original} is not in the snapshot's model inputs.")
        except model_input.BadInit as exc:
            errors.setdefault(fork.path, f"{fork.original} cannot be read as a dataset ({exc}).")
        except model_input.Unavailable:
            return errors
        else:
            if not init.get("Code_Name"):
                errors.setdefault(fork.path, f"{fork.original} has no Code_Name, so it is not a dataset.")
    return errors


def _same_number(given: str, original: str, default: float) -> bool:
    """Whether the typed number is the one the original already holds; an absent or empty value in the
    original is WBM's default (`Var_Scale` 1, `Var_Offset` 0), and a `Var_Scale` of 0 reads as 1."""
    kept = float(original) if original.strip() and _NUMBER_RE.match(original.strip()) else default
    return float(given) == kept


def _changes_nothing(fork: DatasetFork, init: model_input.InitFile) -> bool:
    """Whether the copy would equal the original: every value set is the original's own (numbers
    compared as numbers, `Units` after trimming) and the original needs no repair (its `Code_Name` is
    its name and it is ASCII, the one reason a fork with an empty `set` is wanted, ADR 0039)."""
    if init.get("Code_Name") != init.name or not init.is_ascii:
        return False
    for key, value in fork.set.items():
        if key == "Units":
            same = value.strip() == init.get("Units").strip()
        elif key == "Var_Scale":
            same = _same_number(value, init.get(key), 1.0)
        elif key == "Var_Offset":
            same = _same_number(value, init.get(key), 0.0)
        else:
            return False  # not a key validate lets through
        if not same:
            return False
    return True


async def drop_no_ops(source: model_input.Source, forks: Sequence[DatasetFork]) -> list[DatasetFork]:
    """The forks that change something: one whose copy would equal its original (the same values, or
    no values and nothing to repair) is a pointless file and a new run variant, so it is dropped, as
    if the field had no fork. An original that cannot be read keeps its fork: the toolkit checks it
    when the run stages the copy. Assumes `validate` and `check_originals` passed."""
    kept: list[DatasetFork] = []
    for fork in forks:
        try:
            init = await model_input.read_container_init(source, fork.original)
        except model_input.ModelInputError:
            kept.append(fork)
            continue
        if not _changes_nothing(fork, init):
            kept.append(fork)
    return kept
