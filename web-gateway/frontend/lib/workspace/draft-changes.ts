import { customStep } from "@/lib/workspace/draft-checks";
import type { DraftContext, DraftLocal } from "@/lib/workspace/draft-state";
import { DRAFT_STEPS, type DraftStep } from "@/lib/workspace/draft-wizard";
import { describeChanges, type ChangedEntry, type ModelParameters } from "@/lib/workspace/model-parameters";

/** What a draft changes from where it started, for the Changes tab and the counts that point at it. */
export interface DraftChanges {
  /** One entry for each parameter the draft changes (for a draft from a WBM code version: sets), in key order. */
  changes: ChangedEntry[];
  /** The same by the step that holds each key, in the steps' order, steps without a change left out. */
  byStep: { step: DraftStep; changes: ChangedEntry[] }[];
  /** How many: what the tab and the Run panel say. A dataset swapped for another repoints its parameters, so it
   *  is among them and the model inputs are not counted again. */
  count: number;
}

export function draftChanges(
  ctx: DraftContext,
  parameters: DraftLocal["parameters"],
  tree: ModelParameters | null
): DraftChanges {
  const changes = describeChanges(parameters.custom_params, tree, parameters.forks, !!ctx.code);
  const byStep = DRAFT_STEPS.map((step) => ({
    step,
    changes: changes.filter((c) => customStep([c.path], tree) === step),
  })).filter((entry) => entry.changes.length > 0);
  return { changes, byStep, count: changes.length };
}
