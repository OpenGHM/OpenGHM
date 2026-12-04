"use client";

import { useState } from "react";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DraftPanel } from "@/components/workspace/draft-section";
import { DraftStepHeading } from "@/components/workspace/draft-step-heading";
import { ModelParametersSection } from "@/components/workspace/model-parameters/model-parameters-section";
import type { ComputeEstimate, JobParameters } from "@/lib/jobs/types";
import {
  AIR_MAX_PATH,
  AIR_MEAN_PATH,
  AIR_MIN_PATH,
  airTemperatureForm,
  offersMinMax,
  withAirTemperatureForm,
  type AirTemperatureForm,
} from "@/lib/workspace/code-basis";
import type { DraftContext } from "@/lib/workspace/draft-state";
import type { TreeStep } from "@/lib/workspace/draft-wizard";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

/** What each of these steps is for, in the line under its title. */
const INTRO: Partial<Record<TreeStep, string>> = {
  climate: "The weather the model is driven by, and how evaporation and snow are worked out from it.",
  land: "The soil, the vegetation and land cover, and the glaciers.",
};

/** The air temperature of a draft from a WBM code version is a mean, or a minimum and a maximum, never both
 *  (WBM reads the mean and ignores the others when both are there): a choice of the form, above the fields. */
function AirTemperatureFormChoice({
  form,
  minMax,
  onChange,
}: {
  form: AirTemperatureForm;
  minMax: boolean;
  onChange: (form: AirTemperatureForm) => void;
}) {
  return (
    <div className="space-y-2">
      <div role="group" aria-label="Air temperature form" className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] leading-normal text-muted-foreground">Air temperature as</span>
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
              onClick={() => onChange(option)}
            >
              {option === "mean" ? "Mean" : "Minimum & maximum"}
            </Button>
          );
        })}
      </div>
      {!minMax && (
        <p className="flex items-start gap-1.5 text-[13px] text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>
            The repository publishes no minimum or maximum temperature datasets yet, so air temperature is given as a
            mean.
          </span>
        </p>
      )}
    </div>
  );
}

/**
 * A step of the draft that is a group of the parameter tree (ADR 0052): Climate, Land surface and soil (on the
 * page; Rivers, lakes and groundwater and Water use have no section of their own, ADR 0055, and `elsewhere` leaves
 * out what the page draws in Processes and in Model parameters). The step is the tree's group drawn by `ModelParametersSection`: for
 * Climate and Land surface and soil the parameters a researcher looks for first are rows with drawers (ADR 0054) and
 * the rest sit under "More settings in this section"; for the others a card for each part of the group, its
 * parameters, the datasets it reads (each chosen on its own row) and its processes, each with a switch, its datasets
 * and its settings. The model inputs the run reads are listed on Review, and the
 * checks' messages about a field are under that field.
 *
 * A draft that starts from a WBM code version (ADR 0050) chooses the air temperature on Climate as a mean or as a
 * minimum and a maximum (`AirTemperatureFormChoice`), and shows only the fields of that form; the inputs it must
 * choose are marked Required (`customErrors` carries what the checklist said). Everything is controlled: the
 * wizard owns the values and saves them.
 */
export function DraftTreeStep({
  step,
  ctx,
  datasetId,
  parameters,
  modelInputIds,
  customErrors,
  customError,
  modelParameters,
  onRetryModelParameters,
  onParametersChange,
  estimate = null,
  elsewhere,
  disabled = false,
}: {
  step: Exclude<TreeStep, "region_period" | "outputs">;
  ctx: DraftContext;
  datasetId: string;
  parameters: JobParameters;
  /** The run's list of model inputs as the wizard previews it (ADR 0046); null is the snapshot's. */
  modelInputIds: string[] | null;
  /** What the server said, and for a code basis the checklist, about each key, by init key path. */
  customErrors?: Record<string, string>;
  /** What the server said about the set as a whole, when its keys are in this step. */
  customError?: string | null;
  /** The snapshot's parameter tree (`useModelParameters`); absent, nothing of it is drawn. */
  modelParameters?: ModelParametersState;
  onRetryModelParameters?: () => void;
  onParametersChange: (parameters: JobParameters) => void;
  estimate?: ComputeEstimate | null;
  /** Init key paths another part of the page draws (the processes, the coefficients): left out of this step (ADR 0055). */
  elsewhere?: ReadonlySet<string>;
  /** Everything off, while a submit is under way. */
  disabled?: boolean;
}) {
  const custom = parameters.custom_params;
  const tree = modelParameters?.status === "ready" ? modelParameters.tree : null;
  const isCode = !!ctx.code;
  // The form is the person's choice while nothing is set for either; the keys decide once they are.
  const [form, setForm] = useState<AirTemperatureForm>(() => airTemperatureForm(custom));
  const minMax = offersMinMax(tree);
  const switchForm = (next: AirTemperatureForm) => {
    if (next === form) return;
    setForm(next);
    onParametersChange({ ...parameters, custom_params: withAirTemperatureForm(custom, next) });
  };
  const codeClimate = isCode && step === "climate";
  const hidden = new Set([
    ...(codeClimate ? (form === "mean" ? [AIR_MIN_PATH, AIR_MAX_PATH] : [AIR_MEAN_PATH, "MT_airT.Secondary"]) : []),
    ...(elsewhere ?? []),
  ]);
  const set = (change: Partial<JobParameters>) => onParametersChange({ ...parameters, ...change });

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4 border-0 p-0">
      <DraftStepHeading step={step}>{INTRO[step]}</DraftStepHeading>

      <DraftPanel>
        {modelParameters && (
          <ModelParametersSection
            state={modelParameters}
            step={step}
            datasetId={datasetId}
            custom={custom}
            forks={parameters.forks ?? null}
            errors={customErrors}
            error={customError}
            listed={modelInputIds ?? ctx.dataset?.uses.modelInputs.map((m) => m.id) ?? []}
            period={{ start: parameters.temporal_range_start, end: parameters.temporal_range_end }}
            estimate={estimate}
            hidden={hidden}
            rows
            leads={
              codeClimate
                ? { air_temp: <AirTemperatureFormChoice form={form} minMax={minMax} onChange={switchForm} /> }
                : undefined
            }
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
