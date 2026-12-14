"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import {
  AlertOctagon,
  AlertTriangle,
  Ban,
  CheckCircle2,
  CloudOff,
  Hourglass,
  Loader2,
  Radio,
  RefreshCw,
  Send,
  WifiOff,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { TimeStamp } from "@/components/common/time-stamp";
import { CancelJobDialog } from "@/components/workspace/cancel-job-dialog";
import { CompletedResults } from "@/components/workspace/completed-results";
import { DuplicateDraftButton } from "@/components/workspace/duplicate-draft-button";
import { ExcerptBlock } from "@/components/workspace/excerpt-block";
import { FailedDetails } from "@/components/workspace/failed-details";
import { JobHistory } from "@/components/workspace/job-history";
import { useJobAccess } from "@/components/workspace/job-access";
import { useLiveJobContext } from "@/components/workspace/live-job-provider";
import { RunStageTrack } from "@/components/workspace/run-stage-track";
import { RunMetadata } from "@/components/workspace/run-metadata";
import { RunDay, RunTimeline } from "@/components/workspace/run-timeline";
import { SessionExpiredBanner } from "@/components/workspace/session-expired-banner";
import { displayStatus, type DisplayStatus } from "@/lib/jobs/display-status";
import { HUE, TONE_HUE } from "@/lib/jobs/status-hue";
import { isTerminalStatus, type Job } from "@/lib/jobs/types";
import { cancelledBy } from "@/lib/workspace/cancelled-by";
import { failureCopyFor } from "@/lib/workspace/failure-copy";
import {
  describeContinuation,
  describeContinuationTries,
  describeJobNumber,
  previousRanSeconds,
} from "@/lib/workspace/job-runs";
import { describeQueueReason } from "@/lib/workspace/queue-reason";
import {
  describeProgress,
  elapsedSeconds,
  walltimeUsed,
  type WalltimeTone,
} from "@/lib/workspace/run-progress";
import { cancelledFilesSentence } from "@/lib/jobs/storage";
import { waitingSince } from "@/lib/workspace/job-runs";
import { shortDuration, secondsBetween } from "@/lib/workspace/timeline";
import { formatAge, formatDuration, formatLocalDateTime, formatUtcDateTime } from "@/lib/workspace/time";
import { useNow } from "@/lib/workspace/use-now";

const TONE_BAR: Record<WalltimeTone, string> = {
  normal: "bg-muted-foreground/50",
  warning: "bg-status-running",
  critical: "bg-status-failed",
};

const FAILURE_ICON = { danger: AlertOctagon, warning: AlertTriangle, neutral: CloudOff } as const;

function Bar({
  percent,
  label,
  valueText,
  barClass,
  thin = false,
}: {
  percent: number;
  label: string;
  valueText: string;
  barClass: string;
  thin?: boolean;
}) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
      aria-valuetext={valueText}
      className={`w-full overflow-hidden rounded-full bg-muted ${thin ? "h-1.5" : "h-2.5"}`}
    >
      <div
        className={`h-full rounded-full ${barClass} motion-safe:transition-[width]`}
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

/**
 * RUNNING/COMPLETING — how far WBM has simulated and how much of the walltime
 * is used (ADR 0027). The walltime bar is an upper bound on the wait, not work
 * done, and is drawn thin and captioned as that; the simulation bar is drawn
 * only when WBM's own log gives a fraction.
 */
function RunningBody() {
  const { live, view } = useLiveJobContext();
  const now = useNow(1_000);

  const limit = live?.time_limit_seconds ?? null;
  const start = view.slurm_start ?? view.started_at;
  // Before hydration there is no clock: print what does not depend on it.
  const elapsed = now === null ? null : elapsedSeconds(start, now);
  const used = elapsed === null ? null : walltimeUsed(elapsed, limit);
  const words = describeProgress(live?.progress ?? null);

  const elapsedText =
    elapsed === null
      ? null
      : limit
        ? `Elapsed ${formatDuration(elapsed)} of ${formatDuration(limit, { withSeconds: false })} walltime`
        : `Elapsed ${formatDuration(elapsed)}`;

  return (
    <div className="mt-5 space-y-4">
      <div className="space-y-2">
        {live?.progress ? (
          <>
            <p className="break-words text-sm font-medium text-foreground">{words.headline}</p>
            {words.percent !== null && (
              <Bar
                percent={words.percent}
                label="Simulation progress"
                valueText={words.headline}
                barClass="bg-primary"
              />
            )}
            {words.note && <p className="text-[13px] text-muted-foreground">{words.note}</p>}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{words.note}</p>
        )}
      </div>

      <div className="space-y-1.5">
        <p className="text-sm text-muted-foreground">
          {elapsedText ?? (limit ? `${formatDuration(limit, { withSeconds: false })} walltime` : "Running.")}
        </p>
        {limit ? (
          <Bar
            thin
            percent={used?.percent ?? 0}
            label="Walltime used"
            valueText={elapsedText ?? "Not yet measured"}
            barClass={TONE_BAR[used?.tone ?? "normal"]}
          />
        ) : null}
      </div>
    </div>
  );
}

