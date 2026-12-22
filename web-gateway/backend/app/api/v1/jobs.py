"""Jobs API — drafts, submit, list, status, cancel, logs."""

import asyncio
import contextlib
import copy
import dataclasses
import logging
import math
import posixpath
import random
import re
import string
import uuid
from datetime import datetime, timezone
from typing import Literal, Sequence, get_args

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, StrictBool, ValidationError
from slurmly.exceptions import (
    InvalidJobSpec,
    SbatchError,
    SbatchParseError,
    SlurmlyError,
)

from app.core.audit import AuditCategory, log_event
from app.core.authz import (
    CurrentUser,
    can,
    require_active_user,
    require_permission,
    require_submitter,
)
from app.core.config import settings
from app.core.database import get_db
from app.core.roles import Permission, Role
from app.models.job import (
    ACTIVE_STATUSES,
    CANCELLABLE_STATUSES,
    MAX_ABOUT_NAME_LENGTH,
    MAX_CORES,
    MAX_RUN_SECONDS,
    TERMINAL_STATUSES,
    CodeBasis,
    CodeDeriveRequest,
    DatasetFork,
    JobBasis,
    JobListResponse,
    JobLogResponse,
    JobDB,
    JobParameters,
    JobResponse,
    JobStatsResponse,
    JobStatus,
    JobStatusResponse,
    LogStream,
    ModelInputState,
    PartialAbout,
    PublishRequest,
    SimulationDeriveRequest,
    SimulationUpdateRequest,
    SlurmConfig,
    StorageCheckResponse,
    SubmitRequest,
    read_stored_parameters,
    real_time,
    run_fields,
    verdict_fields,
)
from app.models.user import TokenPayload
from app.services import (
    anvil_scratch,
    code_run,
    compute_estimate,
    draft_basis,
    job_live,
    job_script,
    draft_inputs,
    model_parameters,
    point_sampling,
    publish,
    published_answer,
    run_start,
    run_storage,
    sbatch_refusal,
    slurm,
    spool_check,
    test_run,
    wbm_code,
)
from app.wbm_init import compose as wbm_compose
from app.wbm_init import cross_rules, model_input
from app.wbm_init import forks as wbm_forks
from app.wbm_init import tree as wbm_tree
from app.wbm_init import validate as wbm_validate

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/jobs", tags=["jobs"])


def _require_workspace() -> None:
    """Refuse a draft's creation, edit, run or publish while `WORKSPACE_ENABLED`
    is off, before anything else about the request is looked at."""
    if not settings.WORKSPACE_ENABLED:
        raise _error(
            status.HTTP_403_FORBIDDEN,
            "workspace_disabled",
            "The Workspace is not available on this site yet.",
        )


_WORKSPACE = [Depends(_require_workspace)]


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _generate_sim_id(now: datetime) -> str:
    date_part = now.strftime("%Y%m%d")
    rand_part = "".join(random.choices(string.hexdigits[:16].lower(), k=6))
    return f"sim-{date_part}-{rand_part}"


def _resolve_model_input(
    job_doc: dict, dataset_doc: dict | None, catalogue_ids: set[str]
) -> tuple[list[str], ModelInputState]:
    """Which model inputs `job_doc` effectively uses, and which of the three
    states (`app.models.job.ModelInputState`) produced that answer (T1).
    Pure — a plain dict standing in for `db.jobs`, another for `db.datasets`,
    a plain `set` standing in for a `model_inputs` existence check — so the
    states are tested directly with no Mongo (tests/test_jobs_drafts.py).

    - `job_doc["model_input_ids"]` set -> "chosen", that list as it is, regardless of
      whether its ids are in the catalogue (a save only stores ids the catalogue holds, ADR 0046
      section 2; a document stored before the list may hold a `model_input_id`, which is not read).
    - unset, and every input in the base snapshot's `uses.modelInputs` is in
      `catalogue_ids` -> "inherited", those ids in the snapshot's order.
    - unset, and one of them is not in `catalogue_ids` (or there is no base
      snapshot to read them from at all) -> "inherited-missing".
    """
    own = job_doc.get("model_input_ids")
    if own:
        return list(own), "chosen"

    inherited = model_input.linked_ids(dataset_doc or {})
    if inherited and all(i in catalogue_ids for i in inherited):
        return list(inherited), "inherited"
    return list(inherited), "inherited-missing"


async def _resolve_effective_model_input(doc: dict) -> tuple[list[str], ModelInputState]:
    """`_resolve_model_input`'s Mongo-fetching half — kept separate so the
    decision itself stays pure and testable. Only called for a single
    snapshot draft (derive/get/patch), never per-row from `list_jobs`
    (plan.md's second risk: N resolves on the list page). A code basis (ADR 0050) has no base
    list to inherit: its own list is what it uses, `chosen` even when it is empty."""
    if draft_basis.is_code(draft_basis.basis_of(doc)):
        return list(doc.get("model_input_ids") or []), "chosen"
    db = get_db()
    # `datasets`/`model_inputs` documents are envelopes (app.models.repository.build_envelope
    # / .from_metadata_json): unwrap to the spec document right after the fetch.
    dataset_envelope = await db.datasets.find_one({"_id": doc["dataset_id"]})
    dataset_doc = (dataset_envelope or {}).get("document")

    catalogue_ids: set[str] = set()
    if not doc.get("model_input_ids"):
        for inherited_id in model_input.linked_ids(dataset_doc or {}):
            if await db.model_inputs.find_one({"_id": inherited_id}) is not None:
                catalogue_ids.add(inherited_id)

    return _resolve_model_input(doc, dataset_doc, catalogue_ids)


def _doc_to_response(
    doc: dict,
    *,
    effective: tuple[list[str], ModelInputState] | None = None,
) -> JobResponse:
    effective_ids, effective_state = effective if effective is not None else (None, None)
    return JobResponse(
        id=doc["_id"],
        sim_id=doc.get("sim_id", ""),
        user_id=doc["user_id"],
        dataset_id=doc.get("dataset_id"),
        dataset_title=doc["dataset_title"],
        basis=draft_basis.basis_of(doc),
        slug=doc.get("slug"),
        about=doc.get("about"),
        model_input_ids=doc.get("model_input_ids"),
        effective_model_input_ids=effective_ids,
        effective_model_input_state=effective_state,
        slurm_job_id=doc.get("slurm_job_id"),
        slurm_job_name=doc.get("slurm_job_name", ""),
        status=doc["status"],
        status_reason=doc.get("status_reason"),
        parameters=doc["parameters"],
        slurm_config=doc["slurm_config"],
        created_at=doc["created_at"],
        submitted_at=doc.get("submitted_at"),
        started_at=real_time(doc.get("started_at")),
        completed_at=real_time(doc.get("completed_at")),
        updated_at=doc.get("updated_at"),
        output_s3_key=doc.get("output_s3_key"),
        toolkit=doc.get("toolkit"),
        work_dir=doc.get("work_dir"),
        remote_job_dir=doc.get("remote_job_dir"),
        last_submit_error=doc.get("last_submit_error"),
        publish=doc.get("publish"),
        test_run=doc.get("test_run"),
        **verdict_fields(doc),
        **run_fields(doc),
    )


def _status_response(doc: dict, live: dict | None = None) -> JobStatusResponse:
    """What the polling endpoint and the cancel route answer with. `live` is
    the SLURM-derived part, which only the polling endpoint gives."""
    return JobStatusResponse(
        job_id=doc["_id"],
        sim_id=doc.get("sim_id"),
        status=doc["status"],
        slurm_job_id=doc.get("slurm_job_id"),
        submitted_at=doc.get("submitted_at"),
        started_at=real_time(doc.get("started_at")),
        completed_at=real_time(doc.get("completed_at")),
        status_reason=doc.get("status_reason"),
        work_dir=doc.get("work_dir"),
        basis=draft_basis.basis_of(doc),
        live=live,
        publish=doc.get("publish"),
        test_run=doc.get("test_run"),
        **verdict_fields(doc),
        **run_fields(doc),
    )


def _is_owner(doc: dict, user: TokenPayload) -> bool:
    """Pure ownership check against an already-fetched document."""
    return doc["user_id"] == user.sub


def _can_access_job(
    doc: dict, user: TokenPayload, escalated: Permission | None
) -> bool:
    """Whether `user` may act on `doc`: its owner, or a holder of
    `escalated` (None: the owner alone). Pure — a dict standing in for a Mongo document, a
    TokenPayload standing in for the authenticated caller — so the second-
    user isolation guarantee (spec.md's acceptance criteria) is testable
    without Mongo or a request (tests/test_jobs_drafts.py)."""
    return _is_owner(doc, user) or (escalated is not None and can(user, escalated))


async def _get_job_for(
    job_id: str, user: TokenPayload, escalated: Permission | None
) -> dict:
    """Fetch a job the caller may act on: its owner, or a holder of `escalated`.

    The one door every by-id job route goes through. A job that exists but
    that the caller may not act on is a 404, identical to a missing one
    (ADR 0024): a 403 would confirm to a stranger that the id exists.

    The permission passed in matches the verb being performed (JOB_VIEW_ANY
    for read paths, JOB_CANCEL_ANY for cancel) rather than a single "is this
    an admin" check, so viewing and cancelling can be granted independently.
    Pass None for a verb with no "any" permission (edit, delete): the owner
    alone may perform it.
    """
    db = get_db()
    doc = await db.jobs.find_one({"_id": job_id})
    if doc is None or not _can_access_job(doc, user, escalated):
        raise HTTPException(status_code=404, detail="Job not found")
    return doc


def _is_editable(doc: dict) -> bool:
    """A snapshot draft may only be created, edited or deleted through the
    draft routes while it is still a draft (spec.md: "becomes read-only the
    moment it is submitted"). Pure — no Mongo, no request — so the refusal
    rule is testable directly (tests/test_jobs_drafts.py)."""
    return doc["status"] == "DRAFT"


def _new_draft_document(
    *,
    job_id: str,
    dataset_id: str | None,
    dataset_title: str,
    parameters: JobParameters,
    slug: str | None,
    user: TokenPayload,
    now: datetime,
    model_input_ids: Sequence[str] | None = None,
    about: dict | None = None,
    slurm_config: SlurmConfig | None = None,
    basis: JobBasis | None = None,
) -> dict:
    """Build a fresh draft's Mongo document. Pure — no Mongo, no request —
    so the property that matters is directly testable: `sim_id` is a real
    simulation id only once a draft is actually submitted (`submit_job`
    mints one via `_generate_sim_id`), so a draft has to omit the field
    entirely rather than default it to `""`. `db.jobs`'s `sim_id` index is
    `unique=True, sparse=True` — sparse only excludes documents where the
    field is *missing*, not merely falsy or null, so `sim_id: ""` (or even
    `sim_id: None`) on every draft would collide with the first draft ever
    created and 500 on the second (found in review of this commit).

    `basis` is what the draft starts from (ADR 0050); left out it is the snapshot `dataset_id`. A code
    basis has no `dataset_id` (None) and always a list of model inputs, `[]` until a choice reads one;
    a snapshot basis keeps None for "the base snapshot's own"."""
    if basis is None:
        basis = draft_basis.basis_of({"dataset_id": dataset_id})
    own_ids = list(model_input_ids) if model_input_ids else ([] if draft_basis.is_code(basis) else None)
    return {
        "_id": job_id,
        "user_id": user.sub,
        "user_email": user.email,
        "dataset_id": dataset_id,
        "dataset_title": dataset_title,
        "basis": draft_basis.stored(basis),
        "slug": slug,
        "about": about,
        "model_input_ids": own_ids,
        "slurm_job_id": None,
        "slurm_job_name": "",
        "status": "DRAFT",
        "status_reason": None,
        "parameters": parameters.model_dump(),
        "slurm_config": (slurm_config or SlurmConfig()).model_dump(),
        "internal_job_id": None,
        "remote_job_dir": None,
        "remote_script_path": None,
        "stdout_path": None,
        "stderr_path": None,
        "slurmly_submitted_at": None,
        "output_s3_key": None,
        "created_at": now,
        "submitted_at": None,
        "started_at": None,
        "completed_at": None,
        "updated_at": now,
    }


_COPY_SUFFIX = re.compile(r" \(copy(?: (\d+))?\)$")


def _duplicate_document(
    source: dict,
    *,
    job_id: str,
    user: TokenPayload,
    now: datetime,
    dataset_title: str,
) -> dict:
    """A new draft that starts with `source`'s settings. Pure. It is built by
    `_new_draft_document` from an explicit list of what a copy takes (the
    snapshot, slug, about, model input, parameters, compute), never from the
    source's own document: every SLURM, verdict, cancel and files field, `sim_id`
    (the sparse unique index would refuse a second one) and `orphan_sim_ids` (the
    sweep runs scancel on them) belong to the simulation that was, and a field added to a
    job later is left out of a copy until someone decides it belongs in one.
    `dataset_title` is read from the snapshot again by the caller, not copied."""
    about = copy.deepcopy(source.get("about"))
    if about and about.get("name"):
        # a copy of a copy counts up ("X (copy)" -> "X (copy 2)") rather than piling suffixes
        base, number = about["name"], 1
        if (m := _COPY_SUFFIX.search(base)) and m.start() > 0:
            base, number = base[: m.start()], int(m.group(1) or 1) + 1
        suffix = " (copy)" if number == 1 else f" (copy {number})"
        # the copy's name stays within the limit a name may have: the source's is cut, not the suffix
        about["name"] = f"{base[: MAX_ABOUT_NAME_LENGTH - len(suffix)].rstrip()}{suffix}"
    return _new_draft_document(
        job_id=job_id,
        # a copy starts from what its source did, a code version as much as a snapshot (ADR 0050)
        basis=draft_basis.basis_of(source),
        dataset_id=source.get("dataset_id"),
        dataset_title=dataset_title,
        parameters=JobParameters.model_validate(read_stored_parameters(source["parameters"])),
        slug=source.get("slug"),
        user=user,
        now=now,
        # The source's list of model inputs goes with its parameters: they choose datasets of
        # those inputs, and a copy that kept the choices and not the inputs would read files
        # its list lacks. (An earlier rule copied no model input, when one could not be set.)
        model_input_ids=source.get("model_input_ids"),
        about=about,
        slurm_config=SlurmConfig(**(source.get("slurm_config") or {})),
    )


def _derive_simulation_parameters(dataset_doc: dict) -> JobParameters:
    """Build a new snapshot draft's parameters from a published catalogue entry
    (T4): the temporal coverage and output variables it was run with become
    the starting point a user overrides, rather than a blank form. Pure —
    takes a plain dict, returns a new model, touches no Mongo — the source
    document is read here and nowhere written back to. Submit compares the
    draft against the same derivation (`job_script.run_overrides`)."""
    return job_script.snapshot_defaults(dataset_doc)


def _job_scope_query(user: TokenPayload, user_id: str | None) -> dict:
    """Build the Mongo user-scope filter for a job list/stats query.

    Defaults to the caller's own jobs even for staff/admin — an operator's
    dashboard doesn't silently turn into a site-wide firehose. Passing
    user_id="*" (or another user's id) requires JOB_VIEW_ANY.
    """
    if user_id is None or user_id == user.sub:
        return {"user_id": user.sub}
    if not can(user, Permission.JOB_VIEW_ANY):
        raise HTTPException(
            status_code=403, detail="Requires permission: job:view:any"
        )
    return {} if user_id == "*" else {"user_id": user_id}


# ---------------------------------------------------------------------------
# POST /jobs/derive/{dataset_id}  —  New snapshot draft from a snapshot
# ---------------------------------------------------------------------------
#
# One of the two ways a snapshot draft is created (the other is the duplicate
# route below; spec.md, "Out of scope": starting one from scratch needs a
# model-input catalogue the gateway does not have yet). It is created as a
# draft — no Slurm submission happens here — inheriting its dataset, title and
# parameters from the published catalogue entry named in the path. `datasets`
# is only ever read by this route, never written to: the source snapshot is
# untouched by deriving from it.


async def _derived_draft(
    dataset_id: str,
    slug: str | None,
    model_input_ids: Sequence[str] | None,
    user: TokenPayload,
    *,
    job_id: str,
) -> dict:
    """The draft document that deriving from `dataset_id` creates. Reads the
    snapshot, writes nothing: the POST route inserts the result, the GET route
    only shows it, and both build it here so a default cannot drift between
    the preview and what is stored. A list of model inputs given at creation
    goes through the rules of a save (`_settle`): a base input swapped for
    another of its category has the fields that read it repointed."""
    db = get_db()
    # Envelope shape (mission 2026-09-23-catalogue-envelope) — unwrap to the
    # spec document.
    dataset_envelope = await db.datasets.find_one({"_id": dataset_id})
    if dataset_envelope is None:
        raise HTTPException(
            status_code=404, detail=f"Dataset '{dataset_id}' not found"
        )
    dataset_doc = dataset_envelope["document"]
    await _refuse_code_not_current(dataset_doc)

    parameters = _derive_simulation_parameters(dataset_doc)
    own_ids = None
    if model_input_ids is not None:
        settled = await _settle(
            dataset_id,
            dataset_doc,
            custom_params=parameters.custom_params or {},
            forks=parameters.forks or (),
            variables=parameters.variables,
            stored_ids=None,
            sent_ids=list(model_input_ids),
            has_sent=True,
        )
        parameters = parameters.model_copy(
            update={
                "custom_params": settled.kept or parameters.custom_params,
                "forks": settled.forks or parameters.forks,
            }
        )
        own_ids = settled.model_input_ids

    return _new_draft_document(
        job_id=job_id,
        dataset_id=dataset_id,
        dataset_title=dataset_doc.get("about", {}).get("name", dataset_id),
        parameters=parameters,
        slug=slug,
        user=user,
        now=datetime.now(timezone.utc),
        model_input_ids=own_ids,
    )


