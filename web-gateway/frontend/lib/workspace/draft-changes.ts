import { customAnchor, customStep } from "@/lib/workspace/draft-checks";
import type { DraftContext, DraftLocal } from "@/lib/workspace/draft-state";
import {
  DRAFT_STEPS,
  SETTINGS_SECTIONS,
  sectionOfStep,
  type Anchor,
  type DraftStep,
  type SectionId,
} from "@/lib/workspace/draft-wizard";
import { runsClimatology } from "@/lib/jobs/compute";
import { listDiffers } from "@/lib/workspace/dataset-choices";
import {
  describeChanges,
  type ChangedEntry,
  type ModelParameters,
} from "@/lib/workspace/model-parameters";
import {
  MONTHLY_PATH,
  chosenMonthly,
  describeOutputNames,
  markedMonthly,
  monthlyField,
  snapshotMonthly,
} from "@/lib/workspace/monthly-outputs";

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
  /** The same by the settings page's section (Where, Climate, When, Land surface and soil, Processes, Model parameters,
   *  Outputs), in the page's order, sections without a change left out: the grouping the Changes tab and the Run
   *  dialog use, so a parameter is named under the section where it is edited. */
  sections: ChangeSection[];
  /** The run settings that differ from the snapshot's, in the order the settings page shows them. Empty for a
   *  draft from a WBM code version, which has no snapshot to differ from. */
  run: RunChange[];
  /** The draft's model inputs differ from the snapshot's, and no swapped dataset already counts for it. */
  modelInputs: boolean;
  /** How many: what the tab and the Run panel say. A dataset swapped for another repoints its parameters, so it
   *  is among them and the model inputs are not counted again. */
  count: number;
}

/** The changes of one section of the settings page. */
export interface ChangeSection {
  id: SectionId;
  /** The section's name on the page ("Land surface and soil"). */
  title: string;
  /** What the section's Edit link names (`?step=`). */
  anchor: Anchor;
  run: RunChange[];
  changes: ChangedEntry[];
}

/** The section of the settings page that edits a parameter key: where the page draws it (a calibration coefficient is
 *  in Model parameters, a module and what is below it in Processes, a spin-up key in When), not the tree's group. */
export const sectionOfPath = (path: string, tree: ModelParameters | null): SectionId =>
  sectionOfStep(customAnchor([path], tree));

/**
 * `changes` and the run settings grouped by the section of the settings page that edits each, in the page's order,
 * sections with nothing left out. The run period is in When, the output variables and post-processing in Outputs.
 */
export function changeSections(
  changes: readonly ChangedEntry[],
  run: readonly RunChange[],
  tree: ModelParameters | null,
): ChangeSection[] {
  const runSection = (r: RunChange): SectionId => (r.field === "start" ? "when" : "outputs");
  return SETTINGS_SECTIONS.map((section) => ({
    id: section.id as SectionId,
    title: section.label as string,
    anchor: section.anchor as Anchor,
    run: run.filter((r) => runSection(r) === section.id),
    changes: changes.filter((c) => sectionOfPath(c.path, tree) === section.id),
  })).filter((section) => section.run.length > 0 || section.changes.length > 0);
}

/** What the output variables of the draft differ by: added, removed, or written at another time step; "" when nothing. */
function outputChange(
  own: { daily: readonly string[]; monthly: readonly string[] },
  now: { daily: readonly string[]; monthly: readonly string[] },
): string {
  const had = [...own.daily, ...own.monthly];
  const has = [...now.daily, ...now.monthly];
  const list = [
    ...now.daily.filter((v) => !had.includes(v)).map((v) => `+${v}`),
    ...now.monthly.filter((v) => !had.includes(v)).map((v) => `+${v} (monthly only)`),
    ...had.filter((v) => !has.includes(v)).map((v) => `−${v}`),
  ].join(", ");
  const toMonthly = now.monthly.filter((v) => own.daily.includes(v)).join(", ");
  const toDaily = now.daily.filter((v) => own.monthly.includes(v)).join(", ");
  return [list, toMonthly && `now monthly only: ${toMonthly}`, toDaily && `now daily: ${toDaily}`].filter(Boolean).join("; ");
}

function runChanges(
  dataset: NonNullable<DraftContext["dataset"]>,
  parameters: DraftLocal["parameters"],
  tree: ModelParameters | null,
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
  const described = dataset.simulation.outputVariables;
  const ownMonthly = tree ? snapshotMonthly(monthlyField(tree)) : markedMonthly(described);
  const own = {
    daily: described.filter((v) => !v.monthlyOnly).map((v) => v.name),
    monthly: ownMonthly,
  };
  const value = outputChange(own, {
    daily: parameters.variables,
    monthly: chosenMonthly(parameters.custom_params, ownMonthly),
  });
  if (value !== "") {
    out.push({
      field: "variables",
      step: "outputs",
      label: "Output variables",
      value,
      was: describeOutputNames(own.daily, own.monthly),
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
  const dataset = ctx.code ? null : ctx.dataset;
  const run = dataset ? runChanges(dataset, parameters, tree) : [];
  // the monthly-only list is part of the output variables' own change, not a second one
  const changes = describeChanges(
    parameters.custom_params,
    tree,
    parameters.forks,
    !!ctx.code,
  ).filter((c) => !(dataset && c.path === MONTHLY_PATH));
  const byStep = DRAFT_STEPS.map((step) => ({
    step,
    changes: changes.filter((c) => customStep([c.path], tree) === step),
  })).filter((entry) => entry.changes.length > 0);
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
    sections: changeSections(changes, run, tree),
    run,
    modelInputs,
    count: changes.length + run.length + (modelInputs ? 1 : 0),
  };
}
