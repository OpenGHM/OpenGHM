/**
 * Adding a process that is off (ADR 0055): what it needs from the model input is staged in the drawer's card before
 * anything is written. The datasets and files it requires are filled in where only one fits, left to be chosen where
 * several do, and Add is on once nothing is left. Pure: no React, no network.
 */

import { chooseChange } from "@/lib/workspace/dataset-choices";
import type { DatasetFork } from "@/lib/workspace/dataset-forks";
import { requiredChoices } from "@/lib/workspace/process-list";
import {
  columnChoice,
  effectiveValue,
  indexByPath,
  isColumnField,
  pathsBelow,
  setFieldValue,
  switchOnModule,
  type CustomParams,
  type ModelParameters,
  type ParamField,
  type ParamModule,
} from "@/lib/workspace/model-parameters";

/** The candidates of a field that WBM can read. */
const usable = (field: ParamField) => (field.candidates ?? []).filter((c) => c.disabled === null);

/** Whether a field has a value in the staged draft. */
export const isFilled = (field: ParamField, custom: CustomParams | null): boolean =>
  (effectiveValue(field, custom) ?? "").trim() !== "";

export interface AddStage {
  custom: CustomParams | null;
  forks: DatasetFork[] | null;
  /** The fields given their value because it is the only one that fits (by init key path). */
  only: ReadonlySet<string>;
}

/**
 * The draft with the process switched on: each required scalar at WBM's default (`switchOnModule`), and every
 * dataset, file or column with exactly one choice given it. `forks` are the draft's copies of datasets.
 */
export function stageAdd(
  tree: ModelParameters,
  mod: ParamModule,
  custom: CustomParams | null,
  forks: readonly DatasetFork[] | null,
  coefficients: ReadonlySet<string>
): AddStage {
  let staged = switchOnModule(custom, mod);
  let copies: DatasetFork[] | null = forks ? [...forks] : null;
  const only = new Set<string>();
  // fields are re-read as each choice is made: a file chosen decides the columns, a form the fields that apply
  for (let round = 0; round < 3; round += 1) {
    let changed = false;
    for (const field of requiredChoices(tree, mod, staged, coefficients)) {
      if (isFilled(field, staged)) continue;
      if (isColumnField(field)) {
        const names = columnChoice(field, staged)?.names ?? [];
        if (names.length === 1) {
          staged = setFieldValue(staged, field, names[0]);
          only.add(field.path);
          changed = true;
        }
        continue;
      }
      const choices = usable(field);
      if (choices.length !== 1) continue;
      const next = chooseChange(tree, staged, copies, field, choices[0].value);
      staged = next.custom;
      if (next.forks !== undefined) copies = next.forks;
      only.add(field.path);
      changed = true;
    }
    if (!changed) break;
  }
  return { custom: staged, forks: copies, only };
}

/** What choosing set beside the process's own keys, as a note: "Land cover aggregation to average" (a table that has
 *  only averaged groups sets it, ADR 0047). */
export function alsoSet(
  tree: ModelParameters | null,
  before: CustomParams | null,
  after: CustomParams | null,
  mod: ParamModule
): { label: string; value: string }[] {
  const index = tree ? indexByPath(tree) : null;
  const own = new Set(pathsBelow(mod));
  return Object.entries(after ?? {}).flatMap(([path, value]) => {
    if (own.has(path) || (before ?? {})[path] === value) return [];
    const node = index?.get(path);
    if (!node) return [];
    const label = node.kind === "module" ? node.name : node.label;
    const shown = node.kind === "field" ? (node.options?.find((o) => o.value === value)?.label ?? value) : value;
    return [{ label, value: shown }];
  });
}
