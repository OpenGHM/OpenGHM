"""Checking a draft's `custom_params` against the resolved parameter tree.

`custom_params` maps an init key path to a value written as text. `validate` answers one
message per path it refuses, in words for the person who typed it; an empty answer is a
draft the changes file can carry. `drop_unchanged` removes what equals the snapshot's own
value, and `typed_changes` is what a submit merges into the changes file (ADR 0038): numbers
as numbers, a module switched off as `''`, everything else as text; a field given `''` is removed from
the init (`UNSET`, the changes file's `unset`).

A module the snapshot has off is switched on by the same save that sets what it requires: its
fields (a block module, `Glaciers`) or its own key (a module that is itself a dataset,
`openWaterEvap`), the datasets chosen from the draft's model input (`choices`).

All three are pure: they take the tree (`tree.resolve(version)`), the snapshot's init values
(`reader.read`) and, to switch a module on, the datasets of the model input; they touch nothing else.
"""

from __future__ import annotations

import math
import re
from datetime import date
from typing import Mapping, Sequence

from app.models.job import DatasetFork
from app.wbm_init import output_vars_list, tree
from app.wbm_init import reader
from app.wbm_init.changes import UNSET, ChangeValue, Unset
from app.wbm_init.choices import Choices, same_dataset_path, unit_fits, unit_matches

#: The longest value a custom parameter may carry, in characters: a path or a title fits.
MAX_LENGTH = 256
#: The longest a list value (the monthly output names) may be: a few hundred names fit.
MAX_LIST_LENGTH = 8192

#: The monthly-only output list of WBM 26.10.0. WBM appends it to `Output_vars` before it reads either, so a name
#: in both is the draft's mistake: the draft's own variable list is the daily names, this is the monthly ones.
OUTPUT_VARS_MONTHLY = "Output_vars_m"

# WBM's own number form (`isNumber`): a digit before the point, so `.5` is not a number to it.
_NUMBER_RE = re.compile(r"^[-+]?[0-9]+(\.[0-9]*)?([eE][-+]?[0-9]+)?\Z")
_INT_RE = re.compile(r"^[-+]?[0-9]+\Z")
_DATE_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}\Z")
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f]")

REFUSED_MESSAGES = {
    "version": "WBM {version} does not read this parameter.",
    "draft_field": "This setting has its own field in the draft.",
    "inert": "WBM does not use this parameter, so it cannot be changed.",
    "locked": "The gateway sets this value, so it cannot be changed.",
}


def _fmt(x: float) -> str:
    return f"{x:g}"


def _same(node: tree.Node, value: str, current: str | None) -> bool:
    """Whether `value` is what the init already has: the same text, or for a number the same number."""
    if current is None:
        return False
    if value == current:
        return True
    if (node.type in ("number", "int", "bool01") or node.edit_as == "number") and _NUMBER_RE.match(value) and _NUMBER_RE.match(current):
        return float(value) == float(current)
    return False


def _removes(node: tree.Node) -> bool:
    """Whether `''` for `node` asks to remove its key from the init: any field, unless `''` is one of its own
    options (`landCollapse`), and not a module, for which `''` switches it off."""
    return node.kind == "field" and not any(v == "" for v, _ in node.options or ())


def drop_unchanged(
    custom_params: Mapping[str, str], resolved: tree.Resolved, values: dict
) -> dict[str, str]:
    """`custom_params` without the entries that equal the snapshot's value, so a draft keeps only real changes.
    A field given `''` (remove the key) equals an init that has no value there."""
    kept = {}
    for path, value in custom_params.items():
        node = resolved.fields.get(path)
        current = tree.current_text(node, values) if node else None
        if node and value == "" and _removes(node) and current is None:
            continue
        if not (node and isinstance(value, str) and _same(node, value, current)):
            kept[path] = value
    return kept