@router.post(
    "/derive/{dataset_id}",
    response_model=JobResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=_WORKSPACE,
)
async def derive_simulation(
    dataset_id: str,
    body: SimulationDeriveRequest = SimulationDeriveRequest(),
    user: TokenPayload = Depends(require_active_user),
):
    db = get_db()
    job_id = str(uuid.uuid4())
    doc = await _derived_draft(
        dataset_id, body.slug, body.model_input_ids, user, job_id=job_id
    )
    await db.jobs.insert_one(doc)

    await log_event(
        "simulation_derived",
        actor_id=user.sub,
        actor_email=user.email,
        target_id=job_id,
        category=AuditCategory.JOB,
        detail={"dataset_id": dataset_id},
    )

    effective = await _resolve_effective_model_input(doc)
    return _doc_to_response(doc, effective=effective)


# GET /jobs/derive/{dataset_id} previews what the POST above would store, for
# the new-snapshot-draft screen that shows a snapshot draft until the user saves it.
# Nothing is written and nothing is audited. `id` is "" (JobResponse.id is a
# plain str): there is no job to point at. Declared before `GET /{job_id}` so
# "derive" is never read as a job id (that route has one path segment, this one
# has two, so they cannot collide today; the test pins it).


@router.get("/derive/{dataset_id}", response_model=JobResponse)
async def preview_derived_simulation(
    dataset_id: str,
    user: TokenPayload = Depends(require_active_user),
):
    doc = await _derived_draft(dataset_id, None, None, user, job_id="")
    effective = await _resolve_effective_model_input(doc)
    return _doc_to_response(doc, effective=effective)


# ---------------------------------------------------------------------------
# POST /jobs/derive-code  —  New snapshot draft from a WBM code version (ADR 0050)
# ---------------------------------------------------------------------------
#
# The third way a draft is created: from a code version and nothing else, for a researcher whose new
# snapshot is not a variation of a published one. The draft starts empty (no period, the tree's
# default outputs, no custom parameters, no model input) and the wizard asks for the required inputs
# (`app.wbm_init.required`). Gated and owned like `derive`. Declared before `/{job_id}/...` so
# "derive-code" is never read as a job id.


async def _code_draft(
    name: str, version: str, slug: str | None, user: TokenPayload, *, job_id: str
) -> dict:
    """The draft document that starting from the WBM code `version` creates. Reads the manifest, writes
    nothing: the POST route inserts it and the GET route only shows it. 422 `wbm_code_not_current`,
    `wbm_code_unknown` or `wbm_code_no_container` for a version a draft cannot start from, 503
    `wbm_code_manifest_unreadable` when the manifest cannot be read (this check does not fail open: see
    `draft_basis.require_startable`), 503 `model_code_version_missing` for a version the parameter tree
    does not know."""
    try:
        await draft_basis.require_startable(name, version)
    except draft_basis.NotStartable as exc:
        raise _error(
            status.HTTP_503_SERVICE_UNAVAILABLE
            if exc.code == "wbm_code_manifest_unreadable"
            else status.HTTP_422_UNPROCESSABLE_ENTITY,
            exc.code,
            exc.message,
            **exc.extra,
        )
    basis = CodeBasis(name=name, version=version)
    try:
        model_parameters.load_code(version)
        default = wbm_tree.default_of(wbm_tree.tree_version(version), wbm_compose.OUTPUT_VARS)
        default_variables = [str(v) for v in default] if isinstance(default, list) else []
    except model_parameters.Unavailable as exc:
        raise _error(status.HTTP_503_SERVICE_UNAVAILABLE, exc.code, exc.message)
    return _new_draft_document(
        job_id=job_id,
        basis=basis,
        dataset_id=None,
        dataset_title=draft_basis.title_of(basis),
        # no period: a code basis has no default one (ADR 0050 section 4); the outputs start at the tree's default
        parameters=JobParameters(temporal_range_start="", temporal_range_end="", variables=default_variables),
        slug=slug,
        user=user,
        now=datetime.now(timezone.utc),
    )


@router.post(
    "/derive-code",
    response_model=JobResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=_WORKSPACE,
)
async def derive_from_code(
    body: CodeDeriveRequest,
    user: TokenPayload = Depends(require_active_user),
):
    db = get_db()
    job_id = str(uuid.uuid4())
    doc = await _code_draft(body.name, body.version, body.slug, user, job_id=job_id)
    await db.jobs.insert_one(doc)

    await log_event(
        "simulation_derived_from_code",
        actor_id=user.sub,
        actor_email=user.email,
        target_id=job_id,
        category=AuditCategory.JOB,
        detail={"code_name": body.name, "code_version": body.version},
    )
    effective = await _resolve_effective_model_input(doc)
    return _doc_to_response(doc, effective=effective)


# GET /jobs/derive-code/{name}/{version} previews what the POST above would store, as
# GET /jobs/derive/{dataset_id} does for a snapshot: the wizard shows the draft until the person saves it.
# Nothing is written; `id` is "".


@router.get("/derive-code/{name}/{version}", response_model=JobResponse)
async def preview_code_draft(
    name: str,
    version: str,
    user: TokenPayload = Depends(require_active_user),
):
    doc = await _code_draft(name, version, None, user, job_id="")
    effective = await _resolve_effective_model_input(doc)
    return _doc_to_response(doc, effective=effective)


# ---------------------------------------------------------------------------
# POST /jobs/{job_id}/duplicate  —  New draft from a snapshot draft of one's own
# ---------------------------------------------------------------------------
#
# The second creation path: a new draft that starts from the settings of one of
# the caller's own snapshot drafts, whatever its status. Owner only, like edit and
# delete; the copy is the caller's, and the source is read, never written.


@router.post(
    "/{job_id}/duplicate",
    response_model=JobResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=_WORKSPACE,
)
async def duplicate_simulation(
    job_id: str,
    user: TokenPayload = Depends(require_active_user),
):
    db = get_db()
    source = await _get_job_for(job_id, user, None)
    basis = draft_basis.basis_of(source)
    if isinstance(basis, CodeBasis):
        title = draft_basis.title_of(basis)
    else:
        envelope = await db.datasets.find_one({"_id": source["dataset_id"]})
        if envelope is None:
            raise _error(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "snapshot_not_found",
                "The model snapshot this snapshot draft is based on is no longer in the "
                "repository, so it can't be copied.",
            )
        title = envelope["document"].get("about", {}).get("name", source["dataset_id"])

    now = datetime.now(timezone.utc)
    new_id = str(uuid.uuid4())
    doc = _duplicate_document(
        source,
        job_id=new_id,
        user=user,
        now=now,
        dataset_title=title,
    )
    await db.jobs.insert_one(doc)

    await log_event(
        "simulation_duplicated",
        actor_id=user.sub,
        actor_email=user.email,
        target_id=new_id,
        category=AuditCategory.JOB,
        detail={"source_id": job_id, "dataset_id": source.get("dataset_id")}
        | ({"basis": draft_basis.stored(basis)} if isinstance(basis, CodeBasis) else {}),
    )

    effective = await _resolve_effective_model_input(doc)
    return _doc_to_response(doc, effective=effective)


# ---------------------------------------------------------------------------
# PATCH /jobs/{job_id}  —  Edit while draft
# ---------------------------------------------------------------------------


@router.patch("/{job_id}", response_model=JobResponse, dependencies=_WORKSPACE)
async def update_simulation(
    job_id: str,
    body: SimulationUpdateRequest,
    user: TokenPayload = Depends(require_permission(Permission.JOB_EDIT_OWN)),
):
    db = get_db()
    # No "any" edit permission: mutating someone else's private, unpublished
    # snapshot draft is out of scope (see app.core.roles), so the owner alone
    # passes — and everyone else, JOB_VIEW_ANY holders included, gets the
    # same 404 as for a missing id.
    doc = await _get_job_for(job_id, user, None)
    if not _is_editable(doc):
        raise _not_a_draft(doc["status"])

    changes = body.model_dump(exclude_unset=True, mode="json")
    if not changes:
        effective = await _resolve_effective_model_input(doc)
        return _doc_to_response(doc, effective=effective)

    about_set: dict = {}
    about_unset: dict = {}
    if "about" in changes and changes["about"] is not None:
        # Key by key: what the client sends replaces those keys and no others,
        # so a client that edits only `name` leaves `creator` and `keywords`
        # as they were. `PartialAbout` makes every key nullable, and the dump
        # below drops nulls, so a stored `about` never holds one; a null key in
        # the request therefore means "remove this key" and nothing else.
        # `about: null` (the whole block) is not merged and clears it.
        merged = {**(doc.get("about") or {}), **changes["about"]}
        merged = {key: value for key, value in merged.items() if value is not None}
        try:
            validated = PartialAbout.model_validate(merged)
        except ValidationError as exc:
            raise _error(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "invalid_about",
                f"The about block is not valid once merged: {exc.errors()[0]['msg']}",
            )
        merged_about = validated.model_dump(exclude_none=True, mode="json")
        # Written key by key (`about.name`), never the merged block whole: two edits of different keys
        # that read the same stored block would otherwise each write it back without the other's key.
        sent_about = changes.pop("about")
        if isinstance(doc.get("about"), dict) and merged_about:
            about_set = {f"about.{key}": merged_about[key] for key in sent_about if key in merged_about}
            about_unset = {f"about.{key}": "" for key in sent_about if key not in merged_about}
        else:
            # nothing stored to write into (or nothing left of it): the block is set or cleared whole
            about_set, about_unset = {"about": merged_about or None}, {}

    basis = draft_basis.basis_of(doc)
    code = isinstance(basis, CodeBasis)
    envelope = None
    if "parameters" in changes:
        if code:
            # A code basis has no snapshot to hold a start, its post-processing or its measured cost
            # against, so `_refuse_unaligned_start` and `_refuse_unavailable_post_processing` are
            # skipped: the start's alignment is a finding of the checklist (`wbm_init.required`), and
            # the climatology needs a PostProcessing block no composed init has (ADR 0050).
            if changes["parameters"].get("post_processing") == "climatology":
                raise _error(
                    status.HTTP_422_UNPROCESSABLE_ENTITY,
                    "climatology_unavailable",
                    "Climatology is not available for a snapshot that starts from a WBM code version: "
                    "it has no post-processing settings or measured time yet. Choose the daily, monthly "
                    "and yearly output.",
                )
        else:
            # Only a start that changes is checked: a draft whose stored start the
            # rule now refuses (saved before the rule, or the snapshot's own) can
            # still have its end date or variables edited. Submit checks every start.
            start = changes["parameters"]["temporal_range_start"]
            stored_start = (doc.get("parameters") or {}).get("temporal_range_start")
            envelope = await db.datasets.find_one({"_id": doc["dataset_id"]})
            if envelope is not None and start != stored_start:
                await _refuse_unaligned_start(doc["dataset_id"], envelope["document"], start)
            if envelope is not None and changes["parameters"].get("post_processing") is not None:
                await _refuse_unavailable_post_processing(
                    doc["dataset_id"], envelope["document"], changes["parameters"]["post_processing"]
                )

    sent_list = "model_input_ids" in changes
    if "parameters" in changes or sent_list:
        # The parameters being saved, else the stored ones: a list sent alone swaps inputs, which
        # repoints the fields of the stored parameters that read them.
        parameters = changes["parameters"] if "parameters" in changes else copy.deepcopy(doc["parameters"])
        custom_params = parameters.get("custom_params")
        forks = parameters.get("forks")
        stored_ids = doc.get("model_input_ids")
        if code:
            # the stand-in snapshot of a code basis (`draft_basis.snapshot_of`): nothing to inherit
            snapshot_id, snapshot_doc = draft_basis.NO_SNAPSHOT_ID, draft_basis.snapshot_of(basis)
        else:
            if envelope is None:
                envelope = await db.datasets.find_one({"_id": doc["dataset_id"]})
            snapshot_id = doc["dataset_id"]
            snapshot_doc = envelope["document"] if envelope is not None else None
        if snapshot_doc is None and sent_list:
            raise _error(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "snapshot_not_found",
                "The model snapshot this snapshot draft is based on is no longer in the repository, "
                "so its model inputs cannot be changed.",
            )
        if snapshot_doc is not None and (custom_params or forks or sent_list or stored_ids):
            # What equals the snapshot's own value is not a change and is not kept.
            # The variables it is checked against are the ones being saved with it, else
            # the stored draft's.
            settled = await _settle(
                snapshot_id,
                snapshot_doc,
                basis=basis,
                custom_params=custom_params or {},
                forks=[DatasetFork(**f) for f in forks or ()],
                variables=parameters.get("variables") or (),
                stored_ids=stored_ids,
                sent_ids=changes.get("model_input_ids"),
                has_sent=sent_list,
            )
            if custom_params or settled.kept:
                parameters["custom_params"] = settled.kept
            if forks:
                parameters["forks"] = [f.model_dump(mode="json") for f in settled.forks]
            changes["parameters"] = parameters
            # a code basis has no base list for None to stand for: the list is always kept
            changes["model_input_ids"] = (
                settled.model_input_ids if settled.model_input_ids is not None or not code else []
            )

    if "slurm_config" in changes:
        # Only the fields the client sent change; `null` goes back to the
        # snapshot's recommended compute.
        sent = changes["slurm_config"]
        stored = doc.get("slurm_config") or {}
        changes["slurm_config"] = SlurmConfig(
            **({} if sent is None else {**stored, **sent})
        ).model_dump()

    changes["updated_at"] = datetime.now(timezone.utc)
    # The status is part of the filter: a submit or a delete between the read
    # above and here must not have an edit written under it.
    update: dict = {"$set": {**changes, **about_set}}
    if about_unset:
        update["$unset"] = about_unset
    written = await db.jobs.update_one({"_id": job_id, "status": "DRAFT"}, update)
    updated = await db.jobs.find_one({"_id": job_id})
    if written.matched_count == 0:
        if updated is None:
            raise HTTPException(status_code=404, detail="Job not found")
        raise _not_a_draft(updated["status"])
    if updated is None:
        # A delete landed between the write and the re-read.
        raise HTTPException(status_code=404, detail="Job not found")
    effective = await _resolve_effective_model_input(updated)
    return _doc_to_response(updated, effective=effective)


# ---------------------------------------------------------------------------
# POST /jobs/{job_id}/submit  —  Run a draft on Anvil
# ---------------------------------------------------------------------------
#
# The one way a snapshot draft reaches SLURM (ADR 0025): the owner's DRAFT becomes
# a slurmly batch job whose body fetches the snapshot and runs `openghm sim
# run`. The draft is claimed first with a conditional update, so two submits
# cannot both pass; if Anvil then refuses or cannot be reached, it is handed
# back as a DRAFT with `last_submit_error`, never left in a state SLURM does
# not know about.


def _error(http_status: int, code: str, message: str, **extra) -> HTTPException:
    """An HTTPException whose `detail` is `{"code", "message", **extra}`, the
    same shape `app.core.authz` refuses with."""
    return HTTPException(
        status_code=http_status, detail={"code": code, "message": message, **extra}
    )


def _code_of(snapshot: dict) -> tuple[str, str]:
    """The (name, version) a snapshot's `uses.modelCode` names, for a message."""
    code = (snapshot.get("uses") or {}).get("modelCode") or {}
    return code.get("name") or wbm_code.CODE_NAME, code.get("version") or "?"


async def _refuse_code_not_current(snapshot: dict) -> None:
    """422 `wbm_code_not_current` when a NEW snapshot draft would start from a snapshot
    whose WBM code is not `current` in the manifest (`legacy`, `withdrawn`, `unlisted` or
    `mismatch`). A manifest that cannot be read, or a snapshot that names no code, is
    `unknown` and refuses nothing. Only the two ways a draft starts from a catalogue
    snapshot ask this: a copy of an existing draft carries its base and does not."""
    state, manifest = await wbm_code.state_of(snapshot)
    if state in ("current", "unknown"):
        return
    name, version = _code_of(snapshot)
    current = manifest.current if manifest is not None else []
    if state == "legacy":
        why = "is legacy: snapshots on it keep working, but no new snapshot draft starts from them"
    elif state == "withdrawn":
        reason = manifest.versions[version].reason if manifest is not None else None
        why = "was withdrawn" + (f": {reason}" if reason else "")
    elif state == "mismatch":
        why = "is listed, but this snapshot's code does not match the listed one (its tree hash differs)"
    else:
        why = "is not in the list of published WBM code versions"
    raise _error(
        status.HTTP_422_UNPROCESSABLE_ENTITY,
        "wbm_code_not_current",
        f"This snapshot runs {name.upper()} code {version}, which {why}, so a new snapshot "
        "draft cannot start from it."
        + (f" Start from a snapshot on current code ({', '.join(current)})." if current else ""),
        version=version,
        state=state,
        current=current,
    )


