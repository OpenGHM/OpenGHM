"""What a draft that starts from a WBM code version is judged by before it runs (ADR 0050).

One read for both callers, so the page's checks and the submit's gate cannot say different things:
`POST /repository/wbm-code/{version}/checks` and the submit of a code-basis draft. It loads the
parameters of the code version with the datasets of the draft's model inputs, composes the whole init
(`app.wbm_init.compose`), and gives the checklist of required inputs (`app.wbm_init.required`), the
tree's cross rules, and the compute estimate (`compute_estimate.estimate_from_cells`).
"""

from __future__ import annotations

import dataclasses
from dataclasses import dataclass
from typing import Sequence

from app.models.job import CodeBasis, JobParameters
from app.services import compute_estimate, draft_basis, job_script, model_parameters
from app.wbm_init import compose as wbm_compose
from app.wbm_init import cross_rules, required, tree


@dataclass(frozen=True)
class CodeChecks:
    loaded: model_parameters.Loaded
    composed: wbm_compose.Composed
    problems: list[required.Problem]
    cross: cross_rules.Checks
    #: Output variable names the code version does not write (a code basis may choose none: WBM has defaults).
    variables: list[job_script.InputProblem] = dataclasses.field(default_factory=list)

    @property
    def errors(self) -> list[dict]:
        """The required inputs the draft lacks, then the tree's error rules (those the checklist
        already says are left out), each `{rule, level, message, paths}`."""
        return [
            {"rule": p.rule, "level": "error", "message": p.message, "paths": list(p.paths)}
            for p in (*self.variables, *self.problems)
        ] + [
            dataclasses.asdict(f)
            for f in self.cross.errors
            if not required.superseded(f.rule, f.paths, self.problems)
        ]

    @property
    def warnings(self) -> list[dict]:
        return [dataclasses.asdict(f) for f in self.cross.warnings]


async def check(
    version: str,
    parameters: JobParameters,
    model_input_ids: Sequence[str] | None,
    db,
    loaded: model_parameters.Loaded | None = None,
) -> CodeChecks:
    """The checks of a code-basis draft. Raises `model_parameters.Unavailable` for a version the
    parameter tree does not know. The datasets are always read: every dataset of a code basis is a
    choice, and the composed init is judged only with them."""
    basis = CodeBasis(name="wbm", version=version)
    snapshot = draft_basis.snapshot_of(basis)
    listed = list(model_input_ids or [])
    catalogue = await model_parameters.read_catalogue(db)
    loaded = loaded or model_parameters.load_code(version)
    loaded = await model_parameters.with_choices(snapshot, draft_basis.NO_SNAPSHOT_ID, loaded, catalogue, listed)
    composed = wbm_compose.compose(parameters, tree.tree_version(version), choices=loaded.choices)
    problems = required.problems(parameters, composed, catalogue)
    cross = await cross_rules.check(draft_basis.NO_SNAPSHOT_ID, snapshot, loaded, parameters, catalogue, listed)
    variables = job_script.variable_problems(parameters.variables, version, required=False)
    return CodeChecks(loaded, composed, problems, cross, variables)


async def estimate(
    version: str,
    parameters: JobParameters,
    model_input_ids: Sequence[str] | None,
    cores: int | None,
    checked: CodeChecks,
    db,
) -> compute_estimate.ComputeEstimate | None:
    """The estimate for the draft, or None when its period or its network's cells are not known."""
    shape = await compute_estimate.code_shape(version, parameters, model_input_ids, checked.loaded, db)
    return compute_estimate.estimate_from_cells(shape, cores)
