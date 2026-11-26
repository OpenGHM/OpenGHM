"use client";

import { useState } from "react";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DatasetRowItem } from "@/components/workspace/dataset-row";
import { DraftBasis } from "@/components/workspace/draft-basis";
import { draftField } from "@/components/workspace/draft-field";
import { DraftPanel, DraftSection } from "@/components/workspace/draft-section";
import { DraftStepHeading } from "@/components/workspace/draft-step-heading";
import { useDatasetPicker } from "@/components/workspace/use-dataset-picker";
import { WizardHelpButton } from "@/components/workspace/wizard-help-panel";
import type { CheckFinding, JobParameters } from "@/lib/jobs/types";
import { cn } from "@/lib/utils";
import {
  AIR_MAX_PATH,
  AIR_MIN_PATH,
  airTemperatureForm,
  missingByPath,
  offersMinMax,
  slotField,
  slotsFor,
  withAirTemperatureForm,
  type AirTemperatureForm,
} from "@/lib/workspace/code-basis";
import { NETWORK_PATH, datasetRows, type DatasetRow } from "@/lib/workspace/dataset-choices";
import type { DraftContext, DraftField } from "@/lib/workspace/draft-state";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";
import type { ParamField } from "@/lib/workspace/model-parameters";

const MUTED = "text-xs leading-normal text-muted-foreground";

