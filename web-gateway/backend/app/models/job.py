"""Pydantic models for HPC job submission, status tracking, and API contracts.

A *snapshot draft* (mission 2026-09-20-simulations) is this same document, one
shape with a status rather than a second collection: a "DRAFT" status
precedes the existing SLURM lifecycle, and the routes in
`app/api/v1/jobs.py` — not a separate model — enforce which fields may
change once a draft has moved past it (spec.md's "Two entities, not
three").
"""

import math
import re
import unicodedata
from datetime import date, datetime, timedelta, timezone
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, SerializeAsAny, StringConstraints, create_model, field_validator

from app.core.public_text import public_reason
from app.models.generated.snapshot import OpenGHMCitationBlock
from app.models.partial import _partial_model
from app.models.text import BIDI_CONTROLS

JobStatus = Literal[
    "DRAFT",
    "PENDING",
    "SUBMITTED",
    "RUNNING",
    "COMPLETING",
    "COMPLETED",
    "FAILED",
    "CANCELLED",
]

#: A snapshot draft's `about` block, editable one field at a time while it is a
#: draft — derived from the generated `OpenGHMCitationBlock` (rule 4) rather
#: than hand-restated, the way the abandoned snapshot-drafts mission's
#: `PartialSnapshotMetadata` was for the whole document. Only `about` needs
#: this here: `JobParameters` below is already the gateway's own model, not
#: a spec block, so it has no generated counterpart to derive from.
PartialAbout = _partial_model(OpenGHMCitationBlock)

#: The fields of `about` a person writes when they publish a snapshot draft
#: (ADR 0031): derived from the generated `OpenGHMCitationBlock` (rule 4), minus
#: the three the gateway sets itself (`datePublished`, `url`, `isBasedOn`).
#: `extra="forbid"`: a field the form has no business sending is an error, not
#: silently dropped (the three the gateway sets are dropped by the route first).
GATEWAY_SET_ABOUT_FIELDS = ("datePublished", "url", "isBasedOn")
PublishAbout = create_model(
    "PublishAbout",
    __config__=ConfigDict(extra="forbid"),
    **{
        name: (field.annotation, field)
        for name, field in OpenGHMCitationBlock.model_fields.items()
        if name not in GATEWAY_SET_ABOUT_FIELDS
    },
)

TERMINAL_STATUSES: set[str] = {"COMPLETED", "FAILED", "CANCELLED"}
#: Statuses that count against `JOB_MAX_ACTIVE_PER_USER` and that the
#: `status=ACTIVE` list filter and the stats "running" count select.
ACTIVE_STATUSES: list[str] = ["PENDING", "SUBMITTED", "RUNNING", "COMPLETING"]
CANCELLABLE_STATUSES: set[str] = {"PENDING", "SUBMITTED", "RUNNING", "COMPLETING"}

#: Why a job ended the way it did (ADR 0026). Named in one place only,
#: `app.services.job_verdict.classify`. Mirrored by `FailureCause` in the
#: frontend's lib/jobs/types.ts (rule 4).
FailureCause = Literal[
    "fetch_failed",
    "gateway_setup",
    "run_refused",
    "wbm_error",
    "post_processing_failed",
    "wbm_silent_failure",
    "run_state_incomplete",
    "run_incomplete",
    "timeout",
    "out_of_memory",
    "node_failure",
    "continuation_failed",
    "cancelled_by_user",
    "cancelled_by_system",
    "lost",
    "outcome_missing",
]

#: Where a publish (ADR 0031) is. `failed` is not final: `PublishFailure.retry` says
#: whether the owner can try again. Mirrored by the frontend's lib/jobs/types.ts (rule 4).
PublishState = Literal["publishing", "published", "failed"]

#: What a failed publish allows: `same` publishes again under the stored
#: metadata, `edit` composes it again from a new `about` (nothing was written
#: for the old one), `none` has no retry for the owner: an administrator looks.
PublishRetry = Literal["same", "edit", "none"]

#: Why a publish failed (`app.services.publish`, the only place one is named).
#: The first eight are the sweep's verdict on the job: the toolkit's exit codes
#: 2 to 8, then no usable record, then a submit that was lost. The last four are
#: the submit's own refusals, spelled as the 5xx the route answered with.
PublishFailureCause = Literal[
    "publish_bad_input",
    "publish_output_incomplete",
    "publish_conflict",
    "publish_setup",
    "publish_upload_failed",
    "publish_verify_failed",
    "publish_input_changed",
    "publish_job_failed",
    "publish_submit_interrupted",
    "anvil_not_configured",
    "anvil_unreachable",
    "sbatch_rejected",
    "internal_error",
]

#: Where a draft's test run (ADR 0057) is. Mirrored by the frontend's lib/jobs/types.ts (rule 4).
TestRunState = Literal["testing", "passed", "failed", "cancelled"]

#: `purged`: Anvil's 30-day scratch purge removed the work directory (ADR 0026). `expired`: the gateway
#: removed the run's directories itself, `RUN_RETENTION_DAYS` after it ended (ADR 0058).
FilesState = Literal["present", "purged", "expired"]

#: The three states `app.api.v1.jobs._resolve_model_input` can produce
#: for "which model inputs does this snapshot draft use" — distinguished at the
#: source rather than reconstructed in the UI (mission 2026-09-21, plan.md):
#:   - "chosen": the snapshot draft carries its own `model_input_ids` list (ADR 0046:
#:     the base's inputs, with the ones a choice added or a replacement swapped in).
#:   - "inherited": no list; every id of the base snapshot's
#:     `uses.modelInputs` resolves to a `model_inputs` catalogue entry.
#:   - "inherited-missing": no list; one of them is not in the catalogue.
ModelInputState = Literal["inherited", "chosen", "inherited-missing"]


# --- Nested value objects ---


class SnapshotBasis(BaseModel):
    """A draft that starts from a published snapshot: `id` is the catalogue id."""

    kind: Literal["snapshot"] = "snapshot"
    id: str


class CodeBasis(BaseModel):
    """A draft that starts from a WBM code version and nothing else (ADR 0050): the name and version of
    the manifest entry (`wbm-code/manifest.json`). It names a version, never a tree hash: the draft pins
    the code when it runs (rule 2)."""

    kind: Literal["code"] = "code"
    name: str
    version: str


#: What a draft starts from. Fixed when the draft is created. A draft stored before this field has none and
#: is a snapshot basis on its `dataset_id` (`app.services.draft_basis.basis_of`).
JobBasis = Annotated[SnapshotBasis | CodeBasis, Field(discriminator="kind")]


class SpatialDomain(BaseModel):
    """Optional bounding-box subset for the simulation. Never NaN or infinite: neither
    survives JSON, and a draft holding one could not be read back."""

    model_config = ConfigDict(allow_inf_nan=False)

    north: float
    south: float
    east: float
    west: float


class SpatialDomainInput(SpatialDomain):
    """A bounding box as a request sends it: latitudes within [-90, 90] and longitudes within
    [-180, 180]. `west` may be greater than `east` (a box across the antimeridian). A stored box
    is read as `SpatialDomain`, which holds no range, so one saved before this still reads."""

    north: float = Field(ge=-90, le=90)
    south: float = Field(ge=-90, le=90)
    east: float = Field(ge=-180, le=180)
    west: float = Field(ge=-180, le=180)


