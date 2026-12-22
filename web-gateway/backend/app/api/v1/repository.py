from __future__ import annotations

import asyncio
import dataclasses
import logging
import re

from math import ceil
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pymongo.errors import DuplicateKeyError
from starlette.background import BackgroundTask

from app.core.authz import require_permission
from app.core.config import settings
from app.core.database import get_db
from app.core.roles import Permission
from app.models.generated.model_input import OpenGHMModelInputMetadata
from app.models.generated.snapshot import OpenGHMSnapshotMetadata
from app.models.job import (
    CodeBasis,
    CellsComputeEstimateResponse,
    ComputeEstimateResponse,
    DraftChecksRequest,
    DraftChecksResponse,
    InitPreviewLine,
    InitPreviewResponse,
    SpoolCheckResponse,
)
from app.models.repository import (
    CellSizeEntry,
    DatasetCoverageEntry,
    DatasetCoverageRequest,
    DatasetCoverageResponse,
    DatasetDetailResponse,
    DatasetResponse,
    FolderSummary,
    CatalogueResponse,
    MineResponse,
    ModelInputCatalogueItem,
    ModelInputLinks,
    ModelInputListResponse,
    ModelInputResponse,
    MultiYearAggregation,
    OwnedModelInputItem,
    OwnedSnapshotItem,
    PostProcessingSettings,
    PublishedAnswerRequest,
    PublishedAnswerResponse,
    RepositoryListResponse,
    SnapshotCatalogueItem,
    SnapshotLinks,
    TreeListing,
    TreePreview,
    build_envelope,
    model_input_links,
    snapshot_links,
)
from app.models.user import TokenPayload
from app.services import (
    code_run,
    dataset_coverage,
    compute_estimate,
    draft_basis,
    job_script,
    model_parameters,
    publish,
    published_answer,
    run_start,
    run_storage,
    spool_check,
    tree_archive,
    tree_browse,
    wbm_code,
)
from app.services.catalogue import (
    CatalogueQuery,
    InvalidBoundingBox,
    build_catalogue,
    newest_registered_first,
    parse_box,
)
from app.wbm_init import cross_rules, model_input, output_vars_list
from app.wbm_init import preview as wbm_preview
from app.wbm_init import reader as wbm_reader
from app.wbm_init import tree as parameter_tree

router = APIRouter(prefix="/repository", tags=["repository"])


async def _browse_folder(
    kind: tree_browse.Kind, artifact_id: str, path: str, cursor: str | None
) -> TreeListing:
    """The folder at ``path`` of an artifact already known to the catalogue:
    422 ``invalid_path``, 404 ``path_not_found``, 503 ``listing_unavailable``."""
    try:
        folder = tree_browse.validate_path(path)
        cursor = tree_browse.validate_cursor(cursor)
        return await tree_browse.list_folder(kind, artifact_id, folder, cursor)
    except tree_browse.InvalidPath as exc:
        raise HTTPException(
            status_code=422, detail={"code": "invalid_path", "message": str(exc)}
        ) from exc
    except tree_browse.PathNotFound as exc:
        raise HTTPException(
            status_code=404,
            detail={"code": "path_not_found", "message": f"Nothing is published at '{path}'."},
        ) from exc
    except tree_browse.ListingUnavailable as exc:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "listing_unavailable",
                "message": "The files could not be listed right now. Try again in a few minutes.",
            },
        ) from exc


async def _browse_preview(kind: tree_browse.Kind, artifact_id: str, path: str) -> TreePreview:
    """The first bytes of the file at ``path``: 422 ``invalid_path``, 404
    ``path_not_found``, 503 ``preview_unavailable``."""
    try:
        file = tree_browse.validate_path(path, file=True)
        return await tree_browse.preview(kind, artifact_id, file)
    except tree_browse.InvalidPath as exc:
        raise HTTPException(
            status_code=422, detail={"code": "invalid_path", "message": str(exc)}
        ) from exc
    except tree_browse.PathNotFound as exc:
        raise HTTPException(
            status_code=404,
            detail={"code": "path_not_found", "message": f"Nothing is published at '{path}'."},
        ) from exc
    except tree_browse.PreviewUnavailable as exc:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "preview_unavailable",
                "message": "The file could not be read right now. Try again in a few minutes.",
            },
        ) from exc


def _folder_failure(exc: Exception, path: str) -> HTTPException:
    """The answer for what a folder summary or archive can fail with besides its
    own refusals: 422 ``invalid_path``, 404 ``path_not_found``, 503
    ``listing_unavailable``."""
    if isinstance(exc, tree_browse.InvalidPath):
        return HTTPException(status_code=422, detail={"code": "invalid_path", "message": str(exc)})
    if isinstance(exc, tree_browse.PathNotFound):
        return HTTPException(
            status_code=404,
            detail={"code": "path_not_found", "message": f"Nothing is published at '{path}'."},
        )
    return HTTPException(
        status_code=503,
        detail={
            "code": "listing_unavailable",
            "message": "The files could not be listed right now. Try again in a few minutes.",
        },
    )


_FOLDER_FAILURES = (tree_browse.InvalidPath, tree_browse.PathNotFound, tree_browse.ListingUnavailable)


async def _browse_folder_summary(
    kind: tree_browse.Kind, artifact_id: str, path: str
) -> FolderSummary:
    """What the folder at ``path`` holds, and whether its ZIP is allowed."""
    try:
        folder = tree_browse.validate_path(path)
        return await tree_browse.folder_summary(kind, artifact_id, folder)
    except _FOLDER_FAILURES as exc:
        raise _folder_failure(exc, path) from exc


async def archive_request(request: Request) -> tuple[str, list[str]]:
    """The folder and the entry names asked for, from a form (``folder`` and a
    ``names`` field for each entry: what a browser's form sends) or from JSON
    ``{"folder": ..., "names": [...]}``. 422 ``invalid_selection`` for a body of
    another shape."""
    refusal = HTTPException(
        status_code=422,
        detail={
            "code": "invalid_selection",
            "message": "Send a folder and the names of its entries to download.",
        },
    )
    try:
        if request.headers.get("content-type", "").startswith("application/json"):
            body = await request.json()
            folder, names = body.get("folder", ""), body.get("names")
        else:
            # A name is one field: the default of 1000 fields would refuse a full selection.
            form = await request.form(max_fields=tree_browse.MAX_SELECTED + 100)
            folder, names = form.get("folder", ""), form.getlist("names")
    except (ValueError, AttributeError) as exc:
        raise refusal from exc
    if not isinstance(folder, str) or not isinstance(names, list):
        raise refusal
    if not all(isinstance(name, str) for name in names):
        raise refusal
    return folder, names


def _archive_filename(archive_filename: str, artifact_id: str, doc: dict) -> str:
    """The ZIP's name with the artifact's slug and a short id where the plain
    archive name has the 64-character id: ``<slug>-<8 of the id>-<stem>.zip``.
    A document with no usable slug keeps the id."""
    document = doc.get("document") or {}
    name = (document.get("about") or {}).get("name")
    # The page's own title makes the name, the same slug the gateway's front end makes of it.
    slug = publish.slugify(name, artifact_id) if isinstance(name, str) and name.strip() else document.get("slug")
    prefix = f"{artifact_id}-"
    if not isinstance(slug, str) or not slug or not archive_filename.startswith(prefix):
        return archive_filename
    return f"{slug}-{artifact_id[:8]}-{archive_filename[len(prefix):]}"


