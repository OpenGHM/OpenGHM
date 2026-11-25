"use client";

import { useId } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DraftBasis } from "@/components/workspace/draft-basis";
import { draftField } from "@/components/workspace/draft-field";
import { DraftPanel, DraftSection, FIELD_INPUT, FIELD_LABEL } from "@/components/workspace/draft-section";
import { DraftStepHeading } from "@/components/workspace/draft-step-heading";
import { SpinupSection } from "@/components/workspace/model-parameters/spinup-section";
import { RunPeriodBar } from "@/components/workspace/run-period-bar";
import { WizardHelpButton } from "@/components/workspace/wizard-help-panel";
import { checkAggregationWindowFor } from "@/lib/jobs/aggregation-window";
import { describeRunPeriodLimits } from "@/lib/jobs/run-period";
import { checkRunStartFor, isRealDate, type RunStartProblem } from "@/lib/jobs/run-start";
import type { JobParameters } from "@/lib/jobs/types";
import type { DraftContext, DraftField } from "@/lib/workspace/draft-state";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

/**
 * The server refused this start. Its message ends with "Start on X instead."
 * (app/services/run_start.py); the field offers that as a button, so the
 * sentence is dropped from the text rather than printed twice.
 */
function serverStartProblem(refusal: { message: string; suggestion: string | null }): RunStartProblem {
  const tail = refusal.suggestion ? ` Start on ${refusal.suggestion} instead.` : null;
  const message = tail && refusal.message.endsWith(tail) ? refusal.message.slice(0, -tail.length) : refusal.message;
  return { message, short: message, suggestion: refusal.suggestion };
}

/**
 * Step 1 of the draft, "Period & spin-up": what the draft is based on (a small card), then the two
 * decisions that come before any other, when the simulation runs and whether the model is spun up
 * first.
 *
 * - **Run period.** The start and end dates with the limits the snapshot allows, stated once in the
 *   line under the two dates (`describeRunPeriodLimits`); a date that breaks them says so in red
 *   under its own field, and a bad start offers the nearest good one.
 * - **Spin-up.** The loops and the spin-up start and end (`SpinupSection`): the tree's spin-up
 *   fields, lifted out of the Model step's parameter tree, written to the same `custom_params` keys.
 *
 * Everything is controlled: the wizard owns the values and saves them.
 */