class DatasetFork(BaseModel):
    """A dataset descriptor (a data `.init`) a draft edits as its own copy (ADR 0039): the field it
    serves, the original, and the values it sets. The gateway keeps the edit and never the file; a
    submit names the copy (`app.wbm_init.forks.copy_path`) and the run's toolkit makes it."""

    #: The init key path of the field (or module) that reads the dataset: `MT_Precip.Primary`.
    path: str
    #: The data init the field reads, as a run init writes it: `/wbm/data_init/climate/x.init`.
    original: str
    #: `Var_Scale`, `Var_Offset` and `Units` to set, as text. Empty: the copy only repairs the
    #: original (its `Code_Name` and a non-ASCII byte).
    set: dict[str, str] = Field(default_factory=dict)

    @field_validator("set")
    @classmethod
    def _v_units_trimmed(cls, v: dict[str, str]) -> dict[str, str]:
        # `Units` is text a person types: the spaces round it are not part of the unit, and the same
        # unit with and without them must be one edit (one copy name, one comparison with the original).
        units = v.get("Units")
        return {**v, "Units": units.strip()} if isinstance(units, str) else v


class JobParameters(BaseModel):
    """User-configured run parameters."""

    model_config = ConfigDict(allow_inf_nan=False)

    temporal_range_start: str = Field(..., description="ISO date, e.g. 2000-01-01")
    temporal_range_end: str = Field(..., description="ISO date, e.g. 2010-12-31")
    spatial_domain: SpatialDomain | None = None
    variables: list[str] = Field(default_factory=list, description="Output variables")
    custom_params: dict[str, str] | None = None
    #: Datasets the draft edits as its own copy, at most one per field (ADR 0039); `None` is none.
    forks: list[DatasetFork] | None = None
    #: What to ask of WBM's post-processing: `"standard"` daily, monthly and yearly
    #: output only, `"climatology"` also the climatologies; `None` is the snapshot's
    #: own (the init is left as published). A draft stored before this field has none.
    post_processing: Literal["standard", "climatology"] | None = None


_DATE_TEXT = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", re.ASCII)


def is_run_date(value: str) -> bool:
    """Whether `value` is a real calendar date written `YYYY-MM-DD` in ASCII digits, no
    whitespace and no time. The one rule for a run period's ends."""
    if not _DATE_TEXT.fullmatch(value):
        return False
    try:
        date.fromisoformat(value)
    except ValueError:
        return False
    return True


class JobParametersInput(JobParameters):
    """`JobParameters` as a request sends them (a PATCH or the checks), held to more than a
    stored draft is, so a draft saved before a rule still reads. A run period's end is empty
    (a draft not yet filled in; `null` is the same) or a real `YYYY-MM-DD` date. Their order is
    not judged here: a draft may be incomplete, and the checks say when the end is before the start."""

    temporal_range_start: str = Field(..., description="ISO date, e.g. 2000-01-01, or empty")
    temporal_range_end: str = Field(..., description="ISO date, e.g. 2010-12-31, or empty")
    spatial_domain: SpatialDomainInput | None = None

    @field_validator("custom_params")
    @classmethod
    def _v_custom_params_size(cls, v: dict[str, str] | None) -> dict[str, str] | None:
        """Refused before any key is looked up: a request too big to be a draft's is not echoed back."""
        if v is None:
            return v
        if len(v) > MAX_CUSTOM_PARAMS:
            raise ValueError(f"custom_params holds at most {MAX_CUSTOM_PARAMS} parameters")
        if any(len(k) > MAX_CUSTOM_PARAM_KEY_LENGTH for k in v):
            raise ValueError(f"a custom parameter's name is at most {MAX_CUSTOM_PARAM_KEY_LENGTH} characters")
        return v

    @field_validator("temporal_range_start", "temporal_range_end", mode="before")
    @classmethod
    def _v_date(cls, v: Any) -> Any:
        if v is None:
            return ""
        if isinstance(v, str) and v != "" and not is_run_date(v):
            raise ValueError("must be empty or a date written YYYY-MM-DD")
        return v


_POST_PROCESSING_CHOICES = ("standard", "climatology")

#: How many custom parameters a request may carry, and how long a key may be: the tree has a few hundred
#: fields, so more is not a draft's, and a refusal names its keys, so they must stay short enough to echo.
MAX_CUSTOM_PARAMS = 500
MAX_CUSTOM_PARAM_KEY_LENGTH = 200


def read_stored_parameters(raw: Any) -> Any:
    """A stored draft's `parameters` as `JobParameters` should read them: a
    `post_processing` that is not one of the two choices (a hand-edited document,
    a value a later version retired) is read as unset, the snapshot's own, rather
    than failing every read of the draft. A `spatial_domain` that holds a value that is
    not a finite number (NaN, saved before requests were held to finite ones) is read as
    unset, so the draft still lists. A request is not read through this: it is
    held to the two literals. Anything that is not a dict passes through."""
    if not isinstance(raw, dict):
        return raw
    if raw.get("post_processing") not in (None, *_POST_PROCESSING_CHOICES):
        raw = {**raw, "post_processing": None}
    domain = raw.get("spatial_domain")
    if domain is not None and not (
        isinstance(domain, dict)
        and all(
            isinstance(domain.get(k), (int, float))
            and not isinstance(domain.get(k), bool)
            and math.isfinite(domain[k])
            for k in ("north", "south", "east", "west")
        )
    ):
        raw = {**raw, "spatial_domain": None}
    return raw


class SlurmConfig(BaseModel):
    """What a draft asks SLURM for: the cores, or unset for the snapshot's own
    `simulation.recommendedCompute`. The walltime is never the user's: it is
    always the snapshot's recommendation with headroom
    (`app.services.slurm.resolve_compute`). The account and partition are the
    gateway's (settings). A stored draft that still holds a `walltime` loads, and
    the value is ignored (the model drops fields it does not declare)."""

    cores: int | None = None


#: Bounds for `SlurmConfigUpdate`, and the cap on the walltime a submit asks
#: for (`job_script.with_headroom`): 128 cores and 96 hours per job
#: on the `shared` partition. Checked on Anvil on 2026-10-02 with `scontrol show
#: partition shared` (QoS=part-shared), `sacctmgr show qos` (part-shared
#: MaxWall=4-00:00:00) and `sinfo` (128 CPUs per node); the gateway's account
#: `ees260008` may use only the `cpu` QOS. Longer QOSes exist on the cluster
#: (`wholenode-long` 10 days, `longwalltime` 30 days) but are not granted to
#: this account. The same day a request for 167:15:00 was refused by SLURM
#: with `QOSMaxWallDurationPerJobLimit`. SLURM stays the authority: a request
#: it refuses comes back as `sbatch_rejected` with its own message
#: (`sbatch_refusal.explain`).
MAX_CORES = 128
MAX_WALLTIME_SECONDS = 96 * 3600