async def _refuse_withdrawn_or_mismatched_code(snapshot: dict) -> None:
    """422 `wbm_code_withdrawn` (with the manifest's `reason`) or `wbm_code_mismatch` when the
    snapshot a draft runs on has withdrawn code, or code that is not the bytes the manifest
    lists for its version. `legacy`, `unlisted` and `unknown` (an unreadable manifest) do not
    refuse: a draft already started keeps working."""
    state, manifest = await wbm_code.state_of(snapshot)
    if state not in ("withdrawn", "mismatch"):
        return
    name, version = _code_of(snapshot)
    if state == "withdrawn":
        reason = manifest.versions[version].reason if manifest is not None else None
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "wbm_code_withdrawn",
            f"{name.upper()} code {version} was withdrawn"
            + (f": {reason}" if reason else " as known to be bad")
            + ". A snapshot draft on this snapshot cannot be run.",
            version=version,
            reason=reason,
        )
    raise _error(
        status.HTTP_422_UNPROCESSABLE_ENTITY,
        "wbm_code_mismatch",
        f"This snapshot's code is not the {name.upper()} {version} that was published: its tree "
        "hash differs from the listed one. A snapshot draft on this snapshot cannot be run.",
        version=version,
    )


def _not_a_draft(current: str) -> HTTPException:
    return _error(
        status.HTTP_409_CONFLICT,
        "not_a_draft",
        f"Only a snapshot draft that is still being edited can be changed; this one is {current}.",
    )


@dataclasses.dataclass
class _Settled:
    """What a save of a draft's parameters and list comes to (`_settle`)."""

    #: `custom_params` without what equals the snapshot's own value, a swapped input's fields repointed.
    kept: dict[str, str]
    forks: list[DatasetFork]
    #: The list to store: None when it is the base snapshot's own, in its order.
    model_input_ids: list[str] | None
    #: The snapshot's parameters, None when there was nothing to check them for (no choices, no copies and no
    #: swap), so the init was not read.
    loaded: model_parameters.Loaded | None


async def _load_parameters(
    basis: JobBasis | None, snapshot: dict, snapshot_id: str
) -> model_parameters.Loaded:
    """The parameters a draft is checked against: the snapshot's init (a snapshot basis, or no basis
    given), or the composed base of a code basis (ADR 0050). Raises `model_parameters.Unavailable`."""
    if isinstance(basis, CodeBasis):
        return model_parameters.load_code(basis.version)
    return await model_parameters.load(snapshot, snapshot_id)


#: How many refused keys a 422 names; the rest are counted (`more_errors`).
_MAX_REFUSED_KEYS = 50


def _refuse_list(message: str, field: str = draft_inputs.LIST_FIELD) -> HTTPException:
    return _error(
        status.HTTP_422_UNPROCESSABLE_ENTITY,
        "invalid_model_inputs",
        f"This list of model inputs cannot be used: {message}",
        errors={field: message},
    )


async def settle_run_changes(
    dataset_id: str,
    snapshot: dict,
    parameters,
    model_input_ids: Sequence[str] | None,
    basis: JobBasis | None = None,
) -> tuple[_Settled | None, dict[str, job_script.ChangeValue], list[dict]]:
    """The draft's model parameters, checked against the tree and typed for the changes file:
    `(settled, custom_changes, fork_entries)`. `settled` is None when the draft has no custom
    parameters, copies or list (nothing was read). Shared by the submit and the spool check
    (ADR 0049), so both build the same changes file. Raises what `_settle` raises."""
    custom_changes: dict[str, job_script.ChangeValue] = {}
    fork_entries: list[dict] = []
    if not (parameters.custom_params or parameters.forks or model_input_ids):
        return None, custom_changes, fork_entries
    settled = await _settle(
        dataset_id,
        snapshot,
        basis=basis,
        custom_params=parameters.custom_params or {},
        forks=parameters.forks or (),
        variables=parameters.variables,
        stored_ids=model_input_ids,
    )
    if settled.loaded is not None:
        loaded = settled.loaded
        custom_changes = wbm_validate.typed_changes(settled.kept, loaded.resolved, loaded.values)
        # A fork does not repoint the run init by itself: the field's key is set to the copy.
        fork_entries, repointed = wbm_forks.plan(parameters.forks, loaded.resolved, loaded.values)
        custom_changes.update(repointed)
    return settled, custom_changes, fork_entries


def run_changes(
    parameters,
    snapshot: dict,
    own_post_processing: str | None,
    custom_changes: dict[str, job_script.ChangeValue],
) -> dict[str, job_script.ChangeValue]:
    """The init edits a run of this draft writes into its changes file: the custom parameters and,
    over them, the draft's own fields (they never overlap with custom parameters, which refuse a
    key a draft field owns). Raises `SubmitInputError`."""
    overrides = job_script.run_overrides(parameters, snapshot, own_post_processing)
    return {**custom_changes, **overrides.changes}


async def _settle(
    dataset_id: str,
    snapshot: dict,
    *,
    basis: JobBasis | None = None,
    custom_params: dict[str, str],
    forks: Sequence[DatasetFork] = (),
    variables: Sequence[str] = (),
    stored_ids: Sequence[str] | None = None,
    sent_ids: Sequence[str] | None = None,
    has_sent: bool = False,
) -> _Settled:
    """A draft's `custom_params` and list of model inputs as a save keeps them (ADR 0046 section 2),
    after checking the parameters against the parameter tree resolved for the snapshot's WBM
    version (`app.wbm_init.validate`).

    `stored_ids` is the list the draft has (None: its base snapshot's, `uses.modelInputs`); `sent_ids` is the
    list the client sent when `has_sent` (None then means the base's again). The rules are
    `app.services.draft_inputs`: a list that swaps a base input for another of its category repoints the
    fields that read the old input, here, before anything is checked; a dataset chosen from an input the list
    lacks adds it, and an input the draft added that no choice reads is dropped. 422 `invalid_model_inputs`
    (errors at `model_input_ids`) for a list that cannot be (a repeat, an id the catalogue does not hold, a
    base input removed rather than replaced, a replacement of another category); 422 `invalid_custom_params`
    with one message per refused key, among them a choice whose input would hold a path another input
    holds with different bytes, at the field of the choice; 503 `init_unavailable` when the snapshot's init
    cannot be read, since nothing can be checked without it; 422 `model_code_version_missing` for a snapshot
    with no WBM version the tree knows; 503 `model_input_unavailable` when a manifest cannot be read.
    `variables` is the draft's output list: a module is not switched off while it still holds an output that
    needs it. A module the snapshot has off is switched on with datasets of the draft's model inputs, which
    are read here only when `custom_params` names such a module or a marked field. The draft's dataset `forks`
    (ADR 0039) are checked with them, their messages at the field's path in the same `errors`.

    A code `basis` (ADR 0050) is given its stand-in `snapshot` (`draft_basis.snapshot_of`) and
    `dataset_id` `draft_basis.NO_SNAPSHOT_ID`: it links no model input, so every input of the list is one a
    choice added, and the parameters are those of `model_parameters.load_code` rather than a snapshot's init."""
    base = model_input.linked_ids(snapshot)
    previous = tuple(stored_ids) if stored_ids else base
    entries = await model_parameters.read_catalogue(get_db())
    catalogue = draft_inputs.Catalogue.of(entries)

    requested, swaps = previous, ()
    try:
        # A code basis has no base list, and its GET says `[]` for "no inputs yet": sending that back
        # is the same as sending `null`, not an empty list that "would run nothing".
        if has_sent and sent_ids is not None and not (isinstance(basis, CodeBasis) and not sent_ids):
            planned = draft_inputs.plan(base, previous, sent_ids, catalogue)
            requested, swaps = planned.listed, planned.swaps
        elif has_sent:
            requested, swaps = base, draft_inputs.swaps_between(base, previous, base, catalogue)
    except draft_inputs.ListError as exc:
        raise _refuse_list(exc.message, exc.field)

    if not (custom_params or forks or swaps):
        # nothing to check or repoint: a list sent alone only drops what no choice reads, so the init is not read
        final = draft_inputs.reconcile(base, requested, {}, catalogue)
        return _Settled({}, [], draft_inputs.stored_form(base, final), None)
    try:
        loaded = await _load_parameters(basis, snapshot, dataset_id)
    except model_parameters.Unavailable as exc:
        raise _error(
            status.HTTP_503_SERVICE_UNAVAILABLE
            if exc.code == "init_unavailable"
            else status.HTTP_422_UNPROCESSABLE_ENTITY,
            exc.code,
            exc.message,
        )
    custom = dict(custom_params)
    if swaps:
        moved = draft_inputs.repoint(swaps, custom, forks, loaded.resolved, loaded.values, catalogue)
        custom, forks = moved.custom_params, moved.forks
    kept = wbm_validate.drop_unchanged(custom, loaded.resolved, loaded.values)
    if wbm_tree.needs_choices(kept, loaded.resolved, loaded.values):
        # a module the snapshot has off, or a marked field: only the model inputs say what it can be given
        loaded = await model_parameters.with_choices(snapshot, dataset_id, loaded, entries, requested)
    errors = wbm_validate.validate(kept, loaded.resolved, loaded.values, variables, loaded.choices, forks)
    for path, message in wbm_forks.validate(forks, kept, loaded.resolved, loaded.values).items():
        errors.setdefault(path, message)

    candidates = (*loaded.choices.every(), *loaded.choices.files) if loaded.choices is not None else ()
    read = draft_inputs.reads(kept, forks, candidates, requested)
    final = draft_inputs.reconcile(base, requested, read, catalogue)
    if not errors and final != base:
        try:
            clashes = await draft_inputs.read_conflicts(final)
        except model_input.ModelInputError:
            raise _error(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "model_input_unavailable",
                "The model inputs could not be read right now, so the list cannot be checked. "
                "Try again in a few minutes.",
            )
        for clash in clashes:
            # a clash caused by a choice that added an input is that field's; one between inputs the list
            # already held (as sent, or a swap's) is the list's
            field = next(
                (read[i] for i in (clash.first, clash.second) if i in read and i not in requested),
                draft_inputs.LIST_FIELD,
            )
            errors.setdefault(field, draft_inputs.conflict_message(clash, catalogue))
    if not errors and forks:
        try:
            source = await model_input.source_of(dataset_id, snapshot, final)
        except model_input.ModelInputError:
            pass  # a model input that cannot be read refuses nothing here; the toolkit checks again
        else:
            errors = await wbm_forks.check_originals(source, forks)
            if not errors:
                forks = await wbm_forks.drop_no_ops(source, forks)
    if any(model_parameters.UNREADABLE_PHRASE in message for message in errors.values()):
        # the bucket failed, not the draft: a person can only try again, so it is no validation error
        raise _error(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "model_input_unavailable",
            "The model inputs could not be read right now, so the parameters cannot be checked. "
            "Try again in a few minutes.",
        )
    if errors:
        code = (
            "invalid_model_inputs"
            if set(errors) == {draft_inputs.LIST_FIELD}
            else "invalid_custom_params"
        )
        # A refusal names its keys and says why; past a page of them the rest is only counted, so the
        # answer stays the size of the first few mistakes however many a request carries.
        shown = dict(list(errors.items())[:_MAX_REFUSED_KEYS])
        more = len(errors) - len(shown)
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            code,
            "These model parameters cannot be used: "
            + "; ".join(f"{path}: {message}" for path, message in shown.items())
            + (f"; and {more} more." if more else ""),
            errors=shown,
            **({"more_errors": more} if more else {}),
        )
    return _Settled(kept, list(forks), draft_inputs.stored_form(base, final), loaded)


async def _refuse_unaligned_start(dataset_id: str, snapshot: dict, start: str) -> None:
    """422 when the snapshot's model cannot start a simulation on `start` (WBM writes a
    simulation's first step into band 1 of an output file, so a start must be the first
    day of one). Answered here, before the queue, instead of by the toolkit once
    the job runs; the toolkit's own check stays as the last line. A rule that
    cannot be read blocks nothing."""
    alignment = await run_start.run_start_alignment(snapshot, dataset_id)
    temporal = (snapshot.get("simulation") or {}).get("temporalCoverage") or {}
    violation = run_start.check_run_start(
        alignment,
        start,
        snapshot_start=temporal.get("start"),
        snapshot_end=temporal.get("end"),
    )
    if violation is not None:
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "run_start_not_aligned",
            violation.message,
            suggested_start=violation.suggested_start,
        )


async def _refuse_unavailable_post_processing(
    dataset_id: str, snapshot: dict, value: str | None
) -> None:
    """422 when the draft asks for a post-processing choice that cannot be had.

    Two refusals, in this order. `post_processing_unavailable`: the draft asks for a
    choice (`standard` or `climatology`) of a snapshot whose init has no
    `PostProcessing` block with a `Run` to set, where the toolkit refuses the change
    after a queue wait. `climatology_unavailable`: the draft asks for `climatology`
    while `CLIMATOLOGY_ENABLED` is off, or of a snapshot with no measured
    post-processing time (`recommendedCompute.postProcessingWalltime`), so there is
    no walltime to ask SLURM for. That gate only stops a draft from asking for it: a
    snapshot whose own init already says `Run => 1` still post-processes when it is
    run with its defaults. A choice the draft leaves unset (`None`, the snapshot's own) is never
    refused, and an init that cannot be read blocks nothing."""
    if value is None:
        return
    rules = await run_start.read_init_rules(snapshot, dataset_id)
    if rules is not None and rules.post_processing == "none":
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "post_processing_unavailable",
            "This snapshot's init has no post-processing setting to change, so its "
            "post-processing choice cannot be set. Leave it as the snapshot's own.",
        )
    if value == "climatology" and not settings.CLIMATOLOGY_ENABLED:
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "climatology_unavailable",
            "Climatology is not available yet: WBM's post-processing time grows with a "
            "snapshot's size and period and is not planned for yet. Choose the daily, "
            "monthly and yearly output.",
        )
    if value == "climatology" and job_script.post_processing_walltime(snapshot) is None:
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "climatology_unavailable",
            "Climatology is not available for this snapshot yet: its post-processing "
            "time has not been measured, so there is no walltime to ask for. Choose "
            "the daily, monthly and yearly output.",
        )


def _refuse_run_over_limit(
    snapshot: dict, post_processing: bool, shape: compute_estimate.DraftShape | None = None
) -> None:
    """422 `run_over_limit` when the run is estimated to take longer than one
    simulation may (`MAX_RUN_SECONDS`, 2 weeks), as it is (not capped at one job's
    limit). A snapshot with a measured first run is held to the estimate of this
    draft (`compute_estimate.estimate` for its days and network, post-processing
    included when the run post-processes: the same estimate the job is submitted
    with); any other to the snapshot's recommended walltime
    (`job_script.run_over_limit`). Only a submit refuses it, like the run-date
    checks: the wizard says it before the click (`submitProblems`). A snapshot
    with no usable estimate blocks nothing here (`resolve_compute` reports that)."""
    found = compute_estimate.estimate(snapshot, shape, post_processing)
    if found is not None:
        over = found.time_seconds if found.time_seconds > MAX_RUN_SECONDS else None
        without = compute_estimate.estimate(snapshot, shape, False)
        fits_without = without is not None and without.time_seconds <= MAX_RUN_SECONDS
        basis = found.basis
    else:
        over = job_script.run_over_limit(snapshot, post_processing)
        fits_without = job_script.run_over_limit(snapshot, False) is None
        basis = None
    if over is None:
        return
    # The post-processing is in the estimate only when the snapshot measured it.
    includes_post_processing = post_processing and job_script.post_processing_walltime(snapshot) is not None
    # What a draft can drop is the post-processing, and the sentence says so only
    # when that would be enough.
    advice = " Turn post-processing off to run it." if includes_post_processing and fits_without else ""
    if basis is None:
        what = f"the reference run{' and its post-processing' if includes_post_processing else ''}"
    else:
        what = (
            f"estimated for this draft's period{' and network' if basis == 'scaled_network' else ''} "
            f"from the snapshot's measured run{' and its post-processing' if includes_post_processing else ''}"
        )
    raise _error(
        status.HTTP_422_UNPROCESSABLE_ENTITY,
        "run_over_limit",
        f"This simulation is estimated to take about {job_script.describe_days(over)} "
        f"({what}), over the {MAX_RUN_SECONDS // (7 * 24 * 3600)}-week limit for one simulation.{advice}",
        estimated_seconds=over,
        limit_seconds=MAX_RUN_SECONDS,
    )


async def _refuse_over_storage(
    user: TokenPayload, job_id: str, found: run_storage.StorageEstimate | None
) -> None:
    """409 `storage_quota_exceeded` when the run's estimate, added to what the caller's other runs hold on
    scratch, passes their limit in bytes or in files (ADR 0058); the message says what to delete. admin
    and staff are exempt, as from the active-job limit. A run that cannot be sized refuses nothing. The
    draft itself holds nothing yet, so it is left out of the sum."""
    check = await run_storage.check(get_db(), user.sub, found, exclude_job_id=job_id)
    if not check.refused:
        return
    raise _error(
        status.HTTP_409_CONFLICT,
        "storage_quota_exceeded",
        check.message() or "This simulation would pass your run storage limit.",
        **storage_details(check),
    )


def storage_details(check: run_storage.StorageCheck) -> dict:
    """The numbers of a `StorageCheck` as a refusal and the checks answer them."""
    return dict(
        estimated_bytes=check.estimate.bytes if check.estimate else None,
        estimated_files=check.estimate.files if check.estimate else None,
        used_bytes=check.used_bytes,
        used_files=check.used_files,
        quota_bytes=check.quota_bytes,
        quota_files=check.quota_files,
        largest_runs=list(check.largest),
    )