async def _browse_archive(
    kind: tree_browse.Kind, artifact_id: str, request: Request, doc: dict | None = None
) -> StreamingResponse:
    """The entries asked for, of a folder, as a ZIP, streamed. Besides the
    summary's own answers (a missing folder or name is ``path_not_found``, a bad
    name ``invalid_path`` and a bad count ``invalid_selection``, all 422 or 404):
    413 ``selection_too_large`` (with ``bytes`` and ``limit_bytes``) and 429
    ``archive_busy``, both before anything is sent."""
    path, names = await archive_request(request)
    try:
        folder = tree_browse.validate_path(path)
        names = tree_browse.validate_names(names)
        archive = await tree_archive.open_archive(kind, artifact_id, folder, names)
    except tree_browse.InvalidSelection as exc:
        raise HTTPException(
            status_code=422, detail={"code": "invalid_selection", "message": str(exc)}
        ) from exc
    except _FOLDER_FAILURES as exc:
        raise _folder_failure(exc, str(exc) if isinstance(exc, tree_browse.PathNotFound) else path) from exc
    except tree_archive.SelectionTooLarge as exc:
        raise HTTPException(
            status_code=413,
            detail={
                "code": "selection_too_large",
                "message": "This selection is too large to download as a ZIP. "
                "Select less, or use an S3 tool.",
                "bytes": exc.size,
                "limit_bytes": tree_browse.ARCHIVE_LIMIT_BYTES,
            },
        ) from exc
    except tree_archive.ArchiveBusy as exc:
        raise HTTPException(
            status_code=429,
            detail={
                "code": "archive_busy",
                "message": "Other downloads are being prepared. Try again in a minute.",
            },
        ) from exc
    headers = {
        "Content-Disposition": tree_archive.content_disposition(
            _archive_filename(archive.filename, artifact_id, doc or {})
        ),
        "Cache-Control": "no-store",
    }
    if archive.length is not None:
        headers["Content-Length"] = str(archive.length)
    return StreamingResponse(
        archive.stream(),
        media_type="application/zip",
        headers=headers,
        background=BackgroundTask(archive.release),
    )


async def _load_all_datasets() -> list[DatasetResponse]:
    db = get_db()
    cursor = db["datasets"].find({})
    docs = await cursor.to_list(length=None)
    manifest = await wbm_code.get_manifest()
    return [DatasetResponse.from_metadata_json(doc, manifest) for doc in docs]


#: The highest `page` a list takes: the offset it makes stays far inside a 64-bit integer.
MAX_PAGE = 10**6


def filter_datasets(
    datasets: list[DatasetResponse],
    *,
    q: str | None = None,
    year_start: int | None = None,
    year_end: int | None = None,
    spatial_res_min: float | None = None,
    spatial_res_max: float | None = None,
) -> list[DatasetResponse]:
    """Pure — no Mongo, no request object — so it's testable directly against
    the three real spec examples (``tests/test_repository.py``)."""
    q = (q or "").strip()
    if q:
        q_lower = q.lower()
        datasets = [
            d for d in datasets
            if q_lower in d.about.name.lower()
            or q_lower in d.about.description.lower()
            or any(q_lower in kw.root.lower() for kw in d.about.keywords)
        ]

    # simulation.temporalCoverage is a real date pair, not the legacy
    # "YYYY-MM-DD/YYYY-MM-DD" string _extract_year used to parse.
    if year_start is not None or year_end is not None:
        datasets = [
            d for d in datasets
            if not (year_end is not None and d.simulation.temporalCoverage.start.year > year_end)
            and not (year_start is not None and d.simulation.temporalCoverage.end.year < year_start)
        ]

    if spatial_res_min is not None:
        datasets = [d for d in datasets if d.spatialResolutionDegrees >= spatial_res_min]
    if spatial_res_max is not None:
        datasets = [d for d in datasets if d.spatialResolutionDegrees <= spatial_res_max]

    return datasets


def sort_datasets(datasets: list[DatasetResponse], sort: str) -> list[DatasetResponse]:
    """Pure, and not in-place — callers (and tests) keep their own list."""
    datasets = list(datasets)
    if sort == "newest":
        datasets.sort(key=lambda d: d.generatedAt, reverse=True)
    elif sort == "title-az":
        datasets.sort(key=lambda d: d.about.name.lower())
    elif sort == "title-za":
        datasets.sort(key=lambda d: d.about.name.lower(), reverse=True)
    # "relevance": no ranking signal exists yet (no full-text index) — order stands.
    return datasets


def paginate(datasets: list[DatasetResponse], *, page: int, page_size: int) -> RepositoryListResponse:
    total_count = len(datasets)
    total_pages = max(1, ceil(total_count / page_size))
    start = (page - 1) * page_size
    items = datasets[start : start + page_size]
    return RepositoryListResponse(items=items, totalCount=total_count, totalPages=total_pages, page=page)


def _check_years(year_start: int | None, year_end: int | None) -> None:
    """422 `invalid_year_range` for a range that ends before it starts, as an inverted box is refused: it
    would match nothing, and a person who typed it is told so rather than shown an empty list."""
    if year_start is not None and year_end is not None and year_start > year_end:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "invalid_year_range",
                "message": f"year_start ({year_start}) must not be after year_end ({year_end}).",
            },
        )


def _check_resolutions(spatial_res_min: float | None, spatial_res_max: float | None) -> None:
    """422 `invalid_resolution_range` for a range whose finest end is coarser than its coarsest end, as a
    reversed year range is refused (and not quietly kept to match nothing)."""
    if spatial_res_min is not None and spatial_res_max is not None and spatial_res_min > spatial_res_max:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "invalid_resolution_range",
                "message": f"spatial_res_min ({spatial_res_min}) must not be above spatial_res_max ({spatial_res_max}).",
            },
        )


@router.get("/datasets", response_model=RepositoryListResponse)
async def list_datasets(
    q: str | None = Query(default=None, description="Full-text search (about.name, about.description, about.keywords)"),
    year_start: int | None = Query(default=None),
    year_end: int | None = Query(default=None),
    spatial_res_min: float | None = Query(default=None, allow_inf_nan=False, description="Min spatial resolution in degrees (finest)"),
    spatial_res_max: float | None = Query(default=None, allow_inf_nan=False, description="Max spatial resolution in degrees (coarsest)"),
    sort: str = Query(default="relevance", pattern="^(relevance|newest|title-az|title-za)$"),
    page: int = Query(default=1, ge=1, le=MAX_PAGE),
    page_size: int = Query(default=5, ge=1, le=100),
) -> RepositoryListResponse:
    _check_years(year_start, year_end)
    datasets = await _load_all_datasets()
    datasets = filter_datasets(
        datasets,
        q=q, year_start=year_start, year_end=year_end,
        spatial_res_min=spatial_res_min, spatial_res_max=spatial_res_max,
    )
    datasets = sort_datasets(datasets, sort)
    return paginate(datasets, page=page, page_size=page_size)


async def _load_catalogue() -> list[SnapshotCatalogueItem | ModelInputCatalogueItem]:
    db = get_db()
    datasets = await db["datasets"].find({}).to_list(length=None)
    model_inputs = await db["model_inputs"].find({}).to_list(length=None)
    manifest = await wbm_code.get_manifest()
    return [SnapshotCatalogueItem.from_metadata_json(d, manifest) for d in datasets] + [
        ModelInputCatalogueItem.from_metadata_json(m) for m in model_inputs
    ]