#: The gateway's own limit on one simulation's run time, decided 2026-10-19: two
#: weeks. A draft whose estimated run time (`job_script.estimated_run_seconds`,
#: the snapshot's recommendation without headroom) is over it is refused at
#: submit (`run_over_limit`). Mirrored by `MAX_RUN_SECONDS` in the frontend's
#: lib/jobs/types.ts.
MAX_RUN_SECONDS = 14 * 24 * 3600
#: How many jobs of at most `MAX_WALLTIME_SECONDS` a simulation may use: enough
#: to cover `MAX_RUN_SECONDS`, rounded up (4 x 96 h = 384 h). The hours beyond
#: two weeks are slack for the work each cut redoes: a job SLURM stops resumes
#: from the last 31 December WBM saved, up to one simulated year back.
MAX_JOBS_PER_SIMULATION = math.ceil(MAX_RUN_SECONDS / MAX_WALLTIME_SECONDS)


class SlurmConfigUpdate(BaseModel):
    """PATCH body's `slurm_config`: the one value a user may change. A field
    left out keeps its stored value."""

    cores: int | None = Field(default=None, ge=1, le=MAX_CORES)


class ToolkitRef(BaseModel):
    """The toolkit install a submitted job runs: its directory and the
    commit it is pinned to (ADR 0025; rule 2)."""

    home: str
    commit: str


class SubmitScript(BaseModel):
    """What the first submit of a simulation sent to SLURM, kept so a continuation
    submits the same script (ADR 0037): the rendered job body and the cores and
    walltime the spec asked for. A job stored before continuations has none, and
    is never continued."""

    body: str
    cores: int
    walltime: str
    #: What each continuation job asks when the first one asked the shorter *again* time
    #: (ADR 0049 section 4): the cache the first job counted on may be gone by the time the
    #: next one runs. Null when the first job asked the full time.
    continuation_walltime: str | None = None


class PreviousJob(BaseModel):
    """A job that ran a simulation and was continued by the next one: slurmly's
    ids and paths (for its logs, and for a delete to remove its directory) and
    what SLURM said about it. `state_saved_at` is when the complete run state
    the next job resumed from was saved."""

    number: int
    slurm_job_id: str
    internal_job_id: str | None = None
    remote_job_dir: str | None = None
    remote_script_path: str | None = None
    stdout_path: str | None = None
    stderr_path: str | None = None
    slurm_start: datetime | None = None
    slurm_end: datetime | None = None
    slurm_state: str | None = None
    slurm_exit_code: str | None = None
    #: The job's peak resident memory in sacct's form (`1234K`), from its steps' sacct rows.
    slurm_max_rss: str | None = None
    state_saved_at: datetime | None = None
    # When the gateway moved it here (it saw it over). A job SLURM was asked
    # about from a squeue row has no `slurm_end`; the sweep fills it from sacct
    # (`slurm.backfill_slurm_end`) within a window from this time, counting its
    # tries on the entry.
    recorded_at: datetime | None = None
    slurm_end_tries: int | None = None
    slurm_end_tried_at: datetime | None = None


class PreviousJobSummary(BaseModel):
    """A `PreviousJob` as the API shows it: no paths."""

    number: int
    slurm_job_id: str
    slurm_state: str | None = None
    slurm_start: datetime | None = None
    slurm_end: datetime | None = None
    state_saved_at: datetime | None = None


class Continuation(BaseModel):
    """The next job of a simulation, between the moment the gateway decided to
    continue it and the moment SLURM accepted it (ADR 0037): `number` is the
    job to come, `tries` the submits whose answer was lost. Cleared once the job
    has a SLURM id."""

    number: int
    requested_at: datetime
    tries: int = 0


class SubmitError(BaseModel):
    """Why the last submit of a draft did not reach SLURM. The draft stays a
    DRAFT; this is what the UI shows next to it, and every later refusal of a
    submit replaces it, so it is never the reason of an earlier try. `code` is
    the code of that refusal: `anvil_unreachable`, `sbatch_rejected`,
    `anvil_not_configured`, `internal_error`, `submit_interrupted` (a submit
    the gateway lost track of; the sweep returned the draft), or one of the
    4xx codes a submit answers with before it is claimed
    (`answered_by_published`, `unsupported_fields`,
    `run_start_not_aligned`, `run_dates_outside_aggregation`,
    `invalid_parameters`, `active_job_limit`, ...)."""

    code: str
    message: str
    at: datetime

    @field_validator("message")
    @classmethod
    def _public_message(cls, value: str) -> str:
        return public_reason(value) or value


class JobFailure(BaseModel):
    """The verdict on a job that did not complete, or was cancelled: the cause,
    the phase it happened in, a sentence its owner can act on, and the log
    excerpt that shows why. Stored on the job and returned as it is."""

    cause: FailureCause
    phase: str | None = None
    message: str
    excerpt: str | None = None

    @field_validator("message")
    @classmethod
    def _public_message(cls, value: str) -> str:
        return public_reason(value) or value
    #: A finer reason within the cause, for the causes that have one: `timeout`
    #: carries `no_new_state` (the job saved no state to continue from) or
    #: `job_limit` (the simulation used all the jobs it may) when it was judged
    #: for a continuation (ADR 0037); null otherwise.
    detail: str | None = None


class PublishFailure(BaseModel):
    """Why a publish ended `failed`: the cause, a sentence its owner can act on,
    what they can do about it, and the toolkit's exit code when there was one."""

    cause: PublishFailureCause
    message: str
    retry: PublishRetry
    exit_code: int | None = None


class PublishRecord(BaseModel):
    """A snapshot draft's publish (ADR 0031), stored on the job as `publish` and
    returned as it is. `snapshot_id` is minted once, before the first submit,
    and never changes; `metadata` is the composed `metadata.json`, stored at the
    first submit (and replaced only by a retry that says `edit`). Null on the
    job until the first publish."""

    state: PublishState
    snapshot_id: str
    metadata: dict[str, Any]
    attempts: int
    slurm_job_id: str | None = None
    remote_job_dir: str | None = None
    submitted_at: datetime | None = None
    finished_at: datetime | None = None
    failure: PublishFailure | None = None
    submitted_by: str


class TestRunResult(BaseModel):
    """What a finished test run says, in the words its owner reads: a `headline` (what happened, one
    sentence) and, for a failure, `lines`, the last lines WBM or the toolkit printed (at most 12, each
    cut to 300 characters)."""

    __test__ = False  # not a pytest class

    headline: str
    lines: list[str] = Field(default_factory=list)
    exit_code: int | None = None


class TestRunRecord(BaseModel):
    """A snapshot draft's test run (ADR 0057), stored on the job as `test_run` and returned as it is: a
    second, short SLURM job beside the draft that runs WBM with `-test` (one time step, no output).
    It never touches the draft's `status` and is not the draft's run: nothing of it is published or
    counted. `draft_updated_at` is the draft's `updated_at` when the test started, so a draft saved
    since is known to be changed from what was tested. A newer test replaces the record."""

    __test__ = False  # not a pytest class

    state: TestRunState
    sim_id: str
    attempts: int
    slurm_job_id: str | None = None
    remote_job_dir: str | None = None
    stdout_path: str | None = None
    stderr_path: str | None = None
    work_dir: str | None = None
    cores: int
    walltime: str
    submitted_at: datetime | None = None
    finished_at: datetime | None = None
    draft_updated_at: datetime | None = None
    result: TestRunResult | None = None
    submitted_by: str