async def _refuse_dates_outside_aggregation(
    dataset_id: str, snapshot: dict, start: str, end: str
) -> None:
    """422 when the run dates contradict the snapshot's multi-year aggregation
    window, which WBM would only say once the job runs ("Aggregation multi-year
    start is outside of the run dates"). Only a submit refuses: an edit saves
    whatever the person is part-way through typing, and the wizard says it on
    the field. A window that cannot be read blocks nothing."""
    rules = await run_start.read_init_rules(snapshot, dataset_id)
    if rules is None:
        return
    temporal = (snapshot.get("simulation") or {}).get("temporalCoverage") or {}
    violation = run_start.check_run_dates(
        rules.aggregation_start_year,
        start,
        end,
        snapshot_start=temporal.get("start"),
        snapshot_end=temporal.get("end"),
    )
    if violation is not None:
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "run_dates_outside_aggregation",
            violation.message,
            fields=list(violation.fields),
            aggregation_start_year=violation.aggregation_start_year,
            latest_start=violation.latest_start,
            earliest_end=violation.earliest_end,
        )


async def _draft_shape(job: JobDB, snapshot: dict) -> compute_estimate.DraftShape | None:
    """What of the draft sets its cost (`compute_estimate.draft_shape`), or None when the
    snapshot has no measured run to estimate from, which asks for nothing to be read."""
    if compute_estimate.measured_first(snapshot) is None:
        return None
    return await compute_estimate.draft_shape(
        snapshot, job.dataset_id, job.parameters, job.model_input_ids, get_db()
    )


#: What a submit waits for the spool check at most (ADR 0049 section 4): the toolkit's own limit.
_SUBMIT_SPOOL_CHECK_SECONDS = anvil_scratch.SPOOL_HAS_TIMEOUT_SECONDS


async def _cache_holds_days(
    job: JobDB,
    snapshot: dict,
    shape: compute_estimate.DraftShape | None,
    post_processing: bool,
    changes_file: str | None,
    listed: Sequence[str] | None,
) -> bool:
    """Whether a submit may ask SLURM for the *again* time (ADR 0049 section 4): the snapshot has a
    usable `measured.again` for this draft and a fresh spool check, made now, says `cached`. Never
    raises and never waits past `_SUBMIT_SPOOL_CHECK_SECONDS`; any failure, timeout or other state is
    False (the first time stays asked). No check is made when there is no again figure."""
    found = compute_estimate.estimate(snapshot, shape, post_processing, job.slurm_config.cores)
    if found is None or found.walltime_again is None:
        return False
    try:
        answer = await asyncio.wait_for(
            spool_check.check(job.dataset_id, changes_file, listed, fresh=True),
            timeout=_SUBMIT_SPOOL_CHECK_SECONDS,
        )
    except asyncio.CancelledError:
        raise
    except Exception:  # noqa: BLE001 - the check never fails or delays a submit (a timeout included)
        logger.warning("Job %s: spool check at submit failed; asking the first time", job.id, exc_info=True)
        return False
    return getattr(answer, "state", None) == "cached"


def _peak_rss(doc: dict) -> str | None:
    """The largest peak memory (sacct's form) over the draft's jobs, the continuations' included; None when
    none was recorded."""
    rss = [
        (compute_estimate.parse_max_rss(str(v)) or 0, str(v))
        for v in [doc.get("slurm_max_rss"), *(p.get("slurm_max_rss") for p in doc.get("previous_jobs") or [])]
        if v
    ]
    return max(rss)[1] if rss else None


async def _run_facts(doc: dict, snapshot: dict) -> publish.RunFacts:
    """What the draft's run measured that a publish records (`publish.RunFacts`): the days it
    simulated, the largest peak memory over its jobs (the continuations' included), and whether it
    was the first of its spool variant (`outcome.spool_first`; absent counts as first)."""
    shape = await compute_estimate.draft_shape(
        snapshot,
        doc["dataset_id"],
        JobParameters.model_validate(read_stored_parameters(doc.get("parameters") or {})),
        doc.get("model_input_ids"),
        get_db(),
    )
    spool_first = (doc.get("outcome") or {}).get("spool_first")
    return publish.RunFacts(shape.simulated_days, _peak_rss(doc), spool_first is not False)


async def _cross_rule_checks(job: JobDB, snapshot: dict) -> cross_rules.Checks | None:
    """The tree's cross rules for the draft as stored (`app.wbm_init.cross_rules`), or None when
    the snapshot's parameters cannot be read (no init, no WBM version the tree knows): nothing
    can be judged then, which blocks nothing, like the run-date checks."""
    try:
        loaded = await model_parameters.load(snapshot, job.dataset_id)
    except model_parameters.Unavailable:
        return None
    return await cross_rules.check(
        job.dataset_id,
        snapshot,
        loaded,
        job.parameters,
        await model_parameters.read_catalogue(get_db()),
        job.model_input_ids,
    )


async def _refuse_failed_cross_rules(job: JobDB, snapshot: dict) -> None:
    """422 `cross_rules_failed` with one entry per error rule the draft fails, before the queue:
    a dataset that ends early or a Msk output without its block passes WBM's one-step test and
    stops the real run, after the wait and perhaps months of simulated time. A warning refuses
    nothing, and neither does a file store that could not be read."""
    checks = await _cross_rule_checks(job, snapshot)
    if checks is None or not checks.errors:
        return
    raise _error(
        status.HTTP_422_UNPROCESSABLE_ENTITY,
        "cross_rules_failed",
        "This draft would stop when it runs, so it was not sent: "
        + " ".join(f.message for f in checks.errors),
        errors=[dataclasses.asdict(f) for f in checks.errors],
    )


_ANVIL_NOT_CONFIGURED = (
    "This gateway is not set up to run simulations on Anvil yet. "
    "Ask an administrator. Your draft is unchanged."
)
_SUBMIT_UNEXPECTED = (
    "The submit failed unexpectedly, so anything it started on Anvil was cancelled. "
    "Your draft is unchanged. Try again, and if it keeps failing, tell an administrator."
)
_ANVIL_UNREACHABLE = (
    "Anvil could not be reached, so nothing was submitted. "
    "Your draft is unchanged. Try again in a few minutes."
)


def _sbatch_refusal_message(
    exc: Exception, unchanged: str = "Your draft is unchanged.", *, advice: bool = True
) -> str:
    return sbatch_refusal.refusal_message(exc, unchanged, advice=advice)


async def _record_refusal(job_id: str, user_id: str, exc: HTTPException) -> None:
    """Keep a submit's refusal as the draft's `last_submit_error`, replacing
    whatever an earlier try left there: the person who reopens the draft is told
    why the last submit did not go, never why an older one did not. A refusal
    that is not a `{code, message}` (a bare 404) says nothing to keep. Never
    raises: a failed write must not change the answer to the submit."""
    detail = exc.detail
    if not isinstance(detail, dict) or "code" not in detail or "message" not in detail:
        return
    try:
        await get_db().jobs.update_one(
            {"_id": job_id, "user_id": user_id, "status": "DRAFT"},
            {
                "$set": {
                    "last_submit_error": {
                        "code": detail["code"],
                        "message": detail["message"],
                        "at": datetime.now(timezone.utc),
                    }
                }
            },
        )
    except Exception as err:
        logger.warning("Could not record the refusal of the submit of %s: %s", job_id, err)


@contextlib.asynccontextmanager
async def _refusals_kept(job_id: str, user_id: str):
    """Whatever refuses inside is also written to the draft (`_record_refusal`)."""
    try:
        yield
    except HTTPException as exc:
        await _record_refusal(job_id, user_id, exc)
        raise


async def _submitter(job_id: str, user: CurrentUser) -> TokenPayload:
    """`require_submitter`, which also keeps its refusal (an account not
    allowed to run, the active-job limit) on the draft the submit was for."""
    try:
        return await require_submitter(user)
    except HTTPException as exc:
        await _record_refusal(job_id, user.sub, exc)
        raise


@dataclasses.dataclass(frozen=True)
class _CodeRun:
    """What the submit of a code-basis draft sends (`_prepare_code_run`)."""

    snapshot: dict
    sim_id: str
    work_dir: str
    body: str
    cores: int
    walltime: str
    toolkit: dict
    now: datetime
    #: What the run is estimated to hold on scratch (ADR 0058); None for a test run and for a run that
    #: cannot be sized.
    storage: run_storage.StorageEstimate | None = None


async def _refuse_code_unrunnable(basis: CodeBasis) -> None:
    """The refusals of the code a draft starts from, at submit. Unlike a new draft (`wbm_code_not_current`)
    a draft already started may run on `legacy` code, as a snapshot draft may; withdrawn code, a version the
    manifest does not list (`wbm_code_unknown`), one with no image pinned (`wbm_code_no_container`) and a
    manifest that cannot be read (503 `wbm_code_manifest_unreadable`: the image comes from it) refuse."""
    manifest = await wbm_code.get_manifest() if basis.name == wbm_code.CODE_NAME else None
    if manifest is None:
        raise _error(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "wbm_code_manifest_unreadable",
            "The list of published WBM code versions could not be read right now, so this draft cannot "
            "be run. Your draft is unchanged. Try again in a few minutes.",
        )
    entry = manifest.versions.get(basis.version)
    if entry is None:
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "wbm_code_unknown",
            f"WBM {basis.version} is not a published code version, so this draft cannot be run.",
            version=basis.version,
        )
    if entry.status == "withdrawn":
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "wbm_code_withdrawn",
            f"WBM code {basis.version} was withdrawn"
            + (f": {entry.reason}" if entry.reason else " as known to be bad")
            + ". A snapshot that starts from it cannot be run.",
            version=basis.version,
            reason=entry.reason,
        )
    if entry.container is None:
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "wbm_code_no_container",
            f"WBM {basis.version} has no container image pinned, so a run on it cannot start. "
            "Ask an administrator to pin one.",
            version=basis.version,
        )


async def _prepare_code_run(job: JobDB, basis: CodeBasis, *, test: bool = False) -> _CodeRun:
    """Everything the submit of a code-basis draft (ADR 0050) checks and renders, up to the claim.

    Refusals, in this order, all before anything is claimed: the code's own (`_refuse_code_unrunnable`);
    503 `anvil_not_configured`; 422 `unsupported_fields`, `climatology_unavailable`, `invalid_custom_params`
    and `invalid_model_inputs` (`settle_run_changes`, as for a snapshot); 503 `init_unavailable`;
    422 `cross_rules_failed` with the required inputs the draft lacks and the tree's error rules, each
    `{rule, level, message, paths}` as the checks endpoint answers them (the same `code_run.check`);
    422 `compute_not_estimable` (the network's cells are unknown), `run_over_limit` and
    `run_over_memory_limit`. Then the init is composed whole with the run's own id (`wbm_init.compose`),
    sent as a changes file with `"base": "empty"` and the code version, and the body fetches the code and
    runs `sim run --code`, with cores and walltime from the cells estimate (`code_run.estimate`).

    `test` prepares a test run (ADR 0057) of the draft instead: the same checks and body (`-test`, a fresh
    spool), except that a run over the time limit is not refused (a test is a minute, whatever the run
    is) and the walltime in the plan is the run's, unused."""
    await _refuse_code_unrunnable(basis)
    if not slurm.toolkit_configured():
        raise _error(status.HTTP_503_SERVICE_UNAVAILABLE, "anvil_not_configured", _ANVIL_NOT_CONFIGURED)
    snapshot = draft_basis.snapshot_of(basis)
    db = get_db()
    fields = job_script.unsupported_fields(job.parameters, snapshot)
    if fields:
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "unsupported_fields",
            "These settings cannot run yet, because a run cannot apply them: "
            f"{', '.join(fields)}. Reset them and submit again.",
            fields=fields,
        )
    if job.parameters.post_processing == "climatology":
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "climatology_unavailable",
            "Climatology is not available for a snapshot that starts from a WBM code version: "
            "it has no post-processing settings or measured time yet. Choose the daily, monthly "
            "and yearly output.",
        )
    listed = list(job.model_input_ids or [])
    # the parameters and the list checked again against the tree, as a snapshot draft's are
    settled, _changes, _forks = await settle_run_changes(
        draft_basis.NO_SNAPSHOT_ID, snapshot, job.parameters, listed, basis=basis
    )
    if settled is not None and list(settled.model_input_ids or []) != listed:
        raise _refuse_list(
            "it does not match the datasets chosen for this draft. Save the draft again, then submit it."
        )
    try:
        checked = await code_run.check(basis.version, job.parameters, listed, db)
    except model_parameters.Unavailable as exc:
        raise _error(
            status.HTTP_503_SERVICE_UNAVAILABLE if exc.code == "init_unavailable" else status.HTTP_422_UNPROCESSABLE_ENTITY,
            exc.code,
            exc.message,
        )
    if checked.errors:
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "cross_rules_failed",
            "This draft would stop when it runs, so it was not sent: "
            + " ".join(e["message"] for e in checked.errors),
            errors=checked.errors,
        )
    found = await code_run.estimate(basis.version, job.parameters, listed, job.slurm_config.cores, checked, db)
    if found is None:
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "compute_not_estimable",
            "This draft's run cannot be sized: the river network's cells are not recorded in its model "
            "input, so the cores and time to ask for are not known. Ask an administrator to add them.",
        )
    if found.time_seconds > MAX_RUN_SECONDS and not test:
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "run_over_limit",
            f"This simulation is estimated to take about {job_script.describe_days(found.time_seconds)} "
            "(estimated for this draft's period and network from its cells, not from a measured run), "
            f"over the {MAX_RUN_SECONDS // (7 * 24 * 3600)}-week limit for one simulation.",
            estimated_seconds=found.time_seconds,
            limit_seconds=MAX_RUN_SECONDS,
        )
    if found.over_memory:
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "run_over_memory_limit",
            f"This simulation is estimated to need about {found.memory_bytes / 1e9:.0f} GB, more than one job "
            f"can have ({MAX_CORES} cores of {compute_estimate.MEMORY_PER_CORE_BYTES // 2**20} MiB).",
            memory_bytes=found.memory_bytes,
            limit_bytes=MAX_CORES * compute_estimate.MEMORY_PER_CORE_BYTES,
        )
    now = datetime.now(timezone.utc)
    sim_id = _generate_sim_id(now)
    home = settings.ANVIL_OPENGHM_HOME.rstrip("/")
    work_dir = posixpath.join(settings.ANVIL_OUTPUT_BASE, sim_id)
    try:
        # the run's `ID` is its simulation id with the hyphens WBM's own id (and `compose`) does not take
        # turned into underscores; the folder the toolkit writes to is still named for the simulation id
        composed = wbm_compose.compose(
            job.parameters, wbm_tree.tree_version(basis.version), run_id=sim_id.replace("-", "_"), choices=checked.loaded.choices
        )
        body = job_script.render_job_body(
            snapshot_id=draft_basis.NO_SNAPSHOT_ID,
            sim_id=sim_id,
            openghm_home=home,
            cache_dir=settings.ANVIL_CACHE_DIR,
            fetch_lock=settings.ANVIL_FETCH_LOCK,
            work_dir=work_dir,
            changes=composed.changes,
            forks=composed.forks,
            walltime=found.walltime,
            model_input_ids=listed,
            code=basis.version,
            cores=found.cores,
            test=test,
        )
        toolkit = {"home": home, "commit": job_script.toolkit_commit(home)}
    except (job_script.SubmitInputError, ValueError) as exc:
        raise _error(status.HTTP_422_UNPROCESSABLE_ENTITY, "invalid_parameters", str(exc))
    storage = None if test else await run_storage.code_estimate(basis.version, job.parameters, listed, checked.loaded, db)
    return _CodeRun(snapshot, sim_id, work_dir, body, found.cores, found.walltime, toolkit, now, storage)