def validate(
    custom_params: Mapping[str, str],
    resolved: tree.Resolved,
    values: dict,
    variables: Sequence[str] = (),
    choices: Choices | None = None,
    forks: Sequence[DatasetFork] | None = None,
) -> dict[str, str]:
    """`{path: message}` for every entry the tree refuses; empty when all are fine.
    `variables` is the draft's output variable list: a module cannot be switched off while
    it holds an output the module unlocks. `choices` are the datasets of the draft's model
    input, which a module the snapshot has off is switched on with (None when they could not
    be read: nothing is then accepted for such a module). A module switched on is also refused
    when it does not set everything it requires; that message is at the module's path. A dataset
    chosen that only a copy can use (`Candidate.repair`) is refused unless `forks` has the copy of it
    at that path (the forks themselves are checked by `app.wbm_init.forks.validate`)."""
    copies = {f.path: f.original for f in forks or ()}
    off_in_save = frozenset(
        p
        for p, v in custom_params.items()
        if v == "" and (n := resolved.fields.get(p)) is not None and n.kind == "module"
    )
    decisions = tree.switch_on_decisions(resolved, values, choices)
    errors: dict[str, str] = {}
    monthly = monthly_names(custom_params, values) if OUTPUT_VARS_MONTHLY in resolved.fields else ()
    written = (*variables, *monthly)
    for path, value in custom_params.items():
        message = _check(path, value, resolved, values, off_in_save, decisions, choices, copies, custom_params)
        if message is None and path in off_in_save:
            message = _outputs_need(resolved.fields[path], written)
        if message is None and path == OUTPUT_VARS_MONTHLY and value != "":
            both = [n for n in dict.fromkeys(value.split()) if n in variables]
            if both:
                message = (
                    "These are also in the output variables, which write them daily: "
                    + ", ".join(both)
                    + ". A variable is daily or monthly only, not both."
                )
        if message:
            errors[path] = message
    for path, message in _unmet(custom_params, resolved, decisions).items():
        errors.setdefault(path, message)
    for path, message in _unpaired(custom_params, resolved, values, choices).items():
        errors.setdefault(path, message)
    for path, message in _same_column(custom_params, resolved, values).items():
        errors.setdefault(path, message)
    return errors


#: The two columns of the polygon table that WBM reads by name. `read_table_hash` (RIMS.pm) removes the ID column
#: from the attributes it looks the names up in, so a name column that is the ID column finds no name.
_MASK_ID, _MASK_NAME = "Runoff_mask.colID", "Runoff_mask.colName"


def _same_column(custom_params: Mapping[str, str], resolved: tree.Resolved, values: dict) -> dict[str, str]:
    """A message at the name column of the polygon table when the save sets it, or the ID column, so that both are the
    same column. What a column reads is its value in `custom_params`, else the snapshot's."""
    if _MASK_ID not in custom_params and _MASK_NAME not in custom_params:
        return {}
    ident, name = resolved.fields.get(_MASK_ID), resolved.fields.get(_MASK_NAME)
    if ident is None or name is None:
        return {}
    chosen_id = custom_params.get(_MASK_ID, tree.current_text(ident, values)) or ""
    chosen_name = custom_params.get(_MASK_NAME, tree.current_text(name, values)) or ""
    if chosen_id and chosen_id == chosen_name:
        return {
            _MASK_NAME: (
                f"The name column cannot be the ID column ({chosen_id}): WBM leaves the ID column out of the "
                "attributes it looks the names up in, so every polygon would have no name."
            )
        }
    return {}


def _unpaired(
    custom_params: Mapping[str, str], resolved: tree.Resolved, values: dict, choices: Choices | None
) -> dict[str, str]:
    """A message at the path of each paired file field (the mask's raster and its table) the save sets that does
    not read, with its partner, the files of one descriptor (ADR 0047). What a field reads is its value in
    `custom_params`, else the snapshot's. A pair already refused for its own value is not judged again."""
    if choices is None:
        return {}
    out: dict[str, str] = {}
    for path in custom_params:
        node = resolved.fields.get(path)
        other = resolved.fields.get(node.pair) if node and node.pair else None
        if node is None or other is None:
            continue
        mine = custom_params.get(node.path, tree.current_text(node, values)) or ""
        theirs = custom_params.get(other.path, tree.current_text(other, values)) or ""
        groups = {
            c.group for c in choices.files
            if c.file_kind == tree.file_kind(node) and same_dataset_path(c.path, mine)
        }
        together = any(
            c.group in groups and c.file_kind == tree.file_kind(other) and same_dataset_path(c.path, theirs)
            for c in choices.files
        )
        if not together:
            out[path] = (
                f"{node.label} and {other.label} must come from one dataset: set {other.path} from the same "
                "dataset as this one."
            )
    return out