# --- MongoDB document ---


class JobDB(BaseModel):
    """Shape of a document stored in the MongoDB jobs collection."""

    id: str = Field(alias="_id")
    # Only a submitted snapshot draft has a real one (`_generate_sim_id`, minted
    # by `submit_job`) — a draft document omits the field entirely rather
    # than defaulting it to `""`, because `db.jobs`'s `sim_id` index is
    # `unique=True, sparse=True`: sparse only excludes a *missing* field, so
    # any shared non-missing value (including `""`) collides across drafts.
    sim_id: str | None = None
    user_id: str
    user_email: str
    #: The snapshot a snapshot-basis draft starts from; None for a code basis (ADR 0050), whose `basis` is
    #: the truth. A document stored before `basis` has only this.
    dataset_id: str | None = None
    #: The base snapshot's name, or for a code basis the code version's ("WBM 23.9.0").
    dataset_title: str
    #: What the draft starts from (ADR 0050). Absent on a document stored before it: read through
    #: `app.services.draft_basis.basis_of`, which gives a snapshot basis from `dataset_id`.
    basis: JobBasis | None = None

    # Descriptive half a citable snapshot will eventually need (spec.md's
    # "Two entities, not three") — present from the moment a snapshot draft is
    # created, editable only while it stays one.
    slug: str | None = None
    about: PartialAbout | None = None

    # The draft's own list of model inputs, in order (ADR 0046 section 2), when it differs
    # from its base snapshot's `uses.modelInputs`. Absent/None means "the base's list" — every
    # snapshot draft created before this field is exactly that. The server keeps it: a dataset
    # chosen from another input adds that input, an input no choice reads any more is dropped, and
    # a base input is swapped only for another of its category (`app.services.draft_inputs`).
    # Resolving the *effective* list (and which of the three states produced it) is
    # `app.api.v1.jobs._resolve_model_input` — this field is only ever the stored list.
    # A document stored before it may hold a `model_input_id`, which was never settable; it is
    # not read.
    # For a code basis (ADR 0050) there is no base list: it is always a list, [] until a choice reads an input.
    model_input_ids: list[str] | None = None

    # Slurm identifiers (slurm_job_id stored as str — slurmly returns string ids)
    slurm_job_id: str | None = None
    slurm_job_name: str = ""

    # State
    status: JobStatus = "PENDING"
    status_reason: str | None = None

    # Parameters & config
    parameters: JobParameters
    slurm_config: SlurmConfig

    _read_parameters = field_validator("parameters", mode="before")(read_stored_parameters)

    # Remote paths managed by slurmly's SubmittedJob — persisted so we can
    # reconstruct a SubmittedJob for tail_*/cleanup operations on later requests.
    internal_job_id: str | None = None
    remote_job_dir: str | None = None
    remote_script_path: str | None = None
    stdout_path: str | None = None
    stderr_path: str | None = None
    slurmly_submitted_at: str | None = None

    # Set at submit (ADR 0025): the toolkit install the job runs, and the
    # directory `sim run` writes under (<output_base>/<sim_id>, ADR 0023).
    toolkit: ToolkitRef | None = None
    work_dir: str | None = None
    # Set when a submit failed before SLURM accepted the job, cleared by the
    # next one. The draft it belongs to stayed a DRAFT.
    last_submit_error: SubmitError | None = None

    # S3 outputs
    output_s3_key: str | None = None

    # How the job ended (ADR 0026), written once, the first time the sweep sees
    # SLURM's terminal state. All optional: a job stored before this has none.
    # SLURM's own words and times, kept because sacct forgets a job after 14
    # days; `outcome` is the job's own record (`job_script`), as read.
    slurm_state: str | None = None
    slurm_exit_code: str | None = None
    slurm_max_rss: str | None = None
    slurm_start: datetime | None = None
    slurm_end: datetime | None = None
    failure: JobFailure | None = None
    outcome: dict | None = None
    # A cancel is two steps: the request is recorded, then SLURM confirms it.
    cancel_requested_at: datetime | None = None
    cancel_requested_by: str | None = None  # user id
    cancel_requested_by_email: str | None = None
    # When the sweep first found SLURM had no record of the job; cleared when
    # it is found again. A miss alone is never a verdict.
    missing_since: datetime | None = None
    # The work directory's fate, and when it was last looked for.
    files: FilesState | None = None
    files_checked_at: datetime | None = None
    # What the run holds on scratch (ADR 0058): the work directory's bytes and regular files as the job
    # measured them when it ended (`outcome.work`), `{"bytes", "files", "measured_at"}`; and what the
    # submit estimated, `{"bytes", "files"}`, which a run counts until it has the measure.
    files_usage: dict | None = None
    storage_estimate: dict | None = None
    # When the gateway removed the run's directories (`files: expired`), and when it last tried and
    # failed; an administrator's wish that this run's files stay (the sweep never removes it).
    files_expired_at: datetime | None = None
    retention_attempted_at: datetime | None = None
    retention_hold: bool = False
    # The WBM log's path on Anvil, stored the first time the logs route finds it
    # from the init files (ADR 0027); once the job has ended `outcome` names it.
    wbm_log_path: str | None = None
    # The publish of a completed draft as a snapshot (ADR 0031); None until one starts.
    publish: PublishRecord | None = None
    # The draft's test run (ADR 0057); None until one starts.
    test_run: TestRunRecord | None = None
    # On a draft: a `sim_id` whose submit may have reached SLURM without the
    # gateway learning of it, and whose `scancel --name` has not yet worked.
    orphan_sim_ids: list[str] = Field(default_factory=list)

    # A run longer than one job (ADR 0037). `submit_script` is what the first
    # submit sent; `previous_jobs` the jobs SLURM stopped at their time limit
    # that a later job continued, oldest first (the fields above describe the
    # job running now, or the last one); `continuation` is set while the next
    # job is being submitted.
    submit_script: SubmitScript | None = None
    # Which estimate the first submit's walltime came from (ADR 0049 section 4): `again` when the
    # spool cache held the draft's days at submit. None on a job stored before, or one never submitted.
    compute_asked: Literal["first", "again"] | None = None
    previous_jobs: list[PreviousJob] = Field(default_factory=list)
    continuation: Continuation | None = None

    # Timestamps
    created_at: datetime
    submitted_at: datetime | None = None
    started_at: datetime | None = None
    completed_at: datetime | None = None
    updated_at: datetime

    # protected_namespaces=() — pydantic reserves the "model_" prefix for
    # its own config namespace by default; `model_input_ids` is a real field
    # name from the domain (not ours to rename to dodge the warning), so it
    # is opted out here and on every other model below that carries it.
    model_config = {"populate_by_name": True, "protected_namespaces": ()}


# --- API request / response models ---


#: The gateway's bounds on a draft's free text. The snapshot spec sets none of them, so these
#: are generous, and only keep one request from storing an unbounded document.
MAX_SLUG_LENGTH = 200
MAX_ABOUT_NAME_LENGTH = 300
MAX_ABOUT_DESCRIPTION_LENGTH = 10_000
MAX_ABOUT_LIST_ITEMS = 50


