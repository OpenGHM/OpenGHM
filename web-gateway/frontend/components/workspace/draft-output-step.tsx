"use client";

import { useId } from "react";
import { DraftPanel } from "@/components/workspace/draft-section";
import { DraftStepHeading } from "@/components/workspace/draft-step-heading";
import { ModelParametersSection } from "@/components/workspace/model-parameters/model-parameters-section";
import { OutputChoiceSection } from "@/components/workspace/output-choice-field";
import {
  OutputVariablesSection,
  type VariableOption,
} from "@/components/workspace/output-variables-field";
import type { JobParameters } from "@/lib/jobs/types";
import {
  orderVariables,
  snapshotVariableOrder,
  type DraftContext,
  type DraftField,
} from "@/lib/workspace/draft-state";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

/**
 * The "Outputs" step of the draft: what the simulation writes. The output variables, whether
 * post-processing runs after the simulation, then the tree's `outputs` group (ADR 0052): the tracking of
 * water sources by land area (the polygons the output is summed over are chosen on that process's card),
 * nitrogen tracking, and the output files. Without the snapshot's parameter tree the tree's part is not drawn.
 *
 * A draft that starts from a WBM code version (`ctx.code`, ADR 0050) lists every name WBM accepts for that
 * version (`ctx.code.variables`, with the words of those a published snapshot describes), starts at the tree's default (`runoff`,
 * `discharge`), and has no post-processing choice: nothing was published to take it from, and
 * climatology is not offered.
 *
 * With no snapshot (`ctx.dataset` null) there is no variable list beyond what is stored: stored
 * variables the snapshot does not list stay in the list, marked, until unticked (a submit refuses
 * them, ADR 0025). Variables are stored in the snapshot's own order (`orderVariables`), which
 * `run_overrides` compares as lists. Everything is controlled: the wizard owns the values and saves them.
 */
export function DraftOutputStep({
  ctx,
  datasetId,
  parameters,
  modelInputIds,
  serverErrors,
  customErrors,
  customError,
  modelParameters,
  onRetryModelParameters,
  onParametersChange,
  disabled = false,
}: {
  ctx: DraftContext;
  datasetId: string;
  parameters: JobParameters;
  /** The run's list of model inputs as the wizard previews it (ADR 0046); null is the snapshot's. */
  modelInputIds: string[] | null;
  /** What the server said about a field it did not take. */
  serverErrors: Partial<Record<DraftField, string>>;
  /** What the server said about each custom parameter it refused, by init key path. */
  customErrors?: Record<string, string>;
  /** What it said about the set as a whole, when its keys are in this step. */
  customError?: string | null;
  modelParameters?: ModelParametersState;
  onRetryModelParameters?: () => void;
  onParametersChange: (parameters: JobParameters) => void;
  /** Everything off, while a submit is under way. */
  disabled?: boolean;
}) {
  const id = useId();
  const dataset = ctx.dataset;
  const set = (change: Partial<JobParameters>) => onParametersChange({ ...parameters, ...change });

  // Variables: the snapshot's, in its order, then the stored ones it does not list.
  const named = dataset?.simulation.outputVariables ?? ctx.code?.variables ?? [];
  const listed: VariableOption[] = named.map((v) => ({
    name: v.name,
    title: v.fullName ? `${v.fullName} (${v.unit})` : null,
    listed: true,
  }));
  const known = new Set(listed.map((v) => v.name));
  const options: VariableOption[] = [
    ...listed,
    ...parameters.variables
      .filter((name) => !known.has(name))
      .map((name) => ({ name, title: null, listed: false })),
  ];

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4 border-0 p-0">
      <DraftStepHeading step="outputs">
        The variables the simulation writes, post-processing, tracking, and how the output files are made.
      </DraftStepHeading>

      <DraftPanel>
        <OutputVariablesSection
          options={options}
          selected={parameters.variables}
          hasSnapshot={dataset !== null || (ctx.code?.variables.length ?? 0) > 0}
          onChange={(names) => set({ variables: orderVariables(names, snapshotVariableOrder(ctx)) })}
          error={serverErrors.variables ?? null}
          errorId={`${id}-variables-error`}
          describedBy={serverErrors.variables ? `${id}-variables-error` : undefined}
        />

        {!ctx.code && (
          <OutputChoiceSection
            dataset={dataset}
            value={parameters.post_processing ?? null}
            variableCount={parameters.variables.length}
            error={serverErrors.postProcessing ?? null}
            onChange={(post_processing) => set({ post_processing })}
          />
        )}

        {modelParameters && (
          <ModelParametersSection
            state={modelParameters}
            step="outputs"
            datasetId={datasetId}
            custom={parameters.custom_params}
            forks={parameters.forks ?? null}
            errors={customErrors}
            error={customError}
            variables={parameters.variables}
            listed={modelInputIds ?? dataset?.uses.modelInputs.map((m) => m.id) ?? []}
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
