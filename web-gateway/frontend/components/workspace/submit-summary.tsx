import type { ReactNode } from "react";
import {
  describeDuration,
  describeEstimateWithCache,
  ESTIMATE_RANGE_NOTE,
  describeEstimateMemory,
  describeEstimateWalltime,
  estimateBasisLabel,
  estimatedRunLabel,
  describeUnsupportedField,
  type SpoolDisplay,
} from "@/lib/jobs/compute";
import { ClampedName } from "@/components/common/clamped-name";
import { describeOutput } from "@/components/workspace/output-choice-field";
import { describeBytes, storageLine } from "@/lib/jobs/storage";
import type { ActionFailure, ComputeEstimate, PostProcessingChoice, StorageCheck } from "@/lib/jobs/types";
import { ChangeList } from "@/components/workspace/model-parameters/change-list";
import { ModelInputChanges } from "@/components/workspace/model-input-changes";
import type { ChangedEntry, ModelParameters } from "@/lib/workspace/model-parameters";
import { changeSections } from "@/lib/workspace/draft-changes";
import { allOutputNames, describeOutputNames } from "@/lib/workspace/monthly-outputs";

/** The words a person reads when a submit does not go through. The backend's
 *  own `message` is kept where it is already plain and carries the detail
 *  (SLURM's refusal, the verification link). */
export function describeSubmitFailure(
  failure: Extract<ActionFailure, { reason: "error" }>
): string {
  switch (failure.code) {
    case "not_permitted_to_run":
      return "You are not permitted to run simulations yet. Ask an administrator to allow you to run simulations.";
    case "active_job_limit":
      return "You already have the most active simulations you can have. Wait for one to finish, or cancel one, then submit again.";
    case "unsupported_fields":
      return `These settings cannot run yet: ${(failure.fields ?? [])
        .map(describeUnsupportedField)
        .join(", ")}. Put them back to the model snapshot's own values, save, and submit again.`;
    case "run_over_limit":
    case "wbm_code_withdrawn":
    case "wbm_code_mismatch":
      // The backend's sentence says how long the run is estimated to take and
      // what the limit is; for the two code refusals, which WBM code version
      // and why (the reason it was withdrawn).
      return failure.message;
    case "storage_quota_exceeded":
      // The backend's sentence says what the run needs, what is left and what to delete.
      return failure.message;
    case "answered_by_published":
      return "The model snapshot already publishes these results, so nothing was run. Use Run anyway if you want to run it again.";
    case "not_a_draft":
      return "This snapshot draft was already submitted or was changed in the meantime. Reload the page to see where it stands.";
    default:
      // anvil_unreachable, sbatch_rejected, anvil_not_configured,
      // email_not_verified, account_inactive, invalid_parameters, the
      // unreachable-backend and 5xx sentences of `describeFailure`, ...:
      // whatever the code, the backend's own sentence.
      return failure.message || "The submit did not go through. Your draft is unchanged.";
  }
}

function SummaryRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5 rounded-md bg-muted/40 px-3 py-2 sm:grid-cols-[8rem_1fr] sm:gap-3">
      <dt className="text-[13px] text-muted-foreground sm:pt-0.5">{label}</dt>
      <dd className="min-w-0 break-words font-medium text-foreground">{children}</dd>
    </div>
  );
}

function Recommendation({ show, children }: { show: boolean; children: ReactNode }) {
  return show ? (
    <span className="font-normal text-muted-foreground"> ({children})</span>
  ) : null;
}

/**
 * What a submit will run and spend, for the confirmation dialog: the snapshot,
 * the run period, the output variables, the output, the changed model
 * parameters (`changes`, a row only when there are any), cores and the estimated
 * run time, and whose allocation it is. `cores` is what SLURM will be asked for
 * (`effectiveCompute`); `coresFromSnapshot` says the draft left it unset, which
 * means the snapshot's recommendation. The estimated run time is the
 * snapshot's recommended time as it is (`estimatedRunSeconds`), with its
 * post-processing time added when the run asks for climatology
 * (`estimateIncludesPostProcessing`).
 */
