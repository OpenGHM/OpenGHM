"""Reading a simulation's WBM output: an inventory, a map, a pixel's series, a NetCDF subset (ADR 0033).

The same four routes, for two sources:

* `/jobs/{job_id}/output...`: the run of a snapshot draft, on Anvil scratch. Its owner, and holders of
  `JOB_VIEW_ANY` (staff and admins, as for the job's logs); anyone else gets the 404 a missing job gets
  (ADR 0024). A draft that never ran is 404 `output_missing`; one that has not finished is 409 `run_not_finished`; one whose scratch Anvil purged is 410
  `output_purged`.
* `/repository/datasets/{dataset_id}/output...`: a published snapshot, open to anyone like the other
  repository read routes; 404 for an id the catalogue does not hold.

`.../output` is the inventory (JSON); `.../output/map` a north-up PNG or lossless WebP (`image=webp`) of one time step (`image/png`, `image/webp`, or with
`encoding=json` the toolkit's answer, whose `base64` is the PNG, beside the legend, range, units and box it
was drawn for); `.../output/series` a pixel's values over a period (JSON); `.../output/subset` one variable
over a period and box as a NetCDF-4 file (`application/x-netcdf`, an attachment). The JSON bodies are the
toolkit's answers as it prints them (documented in its README; this gateway does not restate them); the
query parameters are the toolkit's options, passed through after a syntax check, and what they mean
(dates, limits, what a map or a series is) is decided there. A request the toolkit refuses is 422
`output_request_refused` with its message; the other errors are `app.services.wbm_output`'s.
"""

from __future__ import annotations

import base64
import binascii
from typing import Awaitable, Callable, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response, StreamingResponse

from app.api.v1.jobs import _get_job_for
from app.core.authz import require_permission
from app.core.database import get_db
from app.core.roles import Permission
from app.models.job import TERMINAL_STATUSES
from app.models.user import TokenPayload
from app.services import wbm_output
from app.services.wbm_output import OutputSource, WbmOutputError

router = APIRouter(tags=["output"])

# `[0-9]`, not `\d`: the pattern engine's `\d` takes every script's digits (`٢٠٢٠`), which the toolkit would then read as numbers
_NUM = r"-?[0-9]+(?:\.[0-9]+)?"
VARIABLE = {"pattern": r"^[A-Za-z0-9_][A-Za-z0-9_.-]*$", "max_length": 64}
DATE = {"pattern": r"^[0-9]{4}(?:-[0-9]{2}(?:-[0-9]{2})?)?$", "description": "YYYY, YYYY-MM or YYYY-MM-DD"}
BBOX = {"pattern": rf"^{_NUM}(?:,{_NUM}){{3}}$", "description": "W,S,E,N in degrees"}
POINT = {"pattern": rf"^{_NUM},{_NUM}$", "description": "LON,LAT in degrees"}
RAMP = {"pattern": r"^[A-Za-z]+$", "max_length": 32,
        "description": "a ramp name (`ramps` of the inventory); the toolkit is the authority on which exist"}
Resolution = Literal["daily", "monthly", "yearly"]
IMAGE_SIDE = 4096

#: A published snapshot's output does not change; a run's may, while it runs.
_PUBLIC_CACHE = "public, max-age=3600"
_PRIVATE_CACHE = "private, no-cache"


def _http(exc: WbmOutputError) -> HTTPException:
    """`detail` is `{"code", "message"}`, the shape jobs.py and app.core.authz refuse with."""
    return HTTPException(status_code=exc.http_status, detail={"code": exc.code, "message": exc.message})


async def _job_source(
    job_id: str, user: TokenPayload = Depends(require_permission(Permission.JOB_VIEW_OWN))
) -> OutputSource:
    doc = await _get_job_for(job_id, user, Permission.JOB_VIEW_ANY)
    try:
        source = wbm_output.run_source(doc)
    except WbmOutputError as exc:
        raise _http(exc)
    if doc.get("status") not in TERMINAL_STATUSES:
        # The same answer as the run's files (`app.api.v1.run_files`): not there yet is not missing.
        raise _http(WbmOutputError(
            409, "run_not_finished",
            "This simulation has not finished. Its output can be read when it has."))
    return source


async def _snapshot_source(dataset_id: str) -> OutputSource:
    if await get_db()["datasets"].find_one({"_id": dataset_id}) is None:
        raise HTTPException(status_code=404, detail=f"Dataset '{dataset_id}' not found")
    try:
        return wbm_output.snapshot_source(dataset_id)
    except WbmOutputError as exc:
        raise _http(exc)


def _check_style(vmin: float | None, vmax: float | None, log: bool | None) -> None:
    """The refusals the toolkit would make from the parameters alone, so they cost no SSH round-trip."""
    message = None
    if vmin is not None and vmax is not None and not vmin < vmax:
        message = "min must be less than max."
    elif log and vmin is not None and vmin <= 0:
        message = "A log scale needs min above zero."
    if message:
        raise HTTPException(status_code=422, detail={"code": "output_request_refused", "message": message})