def strip_about_text(v: Any) -> Any:
    """The text a person types is kept without the spaces around it, so a name or a keyword of
    spaces only is empty, and refused as an empty one is, rather than saved. The one rule of a draft's
    `about` (a save) and of the `about` a publish is composed from."""
    if not isinstance(v, dict):
        return v
    out = dict(v)
    for key in ("name", "description"):
        if isinstance(out.get(key), str):
            out[key] = out[key].strip()
    if isinstance(out.get("keywords"), list):
        out["keywords"] = [k.strip() if isinstance(k, str) else k for k in out["keywords"]]
    if isinstance(out.get("creator"), list):
        out["creator"] = [
            {**c, "name": c["name"].strip()} if isinstance(c, dict) and isinstance(c.get("name"), str) else c
            for c in out["creator"]
        ]
    return out


def about_bounds_problem(v: Any) -> tuple[str, str] | None:
    """`(field, message)` for an `about` (a model with the spec's fields) past the gateway's own bounds on
    what a person types (the schema sets none): a name is at most `MAX_ABOUT_NAME_LENGTH` characters, a description
    at most `MAX_ABOUT_DESCRIPTION_LENGTH`, the lists at most `MAX_ABOUT_LIST_ITEMS`, and a related link is an http(s) address. None when it is within them."""
    if isinstance(getattr(v, "name", None), str) and len(v.name) > MAX_ABOUT_NAME_LENGTH:
        return "name", f"about.name must be at most {MAX_ABOUT_NAME_LENGTH} characters"
    if isinstance(getattr(v, "description", None), str) and len(v.description) > MAX_ABOUT_DESCRIPTION_LENGTH:
        return "description", f"about.description must be at most {MAX_ABOUT_DESCRIPTION_LENGTH} characters"
    for key in ("tags", "creator", "keywords", "relatedLink", "isBasedOn"):
        items = getattr(v, key, None)
        if items is not None and len(items) > MAX_ABOUT_LIST_ITEMS:
            return key, f"about.{key} holds at most {MAX_ABOUT_LIST_ITEMS} items"
    # The spec marks `tags` as `uniqueItems` and the generated model does not enforce it.
    tags = getattr(v, "tags", None)
    if tags is not None:
        seen = [getattr(t, "value", t) for t in tags]
        if len(set(seen)) != len(seen):
            return "tags", "about.tags must not repeat a tag"
    # A related link is shown to every visitor of the snapshot as a link to follow. The schema's
    # `uri` accepts any scheme (`javascript:`, `data:`), so the gateway keeps to the web.
    for index, link in enumerate(getattr(v, "relatedLink", None) or []):
        if getattr(getattr(link, "url", None), "scheme", None) not in ("http", "https"):
            return f"relatedLink.{index}.url", f"about.relatedLink.{index}.url must be an http:// or https:// address"
    return about_text_problem(v)


def _control_problem(value: Any, allowed: str = "") -> bool:
    value = getattr(value, "root", value)  # a keyword is a generated one-field root model
    return isinstance(value, str) and any(
        c not in allowed and (ord(c) < 0x20 or 0x7F <= ord(c) < 0xA0) for c in value
    )


def _about_texts(v: Any):
    """Every piece of an `about` a person types, as `(field, text, allowed controls)`."""
    for key in ("name", "license"):
        yield key, getattr(v, key, None), ""
    yield "description", getattr(v, "description", None), "\t\n\r"
    for i, word in enumerate(getattr(v, "keywords", None) or []):
        yield f"keywords.{i}", word, ""
    for i, creator in enumerate(getattr(v, "creator", None) or []):
        for part in ("name", "email", "orcid"):
            yield f"creator.{i}.{part}", getattr(creator, part, None), ""
    for i, link in enumerate(getattr(v, "relatedLink", None) or []):
        for part in ("relation", "roleName", "description", "url"):
            yield f"relatedLink.{i}.{part}", getattr(link, part, None), "\t\n\r" if part == "description" else ""


def about_text_problem(v: Any) -> tuple[str, str] | None:
    """`(field, message)` for the first piece of an `about`'s text that holds a control character: a line
    (name, license, a keyword, a creator's name, email or ORCID, a related link's words) may hold none, the
    description only tab, newline and carriage return (the rule of `app.models.text`). A name with a newline
    in it would be published, immutably, into the catalogue and the citation. The same goes for a
    text-direction override (U+202A-202E, U+2066-2069: it reorders the text around it wherever the name is
    shown) and for a name of nothing visible (zero-width characters pass `strip`). None when it is clean."""
    for field, value, allowed in _about_texts(v):
        if _control_problem(value, allowed):
            return field, f"about.{field} must not contain control characters"
        text = getattr(value, "root", value)
        if isinstance(text, str) and any(c in BIDI_CONTROLS for c in text):
            return field, f"about.{field} must not contain text-direction override characters"
    name = getattr(v, "name", None)
    if isinstance(name, str) and name and all(unicodedata.category(c)[0] in "ZC" for c in name):
        return "name", "about.name must contain a visible character"
    return None


class SimulationDeriveRequest(BaseModel):
    """POST /jobs/derive/{dataset_id} body — everything else about a new
    snapshot draft is inherited from the snapshot named in the path, so the
    only thing left to say up front is what to call it. Out of scope:
    starting a snapshot draft from scratch (spec.md) — there is no route that
    takes a bare `dataset_id` here."""

    model_config = {"protected_namespaces": ()}

    slug: str | None = Field(default=None, max_length=MAX_SLUG_LENGTH)
    #: Optional list of model inputs, set at creation time instead of only by a later PATCH
    #: (it may swap a base input for another of its category, ADR 0046). Absent or `null` means the
    #: base snapshot's own, same as everywhere else this field appears.
    model_input_ids: list[str] | None = None


class CodeDeriveRequest(BaseModel):
    """POST /jobs/derive-code body (ADR 0050): the WBM code version a new snapshot draft starts from, and
    nothing else is inherited. Only a version whose manifest status is `current` and that pins a container
    image is accepted."""

    #: The code's name in the manifest; `wbm` is the only one there is.
    name: str = Field(default="wbm", min_length=1, max_length=64, pattern=r"^[0-9A-Za-z._-]+$")
    version: str = Field(min_length=1, max_length=64, pattern=r"^[0-9A-Za-z._-]+$")
    slug: str | None = Field(default=None, max_length=MAX_SLUG_LENGTH)


