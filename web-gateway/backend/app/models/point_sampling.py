"""A finished run's point-sampling jobs (ADR 0060): the request a user makes, the record the gateway keeps
in its own collection `point_samplings` (a run has many, so they are not on the job document as the test
run is), and the answers of `app.api.v1.point_sampling`. The shapes the toolkit writes (`result.json`,
`series.csv`, `points.csv`) are its own; this module only types what the gateway passes on.

Mirrored by the frontend's lib/point-sampling/types.ts (rule 4).
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.core.config import settings

#: Where a sampling is. `sampling` is the only active state. Mirrored by the frontend.
PointSamplingState = Literal["sampling", "done", "failed", "cancelled"]

#: What the toolkit says of one point: `ok` has a series, `outside` is not inside the river network,
#: `no_data` was inside but had nothing to write.
PointStatus = Literal["ok", "outside", "no_data"]

#: A point's id is a plain name: it becomes a column of `series.csv` and an argument of the job's command.
POINT_ID_PATTERN = r"^[A-Za-z0-9._-]{1,40}$"

#: A variable and its resolution, as WBM names its output without the run's name: `runoff_d`.
VARIABLE_PATTERN = r"^[A-Za-z][A-Za-z0-9_]*_(d|m|y)$"


class PointInput(BaseModel):
    """One location of a request."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=POINT_ID_PATTERN)
    lon: float = Field(ge=-180, le=180, allow_inf_nan=False)
    lat: float = Field(ge=-90, le=90, allow_inf_nan=False)


class PointSamplingRequest(BaseModel):
    """`POST /jobs/{job_id}/point-sampling`. Whether the variable is in the run's output and the period
    inside the run's is the toolkit's check (it refuses with exit 2 and says why); the gateway checks
    the shape, which also keeps anything odd out of the job's command line."""

    model_config = ConfigDict(extra="forbid")

    variable: str = Field(pattern=VARIABLE_PATTERN, max_length=80)
    start_date: date
    end_date: date
    snap_km: float = Field(default=0, ge=0, le=100, allow_inf_nan=False)
    points: list[PointInput] = Field(min_length=1, max_length=settings.POINT_SAMPLING_MAX_POINTS)

    @field_validator("points")
    @classmethod
    def _ids_are_unique(cls, points: list[PointInput]) -> list[PointInput]:
        # case-folded: a column is not told from another by case in a CSV a person opens
        seen: set[str] = set()
        for point in points:
            key = point.id.casefold()
            if key in seen:
                raise ValueError(f"the point id {point.id!r} is used twice")
            seen.add(key)
        return points

    @model_validator(mode="after")
    def _period_is_ordered(self) -> "PointSamplingRequest":
        if self.start_date > self.end_date:
            raise ValueError("start_date is after end_date")
        return self


class SampledPoint(BaseModel):
    """A point as the toolkit's `result.json` reports it: what was asked and where it snapped."""

    id: str
    lon: float | None = None
    lat: float | None = None
    status: PointStatus
    snap_lon: float | None = None
    snap_lat: float | None = None
    snap_km: float | None = None


class PointSamplingCounts(BaseModel):
    asked: int
    ok: int
    outside: int


class PointSamplingSummary(BaseModel):
    """What a finished sampling says, in the words its owner reads: a `headline` (what happened, one
    sentence) and, for a failure, `lines`, the toolkit's `problems` and the last lines it printed (at
    most 12, each cut to 300 characters). A sampling that finished has `counts` and `points`."""

    headline: str
    lines: list[str] = Field(default_factory=list)
    exit_code: int | None = None
    counts: PointSamplingCounts | None = None
    points: list[SampledPoint] = Field(default_factory=list)
    seconds: float | None = None


class StoredRequest(BaseModel):
    """The request as stored: dates as ISO text (BSON has no date without a time)."""

    variable: str
    start_date: str
    end_date: str
    snap_km: float
    points: list[PointInput]


class PointSamplingRecord(BaseModel):
    """A document of the `point_samplings` collection (`_id` is the sampling's id, `YYYYMMDD-<8 hex>`:
    also the name of its folder under the run's `tools/point_sampling/` and of its SLURM job
    `psamp-<id>`). `sim_id` is the run's; `folder` is the sampling's folder in the run's work directory
    (the toolkit's `SIM_DIR/tools/point_sampling/<id>`); `remote_job_dir`, `stdout_path` and `stderr_path`
    are slurmly's, once sbatch answered. A record is one attempt: `attempts` is 1 and only the sweep's
    conditional writes (`state` `sampling`, the same `attempts`) end it."""

    id: str = Field(alias="_id")
    job_id: str
    user_id: str
    sim_id: str
    state: PointSamplingState
    attempts: int = 1
    request: StoredRequest
    slurm_job_id: str | None = None
    remote_job_dir: str | None = None
    stdout_path: str | None = None
    stderr_path: str | None = None
    folder: str
    cores: int
    walltime: str
    cancel_requested: bool = False
    created_at: datetime
    submitted_at: datetime | None = None
    finished_at: datetime | None = None
    result: PointSamplingSummary | None = None
    submitted_by: str

    model_config = ConfigDict(populate_by_name=True)


class PointSamplingResponse(BaseModel):
    """One sampling as the routes return it."""

    id: str
    job_id: str
    state: PointSamplingState
    variable: str
    start_date: str
    end_date: str
    snap_km: float
    #: Every point of the request, as asked (the summary's `points` say where each snapped).
    points: list[PointInput]
    slurm_job_id: str | None = None
    cancel_requested: bool = False
    cores: int
    walltime: str
    created_at: datetime
    submitted_at: datetime | None = None
    finished_at: datetime | None = None
    result: PointSamplingSummary | None = None


class PointSamplingSupport(BaseModel):
    """Whether the run's WBM code version can be point-sampled (`reason` says why not, in plain words)."""

    ok: bool
    reason: str | None = None


class PointSamplingListResponse(BaseModel):
    """A run's samplings, newest first, and whether the run can be sampled at all."""

    items: list[PointSamplingResponse]
    total: int
    supported: PointSamplingSupport


class PointSamplingResult(BaseModel):
    """`GET /jobs/{job_id}/point-sampling/{id}/result`: `series.csv` for the chart. `dates` are the
    `date` column as the toolkit wrote it; `series[id][i]` is that point's value on `dates[i]`, null
    where networkTools wrote nothing. Only points with a column are in `series` (an `outside` point has
    none); `points` is every point, with its status."""

    id: str
    variable: str
    start_date: str
    end_date: str
    dates: list[str]
    series: dict[str, list[float | None]]
    points: list[SampledPoint]