@router.get("/catalogue", response_model=CatalogueResponse)
async def list_catalogue(
    q: str | None = Query(default=None, description="Substring over about.name, about.description, about.keywords, about.tags"),
    type: list[Literal["snapshot", "model-input"]] | None = Query(default=None),
    category: list[str] | None = Query(default=None, description="A model input's top-level category (categories/1.0.0.json); snapshots have none, so selecting one keeps only model inputs of the selected categories"),
    subcategory: list[str] | None = Query(default=None, description="A datasets[].subcategory of a model input; an input matches when it has any selected one; snapshots have none, so selecting one keeps only model inputs"),
    tag: list[str] | None = Query(default=None, description="An about.tags value; an item matches when it has any selected tag"),
    keyword: list[str] | None = Query(default=None, description="An about.keywords entry, exact match"),
    creator: list[str] | None = Query(default=None),
    license: list[str] | None = Query(default=None),
    output: list[str] | None = Query(default=None, description="Output variable name (snapshots only)"),
    forcing: list[str] | None = Query(default=None, description="Input variable role (snapshots only)"),
    process: list[str] | None = Query(default=None, description="Active process (snapshots only)"),
    wbm: list[str] | None = Query(default=None, description="WBM code version, uses.modelCode.version (snapshots only)"),
    year_start: int | None = Query(default=None),
    year_end: int | None = Query(default=None),
    spatial_res_min: float | None = Query(default=None, allow_inf_nan=False, description="Min spatial resolution in degrees"),
    spatial_res_max: float | None = Query(default=None, allow_inf_nan=False, description="Max spatial resolution in degrees"),
    north: float | None = Query(default=None, allow_inf_nan=False, description="Box north edge, decimal degrees (EPSG:4326); the box filter needs all four of north, south, east, west"),
    south: float | None = Query(default=None, allow_inf_nan=False, description="Box south edge, decimal degrees"),
    east: float | None = Query(default=None, allow_inf_nan=False, description="Box east edge, decimal degrees"),
    west: float | None = Query(default=None, allow_inf_nan=False, description="Box west edge, decimal degrees; west > east crosses the antimeridian"),
    sort: str = Query(default="relevance", pattern="^(relevance|newest|title-az|title-za|coverage-start)$"),
    page: int = Query(default=1, ge=1, le=MAX_PAGE),
    page_size: int = Query(default=10, ge=1, le=100),
) -> CatalogueResponse:
    """Snapshots and model inputs in one list, with facet counts
    (gateway.md, Data Repository). The facet parameters repeat
    (``?tag=a&tag=b``), they are not comma lists. ``north``/``south``/``east``/
    ``west`` select by overlap with the spatial coverage; a partial or invalid
    box is 422 ``invalid_bounding_box``."""
    _check_years(year_start, year_end)
    _check_resolutions(spatial_res_min, spatial_res_max)
    try:
        box = parse_box(north, south, east, west)
    except InvalidBoundingBox as exc:
        raise HTTPException(
            status_code=422, detail={"code": "invalid_bounding_box", "message": str(exc)}
        ) from exc
    query = CatalogueQuery(
        q=q, year_start=year_start, year_end=year_end,
        spatial_res_min=spatial_res_min, spatial_res_max=spatial_res_max, box=box,
        selected={
            name: tuple(values)
            for name, values in {
                "type": type, "category": category, "subcategory": subcategory, "tag": tag, "keyword": keyword, "creator": creator,
                "license": license, "output": output, "forcing": forcing, "process": process, "wbm": wbm,
            }.items()
            if values
        },
    )
    return build_catalogue(await _load_catalogue(), query, sort=sort, page=page, page_size=page_size)


async def _load_owned(owner_user_id: str) -> list[OwnedSnapshotItem | OwnedModelInputItem]:
    """Every snapshot and model input whose envelope names this user as its
    owner, newest registration first (ids break ties) across both kinds."""
    db = get_db()
    query = {"owner_user_id": owner_user_id}
    datasets = await db["datasets"].find(query).to_list(length=None)
    model_inputs = await db["model_inputs"].find(query).to_list(length=None)
    manifest = await wbm_code.get_manifest()
    return newest_registered_first(
        [(OwnedSnapshotItem.from_envelope(d, manifest), d) for d in datasets]
        + [(OwnedModelInputItem.from_envelope(m), m) for m in model_inputs]
    )


@router.get("/mine", response_model=MineResponse)
async def list_mine(
    user: TokenPayload = Depends(require_permission(Permission.REPO_VIEW)),
) -> MineResponse:
    """What the signed-in user published: the snapshots and model inputs whose
    envelope ``owner_user_id`` is theirs, in the catalogue's item shapes plus
    each envelope's ``visibility`` and ``registeredAt``. Needs a session,
    unlike the rest of the read routes. Nothing filters on ``visibility``."""
    return MineResponse(items=await _load_owned(user.sub))


@router.get("/datasets/{dataset_id}")
async def get_dataset(dataset_id: str) -> DatasetDetailResponse:
    db = get_db()
    doc = await db["datasets"].find_one({"_id": dataset_id})
    if doc is None:
        raise HTTPException(status_code=404, detail=f"Dataset '{dataset_id}' not found")
    detail = DatasetDetailResponse.from_metadata_json(doc, await wbm_code.get_manifest())
    # Read once per snapshot (immutable by id) and kept; None if it cannot be read.
    rules = await run_start.read_init_rules(doc["document"], dataset_id)
    if rules is not None:
        detail.runStartAlignment = rules.alignment
        detail.aggregationStartYear = rules.aggregation_start_year
        detail.postProcessing = rules.post_processing
        pp_settings = rules.post_processing_settings
        if pp_settings is not None:
            detail.postProcessingSettings = PostProcessingSettings(
                run=pp_settings.run,
                temporalAggregation=pp_settings.temporal_aggregation,
                climatology=pp_settings.climatology,
                climatologyDefault=pp_settings.climatology_default,
                multiYear=(
                    MultiYearAggregation(start=pp_settings.multi_year[0], step=pp_settings.multi_year[1])
                    if pp_settings.multi_year
                    else None
                ),
                polygonAggregation=pp_settings.polygon_aggregation,
                forks=pp_settings.forks,
            )
        # All three: the gateway has climatology switched on, the init has a
        # post-processing run to turn on, and the snapshot says how long that takes
        # (what its walltime is sized by).
        detail.climatologyAvailable = (
            settings.CLIMATOLOGY_ENABLED
            and rules.post_processing != "none"
            and job_script.post_processing_walltime(doc["document"]) is not None
        )
    return detail


@router.get("/datasets/{dataset_id}/links")
async def get_dataset_links(dataset_id: str) -> SnapshotLinks:
    """Download links for a published snapshot: plain strings, plus the
    container's size and a summary of the output, read from the bucket
    (gateway.md §5). A separate
    route rather than a field on ``DatasetResponse`` because they depend on
    the deployment's S3 settings, not only on the document, and the list route
    would otherwise carry them on every item. Open, like ``get_dataset``."""
    db = get_db()
    doc = await db["datasets"].find_one({"_id": dataset_id})
    if doc is None:
        raise HTTPException(status_code=404, detail=f"Dataset '{dataset_id}' not found")
    linked = [e["id"] for e in doc["document"]["uses"]["modelInputs"]]
    inputs = [m for m in [await db["model_inputs"].find_one({"_id": i}) for i in linked] if m]
    links = snapshot_links(
        doc["document"],
        base_url=settings.S3_PUBLIC_BASE_URL,
        bucket=settings.S3_BUCKET,
        model_inputs={m["_id"]: m["document"] for m in inputs},
    )
    sizes, output = await asyncio.gather(
        tree_browse.sizes([links.containerUrl]), tree_browse.output_folders(dataset_id)
    )
    links.containerSize = sizes.get(links.containerUrl)
    links.output = output
    return links