class SimulationUpdateRequest(BaseModel):
    """PATCH /jobs/{job_id} body. Every field is optional and only the ones
    supplied are changed — an auto-save posting what changed, not a full
    replacement. Refused once the snapshot draft has moved past `DRAFT`
    (app/api/v1/jobs.py)."""

    model_config = {"protected_namespaces": ()}

    slug: str | None = Field(default=None, max_length=MAX_SLUG_LENGTH)
    #: Merged into the stored block key by key: a key sent replaces that key, a
    #: key sent as `null` removes it, a key left out stays. `null` for the whole
    #: block clears it.
    about: PartialAbout | None = None
    #: Replaces the stored parameters whole; it cannot be `null`.
    parameters: JobParametersInput | None = None
    #: Cores to ask SLURM for. Only the fields sent change; `null` goes back to
    #: the snapshot's recommended cores.
    slurm_config: SlurmConfigUpdate | None = None
    #: The draft's list of model inputs, or explicitly `null` to go back to the base snapshot's
    #: — `exclude_unset` in `update_simulation` means only a field actually present in the PATCH
    #: body changes anything, so omitting this key leaves whatever was there untouched, same as
    #: every other field here. The server adds the inputs the saved choices read and drops the
    #: ones it added that none reads; what the client may change is to swap a base input for
    #: another of the same category (the fields that read the old one are repointed).
    model_input_ids: list[str] | None = None

    @field_validator("about", mode="before")
    @classmethod
    def _v_about_strip(cls, v: Any) -> Any:
        return strip_about_text(v)

    @field_validator("about")
    @classmethod
    def _v_about(cls, v: Any) -> Any:
        if v is None:
            return v
        problem = about_bounds_problem(v)
        if problem is not None:
            raise ValueError(problem[1])
        return v

    @field_validator("parameters")
    @classmethod
    def _v_parameters(cls, v: JobParametersInput | None) -> JobParametersInput | None:
        # Runs only when the key is sent, so omitting it is still allowed.
        if v is None:
            raise ValueError("parameters cannot be null; leave it out to keep it as it is")
        return v


class PublishRequest(BaseModel):
    """POST /jobs/{job_id}/publish body: the `about` a person writes
    (`PublishAbout`). It is checked by the route against `PublishAbout`, not
    here, so a bad one answers 422 `invalid_about` with a list of field errors
    rather than FastAPI's own shape, and so a body with no `about`, or one that
    is not an object, answers it too. Needed whenever the metadata is composed:
    the first attempt, and a retry whose failure says `retry: "edit"`."""

    about: Any = None


class OutputFile(BaseModel):
    path: str  # relative to the job's work directory
    bytes: int


class JobOutputSummary(BaseModel):
    """What a job wrote under its work directory, from its own outcome record.
    `files` can be cut short (`truncated`); `file_count` is the real total."""

    nc_count: int
    total_bytes: int
    file_count: int
    files: list[OutputFile] = Field(default_factory=list)
    truncated: bool = False


class JobVerdictFields(BaseModel):
    """What ADR 0026 adds to a job, on both `JobResponse` and
    `JobStatusResponse` (the polling hook reads /status). Null until it
    applies. The raw outcome record is never exposed, only `output`."""

    slurm_state: str | None = None
    slurm_exit_code: str | None = None
    slurm_start: datetime | None = None
    slurm_end: datetime | None = None
    failure: JobFailure | None = None
    cancel_requested_at: datetime | None = None
    cancel_requested_by_email: str | None = None
    files: FilesState | None = None
    output: JobOutputSummary | None = None
    #: ADR 0058: the day the gateway deletes the run's files (null when they are gone, held or the run
    #: has not ended), when it did, and what the run holds on scratch (null when not known).
    files_expire_at: datetime | None = None
    files_expired_at: datetime | None = None
    retention_hold: bool = False
    storage_bytes: int | None = None
    storage_files: int | None = None


#: SLURM reports a time it does not have (a job cancelled while queued never
#: started) as NO_VAL, 4294967294 seconds, which is 2106-02-07T06:28:14Z.
SLURM_NO_VAL = 4294967294
_LATEST_REAL_YEAR = 2100


def real_time(value: datetime | None) -> datetime | None:
    """`value`, or None when it is SLURM's NO_VAL (or the epoch, or anything
    past the year 2100) that an earlier gateway stored as a time. Applied when a
    job is read, so such a job shows no start instead of "waited 695470 h"."""
    if value is None:
        return None
    if value.year >= _LATEST_REAL_YEAR or value.year < 1971:
        return None
    return value


def verdict_fields(doc: dict) -> dict:
    """The `JobVerdictFields` of a job document, for a response to be built
    with. `output` is read from the stored outcome record."""
    output = None
    outcome = doc.get("outcome")
    recorded = outcome.get("output") if isinstance(outcome, dict) else None
    if isinstance(recorded, dict):
        try:
            output = JobOutputSummary(
                nc_count=recorded["nc_count"],
                total_bytes=recorded["total_bytes"],
                file_count=recorded.get("file_count", len(recorded.get("files") or [])),
                files=recorded.get("files") or [],
                truncated=bool(recorded.get("truncated", False)),
            )
        except (KeyError, TypeError, ValueError):
            output = None  # a record this gateway cannot read is shown as none
    return {
        "slurm_state": doc.get("slurm_state"),
        "slurm_exit_code": doc.get("slurm_exit_code"),
        "slurm_start": real_time(doc.get("slurm_start")),
        "slurm_end": real_time(doc.get("slurm_end")),
        "failure": doc.get("failure"),
        "cancel_requested_at": doc.get("cancel_requested_at"),
        "cancel_requested_by_email": doc.get("cancel_requested_by_email"),
        "files": doc.get("files"),
        "output": output,
        "files_expire_at": expire_at(doc),
        "files_expired_at": doc.get("files_expired_at"),
        "retention_hold": bool(doc.get("retention_hold")),
        **_storage_of(doc),
    }


def ended_at(doc: dict) -> datetime | None:
    """When a finished run ended: `completed_at`, else SLURM's end, else its last change."""
    value = doc.get("completed_at") or doc.get("slurm_end") or doc.get("updated_at")
    if isinstance(value, datetime) and value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return real_time(value) if isinstance(value, datetime) else None


def expire_at(doc: dict) -> datetime | None:
    """The day the gateway deletes a finished run's files (`RUN_RETENTION_DAYS` after it ended, ADR 0058),
    or None when the run has not ended, its files are gone or an administrator keeps them."""
    from app.core.config import settings

    if doc.get("status") not in TERMINAL_STATUSES or doc.get("files") != "present" or doc.get("retention_hold"):
        return None
    ended = ended_at(doc)
    return ended + timedelta(days=settings.RUN_RETENTION_DAYS) if ended else None


def _storage_of(doc: dict) -> dict:
    from app.services import run_storage

    if doc.get("status") == "DRAFT" or doc.get("files") in run_storage.FILES_GONE:
        return {"storage_bytes": None, "storage_files": None}
    size, count = run_storage.footprint(doc)
    known = isinstance(doc.get("files_usage") or doc.get("storage_estimate"), dict)
    return {"storage_bytes": size if known else None, "storage_files": count if known else None}


class JobRunFields(BaseModel):
    """What ADR 0037 adds to a job, on both `JobResponse` and `JobStatusResponse`:
    the earlier jobs of a simulation that ran as several, which job this one is
    and how many it may use, and the next job while it is being submitted."""

    previous_jobs: list[PreviousJobSummary] = Field(default_factory=list)
    #: 1-based: the job running now, or the one that ran last. Null on a draft.
    job_number: int | None = None
    #: The most jobs this simulation may use (`MAX_JOBS_PER_SIMULATION`) for a
    #: draft and for a job that stored its script, 1 for one that did not (it is
    #: never continued).
    max_jobs: int = 1
    continuation: Continuation | None = None
    #: What the first submit asked SLURM for (`submit_script`, without its body): the cores and
    #: the walltime in SLURM `--time` syntax. Null on a draft and on a job stored before the
    #: script was kept.
    asked_cores: int | None = None
    asked_walltime: str | None = None
    #: What each later job asks when it is not the first one's walltime (see `SubmitScript`).
    asked_continuation_walltime: str | None = None