@router.post(
    "/{job_id}/submit",
    response_model=JobResponse,
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=_WORKSPACE,
)
async def submit_simulation(
    job_id: str,
    body: SubmitRequest | None = None,
    user: TokenPayload = Depends(_submitter),
):
    db = get_db()
    # Owner only, like edit and delete: no "any" permission submits someone
    # else's draft, and everyone else gets the 404 a missing id gets.
    doc = await _get_job_for(job_id, user, None)
    if not _is_editable(doc):
        raise _error(
            status.HTTP_409_CONFLICT,
            "not_a_draft",
            f"Only a snapshot draft that is still being edited can be submitted; this one is {doc['status']}.",
        )
    if (doc.get("test_run") or {}).get("state") == "testing":
        raise _error(
            status.HTTP_409_CONFLICT,
            "test_run_active",
            "A test run of this snapshot draft is still going. Cancel it or wait for its result, then submit.",
        )

    # Every refusal below is kept on the draft as `last_submit_error`, so a
    # reopened draft never shows the reason of an earlier try.
    async with _refusals_kept(job_id, user.sub):
        basis = draft_basis.basis_of(doc)
        code_run_plan: _CodeRun | None = None
        storage: run_storage.StorageEstimate | None = None
        if isinstance(basis, CodeBasis):
            # ADR 0050: a draft that starts from a WBM code version. Nothing below the `else` applies to
            # it (the base snapshot, its published answer, the spool cache check, the snapshot's
            # recommended compute and measured cost); `_prepare_code_run` makes its own checks and plan.
            job = JobDB(**doc)
            code_run_plan = await _prepare_code_run(job, basis)
            snapshot = code_run_plan.snapshot
            rerun = False
            post_processing = False
            shape = None
            sim_id, work_dir, body = code_run_plan.sim_id, code_run_plan.work_dir, code_run_plan.body
            cores, walltime, continuation_walltime = code_run_plan.cores, code_run_plan.walltime, None
            compute_asked = "first"
            toolkit = code_run_plan.toolkit
            now = code_run_plan.now
            storage = code_run_plan.storage
        else:
            envelope = await db.datasets.find_one({"_id": doc["dataset_id"]})
            if envelope is None:
                raise _error(
                    status.HTTP_422_UNPROCESSABLE_ENTITY,
                    "snapshot_not_found",
                    "The snapshot this snapshot draft is based on is no longer in the repository.",
                )
            snapshot = envelope["document"]
            await _refuse_withdrawn_or_mismatched_code(snapshot)
            job = JobDB(**doc)
            rerun = body is not None and body.rerun

            # A draft the snapshot's published output already answers is not queued
            # (ADR 0029) unless the person asks for a rerun. Before the Anvil check, so
            # it answers the same with or without Anvil. A bucket that cannot be listed
            # blocks nothing, like the run-date checks below: the answer is unknown, and
            # an unchecked submit is a rerun the person can still make on purpose.
            if not rerun:
                try:
                    answered = await published_answer.answer(
                        job.dataset_id, snapshot, job.parameters, job.model_input_ids
                    )
                except (published_answer.InvalidPeriod, published_answer.ListingUnavailable):
                    answered = None  # the checks below say what is wrong with the dates
                if answered is not None and answered.answered:
                    raise _error(
                        status.HTTP_409_CONFLICT,
                        "answered_by_published",
                        "This snapshot's published results already answer this snapshot draft, "
                        "so nothing was queued. Open the published files, or ask for a "
                        "rerun to check that the snapshot reproduces itself (it uses "
                        "allocation).",
                    )

            if not slurm.toolkit_configured():
                raise _error(
                    status.HTTP_503_SERVICE_UNAVAILABLE,
                    "anvil_not_configured",
                    _ANVIL_NOT_CONFIGURED,
                )

            fields = job_script.unsupported_fields(job.parameters, snapshot)
            if fields:
                raise _error(
                    status.HTTP_422_UNPROCESSABLE_ENTITY,
                    "unsupported_fields",
                    "These settings cannot run yet, because a run cannot apply them: "
                    f"{', '.join(fields)}. Reset them to the snapshot's own values "
                    "and submit again.",
                    fields=fields,
                )

            # The draft's model parameters, checked again against the tree: the snapshot
            # and the tree do not change under a draft, but nothing else vouches for a
            # stored draft. Typed for the changes file.
            settled, custom_changes, fork_entries = await settle_run_changes(
                job.dataset_id, snapshot, job.parameters, job.model_input_ids
            )
            if settled is not None:
                if settled.model_input_ids != (list(job.model_input_ids) if job.model_input_ids else None):
                    # a save keeps the list in step with the choices: one that is not was not saved by this
                    # version, and the run would read other inputs than the draft shows
                    raise _refuse_list(
                        "it does not match the datasets chosen for this draft. Save the draft again, "
                        "then submit it."
                    )

            await _refuse_unavailable_post_processing(
                job.dataset_id, snapshot, job.parameters.post_processing
            )

            rules = await run_start.read_init_rules(snapshot, job.dataset_id)
            post_processing = job_script.runs_climatology(
                job.parameters, rules.post_processing if rules else None
            )
            shape = await _draft_shape(job, snapshot)
            _refuse_run_over_limit(snapshot, post_processing, shape)
            await _refuse_unaligned_start(
                job.dataset_id, snapshot, job.parameters.temporal_range_start
            )
            await _refuse_dates_outside_aggregation(
                job.dataset_id,
                snapshot,
                job.parameters.temporal_range_start,
                job.parameters.temporal_range_end,
            )
            await _refuse_failed_cross_rules(job, snapshot)
            storage = await run_storage.snapshot_estimate(
                snapshot, job.dataset_id, job.parameters, job.model_input_ids, db
            )

            now = datetime.now(timezone.utc)
            sim_id = _generate_sim_id(now)
            home = settings.ANVIL_OPENGHM_HOME.rstrip("/")
            work_dir = posixpath.join(settings.ANVIL_OUTPUT_BASE, sim_id)
            try:
                changes = run_changes(
                    job.parameters, snapshot, rules.post_processing if rules else None, custom_changes
                )
                code_version = job_script.model_code_version(snapshot)
                if changes and code_version is None:
                    # The changes file must name the WBM version it was written for
                    # (ADR 0038), and the toolkit refuses one that does not.
                    raise _error(
                        status.HTTP_422_UNPROCESSABLE_ENTITY,
                        "model_code_version_missing",
                        "This snapshot does not say which WBM version it runs "
                        "(uses.modelCode.version), so the changes in this draft cannot be "
                        "applied. Reset them to the snapshot's own values to run it as published.",
                    )
                # What sbatch is asked for (`--time`), told to the toolkit too so the
                # spool lease lasts as long as the job can. A recommendation over one
                # job's 96 h is capped there (`with_headroom`): the run continues in
                # a next job when SLURM stops it (ADR 0037), up to the 2-week limit
                # the refusal above holds a draft to.
                # The spool cache holding this draft's days asks the *again* walltime instead
                # (ADR 0049 section 4); the run limit above stays held against the first estimate.
                changes_file = (
                    job_script.render_changes_file(changes, code_version, fork_entries)
                    if (changes or fork_entries)
                    else None
                )
                listed, _ = job_script.run_model_inputs(job.model_input_ids, model_input.linked_ids(snapshot))
                again = await _cache_holds_days(job, snapshot, shape, post_processing, changes_file, listed)
                compute_asked = "again" if again else "first"
                cores, walltime = slurm.resolve_compute(
                    job.slurm_config, snapshot, post_processing, shape, again=again
                )
                # A continuation asks the full time: its cache may have been pruned meanwhile.
                continuation_walltime = None
                if again:
                    _, continuation_walltime = slurm.resolve_compute(
                        job.slurm_config, snapshot, post_processing, shape
                    )
                logger.info("Job %s asks the %s time: --time %s, %s cores", job_id, compute_asked, walltime, cores)
                body = job_script.render_job_body(
                    snapshot_id=job.dataset_id,
                    sim_id=sim_id,
                    openghm_home=home,
                    cache_dir=settings.ANVIL_CACHE_DIR,
                    fetch_lock=settings.ANVIL_FETCH_LOCK,
                    work_dir=work_dir,
                    changes=changes,
                    forks=fork_entries,
                    code_version=code_version,
                    walltime=continuation_walltime or walltime,
                    model_input_ids=job.model_input_ids,
                    snapshot_model_input_ids=model_input.linked_ids(snapshot),
                )
                toolkit = {"home": home, "commit": job_script.toolkit_commit(home)}
            except job_script.SubmitInputError as exc:
                raise _error(status.HTTP_422_UNPROCESSABLE_ENTITY, "invalid_parameters", str(exc))

        # The run's own disk (ADR 0058): after every refusal that is about the draft, before the claim.
        await _refuse_over_storage(user, job_id, storage)

    # The claim. `updated_at` is part of the filter so that a PATCH landing
    # between the read above and here is not submitted half-rendered.
    claimed = await db.jobs.update_one(
        {"_id": job_id, "status": "DRAFT", "updated_at": doc["updated_at"]},
        {
            "$set": {
                "status": "SUBMITTED",
                "sim_id": sim_id,
                "slurm_job_name": sim_id,
                "toolkit": toolkit,
                "work_dir": work_dir,
                # What this submit sends, kept for the continuation (ADR 0037):
                # the next job runs this same script with these same cores and walltime.
                "submit_script": {
                    "body": body,
                    "cores": cores,
                    "walltime": walltime,
                    "continuation_walltime": continuation_walltime,
                },
                "compute_asked": compute_asked,
                "storage_estimate": run_storage.estimate_to_record(storage),
                "status_reason": None,
                "updated_at": now,
            },
            "$unset": {"last_submit_error": "", "files_usage": "", "files_expired_at": ""},
        },
    )
    if claimed.matched_count == 0:
        raise _error(
            status.HTTP_409_CONFLICT,
            "not_a_draft",
            "This snapshot draft was changed or already submitted. Reload it and try again.",
        )
    job = JobDB(**(await db.jobs.find_one({"_id": job_id})))

    try:
        # a code basis has no snapshot to resolve cores and walltime from: the plan's are asked for
        extra = {"compute": (cores, walltime)} if code_run_plan is not None else {}
        submitted = await slurm.submit_job(job, snapshot, body, post_processing, shape, **extra)
    except Exception as exc:
        maybe_sent = False
        if isinstance(exc, slurm.AnvilNotConfigured):
            http_status, code, message = (
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "anvil_not_configured",
                _ANVIL_NOT_CONFIGURED,
            )
        elif isinstance(exc, (SbatchError, InvalidJobSpec)):
            http_status, code, message = (
                status.HTTP_502_BAD_GATEWAY,
                "sbatch_rejected",
                _sbatch_refusal_message(exc),
            )
            if isinstance(exc, SbatchError):
                # slurmly made its job directory before sbatch said no, and
                # keeps no record of it: nothing else will ever remove it.
                await slurm.remove_failed_submit_dirs(sim_id)
        elif isinstance(exc, job_script.SubmitInputError):
            http_status, code, message = (
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "invalid_parameters",
                str(exc),
            )
        elif isinstance(exc, (SlurmlyError, OSError, asyncio.TimeoutError)):
            # Includes SbatchParseError: sbatch ran but its answer was lost,
            # so a job may exist that this gateway never learned the id of.
            http_status, code, message = (
                status.HTTP_503_SERVICE_UNAVAILABLE,
                "anvil_unreachable",
                _ANVIL_UNREACHABLE,
            )
            maybe_sent = True
        else:
            # Anything else may have been raised after sbatch ran (parsing its
            # answer, building the record), so a job may exist: it is treated
            # like a lost answer, scancelled by name or kept for the sweep.
            logger.exception("Job %s submit failed unexpectedly", job_id)
            http_status, code, message = (
                status.HTTP_500_INTERNAL_SERVER_ERROR,
                "internal_error",
                _SUBMIT_UNEXPECTED,
            )
            maybe_sent = True
        logger.error("Job %s submit failed (%s): %s", job_id, code, exc)
        # The user is told nothing was submitted, so a job that was must go.
        # If scancel cannot run either, the sim_id stays on the draft and the
        # sweep retries it (ADR 0026).
        orphan = sim_id if maybe_sent and not await _scancel_attempt(sim_id) else None
        await _return_to_draft(job_id, code, message, orphan_sim_id=orphan)
        raise _error(http_status, code, message)

    done = datetime.now(timezone.utc)
    try:
        recorded = await db.jobs.update_one(
            {"_id": job_id, "status": "SUBMITTED"},
            {
                "$set": {
                    "slurm_job_id": submitted.slurm_job_id,
                    "internal_job_id": submitted.internal_job_id,
                    "remote_job_dir": submitted.remote_job_dir,
                    "remote_script_path": submitted.remote_script_path,
                    "stdout_path": submitted.stdout_path,
                    "stderr_path": submitted.stderr_path,
                    "slurmly_submitted_at": submitted.submitted_at,
                    "submitted_at": done,
                    "updated_at": done,
                }
            },
        )
    except Exception:
        # SLURM has the job and the gateway could not write its id. Nothing
        # tracks it, so it is cancelled now and the draft handed back; if the
        # database is down, the sweep does the same once it is up again
        # (`slurm.reconcile_interrupted_submits`).
        logger.exception("Job %s: sbatch took %s but its id was not recorded", job_id, submitted.slurm_job_id)
        await _abandon_submit(job_id, sim_id)
        raise
    if recorded.matched_count == 0:
        # Cancelled in the moments between the claim and SLURM's answer: the
        # job exists on Anvil but the user already said no to it.
        logger.warning("Job %s left SUBMITTED during submit; cancelling %s", job_id, submitted.slurm_job_id)
        try:
            await slurm.cancel_job(submitted.slurm_job_id)
        except Exception as exc:
            logger.error("scancel of orphaned %s failed: %s", submitted.slurm_job_id, exc)
            # Keep the name so the sweep retries it by name.
            await db.jobs.update_one({"_id": job_id}, {"$addToSet": {"orphan_sim_ids": sim_id}})
        # Keep where its files are, so a delete can remove them.
        await db.jobs.update_one(
            {"_id": job_id, "status": "CANCELLED"},
            {
                "$set": {
                    "slurm_job_id": submitted.slurm_job_id,
                    "internal_job_id": submitted.internal_job_id,
                    "remote_job_dir": submitted.remote_job_dir,
                    "remote_script_path": submitted.remote_script_path,
                    "stdout_path": submitted.stdout_path,
                    "stderr_path": submitted.stderr_path,
                    "slurmly_submitted_at": submitted.submitted_at,
                }
            },
        )

    await log_event(
        "job_submitted",
        actor_id=user.sub,
        actor_email=user.email,
        target_id=job_id,
        category=AuditCategory.JOB,
        detail={
            "sim_id": sim_id,
            "dataset_id": job.dataset_id,
            **(
                {"code_name": basis.name, "code_version": basis.version}
                if isinstance(basis, CodeBasis)
                else {}
            ),
            "slurm_job_id": submitted.slurm_job_id,
            "status": "SUBMITTED",
            **({"rerun": True} if rerun else {}),
        },
    )

    updated = await db.jobs.find_one({"_id": job_id})
    effective = await _resolve_effective_model_input(updated)
    return _doc_to_response(updated, effective=effective)


# ---------------------------------------------------------------------------
# POST /jobs/{id}/test-run  —  a test run of a draft (ADR 0057)
# ---------------------------------------------------------------------------
#
# A second, short SLURM job beside the draft: WBM with `-test` on the draft's own init, so its
# owner learns that it starts before the run uses allocation. The draft stays a DRAFT and the job is
# not its run: the result is the `test_run` record (`app.services.test_run`), which the sweep brings
# to a verdict. The checks are the submit's own that a test cannot do without (the snapshot, its
# code, the parameters, the period, the cross-rules), none that is about the size of the run.


async def _prepare_snapshot_test(job: JobDB) -> _CodeRun:
    """What the test of a snapshot-basis draft sends: the submit's checks up to the body, minus the
    published answer, the run limit and the post-processing availability (a test runs none), and the
    body with `test=True`. `walltime` in the plan is the run's, unused. Raises as the submit does."""
    db = get_db()
    envelope = await db.datasets.find_one({"_id": job.dataset_id})
    if envelope is None:
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "snapshot_not_found",
            "The snapshot this snapshot draft is based on is no longer in the repository.",
        )
    snapshot = envelope["document"]
    await _refuse_withdrawn_or_mismatched_code(snapshot)
    if not slurm.toolkit_configured():
        raise _error(status.HTTP_503_SERVICE_UNAVAILABLE, "anvil_not_configured", _ANVIL_NOT_CONFIGURED)
    fields = job_script.unsupported_fields(job.parameters, snapshot)
    if fields:
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "unsupported_fields",
            "These settings cannot run yet, because a run cannot apply them: "
            f"{', '.join(fields)}. Reset them to the snapshot's own values and test again.",
            fields=fields,
        )
    settled, custom_changes, fork_entries = await settle_run_changes(
        job.dataset_id, snapshot, job.parameters, job.model_input_ids
    )
    if settled is not None and settled.model_input_ids != (list(job.model_input_ids) if job.model_input_ids else None):
        raise _refuse_list(
            "it does not match the datasets chosen for this draft. Save the draft again, then test it."
        )
    rules = await run_start.read_init_rules(snapshot, job.dataset_id)
    post_processing = job_script.runs_climatology(job.parameters, rules.post_processing if rules else None)
    shape = await _draft_shape(job, snapshot)
    await _refuse_unaligned_start(job.dataset_id, snapshot, job.parameters.temporal_range_start)
    await _refuse_dates_outside_aggregation(
        job.dataset_id, snapshot, job.parameters.temporal_range_start, job.parameters.temporal_range_end
    )
    await _refuse_failed_cross_rules(job, snapshot)

    now = datetime.now(timezone.utc)
    sim_id = _generate_sim_id(now)
    home = settings.ANVIL_OPENGHM_HOME.rstrip("/")
    work_dir = posixpath.join(settings.ANVIL_OUTPUT_BASE, sim_id)
    try:
        changes = run_changes(
            job.parameters, snapshot, rules.post_processing if rules else None, custom_changes
        )
        code_version = job_script.model_code_version(snapshot)
        if changes and code_version is None:
            raise _error(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "model_code_version_missing",
                "This snapshot does not say which WBM version it runs (uses.modelCode.version), so the "
                "changes in this draft cannot be applied. Reset them to the snapshot's own values to test it.",
            )
        # A test asks for the cores its memory needs, not the draft's higher choice: more cores add no
        # speed to one time step (ADR 0048, 0057 section 4). A snapshot with no estimate keeps the draft's.
        sized = job.slurm_config
        if compute_estimate.estimate(snapshot, shape, post_processing, None) is not None:
            sized = sized.model_copy(update={"cores": None})
        cores, walltime = slurm.resolve_compute(sized, snapshot, post_processing, shape)
        body = job_script.render_job_body(
            snapshot_id=job.dataset_id,
            sim_id=sim_id,
            openghm_home=home,
            cache_dir=settings.ANVIL_CACHE_DIR,
            fetch_lock=settings.ANVIL_FETCH_LOCK,
            work_dir=work_dir,
            changes=changes,
            forks=fork_entries,
            code_version=code_version,
            walltime=settings.TEST_RUN_WALLTIME,
            model_input_ids=job.model_input_ids,
            snapshot_model_input_ids=model_input.linked_ids(snapshot),
            test=True,
        )
        toolkit = {"home": home, "commit": job_script.toolkit_commit(home)}
    except job_script.SubmitInputError as exc:
        raise _error(status.HTTP_422_UNPROCESSABLE_ENTITY, "invalid_parameters", str(exc))
    return _CodeRun(snapshot, sim_id, work_dir, body, cores, walltime, toolkit, now)


