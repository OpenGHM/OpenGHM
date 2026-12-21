"use client";

import type { ReactNode } from "react";
import {
  describeEstimateWithCache,
  ESTIMATE_RANGE_NOTE,
  describeDuration,
  describeHours,
  describeSlurmTime,
  estimateBasisLabel,
  spoolForDisplay,
  effectiveCompute,
  estimatedRunLabel,
  estimatedRunSeconds,
  postProcessingShare,
  runOverLimitFor,
  runsClimatology,
  SHORTEN_HINT,
  type Recommended,
} from "@/lib/jobs/compute";
import { storageLine } from "@/lib/jobs/storage";
import { MAX_RUN_SECONDS, MAX_WALLTIME_SECONDS } from "@/lib/jobs/types";
import { cn } from "@/lib/utils";
import type { DraftContext, DraftLocal } from "@/lib/workspace/draft-state";
import type { DraftChecksState } from "@/lib/workspace/use-draft-checks";
import type { SpoolCheckState } from "@/lib/workspace/use-spool-check";

/** One line of a summary: what it is, its value, and (the Changes tab) the way back to edit it. */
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
          mono && "font-mono text-[14px]"
        )}
      >
        {children}
      </dd>
      <dd className="col-start-2 row-start-1 sm:col-start-3">{edit}</dd>
    </div>
  );
}

const upper = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** One figure of the Compute section: what it is, its value, and a small line saying where it comes from. */
function Tile({ label, tone, lines, children }: { label: string; tone?: "success"; lines: readonly string[]; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 px-5 py-4">
      <p className="text-[13px] font-semibold tracking-[0.04em] text-muted-foreground uppercase">{label}</p>
      <p className={cn("text-[20px] leading-snug font-bold tracking-[-0.02em] tabular-nums break-words", tone === "success" ? "text-success" : "text-foreground")}>
        {children}
      </p>
      {lines.map((line) => (
        <p key={line} className="text-[13.5px] leading-[1.45] text-muted-foreground">
          {line}
        </p>
      ))}
    </div>
  );
}

/** Why the estimated time is not known, in a line. A draft from a WBM code version has no measured run: it is sized from the river network's cells and the days (`estimate_from_cells`), so it waits for the network and the run period. A snapshot draft waits for the snapshot's measurement. */
function notKnownReason(fromCode: boolean): string {
  return fromCode
    ? "Estimated once the river network and the run period are chosen."
    : "This snapshot has no recommended run time on record.";
}

/**
 * The figures the cores lead to, as tiles (the Compute section): the estimated run time, what SLURM is asked for
 * and whether the spool cache holds the inputs. The estimate is the snapshot's measured run when the checks have
 * one (ADR 0048), refined by what the spool cache holds (ADR 0049), else the snapshot's recommendation. The cache
 * tile is there only when the cache was asked about (it is judged against a measured estimate).
 */
/** The whole run's limit across its jobs, in words ("2 weeks"). */
const RUN_LIMIT_WORDS = `${MAX_RUN_SECONDS / (7 * 24 * 3600)} weeks`;

/** Said under the time limit when the cache could shorten it. */
export const CACHED_LIMIT_NOTE = "If the inputs are cached when you submit, the limit is lower: the shorter estimate plus 80%.";