/** A slot nothing is chosen for: it says so, why it matters and has the one button that fills it. */
function EmptySlot({
  path,
  title,
  hint,
  message,
  onChoose,
}: {
  path: string;
  title: string;
  hint: string;
  /** What the checklist said about it, when it has. */
  message?: string;
  onChoose: () => void;
}) {
  return (
    <li data-dataset-path={path} data-empty className="rounded-lg px-3 py-3">
      <div className="grid gap-x-5 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm leading-snug font-semibold text-foreground">{title}</span>
            <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-xs leading-none font-semibold text-destructive">
              Required
            </span>
          </div>
          <p className="mt-1 text-sm leading-snug text-muted-foreground">Not chosen</p>
          <p className={cn(MUTED, "mt-0.5")}>{hint}</p>
          {message && <p className="mt-1.5 text-xs text-destructive">{message}</p>}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Choose ${title}`}
          className="min-h-10 sm:min-h-8"
          onClick={onChoose}
        >
          Choose
        </Button>
      </div>
    </li>
  );
}

/**
 * Step 1 of a draft that starts from a WBM code version (ADR 0050), "Data": the inputs WBM cannot run
 * without, asked first because the river network decides the grid everything else is read on.
 *
 * - **Region.** The river network, the first thing to choose.
 * - **Required inputs.** Precipitation, air temperature (a mean, or a minimum and a maximum where
 *   the repository publishes both), soil available water capacity and rooting depth: one published
 *   dataset each, chosen with the same picker as everywhere (`useDatasetPicker`). A slot with nothing
 *   chosen is marked Required, says what the backend's checklist said about it (`checks`, matched by
 *   the init key), and stops Next; the wizard owns that and the submit.
 *
 * A choice writes `custom_params[init key]` and the draft's list of model inputs follows, as on any
 * Data step. The datasets of a module are chosen where the module is switched on (Model). Everything
 * is controlled: the wizard owns the values.
 */
export function DraftCodeDataStep({
  ctx,
  parameters,
  modelInputIds,
  serverErrors,
  customErrors,
  checkErrors,
  modelParameters,
  onRetryModelParameters,
  onParametersChange,
  disabled = false,
}: {
  ctx: DraftContext;
  parameters: JobParameters;
  /** The draft's own list of model inputs as the wizard previews it; null is none yet. */
  modelInputIds: string[] | null;
  serverErrors: Partial<Record<DraftField, string>>;
  /** What the server said about each custom parameter it refused, by init key path. */
  customErrors?: Record<string, string>;
  /** The errors of the checks (`useDraftChecks`): the checklist's `required_input` ones say what is missing. */
  checkErrors: readonly CheckFinding[];
  modelParameters?: ModelParametersState;
  onRetryModelParameters?: () => void;
  onParametersChange: (parameters: JobParameters) => void;
  disabled?: boolean;
}) {
  const tree = modelParameters?.status === "ready" ? modelParameters.tree : null;
  const custom = parameters.custom_params;
  const forks = parameters.forks ?? null;
  const listed = modelInputIds ?? [];
  const period = { start: parameters.temporal_range_start, end: parameters.temporal_range_end };
  const rows = datasetRows(tree, custom, listed);
  const rowOf = (path: string): DatasetRow | undefined => rows.find((r) => r.field.path === path);
  const missing = missingByPath(checkErrors);
  const errors = { ...missing, ...customErrors };
  // The form is the person's choice while nothing is set for either; the keys decide once they are.
  const [form, setForm] = useState<AirTemperatureForm>(() => airTemperatureForm(custom));
  const minMax = offersMinMax(tree);

  const { pick, picker } = useDatasetPicker({
    tree,
    rows,
    listed,
    custom,
    forks,
    period,
    // Nothing of the snapshot to go back to: a choice is a choice, not a change.
    changedOf: () => false,
    onChange: ({ custom: next, forks: nextForks }) =>
      onParametersChange(
        nextForks === undefined ? { ...parameters, custom_params: next } : { ...parameters, custom_params: next, forks: nextForks }
      ),
  });

  const switchForm = (next: AirTemperatureForm) => {
    if (next === form) return;
    setForm(next);
    onParametersChange({ ...parameters, custom_params: withAirTemperatureForm(custom, next) });
  };

  const loading = modelParameters?.status === "loading";
  const slot = (path: string, title: string, hint: string) => {
    const row = rowOf(path);
    const field: ParamField | null = slotField(tree, path);
    if (row) {
      return (
        <DatasetRowItem
          key={path}
          row={row}
          title={title}
          changed={false}
          period={period}
          // A chosen slot has nothing missing: only what the server refused is said under it.
          error={customErrors?.[path]}
          onChange={() => pick(row.field)}
          onReset={() => {}}
        />
      );
    }
    return (
      <EmptySlot
        key={path}
        path={path}
        title={title}
        hint={hint}
        message={errors[path]}
        onChoose={() => field && pick(field)}
      />
    );
  };

  const region = slot(NETWORK_PATH, "Region", "The river network: it fixes the grid, the extent and the resolution.");

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4 border-0 p-0">
      <DraftStepHeading step="data" quiet>
        The river network, then the climate and soil data WBM cannot run without.
      </DraftStepHeading>

      <DraftBasis ctx={ctx} datasetId="" fallbackTitle={ctx.code?.title ?? ""} action={<WizardHelpButton />} disabled={disabled} />

      {modelParameters && modelParameters.status !== "ready" && !loading ? (
        <DraftSection title="Region" help="region">
          <div role="status" className="space-y-2 text-sm text-muted-foreground">
            <p>
              {modelParameters.status === "unavailable"
                ? "The datasets can't be shown right now: this WBM version's parameters could not be read."
                : modelParameters.status === "error"
                  ? modelParameters.message
                  : null}
            </p>
            {modelParameters.status === "error" && onRetryModelParameters && (
              <Button type="button" variant="outline" size="sm" className="min-h-10 sm:min-h-8" onClick={onRetryModelParameters}>
                Try again
              </Button>
            )}
          </div>
        </DraftSection>
      ) : (
        <DraftPanel>
          <DraftSection title="Region" help="region">
            {loading ? (
              <div role="status" aria-busy="true" className="space-y-2 px-3 py-3">
                <span className="sr-only">Loading the datasets…</span>
                <Skeleton className="h-4 w-1/4" />
                <Skeleton className="h-4 w-1/2" />
              </div>
            ) : (
              <ul {...draftField("custom")}>{region}</ul>
            )}
          </DraftSection>

          <DraftSection title="Required inputs" help="climate">
            {loading ? (
              <div role="status" aria-busy="true" className="space-y-3">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : (
              <>
                <div role="group" aria-label="Air temperature form" className="flex flex-wrap items-center gap-2">
                  <span className={MUTED}>Air temperature as</span>
                  {(["mean", "min-max"] as const).map((option) => {
                    const off = option === "min-max" && !minMax;
                    return (
                      <Button
                        key={option}
                        type="button"
                        size="sm"
                        variant={form === option ? "default" : "outline"}
                        aria-pressed={form === option}
                        disabled={off}
                        title={off ? "No minimum and maximum temperature datasets are published yet." : undefined}
                        className="min-h-10 sm:min-h-8"
                        onClick={() => switchForm(option)}
                      >
                        {option === "mean" ? "Mean" : "Minimum & maximum"}
                      </Button>
                    );
                  })}
                </div>
                {!minMax && (
                  <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                    <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span>The repository publishes no minimum or maximum temperature datasets yet, so air temperature is given as a mean.</span>
                  </p>
                )}
                <ul aria-label="Required inputs" className="space-y-1" {...draftField("custom")}>
                  {slotsFor(form).flatMap((s) =>
                    s.paths.length === 1
                      ? [slot(s.paths[0], s.title, s.hint)]
                      : [
                          slot(AIR_MIN_PATH, "Minimum air temperature", "Minimum daily temperature."),
                          slot(AIR_MAX_PATH, "Maximum air temperature", "Maximum daily temperature."),
                        ]
                  )}
                </ul>
                {serverErrors.modelInput && <p className="text-xs text-destructive">{serverErrors.modelInput}</p>}
              </>
            )}
          </DraftSection>
        </DraftPanel>
      )}
      {picker}
    </fieldset>
  );
}