def run_fields(doc: dict) -> dict:
    """The `JobRunFields` of a job document, for a response to be built with."""
    earlier = [
        PreviousJobSummary(**entry) for entry in doc.get("previous_jobs") or [] if isinstance(entry, dict)
    ]
    draft = doc.get("status") == "DRAFT"
    continuable = draft or doc.get("submit_script") is not None
    script = doc.get("submit_script") if isinstance(doc.get("submit_script"), dict) else {}
    return {
        "asked_cores": script["cores"] if isinstance(script.get("cores"), int) else None,
        "asked_walltime": script.get("walltime") if isinstance(script.get("walltime"), str) else None,
        "asked_continuation_walltime": script.get("continuation_walltime")
        if isinstance(script.get("continuation_walltime"), str)
        else None,
        "previous_jobs": earlier,
        "job_number": None if draft else len(earlier) + 1,
        "max_jobs": MAX_JOBS_PER_SIMULATION if continuable else 1,
        "continuation": doc.get("continuation"),
    }


class JobResponse(JobVerdictFields, JobRunFields):
    """Single job detail returned to the frontend."""

    model_config = {"protected_namespaces": ()}

    id: str
    sim_id: str = ""
    user_id: str
    #: The snapshot a snapshot-basis draft starts from; null for a code basis (use `basis`).
    dataset_id: str | None = None
    dataset_title: str
    #: What the draft starts from, always set: a snapshot (`{kind: "snapshot", id}`) or a WBM code version
    #: (`{kind: "code", name, version}`, ADR 0050). Never changes after the draft is created.
    basis: JobBasis
    slug: str | None = None
    about: PartialAbout | None = None
    #: The stored list, if any — never the resolved value. `None` here
    #: means "the base snapshot's list", regardless of what
    #: `effective_model_input_state` below says. Always a list for a code basis (ADR 0050).
    model_input_ids: list[str] | None = None
    #: The model inputs this snapshot draft actually uses (its own list, or the base
    #: snapshot's in its order), resolved by
    #: `app.api.v1.jobs._resolve_model_input` — and which of the three
    #: states produced it. Only resolved on single-draft routes
    #: (derive, get, patch); `None` on the list route, which does not fan
    #: out a per-row resolve (plan.md's second risk).
    effective_model_input_ids: list[str] | None = None
    effective_model_input_state: ModelInputState | None = None
    slurm_job_id: str | None = None
    slurm_job_name: str = ""
    status: JobStatus
    status_reason: str | None = None
    _public_status_reason = field_validator("status_reason")(public_reason)
    parameters: JobParameters
    slurm_config: SlurmConfig
    _read_parameters = field_validator("parameters", mode="before")(read_stored_parameters)
    created_at: datetime
    submitted_at: datetime | None = None
    started_at: datetime | None = None
    completed_at: datetime | None = None
    updated_at: datetime | None = None
    output_s3_key: str | None = None
    #: Set once submitted (ADR 0025): the toolkit it runs, its work directory
    #: on scratch, and slurmly's directory holding the script and its logs.
    toolkit: ToolkitRef | None = None
    work_dir: str | None = None
    remote_job_dir: str | None = None
    #: Why the last submit of this draft did not reach SLURM, if it did not.
    last_submit_error: SubmitError | None = None
    #: Its publish as a snapshot (ADR 0031), once one has started.
    publish: PublishRecord | None = None
    #: Its test run (ADR 0057), once one has started.
    test_run: TestRunRecord | None = None


class JobListResponse(BaseModel):
    """Paginated job list."""

    items: list[JobResponse]
    total_count: int
    page: int
    total_pages: int


class JobProgress(BaseModel):
    """How far WBM has got, from the last progress line of its log (ADR 0027)."""

    phase: Literal["spinup", "run"]
    # Spin-up only: which loop of how many.
    loop: int | None = None
    loops: int | None = None
    #: The simulated date WBM has reached.
    date: str
    run_start: str | None = None
    run_end: str | None = None
    #: Run phase only; a spin-up's period is not known to the gateway.
    fraction: float | None = None
    #: The log line this was read from (at most 200 characters).
    line: str
    read_at: datetime


class JobLive(BaseModel):
    """What SLURM said about a job at `checked_at`. Not stored in Mongo."""

    checked_at: datetime
    queue_reason: str | None = None
    estimated_start: datetime | None = None
    time_limit_seconds: int | None = None
    progress: JobProgress | None = None


class JobStatusResponse(JobVerdictFields, JobRunFields):
    """Lightweight status for polling."""

    job_id: str
    sim_id: str | None = None
    status: JobStatus
    slurm_job_id: str | None = None
    submitted_at: datetime | None = None
    started_at: datetime | None = None
    completed_at: datetime | None = None
    status_reason: str | None = None
    _public_status_reason = field_validator("status_reason")(public_reason)
    work_dir: str | None = None
    #: What the run started from: a snapshot or a WBM code version (ADR 0050), as `JobResponse.basis`.
    basis: JobBasis | None = None
    live: JobLive | None = None
    #: The publish record, so the polling hook sees it end after the run has.
    publish: PublishRecord | None = None
    #: The test run's record (ADR 0057), so the polling hook sees it end.
    test_run: TestRunRecord | None = None


class JobStatsResponse(BaseModel):
    """Aggregate counts: the snapshot draft list's tabs (one per bucket) and the
    admin dashboard cards (`total`, `running`, `completed`, `failed`).

    `running` is every active status (`ACTIVE_STATUSES`), not just RUNNING."""

    total: int
    running: int
    completed: int
    failed: int
    draft: int
    cancelled: int


LogStream = Literal["stdout", "stderr", "wbm"]


class JobLogResponse(BaseModel):
    """One chunk of one log, read by byte offset (ADR 0027): `data` is the text
    of the bytes `[offset, next_offset)`, and `next_offset` is where the next
    read starts."""

    job_id: str
    stream: LogStream
    #: False: the file is not there (yet, or purged, or the job has no directory).
    exists: bool
    data: str = ""
    offset: int = 0
    next_offset: int = 0
    size: int = 0
    eof: bool = True


class CheckFinding(BaseModel):
    """One failed rule of the tree's `cross_rules` (`app.wbm_init.cross_rules`)."""

    #: The rule's id in `param_tree.yaml`.
    rule: str
    level: Literal["error", "warn", "info"]
    #: Plain sentences, one per thing wrong.
    message: str
    #: The init key paths it concerns, so the wizard can show it beside a field
    #: (`MT_Code_Name.Run_End` is the run end date input).
    paths: list[str] = Field(default_factory=list)


#: A published model input's id (ADR 0014): what a request that only reads names is held to, since an id
#: is part of the object key it is read from.
ModelInputId = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]


