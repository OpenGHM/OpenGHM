"""The whole init of a draft that starts from a WBM code version (ADR 0050 section 3).

A snapshot-basis draft edits the init its snapshot published; a code-basis draft has none, so the
gateway composes it from the parameter tree and the draft, and the toolkit builds it on an empty
init (`openghm sim run --code`, a changes file with `"base": "empty"`, the same editor and the same
checks as for a snapshot). What is composed, in this order and nothing else, because WBM supplies its
own defaults and an absent module key is a module that is off:

1. the locked values of the tree: the run `ID`, `MT_Code_Name.Output_dir` (the toolkit rewrites it to
   the run's own folder) and `Projection`;
2. `Routing.method` and `Output_vars` at the tree's defaults (WBM stops without either);
3. the draft's own fields: its period (`MT_Code_Name.Run_Start` when set, `MT_Code_Name.Run_End`:
   without one the run goes on to the end of the air-temperature data) and its output variables
   when it lists any;
4. every custom parameter the draft set, typed as a changes file wants them, and the keys that point
   a field at the draft's dataset copies (forks).

`base_init` is 1 and 2 alone: what the model-parameters endpoint shows of a code basis, the way it
shows a snapshot's init before the draft's changes.

`compose` does not judge the draft: a custom parameter the tree refuses is left out and named in
`Composed.refused`, an unset period is left out, and the checklist of required inputs
(`app.wbm_init.required`) is what says a draft cannot run yet. Pure: no network.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Mapping

from app.models.job import JobParameters
from app.wbm_init import forks as wbm_forks
from app.wbm_init import tree, validate
from app.wbm_init.changes import ChangeValue, Unset
from app.wbm_init.choices import Choices


RUN_START = "MT_Code_Name.Run_Start"
RUN_END = "MT_Code_Name.Run_End"
OUTPUT_VARS = "Output_vars"
ROUTING_METHOD = "Routing.method"

#: The run `ID` a composed init carries when the caller has none yet (the checks, the parameters
#: endpoint): a draft is only given its run's id when it is submitted.
PLACEHOLDER_RUN_ID = "draft"
_RUN_ID_RE = re.compile(r"^[A-Za-z0-9_]+\Z")


@dataclass(frozen=True)
class Composed:
    version: str
    #: The changes file's `set`, in the order the keys are written.
    changes: dict[str, ChangeValue]
    #: The changes file's `forks` entries (`app.wbm_init.forks.plan`).
    forks: list[dict] = field(default_factory=list)
    #: The init those changes build on an empty one, as `reader.read` gives it: nested dicts of text.
    values: dict = field(default_factory=dict)
    #: Custom parameters the tree refused (`path -> message`); they are not in `changes`.
    refused: dict[str, str] = field(default_factory=dict)


def _fill(template: str, run_id: str) -> str:
    """A tree template with the run's id in it. Only the two the tree uses are known: a new one is an
    error here rather than a literal `{...}` in an init."""
    text = template.replace("{user}_{run_id}", run_id).replace("{ID}", run_id)
    if "{" in text:
        raise ValueError(f"The parameter tree has a template this module does not fill: {template!r}")
    return text


def nest(changes: Mapping[str, ChangeValue]) -> dict:
    """`changes` (init key path -> value) as the nested dicts of text the editor's result reads as: a
    block is made for each dotted name, a number is its text (`%g`, as the toolkit's editor writes)."""
    out: dict = {}
    for path, value in changes.items():
        if isinstance(value, Unset):
            continue
        text = format(value, "g") if isinstance(value, float) else str(value)
        *parents, last = path.split(".")
        node = out
        for name in parents:
            child = node.get(name)
            if not isinstance(child, dict):
                child = {}
                node[name] = child
            node = child
        node[last] = text
    return out


def _check_run_id(run_id: str) -> str:
    if not _RUN_ID_RE.match(run_id):
        raise ValueError(f"The run id {run_id!r} must be letters, digits and underscores.")
    return run_id


def _defaults(version: str, run_id: str) -> dict[str, ChangeValue]:
    """Steps 1 and 2."""
    out: dict[str, ChangeValue] = {path: _fill(text, run_id) for path, text in tree.locked_values(version)}
    method = tree.resolve(version).fields[ROUTING_METHOD].default
    out[ROUTING_METHOD] = str(method)
    default_vars = tree.default_of(version, OUTPUT_VARS)
    if not isinstance(default_vars, list) or not default_vars:
        raise ValueError("The parameter tree gives Output_vars no default.")
    out[OUTPUT_VARS] = " ".join(str(v) for v in default_vars)
    return out


def base_init(version: str, run_id: str = PLACEHOLDER_RUN_ID) -> dict:
    """The init before the draft's own keys (steps 1 and 2), as nested dicts of text. Raises
    `ValueError` for a WBM version the tree does not know."""
    return nest(_defaults(version, _check_run_id(run_id)))


def compose(
    parameters: JobParameters,
    version: str,
    *,
    run_id: str = PLACEHOLDER_RUN_ID,
    choices: Choices | None = None,
) -> Composed:
    """The whole init of a code-basis draft with `parameters` (module docstring). `choices` are the
    datasets of the draft's model inputs, which a module is switched on with (`validate.validate`):
    without them a custom parameter inside a module is refused. Raises `ValueError` for a WBM version
    the tree does not know or a `run_id` that is not letters, digits and underscores."""
    resolved = tree.resolve(version)
    changes = _defaults(version, _check_run_id(run_id))
    base = nest(changes)

    if parameters.temporal_range_start:
        changes[RUN_START] = parameters.temporal_range_start
    if parameters.temporal_range_end:
        changes[RUN_END] = parameters.temporal_range_end
    if parameters.variables:
        changes[OUTPUT_VARS] = " ".join(dict.fromkeys(parameters.variables))  # a name once: the publish lists it once

    # a field given "" is not set: the base init's value (if any) stays WBM's default, nothing is unset
    custom = {
        p: v
        for p, v in (parameters.custom_params or {}).items()
        if p in resolved.fields and not (v == "" and resolved.fields[p].kind == "field")
    }
    refused = validate.validate(custom, resolved, base, parameters.variables, choices, parameters.forks)
    for path in parameters.custom_params or {}:
        if path not in resolved.fields:
            why = validate.REFUSED_MESSAGES.get(resolved.refused.get(path, "version"), "")
            refused[path] = why.format(version=version) or f"{path} is not a parameter WBM {version} reads."
    ok = {p: v for p, v in custom.items() if p not in refused and isinstance(v, str)}
    changes.update(validate.typed_changes(ok, resolved, base))

    entries: list[dict] = []
    usable = [f for f in parameters.forks or () if f.path in resolved.fields and f.path not in refused]
    if usable:
        entries, repointed = wbm_forks.plan(usable, resolved, base)
        changes.update(repointed)
    return Composed(version, changes, entries, nest(changes), refused)