def _test_submit_failure(exc: Exception) -> tuple[int, str, str, bool]:
    """`(http status, code, message, maybe_sent)` for a test run's sbatch that did not come back with a
    job: as the submit words them. `maybe_sent`: a job may exist that the gateway never learned the id of."""
    if isinstance(exc, slurm.AnvilNotConfigured):
        return status.HTTP_503_SERVICE_UNAVAILABLE, "anvil_not_configured", _ANVIL_NOT_CONFIGURED, False
    if isinstance(exc, (SbatchError, InvalidJobSpec)):
        return (
            status.HTTP_502_BAD_GATEWAY,
            "sbatch_rejected",
            _sbatch_refusal_message(exc, "Nothing was started."),
            False,
        )
    if isinstance(exc, job_script.SubmitInputError):
        return status.HTTP_422_UNPROCESSABLE_ENTITY, "invalid_parameters", str(exc), False
    if isinstance(exc, (SlurmlyError, OSError, asyncio.TimeoutError)):
        return status.HTTP_503_SERVICE_UNAVAILABLE, "anvil_unreachable", _ANVIL_UNREACHABLE, True
    logger.exception("Test run submit failed unexpectedly")
    return status.HTTP_500_INTERNAL_SERVER_ERROR, "internal_error", _SUBMIT_UNEXPECTED, True


@router.post(
    "/{job_id}/test-run",
    response_model=JobResponse,
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=_WORKSPACE,
)
async def start_test_run(job_id: str, user: TokenPayload = Depends(require_submitter)):
    db = get_db()
    # Owner only, like submit: everyone else gets the 404 a missing id gets.
    doc = await _get_job_for(job_id, user, None)
    if not _is_editable(doc):
        raise _error(
            status.HTTP_409_CONFLICT,
            "not_a_draft",
            f"Only a snapshot draft that is still being edited can be tested; this one is {doc['status']}.",
        )
    previous = doc.get("test_run") or {}
    if previous.get("state") == "testing":
        raise _error(
            status.HTTP_409_CONFLICT,
            "test_run_active",
            "A test run of this snapshot draft is already going. Wait for its result, or cancel it.",
        )
    if user.role not in (Role.ADMIN, Role.STAFF):
        active = await db.jobs.count_documents({"user_id": user.sub, "test_run.state": "testing"})
        if active >= settings.TEST_RUN_MAX_ACTIVE_PER_USER:
            raise _error(
                status.HTTP_429_TOO_MANY_REQUESTS,
                "test_run_limit",
                f"You already have {active} test runs going. Wait for one to finish.",
                active=active,
                limit=settings.TEST_RUN_MAX_ACTIVE_PER_USER,
            )

    job = JobDB(**doc)
    basis = draft_basis.basis_of(doc)
    if isinstance(basis, CodeBasis):
        plan = await _prepare_code_run(job, basis, test=True)
    else:
        plan = await _prepare_snapshot_test(job)

    # An earlier test's directory on Anvil is replaced by this one's: it is only logs. A directory that
    # cannot be removed now is not a reason to refuse a test (it is logged, and a delete tries again).
    if previous.get("remote_job_dir") or previous.get("work_dir"):
        try:
            await test_run.remove_files(doc)
        except Exception as exc:
            logger.warning("Job %s: could not remove its earlier test run's files: %s", job_id, exc)

    record = {
        "state": "testing",
        "sim_id": plan.sim_id,
        "attempts": int(previous.get("attempts") or 0) + 1,
        "slurm_job_id": None,
        "remote_job_dir": None,
        "stdout_path": None,
        "stderr_path": None,
        "work_dir": plan.work_dir,
        "cores": plan.cores,
        "walltime": settings.TEST_RUN_WALLTIME,
        "submitted_at": plan.now,
        "finished_at": None,
        "draft_updated_at": doc.get("updated_at"),
        "result": None,
        "submitted_by": user.sub,
    }
    # The claim. `updated_at` is part of the filter, as for a submit: a PATCH between the read and here
    # would be tested half-rendered. The sweep's writes never touch `updated_at`.
    claimed = await db.jobs.update_one(
        {
            "_id": job_id,
            "status": "DRAFT",
            "updated_at": doc["updated_at"],
            "test_run.state": {"$ne": "testing"},
        },
        {"$set": {"test_run": record}},
    )
    if claimed.matched_count == 0:
        raise _error(
            status.HTTP_409_CONFLICT,
            "job_changed",
            "This snapshot draft was changed, submitted or is already being tested. Reload it and try again.",
        )

    spec = test_run.build_spec(
        job_id=job_id, dataset_id=job.dataset_id, sim_id=plan.sim_id, body=plan.body, cores=plan.cores
    )
    try:
        submitted = await test_run.submit(spec)
    except Exception as exc:
        http_status, code, message, maybe_sent = _test_submit_failure(exc)
        logger.error("Test run of job %s failed to submit (%s): %s", job_id, code, exc)
        if isinstance(exc, SbatchError):
            await slurm.remove_failed_submit_dirs(test_run.job_name(plan.sim_id))
        if maybe_sent and not await _scancel_attempt(test_run.job_name(plan.sim_id)):
            # Anvil cannot be asked now: the record stays `testing` without an id, and the sweep
            # (`reconcile_interrupted_test_runs`) cancels it by name and ends it.
            raise _error(http_status, code, message)
        await db.jobs.update_one(
            {"_id": job_id, "test_run.attempts": record["attempts"], "test_run.slurm_job_id": None},
            {"$unset": {"test_run": ""}},
        )
        raise _error(http_status, code, message)

    try:
        recorded = await db.jobs.update_one(
            {"_id": job_id, "test_run.state": "testing", "test_run.attempts": record["attempts"]},
            {
                "$set": {
                    "test_run.slurm_job_id": submitted.slurm_job_id,
                    "test_run.remote_job_dir": submitted.remote_job_dir,
                    "test_run.stdout_path": submitted.stdout_path,
                    "test_run.stderr_path": submitted.stderr_path,
                    "test_run.submitted_at": datetime.now(timezone.utc),
                }
            },
        )
    except Exception:
        logger.exception("Job %s: test run sbatch took %s but its id was not recorded", job_id, submitted.slurm_job_id)
        await _scancel_attempt(test_run.job_name(plan.sim_id))
        raise
    if recorded.matched_count == 0:
        # The draft was deleted in the moments between the claim and SLURM's answer.
        logger.warning("Job %s left its test run during submit; cancelling %s", job_id, submitted.slurm_job_id)
        await _scancel_attempt(test_run.job_name(plan.sim_id))
    await log_event(
        "job_test_run_started",
        actor_id=user.sub,
        actor_email=user.email,
        target_id=job_id,
        category=AuditCategory.JOB,
        detail={
            "sim_id": plan.sim_id,
            "dataset_id": job.dataset_id,
            "attempt": record["attempts"],
            "slurm_job_id": submitted.slurm_job_id,
        },
    )
    updated = await db.jobs.find_one({"_id": job_id})
    if updated is None:  # deleted meanwhile
        raise _error(status.HTTP_404_NOT_FOUND, "job_not_found", "This snapshot draft was deleted.")
    effective = await _resolve_effective_model_input(updated)
    return _doc_to_response(updated, effective=effective)


@router.post("/{job_id}/test-run/cancel", response_model=JobResponse, dependencies=_WORKSPACE)
async def cancel_test_run(
    job_id: str,
    user: TokenPayload = Depends(require_permission(Permission.JOB_CANCEL_OWN)),
):
    db = get_db()
    doc = await _get_job_for(job_id, user, None)
    record = doc.get("test_run") or {}
    if record.get("state") != "testing":
        raise _error(
            status.HTTP_409_CONFLICT,
            "test_run_not_active",
            "This snapshot draft has no test run going.",
        )
    if not record.get("slurm_job_id"):
        raise _error(
            status.HTTP_409_CONFLICT,
            "test_run_starting",
            "The test run is still being sent to Anvil. Try again in a moment.",
        )
    marked = await db.jobs.update_one(
        {"_id": job_id, "test_run.state": "testing", "test_run.attempts": record["attempts"]},
        {"$set": {"test_run.cancel_requested": True}},
    )
    if marked.matched_count == 0:
        raise _error(status.HTTP_409_CONFLICT, "job_changed", "The test run changed. Reload it and try again.")
    try:
        await slurm.cancel_job(record["slurm_job_id"])
    except Exception as exc:
        logger.warning("Job %s: scancel of its test run failed: %s", job_id, exc)
        await db.jobs.update_one(
            {"_id": job_id, "test_run.attempts": record["attempts"]},
            {"$set": {"test_run.cancel_requested": False}},
        )
        raise _error(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "anvil_unreachable",
            "Anvil could not be reached, so the test run was not cancelled. Try again in a few minutes.",
        )
    # The sweep reads SLURM's CANCELLED and writes the result; the answer is the record as it stands.
    updated = await db.jobs.find_one({"_id": job_id})
    return _doc_to_response(updated or doc)


@router.get("/{job_id}/test-run/logs", response_model=JobLogResponse, dependencies=_WORKSPACE)
async def get_test_run_logs(
    job_id: str,
    stream: Literal["stdout", "stderr"],
    offset: int | None = Query(None, ge=0, le=2**53, description="Byte to start at; omitted: the end of the file"),
    limit: int = Query(settings.JOB_LOG_READ_DEFAULT_BYTES, ge=4, le=settings.JOB_LOG_READ_MAX_BYTES),
    user: TokenPayload = Depends(require_permission(Permission.JOB_VIEW_OWN)),
):
    """The test run's stdout or stderr as the job writes it (live while it runs)."""
    doc = await _get_job_for(job_id, user, Permission.JOB_VIEW_ANY)
    if not doc.get("test_run"):
        raise _error(status.HTTP_404_NOT_FOUND, "test_run_not_found", "This snapshot draft has no test run.")
    try:
        chunk = await slurm.read_log(test_run.view_of(doc), stream, offset, limit)
    except Exception as exc:
        logger.warning("Test run log read failed for %s (%s): %s", job_id, stream, exc)
        raise _error(status.HTTP_502_BAD_GATEWAY, "anvil_unreachable", _ANVIL_LOG_UNREACHABLE)
    return JobLogResponse(job_id=job_id, stream=stream, **chunk)


async def _scancel_attempt(sim_id: str) -> bool:
    """`scancel --name=<sim_id>` for a submit whose answer was lost. Whether
    it ran; a failure is logged and never changes the answer to the user."""
    try:
        return await slurm.scancel_by_name(sim_id)
    except Exception as exc:
        logger.error("scancel --name=%s failed: %s", sim_id, exc)
        return False


async def _return_to_draft(
    job_id: str, code: str, message: str, *, orphan_sim_id: str | None = None
) -> None:
    """`slurm.return_to_draft` for a submit the route is ending. The orphan is
    recorded even when a cancel has moved the job off SUBMITTED meanwhile."""
    await slurm.return_to_draft(job_id, code, message, orphan_sim_id=orphan_sim_id)


async def _abandon_submit(job_id: str, sim_id: str) -> None:
    """Best effort after the submit lost its footing: scancel the attempt by
    name, give the draft back (keeping the name when scancel could not run).
    Anything that fails here is logged; the sweep reconciles what is left."""
    try:
        orphan = None if await _scancel_attempt(sim_id) else sim_id
        await _return_to_draft(job_id, "submit_interrupted", slurm.SUBMIT_INTERRUPTED, orphan_sim_id=orphan)
    except Exception as exc:
        logger.error("Could not give back the draft %s of an interrupted submit: %s", job_id, exc)


# ---------------------------------------------------------------------------
# POST /jobs/{job_id}/publish  —  Publish a completed draft as a snapshot
# ---------------------------------------------------------------------------
#
# ADR 0031. The draft's owner (or an admin) of a draft whose simulation
# succeeded gives the snapshot's `about`; the gateway mints its id, composes and
# checks its `metadata.json` (`publish.compose_metadata`), claims the draft with
# one conditional update, writes the document to Anvil and sbatches a job that runs
# `openghm snapshot publish`. Nothing is awaited but the submit: the sweep
# (`slurm.sync_publishes`) reaches the verdict and registers the snapshot in the
# catalogue. Everything that refuses does so before the claim and changes nothing
# (409 `not_publishable`, 422 `invalid_about`, 503 `anvil_not_configured`); once
# claimed, a submit that fails ends the publish `failed` with `retry: "same"`, and
# the id it minted stays.

_PUBLISH_NOT_CONFIGURED = (
    "This gateway is not set up to run jobs on Anvil yet. Ask an administrator. "
    "Nothing was published."
)


def _not_publishable(reason: str) -> HTTPException:
    return _error(
        status.HTTP_409_CONFLICT, "not_publishable", publish.REFUSAL_MESSAGE[reason], reason=reason
    )


def _invalid_about(errors: list[dict[str, str]]) -> HTTPException:
    first = errors[0]
    return _error(
        status.HTTP_422_UNPROCESSABLE_ENTITY,
        "invalid_about",
        f"This snapshot's description is not valid ({first['field']}: {first['message']}). "
        "Nothing was published.",
        errors=errors,
    )


def _publish_submit_failure(exc: Exception, job_id: str) -> tuple[int, publish.PublishFailure]:
    """The HTTP status and the stored failure for a submit of the publish job that
    raised, sorted as a run's submit sorts them: a refusal by SLURM is 502, a
    transport that failed is 503, anything else 500. Unlike a run's submit it
    cancels nothing, even when sbatch may have run: a second publish job under
    the same id is harmless, because the toolkit reads every key before it writes
    it (see `slurm.reconcile_interrupted_publishes`). It also removes no leftover
    job directory: the job's name is the same for every attempt, so a search for
    it would reach an earlier attempt's."""
    if isinstance(exc, slurm.AnvilNotConfigured):
        http_status, cause, message = status.HTTP_503_SERVICE_UNAVAILABLE, "anvil_not_configured", None
    elif isinstance(exc, (SbatchError, InvalidJobSpec)):
        http_status, cause = status.HTTP_502_BAD_GATEWAY, "sbatch_rejected"
        # no advice: the failure card says what to do (a retry), and a publish job has no
        # run period, walltime or core count to change
        message = _sbatch_refusal_message(exc, "Nothing was uploaded.", advice=False)
    elif isinstance(exc, (SlurmlyError, OSError, asyncio.TimeoutError)):
        http_status, cause, message = status.HTTP_503_SERVICE_UNAVAILABLE, "anvil_unreachable", None
    else:
        logger.exception("Job %s: publish submit failed unexpectedly", job_id)
        http_status, cause, message = status.HTTP_500_INTERNAL_SERVER_ERROR, "internal_error", None
    logger.error("Job %s: publish submit failed (%s): %s", job_id, cause, exc)
    return http_status, publish.failure(cause, "same", message)


def _require_about(about: object) -> dict:
    """The `about` of a publish request, which must be an object (422 `invalid_about`)."""
    if not isinstance(about, dict):
        raise _invalid_about(
            [{"field": "about", "message": "Field required" if about is None else "Input should be an object"}]
        )
    return about


async def _compose_snapshot_publish(doc: dict, about: object, snapshot_id: str) -> dict:
    """The `metadata.json` of a snapshot published from a snapshot-basis draft: the base's, with what the
    draft changed (`publish.compose_metadata`). 422 `invalid_about` for what cannot be composed."""
    db = get_db()
    envelope = await db.datasets.find_one({"_id": doc["dataset_id"]})
    if envelope is None:
        raise _error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "snapshot_not_found",
            "The snapshot this snapshot draft is based on is no longer in the repository, "
            "so what it was based on cannot be recorded. Nothing was published.",
        )
    about = _require_about(about)
    # What the job asked SLURM for is what its submit stored; a job stored before that is asked again.
    cores = (doc.get("submit_script") or {}).get("cores")
    if not cores:
        try:
            cores = slurm.resolve_compute(
                SlurmConfig(**(doc.get("slurm_config") or {})), envelope["document"]
            )[0]
        except job_script.SubmitInputError:
            cores = None
    # What the run read for the roles the draft changed or forked (ADR 0046 section 4), from the
    # metadata of the model inputs it ran with.
    base_forcing = (envelope["document"].get("simulation") or {}).get("inputVariables") or []
    touched = publish.touched_paths(base_forcing, doc.get("parameters") or {})
    facts: dict[str, publish.DatasetFacts] = {}
    documents: dict[str, dict] = {}
    chose_network = bool(((doc.get("parameters") or {}).get("custom_params") or {}).get("Network"))
    if touched or chose_network:
        run_inputs = list(doc.get("model_input_ids") or model_input.linked_ids(envelope["document"]))
        found_inputs = {i: await db.model_inputs.find_one({"_id": i}) for i in run_inputs}
        documents = {i: m["document"] for i, m in found_inputs.items() if m}
    if touched:
        facts = await publish.read_facts(touched, run_inputs, documents)
    run_facts = await _run_facts(doc, envelope["document"])
    try:
        return publish.compose_metadata(
            base=envelope["document"],
            job=doc,
            about=about,
            snapshot_id=snapshot_id,
            now=datetime.now(timezone.utc),
            site_url=settings.PUBLIC_SITE_URL,
            cores=cores,
            facts=facts,
            documents=documents,
            run=run_facts,
        )
    except publish.ComposeError as exc:
        raise _invalid_about(exc.errors)


