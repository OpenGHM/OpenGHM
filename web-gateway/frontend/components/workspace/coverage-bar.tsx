import { cn } from "@/lib/utils";
import {
  coverageBarLayout,
  coverageState,
  type Period,
} from "@/lib/workspace/data-view";
import type { DatasetCandidate } from "@/lib/workspace/model-parameters";

const pct = (fraction: number) => `${(fraction * 100).toFixed(2)}%`;

/**
 * A dataset's temporal coverage as a slim bar, with the draft's run period over it: the coverage is
 * the light fill, the run the solid span on the same axis (in the warning colour when it leaves the
 * coverage), the first and last year at the ends and a two-item key beside it, so the bar reads the
 * same wherever it is drawn (a row, a picker card). The words ("Ends 2015-12-31, before your run ends") are `CoverageNote`; the
 * bar is only the picture of them, so it is hidden from assistive technology. Nothing is drawn for a
 * dataset without dates.
 */
export function CoverageBar({
  coverage,
  period,
  axis,
  className,
}: {
  coverage: DatasetCandidate["temporal_coverage"];
  period: Period | null | undefined;
  /** A span shared with other bars, so they line up (the picker). */
  axis?: Period | null;
  className?: string;
}) {
  const layout = coverageBarLayout(coverage, period, axis);
  if (!layout) return null;
  return (
    <div
      aria-hidden="true"
      className={cn("mt-2 flex max-w-full flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[12px] text-muted-foreground", className)}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span>{layout.axis.from}</span>
        <span data-testid="coverage-bar" className="relative h-1.5 w-[180px] max-w-full shrink rounded-full bg-muted">
          <span
            data-testid="coverage-span"
            className="absolute inset-y-0 rounded-full bg-primary/35"
            style={{ left: pct(layout.coverage.from), width: pct(layout.coverage.to - layout.coverage.from) }}
          />
          {layout.period && (
            <span
              data-testid="coverage-period"
              data-covered={layout.covered}
              className={cn(
                "absolute -inset-y-[3px] min-w-1 rounded-[4px]",
                layout.covered ? "bg-primary" : "bg-warning"
              )}
              style={{ left: pct(layout.period.from), width: pct(layout.period.to - layout.period.from) }}
            />
          )}
        </span>
        <span>{layout.axis.to}</span>
      </span>
      <span className="flex items-center gap-3 font-sans">
        <span className="flex items-center gap-1">
          <span className="h-1.5 w-3 rounded-full bg-primary/35" />
          Data
        </span>
        {layout.period && (
          <span className="flex items-center gap-1">
            <span className={cn("h-2.5 w-3 rounded-[3px]", layout.covered ? "bg-primary" : "bg-warning")} />
            Your run
          </span>
        )}
      </span>
    </div>
  );
}

/** The line that says a dataset does not cover the run period; nothing when it does, or when that
 *  cannot be told. */
export function CoverageNote({
  coverage,
  period,
  className,
}: {
  coverage: DatasetCandidate["temporal_coverage"];
  period: Period | null | undefined;
  className?: string;
}) {
  const { message } = coverageState(coverage, period);
  if (!message) return null;
  return <p className={cn("text-[13px] font-medium text-warning", className)}>{message}</p>;
}

/** The bar and the note together, as a row of the step or an entry of the picker shows them. */
export function CoverageView({
  coverage,
  period,
  axis,
  className,
}: {
  coverage: DatasetCandidate["temporal_coverage"];
  period: Period | null | undefined;
  axis?: Period | null;
  className?: string;
}) {
  if (!coverageBarLayout(coverage, period, axis)) return null;
  return (
    <div className={cn("space-y-1", className)}>
      <CoverageBar coverage={coverage} period={period} axis={axis} />
      <CoverageNote coverage={coverage} period={period} />
    </div>
  );
}