/**
 * An indeterminate bar for a wait with no measure: a band of light crosses it
 * while motion is welcome; for someone who asked for less it is a still, thin
 * bar, so the wait still reads as "in progress" without anything moving.
 */
function WaitBar({ label }: { label: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-busy="true"
      className="relative mt-5 h-1.5 w-full overflow-hidden rounded-full bg-muted"
    >
      <div className="absolute inset-y-0 left-0 w-full rounded-full bg-status-pending/40 motion-safe:w-1/3 motion-safe:bg-gradient-to-r motion-safe:from-transparent motion-safe:via-status-pending motion-safe:to-transparent motion-safe:animate-[download-slide_1.7s_ease-in-out_infinite]" />
    </div>
  );
}

/** The queued run's facts as small tiles: SLURM's id for it, how long it has
 *  waited (counted up each second here, as the "checked" line is), and
 *  SLURM's own estimate when it gave one. */
function QueueFacts() {
  const { slurmJobId, submittedAt, live, view } = useLiveJobContext();
  const now = useNow(1_000);
  // The same start and the same wording as the Waiting row of Run details.
  const waited = now === null ? null : elapsedSeconds(waitingSince(view.previous_jobs, submittedAt), now);
  const tile = "rounded-lg bg-muted/60 px-3 py-1.5 text-[13px] text-muted-foreground";
  const value = "font-medium text-foreground";
  return (
    <dl className="mt-4 flex flex-wrap gap-2">
      {slurmJobId && (
        <div className={tile}>
          <dt className="inline">SLURM job </dt>
          <dd className={`inline font-mono ${value}`}>{slurmJobId}</dd>
        </div>
      )}
      {waited !== null && (
        <div className={tile}>
          <dt className="inline">Waited </dt>
          <dd className={`inline tabular-nums ${value}`}>{shortDuration(waited)}</dd>
        </div>
      )}
      {live?.estimated_start && (
        <div className={tile}>
          <dt className="inline">SLURM&apos;s estimate </dt>
          <dd className={`inline ${value}`}>
            <TimeStamp value={live.estimated_start} format="relative" />
          </dd>
        </div>
      )}
      {live && (
        <div className="basis-full font-mono text-[12.5px] text-muted-foreground">
          <dt className="inline">SLURM reason: </dt>
          <dd className="inline">{live.queue_reason ?? "none given"}</dd>
        </div>
      )}
    </dl>
  );
}

/**
 * How fresh what is on screen is: when SLURM last answered, counted up each
 * second in the browser only; or, after a failed poll, when the next try is.
 * Not a live region: it changes every second and would be read out each time.
 * While a run waits, a small dot beside it pulses to show the page is still
 * asking.
 */