def _unmet(
    custom_params: Mapping[str, str], resolved: tree.Resolved, decisions: dict[str, tree.SwitchOn]
) -> dict[str, str]:
    """A message at the path of each module the save switches on that does not set everything it
    requires (the `module_on_has_value` rule of the tree, said on save): a module is switched on
    by any of its fields, or by its own key, and is then on."""
    needs = tree.switch_on_requirements(resolved.version)
    out: dict[str, str] = {}
    for module in tree.offered(decisions):
        if tree.file_kind(resolved.fields[module]) == "block":
            continue  # its settings are in the descriptor chosen as its value
        touched = any(
            (node := resolved.fields.get(p)) is not None
            and (module in node.modules or (p == module and node.kind == "module" and value != ""))
            for p, value in custom_params.items()
        )
        if not touched:
            continue
        missing = [
            f"{resolved.fields[p].label} ({p})"
            for p in needs.get(module, ())
            if p in resolved.fields and custom_params.get(p, "") == ""
        ]
        if missing:
            out[module] = (
                f"{resolved.fields[module].label} is being switched on but does not set "
                + ", ".join(missing) + "."
            )
    return out


def _check(
    path: str,
    value: object,
    resolved: tree.Resolved,
    values: dict,
    off_in_save: frozenset,
    decisions: dict[str, tree.SwitchOn],
    choices: Choices | None,
    copies: Mapping[str, str],
    pending: Mapping[str, str] | None = None,
) -> str | None:
    node = resolved.fields.get(path)
    if node is None:
        reason = resolved.refused.get(path)
        if reason:
            return REFUSED_MESSAGES[reason].format(version=resolved.version)
        return "This is not a model parameter of this snapshot."
    if not isinstance(value, str):
        return "The value must be text."
    if not value.isascii():
        return "Use ASCII characters only: WBM cannot read anything else."
    limit = MAX_LIST_LENGTH if node.type == "list" else MAX_LENGTH
    if len(value) > limit:
        return f"The value is too long (at most {limit} characters)."

    if node.kind == "field" and tree.under_block_choice(node, resolved) and any(
        tree.module_state(m, values) == "off" and tree.file_kind(resolved.fields[m]) == "block"
        and decisions.get(m) is not None and decisions[m].offered
        for m in node.modules
    ):
        return (
            "The descriptor chosen for this module holds its settings (a block in a file), which are not edited here."
        )
    if node.kind == "module":
        if not node.editable:
            return "This module cannot be switched off here."
        if tree.module_state(path, values) == "off":
            if value == "":
                return "This module is already off."
            refusal = _cannot_switch_on(decisions.get(path))
            if refusal:
                return refusal
            if tree.file_kind(node) == "block":
                return _check_chosen(node, value, values, choices, copies, resolved)
            if node.type != "dataset":
                return "Switch this module on by setting its parameters: it has no value of its own."
            return _check_dataset(node, value, choices, copies)
        if value != "":
            # A module that is itself a dataset (`openWaterEvap`, `Impervious`) and is on may be given another
            # dataset, or a constant where it takes one: its own key only, never its other settings. A module
            # whose key holds a descriptor's block (`Reservoirs`) is only switched off.
            if tree.module_dataset_choice(node, values):
                if _is_constant(node, value):
                    if float(value) == 0:
                        return "0 switches this module off: use its switch."
                    return _check_number(node, value)
                return _check_chosen(node, value, values, choices, copies, resolved)
            return "A module can only be switched off here: leave the value empty."
        return None

    pickable = node.type == "dataset" and "init" in node.accepts
    off = [m for m in node.modules if tree.module_state(m, values) == "off"]
    if value == "" and _removes(node) and not off:
        return _check_removal(node, values, off_in_save)
    chosen = tree.chooses(node, values) and not _is_constant(node, value)
    # a file field the tree marks, of a module this save switches on: chosen from the files of its label (ADR 0047)
    file_pick = bool(off) and bool(node.subcategory) and tree.file_kind(node) is not None
    # a column field (`column_of`) of a module that is on or that this save switches on: chosen among the columns of
    # the table the draft chose
    column_pick = node.type == "column" and bool(node.column_of)
    if not node.editable and not (pickable and off) and not file_pick and not chosen and not column_pick:
        return "This parameter cannot be changed here."
    for module in off:
        refusal = _cannot_switch_on(decisions.get(module), "Its module is off in this snapshot")
        if refusal:
            return refusal
    if off and pickable:
        return _check_dataset(node, value, choices, copies)
    if file_pick:
        return _check_chosen(node, value, values, choices, copies, resolved)
    for module in node.modules:
        if module in off_in_save:
            return "Its module is being switched off."
    if tree.block_is_file(path, values):
        return "The block that holds it is set from a file in the snapshot, which cannot be edited."
    if column_pick:
        return _check_column(node, value, values, choices, resolved, pending or {})
    if chosen:
        return _check_chosen(node, value, values, choices, copies, resolved)
    if node.type == "list":
        return _check_names(value, resolved.version)
    return _check_value(node, value, values)


