"use client";

import { useState, type ReactNode } from "react";
import {
  describeCoresBelowRecommendedShort,
  describeEstimateMemory,
  describeEstimateWalltime,
  describeEstimateWithCache,
  describeDuration,
  estimateBasisLabel,
  spoolForDisplay,
  ESTIMATE_RANGE_NOTE,
  effectiveCompute,
  estimatedRunLabel,
  estimatedRunSeconds,
  postProcessingShare,
  runsClimatology,
  type Recommended,
} from "@/lib/jobs/compute";
import { cn } from "@/lib/utils";
import type { DraftContext, DraftLocal } from "@/lib/workspace/draft-state";
import type { DraftChecksState } from "@/lib/workspace/use-draft-checks";
import type { SpoolCheckState } from "@/lib/workspace/use-spool-check";

/** How many output variables the summary names before "show all". */
const PREVIEW_VARIABLES = 4;

/** One line of a summary: what it is, its value, and (Review) the way back to edit it. */
export function SummaryRow({
  label,
  edit,
  mono = false,
  children,
}: {
  label: string;
  edit?: ReactNode;
  /** A value that is a date or a number: set in mono. */
  mono?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[1fr_auto] items-start gap-x-4 gap-y-0.5 py-3 sm:grid-cols-[9rem_1fr_auto] sm:gap-x-6">
      <dt className="text-sm text-muted-foreground sm:pt-0.5">{label}</dt>
      <dd
        className={cn(
          "order-last col-span-2 min-w-0 break-words text-sm text-foreground sm:order-none sm:col-span-1",
          mono && "font-mono text-[13px]"
        )}
      >
        {children}
      </dd>
      <dd className="col-start-2 row-start-1 sm:col-start-3">{edit}</dd>
    </div>
  );
}

/** The output variables as a count, the first few by name, and the rest behind
 *  "show all". */
export function VariablesValue({ names }: { names: readonly string[] }) {
  const [all, setAll] = useState(false);
  if (names.length === 0) return <span className="text-warning">None chosen</span>;
  const rest = names.length - PREVIEW_VARIABLES;
  const long = rest > 0;
  return (
    <>
      <span className="font-medium">{names.length} selected</span>
      <span className="text-muted-foreground">
        {" · "}
        {(all || !long ? names : names.slice(0, PREVIEW_VARIABLES)).join(", ")}
        {long && !all && ` and ${rest} more`}
      </span>
      {long && (
        <>
          {" "}
          <button
            type="button"
            aria-expanded={all}
            onClick={() => setAll((v) => !v)}
            className="inline-flex min-h-8 items-center rounded text-sm font-medium text-primary outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {all ? "show fewer" : "show all"}
          </button>
        </>
      )}
    </>
  );
}

/**
 * The two rows that say what the SLURM job asks for and how long it should take: the cores and the
 * estimated run time. The estimate is the snapshot's measured run when the checks have one
 * (ADR 0048), refined by what the spool cache holds (ADR 0049), else the snapshot's recommendation.
 * Used by Review and by Reproduce, so both say the same.
 */
export function RunComputeRows({
  local,
  ctx,
  recommended,
  checks,
  spool,
}: {
  local: DraftLocal;
  ctx: DraftContext;
  recommended: Recommended | null;
  checks: DraftChecksState;
  spool?: SpoolCheckState;
}) {
  const { parameters, slurm } = local;
  const postProcessing = runsClimatology(parameters.post_processing, ctx.dataset?.postProcessing);
  const compute = effectiveCompute(slurm, recommended, postProcessing);
  const estimate = estimatedRunSeconds(recommended, postProcessing);
  // The estimate from the snapshot's measured run, when the checks have one: it replaces the
  // recommendation's lines, and the cores it asks for are never below the draft's.
  const measured = checks.status === "ready" ? checks.compute : null;
  const cached = measured ? describeEstimateWithCache(measured, spoolForDisplay(spool)) : { time: "", notes: [] as string[] };
  const coresWarning = measured ? null : describeCoresBelowRecommendedShort(slurm, recommended);

  return (
    <>
      <SummaryRow mono label="Cores">
        {measured ? measured.cores : (compute.cores ?? "Not known")}
        {measured && <span className="text-muted-foreground"> · {describeEstimateMemory(measured)}</span>}
        {!measured && compute.coresSource === "snapshot" && compute.cores !== null && (
          <span className="text-muted-foreground"> · recommended</span>
        )}
        {coresWarning && <span className="block text-xs text-warning">{coresWarning}</span>}
      </SummaryRow>
      <SummaryRow mono label="Estimated run time">
        {measured ? (
          <span title={ESTIMATE_RANGE_NOTE}>{cached.time}</span>
        ) : estimate !== null ? (
          describeDuration(estimate)
        ) : (
          "Not known"
        )}
        {measured ? (
          <>
            <span className="text-muted-foreground"> · {estimateBasisLabel(measured)}</span>
            <span className="block text-xs text-muted-foreground">{describeEstimateWalltime(measured)}</span>
            {measured.basis === "cells" && (
              <span className="block text-xs text-muted-foreground">
                Estimated, not measured: nobody has run this combination. Its first run is its measurement.
              </span>
            )}
            {cached.notes.map((note) => (
              <span key={note} className="block text-xs text-muted-foreground">
                {note}
              </span>
            ))}
          </>
        ) : (
          estimate !== null && (
            <span className="text-muted-foreground">
              {" "}
              · {estimatedRunLabel(postProcessingShare(recommended, postProcessing) > 0)}
            </span>
          )
        )}
      </SummaryRow>
    </>
  );
}
