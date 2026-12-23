"use client";

import { useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { TimeStamp } from "@/components/common/time-stamp";
import { clampClass } from "@/components/common/clamped-name";
import { CopyButton } from "@/components/workspace/copy-button";
import { periodBarLayout } from "@/components/workspace/run-period-bar";
import { describeOutput } from "@/components/workspace/output-choice-field";
import { RunModelParameters } from "@/components/workspace/model-parameters/run-model-parameters";
import { ModelInputChanges } from "@/components/workspace/model-input-changes";
import { useLiveJobContext } from "@/components/workspace/live-job-provider";
import {
  automaticWalltimeLabel,
  describeHours,
  effectiveCompute,
  parseSlurmTime,
  type Recommended,
} from "@/lib/jobs/compute";
import { basisOf, basisRef, basisTitleOf } from "@/lib/jobs/basis";
import type { Job } from "@/lib/jobs/types";
import { isTerminalStatus } from "@/lib/jobs/types";
import { filesGone } from "@/lib/jobs/storage";
import { runPeriodLabel } from "@/lib/jobs/run-period-label";
import { waitingSince } from "@/lib/workspace/job-runs";
import { secondsBetween, shortDuration } from "@/lib/workspace/timeline";
import { allOutputNames, chosenMonthly } from "@/lib/workspace/monthly-outputs";
import { useNow } from "@/lib/workspace/use-now";
import { cn } from "@/lib/utils";

/** Variables drawn before "Show all". */
const VARIABLES_SHOWN = 6;

/** The swatch and the 12% tint of an output variable's chip, from the
 *  categorical `--data-*` tokens, in turn. Written whole because Tailwind reads
 *  source text. They tell the chips apart and mean nothing. */
const CHIP_COLOURS = [
  { swatch: "bg-data-1", tint: "bg-[color-mix(in_srgb,var(--data-1)_12%,transparent)]" },
  { swatch: "bg-data-2", tint: "bg-[color-mix(in_srgb,var(--data-2)_12%,transparent)]" },
  { swatch: "bg-data-3", tint: "bg-[color-mix(in_srgb,var(--data-3)_12%,transparent)]" },
  { swatch: "bg-data-4", tint: "bg-[color-mix(in_srgb,var(--data-4)_12%,transparent)]" },
  { swatch: "bg-data-5", tint: "bg-[color-mix(in_srgb,var(--data-5)_12%,transparent)]" },
  { swatch: "bg-data-6", tint: "bg-[color-mix(in_srgb,var(--data-6)_12%,transparent)]" },
  { swatch: "bg-data-7", tint: "bg-[color-mix(in_srgb,var(--data-7)_12%,transparent)]" },
  { swatch: "bg-data-8", tint: "bg-[color-mix(in_srgb,var(--data-8)_12%,transparent)]" },
] as const;

/** One fact of the card, drawn as the Data Repository's "Dataset Info" draws
 *  one: the label small and muted, the value under it, a hairline between rows.
 *  `mono` is for a value that is a date, a number or an id; `inline` puts a
 *  short one (an id) on the label's line, at the right. */
function InfoRow({
  label,
  mono = false,
  inline = false,
  children,
}: {
  label: string;
  mono?: boolean;
  inline?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex min-w-0 gap-0.5 border-t py-3", inline ? "items-baseline justify-between gap-3" : "flex-col")}>
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "min-w-0 text-sm font-medium break-words text-foreground",
          mono && "font-mono text-[14px]",
          inline && "text-right",
        )}
      >
        {children}
      </dd>
    </div>
  );
}

/** A figure of the navy Execution card: a small light label over a mono value. */
function Tile({ label, wide = false, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-0.5 rounded-xl bg-white/6 p-3", wide && "col-span-2")}>
      <dt className="text-[12.5px] text-hero-eyebrow">{label}</dt>
      <dd className="min-w-0 font-mono text-[15px] break-words text-white">{children}</dd>
    </div>
  );
}

const MONO = "font-mono text-[13px] font-normal break-all";
const NOTE = "ml-1.5 text-[13px] font-normal text-muted-foreground";
const TILE_NOTE = "block font-sans text-[12.5px] font-normal text-hero-foreground-muted";