#: The query a draft reads a snapshot's data with when it has a list of model inputs of its own (ADR 0046):
#: the ids, in order, repeated; left out, the snapshot's own.
_MODEL_INPUT_ID = re.compile(r"^[0-9a-f]{64}\Z")


def _checked_input_ids(ids: list[str] | None) -> list[str] | None:
    """`ids` as asked for, or 422 `invalid_model_inputs` for one that is not a model input id: an id is part
    of the object key a read goes to."""
    if ids is not None and not all(_MODEL_INPUT_ID.match(i) for i in ids):
        raise HTTPException(
            status_code=422,
            detail={"code": "invalid_model_inputs", "message": "model_input_ids must be model input ids."},
        )
    return ids


_DraftInputs = Query(
    default=None,
    description="The draft's own list of model inputs, in order (repeat the parameter); the snapshot's own when left out.",
)


@router.get("/datasets/{dataset_id}/model-parameters")
async def get_dataset_model_parameters(
    dataset_id: str, model_input_ids: list[str] | None = _DraftInputs
) -> dict:
    """The WBM parameter tree resolved for the snapshot's code version, with each field's
    value read from the snapshot's init (docs/architecture/model-parameters.md). Open, like
    ``get_dataset``: it holds nothing the published init does not. 404 when the id is not a
    snapshot; 503 ``init_unavailable`` when the init cannot be read, and 503
    ``model_code_version_missing`` when the snapshot names no WBM version the tree knows. A module
    the snapshot has off says whether it can be switched on (``switch_on``, ``switch_on_reason``)
    and a dataset field of one that can carries its ``candidates``: the datasets of the
    snapshot's model input. A model input that cannot be read is no failure: such a module is
    then not offered, with that reason. A draft that has a list of model inputs of its own asks
    with ``model_input_ids``: the datasets of those are the linked ones, and the rest of the
    catalogue's are the ones a choice would add."""
    db = get_db()
    doc = await db["datasets"].find_one({"_id": dataset_id})
    if doc is None:
        raise HTTPException(status_code=404, detail=f"Dataset '{dataset_id}' not found")
    try:
        loaded = await model_parameters.load(doc["document"], dataset_id)
    except model_parameters.Unavailable as exc:
        raise HTTPException(status_code=503, detail={"code": exc.code, "message": exc.message})
    loaded = await model_parameters.with_choices(
        doc["document"], dataset_id, loaded, await model_parameters.read_catalogue(db), _checked_input_ids(model_input_ids)
    )
    return _rendered(loaded)


def _rendered(loaded: model_parameters.Loaded) -> dict:
    return {
        "code_version": loaded.code_version,
        "groups": parameter_tree.render(loaded.resolved, loaded.values, loaded.choices),
        "derived_modules": parameter_tree.derived_modules(loaded.resolved),
    }


# ---------------------------------------------------------------------------
# The same three reads for a draft that starts from a WBM code version (ADR 0050)
# ---------------------------------------------------------------------------
#
# A code-basis draft has no snapshot to name, so `model-parameters`, `dataset-init` and `checks` are
# also served under the code version. They are siblings of the snapshot routes rather than a `basis`
# parameter of them because the snapshot id is the path of those, and a draft that is not saved yet
# has no job id to resolve through: the wizard asks with the version, the parameters on screen and the
# draft's list of model inputs, as it does for a snapshot. What they read in place of a snapshot's init
# is the composed init (`app.wbm_init.compose`): `model-parameters` shows its base, the locked values and
# `Routing` and `Output_vars` at their defaults, the way a snapshot's init is shown before the draft's changes.


def _code_loaded(version: str) -> tuple[CodeBasis, dict, model_parameters.Loaded]:
    """The basis, its stand-in snapshot and its parameters; 404 `wbm_code_unknown` for a version the
    parameter tree does not know. The manifest is not asked: these reads hold nothing the tree does not."""
    basis = CodeBasis(name="wbm", version=version)
    try:
        loaded = model_parameters.load_code(version)
    except model_parameters.Unavailable:
        raise HTTPException(
            status_code=404,
            detail={"code": "wbm_code_unknown", "message": f"WBM {version} is not a version the gateway knows."},
        )
    return basis, draft_basis.snapshot_of(basis), loaded


@router.get("/wbm-code/{version}/model-parameters")
async def get_code_model_parameters(version: str, model_input_ids: list[str] | None = _DraftInputs) -> dict:
    """`model-parameters` for a draft that starts from the WBM code `version`: the tree for it with the
    values of the composed base, and the datasets of the draft's own list of model inputs (``model_input_ids``,
    none when left out) as the linked ones, the catalogue's as the ones a choice adds. Open, like the
    snapshot's. 404 ``wbm_code_unknown`` for a version the tree does not know."""
    _basis, snapshot, loaded = _code_loaded(version)
    loaded = await model_parameters.with_choices(
        snapshot,
        draft_basis.NO_SNAPSHOT_ID,
        loaded,
        await model_parameters.read_catalogue(get_db()),
        _checked_input_ids(model_input_ids) or [],
    )
    return _rendered(loaded)


@router.get("/wbm-code/{version}/output-variables")
async def get_code_output_variables(version: str) -> dict:
    """The names `Output_vars` accepts on the WBM code `version`, for the Output step of a draft that starts
    from it (ADR 0050): a snapshot's draft is offered the variables its metadata lists, a code basis has no
    snapshot. Names only, sorted (WBM states no description or unit for them); open, like the other reads.
    404 ``wbm_code_unknown`` for a version the tree does not know."""
    _code_loaded(version)
    # A revision (`22.1.1-r1`) is the same WBM, so it takes the names of `22.1.1`: no file is named for it.
    names = output_vars_list.names(parameter_tree.tree_version(version))
    return {"version": version, "variables": [{"name": n} for n in names]}


#: The descriptor keys the Edit dataset panel shows beside the draft's own values.
_DESCRIPTOR_KEYS = ("Code_Name", "Units", "Var_Scale", "Var_Offset", "Time_Series", "Start_Date", "End_Date")


@router.get("/datasets/{dataset_id}/dataset-init")
async def get_dataset_init(
    dataset_id: str,
    path: str = Query(description="A data init the run reads, as a run init writes it: /wbm/data_init/..."),
    model_input_ids: list[str] | None = _DraftInputs,
) -> dict:
    """The values of one data `.init` of the snapshot's model input, for the draft's Edit dataset
    panel to show beside the values a copy sets (docs/architecture/model-parameters.md, data `.init`
    forks): `Code_Name`, `Units`, `Var_Scale`, `Var_Offset`, `Time_Series`, `Start_Date` and `End_Date`
    as text (empty when the file does not have the key). Open, like ``model-parameters``: it holds
    nothing the published model input does not. 404 when the id is not a snapshot or the file is not
    in its model input; 422 ``invalid_path`` for a path that is not a data init; 503
    ``model_input_unavailable`` when the model input cannot be read. The file is looked up in the
    draft's own list of model inputs when ``model_input_ids`` is given (ADR 0046)."""
    doc = await get_db()["datasets"].find_one({"_id": dataset_id})
    if doc is None:
        raise HTTPException(status_code=404, detail=f"Dataset '{dataset_id}' not found")
    return await _dataset_init(dataset_id, doc["document"], path, _checked_input_ids(model_input_ids))


