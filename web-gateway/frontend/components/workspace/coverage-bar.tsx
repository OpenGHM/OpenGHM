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
 * the filled track, the period an outlined span on the same axis, in the warning colour when it
 * leaves the coverage. The words ("Ends 2015-12-31, before your run ends") are `CoverageNote`; the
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
    <div aria-hidden="true" data-testid="coverage-bar" className={cn("flex items-center gap-2", className)}>
    <span className="w-8 shrink-0 text-right font-mono text-[10.5px] text-muted-foreground tabular-nums">{layout.axis.from}</span>
    <div className="relative h-3 min-w-0 flex-1">
      <div className="absolute inset-x-0 top-[5px] h-0.5 rounded-full bg-border" />
      <div
        data-testid="coverage-span"
        className="absolute inset-y-[3px] rounded-full bg-primary/30"
        style={{ left: pct(layout.coverage.from), width: pct(layout.coverage.to - layout.coverage.from) }}
      />
      {layout.period && (
        <div
          data-testid="coverage-period"
          data-covered={layout.covered}
          className={cn(
            "absolute inset-y-0 min-w-1 rounded-[3px] border-[1.5px]",
            layout.covered ? "border-primary bg-primary/70" : "border-warning bg-warning/40"
          )}
          style={{ left: pct(layout.period.from), width: pct(layout.period.to - layout.period.from) }}
        />
      )}
    </div>
    <span className="w-8 shrink-0 font-mono text-[10.5px] text-muted-foreground tabular-nums">{layout.axis.to}</span>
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
  return <p className={cn("text-xs font-medium text-warning", className)}>{message}</p>;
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
