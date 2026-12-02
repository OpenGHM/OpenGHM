"use client";

import { useId } from "react";
import { AlertTriangle, ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DraftBasis } from "@/components/workspace/draft-basis";
import { draftField } from "@/components/workspace/draft-field";
import { DraftPanel, DraftSection, FIELD_INPUT, FIELD_LABEL } from "@/components/workspace/draft-section";
import { DraftStepHeading } from "@/components/workspace/draft-step-heading";
import { ModelParametersSection } from "@/components/workspace/model-parameters/model-parameters-section";
import { RunPeriodBar } from "@/components/workspace/run-period-bar";
import { WizardHelpButton } from "@/components/workspace/wizard-help-panel";
import { checkAggregationWindowFor } from "@/lib/jobs/aggregation-window";
import { describeRunPeriodLimits } from "@/lib/jobs/run-period";
import { checkRunStartFor, isRealDate, type RunStartProblem } from "@/lib/jobs/run-start";
import type { ComputeEstimate, JobParameters } from "@/lib/jobs/types";
import { stepGroup } from "@/lib/workspace/model-parameters";
import { forcingCoverage, wholeYears, withSpinupDefault } from "@/lib/workspace/code-basis";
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
 * Step 1 of the draft, "Region and period": what the draft is based on (a small card), then the tree's
 * `region_period` group: where the simulation runs (the river network), when it runs and whether the model is
 * spun up first.
 *
 * - **Region.** The river network, named as a region (`ModelParametersSection` draws it as a dataset row), and the
 *   grid elevation under Advanced.
 * - **Run period.** The start and end dates with the limits the snapshot allows, stated once in the line under the
 *   two dates (`describeRunPeriodLimits`); a date that breaks them says so in red under its own field, and a bad
 *   start offers the nearest good one. The dates are the lead of the tree's period group, above its calendar.
 * - **Spin-up.** The loops and the spin-up start and end: the tree's own spin-up fields.
 *
 * A draft that starts from a WBM code version (`ctx.code`, ADR 0050) has no snapshot to take a period
 * from: the run period is offered within the common coverage of the forcing chosen on Climate (the bar,
 * the date inputs' limits and a button for the whole years), and picking the start gives the spin-up its
 * default, ten loops over the run's first year (`withSpinupDefault`), which stays editable.
 *
 * It also has to deal with what a draft can hold that no screen creates, so that it can be taken away (a
 * submit refuses it, ADR 0025): a stored spatial subset, shown under "Settings that can't run yet" only when
 * the draft has one, and removable. Everything is controlled: the wizard owns the values and saves them.
 */
export function DraftRegionStep({
  datasetId,
  datasetTitle,
  ctx,
  parameters,
  modelInputIds,
  serverErrors,
  customErrors,
  customError,
  startRefusal,
  checks,
  estimate = null,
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
  /** The run's list of model inputs as the wizard previews it (ADR 0046); null is the snapshot's. */
  modelInputIds: string[] | null;
  /** What the server said about a field it did not take. */
  serverErrors: Partial<Record<DraftField, string>>;
  /** What the server said about each custom parameter it refused, by init key path. */
  customErrors?: Record<string, string>;
  /** What it said about the set as a whole, when its keys are in this step. */
  customError?: string | null;
  /** The server's refusal of the current start (`useDraftSaver().startRefusal`). */
  startRefusal: { message: string; suggestion: string | null } | null;
  /** What the checks of the draft as it stands say about each date: shown when nothing nearer says it. */
  checks?: { start: string | null; end: string | null };
  /** The estimate the checks gave for the draft as it stands (ADR 0048): the note on a changed river network. */
  estimate?: ComputeEstimate | null;
  /** The snapshot's parameter tree (`useModelParameters`), which the region and the spin-up come from. */
  modelParameters?: ModelParametersState;
  onRetryModelParameters?: () => void;
  onParametersChange: (parameters: JobParameters) => void;
  /** Only for a snapshot draft that is not saved yet: back to the Reproduce screen it came from. */
  onBackToReproduce?: () => void;
  disabled?: boolean;
}) {
  const id = useId();
  const dataset = ctx.dataset;
  const isCode = !!ctx.code;
  const tree = modelParameters?.status === "ready" ? modelParameters.tree : null;
  const forcing = isCode ? forcingCoverage(tree, parameters.custom_params) : null;
  const coverage = isCode ? forcing : (dataset?.simulation.temporalCoverage ?? null);
  const set = (change: Partial<JobParameters>) => onParametersChange({ ...parameters, ...change });
  const spatial = parameters.spatial_domain;
  // The start of a code-basis run gives the spin-up its default; the end is the person's.
  const startChange = (value: string): Partial<JobParameters> =>
    isCode
      ? {
          temporal_range_start: value,
          custom_params: withSpinupDefault(parameters.custom_params, parameters.temporal_range_start, value),
        }
      : { temporal_range_start: value };
  const setStart = (value: string) => set(startChange(value));
  const offered = forcing ? wholeYears(forcing) : null;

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
  const limits = isCode
    ? forcing
      ? `The forcing you chose covers ${forcing.start} to ${forcing.end} (limited by ${forcing.limitedBy}). ` +
        "The run starts on January 1 and lies inside that."
      : "Choose the precipitation and air temperature on Climate: the run period is offered within their coverage."
    : describeRunPeriodLimits(dataset);

  const periodInTree =
    tree !== null &&
    (stepGroup(tree.groups, "region_period")?.children ?? []).some((n) => n.kind === "group" && n.key === "period");

  const dates = (
    <>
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
            onChange={(e) => setStart(e.target.value)}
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
                      onClick={() => setStart(suggestion)}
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
        {offered && (start !== offered.start || end !== offered.end) && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-10 sm:min-h-8"
            onClick={() => set({ ...startChange(offered.start), temporal_range_end: offered.end })}
          >
            Use {offered.start} to {offered.end}
          </Button>
        )}
      </div>
    </>
  );

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4 border-0 p-0">
      <DraftStepHeading step="region_period" quiet>
        Where the simulation runs, when it runs, and whether the model is spun up before it.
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
      />

      <DraftPanel>
        {modelParameters && (
          <ModelParametersSection
            state={modelParameters}
            step="region_period"
            datasetId={datasetId}
            custom={parameters.custom_params}
            forks={parameters.forks ?? null}
            errors={customErrors}
            error={customError}
            listed={modelInputIds ?? dataset?.uses.modelInputs.map((m) => m.id) ?? []}
            period={{ start, end }}
            estimate={estimate}
            leads={{ period: dates }}
            onChange={(custom_params, forks) =>
              set(forks === undefined ? { custom_params } : { custom_params, forks })
            }
            onRetry={onRetryModelParameters}
          />
        )}
        {/* The dates do not wait for the tree: without its period group (loading, unreadable, or none) they stand alone. */}
        {!periodInTree && (
          <DraftSection title="Run period" help="period">
            {dates}
          </DraftSection>
        )}

        {spatial !== null && (
          <DraftSection title="Settings that can't run yet">
            <div className="flex flex-col gap-2 text-xs text-warning sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 space-y-1">
                <p className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  This draft has a spatial subset. Only the model snapshot&apos;s whole domain can run:
                  remove it to submit.
                </p>
                <p className="ml-5 font-mono text-muted-foreground">
                  N{spatial.north} S{spatial.south} E{spatial.east} W{spatial.west}
                </p>
                {serverErrors.spatial && <p className="ml-5 text-destructive">{serverErrors.spatial}</p>}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-10 shrink-0 sm:min-h-8"
                {...draftField("spatial")}
                onClick={() => set({ spatial_domain: null })}
              >
                Remove
              </Button>
            </div>
          </DraftSection>
        )}
      </DraftPanel>
    </fieldset>
  );
}