export function DraftPeriodStep({
  datasetId,
  datasetTitle,
  ctx,
  parameters,
  serverErrors,
  customErrors,
  startRefusal,
  checks,
  modelParameters,
  onRetryModelParameters,
  onParametersChange,
  onBackToReproduce,
  disabled = false,
}: {
  datasetId: string;
  datasetTitle: string;
  ctx: DraftContext;
  parameters: JobParameters;
  /** What the server said about a field it did not take. */
  serverErrors: Partial<Record<DraftField, string>>;
  /** What the server said about each custom parameter it refused, by init key path. */
  customErrors?: Record<string, string>;
  /** The server's refusal of the current start (`useDraftSaver().startRefusal`). */
  startRefusal: { message: string; suggestion: string | null } | null;
  /** What the checks of the draft as it stands say about each date: shown when nothing nearer says it. */
  checks?: { start: string | null; end: string | null };
  /** The snapshot's parameter tree (`useModelParameters`), which the spin-up fields come from. */
  modelParameters?: ModelParametersState;
  onRetryModelParameters?: () => void;
  onParametersChange: (parameters: JobParameters) => void;
  /** Only for a snapshot draft that is not saved yet: back to the Reproduce screen it came from. */
  onBackToReproduce?: () => void;
  disabled?: boolean;
}) {
  const id = useId();
  const dataset = ctx.dataset;
  const coverage = dataset?.simulation.temporalCoverage ?? null;
  const set = (change: Partial<JobParameters>) => onParametersChange({ ...parameters, ...change });

  const { temporal_range_start: start, temporal_range_end: end } = parameters;
  const startProblem =
    checkRunStartFor(dataset, start) ?? (startRefusal ? serverStartProblem(startRefusal) : null);
  const aggregation = checkAggregationWindowFor(dataset, start, end);
  const startText = !isRealDate(start)
    ? "Choose a start date that exists."
    : (startProblem?.short ?? aggregation.startShort ?? serverErrors.start ?? checks?.start ?? null);
  const suggestion = isRealDate(start) ? (startProblem?.suggestion ?? null) : null;
  const endText = !isRealDate(end)
    ? "Choose an end date that exists."
    : isRealDate(start) && start > end
      ? "The end date is before the start date."
      : (aggregation.endShort ?? serverErrors.end ?? checks?.end ?? null);
  const limits = describeRunPeriodLimits(dataset);

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4 border-0 p-0">
      <DraftStepHeading step="period" quiet>
        When the simulation runs, and whether the model is spun up before it.
      </DraftStepHeading>

      <DraftBasis
        ctx={ctx}
        datasetId={datasetId}
        fallbackTitle={datasetTitle}
        action={
          <>
            {onBackToReproduce && (
              <Button
                type="button"
                variant="outline"
                onClick={onBackToReproduce}
                className="min-h-10 rounded-[10px] px-3.5 text-sm font-semibold"
              >
                <ArrowLeft aria-hidden="true" />
                Back to reproduce
              </Button>
            )}
            <WizardHelpButton />
          </>
        }
        disabled={disabled}
      />

      <DraftPanel>
        <DraftSection title="Run period" help="period">
          <div className="grid gap-3.5 sm:grid-cols-2">
            <div className="space-y-[7px]">
              <Label htmlFor={`${id}-start`} className={FIELD_LABEL}>
                Start
              </Label>
              <Input
                id={`${id}-start`}
                {...draftField("start")}
                type="date"
                className={`${FIELD_INPUT} font-mono md:text-sm`}
                min={coverage?.start}
                max={coverage?.end}
                value={start}
                aria-invalid={startText !== null || undefined}
                aria-describedby={`${id}-limits${startText ? ` ${id}-start-error` : ""}`}
                onChange={(e) => set({ temporal_range_start: e.target.value })}
              />
              <div aria-live="polite">
                {startText && (
                  <p id={`${id}-start-error`} className="text-xs text-destructive">
                    {startText}
                    {suggestion && (
                      <>
                        {" "}
                        <Button
                          type="button"
                          variant="link"
                          onClick={() => set({ temporal_range_start: suggestion })}
                          className="h-auto min-h-8 p-0 text-xs"
                        >
                          Use {suggestion}
                        </Button>
                      </>
                    )}
                  </p>
                )}
              </div>
            </div>
            <div className="space-y-[7px]">
              <Label htmlFor={`${id}-end`} className={FIELD_LABEL}>
                End
              </Label>
              <Input
                id={`${id}-end`}
                {...draftField("end")}
                type="date"
                className={`${FIELD_INPUT} font-mono md:text-sm`}
                min={coverage?.start}
                max={coverage?.end}
                value={end}
                aria-invalid={endText !== null || undefined}
                aria-describedby={`${id}-limits${endText ? ` ${id}-end-error` : ""}`}
                onChange={(e) => set({ temporal_range_end: e.target.value })}
              />
              <div aria-live="polite">
                {endText && (
                  <p id={`${id}-end-error`} className="text-xs text-destructive">
                    {endText}
                  </p>
                )}
              </div>
            </div>
          </div>
          <div className="space-y-2">
            <RunPeriodBar coverage={coverage} start={start} end={end} />
            <p id={`${id}-limits`} className="text-sm text-muted-foreground">
              {limits ??
                "The period the model snapshot covers isn't available, so the dates aren't checked against it here."}
            </p>
          </div>
        </DraftSection>

        {modelParameters && (
          <SpinupSection
            state={modelParameters}
            datasetId={datasetId}
            custom={parameters.custom_params}
            forks={parameters.forks ?? null}
            errors={customErrors}
            onChange={(custom_params, forks) =>
              set(forks === undefined ? { custom_params } : { custom_params, forks })
            }
            onRetry={onRetryModelParameters}
          />
        )}
      </DraftPanel>
    </fieldset>
  );
}
