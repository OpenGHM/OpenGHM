import { checkAggregationWindowFor } from "@/lib/jobs/aggregation-window";
import { checkRunStartFor, isRealDate, type RunStartProblem } from "@/lib/jobs/run-start";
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
}: {
  dataset: Dataset | null;
  start: string;
  end: string;
  startRefusal: { message: string; suggestion: string | null } | null;
  serverErrors: { start?: string; end?: string };
  checks?: { start: string | null; end: string | null };
  settled?: boolean;
}): PeriodMessages {
  const startProblem =
    checkRunStartFor(dataset, start) ?? (settled && startRefusal ? serverStartProblem(startRefusal) : null);
  const aggregation = checkAggregationWindowFor(dataset, start, end);
  const startText = !isRealDate(start)
    ? "Choose a start date that exists."
    : (startProblem?.short ??
      aggregation.startShort ??
      (settled ? (serverErrors.start ?? checks?.start ?? null) : null));
  const endText = !isRealDate(end)
    ? "Choose an end date that exists."
    : isRealDate(start) && start > end
      ? "The end date is before the start date."
      : (aggregation.endShort ?? (settled ? (serverErrors.end ?? checks?.end ?? null) : null));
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