async def _dataset_init(snapshot_id: str, snapshot: dict, path: str, model_input_ids: list[str] | None) -> dict:
    if not path.startswith(("/wbm/data/", "/wbm/data_init/")) or not path.endswith(".init"):
        raise HTTPException(
            status_code=422,
            detail={"code": "invalid_path", "message": "The path must be a data .init under /wbm/data/ or /wbm/data_init/."},
        )
    try:
        source = await model_input.source_of(snapshot_id, snapshot, model_input_ids)
        init = await model_input.read_container_init(source, path)
    except model_input.NotFound:
        raise HTTPException(status_code=404, detail=f"{path} is not in the snapshot's model input")
    except model_input.BadInit as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_path", "message": str(exc)})
    except model_input.Unavailable:
        raise HTTPException(
            status_code=503,
            detail={"code": "model_input_unavailable", "message": "The snapshot's model inputs could not be read right now."},
        )
    return {"path": path, "name": init.location.path.rsplit("/", 1)[-1], **{k: init.get(k) for k in _DESCRIPTOR_KEYS}}


@router.get("/wbm-code/{version}/dataset-init")
async def get_code_dataset_init(
    version: str,
    path: str = Query(description="A data init the run reads, as a run init writes it: /wbm/data_init/..."),
    model_input_ids: list[str] | None = _DraftInputs,
) -> dict:
    """`dataset-init` for a draft that starts from the WBM code `version`: the file is looked up in the
    draft's own list of model inputs (``model_input_ids``, none when left out, so only a path of an input
    the draft lists is found). 404 ``wbm_code_unknown`` for a version the tree does not know; the rest as for
    the snapshot's."""
    _basis, snapshot, _loaded = _code_loaded(version)
    return await _dataset_init(draft_basis.NO_SNAPSHOT_ID, snapshot, path, _checked_input_ids(model_input_ids) or [])


async def _compute_estimate(snapshot: dict, dataset_id: str, body: DraftChecksRequest) -> ComputeEstimateResponse | None:
    """What a submit of this draft would ask SLURM for (`compute_estimate`), or None when the
    snapshot has no measured run (its recommendation is then asked for, as before)."""
    if compute_estimate.measured_first(snapshot) is None:
        return None
    rules = await run_start.read_init_rules(snapshot, dataset_id)
    post_processing = job_script.runs_climatology(body.parameters, rules.post_processing if rules else None)
    shape = await compute_estimate.draft_shape(
        snapshot, dataset_id, body.parameters, body.model_input_ids, get_db()
    )
    cores = body.slurm_config.cores if body.slurm_config else None
    found = compute_estimate.estimate(snapshot, shape, post_processing, cores)
    return _estimate_response(found)


def _estimate_response(found: compute_estimate.ComputeEstimate | None) -> ComputeEstimateResponse | None:
    if found is None:
        return None
    fields = dict(
        cores=found.cores,
        needed_cores=found.needed_cores,
        walltime=found.walltime,
        walltime_seconds=job_script.parse_slurm_time(found.walltime),
        estimated_seconds=found.time_seconds,
        estimated_seconds_again=found.time_seconds_again,
        memory_bytes=found.memory_bytes,
        basis=found.basis,
        simulated_days=found.simulated_days,
        reference_days=found.reference_days,
        capped=found.capped,
        reference=dict(found.entry),
    )
    if found.basis == "cells":
        return CellsComputeEstimateResponse(**fields, cells=found.cells or 0, modules=list(found.modules), memory_notes=list(found.memory_notes))
    return ComputeEstimateResponse(**fields)


@router.post("/dataset-coverage")
async def get_dataset_coverage(
    body: DatasetCoverageRequest,
    _user: TokenPayload = Depends(require_permission(Permission.REPO_VIEW)),
) -> DatasetCoverageResponse:
    """For the dataset chooser: how each of `datasets` lies over the draft's river network, so a dataset that covers a
    smaller area than the network can be marked before it is chosen (the submit's rules `network_not_covered` and
    `network_partly_covered` refuse it, and judge it by the same call). A dataset has no extent in its metadata; the
    extent is the one of its first file's header, read once and kept. The answer holds one entry per dataset, in
    order; `unknown` (no mark) when the gateway cannot tell. It depends on no snapshot: a model input is
    identified by its id, and nothing is read that a person could not read anonymously."""
    network_known, found = await dataset_coverage.coverage(
        dataset_coverage.Ref(body.network.model_input_id, body.network.value),
        [dataset_coverage.Ref(d.model_input_id, d.value) for d in body.datasets],
        await model_parameters.read_catalogue(get_db()),
    )
    return DatasetCoverageResponse(
        network_known=network_known,
        datasets=[
            DatasetCoverageEntry(
                model_input_id=d.model_input_id, value=d.value, state=state,
                share=None if share is None else round(share, 4),
                cell=None if cell is None else CellSizeEntry(x=cell[0], y=cell[1]),
            )
            for d, (state, share, cell) in zip(body.datasets, found)
        ],
    )


_MAX_CHECK_ERRORS = 100


async def _settle_findings(dataset_id: str, snapshot: dict, body: DraftChecksRequest, basis=None) -> list[dict]:
    """What a save or a submit would refuse the draft's model parameters and list of model inputs for
    (`jobs.settle_run_changes`, the same call), as check findings `{rule, level, message, paths}`, so the
    checks say it too. Only the 422 refusals are findings; an answer that is not the draft's fault (503) goes on."""
    from app.api.v1 import jobs  # the submit's own rules for the parameters

    try:
        await jobs.settle_run_changes(dataset_id, snapshot, body.parameters, body.model_input_ids, basis=basis)
    except HTTPException as exc:
        detail = exc.detail
        if exc.status_code != 422 or not isinstance(detail, dict):
            raise
        errors = detail.get("errors")
        code = str(detail.get("code") or "invalid_custom_params")
        if isinstance(errors, dict) and errors:
            found = [
                {"rule": code, "level": "error", "message": str(message), "paths": [str(path)]}
                for path, message in errors.items()
            ]
        else:
            found = [{"rule": code, "level": "error", "message": str(detail.get("message") or ""), "paths": []}]
        return found[:_MAX_CHECK_ERRORS]
    return []


def _without_repeats(refused: list[dict], found: list[dict]) -> list[dict]:
    """`refused` less the ones about a key that `found` (the rules' own findings) already says something of:
    a dataset whose file is missing is refused by the save and is a coverage finding, and one line is enough."""
    said = {path for finding in found for path in finding["paths"]}
    return [f for f in refused if not (f["paths"] and set(f["paths"]) <= said)]


def _input_findings(problems: list[job_script.InputProblem]) -> list[dict]:
    return [{"rule": p.rule, "level": "error", "message": p.message, "paths": list(p.paths)} for p in problems]



