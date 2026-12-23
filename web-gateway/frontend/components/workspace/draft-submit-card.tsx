"use client";

import { useEffect, useId, useRef, useState } from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Loader2, RotateCw, Send, TriangleAlert } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { describeBytes } from "@/lib/jobs/storage";
import { cn } from "@/lib/utils";
import { NothingChangedDialog } from "@/components/workspace/nothing-changed-dialog";
import { DraftSection, STEP_CARD } from "@/components/workspace/draft-section";
import { SessionExpiredBanner } from "@/components/workspace/session-expired-banner";
import { describeSubmitFailure, SubmitSummary } from "@/components/workspace/submit-summary";
import {
  describeCoresBelowRecommended,
  effectiveCompute,
  estimatedRunSeconds,
  postProcessingShare,
  runsClimatology,
  type Recommended,
  spoolForDisplay,
} from "@/lib/jobs/compute";
import type { ActionResult, ComputeEstimate, Job, PostProcessingChoice, StorageCheck, StorageRun, SubmitError } from "@/lib/jobs/types";
import type { DraftField, SubmitProblem } from "@/lib/workspace/draft-state";
import { FIELD_LABELS, withheldNames, type Anchor } from "@/lib/workspace/draft-wizard";
import { basisTitleOf } from "@/lib/jobs/basis";
import { describeChanges, labelOfKey } from "@/lib/workspace/model-parameters";
import { monthlyField, monthlyNames } from "@/lib/workspace/monthly-outputs";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";
import type { FlushResult } from "@/lib/workspace/use-draft-saver";
import type { SpoolCheckState } from "@/lib/workspace/use-spool-check";

/** `checking` is the short stretch after a submit whose answer never came: the
 *  card asks the server whether the job went out anyway. */
type Stage = "idle" | "flushing" | "confirming" | "submitting" | "checking" | "done";

/**
 * The submit area of the draft wizard's last step: what stands in the way (each
 * problem with a link that takes you to its field), and "Run simulation".
 *
 * Submit does not submit what is on screen: it saves first (`flush`), and the
 * confirmation shows what the server then holds, which is what will run. A save
 * that failed, or that left a value out (`withheld`), stops here with the reason.
 * Confirm stops saving (`suspend`) so that no PATCH can slip in after the save
 * the submit's claim is checked against, then calls `submit`.
 *
 * - `problems` is `submitProblems(...)`: while it is not empty the button is off
 *   and the list above it says why (a permission the user lacks is one of
 *   them). A problem with a field has a link, which calls `onFix(step, field)`;
 *   this is the only place the problems are listed.
 * - `lastSubmitError` is the stored reason the last submit did not reach Anvil,
 *   shown until a submit from here is confirmed: from then on only what this
 *   page's own attempt says is shown, and nothing at all once it succeeded.
 * - Success calls `onSubmitted(job)` and the card shows only "Submitted, opening
 *   the job page" while the wizard navigates. If the page never follows, the
 *   wizard sets `openJobHref` and the card offers a plain link to it instead.
 * - A submit whose answer never came (the request threw) is not necessarily a
 *   failure: `checkSubmitted` asks the server, and a job that is no longer a
 *   draft takes the success path. A failed submit calls `onSubmitFailed`: the
 *   draft is still a draft, but saving has been suspended, so the
 *   wizard resumes it and reads the stored failure.
 * - `onSubmittingChange(true)` is called at Confirm, not while saving, so the
 *   wizard may switch its inputs off without stopping the save.
 *
 * - `rerun` is the card for a draft the snapshot's published results already
 *   answer (the Run panel shows those above it). "Run simulation" saves and creates
 *   nothing: it opens `NothingChangedDialog` (`unchanged` picks its wording,
 *   `snapshotHref` is where "Open the snapshot" goes, null for none). "Run anyway"
 *   there saves, then submits at once: that dialog was the confirmation, so the
 *   summary dialog is not shown again. The wizard passes a `submit`
 *   that asks the backend for a rerun.
 *
 * Everything with an effect is a prop, so this component calls no server action
 * and no router.
 */