def _publish_unavailable(code: str, message: str) -> HTTPException:
    return _error(status.HTTP_503_SERVICE_UNAVAILABLE, code, f"{message} Nothing was published. Try again in a few minutes.")


async def _compose_code_publish(doc: dict, basis: CodeBasis, about: object, snapshot_id: str) -> dict:
    """The `metadata.json` of a snapshot published from a code-basis draft (ADR 0050 section 6), composed
    whole (`publish.compose_code_metadata`) from the draft, the code version's manifest entry, its image and
    variable dictionary, the model inputs' metadata and the run's own measurement. 503 for what the public
    bucket would not give (the manifest, the version's `SHA256SUMS`, `containers/manifest.json`, the variable
    dictionary), 422 `invalid_about` for what cannot be composed."""
    about = _require_about(about)
    db = get_db()
    manifest = await wbm_code.get_manifest()
    entry = manifest.versions.get(basis.version) if manifest is not None else None
    if entry is None or entry.container is None:
        raise _publish_unavailable(
            "wbm_code_manifest_unreadable",
            f"WBM {basis.version} is not listed with a pinned image in the list of published code versions, "
            "or the list could not be read.",
        )
    tree_hash = await wbm_code.snapshot_tree_hash(basis.version, entry.tree_hash)
    block = await wbm_code.container_block(entry.container)
    if tree_hash is None or block is None:
        raise _publish_unavailable(
            "wbm_code_unreadable",
            f"The files of WBM {basis.version} or its image's description could not be read from the repository.",
        )
    try:
        dictionary = publish.parse_variable_dictionary(
            await wbm_code.read_bucket_text(f"wbm-code/wbm/{basis.version}/model/WBM_dataCube_expand.csv")
        )
    except Exception as exc:  # noqa: BLE001 - the network, an HTTP status, a file that is not the dictionary
        logger.warning("Job %s: cannot read the variable dictionary of WBM %s: %s", doc["_id"], basis.version, exc)
        raise _publish_unavailable(
            "wbm_code_unreadable", f"The variable dictionary of WBM {basis.version} could not be read."
        )
    parameters = JobParameters.model_validate(read_stored_parameters(doc.get("parameters") or {}))
    listed = list(doc.get("model_input_ids") or [])
    try:
        checked = await code_run.check(basis.version, parameters, listed, db)
    except model_parameters.Unavailable as exc:
        raise _error(
            status.HTTP_503_SERVICE_UNAVAILABLE if exc.code == "init_unavailable" else status.HTTP_422_UNPROCESSABLE_ENTITY,
            exc.code,
            exc.message,
        )
    found_inputs = {i: await db.model_inputs.find_one({"_id": i}) for i in listed}
    documents = {i: m["document"] for i, m in found_inputs.items() if m}
    touched = publish.touched_paths(publish.forcing_roles(doc.get("parameters") or {}), doc.get("parameters") or {})
    facts = await publish.read_facts(touched, listed, documents) if touched else {}
    shape = await compute_estimate.code_shape(basis.version, parameters, listed, checked.loaded, db)
    spool_first = (doc.get("outcome") or {}).get("spool_first")
    run_facts = publish.RunFacts(shape.simulated_days, _peak_rss(doc), spool_first is not False)
    init_name = f"{doc['sim_id']}.init" if doc.get("sim_id") else None
    if init_name is None:
        raise _error(
            status.HTTP_409_CONFLICT,
            "run_files_missing",
            "This snapshot draft has no simulation to publish.",
        )
    try:
        return publish.compose_code_metadata(
            job=doc,
            about=about,
            snapshot_id=snapshot_id,
            now=datetime.now(timezone.utc),
            site_url=settings.PUBLIC_SITE_URL,
            cores=(doc.get("submit_script") or {}).get("cores"),
            code=publish.CodeSnapshot(basis.name, basis.version, tree_hash, block),
            init=init_name,
            resolved=checked.loaded.resolved,
            values=checked.composed.values,
            dictionary=dictionary,
            facts=facts,
            documents=documents,
            run=run_facts,
        )
    except publish.ComposeError as exc:
        raise _invalid_about(exc.errors)


@router.post(
    "/{job_id}/publish",
    response_model=JobResponse,
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=_WORKSPACE,
)
async def publish_simulation(
    job_id: str,
    body: PublishRequest | None = None,
    user: TokenPayload = Depends(require_active_user),
):
    db = get_db()
    # The owner, or an admin (JOB_PUBLISH_ANY: publishing makes a private draft
    # public, so staff, who may write the catalogue, still may not): everyone
    # else gets the 404 a missing id gets.
    doc = await _get_job_for(job_id, user, Permission.JOB_PUBLISH_ANY)
    basis = draft_basis.basis_of(doc)
    reason = publish.publish_refusal(doc)
    if reason is not None:
        raise _not_publishable(reason)
    if not slurm.toolkit_configured():
        raise _error(
            status.HTTP_503_SERVICE_UNAVAILABLE, "anvil_not_configured", _PUBLISH_NOT_CONFIGURED
        )

    # A retry that says `same` publishes the stored document byte for byte: objects
    # of it may already be in the bucket. A first attempt, and a retry that says
    # `edit` (the toolkit refused the document before it wrote anything), compose
    # it again from the `about` in the body.
    record = doc.get("publish")
    reuse = record is not None and (record.get("failure") or {}).get("retry") != "edit"
    if reuse:
        snapshot_id, metadata = record["snapshot_id"], record["metadata"]
    else:
        snapshot_id = record["snapshot_id"] if record else publish.mint_snapshot_id()
        about = body.about if body is not None else None
        if isinstance(basis, CodeBasis):
            # ADR 0050 section 6: no base snapshot to copy the document from; it is composed whole.
            metadata = await _compose_code_publish(doc, basis, about, snapshot_id)
        else:
            metadata = await _compose_snapshot_publish(doc, about, snapshot_id)

    try:
        remote_dir, work_dir = slurm.removable_paths(doc)
    except slurm.RefusedPath as exc:
        logger.error("Job %s: refused to publish from %s", job_id, exc)
        raise _error(
            status.HTTP_409_CONFLICT,
            "refused_path",
            "This snapshot draft's files are not where the gateway expects them, so nothing "
            "was published. Ask an administrator.",
        )
    if doc.get("files") in run_storage.FILES_GONE or not remote_dir or not work_dir:
        raise _error(
            status.HTTP_409_CONFLICT,
            "run_files_missing",
            "This snapshot draft's simulation files are no longer on Anvil (they are deleted "
            f"{settings.RUN_RETENTION_DAYS} days after a run ends), so there is nothing to publish.",
        )
    name = slurm.publish_job_name(snapshot_id)
    try:
        script = publish.render_publish_body(
            snapshot_id=snapshot_id,
            openghm_home=settings.ANVIL_OPENGHM_HOME,
            work_dir=work_dir,
            metadata_path=publish.metadata_path_of(remote_dir),
            s3cfg=settings.ANVIL_S3CFG,
        )
    except job_script.SubmitInputError as exc:
        logger.error("Job %s: the publish script cannot be rendered: %s", job_id, exc)
        raise _error(
            status.HTTP_503_SERVICE_UNAVAILABLE, "anvil_not_configured", _PUBLISH_NOT_CONFIGURED
        )

    # The claim: one conditional update, so a double click or a second tab cannot
    # publish twice. A first attempt claims a draft with no `publish`; a retry
    # claims the `failed` one it read, by its attempt number.
    now = datetime.now(timezone.utc)
    if record is None:
        claimed = await db.jobs.update_one(
            {"_id": job_id, "status": "COMPLETED", "publish": None},
            {
                "$set": {
                    "publish": {
                        "state": "publishing",
                        "snapshot_id": snapshot_id,
                        "metadata": metadata,
                        "attempts": 1,
                        "slurm_job_id": None,
                        "remote_job_dir": None,
                        "submitted_at": now,
                        "finished_at": None,
                        "failure": None,
                        "submitted_by": user.sub,
                    },
                    "updated_at": now,
                }
            },
        )
    else:
        claimed = await db.jobs.update_one(
            {
                "_id": job_id,
                "status": "COMPLETED",
                "publish.state": "failed",
                "publish.attempts": record["attempts"],
            },
            {
                "$set": {
                    "publish.state": "publishing",
                    "publish.metadata": metadata,
                    "publish.attempts": record["attempts"] + 1,
                    "publish.slurm_job_id": None,
                    "publish.remote_job_dir": None,
                    "publish.submitted_at": now,
                    "publish.finished_at": None,
                    "publish.failure": None,
                    "publish.submitted_by": user.sub,
                    "updated_at": now,
                }
            },
        )
    if claimed.matched_count == 0:
        fresh = await db.jobs.find_one({"_id": job_id})
        reason = publish.publish_refusal(fresh) if fresh else None
        if reason is not None:
            raise _not_publishable(reason)
        raise _error(
            status.HTTP_409_CONFLICT,
            "job_changed",
            "This snapshot draft changed while it was being published. Reload it and try again.",
        )
    claimed_doc = await db.jobs.find_one({"_id": job_id})

    try:
        submitted = await slurm.submit_publish(
            name,
            script,
            job_id=job_id,
            snapshot_id=snapshot_id,
            metadata_path=publish.metadata_path_of(remote_dir),
            metadata_text=publish.metadata_text(metadata),
        )
    except Exception as exc:
        http_status, failure = _publish_submit_failure(exc, job_id)
        await slurm.fail_publish(claimed_doc, failure, actor=user.sub, actor_email=user.email)
        raise _error(http_status, failure.cause, failure.message)

    try:
        await slurm.write_publish(
            claimed_doc,
            {
                "slurm_job_id": submitted.slurm_job_id,
                "remote_job_dir": submitted.remote_job_dir,
                "submitted_at": datetime.now(timezone.utc),
            },
        )
    except Exception:
        # SLURM has the job and the gateway could not write its id. The record stays
        # `publishing` with no SLURM id, and the sweep ends it as interrupted
        # (`slurm.reconcile_interrupted_publishes`). Nothing is scancelled: a retry
        # under the same id is harmless beside it.
        logger.exception(
            "Job %s: sbatch took %s for publish %s but its id was not recorded",
            job_id,
            submitted.slurm_job_id,
            snapshot_id,
        )
        raise

    await log_event(
        "job_publish_submitted",
        actor_id=user.sub,
        actor_email=user.email,
        target_id=job_id,
        category=AuditCategory.JOB,
        detail={
            "snapshot_id": snapshot_id,
            "attempt": claimed_doc["publish"]["attempts"],
            "slurm_job_id": submitted.slurm_job_id,
            "dataset_id": doc.get("dataset_id"),
            **({"code_version": basis.version} if isinstance(basis, CodeBasis) else {}),
            "metadata": "reused" if reuse else "composed",
        },
    )

    updated = await db.jobs.find_one({"_id": job_id})
    effective = await _resolve_effective_model_input(updated)
    return _doc_to_response(updated, effective=effective)


# ---------------------------------------------------------------------------
# DELETE /jobs/{job_id}  —  Delete a snapshot draft, edited or finished
# ---------------------------------------------------------------------------
#
# A draft has nothing on Anvil. A finished snapshot draft leaves two directories
# there (ADR 0026), and its owner's delete removes both before the document:
# a document that outlived its files could no longer say where they were.


@router.delete("/{job_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_simulation(
    job_id: str,
    user: TokenPayload = Depends(require_permission(Permission.JOB_DELETE_OWN)),
):
    db = get_db()
    doc = await _get_job_for(job_id, user, None)
    if (doc.get("publish") or {}).get("state") == "publishing":
        # Its job reads this draft's work directory and the sweep concludes it on
        # this document: neither may go. A published draft may be deleted: the
        # snapshot is its own artifact (ADR 0031).
        raise _error(
            status.HTTP_409_CONFLICT,
            "publish_in_progress",
            "This snapshot draft is being published as a snapshot. Wait until that has "
            "finished before deleting it.",
        )
    removed: list[str] = []
    if doc["status"] in TERMINAL_STATUSES:
        await _cancel_orphans_of(doc)
        await _discard_point_samplings(doc)
        removed = await _remove_files_of(doc)
    elif not _is_editable(doc):
        raise _error(
            status.HTTP_409_CONFLICT,
            "job_active",
            "Cancel the simulation before deleting this snapshot draft.",
        )
    else:
        await _cancel_orphans_of(doc)
    if doc.get("test_run"):
        removed += await _discard_test_run(doc)
    deleted = await db.jobs.delete_one(
        {"_id": job_id, "status": doc["status"], "publish.state": {"$ne": "publishing"}}
    )
    if deleted.deleted_count == 0:
        # A submit claimed the draft between the read and the delete, or
        # another request deleted it: nothing was deleted, so nothing is said to
        # have been. If it is gone, another delete won: the answer is the one a missing draft gets.
        if await db.jobs.find_one({"_id": job_id}, projection={"_id": 1}) is None:
            raise HTTPException(status_code=404, detail="Job not found")
        raise _error(
            status.HTTP_409_CONFLICT,
            "job_changed",
            "This snapshot draft changed while it was being deleted, so nothing was deleted. "
            "Reload it and try again.",
        )
    await log_event(
        "job_deleted",
        actor_id=user.sub,
        actor_email=user.email,
        target_id=job_id,
        category=AuditCategory.JOB,
        detail={"sim_id": doc.get("sim_id"), "status": doc["status"], "removed": removed},
    )


async def _discard_test_run(doc: dict) -> list[str]:
    """Before a draft's document goes, end its test run (ADR 0057): cancel the job if it is still going
    (by name when its id was never recorded) and remove its directories on Anvil. If Anvil cannot be
    asked, nothing is deleted: the document is the only place the job is named."""
    record = doc["test_run"]
    if record.get("state") == "testing":
        try:
            if record.get("slurm_job_id"):
                await slurm.cancel_job(record["slurm_job_id"])
            elif not await slurm.scancel_by_name(test_run.job_name(record["sim_id"])):
                raise RuntimeError("scancel did not run")
        except Exception as exc:
            logger.error("Job %s: could not cancel its test run before deleting: %s", doc["_id"], exc)
            raise _error(
                status.HTTP_409_CONFLICT,
                "test_run_cancel_failed",
                "A test run of this snapshot draft may still be on Anvil, and Anvil could not be asked to "
                "cancel it, so nothing was deleted. Try again in a few minutes.",
            )
    return await _remove_files_of(test_run._doc_of_record(doc))


async def _discard_point_samplings(doc: dict) -> None:
    """Before a finished run's files go, end its point samplings (ADR 0060): cancel the ones still going,
    remove slurmly's directory of each and delete the records. Their folders are inside the work directory
    `_remove_files_of` removes next. If Anvil cannot be asked, nothing is deleted."""
    try:
        await point_sampling.discard_for_run(doc["_id"])
    except point_sampling.DiscardFailed as exc:
        raise _error(status.HTTP_409_CONFLICT, "point_sampling_cancel_failed", str(exc))


async def _cancel_orphans_of(doc: dict) -> None:
    """Before a job's document goes, cancel by name every submit of it that may
    have reached SLURM (`orphan_sim_ids`): the document is the only place those
    names are kept, so deleting it first would leave a job running that nothing
    knows of. If Anvil cannot be asked for any of them, nothing is deleted."""
    names = [n for n in doc.get("orphan_sim_ids") or [] if job_script.is_valid_id(n)]
    for sim_id in names:
        if not await _scancel_attempt(sim_id):
            raise _error(
                status.HTTP_409_CONFLICT,
                "orphan_cancel_failed",
                "An earlier submit of this snapshot draft may still be on Anvil, and Anvil could "
                "not be asked to cancel it, so nothing was deleted. Try again in a few minutes.",
            )
        await get_db().jobs.update_one({"_id": doc["_id"]}, {"$pull": {"orphan_sim_ids": sim_id}})


async def _remove_files_of(doc: dict) -> list[str]:
    """Remove a finished job's directories on Anvil, or say why they were not.
    Whatever goes wrong, the document stays."""
    if doc.get("files") in run_storage.FILES_GONE or not (
        doc.get("remote_job_dir") or doc.get("work_dir") or doc.get("previous_jobs")
    ):
        return []  # nothing recorded, or Anvil already removed it
    try:
        return await slurm.remove_job_files(doc)
    except slurm.RefusedPath as exc:
        logger.error("Job %s: refused to remove %s", doc["_id"], exc)
        raise _error(
            status.HTTP_409_CONFLICT,
            "refused_path",
            "This snapshot draft's files are not where the gateway expects them, so it "
            "removed nothing. Ask an administrator.",
        )
    except slurm.CleanupFailed as exc:
        logger.error("Job %s: could not remove its files: %s", doc["_id"], exc)
        raise _error(
            status.HTTP_502_BAD_GATEWAY,
            "cleanup_failed",
            "Anvil could not remove this snapshot draft's files, so it was not deleted. "
            "Try again.",
        )
    except (slurm.AnvilNotConfigured, SlurmlyError, OSError, asyncio.TimeoutError) as exc:
        logger.error("Job %s: Anvil unreachable while deleting: %s", doc["_id"], exc)
        raise _error(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "anvil_unreachable",
            "Anvil could not be reached, so nothing was deleted. Try again in a few minutes.",
        )


