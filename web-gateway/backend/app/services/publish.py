"""Publishing a snapshot draft as a snapshot (ADR 0031), the parts that need no
Mongo and no SSH: the document, the job script and the verdict.

A completed draft is published by a SLURM job on Anvil that runs `openghm
snapshot publish`, under an id the gateway minted and stored first. What this
module holds, every one pure (dicts and strings in, a value out), so each is
tested directly:

- `compose_metadata`: the new snapshot's `metadata.json`, from the base
  snapshot's catalogue document, the draft, what its owner wrote in `about`, the
  id and the time. It is checked against the generated
  `OpenGHMSnapshotMetadata` before it is returned.
- `render_publish_body`: the job's bash body. Its EXIT trap writes
  `publish-outcome.json` into slurmly's job directory, the toolkit's exit code
  and the end of its stderr; its schema is `OUTCOME_PY`'s.
- `classify_publish`: the one place a publish's cause is named, from SLURM's
  state and that record (the toolkit's exit codes are in its README, "Publishing
  a run"). The sweep that reads them is `app.services.slurm.sync_publishes`.
- `publish_refusal`: why a draft cannot be published, if it cannot.
"""

from __future__ import annotations

import ast
import copy
import json
import math
import posixpath
import re
import secrets
import shlex
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Literal, Mapping, Sequence

from pydantic import ValidationError

from app.models.generated.snapshot import OpenGHMSnapshotMetadata
from app.models.job import (
    GATEWAY_SET_ABOUT_FIELDS,
    PublishAbout,
    about_bounds_problem,
    strip_about_text,
    PublishFailure,
    PublishFailureCause,
    PublishRetry,
    real_time,
)
from app.services import compute_estimate, job_script
from app.services.job_verdict import slurm_state_head
from app.wbm_init import choices as wbm_choices
from app.wbm_init import forks as wbm_forks
from app.wbm_init import model_input, tree

#: The record the publish job leaves in slurmly's job directory, which the
#: sweep reads (`slurm.read_outcome`).
OUTCOME_NAME = "publish-outcome.json"
#: Where the job's `--metadata` file is written, in the run's slurmly directory.
METADATA_NAME = "publish-metadata.json"

_SNAPSHOT_ID_RE = re.compile(r"^[0-9a-f]{64}\Z")
_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_.-]*\Z")
# The longest slug made of a name. A slug is a label, not a key (ADR 0014).
_SLUG_MAX = 100


class ComposeError(ValueError):
    """What a person gave, or what the base snapshot holds, does not make a
    document the spec accepts. `errors` is `[{"field", "message"}, ...]`, the
    field a dotted path from the document's root (`about.creator.0.email`)."""

    def __init__(self, errors: list[dict[str, str]]):
        super().__init__("; ".join(f"{e['field']}: {e['message']}" for e in errors))
        self.errors = errors


def mint_snapshot_id() -> str:
    """256 random bits as lowercase hex (ADR 0014)."""
    return secrets.token_hex(32)


# ---------------------------------------------------------------------------
# Compose
# ---------------------------------------------------------------------------


def slugify(name: str, snapshot_id: str) -> str:
    """A slug (`^[a-z0-9][a-z0-9_.-]*$`) for `name`: ASCII letters and digits
    lower-cased, every other run of characters one `-`, no separator at either
    end. A name with nothing in it that survives gets `snapshot-<8 of the id>`.
    A slug is a human label and not a key (ADR 0014), so two snapshots may share
    one."""
    # En/em dashes, minus and the like separate, as a hyphen does; NFKD would drop them.
    name = re.sub(r"[\u2010-\u2015\u2212]", "-", name)
    ascii_name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    slug = re.sub(r"[^a-z0-9_.-]+", "-", ascii_name.lower())
    slug = re.sub(r"-{2,}", "-", slug).strip("-_.")[:_SLUG_MAX].rstrip("-_.")
    return slug if _SLUG_RE.match(slug) else f"snapshot-{snapshot_id[:8]}"


def canonical_url(site_url: str, snapshot_id: str) -> str:
    """The snapshot's `about.url`, built from its id and never from its slug."""
    return f"{site_url.rstrip('/')}/snapshots/{snapshot_id}"


def _errors(exc: ValidationError, *, prefix: str = "") -> list[dict[str, str]]:
    return [
        {"field": prefix + ".".join(str(part) for part in err["loc"]), "message": err["msg"]}
        for err in exc.errors()
    ]


def validate_about(raw: dict[str, Any]) -> dict[str, Any]:
    """What a person wrote, checked against the spec's `about` fields they write
    (`PublishAbout`) and returned as JSON-ready data without the empty ones.
    The fields the gateway sets itself (`datePublished`, `url`, `isBasedOn`) are
    dropped from the input: what a person sent for them is never used. Raises
    `ComposeError` with the fields as `about.<path>`."""
    given = strip_about_text({k: v for k, v in raw.items() if k not in GATEWAY_SET_ABOUT_FIELDS})
    try:
        about = PublishAbout.model_validate(given)
    except ValidationError as exc:
        raise ComposeError(_errors(exc, prefix="about.")) from exc
    # the bounds a draft's own `about` is held to (a save), so a publish cannot carry what a draft could not
    if (problem := about_bounds_problem(about)) is not None:
        raise ComposeError([{"field": f"about.{problem[0]}", "message": problem[1]}])
    # `about.license` is a bare SPDX identifier (the spec's words): the form refuses anything else, so
    # the route must too, or a request made without the form publishes "" or a URL, immutably
    license_ = (about.license or "").strip()
    if not license_ or re.search(r"\s|://", license_):
        raise ComposeError(
            [{"field": "about.license", "message": "about.license must be a bare SPDX identifier, such as CC-BY-4.0"}]
        )
    return about.model_dump(mode="json", exclude_none=True)