def _check_names(value: str, version: str) -> str | None:
    """A list of output variable names (`Output_vars_m`): whitespace-separated, each a name WBM accepts on the
    version, none twice. Empty text is not a list: removing the key is `''`, handled before."""
    if _CONTROL_RE.search(value.replace("\t", " ")):
        return "Use a single line of text."
    names = value.split()
    if not names:
        return "Name at least one output variable, or remove the list."
    known = set(output_vars_list.names(tree.tree_version(version)))
    unknown = [n for n in dict.fromkeys(names) if n not in known]
    if unknown:
        return "WBM does not write these output variables: " + ", ".join(unknown) + "."
    if len(set(names)) != len(names):
        return "A variable is listed twice."
    return None


def monthly_names(custom_params: Mapping[str, str], values: dict) -> tuple[str, ...]:
    """The monthly-only output names the draft ends with: its own `Output_vars_m` (removed by `''`), else the
    snapshot's init."""
    if OUTPUT_VARS_MONTHLY in custom_params:
        text = custom_params[OUTPUT_VARS_MONTHLY]
    else:
        text = reader.lookup(values, OUTPUT_VARS_MONTHLY)
    return tuple(text.split()) if isinstance(text, str) else ()


def _check_removal(node: tree.Node, values: dict, off_in_save: frozenset) -> str | None:
    """A field given `''`: its key is removed from the init, and WBM's own default applies."""
    if node.required:
        return "WBM needs this key: it cannot be removed."
    if not node.editable:
        return "This parameter cannot be changed here."
    if any(tree.module_state(m, values) == "off" for m in node.modules):
        return "Its module is off in this snapshot, so there is nothing to remove."
    if any(m in off_in_save for m in node.modules):
        return "Its module is being switched off."
    if tree.block_is_file(node.path, values):
        return "The block that holds it is set from a file in the snapshot, which cannot be edited."
    if tree.current_text(node, values) is None:
        return "This key is not in the init, so there is nothing to remove."
    return None


def _check_column(
    node: tree.Node, value: str, values: dict, choices: Choices | None, resolved: tree.Resolved,
    pending: Mapping[str, str],
) -> str | None:
    """A column field given a name: a column of the header of the table the draft chose for the field `column_of`
    names (its value in `pending`, else the snapshot's), which the gateway has read from the model input."""
    table = resolved.fields[node.column_of]
    if value == "":
        return "Choose a column."
    if choices is None:
        return (
            "The model inputs could not be read right now, so this column cannot be checked. "
            "Try again in a few minutes."
        )
    chosen = pending.get(table.path, tree.current_text(table, values)) or ""
    if not chosen:
        return f"Choose the polygons first: {node.label} is a column of {table.label} ({table.path})."
    candidate = tree.table_candidate(table, chosen, choices)
    if candidate is None:
        return f"The columns of {chosen} are not known to the gateway, so this column cannot be checked."
    if candidate.columns is None:
        return f"The columns of {candidate.name} cannot be read: {candidate.columns_note}."
    if value not in candidate.columns:
        return (
            f"{value!r} is not a column of {candidate.name} ({chosen.rsplit('/', 1)[-1]}). "
            f"Its columns are: {', '.join(candidate.columns)}."
        )
    return None


def _is_constant(node: tree.Node, value: str) -> bool:
    """Whether `value` is a constant number for a field or module that takes one (`edit_as: number`, or a module that
    is a dataset accepting `number`): that is checked as a number, not as a dataset."""
    takes_number = node.edit_as == "number" or (node.kind == "module" and "number" in node.accepts)
    return takes_number and bool(_NUMBER_RE.match(value))