/** The output variables: how many, the first few, and the rest on request. */
function Variables({ variables, monthly }: { variables: string[]; monthly: readonly string[] }) {
  const [all, setAll] = useState(false);
  const regionId = useId();
  const shown = all ? variables : variables.slice(0, VARIABLES_SHOWN);
  return (
    <div id={regionId} className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 font-mono text-[14px] font-medium">{variables.length}</span>
      {shown.map((v, i) => {
        const colour = CHIP_COLOURS[i % CHIP_COLOURS.length];
        return (
          <span
            key={v}
            className={cn("flex items-center gap-1.5 rounded-full px-[9px] py-1 font-mono text-[13px] font-normal text-foreground", colour.tint)}
          >
            <span aria-hidden="true" className={cn("size-[7px] shrink-0 rounded-[2px]", colour.swatch)} />
            {v}
            {monthly.includes(v) && <span className="font-sans text-[12.5px] text-muted-foreground">monthly only</span>}
          </span>
        );
      })}
      {variables.length > VARIABLES_SHOWN && (
        <button
          type="button"
          onClick={() => setAll((v) => !v)}
          aria-expanded={all}
          aria-controls={regionId}
          className="min-h-10 rounded-md px-2 text-[13px] font-semibold text-primary outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-h-8"
        >
          {all ? "Show fewer" : `Show all ${variables.length}`}
        </button>
      )}
    </div>
  );
}

/**
 * The times of the run, one row each, with how long the waiting and the running
 * took beside them: `Submitted` (and, while it waits, how long so far),
 * `Started` (waited 3 min), `Ended` (ran 14 min), and the moment a cancel was
 * asked for when the job ended after one. Times are the viewer's own after
 * hydration, UTC before it (`TimeStamp`); the durations are counted from the
 * same moments the status summary's verdict uses.
 */
function TimeRows({ job }: { job: Job }) {
  const { view, status, submittedAt, startedAt, completedAt } = useLiveJobContext();
  const now = useNow(1_000);
  if (!submittedAt) return null;

  const started = view.slurm_start ?? startedAt;
  const ended = view.slurm_end ?? completedAt;
  const ending = ["COMPLETED", "FAILED", "CANCELLED"].includes(status);
  // A continued job waited from the end of the job before it, not from the first submit.
  const waitStart = waitingSince(view.previous_jobs, submittedAt);
  const waited = secondsBetween(waitStart, started);
  const ran = ending ? secondsBetween(started, ended) : null;
  // Still queued: how long so far, from the clock.
  const waiting =
    started === null && !ending && now !== null
      ? secondsBetween(waitStart, new Date(now).toISOString())
      : null;
  const cancelRequested = view.cancel_requested_at ?? job.cancel_requested_at;

  return (
    <>
      <InfoRow mono label="Submitted">
        <TimeStamp value={submittedAt} />
        {waiting !== null && <span className={NOTE}>(waiting {shortDuration(waiting)})</span>}
      </InfoRow>
      {started && (
        <InfoRow mono label="Started">
          <TimeStamp value={started} />
          {waited !== null && <span className={NOTE}>(waited {shortDuration(waited)})</span>}
        </InfoRow>
      )}
      {cancelRequested && ending && (
        <InfoRow mono label="Cancel requested">
          <TimeStamp value={cancelRequested} />
        </InfoRow>
      )}
      {ending && ended && (
        <InfoRow mono label="Ended">
          <TimeStamp value={ended} />
          {ran !== null && <span className={NOTE}>(ran {shortDuration(ran)})</span>}
        </InfoRow>
      )}
    </>
  );
}

/**
 * The facts of a simulation past DRAFT, in the cards beside the page from `xl`
 * and after the status summary below it (`AsideLayout`), styled as the Data
 * Repository's detail page: "Run details", a white list like its "Dataset
 * Info" (what it is based on, a link to the snapshot, the run period and
 * domain, the output variables and output, the run id, the toolkit commit, the
 * times and where it wrote), and "Execution", a navy card like its "Container
 * & Execution" with the cores, the walltime and the Slurm job. Read-only. Everything the page says in more than one
 * place is said here only: the status summary has the path of a completed run's
 * results, so this card leaves it out then.
 *
 * Cores and walltime are what the job asked SLURM for: the draft's own cores,
 * else the model snapshot's recommendation, and the snapshot's recommended
 * walltime with headroom, worked out the way the submit does
 * (`effectiveCompute`, the backend's `resolve_compute`), marked as such. While
 * SLURM has the job, the limit it enforces is shown instead. A value that
 * cannot be known (no recommendation to read, and the job record keeps none) is left out, not guessed.
 * `postProcessing` says the run post-processed (`runsClimatology`), which the
 * recommendation includes the snapshot's post-processing time for.
 */