def _iso(value: datetime) -> str:
    return value.astimezone(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _execution(job: dict, cores: int | None) -> dict[str, Any]:
    """`runtime.execution` from the job's own SLURM record: what it asked for
    (`cores`) and what SLURM says it did (`startedAt`, `finishedAt`, the time
    it ran, `slurmJobId`). A fact the job's record does not have is
    `unknown`, which the spec allows in exactly these fields.

    A simulation that continued in later jobs (ADR 0037) ran for the time of all of them: it started with
    its first job, finished with its last, and its elapsed time is the sum of what each job ran (the queue
    waits between them are not run time), as `_peak_rss` takes the memory over all of them. One job whose
    times are not recorded makes the elapsed time `unknown`: nothing is invented."""
    current = (
        real_time(job.get("slurm_start")) or real_time(job.get("started_at")),
        real_time(job.get("slurm_end")) or real_time(job.get("completed_at")),
    )
    earlier = [
        (real_time(p.get("slurm_start")), real_time(p.get("slurm_end")))
        for p in job.get("previous_jobs") or []
        if isinstance(p, dict)
    ]
    ran = [*earlier, current]
    started, finished = ran[0][0], current[1]
    elapsed = (
        job_script.format_slurm_time(sum(max(0, int((end - start).total_seconds())) for start, end in ran))  # type: ignore[operator]
        if all(start and end for start, end in ran)
        else "unknown"
    )
    slurm_id = str(job.get("slurm_job_id") or "")
    return {
        "cluster": "anvil",
        "cores": cores or "unknown",
        "elapsedWalltime": elapsed,
        "startedAt": _iso(started) if started else "unknown",
        "finishedAt": _iso(finished) if finished else "unknown",
        "slurmJobId": slurm_id if slurm_id.isdigit() else "unknown",
    }


@dataclass(frozen=True)
class RunFacts:
    """What the draft's run measured besides what its job record holds (`_execution`): the days it
    simulated (`compute_estimate.draft_shape`), its peak memory in sacct's form (the largest
    `slurm_max_rss` of its jobs; None when none was recorded) and whether it was the first of its
    spool variant (`outcome.spool_first`; absent counts as first)."""

    simulated_days: int | None
    max_rss: str | None
    first: bool = True


def measured_entry(job: dict, execution: Mapping[str, Any], cores: int | None, facts: RunFacts | None) -> dict | None:
    """The `recommendedCompute.measured` entry of the run (ADR 0048 section 4): its period, the days
    it simulated, the cores its job was given, its elapsed time and peak memory, and its SLURM job.
    None when any of them is not known, so nothing is invented."""
    parameters = job.get("parameters") or {}
    start, end = parameters.get("temporal_range_start"), parameters.get("temporal_range_end")
    elapsed, slurm_id = execution.get("elapsedWalltime"), execution.get("slurmJobId")
    if (
        facts is None
        or not (facts.simulated_days and facts.max_rss and start and end and cores)
        or elapsed == "unknown"
        or slurm_id == "unknown"
    ):
        return None
    return {
        "period": {"start": start, "end": end},
        "simulatedDays": facts.simulated_days,
        "cores": cores,
        "elapsedWalltime": elapsed,
        "maxRss": facts.max_rss,
        "slurmJobId": slurm_id,
    }


def run_compute(base: Mapping[str, Any], entry: dict, first: bool, asked_walltime: str | None = None) -> dict:
    """The new snapshot's `recommendedCompute`: the base's `postProcessingWalltime` kept, the run's
    `entry` under `measured.first` or `measured.again`, and `cores` and `walltime` derived from it
    as a draft of the new snapshot would be asked for (`compute_estimate.request_for`): the cores
    for the run's peak memory with 25% headroom, and as `walltime` the run's own elapsed time (the
    recommendation is what the run took; a job asks for more, `compute_estimate.estimate`). The base's own `measured`
    is not kept: it measured another configuration.

    A run that linked its whole spool (`again`) took less than a first run of the new snapshot
    will: its `walltime` is then at least what the job asked for without its headroom and fetch allowance
    (`asked_walltime`, the first-run estimate it was submitted with), so a draft of the new
    snapshot, which has no `first` entry to estimate from, does not under-ask."""
    cores, _ = compute_estimate.request_for(entry) or (entry["cores"], None)
    walltime = entry["elapsedWalltime"]
    if not first and asked_walltime:
        try:
            unheaded = compute_estimate.estimated_seconds_of(asked_walltime)
            if unheaded > job_script.parse_slurm_time(walltime):
                walltime = job_script.format_slurm_time(unheaded)
        except job_script.SubmitInputError:
            pass
    out: dict[str, Any] = {"cores": cores, "walltime": walltime}
    if base.get("postProcessingWalltime"):
        out["postProcessingWalltime"] = base["postProcessingWalltime"]
    out["measured"] = {"first" if first else "again": entry}
    return out


def _output_variable(described: Mapping[str, Any], monthly_only: bool) -> dict[str, Any]:
    """An entry of `simulation.outputVariables`, marked `monthlyOnly` only when the run writes it monthly only
    (the base may have written it otherwise)."""
    entry = {key: value for key, value in described.items() if key != "monthlyOnly"}
    return {**entry, "monthlyOnly": True} if monthly_only else entry


def compose_metadata(
    *,
    base: dict,
    job: dict,
    about: dict[str, Any],
    snapshot_id: str,
    now: datetime,
    site_url: str,
    cores: int | None,
    facts: Mapping[str, "DatasetFacts"] | None = None,
    documents: Mapping[str, dict] | None = None,
    run: RunFacts | None = None,
) -> dict:
    """The new snapshot's `metadata.json`, as a plain dict.

    - the base snapshot's catalogue document (`base`) with `id` the new one and
      `slug` made from `about.name`;
    - `about`: what the person wrote (`validate_about`), plus the three fields
      the gateway sets: `datePublished` (today, UTC), `url` (from the id) and
      `isBasedOn` (the base snapshot, by id);
    - `simulation`: the base's, except what the draft changed: the period
      (`temporalCoverage`) and `outputVariables`, each the base's own entry of a
      variable the draft asks for. `recommendedCompute` is the run's own measurement when it is known
      (`run`, `measured_entry`, `run_compute`: ADR 0048 section 4), else the base's;
    - `runtime`: generated now, its `execution` from the job (`_execution`).
      `cores` is what the job asked SLURM for (`slurm.resolve_compute`), or
      None when that cannot be told;
    - `uses`: the base's, except `modelInputs`, which is the run's list when the draft has one of its
      own (ADR 0046: it must agree with what the run's `simulation.json` lists, which the toolkit's
      publish checks);
    - `simulation.inputVariables`: the base's, except the role of every field the draft changed or
      forked, which is derived from the dataset the run read (`derive_input_variables`, from `facts`:
      `read_facts` of the paths `touched_paths` names). A change that cannot be described fails the
      compose rather than publishing the base's forcing under another dataset;
    - `simulation.spatialCoverage` and `resolution`: the base's, except for a draft whose `Network` differs from
      the base's (ADR 0047): those of the chosen network's entry in `networks[]` of the `metadata.json` of the
      run's model input that holds the file (`documents`: id -> `metadata.json`, the catalogue's). A network whose
      entry states either is not described there fails the compose, naming the network.

    Raises `ComposeError` for an `about` that fails the spec, a variable the base
    has no description of, or a result the generated `OpenGHMSnapshotMetadata`
    does not accept: nothing is stored on that, and no id is spent.
    """
    document = copy.deepcopy(base)
    validated = validate_about(about)

    simulation = document.get("simulation") or {}
    parameters = job.get("parameters") or {}
    described = {v.get("name"): v for v in simulation.get("outputVariables") or []}
    daily = list(dict.fromkeys(parameters.get("variables") or []))
    monthly = job_script.monthly_only_names(parameters, base)
    asked = [*daily, *monthly]
    unknown = [name for name in asked if name not in described]
    if unknown:
        raise ComposeError(
            [
                {
                    "field": "simulation.outputVariables",
                    "message": f"The base snapshot has no description of {', '.join(unknown)}, "
                    "so it cannot be published as an output variable.",
                }
            ]
        )
    simulation["temporalCoverage"] = {
        "start": parameters.get("temporal_range_start"),
        "end": parameters.get("temporal_range_end"),
    }
    simulation["outputVariables"] = [_output_variable(described[name], name in monthly) for name in asked]
    if simulation.get("inputVariables"):
        simulation["inputVariables"] = derive_input_variables(
            simulation["inputVariables"], parameters, facts or {}
        )
    own_inputs = job.get("model_input_ids")
    chosen_network = (parameters.get("custom_params") or {}).get("Network")
    if chosen_network:
        run_inputs = list(own_inputs or model_input.linked_ids(base))
        entry = network_entry(chosen_network, run_inputs, documents or {})
        coverage, resolution = (entry or {}).get("spatialCoverage"), (entry or {}).get("resolution")
        if not coverage or not resolution:
            raise ComposeError(
                [
                    {
                        "field": "simulation.spatialCoverage",
                        "message": f"The river network {chosen_network.rsplit('/', 1)[-1]} does not state its "
                        "spatial coverage and resolution in its model input (networks[] of metadata.json), so "
                        "a snapshot on it cannot be published until the model input says them.",
                    }
                ]
            )
        simulation["spatialCoverage"] = copy.deepcopy(coverage)
        simulation["resolution"] = copy.deepcopy(resolution)
    if own_inputs:
        document["uses"] = {**(document.get("uses") or {}), "modelInputs": [{"id": i} for i in own_inputs]}

    document["id"] = snapshot_id
    document["slug"] = slugify(validated.get("name", ""), snapshot_id)
    document["about"] = {
        key: value
        for key, value in (
            ("name", validated.get("name")),
            ("description", validated.get("description")),
            ("datePublished", now.astimezone(timezone.utc).date().isoformat()),
            ("tags", validated.get("tags")),
            ("creator", validated.get("creator")),
            ("license", validated.get("license")),
            ("keywords", validated.get("keywords")),
            ("url", canonical_url(site_url, snapshot_id)),
            ("relatedLink", validated.get("relatedLink")),
            ("isBasedOn", [{"kind": "snapshot", "id": job["dataset_id"]}]),
        )
        if value is not None
    }
    document["simulation"] = simulation
    execution = _execution(job, cores)
    document["runtime"] = {"generatedAt": _iso(now), "execution": execution}
    entry = measured_entry(job, execution, cores, run)
    if entry is not None:
        simulation["recommendedCompute"] = run_compute(
            simulation.get("recommendedCompute") or {}, entry, run.first,
            (job.get("submit_script") or {}).get("walltime"),
        )

    try:
        OpenGHMSnapshotMetadata.model_validate(document)
    except ValidationError as exc:
        raise ComposeError(_errors(exc)) from exc
    return document


# ---------------------------------------------------------------------------
# A snapshot made from a WBM code version: no base to copy (ADR 0050 section 6)
# ---------------------------------------------------------------------------

SCHEMA_URL = "https://schemas.openghm.org/snapshot-spec/metadata/1.0.0.json"


@dataclass(frozen=True)
class CodeSnapshot:
    """The code version a snapshot is made from: `name` and `version` as `uses.modelCode` says them, the tree hash
    a snapshot pins (`wbm_code.snapshot_hash_of_sums`: without `gdal_test_files/`, so not the manifest's own),
    and `container`, the whole `uses.container` block of the image the version pins."""

    name: str
    version: str
    tree_hash: str
    container: Mapping[str, str]


def parse_variable_dictionary(text: str) -> dict[str, dict[str, str]]:
    """`name -> {name, fullName, unit}` from a code version's `model/WBM_dataCube_expand.csv` (tab-separated,
    one row per variable: `Var`, `Full_name`, and `Org_units`, a list per aggregation depth of which the first,
    the native unit, is the one recorded). A variable on several rows (`glMelt`) is the first row's; a row
    with no name, full name or unit is left out. Raises `ValueError` for a file without those columns."""
    rows = [line.split("\t") for line in text.splitlines() if line.strip()]
    if not rows:
        raise ValueError("the variable dictionary is empty")
    header = rows[0]
    try:
        var, full, units = header.index("Var"), header.index("Full_name"), header.index("Org_units")
    except ValueError:
        raise ValueError("the variable dictionary has no Var, Full_name and Org_units columns") from None
    out: dict[str, dict[str, str]] = {}
    for row in rows[1:]:
        if len(row) <= max(var, full, units) or not row[var] or not row[full].strip():
            continue
        try:
            listed = ast.literal_eval(row[units])
        except (ValueError, SyntaxError):
            continue
        unit = str(listed[0]).strip() if isinstance(listed, (list, tuple)) and listed else ""
        if unit:
            out.setdefault(row[var], {"name": row[var], "fullName": row[full].strip(), "unit": unit})
    return out


def active_processes(resolved: "tree.Resolved", values: Mapping[str, Any], variables: Sequence[str]) -> list[str]:
    """`simulation.activeProcesses` of a draft's own init: the name the parameter tree gives each module that is
    on (its key holds a value, `tree.module_state`), then each derived process an output variable turns on
    (`on_if`: a regex the name matches, or a suffix it ends in). In the tree's order, once each."""
    names = [
        node.label
        for path, node in resolved.fields.items()
        if node.kind == "module" and tree.module_state(path, dict(values)) == "on"
    ]
    for item in resolved.derived:
        on_if = item.get("on_if") or {}
        pattern, suffixes = on_if.get("output_match"), on_if.get("output_suffix")
        if (pattern and any(re.search(pattern, v) for v in variables)) or (
            suffixes and any(v.endswith(tuple(suffixes)) for v in variables)
        ):
            names.append(item["name"])
    return list(dict.fromkeys(names))


def forcing_roles(parameters: Mapping[str, Any]) -> list[dict[str, str]]:
    """The roles of `simulation.inputVariables` a code-basis draft chose a dataset for (or forked one of), as the
    bare entries `derive_input_variables` fills: there is no base to take the other roles from."""
    forks, custom = _forked(parameters), parameters.get("custom_params") or {}
    return [{"role": role} for role, field in ROLE_FIELDS.items() if field in forks or custom.get(field)]


def compose_code_metadata(
    *,
    job: dict,
    about: dict[str, Any],
    snapshot_id: str,
    now: datetime,
    site_url: str,
    cores: int | None,
    code: CodeSnapshot,
    init: str,
    resolved: "tree.Resolved",
    values: Mapping[str, Any],
    dictionary: Mapping[str, Mapping[str, str]],
    facts: Mapping[str, DatasetFacts] | None = None,
    documents: Mapping[str, dict] | None = None,
    run: RunFacts | None = None,
) -> dict:
    """The `metadata.json` of a snapshot made from a code-basis draft (ADR 0050 section 6), from scratch:

    - `about`: what the person wrote (`validate_about`) and the fields the gateway sets, `datePublished` and
      `url`; **no `isBasedOn`**, the snapshot is not derived from another;
    - `simulation`: `init` the run's init file; `temporalCoverage` the draft's period; `outputVariables` the
      draft's own, each from the code version's variable dictionary (`dictionary`); `inputVariables` one entry
      per forcing role the draft chose a dataset for (`derive_input_variables`, from `facts`, the datasets of
      its model inputs); `activeProcesses` the modules its init has on and the processes its outputs turn on
      (`active_processes`, from `values`, the composed init); `spatialCoverage` and `resolution` those of the
      chosen network's `networks[]` entry in the model input that holds it (`documents`: id -> `metadata.json`);
      `recommendedCompute` the run's own measurement (`measured_entry`, `run_compute`: ADR 0048 section 4), or,
      when its peak memory was not recorded, the cores the job ran with and the time it took;
    - `uses`: `container` and `modelCode` of the code version (`code`), `modelInputs` the draft's list;
    - `runtime`: generated now, `execution` from the job (`_execution`).

    Raises `ComposeError` for an `about` that fails the spec, an output variable the dictionary lacks, a draft
    that chose no forcing dataset or no network, a network its model input does not describe, a run whose
    time is not known, and a result the generated `OpenGHMSnapshotMetadata` does not accept."""
    validated = validate_about(about)
    parameters = job.get("parameters") or {}
    inputs = list(job.get("model_input_ids") or [])
    problem = lambda field, message: ComposeError([{"field": field, "message": message}])  # noqa: E731

    # A draft that lists none runs on the tree's own `Output_vars` (`compose.compose` writes it), so that is what
    # the snapshot records: refusing it here would only be known after the run.
    listed = parameters.get("variables") or str(values.get("Output_vars") or "").split()
    daily = list(dict.fromkeys(listed))
    monthly = [n for n in dict.fromkeys(str(values.get("Output_vars_m") or "").split()) if n not in daily]
    asked = [*daily, *monthly]
    lacking = [name for name in asked if name not in dictionary]
    if not asked or lacking:
        raise problem(
            "simulation.outputVariables",
            f"WBM {code.version} has no description of {', '.join(lacking)}, so it cannot be published as an "
            "output variable." if lacking else "The draft lists no output variable.",
        )
    start, end = parameters.get("temporal_range_start"), parameters.get("temporal_range_end")
    if not (start and end):
        raise problem("simulation.temporalCoverage", "The draft has no run period.")

    roles = forcing_roles(parameters)
    input_variables = derive_input_variables(roles, parameters, facts or {}) if roles else []
    if not input_variables:
        raise problem("simulation.inputVariables", "The draft chose no forcing dataset, so the forcing cannot be recorded.")

    chosen_network = (parameters.get("custom_params") or {}).get("Network")
    entry = network_entry(chosen_network, inputs, documents or {}) if chosen_network else None
    coverage, resolution = (entry or {}).get("spatialCoverage"), (entry or {}).get("resolution")
    if not coverage or not resolution:
        raise problem(
            "simulation.spatialCoverage",
            f"The river network {(chosen_network or 'of this draft').rsplit('/', 1)[-1]} does not state its spatial "
            "coverage and resolution in its model input (networks[] of metadata.json), so a snapshot on it "
            "cannot be published until the model input says them.",
        )

    execution = _execution(job, cores)
    measured = measured_entry(job, execution, cores, run)
    if measured is not None:
        compute = run_compute({}, measured, run.first if run else True, (job.get("submit_script") or {}).get("walltime"))
    elif cores and execution["elapsedWalltime"] != "unknown":
        compute = {"cores": cores, "walltime": execution["elapsedWalltime"]}
    else:
        raise problem(
            "simulation.recommendedCompute",
            "The run's cores and time are not known, so what it needed cannot be recorded.",
        )

    document: dict[str, Any] = {
        "$schema": SCHEMA_URL,
        "id": snapshot_id,
        "slug": slugify(validated.get("name", ""), snapshot_id),
        "about": {
            key: value
            for key, value in (
                ("name", validated.get("name")),
                ("description", validated.get("description")),
                ("datePublished", now.astimezone(timezone.utc).date().isoformat()),
                ("tags", validated.get("tags")),
                ("creator", validated.get("creator")),
                ("license", validated.get("license")),
                ("keywords", validated.get("keywords")),
                ("url", canonical_url(site_url, snapshot_id)),
                ("relatedLink", validated.get("relatedLink")),
            )
            if value is not None
        },
        "simulation": {
            "init": init,
            "spatialCoverage": copy.deepcopy(coverage),
            "resolution": copy.deepcopy(resolution),
            "temporalCoverage": {"start": start, "end": end},
            "inputVariables": input_variables,
            "activeProcesses": active_processes(resolved, values, asked),
            "outputVariables": [_output_variable(dictionary[name], name in monthly) for name in asked],
            "recommendedCompute": compute,
        },
        "uses": {
            "container": dict(code.container),
            "modelCode": {"name": code.name, "version": code.version, "treeHash": code.tree_hash},
            "modelInputs": [{"id": i} for i in inputs],
        },
        "runtime": {"generatedAt": _iso(now), "execution": execution},
    }
    try:
        OpenGHMSnapshotMetadata.model_validate(document)
    except ValidationError as exc:
        raise ComposeError(_errors(exc)) from exc
    return document


#: The init key of the field that drives each role of `simulation.inputVariables`
#: (docs/reference/metadata-format.md, "Forcing roles"; a block-level key names its primary dataset).
ROLE_FIELDS: dict[str, str] = {
    "precipitation": "MT_Precip.Primary",
    "precipitationFraction": "precipFraction",
    "airTemperature": "MT_airT.Primary",
    "windU": "MT_windU.Primary",
    "windV": "MT_windV.Primary",
    "cloudFraction": "MT_cloudFr.Primary",
    "humidity": "MT_humidity.Primary",
    "albedo": "MT_albedo.Primary",
    "leafAreaIndex": "MT_LAI",
}


@dataclass(frozen=True)
class DatasetFacts:
    """What `inputVariables` records of a dataset: the `Code_Name` of the descriptor the run reads, and the name
    and unit its model input's metadata gives it (None when it gives none)."""

    code: str
    name: str | None = None
    unit: str | None = None


def _forked(parameters: Mapping[str, Any]) -> dict[str, Mapping[str, Any]]:
    return {f["path"]: f for f in parameters.get("forks") or () if isinstance(f, Mapping) and f.get("path")}


def touched_paths(base_variables: Sequence[Mapping[str, Any]], parameters: Mapping[str, Any]) -> list[str]:
    """The dataset paths (as a run init writes them) whose facts `derive_input_variables` needs: for each role of the
    base whose field the draft changed or forked, the dataset chosen for it, or the original of its fork."""
    forks, custom = _forked(parameters), parameters.get("custom_params") or {}
    paths: list[str] = []
    for variable in base_variables:
        field = ROLE_FIELDS.get(variable.get("role"))
        if field in forks:
            paths.append(forks[field]["original"])
        elif custom.get(field):  # '' removes the key: no dataset to describe
            paths.append(custom[field])
    return paths


def derive_input_variables(
    base_variables: Sequence[Mapping[str, Any]],
    parameters: Mapping[str, Any],
    facts: Mapping[str, DatasetFacts],
) -> list[dict[str, Any]]:
    """`simulation.inputVariables` for a draft (ADR 0046 section 4): the base's entries, and for every role whose
    field the draft changed (`custom_params`) or forked, a derived one: `dataset` the `Code_Name` of the file
    the run reads (a fork's rewritten `<basename>__<8 hex>`, else the chosen descriptor's own), `fullName` and
    `unit` from the dataset's model-input entry; a fork's `Units`, when it sets one, is the unit. A role the
    draft did not touch is the base's, as is a forked role whose dataset the draft did not choose and whose entry is
    not described (its name and unit are still the base's). Raises `ComposeError` for a chosen dataset that
    was not described."""
    forks, custom = _forked(parameters), parameters.get("custom_params") or {}
    out: list[dict[str, Any]] = []
    for variable in base_variables:
        field = ROLE_FIELDS.get(variable.get("role"))
        fork, chosen = forks.get(field), custom.get(field)
        if field is None or (fork is None and chosen is None):
            out.append(copy.deepcopy(dict(variable)))
            continue
        if fork is None and chosen == "":
            continue  # the draft removed the key: the run reads no dataset for this role
        original = fork["original"] if fork is not None else chosen
        found = facts.get(original)
        if found is None and chosen is not None:
            raise ComposeError(
                [
                    {
                        "field": "simulation.inputVariables",
                        "message": f"The dataset chosen for {field} ({original}) is not described by any of "
                        "the draft's model inputs, so the forcing cannot be recorded.",
                    }
                ]
            )
        entry: dict[str, Any] = {"role": variable["role"]}
        if fork is not None:
            copy_name = wbm_forks.copy_path(original, fork.get("set") or {})
            entry["dataset"] = copy_name.rsplit("/", 1)[-1].removesuffix(".init")
        else:
            entry["dataset"] = found.code
        keep_base = found is None  # a fork of the base's own dataset, not described: its words stay
        full_name = variable.get("fullName") if keep_base else found.name
        unit = (fork.get("set") or {}).get("Units") if fork is not None else None
        unit = unit or (variable.get("unit") if keep_base else found.unit)
        if full_name:
            entry["fullName"] = full_name
        if unit:
            entry["unit"] = unit
        out.append(entry)
    return out


def network_entry(path: str, model_input_ids: Sequence[str], documents: Mapping[str, dict]) -> dict | None:
    """The `networks[]` entry of the model input (the first of `model_input_ids` that lists it) for the river network
    file at the container path `path`, or None when no listed input has one. `documents` is id -> `metadata.json`."""
    for mi_id in model_input_ids:
        location = model_input.locate(model_input.Source("", (mi_id,)), path)
        if location is None:
            continue
        for entry in (documents.get(mi_id) or {}).get("networks") or []:
            if isinstance(entry, dict) and entry.get("file") == location.path:
                return entry
    return None


async def read_facts(
    paths: Sequence[str], model_input_ids: Sequence[str], documents: Mapping[str, dict]
) -> dict[str, DatasetFacts]:
    """The `DatasetFacts` of each dataset path, found in the metadata `documents` of the run's model inputs (id ->
    `metadata.json`, the catalogue's) in list order, its `Code_Name` read from the descriptor in the bucket. A path
    no listed input describes, or a descriptor that cannot be read, is left out: `derive_input_variables` then
    refuses a chosen dataset and keeps the base's words for a fork of its own."""
    found: dict[str, DatasetFacts] = {}
    for path in dict.fromkeys(paths):
        for mi_id in model_input_ids:
            entries = [
                e for e in (documents.get(mi_id) or {}).get("datasets") or [] if isinstance(e, dict)
            ]
            entry = next(
                (
                    e
                    for e in entries
                    if isinstance(e.get("init"), str)
                    and wbm_choices.same_dataset_path(
                        model_input.container_path(model_input.Location("model-inputs", mi_id, e["init"])) or "",
                        path,
                    )
                ),
                None,
            )
            if entry is None:
                continue
            code = str(entry.get("code") or "")
            try:
                init = await model_input.read_init(model_input.Location("model-inputs", mi_id, entry["init"]))
            except model_input.ModelInputError:
                pass  # the metadata's own code stands
            else:
                code = init.get("Code_Name") or code
            if code:
                found[path] = DatasetFacts(code, entry.get("name") or None, entry.get("unit") or None)
            break
    return found


def metadata_text(metadata: dict) -> str:
    """The bytes written to the job's `--metadata` file. The same dict always
    gives the same text, which is what a retry that reuses the stored document
    relies on."""
    return json.dumps(metadata, indent=2) + "\n"


# ---------------------------------------------------------------------------
# Whether a draft can be published
# ---------------------------------------------------------------------------

PublishRefusal = Literal[
    "not_completed",
    "run_failed",
    "answered_by_published",
    "publishing",
    "already_published",
]

#: The sentence for each reason a draft cannot be published, which the route
#: answers 409 `not_publishable` with.
REFUSAL_MESSAGE: dict[str, str] = {
    "not_completed": "Only a snapshot draft whose simulation has completed can be published as a snapshot.",
    "run_failed": "This snapshot draft's simulation did not succeed, so there is no output to publish.",
    "answered_by_published": (
        "The snapshot this draft is based on already holds this draft's results, so there is "
        "nothing new to publish."
    ),
    "publishing": "This snapshot draft is being published right now.",
    "already_published": "This snapshot draft has already been published as a snapshot.",
}


def publish_refusal(doc: dict) -> PublishRefusal | None:
    """Why `doc` (a job document) cannot be published, or None when it can.
    Publishable means: status `COMPLETED`, no `failure`, not a draft a published
    snapshot answered, and no `publish` or one that `failed`.

    A draft a published snapshot answers is never run (ADR 0029), so it stays a
    DRAFT, and the submit that refused it left `last_submit_error.code ==
    "answered_by_published"` on it: that is how it is marked, and it is checked
    first so such a draft says why and not only that it is a draft. A rerun that
    completed (`rerun: true`) carries no such mark: it ran, and it is publishable.
    """
    if (doc.get("last_submit_error") or {}).get("code") == "answered_by_published":
        return "answered_by_published"
    if doc.get("status") in ("FAILED", "CANCELLED") or doc.get("failure"):
        return "run_failed"
    if doc.get("status") != "COMPLETED":
        return "not_completed"
    state = (doc.get("publish") or {}).get("state")
    if state == "publishing":
        return "publishing"
    if state == "published":
        return "already_published"
    return None


# ---------------------------------------------------------------------------
# The job's body
# ---------------------------------------------------------------------------

#: The program the EXIT trap feeds to the toolkit venv's Python, as a quoted
#: heredoc (Python 3.9 on Anvil: stdlib only, no `X | Y` annotations). Its inputs
#: are environment variables the body exports (`OG_*`), never interpolated text.
#: The record it writes, which only the backend reads (`classify_publish`)::
#:
#:     {
#:       "schema": 1,
#:       "snapshot_id": "<64 hex>", "toolkit_commit": "...", "host": "...",
#:       "slurm_job_id": "... or null",
#:       "started_at": "ISO-8601 UTC", "ended_at": "ISO-8601 UTC",
#:       "signal": "TERM" | "INT" | "HUP" | null,
#:       "exit_code": 0..255 | null,      # `openghm snapshot publish`'s; null when it was interrupted
#:       "stderr_tail": ["last 40 lines of its stderr, each cut at 500", "..."]
#:     }
_OUTCOME_PY = r'''import json, os, socket, sys, tempfile
from collections import deque
from datetime import datetime, timezone

E = os.environ

tail = deque(maxlen=40)
try:
    with open(E["OG_STDERR"], errors="replace") as f:
        for line in f:
            tail.append(line.rstrip("\n")[:500])
except OSError:
    pass

rc = E.get("OG_RC", "")
record = {
    "schema": 1,
    "snapshot_id": E["OG_SNAPSHOT_ID"],
    "toolkit_commit": E["OG_COMMIT"],
    "host": socket.gethostname(),
    "slurm_job_id": E.get("SLURM_JOB_ID") or None,
    "started_at": E["OG_STARTED"],
    "ended_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "signal": E.get("OG_SIGNAL") or None,
    "exit_code": int(rc) if rc.isdigit() else None,
    "stderr_tail": list(tail),
}
dest = E.get("SLURM_SUBMIT_DIR") or os.getcwd()
fd, tmp = tempfile.mkstemp(dir=dest, prefix=".publish-outcome.", suffix=".tmp")
with os.fdopen(fd, "w") as f:
    json.dump(record, f)
    f.flush()
    os.fsync(f.fileno())
os.replace(tmp, os.path.join(dest, "publish-outcome.json"))
print("publish outcome: exit " + (rc or "none"))
'''

# The EXIT trap. `$?` is read first. The record holds the toolkit's own exit
# code (`OG_RC`, empty until it returns: a TERM, INT or HUP trap runs once the
# foreground command is gone and leaves it empty, so the record says the
# publish was interrupted, not that it exited 0). The script then ends with that
# code, so SLURM's own exit code reads the same as the record. A record that
# could not be written is not a success, whatever the toolkit said.
_FINISH = """\
finish() {
  local status=$?
  set +e
  trap - EXIT
  if [ -s "$OG_STDERR" ]; then cat "$OG_STDERR" >&2; fi
  "$PY" - <<'PYEOF'
""" + _OUTCOME_PY + """PYEOF
  local verdict=$?
  if [ "$verdict" -ne 0 ]; then
    echo "openghm: publish-outcome.json was not written" >&2
  fi
  local code=$status
  if [ -n "$OG_RC" ]; then code=$OG_RC; fi
  if [ "$code" -ne 0 ]; then exit "$code"; fi
  if [ "$verdict" -ne 0 ]; then exit 4; fi
  exit 0
}"""


def _check_s3cfg(value: str) -> str:
    """An s3cmd config path as the toolkit takes it: absolute, or `~/` (which
    the toolkit expands on Anvil, as the job's user)."""
    if (
        not isinstance(value, str)
        or not (value.startswith("/") or value.startswith("~/"))
        or "\x00" in value
        or "\n" in value
    ):
        raise job_script.SubmitInputError(f"ANVIL_S3CFG must be an absolute path or ~/... (got {value!r})")
    return value


def render_publish_body(
    *,
    snapshot_id: str,
    openghm_home: str,
    work_dir: str,
    metadata_path: str,
    s3cfg: str,
) -> str:
    """The publish job's bash body: `openghm snapshot publish <work_dir>
    --metadata <metadata_path> --id <snapshot_id> --s3cfg <s3cfg>`, then the EXIT
    trap's record (`OUTCOME_PY`). `work_dir` is the draft's run directory, the
    one `sim run` wrote. Raises `SubmitInputError` for an id or path that is not
    safe to render: every value is checked and `shlex.quote`d.

    The toolkit's stderr goes to a file in slurmly's job directory so the trap can
    read its end; the trap prints it to the job's stderr afterwards. The body
    does not stop at a failing command (`set +e`, slurmly's header sets `-e`): the
    trap records the toolkit's code in every case.

    Unlike a simulation job (`job_script.render_job_body`), this body leaves
    SLURM's requeue on: a rerun of `openghm snapshot publish` is idempotent (each
    key that is absent is written, one with the same bytes is skipped, one with
    other bytes stops it; `metadata.json` goes last), so a job requeued after a
    node failure finishes the publish rather than damaging it.
    """
    if not _SNAPSHOT_ID_RE.match(snapshot_id or ""):
        raise job_script.SubmitInputError(f"snapshot id {snapshot_id!r} is not 64 lowercase hex")
    home = job_script._check_abs_path("ANVIL_OPENGHM_HOME", openghm_home)
    openghm, _ = job_script.toolkit_paths(home)
    commit = job_script.toolkit_commit(home)
    work = job_script._check_abs_path("work directory", work_dir)
    metadata = job_script._check_abs_path("metadata file", metadata_path)
    for kind, path in (("work directory", work), ("metadata file", metadata)):
        if ".." in path.split("/"):
            raise job_script.SubmitInputError(f"The {kind} must not contain '..' (got {path!r})")
    cfg = _check_s3cfg(s3cfg)

    return "\n".join(
        [
            "set +e",
            f"OPENGHM={shlex.quote(openghm)}",
            f"PY={shlex.quote(home + '/venv/bin/python')}",
            f"export OG_SNAPSHOT_ID={snapshot_id} OG_COMMIT={commit}",
            "OG_STARTED=$(date -u +%Y-%m-%dT%H:%M:%SZ)",
            "OG_RC= OG_SIGNAL=",
            'OG_STDERR="${SLURM_SUBMIT_DIR:-$PWD}/publish-stderr.log"',
            "export OG_STARTED OG_RC OG_SIGNAL OG_STDERR",
            _FINISH,
            "trap finish EXIT",
            "trap 'OG_SIGNAL=TERM; exit 143' TERM",
            "trap 'OG_SIGNAL=INT; exit 130' INT",
            "trap 'OG_SIGNAL=HUP; exit 129' HUP",
            ': > "$OG_STDERR"',
            f'echo "openghm $("$OPENGHM" --version) commit {commit}"',
            f'"$OPENGHM" snapshot publish {shlex.quote(work)} --metadata {shlex.quote(metadata)} '
            f'--id {snapshot_id} --s3cfg {shlex.quote(cfg)} 2>"$OG_STDERR"',
            "OG_RC=$?",
        ]
    )


def metadata_path_of(remote_job_dir: str) -> str:
    """Where the run's slurmly directory holds the publish's `--metadata` file."""
    return posixpath.join(remote_job_dir, METADATA_NAME)


# ---------------------------------------------------------------------------
# The verdict
# ---------------------------------------------------------------------------

# What each exit code of `openghm snapshot publish` means for the owner, from
# the toolkit's own table. `edit`: nothing was written for the document that was
# refused, so a new `about` may be composed (the toolkit checks before it
# writes). `none`: another try with the same bytes fails the same way until an
# administrator has changed something. `same`: a retry resumes where this one
# stopped (the toolkit reads each key before it writes it).
_BY_EXIT: dict[int, tuple[PublishFailureCause, PublishRetry]] = {
    2: ("publish_bad_input", "edit"),
    3: ("publish_output_incomplete", "none"),
    4: ("publish_conflict", "none"),
    5: ("publish_setup", "none"),
    6: ("publish_upload_failed", "same"),
    7: ("publish_verify_failed", "same"),
    8: ("publish_input_changed", "none"),
}

#: What happened, per cause, in a sentence that stands alone: the card shows it
#: under a headline that names the cause (the frontend's `PUBLISH_FAILURE_COPY`)
#: and above the line that says what to do (`PUBLISH_RETRY_COPY`), so it is the
#: detail, says whether anything was uploaded where that matters, and tells the
#: owner nothing to do. The toolkit's stderr is logged by the sweep and never put
#: in one.
MESSAGE: dict[str, str] = {
    "publish_bad_input": (
        "The checks run before the upload refused this snapshot's description or this "
        "simulation's files, so nothing was uploaded."
    ),
    "publish_output_incomplete": (
        "This simulation's output does not hold every year and variable the snapshot draft "
        "asked for, or it holds an empty file, so nothing was uploaded."
    ),
    "publish_conflict": (
        "A file of this snapshot is already in the repository with different contents. A "
        "published file is never overwritten, so the publish stopped before it replaced anything."
    ),
    "publish_setup": (
        "The gateway's storage credentials or the s3cmd tool are missing on Anvil, so nothing "
        "was uploaded."
    ),
    "publish_upload_failed": (
        "An upload to the repository's storage failed part way. What was already uploaded is kept."
    ),
    "publish_verify_failed": (
        "Every file was uploaded, but the check afterwards found one that is missing, not "
        "public or the wrong size, so the snapshot is not published."
    ),
    "publish_input_changed": (
        "The files of the model inputs in the cache on Anvil are not all the published ones, so this "
        "simulation may have read a changed file. Nothing was uploaded. A new simulation downloads "
        "the published files again."
    ),
    "publish_job_failed": (
        "The publish job ended without reporting a result. What it had already uploaded is kept."
    ),
    "publish_submit_interrupted": (
        "The gateway never learned what Anvil answered when it submitted the publish job, so "
        "it does not know whether the job started. One that did start is harmless: it skips "
        "what is already uploaded."
    ),
    "anvil_not_configured": (
        "The gateway's connection to Anvil is not configured, so the publish job was never "
        "submitted and nothing was uploaded."
    ),
    "anvil_unreachable": (
        "The gateway could not reach Anvil while it submitted the publish job, so it does not "
        "know whether the job started. One that did start is harmless: it skips what is "
        "already uploaded."
    ),
    "internal_error": (
        "The gateway hit an unexpected problem while it submitted the publish job, so it does "
        "not know whether the job started. One that did start is harmless: it skips what is "
        "already uploaded."
    ),
}
_TIMED_OUT = (
    "The publish job hit its time limit on Anvil before it finished. What it had already "
    "uploaded is kept."
)
_CANCELLED = (
    "The publish job was cancelled on Anvil, not from OpenGHM. What it had already uploaded "
    "is kept."
)

# SLURM states that mean the job did not exit by itself: whatever its record
# says is not the result of a publish that ran to its end.
_KILLED = {"CANCELLED", "TIMEOUT", "OUT_OF_MEMORY", "NODE_FAIL", "BOOT_FAIL", "PREEMPTED", "DEADLINE", "REVOKED"}
_EXITED = {"COMPLETED", "FAILED", "SPECIAL_EXIT", ""}


@dataclass(frozen=True)
class PublishVerdict:
    """`published`, or `failed` with its `PublishFailure`."""

    state: Literal["published", "failed"]
    failure: PublishFailure | None = None


def failure(cause: PublishFailureCause, retry: PublishRetry, message: str | None = None, **extra) -> PublishFailure:
    """A `PublishFailure` whose message is the cause's own, unless one is given."""
    return PublishFailure(cause=cause, message=message or MESSAGE[cause], retry=retry, **extra)


def exit_code_of(outcome: dict | None, snapshot_id: str) -> int | None:
    """The toolkit's exit code in the job's record, or None when there is no
    usable one: no record, a record of the wrong shape, one for another
    snapshot, an interrupted publish (`exit_code` null, a `signal`)."""
    if not isinstance(outcome, dict) or outcome.get("snapshot_id") != snapshot_id:
        return None
    code = outcome.get("exit_code")
    if isinstance(code, bool) or not isinstance(code, int) or outcome.get("signal"):
        return None
    return code


def classify_publish(*, slurm_state: str | None, outcome: dict | None, snapshot_id: str) -> PublishVerdict:
    """The one place a publish's cause is named. `slurm_state` is SLURM's raw
    state, or None for a job it has forgotten; `outcome` is `publish-outcome.json`
    as read, or None.

    SLURM's own kills come first (`TIMEOUT`, `CANCELLED`, `NODE_FAIL` and kin: the
    script did not end by itself), then the record's exit code: 0 is `published`,
    2 to 7 are the toolkit's own refusals (`_BY_EXIT`). No record, a record
    without a code and any other code are `publish_job_failed`, `retry: "same"`.
    Total: it never raises.
    """
    head = slurm_state_head(slurm_state)
    if head in _KILLED:
        message = _TIMED_OUT if head == "TIMEOUT" else _CANCELLED if head == "CANCELLED" else None
        return PublishVerdict("failed", failure("publish_job_failed", "same", message))
    code = exit_code_of(outcome, snapshot_id) if head in _EXITED else None
    if code == 0:
        return PublishVerdict("published")
    if code in _BY_EXIT:
        cause, retry = _BY_EXIT[code]
        return PublishVerdict("failed", failure(cause, retry, exit_code=code))
    return PublishVerdict("failed", failure("publish_job_failed", "same", exit_code=code))


def stderr_tail_of(outcome: dict | None) -> str:
    """The end of the toolkit's stderr in the job's record, for the log (never
    for a message)."""
    lines = outcome.get("stderr_tail") if isinstance(outcome, dict) else None
    return "\n".join(str(line) for line in lines) if isinstance(lines, list) else ""