def _keep(response: Response | None, cache: str) -> None:
    """A published snapshot's answers carry the same `Cache-Control` whatever their encoding: its output
    never changes. A run's answers (`_PRIVATE_CACHE`) are left as they were: no header but the image's."""
    if response is not None and cache == _PUBLIC_CACHE:
        response.headers["Cache-Control"] = cache


async def _call(awaitable: Awaitable):
    try:
        return await awaitable
    except WbmOutputError as exc:
        raise _http(exc)


def _register(prefix: str, source_dep: Callable, cache: str) -> None:
    """The four routes under `prefix` (which holds the path parameter `source_dep` reads)."""

    @router.get(f"{prefix}/output")
    async def get_output(source: OutputSource = Depends(source_dep)) -> dict:
        """What the output holds: files and years that exist, each variable with its units and display
        settings, the grid (`openghm output inventory`)."""
        return await _call(wbm_output.inventory(source))

    @router.get(f"{prefix}/output/map")
    async def get_output_map(
        variable: str = Query(..., **VARIABLE),
        resolution: Resolution = Query(...),
        start: str = Query(..., **DATE),
        bbox: str | None = Query(None, **BBOX),
        width: int | None = Query(None, ge=1, le=IMAGE_SIDE),
        height: int | None = Query(None, ge=1, le=IMAGE_SIDE),
        encoding: Literal["png", "json"] = Query("png", description="json: the toolkit's answer, the image as base64"),
        image: Literal["png", "webp"] = Query("png", description="the image format: PNG, or lossless WebP"),
        projection: Literal["lonlat", "mercator"] = Query(
            "lonlat", description="rows in equal steps of latitude, or of web Mercator y (EPSG:3857) to lie on a web map's tiles"),
        ramp: str | None = Query(None, **RAMP),
        vmin: float | None = Query(None, alias="min", allow_inf_nan=False, description="legend low end"),
        vmax: float | None = Query(None, alias="max", allow_inf_nan=False, description="legend high end"),
        log: bool | None = Query(None, description="log scale; absent: the legend's own"),
        source: OutputSource = Depends(source_dep),
        response: Response = None,
    ):
        """A north-up map of one time step over the box (default: the whole grid), coloured by the
        variable's legend, transparent where there is no data. `ramp`, `min`, `max` and `log` each
        replace that part of the legend; the answer's `legend` (with `encoding=json`) says what was drawn."""
        _check_style(vmin, vmax, log)
        answer = await _call(wbm_output.map_image(
            source, variable=variable, resolution=resolution, start=start, bbox=bbox, width=width, height=height,
            ramp=ramp, vmin=vmin, vmax=vmax, log=log, image=image, projection=projection))
        if encoding == "json":
            _keep(response, cache)
            return answer
        try:
            body = base64.b64decode(answer["base64"], validate=True)
        except (KeyError, TypeError, binascii.Error):
            raise _http(WbmOutputError(502, "output_failed", "The toolkit's answer was not what this gateway expects."))
        return Response(content=body, media_type=f"image/{image}", headers={"Cache-Control": cache})

    @router.get(f"{prefix}/output/series")
    async def get_output_series(
        variable: str = Query(..., **VARIABLE),
        resolution: Resolution = Query(...),
        point: str = Query(..., **POINT),
        start: str | None = Query(None, **DATE),
        end: str | None = Query(None, **DATE),
        display: bool = Query(False, description="values as the run's MT shows them (stored x scale + offset)"),
        source: OutputSource = Depends(source_dep),
        response: Response = None,
    ) -> dict:
        """The values of the cell nearest `point` over the period, one per time step."""
        found = await _call(wbm_output.series(
            source, variable=variable, resolution=resolution, point=point, start=start, end=end, display=display))
        _keep(response, cache)
        return found

    @router.get(f"{prefix}/output/subset")
    async def get_output_subset(
        variable: str = Query(..., **VARIABLE),
        resolution: Resolution = Query(...),
        start: str | None = Query(None, **DATE),
        end: str | None = Query(None, **DATE),
        bbox: str | None = Query(None, **BBOX),
        source: OutputSource = Depends(source_dep),
    ):
        """One variable over the period and box as a NetCDF-4 file, streamed from Anvil and deleted there
        afterwards. A call over the toolkit's limits is 422."""
        download = await _call(wbm_output.prepare_download(
            source, variable=variable, resolution=resolution, start=start, end=end, bbox=bbox))
        return StreamingResponse(
            wbm_output.stream_download(download),
            media_type="application/x-netcdf",
            headers={
                "Content-Disposition": f'attachment; filename="{download.filename}"',
                "Content-Length": str(download.size),
                # a published snapshot's subset is the same file every time; a run's is not kept anywhere
                "Cache-Control": cache if cache == _PUBLIC_CACHE else "private, no-store",
            },
        )


_register("/jobs/{job_id}", _job_source, _PRIVATE_CACHE)
_register("/repository/datasets/{dataset_id}", _snapshot_source, _PUBLIC_CACHE)