export function RunDetailsCard({
  job,
  recommended,
  postProcessing = false,
  coverage = null,
  snapshotMonthly = [],
}: {
  job: Job;
  recommended: Recommended | null;
  postProcessing?: boolean;
  /** The base snapshot's temporal coverage, which the run period is drawn
   *  against as a small bar; null when the snapshot could not be read. */
  coverage?: { start: string; end: string } | null;
  /** The output variables the base snapshot writes monthly only: the run's too, unless it chose its own. */
  snapshotMonthly?: readonly string[];
}) {
  const { view, live, status, startedAt, completedAt } = useLiveJobContext();
  const { parameters, slurm_config: config } = job;
  const worked = effectiveCompute(config, recommended, postProcessing);
  // What the submit sent is exact; the working-out is for a job that kept no script.
  const asked = job.asked_walltime ?? null;
  const compute = {
    ...worked,
    cores: job.asked_cores ?? worked.cores,
    coresSource: job.asked_cores != null ? "asked" : worked.coresSource,
    walltime: asked ?? worked.walltime,
  };

  const limit = live?.time_limit_seconds ?? null;
  const walltimeSeconds = compute.walltime ? parseSlurmTime(compute.walltime) : null;
  const walltime =
    limit !== null
      ? describeHours(limit)
      : walltimeSeconds !== null
        ? describeHours(walltimeSeconds)
        : null;
  const laterSeconds = job.asked_continuation_walltime ? parseSlurmTime(job.asked_continuation_walltime) : null;
  const walltimeNote =
    limit === null && walltime !== null && asked !== null
      ? laterSeconds !== null && (job.job_number ?? 1) > 1
        ? `(this job asked ${describeHours(laterSeconds)})`
        : null
      : limit === null && walltime !== null
      ? compute.walltimeCapped
        ? "(the limit for one job)"
        : `(${automaticWalltimeLabel("placeholder", compute.includesPostProcessing)})`
      : null;
  const coresNote = compute.cores !== null && compute.coresSource === "snapshot" ? "(recommended)" : null;
  const domain = parameters.spatial_domain;
  const customParams = parameters.custom_params;
  const monthly = chosenMonthly(customParams, snapshotMonthly).filter((v) => !parameters.variables.includes(v));
  const written = allOutputNames(parameters.variables, monthly);
  const workDir = view.work_dir ?? job.work_dir;
  const files = view.files ?? job.files;
  // A completed run's results (and their path) are the status summary's.
  const summaryHasPath = status === "COMPLETED" && !filesGone(files);
  const slurmJobId = view.slurm_job_id ?? job.slurm_job_id;
  // How much of the walltime a finished run used: the run (SLURM's own start
  // and end when it has them) against the limit shown above. Nothing is drawn
  // for a run still going (the status summary has its walltime bar) or when
  // either side is unknown.
  const ran = isTerminalStatus(status)
    ? secondsBetween(view.slurm_start ?? startedAt, view.slurm_end ?? completedAt)
    : null;
  const limitSeconds = limit ?? walltimeSeconds;
  const used = ran !== null && limitSeconds ? { ran, limit: limitSeconds, percent: Math.min(100, (ran / limitSeconds) * 100) } : null;
  const periodFill = coverage ? periodBarLayout(coverage, parameters.temporal_range_start, parameters.temporal_range_end)?.fill : null;

  return (
    <div className="space-y-4">
      <section className="rounded-card bg-card px-6 pt-6 pb-3 shadow-raised">
        <h2 className="text-[17px] font-[650] tracking-[-0.02em]">Run details</h2>
        {/* Two columns where the card is the width of the page (`sm` up, below `xl`), one in the aside. */}
        <dl className="mt-2 grid gap-x-8 sm:grid-cols-2 xl:grid-cols-1">
          <InfoRow label="Based on">
            {job.dataset_id ? (
              <Link
                href={`/repository/${job.dataset_id}`}
                title={job.dataset_title}
                className={`${clampClass(2)} text-primary transition-colors hover:text-primary-hover hover:underline`}
              >
                {job.dataset_title}
              </Link>
            ) : (
              // A code basis (ADR 0050): a WBM version has no page to link to.
              <span title={basisTitleOf(job)} className={clampClass(2)}>
                {basisTitleOf(job)}
              </span>
            )}
          </InfoRow>
          <InfoRow mono label="Run period">
            {runPeriodLabel(parameters.temporal_range_start, parameters.temporal_range_end) ?? "\u2014"}
            {periodFill && (
              <span aria-hidden="true" className="relative mt-2 block h-1.5 rounded-md bg-muted">
                <span
                  data-testid="run-period-track"
                  className="absolute inset-y-0 min-w-1.5 rounded-md bg-primary"
                  style={{ left: `${periodFill.from * 100}%`, width: `${(periodFill.to - periodFill.from) * 100}%` }}
                />
              </span>
            )}
          </InfoRow>
          {domain && (
            <InfoRow label="Spatial domain">
              <span className="font-mono text-[13px] font-normal">
                N{domain.north}&deg; S{domain.south}&deg; E{domain.east}&deg; W{domain.west}&deg;
              </span>
            </InfoRow>
          )}
          {written.length > 0 && (
            <InfoRow label="Output variables">
              <Variables variables={written} monthly={monthly} />
            </InfoRow>
          )}
          {/* Only when the draft chose: the snapshot's own is not known here. */}
          {parameters.post_processing && (
            <InfoRow label="Post-processing">{describeOutput(parameters.post_processing)}</InfoRow>
          )}
          {/* Only when the run used other model inputs than the snapshot's (ADR 0046). */}
          {job.model_input_ids && job.model_input_ids.length > 0 && (
            <InfoRow label="Model inputs">
              <ModelInputChanges
                ids={job.model_input_ids}
                {...(job.dataset_id ? { datasetId: job.dataset_id } : { base: [] })}
              />
            </InfoRow>
          )}
          {/* Only what the draft changed: the snapshot's own init is not listed. */}
          {((customParams && Object.keys(customParams).length > 0) || (parameters.forks?.length ?? 0) > 0) && (
            <InfoRow label="Model parameters">
              <RunModelParameters datasetId={basisRef(basisOf(job))} customParams={customParams} forks={parameters.forks} />
            </InfoRow>
          )}
          {job.sim_id && (
            <InfoRow inline label="Run ID">
              <span className={MONO}>{job.sim_id}</span>
            </InfoRow>
          )}
          {job.toolkit?.commit && (
            <InfoRow inline label="Toolkit commit">
              <span className={MONO}>{job.toolkit.commit}</span>
            </InfoRow>
          )}
          <TimeRows job={job} />
          {workDir && !summaryHasPath && (
            <InfoRow label="Work directory">
              <span className="flex items-start gap-2">
                <span className={`${MONO} min-w-0 flex-1`}>{workDir}</span>
                <CopyButton text={workDir} label="path" />
              </span>
            </InfoRow>
          )}
        </dl>
      </section>

      <section className="relative overflow-hidden rounded-card bg-hero p-6 text-white">
        <div aria-hidden="true" className="hero-dots pointer-events-none absolute inset-0 opacity-70" />
        <div className="relative space-y-4">
          <h2 className="text-[17px] font-[650] tracking-[-0.02em]">Execution</h2>
          <dl className="grid grid-cols-2 gap-2">
            {compute.cores !== null && (
              <Tile label="Cores">
                {compute.cores}
                {coresNote && <span className={TILE_NOTE}>{coresNote}</span>}
              </Tile>
            )}
            {walltime !== null && (
              <Tile label="Walltime">
                {walltime}
                {walltimeNote && <span className={TILE_NOTE}>{walltimeNote}</span>}
              </Tile>
            )}
            {used && (
              <div className="col-span-2 grid grid-cols-[1fr_auto] items-baseline gap-x-3 gap-y-1.5 rounded-xl bg-white/6 p-3">
                <dt className="text-[12.5px] text-hero-eyebrow">Walltime used</dt>
                <dd className="font-mono text-[13px] text-hero-foreground">
                  {shortDuration(used.ran)} / {walltime}
                </dd>
                <dd className="col-span-2">
                  <div
                    role="progressbar"
                    aria-label="Walltime used"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(used.percent)}
                    className="h-1.5 rounded-md bg-white/10"
                  >
                    <div
                      className={cn("h-full rounded-md", used.percent >= 100 ? "bg-hero-error" : "bg-hero-lit")}
                      style={{ width: `${used.percent}%` }}
                    />
                  </div>
                </dd>
              </div>
            )}
            {slurmJobId && (
              <Tile label="Slurm job" wide>
                #{slurmJobId}
              </Tile>
            )}
          </dl>
        </div>
      </section>
    </div>
  );
}
