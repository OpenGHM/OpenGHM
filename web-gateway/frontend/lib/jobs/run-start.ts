/**
 * Where a simulation of a snapshot may start, for the Start date field.
 *
 * WBM writes a simulation's first step into band 1 of an output file, so a simulation can
 * only start on the first day of a file. How much one file holds is the model's
 * `File_Size`: with `year` a simulation starts on January 1, with `month` on the first
 * of a month. The backend reads that from the snapshot's init once and sends it
 * as `Dataset.runStartAlignment` (`DatasetDetailResponse` in
 * app/models/repository.py); `check_run_start` in app/services/run_start.py
 * applies the same rule on save and submit. This file mirrors it so the field
 * can say so while the person types.
 */
import type { Dataset } from "@/lib/repository/types";

/** `year` or `month`: a rule. `none`: the init was read and sets no rule.
 *  `null`: it could not be read, so nothing is known and nothing is blocked. */
export type RunStartAlignment = "year" | "month" | "none" | null;

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

const RULE_TEXT = {
  year: "This model snapshot's model writes one file per year, so a simulation must start on January 1.",
  month: "This model snapshot's model writes one file per month, so a simulation must start on the first day of a month.",
} as const;

/** The rule in a few words, for under the Start field. */
const RULE_SHORT = {
  year: "Start on January 1.",
  month: "Start on the first day of a month.",
} as const;

/** What the rule says a start must be, as one phrase for a line of constraints:
 *  "start on January 1". Null when there is no rule to state. */
export function runStartRulePhrase(alignment: RunStartAlignment): string | null {
  return alignment === "year"
    ? "start on January 1"
    : alignment === "month"
      ? "start on the 1st of a month"
      : null;
}

const iso = (y: number, m: number, d: number) =>
  `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

const dayNumber = (value: string) => {
  const [y, m, d] = value.split("-").map(Number);
  // `Date.UTC` reads a year 0 to 99 as 1900 to 1999.
  const date = new Date(0);
  date.setUTCFullYear(y, m - 1, d);
  return date.getTime() / 86_400_000;
};

/** A full ISO date that exists: 2000-02-30 does not. */
export function isRealDate(value: string): boolean {
  const m = ISO.exec(value);
  if (!m) return false;
  const date = new Date(dayNumber(value) * 86_400_000);
  return iso(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()) === value;
}

/** The allowed start closest to `start` (the earlier on a tie), kept inside
 *  `lo`..`hi` when given; null if `start` is not a real date or nothing allowed
 *  is in range. */
export function nearestValidStart(
  alignment: RunStartAlignment,
  start: string,
  lo?: string,
  hi?: string
): string | null {
  if ((alignment !== "year" && alignment !== "month") || !isRealDate(start)) return null;
  const y = Number(start.slice(0, 4));
  const mo = Number(start.slice(5, 7));
  const candidates =
    alignment === "year"
      ? [iso(y, 1, 1), iso(y + 1, 1, 1)]
      : [iso(y, mo, 1), mo === 12 ? iso(y + 1, 1, 1) : iso(y, mo + 1, 1)];
  const inRange = candidates.filter((c) => (!lo || c >= lo) && (!hi || c <= hi));
  if (inRange.length === 0) return null;
  const from = dayNumber(start);
  return inRange.reduce((best, c) =>
    Math.abs(dayNumber(c) - from) < Math.abs(dayNumber(best) - from) ? c : best
  );
}

export interface RunStartProblem {
  /** The rule, in full: for a list of problems. */
  message: string;
  /** The same, short enough to sit under the Start field. */
  short: string;
  /** The nearest start the rule allows, or null. */
  suggestion: string | null;
}

/**
 * Null when `start` may start a simulation, or when nothing is known to forbid it.
 * The snapshot's own start is the published simulation's and is allowed: the toolkit
 * checks a start override only. A value that is not a full date is not this
 * check's to refuse (the date field and the backend's date check do that).
 */
export function checkRunStart(
  alignment: RunStartAlignment,
  start: string,
  snapshotStart?: string,
  snapshotEnd?: string
): RunStartProblem | null {
  if ((alignment !== "year" && alignment !== "month") || start === snapshotStart) return null;
  if (!isRealDate(start)) return null;
  const month = Number(start.slice(5, 7));
  const day = Number(start.slice(8, 10));
  if (day === 1 && (alignment === "month" || month === 1)) return null;
  return {
    message: RULE_TEXT[alignment],
    short: RULE_SHORT[alignment],
    suggestion: nearestValidStart(alignment, start, snapshotStart, snapshotEnd),
  };
}

/** `checkRunStart` against a snapshot, with its coverage as the range. */
export function checkRunStartFor(snapshot: Dataset | null, start: string): RunStartProblem | null {
  if (!snapshot) return null;
  const { start: lo, end: hi } = snapshot.simulation.temporalCoverage;
  return checkRunStart(snapshot.runStartAlignment ?? null, start, lo, hi);
}