# ---------------------------------------------------------------------------
# GET /jobs  —  List user's jobs
# ---------------------------------------------------------------------------


@router.get("", response_model=JobListResponse)
async def list_jobs(
    user: TokenPayload = Depends(require_permission(Permission.JOB_VIEW_OWN)),
    page: int = Query(1, ge=1, le=10**6),
    page_size: int = Query(10, ge=1, le=100),
    status_filter: str | None = Query(None, alias="status"),
    sort: Literal["updated", "created"] = Query(
        "updated",
        description="`updated`: last change first (`updated_at`, then `created_at`); "
        "`created`: newest first",
    ),
    user_id: str | None = Query(
        None, description='Owner filter; "*" = all users (requires job:view:any)'
    ),
    q: str | None = Query(
        None,
        max_length=200,
        description="Search over every page: a case-insensitive part of the draft's name, slug, "
        "run id or snapshot title",
    ),
):
    db = get_db()
    query: dict = _job_scope_query(user, user_id)
    _match_search(query, q)
    upper = (status_filter or "").strip().upper()
    if upper:
        if upper == "ACTIVE":
            query["status"] = {"$in": ACTIVE_STATUSES}
        elif upper in get_args(JobStatus):
            query["status"] = upper
        else:
            raise _error(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                "invalid_status",
                f"Unknown status. Use ACTIVE or one of: {', '.join(get_args(JobStatus))}.",
            )

    total_count = await db.jobs.count_documents(query)
    total_pages = max(1, math.ceil(total_count / page_size))
    skip = (page - 1) * page_size

    # `created_at` breaks ties (and orders a legacy document with no
    # `updated_at`), so a page boundary never reshuffles rows.
    order = (
        [("updated_at", -1), ("created_at", -1)]
        if sort == "updated"
        else [("created_at", -1)]
    )
    cursor = db.jobs.find(query).sort(order).skip(skip).limit(page_size)
    items = [_doc_to_response(doc) async for doc in cursor]

    return JobListResponse(
        items=items,
        total_count=total_count,
        page=page,
        total_pages=total_pages,
    )


def _match_search(query: dict, q: str | None) -> None:
    """Narrow `query` to the jobs that match every whitespace-separated word of `q`, in any order (case-insensitive,
    literal): a word matches when the name, slug, run id or snapshot title holds it, or when the draft's id starts with
    it (the 8 characters a row shows). The search of the list and of its counts alike."""
    words = (q or "").split()
    if not words:
        return
    clauses = []
    for word in words:
        escaped = re.escape(word)
        pattern = {"$regex": escaped, "$options": "i"}
        clauses.append(
            {
                "$or": [
                    {"about.name": pattern},
                    {"slug": pattern},
                    {"sim_id": pattern},
                    {"dataset_title": pattern},
                    {"_id": {"$regex": f"^{escaped}", "$options": "i"}},
                ]
            }
        )
    query.setdefault("$and", []).extend(clauses)


# ---------------------------------------------------------------------------
# GET /jobs/stats  —  Aggregate counts (must be before /{job_id})
# ---------------------------------------------------------------------------


@router.get("/stats", response_model=JobStatsResponse)
async def get_job_stats(
    user: TokenPayload = Depends(require_permission(Permission.JOB_VIEW_OWN)),
    user_id: str | None = Query(
        None, description='Owner filter; "*" = all users (requires job:view:any)'
    ),
    q: str | None = Query(None, max_length=200, description="Count only the jobs the list's search matches"),
):
    db = get_db()
    match = _job_scope_query(user, user_id)
    _match_search(match, q)
    pipeline = [
        {"$match": match},
        {"$group": {"_id": "$status", "count": {"$sum": 1}}},
    ]
    results = await db.jobs.aggregate(pipeline).to_list(None)
    counts: dict[str, int] = {r["_id"]: r["count"] for r in results}
    total = sum(counts.values())
    running = sum(counts.get(s, 0) for s in ACTIVE_STATUSES)
    return JobStatsResponse(
        total=total,
        running=running,
        completed=counts.get("COMPLETED", 0),
        failed=counts.get("FAILED", 0),
        draft=counts.get("DRAFT", 0),
        cancelled=counts.get("CANCELLED", 0),
    )


# ---------------------------------------------------------------------------
# GET /jobs/storage  —  The caller's run storage (must be before /{job_id})
# ---------------------------------------------------------------------------


@router.get("/storage", response_model=StorageCheckResponse)
async def get_run_storage(user: TokenPayload = Depends(require_permission(Permission.JOB_VIEW_OWN))):
    """What the caller's runs hold on Anvil scratch against their limit (ADR 0058): for the header of the
    runs list. The estimate fields are null. admin and staff are measured too, with `exempt: true`."""
    return run_storage.to_response(await run_storage.check(get_db(), user.sub, None))


class RetentionHoldRequest(BaseModel):
    hold: StrictBool


@router.put("/{job_id}/retention-hold", response_model=JobResponse)
async def put_retention_hold(
    job_id: str,
    body: RetentionHoldRequest,
    user: TokenPayload = Depends(require_permission(Permission.USER_MANAGE)),
):
    """Admin only: keep (or stop keeping) a finished run's files past `RUN_RETENTION_DAYS`. The sweep
    never removes a held run (ADR 0058). The files still count against their owner's limit."""
    db = get_db()
    doc = await db.jobs.find_one({"_id": job_id})
    if doc is None:
        raise HTTPException(status_code=404, detail="Job not found")
    await db.jobs.update_one({"_id": job_id}, {"$set": {"retention_hold": body.hold}})
    await log_event(
        "job_retention_hold_set",
        actor_id=user.sub,
        actor_email=user.email,
        target_id=job_id,
        category=AuditCategory.JOB,
        detail={"hold": body.hold},
    )
    return _doc_to_response(await db.jobs.find_one({"_id": job_id}))


# ---------------------------------------------------------------------------
# GET /jobs/{job_id}  —  Detail
# ---------------------------------------------------------------------------


@router.get("/{job_id}", response_model=JobResponse)
async def get_job(
    job_id: str,
    user: TokenPayload = Depends(require_permission(Permission.JOB_VIEW_OWN)),
):
    doc = await _get_job_for(job_id, user, Permission.JOB_VIEW_ANY)
    effective = await _resolve_effective_model_input(doc)
    return _doc_to_response(doc, effective=effective)


# ---------------------------------------------------------------------------
# GET /jobs/{job_id}/status  —  Polling endpoint
# ---------------------------------------------------------------------------


@router.get("/{job_id}/status", response_model=JobStatusResponse)
async def get_job_status(
    job_id: str,
    user: TokenPayload = Depends(require_permission(Permission.JOB_VIEW_OWN)),
):
    doc = await _get_job_for(job_id, user, Permission.JOB_VIEW_ANY)

    # Refresh from Slurm if not terminal
    if doc["status"] not in TERMINAL_STATUSES:
        try:
            doc = await slurm.update_job_status(job_id)
        except Exception as exc:
            logger.warning("Status poll failed for %s: %s", job_id, exc)
            # Return stale data

    return _status_response(doc, live=await job_live.live_state(doc))


# ---------------------------------------------------------------------------
# POST /jobs/{job_id}/cancel
# ---------------------------------------------------------------------------


@router.post("/{job_id}/cancel", response_model=JobStatusResponse)
async def cancel_job(
    job_id: str,
    user: TokenPayload = Depends(require_permission(Permission.JOB_CANCEL_OWN)),
):
    """Cancel takes two steps (ADR 0026). A job SLURM has an id for records
    the request and runs `scancel`; its status changes only when the sweep
    sees SLURM report CANCELLED, so SLURM's own end is what is stored. A job
    still inside its submit has no id to cancel: it is CANCELLED at once, and
    the submit route cancels what SLURM answers."""
    db = get_db()
    doc = await _get_job_for(job_id, user, Permission.JOB_CANCEL_ANY)
    now = datetime.now(timezone.utc)

    if doc["status"] not in CANCELLABLE_STATUSES:
        raise _not_cancellable(doc["status"])

    immediate = False
    if not doc.get("slurm_job_id"):
        # `slurm_job_id: None` is in the filter: the submit may record its id
        # between the read above and this write, and then there is a job to
        # scancel after all. And one may exist already: sbatch may have run and
        # its answer not yet be recorded, so the name is kept, and the sweep
        # (`slurm.clear_orphans`, every few seconds while one is kept) scancels
        # it by name. The request itself makes no SSH call.
        update: dict = {
            "$set": {
                "status": "CANCELLED",
                "status_reason": _CANCELLED_FROM_OPENGHM,
                "failure": {
                    "cause": "cancelled_by_user",
                    "phase": None,
                    "message": _CANCELLED_FROM_OPENGHM,
                    "excerpt": None,
                },
                **_cancel_request(user, now),
                "completed_at": now,
                "updated_at": now,
            }
        }
        if job_script.is_valid_id(doc.get("sim_id")):
            update["$addToSet"] = {"orphan_sim_ids": doc["sim_id"]}
        # A continuation between two jobs is cancelled here too (ADR 0037): the next
        # job will not be submitted, and one that was is scancelled by name (every
        # earlier job has ended, so the name reaches only it).
        update["$unset"] = {"continuation": ""}
        immediate = (
            await db.jobs.update_one(
                {"_id": job_id, "status": doc["status"], "slurm_job_id": None}, update
            )
        ).matched_count == 1
        if not immediate:
            doc = await db.jobs.find_one({"_id": job_id})
            if doc is None or doc["status"] not in CANCELLABLE_STATUSES or not doc.get("slurm_job_id"):
                raise _job_changed()

    if not immediate:
        # Keep the first request's time and requester if one is pending; a
        # second click only asks scancel again (safe to repeat).
        fresh = doc.get("cancel_requested_at") is None
        if fresh:
            recorded = await db.jobs.update_one(
                {"_id": job_id, "status": doc["status"]},
                {"$set": {**_cancel_request(user, now), "updated_at": now}},
            )
            if recorded.matched_count == 0:
                raise _job_changed()
        try:
            await slurm.cancel_job(doc["slurm_job_id"])
        except Exception as exc:
            logger.error("scancel failed for %s: %s", job_id, exc)
            if fresh:
                await db.jobs.update_one(
                    {"_id": job_id},
                    {"$unset": {key: "" for key in _CANCEL_REQUEST_FIELDS}},
                )
            raise _error(
                status.HTTP_502_BAD_GATEWAY,
                "cancel_failed",
                "Anvil could not be asked to cancel the simulation, so it is still running. Try again.",
            )

    await log_event(
        "job_cancelled",
        actor_id=user.sub,
        actor_email=user.email,
        target_id=job_id,
        category=AuditCategory.JOB,
        detail={
            "from": doc["status"],
            # Distinguishes an operator cancelling someone else's runaway job
            # (JOB_CANCEL_ANY) from a user cancelling their own.
            "owner_id": doc["user_id"],
            "on_behalf_of_other": doc["user_id"] != user.sub,
            # Requested: SLURM has yet to confirm. Immediate: it never had it.
            "requested": not immediate,
        },
    )

    return _status_response(await db.jobs.find_one({"_id": job_id}))


#: Stored for a cancel that needed no SLURM job. It names nobody: the owner,
#: an administrator and any other viewer read the same document, and who asked
#: is `cancel_requested_by_email` (the page words it from the viewer's side,
#: `cancelledBy`).
_CANCELLED_FROM_OPENGHM = "This simulation was cancelled from OpenGHM before it was queued on Anvil."
_CANCEL_REQUEST_FIELDS = ("cancel_requested_at", "cancel_requested_by", "cancel_requested_by_email")


def _cancel_request(user: TokenPayload, now: datetime) -> dict:
    return {
        "cancel_requested_at": now,
        "cancel_requested_by": user.sub,
        "cancel_requested_by_email": user.email,
    }


def _not_cancellable(current: str) -> HTTPException:
    return _error(
        status.HTTP_409_CONFLICT,
        "not_cancellable",
        f"Only a queued or running simulation can be cancelled; this one is {current.lower()}.",
        current=current,
    )


def _job_changed() -> HTTPException:
    return _error(
        status.HTTP_409_CONFLICT,
        "job_changed",
        "This snapshot draft changed while its simulation was being cancelled. Reload it and try again.",
    )


# ---------------------------------------------------------------------------
# GET /jobs/{job_id}/logs  —  one chunk of one log, by byte offset (ADR 0027)
# ---------------------------------------------------------------------------

_ANVIL_LOG_UNREACHABLE = "Anvil could not be reached, so the log could not be read. Try again in a few minutes."
_DOWNLOAD_CHUNK_BYTES = 1024 * 1024

_JOB_PARAM = Query(
    None,
    ge=1,
    description="Which job of a simulation that ran as several (1-based); omitted: the current "
    "job. stdout and stderr belong to a job; the WBM log is one file for the whole simulation and "
    "ignores it.",
)


def _log_doc(doc: dict, stream: str, job: int | None) -> dict:
    """The job document the log readers should read for `job` (ADR 0037): `doc`
    itself for the current job, for no number, or for the WBM log (one file across
    jobs); the view of an earlier job (`slurm.job_view`) otherwise. A number past
    the jobs that exist is 404 `job_not_found`."""
    if job is None or stream == "wbm":
        return doc
    current = len(doc.get("previous_jobs") or []) + 1
    if job == current:
        return doc
    view = slurm.job_view(doc, job) if job < current else None
    if view is None:
        raise _error(
            status.HTTP_404_NOT_FOUND,
            "job_not_found",
            f"This simulation has run {current} job{'' if current == 1 else 's'}; there is no job {job}.",
        )
    return view


@router.get("/{job_id}/logs", response_model=JobLogResponse)
async def get_job_logs(
    job_id: str,
    stream: LogStream,
    offset: int | None = Query(None, ge=0, le=2**53, description="Byte to start at; omitted: the end of the file"),
    # At least 4: a chunk never ends inside a UTF-8 sequence (up to 3 bytes held back).
    limit: int = Query(settings.JOB_LOG_READ_DEFAULT_BYTES, ge=4, le=settings.JOB_LOG_READ_MAX_BYTES),
    job: int | None = _JOB_PARAM,
    user: TokenPayload = Depends(require_permission(Permission.JOB_VIEW_OWN)),
):
    doc = await _get_job_for(job_id, user, Permission.JOB_VIEW_ANY)
    doc = _log_doc(doc, stream, job)
    try:
        chunk = await slurm.read_log(doc, stream, offset, limit)
    except Exception as exc:
        logger.warning("Log read failed for %s (%s): %s", job_id, stream, exc)
        raise _error(status.HTTP_502_BAD_GATEWAY, "anvil_unreachable", _ANVIL_LOG_UNREACHABLE)
    return JobLogResponse(job_id=job_id, stream=stream, **chunk)


@router.get("/{job_id}/logs/{stream}/download")
async def download_job_log(
    job_id: str,
    stream: LogStream,
    job: int | None = _JOB_PARAM,
    user: TokenPayload = Depends(require_permission(Permission.JOB_VIEW_OWN)),
):
    doc = await _get_job_for(job_id, user, Permission.JOB_VIEW_ANY)
    shown = _log_doc(doc, stream, job)
    try:
        path = await slurm.log_path(shown, stream)
        first = await slurm.read_log_bytes(path, 0, _DOWNLOAD_CHUNK_BYTES) if path else None
    except Exception as exc:
        logger.warning("Log download failed for %s (%s): %s", job_id, stream, exc)
        raise _error(status.HTTP_502_BAD_GATEWAY, "anvil_unreachable", _ANVIL_LOG_UNREACHABLE)
    if first is None:
        raise _error(
            status.HTTP_404_NOT_FOUND, "log_missing", "This log is not on Anvil (yet, or it has been purged)."
        )
    size, data = first
    limit = settings.JOB_LOG_DOWNLOAD_MAX_BYTES
    if size > limit:
        raise _error(
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            "log_too_large",
            f"This log is {size / 1e6:.1f} MB, above the {limit / 1e6:.0f} MB download limit. "
            f"It is on Anvil at {path}.",
            size=size,
            max=limit,
            path=path,
        )

    async def body():
        # Exactly `size` bytes, as Content-Length says: a running job's log may
        # grow while it is sent, and the growth is left for the next download.
        sent = min(len(data), size)
        yield data[:sent]
        while sent < size:
            chunk = await slurm.read_log_bytes(path, sent, min(_DOWNLOAD_CHUNK_BYTES, size - sent))
            if chunk is None or not chunk[1]:
                raise RuntimeError(f"{path} shrank while it was being downloaded")
            yield chunk[1][: size - sent]
            sent += len(chunk[1])

    # The file's name comes from the job, not the request; an id is always a safe one.
    name = doc["sim_id"] if job_script.is_valid_id(doc.get("sim_id")) else job_id
    # A log of one job of several says which; the WBM log is the simulation's.
    which = f"-job{job}" if job is not None and stream != "wbm" and (doc.get("previous_jobs")) else ""
    return StreamingResponse(
        body(),
        media_type="text/plain; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{name}{which}-{stream}.log"',
            "Content-Length": str(size),
        },
    )