export function RunComputeTiles({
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
  const measured = checks.status === "ready" ? checks.compute : null;
  const cached = measured ? describeEstimateWithCache(measured, spoolForDisplay(spool)) : { time: "", notes: [] as string[] };
  const rangeNotes = cached.notes.filter((n) => n.startsWith("Note:"));
  const cacheNotes = cached.notes.filter((n) => !n.startsWith("Note:") && n !== "Checking the cache…");
  const unanswered = measured != null && spoolForDisplay(spool) === "unavailable";
  const cache = measured ? spoolForDisplay(spool) : null;

  const timeLines = measured
    ? [
        upper(estimateBasisLabel(measured)),
        ...(measured.basis === "cells" ? ["Estimated, not measured: nobody has run this combination. Its first run is its measurement."] : []),
        ...(measured.memory_notes ?? []),
        ...rangeNotes,
      ]
    : estimate !== null
      ? [upper(estimatedRunLabel(postProcessingShare(recommended, postProcessing) > 0))]
      : [notKnownReason(ctx.code !== null && ctx.code !== undefined)];
  const asked = measured ? describeDuration(measured.walltime_seconds) : compute.walltime ? describeSlurmTime(compute.walltime) : null;
  const capped = measured ? measured.capped : compute.walltimeCapped;
  // A run longer than one job's limit goes on in next jobs (ADR 0037), up to `MAX_RUN_SECONDS` in all: the tile's
  // figure is one job's, so the lines say the whole run's limit. ADR 0037 says the limit as a time, never as a number
  // of jobs, so the lines say neither how many jobs it takes.
  // Submit asks the toolkit again whether the days are cached and, if so, asks for the shorter *again* time plus 80%
  // (ADR 0049 section 4), so the figure here is the upper one: a cache hit at submit lowers it.
  const mayBeLowerIfCached =
    measured != null && measured.estimated_seconds_again != null && measured.estimated_seconds_again < measured.estimated_seconds;
  // A code basis (`cells`) asks for 15 minutes more (`CELLS_FETCH_ALLOWANCE_SECONDS`): its job fetches the code tree and
  // the inputs on a cold cache before WBM starts, and that is no part of the estimate.
  // A measured or cells estimate asks for 1.8 times it (`TIME_HEADROOM`, ADR 0048); a snapshot with no measurement keeps
  // its recommendation plus 50% (`withHeadroom`).
  const margin = !measured
    ? "the estimate plus 50%"
    : measured.basis === "cells"
      ? "the estimate plus 80% and 15 minutes to fetch the code and the inputs"
      : "the estimate plus 80%";
  const overLimit = runOverLimitFor(recommended, postProcessing, measured) !== null;
  const askedLines = [
    ...(capped
      ? [
          `Capped at ${describeHours(MAX_WALLTIME_SECONDS)} a job: ${margin} is longer.`,
          overLimit
            ? `The run is over the ${RUN_LIMIT_WORDS} limit. ${SHORTEN_HINT}`
            : `The run goes on in next jobs, up to ${RUN_LIMIT_WORDS} in all.`,
        ]
      : [
          `How long SLURM lets the job run: ${margin}, set by the gateway.`,
          `At most ${describeHours(MAX_WALLTIME_SECONDS)} a job and ${RUN_LIMIT_WORDS} in all: a longer run goes on in a next job.`,
        ]),
    ...(mayBeLowerIfCached && !unanswered ? [CACHED_LIMIT_NOTE] : []),
  ];
  const cacheValue =
    cache === "pending"
      ? "Checking…"
      : cache === "unavailable"
        ? "Not checked"
      : cache && cache.state === "cached"
        ? "Cached"
        : cache && cache.state === "partial"
          ? "Partly cached"
          : cache && cache.state === "none"
            ? "Not cached"
            : null;

  const storage = checks.status === "ready" ? (checks.storage ?? null) : null;
  const storageText = storageLine(storage);

  return (
    <>
    <div className="grid divide-y divide-border border-t border-border md:grid-cols-[repeat(auto-fit,minmax(0,1fr))] md:divide-x md:divide-y-0">
      <Tile label="Estimated time" lines={timeLines}>
        {measured ? <span title={ESTIMATE_RANGE_NOTE}>{cached.time}</span> : estimate !== null ? describeDuration(estimate) : "Not known"}
      </Tile>
      {asked !== null && (
        <Tile label="Time limit" lines={askedLines}>
          {asked}
        </Tile>
      )}
      {cacheValue !== null && (
        <Tile label="Input cache" tone={cache !== "pending" && cache !== "unavailable" && cache?.state === "cached" ? "success" : undefined} lines={cacheNotes}>
          {cacheValue}
        </Tile>
      )}
    </div>
    {storageText && (
      <p
        className={cn(
          "border-t border-border px-5 py-3 text-[13px] leading-[1.45]",
          storage?.exceeds && !storage.exempt ? "text-warning" : "text-muted-foreground"
        )}
      >
        {storageText}
      </p>
    )}
    </>
  );
}