class DraftChecksRequest(BaseModel):
    """What a draft asks of its snapshot, as the editor holds it: the parameters on screen, saved
    or not (a new draft has no id), as `PublishedAnswerRequest` does."""

    model_config = ConfigDict(extra="forbid", protected_namespaces=())

    parameters: JobParametersInput
    #: The draft's list of model inputs (ADR 0046), in order; `null` is the snapshot's own.
    model_input_ids: list[ModelInputId] | None = None
    #: The cores the draft asks for, when it sets any (the estimate keeps them when larger).
    slurm_config: SlurmConfigUpdate | None = None


class SpoolCheckResponse(BaseModel):
    """Whether the toolkit's spool cache on Anvil holds the days of a draft's run (ADR 0049), as of
    `checked_at`. A convenience of the display, not a decision: it is `unknown` whenever Anvil could not
    say, never an error. `unlisted`: nobody has published these inputs' days, and the cache holds some an
    earlier run built, so whether it holds all of them cannot be told."""

    state: Literal["cached", "partial", "none", "unlisted", "unknown"]
    #: The spool variant's id (the toolkit's `spool has`).
    variant: str | None = None
    #: Files the run needs and files of those the cache lacks.
    needed: int | None = None
    missing: int | None = None
    #: The first and last year the run reads (the spin-up start included).
    years: tuple[int | None, int | None] | None = None
    checked_at: datetime


class ComputeEstimateResponse(BaseModel):
    """What a submit of the draft would ask SLURM for and why (ADR 0048): the estimate of
    `app.services.compute_estimate`. Absent (`null` in `DraftChecksResponse.compute`) when the
    snapshot has no measured run, in which case the request is its recommendation as before."""

    #: Cores asked (`--cpus-per-task`).
    cores: int
    #: The cores the memory estimate needs on its own: `cores` is the larger of this and the draft's own figure.
    needed_cores: int | None = None
    #: Walltime asked, SLURM `--time` syntax, with 80% headroom (`compute_estimate.TIME_HEADROOM`), 15 minutes to
    #: fetch and check the inputs (`job_script.FETCH_ALLOWANCE_SECONDS`) and at most one job's limit.
    walltime: str
    walltime_seconds: int
    #: The run's estimated time without headroom, post-processing included.
    estimated_seconds: int
    #: The same estimate when the toolkit's spool cache already holds the draft's variant (from the
    #: snapshot's `measured.again`); absent when unknown or not shorter. Informational: SLURM is
    #: asked for `walltime`, and the run limit is held against `estimated_seconds`.
    estimated_seconds_again: int | None = None
    #: The run's estimated peak memory.
    memory_bytes: int
    #: `measured`: the snapshot's own run, scaled to the draft's days; `scaled_network`: also
    #: scaled to another river network by cells; `network_not_larger`: another network with no more
    #: cells than the snapshot's, kept at the snapshot's measured run (never scaled down);
    #: `network_not_estimated`: another network whose
    #: cells (or the snapshot's) are not recorded, so its cost is not in the numbers.
    #: `cells`: a draft that starts from a WBM code version (ADR 0050), where no run is measured: the
    #: numbers are cells x seconds per cell-day x days plus a start-up cost, from constants measured on
    #: module-free runs, and the first run of the draft is its measurement. `reference` is `{}`,
    #: `reference_days` equals `simulated_days`, and `cells` and `modules` say what was costed.
    basis: Literal["measured", "scaled_network", "network_not_larger", "network_not_estimated", "cells"]
    simulated_days: int
    reference_days: int
    #: The walltime was cut to one job's limit; the run continues in a next job (ADR 0037).
    capped: bool
    #: The `measured.first` entry the numbers come from: its `period`, `cores`, `elapsedWalltime`,
    #: `maxRss`, `slurmJobId`. `{}` for the `cells` basis.
    reference: dict


class CellsComputeEstimateResponse(ComputeEstimateResponse):
    """The estimate of a draft that starts from a WBM code version (`basis: "cells"`): the same block
    with what was costed. A snapshot basis's block has neither key."""

    #: The cells of the draft's network.
    cells: int
    #: The init keys of the modules the draft switches on, whose cost was added (empty: none on).
    modules: list[str]
    #: What the memory estimate assumed where it could not know (a fallback for the polygons or pixels of a mask, a module
    #: with no measurement yet), as sentences; empty when every term rested on a known figure.
    memory_notes: list[str] = []


class StorageRunResponse(BaseModel):
    """One of the caller's runs that holds a lot of scratch: where a person looks to delete."""

    id: str
    name: str
    bytes: int
    files: int
    finished: bool


class StorageCheckResponse(BaseModel):
    """The caller's run storage against what a submit of the draft would add (ADR 0058). `estimated_*`
    are null when the run cannot be sized (the network's cells are not known); `exceeds` says the run
    would not fit, and `exempt` that the account is never refused (admin and staff). `message` is the
    plain-words reason a submit would give, null when it fits."""

    estimated_bytes: int | None = None
    estimated_files: int | None = None
    used_bytes: int
    used_files: int
    quota_bytes: int
    quota_files: int
    #: An administrator set this user's limit.
    custom_quota: bool = False
    runs: int = 0
    exceeds: bool = False
    exempt: bool = False
    message: str | None = None
    largest_runs: list[StorageRunResponse] = Field(default_factory=list)


class DraftChecksResponse(BaseModel):
    """POST /repository/datasets/{id}/checks: the rules of the tree the draft fails. A submit
    refuses for an error (422 `cross_rules_failed`, one entry each); a warning is shown and
    refuses nothing."""

    errors: list[CheckFinding]
    #: The warnings and the notes (`level` says which).
    warnings: list[CheckFinding]
    #: False when the dataset files could not be read, so coverage was not judged; a warning says so.
    files_checked: bool
    #: What a submit would ask SLURM for; `null` when the snapshot has no measured run.
    compute: SerializeAsAny[ComputeEstimateResponse] | None = None
    #: The caller's run storage against this draft's estimate (ADR 0058); null when it could not be read.
    storage: StorageCheckResponse | None = None


class InitPreviewLine(BaseModel):
    #: The 1-based line of the init the draft started from (`same`, `del`); null for an `add`.
    no: int | None
    kind: Literal["same", "del", "add"]
    #: One line, without its line ending.
    text: str
    #: The line is one the gateway or the toolkit writes when the run is staged.
    gateway: bool


class InitPreviewResponse(BaseModel):
    """POST /repository/datasets/{id}/init-preview and /wbm-code/{version}/init-preview: the init of a
    draft as it will run, as a line diff against the init it starts from (`app.wbm_init.preview`). A
    preview: the toolkit writes the final file."""

    version: str
    #: `snapshot`: the diff is against the snapshot's init; `empty`: a code basis, every line is an `add`.
    base: Literal["snapshot", "empty"]
    #: The init's file name when known (`wbm_test.init`).
    file: str | None
    lines: list[InitPreviewLine]
    #: Keys the draft replaces or adds.
    changed: int


class SubmitRequest(BaseModel):
    """POST /jobs/{job_id}/submit body, optional. `rerun` says the person asked
    for a simulation of a draft its snapshot already answers (the published output
    covers it), to check the snapshot reproduces itself. Without it such a
    draft is refused (`answered_by_published`, app.services.published_answer)."""

    rerun: bool = False