export function SubmitSummary({
  snapshotTitle,
  start,
  end,
  variables,
  monthly = [],
  output = "standard",
  changes = [],
  tree = null,
  modelInputs = null,
  baseModelInputs,
  datasetId,
  cores,
  coresFromSnapshot,
  estimatedSeconds,
  estimateIncludesPostProcessing = false,
  coresWarning = null,
  estimate = null,
  storage = null,
  spool = null,
}: {
  snapshotTitle: string;
  start: string;
  end: string;
  variables: string[];
  /** The ones written monthly only, which are not in `variables`. */
  monthly?: readonly string[];
  /** What the run computes: the draft's choice, else the snapshot's own. */
  output?: PostProcessingChoice;
  /** `describeChanges` of the draft's `custom_params` and dataset copies; empty, no row. */
  changes?: readonly ChangedEntry[];
  /** The snapshot's parameter tree: with it the changes are listed under the settings page's sections (Land surface and
   *  soil, Model parameters), without it as one row. */
  tree?: ModelParameters | null;
  /** The run's own list of model inputs (ADR 0046), drawn when it differs from `baseModelInputs`. */
  modelInputs?: readonly string[] | null;
  /** The snapshot's own list, to tell what the draft changed. */
  baseModelInputs?: readonly string[];
  /** The snapshot, read for its own list when `baseModelInputs` is not given. */
  datasetId?: string;
  cores: number | null;
  coresFromSnapshot: boolean;
  /** How long the run is estimated to take (`estimatedRunSeconds`); null when
   *  the snapshot is unknown. */
  estimatedSeconds: number | null;
  /** The estimate has the snapshot's post-processing time in it. */
  estimateIncludesPostProcessing?: boolean;
  /** `describeCoresBelowRecommended`: shown under Cores, because the dialog is
   *  the last place to notice it. A hint; Submit stays on. */
  coresWarning?: string | null;
  /** What the snapshot's measured run says a submit asks for (ADR 0048); when present it
   *  replaces the cores and the run time above with its own. */
  estimate?: ComputeEstimate | null;
  /** The caller's run storage against the draft's estimate (ADR 0058). */
  storage?: StorageCheck | null;
  /** The spool check's answer, "pending" while asked, or none (ADR 0049). */
  spool?: SpoolDisplay;
}) {
  const cached = estimate ? describeEstimateWithCache(estimate, spool) : null;
  return (
    <>
      <dl className="space-y-1.5 text-sm">
        <SummaryRow label="Model Snapshot">
          <ClampedName lines={3}>{snapshotTitle}</ClampedName>
        </SummaryRow>
        <SummaryRow label="Run period">
          {start} to {end}
        </SummaryRow>
        <SummaryRow label={`Output variables (${allOutputNames(variables, monthly).length})`}>
          {describeOutputNames(variables, monthly) || "None chosen"}
        </SummaryRow>
        <SummaryRow label="Post-processing">{describeOutput(output)}</SummaryRow>
        {modelInputs && modelInputs.length > 0 && (
          <SummaryRow label="Model inputs">
            <ModelInputChanges ids={modelInputs} base={baseModelInputs} datasetId={datasetId} />
          </SummaryRow>
        )}
        {changes.length > 0 &&
          (tree
            ? changeSections(changes, [], tree).map((section) => (
                <SummaryRow key={section.id} label={section.title}>
                  {section.changes.length} changed
                  <ChangeList changes={section.changes} />
                </SummaryRow>
              ))
            : (
                <SummaryRow label="Model parameters">
                  {changes.length} changed
                  <ChangeList changes={changes} />
                </SummaryRow>
              ))}
        <SummaryRow label="Cores">
          {estimate ? estimate.cores : (cores ?? "Not known")}
          <Recommendation show={estimate !== null}>{estimate && describeEstimateMemory(estimate)}</Recommendation>
          <Recommendation show={estimate === null && cores !== null && coresFromSnapshot}>
            model snapshot&apos;s recommendation
          </Recommendation>
          {coresWarning && (
            <span className="mt-1 block text-[13px] font-normal text-warning">{coresWarning}</span>
          )}
        </SummaryRow>
        <SummaryRow label="Estimated run time">
          {estimate
            ? <span title={ESTIMATE_RANGE_NOTE}>{cached?.time}</span>
            : estimatedSeconds !== null
              ? describeDuration(estimatedSeconds)
              : "Not known"}
          <Recommendation show={estimate !== null}>{estimate && estimateBasisLabel(estimate)}</Recommendation>
          <Recommendation show={estimate === null && estimatedSeconds !== null}>
            {estimatedRunLabel(estimateIncludesPostProcessing)}
          </Recommendation>
          {estimate && (
            <span className="mt-1 block text-[13px] font-normal text-muted-foreground">
              {describeEstimateWalltime(estimate)}
            </span>
          )}
          {cached?.notes.map((note) => (
            <span key={note} className="mt-1 block text-[13px] font-normal text-muted-foreground">
              {note}
            </span>
          ))}
        </SummaryRow>
        {storageLine(storage) && (
          <SummaryRow label="Run storage">
            {describeBytes(storage?.estimated_bytes ?? 0)}
            <span className="mt-1 block text-[13px] font-normal text-muted-foreground">{storageLine(storage)}</span>
          </SummaryRow>
        )}
      </dl>
      <p className="text-sm text-muted-foreground">Runs on the shared ees260008 allocation.</p>
    </>
  );
}