@router.post("/datasets/{dataset_id}/checks")
async def get_draft_checks(
    dataset_id: str,
    body: DraftChecksRequest,
    _user: TokenPayload = Depends(require_permission(Permission.REPO_VIEW)),
) -> DraftChecksResponse:
    """What a submit of a draft of this snapshot would refuse or warn about: the tree's cross
    rules (``cross_rules``) for the draft's parameters, dataset file coverage first. A POST
    because the draft on screen is not always the draft as saved, and a new draft has no id:
    the parameters are the body, as for ``published-answer``. Reads nothing a person could not
    read anonymously, so any signed-in user may ask. ``files_checked`` is false when the model
    input could not be read: that is a warning, not an error. The files are read from the draft's
    own list of model inputs when the body has ``model_input_ids`` (ADR 0046). 404 when the id is not a
    snapshot; 503 ``init_unavailable`` and ``model_code_version_missing`` as for
    ``model-parameters``."""
    doc = await get_db()["datasets"].find_one({"_id": dataset_id})
    if doc is None:
        raise HTTPException(status_code=404, detail=f"Dataset '{dataset_id}' not found")
    try:
        loaded = await model_parameters.load(doc["document"], dataset_id)
    except model_parameters.Unavailable as exc:
        raise HTTPException(status_code=503, detail={"code": exc.code, "message": exc.message})
    # what a save refuses the parameters for is said here too, and the rest of the checks still answer
    refused = await _settle_findings(dataset_id, doc["document"], body)
    checks = await cross_rules.check(
        dataset_id,
        doc["document"],
        loaded,
        body.parameters,
        await model_parameters.read_catalogue(get_db()),
        body.model_input_ids,
    )
    found = [dataclasses.asdict(f) for f in checks.errors]
    return DraftChecksResponse(
        errors=[
            *_input_findings(job_script.run_input_problems(body.parameters, doc["document"])),
            *_without_repeats(refused, found),
            *found,
        ],
        warnings=[dataclasses.asdict(f) for f in checks.warnings],
        files_checked=checks.files_checked,
        compute=await _compute_estimate(doc["document"], dataset_id, body),
        storage=await run_storage.check_response(
            get_db(),
            _user.sub,
            lambda: run_storage.snapshot_estimate(
                doc["document"], dataset_id, body.parameters, body.model_input_ids, get_db()
            ),
        ),
    )


@router.post("/wbm-code/{version}/checks")
async def get_code_draft_checks(
    version: str,
    body: DraftChecksRequest,
    _user: TokenPayload = Depends(require_permission(Permission.REPO_VIEW)),
) -> DraftChecksResponse:
    """`checks` for a draft that starts from the WBM code `version`: the tree's cross rules for the
    composed init, and first the required inputs it still lacks (``app.wbm_init.required``), each an
    error with the rule ``required_input``, ``run_period_required``, ``run_start_not_aligned`` or
    ``run_period_outside_forcing`` and the init key it concerns in ``paths``. The body is the draft's, as
    for the snapshot's; its ``model_input_ids`` is the list of the draft (none: empty). ``compute`` is the
    estimate of a run of the draft from its network's cells (``basis: "cells"``, unmeasured: ADR 0050
    section 5), null while the period or the network's cells are not known; its cores follow the body's
    ``slurm_config.cores`` as for a snapshot. The same checks gate the submit. 404 ``wbm_code_unknown``."""
    basis, snapshot, _loaded = _code_loaded(version)
    db = get_db()
    refused = await _settle_findings(draft_basis.NO_SNAPSHOT_ID, snapshot, body, basis=basis)
    checked = await code_run.check(version, body.parameters, body.model_input_ids, db)
    cores = body.slurm_config.cores if body.slurm_config else None
    found = await code_run.estimate(version, body.parameters, body.model_input_ids, cores, checked, db)
    return DraftChecksResponse(
        errors=[*_without_repeats(refused, checked.errors), *checked.errors],
        warnings=checked.warnings,
        files_checked=checked.cross.files_checked,
        compute=_estimate_response(found),
        storage=await run_storage.check_response(
            db,
            _user.sub,
            lambda: run_storage.code_estimate(version, body.parameters, body.model_input_ids, checked.loaded, db),
        ),
    )


@router.post("/datasets/{dataset_id}/spool-check")
async def post_spool_check(
    dataset_id: str,
    body: DraftChecksRequest,
    user: TokenPayload = Depends(require_permission(Permission.REPO_VIEW)),
) -> SpoolCheckResponse:
    """Whether Anvil's spool cache holds the days of a run of this draft (ADR 0049): the body is the
    draft's, as for ``checks``. The changes file and the list of model inputs are built by the
    functions a submit uses, and the toolkit's ``spool has`` is asked over SSH. Any failure to answer
    (Anvil not set up or unreachable, the snapshot not on Anvil, a draft that cannot be rendered, a
    timeout of 20 s) is ``state: "unknown"`` with 200: the check informs the display and decides
    nothing. Answers are kept 5 minutes by draft; 429 ``rate_limited`` above 6 asks a minute per
    person. 404 when the id is not a snapshot."""
    from app.api.v1 import jobs  # the submit's own rules for the changes file

    doc = await get_db()["datasets"].find_one({"_id": dataset_id})
    if doc is None:
        raise HTTPException(status_code=404, detail=f"Dataset '{dataset_id}' not found")
    if not spool_check.allow(user.sub):
        raise HTTPException(
            status_code=429,
            detail={"code": "rate_limited", "message": "Too many cache checks. Try again in a minute."},
        )
    snapshot = doc["document"]
    try:
        _, custom_changes, fork_entries = await jobs.settle_run_changes(
            dataset_id, snapshot, body.parameters, body.model_input_ids
        )
        rules = await run_start.read_init_rules(snapshot, dataset_id)
        changes = jobs.run_changes(
            body.parameters, snapshot, rules.post_processing if rules else None, custom_changes
        )
        code_version = job_script.model_code_version(snapshot)
        changes_file = (
            job_script.render_changes_file(changes, code_version, fork_entries)
            if (changes or fork_entries)
            else None
        )
        listed, _ = job_script.run_model_inputs(body.model_input_ids, model_input.linked_ids(snapshot))
    except (HTTPException, job_script.SubmitInputError) as exc:
        logging.getLogger(__name__).warning("spool check of %s: the draft cannot be rendered: %s", dataset_id, exc)
        return spool_check.unknown()
    except Exception:  # noqa: BLE001 - a convenience of the display never answers 5xx
        logging.getLogger(__name__).warning("spool check of %s: the draft could not be read", dataset_id, exc_info=True)
        return spool_check.unknown()
    return await spool_check.check(dataset_id, changes_file, listed)


def _init_preview_response(version: str, base: str, file: str | None, shown: wbm_preview.Preview) -> InitPreviewResponse:
    return InitPreviewResponse(
        version=version,
        base=base,
        file=file,
        lines=[InitPreviewLine(no=x.no, kind=x.kind, text=x.text, gateway=x.gateway) for x in shown.lines],
        changed=shown.changed,
    )


@router.post("/datasets/{dataset_id}/init-preview")
async def post_init_preview(
    dataset_id: str,
    body: DraftChecksRequest,
    _user: TokenPayload = Depends(require_permission(Permission.REPO_VIEW)),
) -> InitPreviewResponse:
    """The init of a draft of this snapshot as it will run, as a line diff against the snapshot's init
    (``wbm_init.preview``): the changes are the ones a submit writes into its changes file, built by the
    functions the submit uses (``jobs.settle_run_changes``, ``jobs.run_changes``), and are not computed
    again here. A preview: the toolkit writes the final file, and the lines it writes when it stages the
    run are flagged ``gateway``. 404 when the id is not a snapshot; 503 ``init_unavailable`` as for
    ``model-parameters``; the 422 of the settle step as for a submit."""
    from app.api.v1 import jobs  # the submit's own rules for the changes file

    doc = await get_db()["datasets"].find_one({"_id": dataset_id})
    if doc is None:
        raise HTTPException(status_code=404, detail=f"Dataset '{dataset_id}' not found")
    snapshot = doc["document"]
    text = await run_start.read_init_text(snapshot, dataset_id)
    if text is None:
        raise HTTPException(
            status_code=503,
            detail={
                "code": "init_unavailable",
                "message": "The snapshot's WBM init could not be read right now, so the init cannot be shown. Try again in a few minutes.",
            },
        )
    _, custom_changes, _forks = await jobs.settle_run_changes(
        dataset_id, snapshot, body.parameters, body.model_input_ids
    )
    rules = await run_start.read_init_rules(snapshot, dataset_id)
    try:
        changes = jobs.run_changes(
            body.parameters, snapshot, rules.post_processing if rules else None, custom_changes
        )
    except job_script.SubmitInputError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    try:
        shown = wbm_preview.render(text, changes)
    except (wbm_preview.PreviewError, wbm_reader.InitSyntaxError) as exc:
        raise HTTPException(status_code=422, detail={"code": "init_preview_failed", "message": str(exc)})
    return _init_preview_response(
        job_script.model_code_version(snapshot) or "", "snapshot", (snapshot.get("simulation") or {}).get("init"), shown
    )


