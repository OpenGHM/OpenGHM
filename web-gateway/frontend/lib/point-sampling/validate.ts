import { idProblem, latProblem, lonProblem, toNumber } from "@/lib/point-sampling/parse-points";
import {
  MAX_POINTS,
  MAX_SNAP_KM,
  VARIABLE_PATTERN,
  type PointSamplingRequest,
} from "@/lib/point-sampling/types";

/** One row of the points table as typed: text, so a half-typed number is not lost. */
export interface PointRow {
  key: string;
  id: string;
  lon: string;
  lat: string;
}

export interface PointSamplingForm {
  variable: string;
  start: string;
  end: string;
  snapKm: string;
  rows: PointRow[];
}

export interface RowErrors {
  id?: string;
  lon?: string;
  lat?: string;
}

export interface FormErrors {
  variable?: string;
  start?: string;
  end?: string;
  snap?: string;
  /** About the table as a whole (none, too many). */
  points?: string;
  rows: Record<string, RowErrors>;
}

/** The days the run's output of the chosen resolution covers, `YYYY-MM-DD` both. */
export interface PeriodBounds {
  first: string;
  last: string;
}

export const emptyRow = (key: string): PointRow => ({ key, id: "", lon: "", lat: "" });
const blank = (r: PointRow) => r.id.trim() === "" && r.lon.trim() === "" && r.lat.trim() === "";

/** A real calendar date typed as `YYYY-MM-DD`. */
export function isIsoDate(text: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === text;
}

/** The inventory names a step by its first day (`2001-01`, `2001`, `2001-03-01`); the period it covers ends with the month or year. */
export function endOfStep(step: string): string {
  const [y, m, d] = step.split("-");
  if (d) return step.slice(0, 10);
  const year = Number(y);
  const month = m ? Number(m) : 12;
  const day = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function startOfStep(step: string): string {
  const [y, m, d] = step.split("-");
  return `${y}-${m ?? "01"}-${d ?? "01"}`;
}

/**
 * The form's problems, and the request when there are none. It mirrors the backend's rules (variable shape,
 * dates in order, snap 0 to 100, 1 to 200 points with unique ids ignoring case and coordinates in range) and
 * adds the one the toolkit checks: the period lies inside the run's output (`bounds`, when it is known).
 * Fully blank rows are ignored.
 */
export function validateForm(
  form: PointSamplingForm,
  bounds: PeriodBounds | null,
  max: number = MAX_POINTS
): { errors: FormErrors; request: PointSamplingRequest | null } {
  const errors: FormErrors = { rows: {} };

  if (form.variable.trim() === "") errors.variable = "Choose a variable.";
  else if (!VARIABLE_PATTERN.test(form.variable.trim()) || form.variable.trim().length > 80) {
    errors.variable = "Use the variable's name and its resolution, such as runoff_d (d, m or y).";
  }

  if (!isIsoDate(form.start)) errors.start = "Enter the first day as a date, such as 2001-01-01.";
  if (!isIsoDate(form.end)) errors.end = "Enter the last day as a date, such as 2001-12-31.";
  if (!errors.start && !errors.end && form.start > form.end) errors.end = "The last day is before the first day.";
  if (bounds) {
    if (!errors.start && form.start < bounds.first) errors.start = `The run's output starts on ${bounds.first}.`;
    if (!errors.end && form.end > bounds.last) errors.end = `The run's output ends on ${bounds.last}.`;
    if (!errors.start && form.start > bounds.last) errors.start = `The run's output ends on ${bounds.last}.`;
    if (!errors.end && form.end < bounds.first) errors.end = `The run's output starts on ${bounds.first}.`;
  }

  const snapText = form.snapKm.trim();
  const snap = snapText === "" ? 0 : toNumber(snapText);
  if (snap === null) errors.snap = "The snap distance must be a number of kilometres.";
  else if (snap < 0 || snap > MAX_SNAP_KM) errors.snap = `The snap distance must be between 0 and ${MAX_SNAP_KM} km.`;

  const rows = form.rows.filter((r) => !blank(r));
  if (rows.length === 0) errors.points = "Add at least one point.";
  else if (rows.length > max) errors.points = `There are ${rows.length} points; the most one sampling takes is ${max}.`;
  const firstOf = new Map<string, string>();
  for (const r of rows) {
    const e: RowErrors = {};
    const id = r.id.trim();
    const idBad = idProblem(id);
    if (idBad) e.id = idBad;
    else {
      const key = id.toLowerCase();
      if (firstOf.has(key)) e.id = `The ID "${id}" is used twice.`;
      else firstOf.set(key, r.key);
    }
    const lonBad = lonProblem(r.lon);
    if (lonBad) e.lon = lonBad;
    const latBad = latProblem(r.lat);
    if (latBad) e.lat = latBad;
    if (e.id || e.lon || e.lat) errors.rows[r.key] = e;
  }

  const ok = !errors.variable && !errors.start && !errors.end && !errors.snap && !errors.points && Object.keys(errors.rows).length === 0;
  if (!ok) return { errors, request: null };
  return {
    errors,
    request: {
      variable: form.variable.trim(),
      start_date: form.start,
      end_date: form.end,
      snap_km: snap ?? 0,
      points: rows.map((r) => ({ id: r.id.trim(), lon: Number(r.lon), lat: Number(r.lat) })),
    },
  };
}

/** How many problems the form has, for the summary above Start. */
export function errorCount(errors: FormErrors): number {
  return (
    [errors.variable, errors.start, errors.end, errors.snap, errors.points].filter(Boolean).length +
    Object.values(errors.rows).reduce((n, r) => n + [r.id, r.lon, r.lat].filter(Boolean).length, 0)
  );
}
