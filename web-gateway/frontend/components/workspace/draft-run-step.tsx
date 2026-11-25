"use client";

import { useId } from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AggregationPolygons } from "@/components/workspace/aggregation-polygons";
import { ComputeSection } from "@/components/workspace/compute-fields";
import { draftField } from "@/components/workspace/draft-field";
import { DraftPanel, DraftSection } from "@/components/workspace/draft-section";
import { DraftStepHeading } from "@/components/workspace/draft-step-heading";
import { ModelParametersSection } from "@/components/workspace/model-parameters/model-parameters-section";
import { OutputChoiceSection } from "@/components/workspace/output-choice-field";
import {
  OutputVariablesSection,
  type VariableOption,
} from "@/components/workspace/output-variables-field";
import type { Recommended } from "@/lib/jobs/compute";
import type { JobParameters, SlurmConfig } from "@/lib/jobs/types";
import {
  orderVariables,
  snapshotVariableOrder,
  type DraftContext,
  type DraftField,
} from "@/lib/workspace/draft-state";
import type { DatasetsChange } from "@/lib/workspace/dataset-choices";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

/**
 * Step 2, "Model & output": what the simulation writes and how it runs. The output
 * variables, whether post-processing runs after the simulation, the polygons the output is
 * summed over (`AggregationPolygons`), the model parameters and cores. Most people keep the
 * defaults, so the variables and compute are a line saying what they hold and a button that
 * opens them (`DraftCollapsible`); what is wrong with them stays in view either way.
 *
 * The Model parameters section (`ModelParametersSection`) is closed until asked for: the
 * parameters of WBM's init for the snapshot's code version, which write
 * `parameters.custom_params`. It needs the snapshot's parameter tree (`modelParameters`,
 * `useModelParameters`, loaded once by the wizard); without it the section is not drawn. The
 * run period, the region and the datasets are on the step before, Region & data.
 *
 * It also has to deal with what a draft can hold that this screen never creates, so that it
 * can be taken away (a submit refuses each of them, ADR 0025). They are shown only when the
 * draft has them:
 * - a stored spatial subset can be removed;
 * - stored variables the snapshot does not list stay in the list, marked, until unticked.
 *
 * With no snapshot (`ctx.dataset` null) there is no variable list beyond what is stored.
 * Variables are stored in the snapshot's own order (`orderVariables`), which `run_overrides`
 * compares as lists. Everything is controlled: the wizard owns the values and saves them.
 */
export function DraftRunStep({
  datasetId,
  ctx,
  parameters,
  slurm,
  recommended,
  modelInputIds,
  serverErrors,
  customErrors,
  modelParameters,
  onRetryModelParameters,
  onParametersChange,
  onSlurmChange,
  disabled = false,
}: {
  datasetId: string;
  ctx: DraftContext;
  parameters: JobParameters;
  slurm: SlurmConfig;
  /** The snapshot's own `recommendedCompute`; null when it could not be loaded. */
  recommended: Recommended | null;
  /** The run's list of model inputs as the wizard previews it (ADR 0046); null is the snapshot's. */
  modelInputIds: string[] | null;
  /** What the server said about a field it did not take. */
  serverErrors: Partial<Record<DraftField, string>>;
  /** What the server said about each custom parameter it refused, by init key
   *  path (`useDraftSaver().customErrors`). */
  customErrors?: Record<string, string>;
  /** The snapshot's parameter tree (`useModelParameters`); absent, no Model
   *  parameters section is drawn. */
  modelParameters?: ModelParametersState;
  onRetryModelParameters?: () => void;
  onParametersChange: (parameters: JobParameters) => void;
  onSlurmChange: (slurm: SlurmConfig) => void;
  /** Everything off, while a submit is under way. */
  disabled?: boolean;
}) {
  const id = useId();
  const dataset = ctx.dataset;
  const set = (change: Partial<JobParameters>) => onParametersChange({ ...parameters, ...change });

  // Variables: the snapshot's, in its order, then the stored ones it does not list.
  const listed: VariableOption[] =
    dataset?.simulation.outputVariables.map((v) => ({
      name: v.name,
      title: `${v.fullName} (${v.unit})`,
      listed: true,
    })) ?? [];
  const known = new Set(listed.map((v) => v.name));
  const options: VariableOption[] = [
    ...listed,
    ...parameters.variables
      .filter((name) => !known.has(name))
      .map((name) => ({ name, title: null, listed: false })),
  ];

  // Cases the toolkit cannot run.
  const spatial = parameters.spatial_domain;

  // The polygons are a file pair: a choice changes `custom_params` and nothing else.
  const onPolygonsChange = ({ custom }: DatasetsChange) => onParametersChange({ ...parameters, custom_params: custom });

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4 border-0 p-0">
      <DraftStepHeading step="run">
        The output variables, post-processing, the model parameters, and how much compute to ask Anvil for.
      </DraftStepHeading>

      <DraftPanel>
        <OutputVariablesSection
          options={options}
          selected={parameters.variables}
          hasSnapshot={dataset !== null}
          onChange={(names) => set({ variables: orderVariables(names, snapshotVariableOrder(ctx)) })}
          error={serverErrors.variables ?? null}
          errorId={`${id}-variables-error`}
          describedBy={serverErrors.variables ? `${id}-variables-error` : undefined}
        />

        <OutputChoiceSection
          dataset={dataset}
          value={parameters.post_processing ?? null}
          variableCount={parameters.variables.length}
          error={serverErrors.postProcessing ?? null}
          onChange={(post_processing) => set({ post_processing })}
        />

        <AggregationPolygons
          tree={modelParameters?.status === "ready" ? modelParameters.tree : null}
          listed={modelInputIds ?? dataset?.uses.modelInputs.map((m) => m.id) ?? []}
          custom={parameters.custom_params}
          forks={parameters.forks ?? null}
          errors={customErrors}
          onChange={onPolygonsChange}
        />

        {modelParameters && (
          <ModelParametersSection
            state={modelParameters}
            datasetId={datasetId}
            custom={parameters.custom_params}
            forks={parameters.forks ?? null}
            errors={customErrors}
            error={serverErrors.custom ?? null}
            onChange={(custom_params, forks) =>
              set(forks === undefined ? { custom_params } : { custom_params, forks })
            }
            onRetry={onRetryModelParameters}
          />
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

        {/* What SLURM is asked for. Account, partition and walltime are the
            gateway's, so only cores are here. */}
        <ComputeSection
          config={slurm}
          recommended={recommended}
          serverErrors={{ cores: serverErrors.cores }}
          onChange={onSlurmChange}
        />
      </DraftPanel>
    </fieldset>
  );
}
