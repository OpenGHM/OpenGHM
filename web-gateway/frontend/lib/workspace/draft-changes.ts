import { customStep } from "@/lib/workspace/draft-checks";
import type { DraftContext, DraftLocal } from "@/lib/workspace/draft-state";
import { DRAFT_STEPS, type DraftStep } from "@/lib/workspace/draft-wizard";
import { runsClimatology } from "@/lib/jobs/compute";
import { listDiffers } from "@/lib/workspace/dataset-choices";
import {
  describeChanges,
  type ChangedEntry,
  type ModelParameters,
} from "@/lib/workspace/model-parameters";

/** A run setting (period, output variables, post-processing) that differs from the snapshot's. */
export interface RunChange {
  /** The field it is edited in, which also tells the step. */
  field: "start" | "variables" | "postProcessing";
  step: DraftStep;
  label: string;
  /** What the draft has. */
  value: string;
  /** What the snapshot has. */
  was: string;
}

/** What a draft changes from where it started, for the Changes tab and the counts that point at it. */
export interface DraftChanges {
  /** One entry for each parameter the draft changes (for a draft from a WBM code version: sets), in key order. */
  changes: ChangedEntry[];
  /** The same by the step that holds each key, in the steps' order, steps without a change left out. */
  byStep: { step: DraftStep; changes: ChangedEntry[] }[];
  /** The run settings that differ from the snapshot's, in the order the settings page shows them. Empty for a
   *  draft from a WBM code version, which has no snapshot to differ from. */
  run: RunChange[];
  /** The draft's model inputs differ from the snapshot's, and no swapped dataset already counts for it. */
  modelInputs: boolean;
  /** How many: what the tab and the Run panel say. A dataset swapped for another repoints its parameters, so it
   *  is among them and the model inputs are not counted again. */
  count: number;
}

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

function runChanges(
  dataset: NonNullable<DraftContext["dataset"]>,
  parameters: DraftLocal["parameters"],
): RunChange[] {
  const out: RunChange[] = [];
  const { start, end } = dataset.simulation.temporalCoverage;
  if (
    parameters.temporal_range_start !== start ||
    parameters.temporal_range_end !== end
  ) {
    out.push({
      field: "start",
      step: "region_period",
      label: "Run period",
      value: `${parameters.temporal_range_start} → ${parameters.temporal_range_end}`,
      was: `${start} → ${end}`,
    });
  }
  const own = dataset.simulation.outputVariables.map((v) => v.name);
  if (!sameSet(parameters.variables, own)) {
    const added = parameters.variables.filter((v) => !own.includes(v));
    const removed = own.filter((v) => !parameters.variables.includes(v));
    out.push({
      field: "variables",
      step: "outputs",
      label: "Output variables",
      value: [
        ...added.map((v) => `+${v}`),
        ...removed.map((v) => `−${v}`),
      ].join(", "),
      was: own.join(", "),
    });
  }
  const ownRuns = runsClimatology(null, dataset.postProcessing);
  if (
    runsClimatology(parameters.post_processing, dataset.postProcessing) !==
    ownRuns
  ) {
    out.push({
      field: "postProcessing",
      step: "outputs",
      label: "Post-processing",
      value: ownRuns ? "standard" : "climatology",
      was: ownRuns ? "climatology" : "standard",
    });
  }
  return out;
}

export function draftChanges(
  ctx: DraftContext,
  parameters: DraftLocal["parameters"],
  tree: ModelParameters | null,
  modelInputIds: readonly string[] | null = null,
): DraftChanges {
  const changes = describeChanges(
    parameters.custom_params,
    tree,
    parameters.forks,
    !!ctx.code,
  );
  const byStep = DRAFT_STEPS.map((step) => ({
    step,
    changes: changes.filter((c) => customStep([c.path], tree) === step),
  })).filter((entry) => entry.changes.length > 0);
  const dataset = ctx.code ? null : ctx.dataset;
  const run = dataset ? runChanges(dataset, parameters) : [];
  // a swapped dataset repoints its parameters, which are counted above: its model input is not counted again
  const modelInputs =
    !!dataset &&
    !!modelInputIds &&
    modelInputIds.length > 0 &&
    listDiffers(
      dataset.uses.modelInputs.map((m) => m.id),
      modelInputIds,
    ) &&
    !changes.some((c) => c.choice);
  return {
    changes,
    byStep,
    run,
    modelInputs,
    count: changes.length + run.length + (modelInputs ? 1 : 0),
  };
}