@router.post("/wbm-code/{version}/init-preview")
async def post_code_init_preview(
    version: str,
    body: DraftChecksRequest,
    _user: TokenPayload = Depends(require_permission(Permission.REPO_VIEW)),
) -> InitPreviewResponse:
    """``init-preview`` for a draft that starts from the WBM code ``version``: the init composed on an empty
    one (``wbm_init.compose``, the same call as ``checks``), every line an ``add`` and none numbered. 404
    ``wbm_code_unknown``."""
    from app.api.v1 import jobs  # the submit's own rules for the parameters

    basis, snapshot, _loaded = _code_loaded(version)
    # refused as a save refuses it: the 422 of the settle step, as for a snapshot's preview
    await jobs.settle_run_changes(
        draft_basis.NO_SNAPSHOT_ID, snapshot, body.parameters, body.model_input_ids, basis=basis
    )
    checked = await code_run.check(version, body.parameters, body.model_input_ids, get_db())
    try:
        shown = wbm_preview.render_empty(checked.composed.changes)
    except wbm_preview.PreviewError as exc:
        raise HTTPException(status_code=422, detail={"code": "init_preview_failed", "message": str(exc)})
    return _init_preview_response(version, "empty", None, shown)


@router.get("/datasets/{dataset_id}/files")
async def get_dataset_files(
    dataset_id: str,
    path: str = Query(default="", description="Folder, relative to the snapshot's root"),
    cursor: str | None = Query(default=None, description="``nextCursor`` of the previous page"),
) -> TreeListing:
    """One page of one folder of a published snapshot's tree, listed from the
    public bucket (``tree_browse``). Open, like ``get_dataset``."""
    db = get_db()
    if await db["datasets"].find_one({"_id": dataset_id}) is None:
        raise HTTPException(status_code=404, detail=f"Dataset '{dataset_id}' not found")
    return await _browse_folder("snapshots", dataset_id, path, cursor)


@router.get("/datasets/{dataset_id}/files/preview")
async def get_dataset_file_preview(
    dataset_id: str,
    path: str = Query(description="File, relative to the snapshot's root"),
) -> TreePreview:
    """The first 256 KiB of one file of a published snapshot. Open."""
    db = get_db()
    if await db["datasets"].find_one({"_id": dataset_id}) is None:
        raise HTTPException(status_code=404, detail=f"Dataset '{dataset_id}' not found")
    return await _browse_preview("snapshots", dataset_id, path)


@router.get("/datasets/{dataset_id}/files/folder")
async def get_dataset_folder_summary(
    dataset_id: str,
    path: str = Query(default="", description="Folder, relative to the snapshot's root"),
) -> FolderSummary:
    """What a folder of a published snapshot holds, at any depth, and whether
    it is small enough for ``.../files/archive``. Open."""
    db = get_db()
    if await db["datasets"].find_one({"_id": dataset_id}) is None:
        raise HTTPException(status_code=404, detail=f"Dataset '{dataset_id}' not found")
    return await _browse_folder_summary("snapshots", dataset_id, path)


@router.post("/datasets/{dataset_id}/files/archive")
async def post_dataset_folder_archive(dataset_id: str, request: Request) -> StreamingResponse:
    """Entries of a folder of a published snapshot as one ZIP, stored and
    streamed from the public bucket (``tree_archive``). A POST, so that a browser
    form can carry up to 1000 names; the body is a form or JSON (see
    ``archive_request``). Open."""
    db = get_db()
    doc = await db["datasets"].find_one({"_id": dataset_id})
    if doc is None:
        raise HTTPException(status_code=404, detail=f"Dataset '{dataset_id}' not found")
    return await _browse_archive("snapshots", dataset_id, request, doc)


@router.post("/datasets/{dataset_id}/published-answer")
async def get_published_answer(
    dataset_id: str,
    body: PublishedAnswerRequest,
    _user: TokenPayload = Depends(require_permission(Permission.REPO_VIEW)),
) -> PublishedAnswerResponse:
    """Whether a draft of this snapshot is already answered by its published
    output, and the public files that answer it (``published_answer``). A POST
    because an unsaved draft has no id: the draft's parameters are the body.
    Reads nothing a person could not read anonymously, so any signed-in user
    may ask. 422 ``invalid_parameters`` for a period that is not two real dates
    in order; 502 ``published_listing_unavailable`` when the bucket cannot be
    listed (a submit is not blocked by that, see ``jobs.submit_simulation``)."""
    db = get_db()
    doc = await db["datasets"].find_one({"_id": dataset_id})
    if doc is None:
        raise HTTPException(status_code=404, detail=f"Dataset '{dataset_id}' not found")
    try:
        return await published_answer.answer(
            dataset_id, doc["document"], body.parameters, body.model_input_ids
        )
    except published_answer.InvalidPeriod as exc:
        raise HTTPException(
            status_code=422, detail={"code": "invalid_parameters", "message": str(exc)}
        )
    except published_answer.ListingUnavailable:
        raise HTTPException(
            status_code=502,
            detail={
                "code": "published_listing_unavailable",
                "message": "The published files could not be listed right now. "
                "Try again in a few minutes.",
            },
        )


@router.post(
    "/datasets",
    status_code=201,
    dependencies=[Depends(require_permission(Permission.REPO_MANAGE))],
)
async def create_dataset(metadata: OpenGHMSnapshotMetadata) -> DatasetResponse:
    """Add a snapshot to the catalogue (this collection had no writer at all
    before this endpoint). Admin and staff only, like ``create_model_input``
    (``Permission.REPO_MANAGE``: 401 without a session, 403 for anyone else): it
    accepted any caller until 2026-10-07. A person's own snapshot reaches the
    catalogue another way, by the gateway, when the job that publishes it has
    proven the upload (ADR 0031, ``slurm.register_published``). The body is exactly one
    ``metadata.json`` document, stored under ``document`` in an envelope
    beside the gateway's own record of the registration
    (mission 2026-09-23-catalogue-envelope; see
    ``app.models.repository.build_envelope``). Mongo's own ``_id`` mirrors
    the spec's ``id``.

    ``exclude_none=True`` matters here, not just for tidiness: an absent
    optional field and a present ``null`` are different things in JSON
    Schema, and the spec types these fields (e.g. ``about.creator[].orcid``,
    ``about.relatedLink``) as ``string``/``array`` with no ``null`` allowed.
    Without it, a round-tripped document fails its own spec's validation —
    caught in review of the model-input route this was mirrored into.
    """
    db = get_db()
    doc = metadata.model_dump(by_alias=True, mode="json", exclude_none=True)
    envelope = build_envelope(doc)
    try:
        await db["datasets"].insert_one(envelope)
    except DuplicateKeyError:
        raise HTTPException(status_code=409, detail=f"Dataset '{metadata.id}' already exists")
    return DatasetResponse.from_metadata_json(envelope, await wbm_code.get_manifest())


