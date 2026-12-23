"use client";

import { switchBackOnForOutputs } from "@/lib/workspace/process-list";
import { Fragment } from "react";
import { DraftPanel } from "@/components/workspace/draft-section";
import { DraftStepHeading } from "@/components/workspace/draft-step-heading";
import { ModelParametersSection } from "@/components/workspace/model-parameters/model-parameters-section";
import { OutputVariablesRow, PostProcessingRow } from "@/components/workspace/output-rows";
import { SettingsCard } from "@/components/workspace/setting-row";
import type { VariableOption } from "@/components/workspace/output-variables-field";
import type { JobParameters } from "@/lib/jobs/types";
import {
  orderVariables,
  snapshotVariableOrder,
  type DraftContext,
  type DraftField,
} from "@/lib/workspace/draft-state";
import { allOutputNames, monthlyField, monthlyNames, snapshotMonthly, withMonthly, MONTHLY_PATH } from "@/lib/workspace/monthly-outputs";
import { trackingGroups } from "@/lib/workspace/tracking-outputs";
import type { ModelParametersState } from "@/lib/workspace/use-model-parameters";

/**
 * The "Outputs" section of the draft: what the simulation writes, as rows (ADR 0055): the output variables, the
 * output scaling, and whether post-processing runs after the simulation, then what is left of the tree's `outputs`
 * group (ADR 0052) under More settings: the output files and the tracking parameters. The processes of that group
 * (source-water tracking and the polygons it sums over, nitrogen tracking) are Processes' on the page (`hidden`).
 * Without the snapshot's parameter tree the rows are still drawn, and the tree's part is not.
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
  hidden,
  opened,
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
  /** Init key paths another part of the page draws (the processes, the coefficients): left out here (ADR 0055). */
  hidden?: ReadonlySet<string>;
  /** The processes switched on that have nothing chosen yet (`useOpenedProcesses`): what a tracking output needs may be one. */
  opened?: ReadonlySet<string>;
  modelParameters?: ModelParametersState;
  onRetryModelParameters?: () => void;
  onParametersChange: (parameters: JobParameters) => void;
  /** Everything off, while a submit is under way. */
  disabled?: boolean;
}) {
  const dataset = ctx.dataset;
  const set = (change: Partial<JobParameters>) => onParametersChange({ ...parameters, ...change });

  // WBM 26.10.0 can write a variable monthly only (`Output_vars_m`): then every chosen name is daily (the draft's own
  // `variables`) or monthly only (that init key in `custom_params`), never both. Another version has no such choice.
  const tree = modelParameters?.status === "ready" ? modelParameters.tree : null;
  const monthlyOf = monthlyField(tree);
  const monthly = monthlyOf ? monthlyNames(monthlyOf, parameters.custom_params) : null;
  const written = allOutputNames(parameters.variables, monthly ?? []);
  const hiddenHere = monthlyOf ? new Set([...(hidden ?? []), MONTHLY_PATH]) : hidden;

  // Variables: the snapshot's, in its order, then the stored ones it does not list.
  const named = dataset?.simulation.outputVariables ?? ctx.code?.variables ?? [];
  const listed: VariableOption[] = named.map((v) => ({
    name: v.name,
    title: v.fullName ? `${v.fullName} (${v.unit})` : null,
    listed: true,
  }));
  const known = new Set(listed.map((v) => v.name));
  // the outputs that turn on a tracking process have a group of their own (a stored one is not "not in this snapshot")
  const tracking = trackingGroups(
    modelParameters?.status === "ready" ? modelParameters.tree : null,
    parameters.custom_params,
    [...known],
    opened,
    written,
  );
  const tracked = new Set(tracking.flatMap((g) => g.options.map((o) => o.name)));
  const options: VariableOption[] = [
    ...listed,
    ...written
      .filter((name) => !known.has(name) && !tracked.has(name))
      .map((name) => ({ name, title: null, listed: false })),
  ];

  const snapshotNames = dataset?.simulation.outputVariables.filter((v) => !v.monthlyOnly).map((v) => v.name) ?? [];
  const slots = {
    variables: (
      <OutputVariablesRow
        options={options}
        selected={written}
        monthly={monthly}
        snapshotMonthly={snapshotMonthly(monthlyOf)}
        monthlyUnavailable={tree !== null && monthlyOf === null}
        snapshotNames={snapshotNames}
        hasSnapshot={dataset !== null || (ctx.code?.variables.length ?? 0) > 0}
        tracking={tracking}
        error={serverErrors.variables ?? customErrors?.[MONTHLY_PATH] ?? null}
        onChange={(names, months) => {
          // an output a module the draft switched off unlocks brings the module back: the backend refuses the switch-off
          const revived = tree ? switchBackOnForOutputs(tree, parameters.custom_params, names, opened) : parameters.custom_params;
          if (!monthlyOf || months === undefined) {
            return set({
              variables: orderVariables(names, snapshotVariableOrder(ctx)),
              ...(revived !== parameters.custom_params ? { custom_params: revived } : {}),
            });
          }
          const daily = names.filter((n) => !months.includes(n));
          set({
            variables: orderVariables(daily, snapshotVariableOrder(ctx)),
            custom_params: withMonthly(monthlyOf, revived, months),
          });
        }}
      />
    ),
    ...(ctx.code
      ? {}
      : {
          postprocessing: (
            <PostProcessingRow
              dataset={dataset}
              value={parameters.post_processing ?? null}
              variableCount={written.length}
              error={serverErrors.postProcessing ?? null}
              onChange={(post_processing) => set({ post_processing })}
            />
          ),
        }),
  };
  const treeReady = modelParameters?.status === "ready";

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4 border-0 p-0">
      <DraftStepHeading step="outputs">What the simulation writes: the variables, the scaling, post-processing and the output files.</DraftStepHeading>

      <DraftPanel>
        {!treeReady && (
          <SettingsCard label="Outputs settings">
            {Object.entries(slots).map(([key, row]) => (
              <Fragment key={key}>{row}</Fragment>
            ))}
          </SettingsCard>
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
            listed={modelInputIds ?? dataset?.uses.modelInputs.map((m) => m.id) ?? []}
            hidden={hiddenHere}
            rows
            slots={slots}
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
