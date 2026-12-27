import { checkAggregationWindowFor } from "@/lib/jobs/aggregation-window";
import {
  checkRunStart,
  checkRunStartFor,
  isRealDate,
  nearestValidStart,
  type RunStartAlignment,
  type RunStartProblem,
} from "@/lib/jobs/run-start";
import type { Dataset } from "@/lib/repository/types";

/**
 * The server refused this start. Its message ends with "Start on X instead." (app/services/run_start.py); the field
 * offers that as a button, so the sentence is dropped from the text rather than printed twice.
 */
export function serverStartProblem(refusal: { message: string; suggestion: string | null }): RunStartProblem {
  const tail = refusal.suggestion ? ` Start on ${refusal.suggestion} instead.` : null;
  const message = tail && refusal.message.endsWith(tail) ? refusal.message.slice(0, -tail.length) : refusal.message;
  return { message, short: message, suggestion: refusal.suggestion };
}

export interface PeriodMessages {
  /** What is wrong with the start, in one line; null for nothing. */
  start: string | null;
  /** What is wrong with the end. */
  end: string | null;
  /** The start the rule would allow, when it names one. */
  suggestion: string | null;
}

/**
 * What the run period's dates say about themselves: the snapshot's rule for a start, its aggregation window, the
 * server's refusal and message, and the checks of the draft as it stands, in that order of nearness. The same for
 * the row, which shows the saved dates, and for the drawer, which shows the dates being typed (`settled` is false
 * for dates the server and the checks have not seen, so only what the client can tell is said).
 */
export function periodMessages({
  dataset,
  start,
  end,
  startRefusal,
  serverErrors,
  checks,
  settled = true,
  coverage = null,
  coverageOf = "the snapshot",
  alignment = null,
}: {
  dataset: Dataset | null;
  start: string;
  end: string;
  startRefusal: { message: string; suggestion: string | null } | null;
  serverErrors: { start?: string; end?: string };
  checks?: { start: string | null; end: string | null };
  settled?: boolean;
  /** The period the climate data covers, when it is known: a date outside it is said at once, as the checks would. */
  coverage?: { start: string; end: string } | null;
  coverageOf?: "the climate data" | "the snapshot";
  /** The rule for a start of a draft with no snapshot to read it from (`codeStartAlignment`). */
  alignment?: RunStartAlignment;
}): PeriodMessages {
  const outside = (date: string, before: boolean): string | null => {
    // only the climate data is a period a run must lie in; a snapshot's own period is where it ran, and a draft may leave it
    if (!coverage || coverageOf !== "the climate data" || !isRealDate(date)) return null;
    if (before && date < coverage.start) return `This is before the climate data begins, on ${coverage.start}.`;
    if (!before && date > coverage.end) return `This is after the climate data ends, on ${coverage.end}.`;
    return null;
  };
  const ruled = dataset ? null : checkRunStart(alignment, start);
  const startProblem =
    checkRunStartFor(dataset, start) ??
    (ruled && { ...ruled, suggestion: nearestValidStart(alignment, start, coverage?.start, coverage?.end) }) ?? (settled && startRefusal ? serverStartProblem(startRefusal) : null);
  const aggregation = checkAggregationWindowFor(dataset, start, end);
  const startText = !isRealDate(start)
    ? "Pick a start date."
    : (outside(start, true) ??
      startProblem?.short ??
      aggregation.startShort ??
      (settled ? (serverErrors.start ?? checks?.start ?? null) : null));
  const endText = !isRealDate(end)
    ? "Pick an end date."
    : isRealDate(start) && start > end
      ? "The end date is before the start date."
      : (outside(end, false) ??
        aggregation.endShort ?? (settled ? (serverErrors.end ?? checks?.end ?? null) : null));
  return {
    start: startText,
    end: endText,
    suggestion: isRealDate(start) ? (startProblem?.suggestion ?? null) : null,
  };
}

const DAY = 86_400_000;

/** How long the period is, in the words of a row: "2 years" for whole years, else months or days. Null for dates that
 *  are not a period. */
export function describeSpan(start: string, end: string): string | null {
  if (!isRealDate(start) || !isRealDate(end) || start > end) return null;
  const from = new Date(`${start}T00:00:00Z`);
  const to = new Date(`${end}T00:00:00Z`);
  const days = Math.round((to.getTime() - from.getTime()) / DAY) + 1;
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  const wholeMonths =
    from.getUTCDate() === 1 && new Date(to.getTime() + DAY).getUTCDate() === 1
      ? (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth() + 1
      : null;
  if (wholeMonths !== null) {
    return wholeMonths % 12 === 0 ? plural(wholeMonths / 12, "year") : plural(wholeMonths, "month");
  }
  return plural(days, "day");
}
