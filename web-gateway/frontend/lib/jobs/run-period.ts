/**
 * The one thing the run period's drawer says by itself: that the snapshot's date rules could not be read. A date that
 * breaks a rule (`run-start.ts`, `aggregation-window.ts`) is told on its own field.
 */
import { checkAggregationWindowFor } from "@/lib/jobs/aggregation-window";
import { checkRunStartFor, isRealDate } from "@/lib/jobs/run-start";
import type { Dataset } from "@/lib/repository/types";

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * What the line says when the snapshot's init could not be read (`runStartAlignment`
 * is null: the backend's read of the init over Anvil S3 failed, or timed out
 * after 5 s, and it does not try again for 60 s; `aggregationStartYear` is
 * null with it). With no rule known the gateway checks neither date and blocks
 * nothing; `openghm sim run` still refuses a start that is not the first day of
 * a file, and WBM an end that leaves out the aggregation year, once the job
 * runs, after its wait in the queue.
 */
export const RUN_DATES_UNCHECKED =
  "couldn't read the model's date rules just now, so start and end aren't checked yet — reload to try again, or the model checks them when the run starts";

/**
 * What the drawer says under the dates, and only when something is off: that the model's date rules could not be read
 * (`RUN_DATES_UNCHECKED`, capitalised). The rules themselves are not restated: the start and end fields offer only
 * what the snapshot allows (year selects), or say what is wrong with a date once it is typed, and the bar shows the
 * coverage. Null when nothing is wrong, and when there is no snapshot to say anything about.
 */
export function describeRunPeriodLimits(snapshot: Dataset | null): string | null {
  if (!snapshot) return null;
  return snapshot.runStartAlignment === null || snapshot.runStartAlignment === undefined
    ? capitalize(RUN_DATES_UNCHECKED)
    : null;
}

export interface YearOption {
  /** The date the option writes: January 1 (the start) or December 31 (the end) of the year, or the snapshot's own edge. */
  value: string;
  year: number;
}

const yearOf = (iso: string) => Number(iso.slice(0, 4));
const pad = (year: number) => String(year).padStart(4, "0");

/**
 * The years a run may start in, when the snapshot's runs start on January 1 (`runStartAlignment` "year"): one per year of the
 * coverage, each as the date it writes (January 1, or the snapshot's own start for a first year that is cut short), left out
 * when the multi-year aggregation of the model would break it. Empty for a coverage that is not two real dates.
 */
export function startYearOptions(
  dataset: Dataset | null,
  coverage: { start: string; end: string } | null,
  end: string
): YearOption[] {
  if (!coverage || !isRealDate(coverage.start) || !isRealDate(coverage.end)) return [];
  const options: YearOption[] = [];
  for (let year = yearOf(coverage.start); year <= yearOf(coverage.end); year++) {
    const value = `${pad(year)}-01-01` < coverage.start ? coverage.start : `${pad(year)}-01-01`;
    if (value > coverage.end || checkRunStartFor(dataset, value) !== null) continue;
    if (checkAggregationWindowFor(dataset, value, end).start !== null) continue;
    options.push({ value, year });
  }
  return options;
}

/**
 * The years a run may end in, as the December 31 each writes (the snapshot's own end for a last year that is cut short),
 * left out when the aggregation window would break it with this `start`.
 */
export function endYearOptions(
  dataset: Dataset | null,
  coverage: { start: string; end: string } | null,
  start: string
): YearOption[] {
  if (!coverage || !isRealDate(coverage.start) || !isRealDate(coverage.end)) return [];
  const options: YearOption[] = [];
  for (let year = yearOf(coverage.start); year <= yearOf(coverage.end); year++) {
    const value = `${pad(year)}-12-31` > coverage.end ? coverage.end : `${pad(year)}-12-31`;
    if (value < coverage.start || checkAggregationWindowFor(dataset, start, value).end !== null) continue;
    options.push({ value, year });
  }
  return options;
}
