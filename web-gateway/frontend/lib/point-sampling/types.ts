/**
 * A finished run's point-sampling jobs (ADR 0060), as the backend's routes under
 * `/jobs/{job_id}/point-sampling` answer. Mirrors web-gateway/backend/app/models/point_sampling.py
 * (rule 4: that module is the source; this one follows it).
 */

/** `sampling` is the only active state. */
export type PointSamplingState = "sampling" | "done" | "failed" | "cancelled";

/** `ok` has a series, `outside` is not inside the river network (no series), `no_data` had nothing to write. */
export type PointStatus = "ok" | "outside" | "no_data";

export interface PointInput {
  id: string;
  lon: number;
  lat: number;
}

export interface SampledPoint {
  id: string;
  lon: number | null;
  lat: number | null;
  status: PointStatus;
  snap_lon: number | null;
  snap_lat: number | null;
  snap_km: number | null;
}

export interface PointSamplingSummary {
  headline: string;
  lines: string[];
  exit_code: number | null;
  counts: { asked: number; ok: number; outside: number } | null;
  points: SampledPoint[];
  seconds: number | null;
}

export interface PointSampling {
  id: string;
  job_id: string;
  state: PointSamplingState;
  /** The variable and resolution, `runoff_d`. */
  variable: string;
  start_date: string;
  end_date: string;
  snap_km: number;
  points: PointInput[];
  slurm_job_id: string | null;
  cancel_requested: boolean;
  cores: number;
  walltime: string;
  created_at: string;
  submitted_at: string | null;
  finished_at: string | null;
  result: PointSamplingSummary | null;
}

/** Whether the run's WBM code can be point-sampled; `reason` says why not, in words for the person. */
export interface PointSamplingSupport {
  ok: boolean;
  reason: string | null;
}

export interface PointSamplingList {
  items: PointSampling[];
  total: number;
  supported: PointSamplingSupport;
}

export interface PointSamplingRequest {
  variable: string;
  start_date: string;
  end_date: string;
  snap_km: number;
  points: PointInput[];
}

/** `GET .../{id}/result`: `series[id][i]` is the point's value on `dates[i]`; an `outside` point has no column. */
export interface PointSamplingResult {
  id: string;
  variable: string;
  start_date: string;
  end_date: string;
  dates: string[];
  series: Record<string, (number | null)[]>;
  points: SampledPoint[];
}

export type PointSamplingFile = "series.csv" | "points.csv" | "result.json";

/** Limits the backend enforces (`settings.POINT_SAMPLING_MAX_POINTS`, 200 in ADR 0060). */
export const MAX_POINTS = 200;
export const MAX_SNAP_KM = 100;
/** Samplings drawn at once in the chart. */
export const MAX_CHART_POINTS = 10;
export const DEFAULT_CHART_POINTS = 5;
export const POINT_ID_PATTERN = /^[A-Za-z0-9._-]{1,40}$/;
export const VARIABLE_PATTERN = /^[A-Za-z][A-Za-z0-9_]*_(d|m|y)$/;