def _check_chosen(
    node: tree.Node, value: str, values: dict, choices: Choices | None, copies: Mapping[str, str],
    resolved: tree.Resolved,
) -> str | None:
    """A dataset given to a field the tree marks `subcategory` whose modules are on: one of the datasets the field
    is offered (`tree.field_choices`) that WBM can read and its own rule allows. One of an input the draft's list
    lacks is saved too: the save adds that input to the list (`app.services.draft_inputs`). A file field (ADR 0047)
    is given one of the files of the descriptors of its label, which is refused while the file is not in its input."""
    if value == "":
        return "Choose a dataset, or leave this one as it is."
    if choices is None:
        return (
            "The model inputs could not be read right now, so this dataset cannot be checked. "
            "Try again in a few minutes."
        )
    found = [c for c in tree.field_choices(node, values, choices, resolved) if same_dataset_path(c.path, value)]
    if not found and tree.file_kind(node) is not None:
        return f"This is not a file this field is offered ({tree.mark_of(node)})."
    if not found:
        return (
            f"This is not a dataset this field is offered ({tree.mark_of(node)}"
            + (f", in {node.unit}" if node.unit else "")
            + ")."
        )
    candidate = next((c for c in found if c.linked), found[0])
    reason = (
        tree.file_reason(node, candidate, choices, resolved)
        if tree.file_kind(node) is not None
        else tree.candidate_reason(candidate, node)
    )
    if reason:
        return f"{candidate.name} cannot be used here. {reason}"
    if candidate.repair and copies.get(node.path) != value:
        return f"{candidate.name} can only be used as a copy. {candidate.repair}"
    return None


def _cannot_switch_on(decision: tree.SwitchOn | None, lead: str = "This module is off in this snapshot") -> str | None:
    """The refusal for a module the snapshot has off and the wizard cannot switch on, with the
    reason the tree gives; None when it can."""
    if decision is not None and decision.offered:
        return None
    return f"{lead} and cannot be switched on here." + (f" {decision.reason}" if decision and decision.reason else "")


def _check_dataset(
    node: tree.Node, value: str, choices: Choices | None, copies: Mapping[str, str]
) -> str | None:
    """A dataset given to a module the save switches on: a constant number where the field takes one,
    else a data `.init` in the field's unit that WBM can read and the field's own rule allows, of
    the snapshot's model inputs or of another input of the catalogue (`tree.offered_candidates`). A field the tree gives no unit has no datasets to choose from."""
    if value == "":
        return "Choose a dataset, or leave this one unset."
    takes_number = "number" in node.accepts
    if takes_number and _NUMBER_RE.match(value):
        if node.kind == "module" and float(value) == 0:
            # WBM reads a module's own key of 0 as the module being off, as for a module that is on (above)
            return "0 would leave this module switched off: give it a number other than 0, or a dataset."
        return _check_number(node, value)
    by_label = tree.chosen_by_label(node)
    if node.fit != "unit" and not by_label:
        return "The tree does not say which dataset fits this field, so none can be chosen" + (
            ": enter a number." if takes_number else "."
        )
    if choices is None:
        return (
            "The snapshot's model inputs could not be read right now, so this dataset cannot be checked. "
            "Try again in a few minutes."
        )
    # the linked inputs' datasets, else the catalogue's other inputs' (saving the choice adds its input)
    candidate = next((c for c in choices.every() if same_dataset_path(c.path, value)), None)
    if candidate is None:
        return "This is not a dataset of the model inputs of the repository."
    if not (unit_fits(node.unit, candidate) if by_label else unit_matches(node.unit, candidate)):
        return f"{candidate.name} is in {candidate.unit or 'no unit'}, and this field takes {node.unit}."
    if candidate not in tree.offered_candidates(node, choices):
        return f"{candidate.name} is not a dataset of the kind this field takes ({tree.mark_of(node)})."
    reason = tree.candidate_reason(candidate, node)
    if reason:
        return f"{candidate.name} cannot be used here. {reason}"
    if candidate.repair and copies.get(node.path) != value:
        return f"{candidate.name} can only be used as a copy. {candidate.repair}"
    return None


#: The glacier module and the suffix of the primary-source output that tracks its water.
_GLACIER_MODULE = "Glaciers"
_GLACIER_TRACKING_SUFFIX = "_pg"


def _outputs_need(node: tree.Node, variables: Sequence[str]) -> str | None:
    """Why switching `node` off is refused while `variables` is the draft's output list: an
    output it unlocks is still listed, or (Glaciers) a `_pg` output still tracks its water."""
    reasons = []
    needed = [v for v in variables if v in node.unlocks_outputs]
    if needed:
        reasons.append(
            "These output variables need this module: remove " + ", ".join(needed) + " first."
        )
    if node.path == _GLACIER_MODULE:
        tracked = [v for v in variables if v.endswith(_GLACIER_TRACKING_SUFFIX)]
        if tracked:
            reasons.append(
                "Primary-source glacier tracking needs glacier melt: remove "
                + ", ".join(tracked)
                + " first."
            )
    return " ".join(reasons) or None