export function DraftSubmitCard({
  jobId,
  problems,
  onFix,
  lastSubmitError,
  recommended,
  estimate = null,
  storage = null,
  spool,
  snapshotOutput = "standard",
  modelParameters,
  flush,
  suspend,
  submit,
  onSubmitted,
  onSubmitFailed,
  onSubmittingChange,
  checkSubmitted,
  openJobHref = null,
  rerun = false,
  unchanged = false,
  snapshotHref = null,
  panel = false,
}: {
  jobId: string;
  problems: readonly SubmitProblem[];
  /** Take the person to the field a problem is about. */
  onFix: (step: Anchor, field?: DraftField) => void;
  lastSubmitError: SubmitError | null;
  /** The snapshot's own `recommendedCompute`, for what an unset field means. */
  recommended: Recommended | null;
  /** What the snapshot's measured run says the submit asks for (ADR 0048), shown in the summary. */
  estimate?: ComputeEstimate | null;
  /** The caller's run storage against this draft's estimate (ADR 0058), shown in the summary. */
  storage?: StorageCheck | null;
  /** Whether the spool cache holds the draft's days (`useSpoolCheck`, ADR 0049): refines the run time. */
  spool?: SpoolCheckState;
  /** What the snapshot computes on its own (`snapshotOutput`), for a draft with no choice. */
  snapshotOutput?: PostProcessingChoice;
  /** The snapshot's parameter tree, for the names of the changed parameters in
   *  the confirmation (as in Review); without it a change is listed by its key. */
  modelParameters?: ModelParametersState;
  flush: () => Promise<FlushResult>;
  suspend: () => void;
  submit: (jobId: string) => Promise<ActionResult<Job>>;
  onSubmitted: (job: Job) => void;
  onSubmitFailed?: () => void;
  onSubmittingChange?: (submitting: boolean) => void;
  /** After a submit that threw: the job as the server holds it now when it is no
   *  longer a draft (so the submit did go through), else null. */
  checkSubmitted?: (jobId: string) => Promise<Job | null>;
  /** Set by the wizard once a submit went through but its page did not change. */
  openJobHref?: string | null;
  /** A rerun of results that are already published (see above). */
  rerun?: boolean;
  /** For a rerun: the draft has no change from the snapshot (its results would be the same). */
  unchanged?: boolean;
  /** For a rerun: the snapshot's page, for "Open the snapshot"; null when it has none. */
  snapshotHref?: string | null;
  /** In the Run panel, which is the card: no card of its own, and the button under the note. */
  panel?: boolean;
}) {
  const noteId = useId();
  const runRef = useRef<HTMLButtonElement>(null);
  const [stage, setStage] = useState<Stage>("idle");
  const [saved, setSaved] = useState<Job | null>(null);
  // A rerun's "Run simulation" opens the nothing-changed dialog before anything is saved.
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The biggest runs a storage refusal names (ADR 0058), linked so the person can open one and delete it.
  const [largestRuns, setLargestRuns] = useState<StorageRun[]>([]);
  const [sessionExpired, setSessionExpired] = useState(false);
  // Once Confirm was pressed the stored reason of an earlier submit is history.
  const [attempted, setAttempted] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const blocked = problems.length > 0;
  const quiet = stage === "submitting" || stage === "done";
  const shownError = quiet
    ? null
    : (error ??
      (lastSubmitError && !attempted ? `The last submit didn't go through: ${lastSubmitError.message}` : null));

  const start = () => {
    if (stage !== "idle" || blocked) return;
    if (rerun) setAsking(true);
    else void save();
  };

  /** Save, then (for a rerun, which has been confirmed already) submit; else ask. */
  const save = async () => {
    if (stage !== "idle" || blocked) return;
    setStage("flushing");
    setError(null);
    setSessionExpired(false);
    let result: FlushResult;
    try {
      result = await flush();
    } catch {
      result = { ok: false };
    }
    if (!result.ok) {
      setError(
        "Your latest changes could not be saved, so nothing was submitted. Check the save status at the top of the page, then try again."
      );
      setStage("idle");
    } else if (result.withheld.length > 0) {
      setError(
        `These aren't saved, so nothing was submitted: ${withheldNames(result.withheld, result.customKeys, (key) => labelOfKey(modelParameters?.status === "ready" ? modelParameters.tree : null, key))}. Fix them, then submit again.`
      );
      setStage("idle");
    } else {
      setSaved(result.job);
      if (rerun) await confirm();
      else setStage("confirming");
    }
  };

  const runAnyway = () => {
    setAsking(false);
    void save();
  };

  const confirm = async () => {
    setStage("submitting");
    setAttempted(true);
    setError(null);
    setSessionExpired(false);
    suspend();
    onSubmittingChange?.(true);

    let message: string | null = null;
    let thrown = false;
    setLargestRuns([]);
    try {
      const result = await submit(jobId);
      if (result.ok) {
        setStage("done");
        onSubmitted(result.data);
        return;
      }
      if (result.reason === "session_expired") setSessionExpired(true);
      else if (result.reason === "not_found") message = "This snapshot draft no longer exists.";
      else {
        message = describeSubmitFailure(result);
        if (result.largestRuns) setLargestRuns(result.largestRuns.filter((r) => r.finished));
        // No answer within the timeout: the backend may have gone on and
        // submitted. Look, as for a thrown error (`describeFailure` folds a
        // timeout into data, so it is not thrown).
        thrown = result.code === "backend_timeout";
      }
    } catch (err) {
      thrown = true;
      // A thrown error is the request itself failing (for example the 60 s
      // timeout), not an answer from the backend: say what is known.
      console.error("Submitting a snapshot draft failed", err);
      message = "Could not confirm the submit. Check the Snapshot drafts list before trying again.";
    }
    setError(message);
    if (thrown && checkSubmitted) {
      // The answer was lost, the submit may not have been: say what is known
      // above, then look. A job that left DRAFT went out.
      setStage("checking");
      let went: Job | null = null;
      try {
        went = await checkSubmitted(jobId);
      } catch {
        went = null;
      }
      if (!mounted.current) return;
      if (went) {
        setError(null);
        setStage("done");
        onSubmitted(went);
        return;
      }
    }
    setStage("idle");
    onSubmittingChange?.(false);
    onSubmitFailed?.();
  };

  const postProcessing = saved ? runsClimatology(saved.parameters.post_processing, snapshotOutput) : false;
  const compute = saved ? effectiveCompute(saved.slurm_config, recommended, postProcessing) : null;

  const done = stage === "done";

  const body = (
    <>
      {blocked && !done && (
        <details id={noteId} open={!panel || problems.length <= 3} className="group space-y-2">
          <summary className="cursor-pointer list-none text-[14.5px] font-[550] text-foreground marker:content-none">
            {problems.length === 1
              ? "Fix this to submit:"
              : `Fix these ${problems.length} things to submit:`}
            {panel && problems.length > 3 && (
              <span className="ml-1.5 text-[13.5px] font-normal text-muted-foreground group-open:hidden">(show)</span>
            )}
          </summary>
          <ul className="space-y-1.5">
            {problems.map((problem, i) => (
              <li
                key={`${problem.field ?? "draft"}-${i}`}
                className="flex flex-col gap-0.5 text-sm sm:flex-row sm:items-start sm:justify-between sm:gap-4"
              >
                <p className="flex min-w-0 items-start gap-2 text-warning">
                  <AlertTriangle className="mt-1 size-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words">
                    {(problem.label ?? problem.field) && (
                      <span className="font-medium">{problem.label ?? FIELD_LABELS[problem.field!]}: </span>
                    )}
                    {problem.message}
                  </span>
                </p>
                {(problem.field || problem.fix) && (
                  <Button
                    type="button"
                    variant="link"
                    onClick={() => onFix(problem.step, problem.field)}
                    aria-label={`Fix ${(problem.label ?? FIELD_LABELS[problem.field!]).toLowerCase()}`}
                    className="ml-5 h-auto min-h-10 shrink-0 justify-start p-0 text-sm sm:ml-0 sm:min-h-8"
                  >
                    Fix
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}

      {sessionExpired && !done && <SessionExpiredBanner />}

      {shownError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/5 p-3 text-sm text-status-failed"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0">
            <p className="min-w-0 break-words">{shownError}</p>
            {error && largestRuns.length > 0 && (
              <ul className="mt-1.5 space-y-0.5 text-[13px]">
                {largestRuns.map((run) => (
                  <li key={run.id}>
                    <Link href={`/workspace/${encodeURIComponent(run.id)}`} className="underline underline-offset-2">
                      {run.name || run.id}
                    </Link>{" "}
                    ({describeBytes(run.bytes)})
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {done ? (
        openJobHref ? (
          <div role="status" className="flex flex-col gap-3 text-sm">
            <p className="flex items-start gap-2 font-medium text-success">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              The submit went through but this page did not update.
            </p>
            <Button asChild className="min-h-10 w-full font-semibold">
              {/* A plain link on purpose: a full page load always shows the
                  server's current page, which is what is out of step here. */}
              <a href={openJobHref}>Open the simulation page</a>
            </Button>
          </div>
        ) : (
          <p role="status" className="flex items-center gap-2 text-sm font-medium text-success">
            <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />
            Submitted — opening the simulation page…
          </p>
        )
      ) : (
        <div className={panel ? "flex flex-col gap-3" : "flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6"}>
          {panel ? null : rerun ? (
            <p className="flex items-start gap-2 text-sm text-warning">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">
                Already published. Running it again repeats a published result and uses compute time.
              </span>
            </p>
          ) : (
            <p className="text-[13px] text-muted-foreground">
              Submitting saves your changes first, then runs it on Anvil and uses compute time.
            </p>
          )}
          <Button
            type="button"
            ref={runRef}
            size="xl"
            disabled={blocked || stage !== "idle"}
            aria-describedby={blocked ? noteId : undefined}
            onClick={start}
            className={cn("w-full shrink-0", panel ? "min-h-[46px] rounded-[14px] text-[14px]" : "sm:w-auto")}
          >
            {stage === "flushing" ? (
              <>
                <Loader2 className="motion-safe:animate-spin" aria-hidden="true" />
                Saving…
              </>
            ) : rerun && (stage === "submitting" || stage === "checking") ? (
              <>
                <Loader2 className="motion-safe:animate-spin" aria-hidden="true" />
                Submitting…
              </>
            ) : (
              <>
                {rerun ? <RotateCw aria-hidden="true" /> : <Send aria-hidden="true" />}
                Run simulation
              </>
            )}
          </Button>
        </div>
      )}

      <AlertDialog
        open={!rerun && (stage === "confirming" || stage === "submitting")}
        // Stay open while the request is in flight: closing would hide the
        // only sign that something is happening.
        onOpenChange={(next) => {
          if (!next && stage === "confirming") setStage("idle");
        }}
      >
        {/* A long variable list makes the summary taller than a phone: scroll
            inside the dialog so Cancel and Submit stay reachable. */}
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>Submit this snapshot draft to Anvil?</AlertDialogTitle>
            <AlertDialogDescription>
              This starts the simulation and spends compute time. Check the summary first.
            </AlertDialogDescription>
          </AlertDialogHeader>

          {saved && compute && (
            <SubmitSummary
              snapshotTitle={basisTitleOf(saved)}
              start={saved.parameters.temporal_range_start}
              end={saved.parameters.temporal_range_end}
              variables={saved.parameters.variables}
              monthly={monthlyNames(
                monthlyField(modelParameters?.status === "ready" ? modelParameters.tree : null),
                saved.parameters.custom_params
              )}
              output={saved.parameters.post_processing ?? snapshotOutput}
              changes={describeChanges(
                saved.parameters.custom_params,
                modelParameters?.status === "ready" ? modelParameters.tree : null,
                saved.parameters.forks,
                saved.basis?.kind === "code"
              )}
              tree={modelParameters?.status === "ready" ? modelParameters.tree : null}
              modelInputs={saved.model_input_ids}
              // a draft from a WBM code version has no snapshot list to differ from: every input is its own choice
              {...(saved.dataset_id && saved.basis?.kind !== "code" ? { datasetId: saved.dataset_id } : { baseModelInputs: [] })}
              cores={compute.cores}
              coresFromSnapshot={compute.coresSource === "snapshot"}
              estimatedSeconds={estimatedRunSeconds(recommended, postProcessing)}
              estimateIncludesPostProcessing={postProcessingShare(recommended, postProcessing) > 0}
              coresWarning={estimate ? null : describeCoresBelowRecommended(saved.slurm_config, recommended)}
              estimate={estimate}
              storage={storage}
              spool={spoolForDisplay(spool)}
            />
          )}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={stage === "submitting"} className="min-h-10 sm:min-h-9">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={stage === "submitting"}
              className="min-h-10 sm:min-h-9"
              onClick={(event) => {
                // Radix closes the dialog on Action; keep it open until the
                // submit has answered.
                event.preventDefault();
                if (stage === "confirming") void confirm();
              }}
            >
              {stage === "submitting" ? (
                <>
                  <Loader2 className="motion-safe:animate-spin" aria-hidden="true" />
                  Submitting…
                </>
              ) : (
                "Run simulation"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {rerun && (
        <NothingChangedDialog
          open={asking}
          unchanged={unchanged}
          snapshotHref={snapshotHref}
          onCancel={() => setAsking(false)}
          onRunAnyway={runAnyway}
          onCloseFocus={() => runRef.current?.focus()}
        />
      )}
    </>
  );

  // A rerun sits below the published results, outside the review panel: no
  // "Submit" section of its own.
  if (panel) return <div className="space-y-4">{body}</div>;
  return rerun ? (
    <div className={`${STEP_CARD} space-y-4 px-5 py-6 sm:px-[30px]`}>{body}</div>
  ) : (
    <DraftSection title="Submit">{body}</DraftSection>
  );
}