function FreshnessLine({ preview, pulse }: { preview: boolean; pulse: boolean }) {
  const { status, live, lastSuccessAt, lastError, retryInSeconds, refresh, sessionExpired, gone } =
    useLiveJobContext();
  const now = useNow(1_000);

  // Nothing to refresh once the snapshot draft is gone: GoneNotice speaks.
  if (isTerminalStatus(status) || sessionExpired || gone) return null;

  if (lastError !== null) {
    return (
      <div className="mt-5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground">
        <WifiOff className="size-3.5 shrink-0 text-status-cancelling" aria-hidden="true" />
        <span>
          {lastError} — retrying in {retryInSeconds ?? 0} s
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={refresh}
          className="min-h-10 px-3 text-[13px] sm:min-h-8"
        >
          <RefreshCw className="mr-1.5 size-3.5" aria-hidden="true" />
          Retry now
        </Button>
      </div>
    );
  }

  // SLURM's own timestamp when it gave one, else when the gateway last heard.
  const checkedIso = live?.checked_at ?? (lastSuccessAt ? new Date(lastSuccessAt).toISOString() : null);
  const hydrated = now !== null;
  const checkedMs = checkedIso ? new Date(checkedIso).getTime() : 0;
  return (
    <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
      <span className="inline-flex items-center gap-1.5">
        {pulse ? (
          <span aria-hidden="true" className="size-2 rounded-full bg-success motion-safe:animate-pulse" />
        ) : (
          <Radio className="size-3.5" aria-hidden="true" />
        )}
        {checkedIso === null ? (
          "Checking with SLURM…"
        ) : (
          <span>
            Checked with SLURM{" "}
            <time
              dateTime={checkedIso}
              title={hydrated ? formatLocalDateTime(checkedIso) : formatUtcDateTime(checkedIso)}
            >
              {hydrated ? formatAge(now - checkedMs) : formatUtcDateTime(checkedIso)}
            </time>
          </span>
        )}
      </span>
      {!preview && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={refresh}
          className="-my-1 min-h-10 px-2 text-[13px] sm:min-h-8"
        >
          <RefreshCw className="mr-1 size-3.5" aria-hidden="true" />
          Refresh
        </Button>
      )}
    </div>
  );
}

/**
 * The poll got a 404: the snapshot draft was deleted (from another tab, say)
 * or was never the viewer's. What the card still says about it is the last
 * thing the page knew, so this says it is out of date, and where to go.
 */
function GoneNotice() {
  return (
    <div
      role="status"
      className="mt-4 flex flex-col gap-3 rounded-lg border border-warning/25 bg-warning/5 p-3 text-sm text-warning sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <div className="space-y-0.5">
          <p className="font-medium">This snapshot draft no longer exists.</p>
          <p className="text-[13px]">
            It was deleted, so what is shown above is out of date and is no longer being updated.
          </p>
        </div>
      </div>
      <Button
        asChild
        size="sm"
        variant="outline"
        className="min-h-10 shrink-0 border-warning/30 bg-background text-warning hover:bg-warning/10 sm:min-h-8"
      >
        <Link href="/workspace">Snapshot drafts</Link>
      </Button>
    </div>
  );
}

/** What the headline says, per status: the icon, the line, and the sentence under it. */
function useHeadline(job: Job, viewerEmail: string | null, shown: DisplayStatus) {
  const { view, live, slurmJobId, submittedAt, startedAt, completedAt, statusReason } = useLiveJobContext();
  const failure = view.failure ?? job.failure;

  switch (shown) {
    case "PENDING":
    case "SUBMITTED":
      // Between two jobs of one simulation (ADR 0037): the next is being
      // submitted, so SLURM has nothing to say about it yet.
      if (view.continuation) {
        const tries = describeContinuationTries(view.continuation);
        return {
          Icon: Hourglass,
          title: "Continuing in a new job",
          sub: (
            <>
              The previous job reached its time limit after WBM saved its state. The next job is being submitted to
              SLURM.{tries && ` ${tries}`}
            </>
          ),
        };
      }
      // Submitted, but the gateway has not got a SLURM id back yet: it is
      // still writing the script and running sbatch.
      if (shown === "SUBMITTED" && !slurmJobId) {
        return {
          Icon: Send,
          title: "Sending to Anvil",
          waiting: "sending" as const,
          sub: (
            <>
              The gateway is writing the job script and handing it to SLURM on Anvil. This usually takes a few
              seconds. Next, SLURM puts the run in its queue.
            </>
          ),
        };
      }
      return {
        Icon: Hourglass,
        title: "Waiting in the SLURM queue",
        waiting: "queued" as const,
        sub: (
          <>
            {describeQueueReason(live?.queue_reason ?? null)} It will start on its own; you can leave this page and come back. When SLURM starts it, this page
            switches to Running and the logs begin.
          </>
        ),
      };
    case "RUNNING":
      return { Icon: Loader2, title: "Running", sub: null };
    case "COMPLETING":
      return { Icon: Loader2, title: "Completing", sub: "SLURM is finishing the simulation." };
    case "CANCELLING":
      return {
        Icon: Ban,
        title: "Cancelling",
        sub: "SLURM has been asked to stop this snapshot draft. It stays Cancelling until SLURM confirms.",
      };
    case "COMPLETED": {
      // The time the jobs ran, all of them when the simulation was continued.
      const last = secondsBetween(view.slurm_start ?? startedAt, view.slurm_end ?? completedAt);
      const ran = last === null ? null : last + (previousRanSeconds(view.previous_jobs) ?? 0);
      return { Icon: CheckCircle2, title: ran === null ? "Completed" : `Completed in ${shortDuration(ran)}`, sub: null };
    }
    case "FAILED": {
      const copy = failureCopyFor(failure);
      // The backend's message is the specific one. Without a verdict, the
      // reason the job stored; without either, the per-cause body.
      const message = (failure ? failure.message : (statusReason ?? job.status_reason)) || copy.body;
      return { Icon: FAILURE_ICON[copy.tone], title: copy.title, sub: message };
    }
    case "CANCELLED": {
      const when = job.cancel_requested_at ?? view.slurm_end ?? completedAt;
      return {
        Icon: Ban,
        title: "Cancelled",
        sub: (
          <>
            {cancelledBy({ ...job, ...view, failure }, viewerEmail)}
            {when && (
              <>
                {" "}
                <TimeStamp value={when} format="relative" />
              </>
            )}
            .
          </>
        ),
      };
    }
    default:
      return { Icon: Hourglass, title: submittedAt ? "Submitted" : "Editing", sub: null };
  }
}