def _check_value(node: tree.Node, value: str, values: dict) -> str | None:
    if node.edit_as == "number":
        # A dataset field the wizard edits as a constant number, and nothing else.
        if not _NUMBER_RE.match(value):
            return (
                "A constant number is the only value the wizard offers for this field: "
                "use a number like 0.5 or 2e-3."
            )
        return _check_number(node, value)
    if node.type == "enum":
        options = tree.available_options(node, values) or ()
        allowed = [v for v, _ in options]
        if value not in allowed:
            return "Choose one of: " + ", ".join(repr(v) if v == "" else v for v in allowed) + "."
        return None
    if value == "":
        return "A value is needed: an empty value removes the key or switches a module off."
    if node.type == "bool01":
        return None if value in ("0", "1") else "Use 0 or 1."
    if node.type == "date":
        if not _DATE_RE.match(value):
            return "Use a date like 2000-01-31."
        try:
            date.fromisoformat(value)
        except ValueError:
            return "This is not a real date."
        return None
    if node.type in ("number", "int"):
        if not (_INT_RE if node.type == "int" else _NUMBER_RE).match(value):
            return "Use a whole number." if node.type == "int" else "Use a number like 0.5 or 2e-3."
        return _check_number(node, value)
    # string
    if _CONTROL_RE.search(value):
        return "Use a single line of text."
    if node.pattern and not re.fullmatch(node.pattern, value):
        return "This is not a form WBM reads for this parameter."
    return None


def _check_number(node: tree.Node, value: str) -> str | None:
    number = float(value)
    if not math.isfinite(number):
        return "The number is too large."
    low, high = node.min, node.max
    if node.min_exclusive and low is not None and number <= low:
        return f"Must be greater than {_fmt(low)}."
    if low is not None and high is not None and not low <= number <= high:
        return f"Must be between {_fmt(low)} and {_fmt(high)}."
    if low is not None and number < low:
        return f"Must be at least {_fmt(low)}."
    if high is not None and number > high:
        return f"Must be at most {_fmt(high)}."
    return None


def typed_changes(
    custom_params: Mapping[str, str], resolved: tree.Resolved, values: dict
) -> dict[str, ChangeValue]:
    """The entries of a validated `custom_params` as the changes file takes them: int, number and
    bool01 as numbers, the rest as text (a module switched off as `''`), a field given `''` as `UNSET`
    (its key is removed; the changes file's `unset`). A setting the init holds under an alias is written to
    the alias, the key WBM reads. A block the init writes as its plain string (`Routing => 'LRR'`) that the
    save sets a key of is first removed and written again: `unset` of the block, `set` of its method to the
    string (unless the save sets the method), then the save's keys, which the toolkit refuses to set inside
    a string."""
    out: dict[str, ChangeValue] = {}
    for path, value in custom_params.items():
        node = resolved.fields[path]
        typed: ChangeValue = value
        if node.kind == "module":
            if node.type == "dataset" and "number" in node.accepts and _NUMBER_RE.match(value):
                typed = float(value)  # a module that is a dataset, given a constant
        if node.kind == "field":
            if value == "" and _removes(node):
                typed = UNSET
            elif node.type in ("int", "bool01"):
                typed = int(value)
            elif node.type == "number" or (node.edit_as == "number" and _NUMBER_RE.match(value)):
                typed = float(value)  # a dataset field given a path stays text
        out[tree.write_path(node, values) if node.kind == "field" else path] = typed
    return _open_plain_blocks(out, values)


def _open_plain_blocks(changes: dict[str, ChangeValue], values: dict) -> dict[str, ChangeValue]:
    """`changes` with each plain-string block (`tree.PLAIN_STRING_BLOCKS`) the init holds as a string, and
    that the changes write a key of, turned into a block that keeps the string as its method."""
    for block, key in ((b, m) for m, b in tree.plain_string_keys().items()):
        plain = reader.lookup(values, block)
        if not isinstance(plain, str) or plain == "":
            continue
        if not any(p.startswith(block + ".") and not isinstance(v, Unset) for p, v in changes.items()):
            continue
        changes[block] = UNSET
        changes.setdefault(key, plain)
    return changes