# ---- model inputs (ADR 0015) --------------------------------------------
#
# Mirrors the `datasets` catalogue above: the document is the spec's shape
# plus `_id` (mirroring the spec's own `id`), a repeat of the same id is a
# 409 rather than an overwrite (rule 1), and the filter/sort/paginate steps
# are pure functions so they test without Mongo. Registration is admin and staff
# only (spec.md Decision 3) — the read routes stay open to anyone with
# Permission.REPO_VIEW, same as the dataset ones (no explicit gate below,
# same as `list_datasets` / `get_dataset`).


async def _load_all_model_inputs() -> list[ModelInputResponse]:
    db = get_db()
    cursor = db["model_inputs"].find({})
    docs = await cursor.to_list(length=None)
    return [ModelInputResponse.from_metadata_json(doc) for doc in docs]


def filter_model_inputs(
    model_inputs: list[ModelInputResponse],
    *,
    q: str | None = None,
) -> list[ModelInputResponse]:
    """Pure — no Mongo, no request object — so it's testable directly against
    the shipped example (``tests/test_model_inputs.py``)."""
    if q:
        q_lower = q.lower()
        model_inputs = [
            m for m in model_inputs
            if q_lower in m.about.name.lower()
            or q_lower in m.about.description.lower()
            or any(q_lower in kw.root.lower() for kw in m.about.keywords)
        ]
    return model_inputs


def sort_model_inputs(model_inputs: list[ModelInputResponse], sort: str) -> list[ModelInputResponse]:
    """Pure, and not in-place — callers (and tests) keep their own list."""
    model_inputs = list(model_inputs)
    if sort == "newest":
        model_inputs.sort(key=lambda m: m.about.datePublished, reverse=True)
    elif sort == "title-az":
        model_inputs.sort(key=lambda m: m.about.name.lower())
    elif sort == "title-za":
        model_inputs.sort(key=lambda m: m.about.name.lower(), reverse=True)
    # "relevance": no ranking signal exists yet (no full-text index) — order stands.
    return model_inputs


def paginate_model_inputs(
    model_inputs: list[ModelInputResponse], *, page: int, page_size: int
) -> ModelInputListResponse:
    total_count = len(model_inputs)
    total_pages = max(1, ceil(total_count / page_size))
    start = (page - 1) * page_size
    items = model_inputs[start : start + page_size]
    return ModelInputListResponse(items=items, totalCount=total_count, totalPages=total_pages, page=page)


@router.get("/model-inputs", response_model=ModelInputListResponse)
async def list_model_inputs(
    q: str | None = Query(default=None, description="Full-text search (about.name, about.description, about.keywords)"),
    sort: str = Query(default="relevance", pattern="^(relevance|newest|title-az|title-za)$"),
    page: int = Query(default=1, ge=1, le=MAX_PAGE),
    page_size: int = Query(default=5, ge=1, le=100),
) -> ModelInputListResponse:
    model_inputs = await _load_all_model_inputs()
    model_inputs = filter_model_inputs(model_inputs, q=q)
    model_inputs = sort_model_inputs(model_inputs, sort)
    return paginate_model_inputs(model_inputs, page=page, page_size=page_size)


@router.get("/model-inputs/{model_input_id}")
async def get_model_input(model_input_id: str) -> ModelInputResponse:
    db = get_db()
    doc = await db["model_inputs"].find_one({"_id": model_input_id})
    if doc is None:
        raise HTTPException(status_code=404, detail=f"Model input '{model_input_id}' not found")
    return ModelInputResponse.from_metadata_json(doc)


@router.get("/model-inputs/{model_input_id}/links")
async def get_model_input_links(model_input_id: str) -> ModelInputLinks:
    """The model-input sibling of ``get_dataset_links``. Open, like
    ``get_model_input``."""
    db = get_db()
    doc = await db["model_inputs"].find_one({"_id": model_input_id})
    if doc is None:
        raise HTTPException(status_code=404, detail=f"Model input '{model_input_id}' not found")
    return model_input_links(doc["document"], base_url=settings.S3_PUBLIC_BASE_URL, bucket=settings.S3_BUCKET)


@router.get("/model-inputs/{model_input_id}/files")
async def get_model_input_files(
    model_input_id: str,
    path: str = Query(default="", description="Folder, relative to the model input's root"),
    cursor: str | None = Query(default=None, description="``nextCursor`` of the previous page"),
) -> TreeListing:
    """The model-input sibling of ``get_dataset_files``."""
    db = get_db()
    if await db["model_inputs"].find_one({"_id": model_input_id}) is None:
        raise HTTPException(status_code=404, detail=f"Model input '{model_input_id}' not found")
    return await _browse_folder("model-inputs", model_input_id, path, cursor)


@router.get("/model-inputs/{model_input_id}/files/preview")
async def get_model_input_file_preview(
    model_input_id: str,
    path: str = Query(description="File, relative to the model input's root"),
) -> TreePreview:
    """The model-input sibling of ``get_dataset_file_preview``."""
    db = get_db()
    if await db["model_inputs"].find_one({"_id": model_input_id}) is None:
        raise HTTPException(status_code=404, detail=f"Model input '{model_input_id}' not found")
    return await _browse_preview("model-inputs", model_input_id, path)


@router.get("/model-inputs/{model_input_id}/files/folder")
async def get_model_input_folder_summary(
    model_input_id: str,
    path: str = Query(default="", description="Folder, relative to the model input's root"),
) -> FolderSummary:
    """The model-input sibling of ``get_dataset_folder_summary``."""
    db = get_db()
    if await db["model_inputs"].find_one({"_id": model_input_id}) is None:
        raise HTTPException(status_code=404, detail=f"Model input '{model_input_id}' not found")
    return await _browse_folder_summary("model-inputs", model_input_id, path)


@router.post("/model-inputs/{model_input_id}/files/archive")
async def post_model_input_folder_archive(model_input_id: str, request: Request) -> StreamingResponse:
    """The model-input sibling of ``post_dataset_folder_archive``."""
    db = get_db()
    doc = await db["model_inputs"].find_one({"_id": model_input_id})
    if doc is None:
        raise HTTPException(status_code=404, detail=f"Model input '{model_input_id}' not found")
    return await _browse_archive("model-inputs", model_input_id, request, doc)


@router.post(
    "/model-inputs",
    status_code=201,
    dependencies=[Depends(require_permission(Permission.REPO_MANAGE))],
)
async def create_model_input(metadata: OpenGHMModelInputMetadata) -> ModelInputResponse:
    """Register a published model input (ADR 0015, spec.md Decision 3 —
    admin and staff only, matching who actually uploads one to S3). The body is
    exactly one ``metadata.json`` document, stored under ``document`` in an
    envelope beside the gateway's own record of the registration
    (mission 2026-09-23-catalogue-envelope; see
    ``app.models.repository.build_envelope``). Mongo's own ``_id`` mirrors
    the spec's own ``id``, and a repeat is refused with ``409`` rather than
    overwriting it (rule 1).

    ``exclude_none=True`` — see ``create_dataset``'s docstring for why: an
    absent optional field and a stored ``null`` are not the same thing, and
    the spec permits only the former for fields like ``about.creator[].orcid``
    or ``datasets[].unit``.
    """
    db = get_db()
    doc = metadata.model_dump(by_alias=True, mode="json", exclude_none=True)
    envelope = build_envelope(doc)
    try:
        await db["model_inputs"].insert_one(envelope)
    except DuplicateKeyError:
        raise HTTPException(status_code=409, detail=f"Model input '{metadata.id}' already exists")
    return ModelInputResponse.from_metadata_json(envelope)