/**
 * The page's answer to "what is it doing, did it work, where is the result":
 * one full-width card that changes with the live status. Queued and running
 * jobs show where they are and offer Cancel; a completed one shows its
 * results; a failed one its cause, the log excerpt and the way to try again; a
 * cancelled one who stopped it. Colour is the status's alone.
 *
 * Cancelling lives here (and Delete in the header menu): one home for each
 * action. The header's live region announces a change of status; this card
 * does not.
 */
export function JobStatusSummary({
  job,
  viewerEmail,
  preview = false,
}: {
  job: Job;
  viewerEmail: string | null;
  preview?: boolean;
}) {
  const { jobId, status, view, apply, refresh, sessionExpired, gone, statusReason, completedAt } =
    useLiveJobContext();
  const readOnly = !useJobAccess().owner;
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelPending, setCancelPending] = useState(false);
  const [cancelExpired, setCancelExpired] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);

  const shown = displayStatus({ status, cancel_requested_at: view.cancel_requested_at });
  const headline = useHeadline(job, viewerEmail, shown);
  const failure = view.failure ?? job.failure;
  const failureCopy = failureCopyFor(failure);
  // A failed simulation reads amber when it hit a limit, grey when it was not its
  // owner's doing, and red otherwise.
  const hue = HUE[shown === "FAILED" ? TONE_HUE[failureCopy.tone] : shown];
  const active = !isTerminalStatus(status);
  const cancellable =
    (status === "PENDING" || status === "SUBMITTED" || status === "RUNNING") &&
    !view.cancel_requested_at &&
    !gone;

  // What the verdict knows, from the poll once it has moved on and else from
  // the page's own copy of the job.
  const merged: Job = {
    ...job,
    failure: view.failure ?? job.failure,
    slurm_state: view.slurm_state ?? job.slurm_state,
    slurm_exit_code: view.slurm_exit_code ?? job.slurm_exit_code,
  };
  const { Icon } = headline;
  // Set only for the two waiting headlines (and not for a continuation, which
  // has its own).
  const waiting = "waiting" in headline ? headline.waiting : null;
  const jobNumber = describeJobNumber(view);
  const continued = describeContinuation(view);
  const spinning = shown === "RUNNING" || shown === "COMPLETING";
  // A reason for a job that is neither failed nor over, when SLURM or the gateway gave one.
  const showReason = Boolean(statusReason) && active;

  return (
    <section
      aria-label="Status"
      className="rounded-card bg-card p-6 shadow-raised sm:p-7"
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="flex items-center gap-3 text-[22px] font-[650] tracking-[-0.02em] text-foreground">
            <span aria-hidden="true" className={`grid size-10 shrink-0 place-items-center rounded-xl ${hue.tile}`}>
              <Icon className={`size-5 ${hue.icon} ${spinning ? "motion-safe:animate-spin" : ""}`} />
            </span>
            <span className="min-w-0 break-words">{headline.title}</span>
          </h2>
        </div>
        {shown === "COMPLETED" && completedAt && <RunDay iso={completedAt} />}
        {(cancellable || cancelPending) && !gone && (
          <Button
            ref={cancelRef}
            type="button"
            variant="outline"
            disabled={cancelPending}
            onClick={() => setCancelOpen(true)}
            className="min-h-10 shrink-0 gap-2 border-destructive/30 font-semibold text-destructive hover:bg-destructive/5 hover:text-destructive"
          >
            {cancelPending ? (
              <Loader2 className="motion-safe:animate-spin" aria-hidden="true" />
            ) : (
              <Ban aria-hidden="true" />
            )}
            {cancelPending ? "Cancelling…" : "Cancel simulation"}
          </Button>
        )}
      </div>

      {/* Below the title row, not beside the Cancel button, so the sentence has the card's whole width. */}
      {headline.sub && (
        <p className="mt-2 min-w-0 break-words text-sm leading-relaxed text-muted-foreground">{headline.sub}</p>
      )}
      {jobNumber && (
        <p className="mt-2 min-w-0 break-words text-sm leading-relaxed text-muted-foreground">
          <span className="font-medium text-foreground">{jobNumber}.</span> {continued}
        </p>
      )}
      {showReason && <p className="mt-3 break-words text-sm text-muted-foreground">{statusReason}</p>}

      {waiting && (
        <div className="mt-6">
          <RunStageTrack current={waiting === "sending" ? 1 : 2} />
          <WaitBar label={waiting === "sending" ? "Sending to Anvil, progress unknown" : "Waiting in the queue, progress unknown"} />
          {waiting === "queued" && <QueueFacts />}
        </div>
      )}

      {(shown === "RUNNING" || shown === "COMPLETING") && <RunningBody />}

      {shown === "COMPLETED" && <RunTimeline />}

      {shown === "COMPLETED" && (
        <CompletedResults
          jobId={job.id}
          workDir={view.work_dir ?? job.work_dir}
          completedAt={view.completed_at ?? job.completed_at}
          output={view.output ?? job.output}
          files={view.files ?? job.files}
          retention={{
            files_expire_at: view.files_expire_at ?? job.files_expire_at,
            files_expired_at: view.files_expired_at ?? job.files_expired_at,
            retention_hold: view.retention_hold || job.retention_hold,
            storage_bytes: view.storage_bytes ?? job.storage_bytes,
            storage_files: view.storage_files ?? job.storage_files,
          }}
        />
      )}

      {shown === "FAILED" && (
        <FailedDetails job={merged} copy={failureCopy} />
      )}

      {shown === "CANCELLED" && (
        <div className="mt-4 space-y-4">
          <RunMetadata job={merged} phase={merged.failure?.phase} />
          {merged.failure?.excerpt && <ExcerptBlock excerpt={merged.failure.excerpt} />}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="min-w-0 text-sm text-muted-foreground">
              {cancelledFilesSentence({
                files: view.files ?? job.files,
                files_expire_at: view.files_expire_at ?? job.files_expire_at,
                retention_hold: view.retention_hold || job.retention_hold,
              })}
            </p>
            {!readOnly && <DuplicateDraftButton jobId={job.id} variant="outline" />}
          </div>
        </div>
      )}

      <JobHistory />

      {(sessionExpired || cancelExpired) && <SessionExpiredBanner className="mt-4" />}

      {gone && <GoneNotice />}

      <FreshnessLine preview={preview} pulse={waiting !== null} />

      {active && !gone && (
        <CancelJobDialog
          open={cancelOpen}
          onOpenChange={setCancelOpen}
          jobId={jobId}
          preview={preview}
          onCancelled={(data) => {
            setCancelExpired(false);
            apply(data);
          }}
          onConflict={refresh}
          onSessionExpired={() => setCancelExpired(true)}
          onPendingChange={setCancelPending}
          // Back to the Cancel button; once a cancel went through the button
          // is gone and focus stays where Radix puts it.
          onCloseAutoFocus={(event) => {
            if (cancelRef.current) {
              event.preventDefault();
              cancelRef.current.focus();
            }
          }}
        />
      )}
    </section>
  );
}
