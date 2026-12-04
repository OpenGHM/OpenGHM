/**
 * Which output variables WBM writes monthly only. WBM 26.10.0 has a second list beside `Output_vars`, `Output_vars_m`:
 * a name there is written once a month instead of at the output time step, which is how a researcher cuts disk use.
 * WBM appends it to `Output_vars` before it reads either, so a name is in one list or the other (the backend refuses
 * both). The draft's own `variables` are the daily names; the monthly ones are the `custom_params` entry of that init
 * key, so a saved draft keeps its format. 22.1.1 and 23.9.0 have no such key (the tree does not list it for them):
 * `monthlyField` is null there and the choice is not offered.
 *
 * Pure: no React, no network.
 */

import type { CustomParams, ModelParameters, ParamField } from "@/lib/workspace/model-parameters";
import { allFields } from "@/lib/workspace/model-parameters";

/** The init key of the monthly-only output names. */
export const MONTHLY_PATH = "Output_vars_m";

/** The tree's field of the monthly list; null when the tree is not loaded or the version has none. */
export function monthlyField(tree: ModelParameters | null): ParamField | null {
  return tree ? (allFields(tree.groups).find((f) => f.path === MONTHLY_PATH && f.editable) ?? null) : null;
}

const split = (text: string | null | undefined): string[] => [...new Set((text ?? "").split(/\s+/).filter(Boolean))];

/** The monthly-only names the draft ends with: its own list (`""` removes the snapshot's), else the snapshot's. */
export function monthlyNames(field: ParamField | null, custom: CustomParams | null | undefined): string[] {
  if (!field) return [];
  return split(custom != null && Object.prototype.hasOwnProperty.call(custom, MONTHLY_PATH) ? custom[MONTHLY_PATH] : field.current);
}

/** The snapshot's own monthly-only names. */
export const snapshotMonthly = (field: ParamField | null): string[] => split(field?.current);

/**
 * `custom` with the monthly list set to `names`. The same names as the snapshot's (in any order) is no change and
 * leaves the key out; none where the snapshot has some removes its key (`""`); none where it has none leaves it out.
 */
export function withMonthly(field: ParamField, custom: CustomParams | null, names: readonly string[]): CustomParams | null {
  const rest = { ...custom };
  delete rest[MONTHLY_PATH];
  const own = snapshotMonthly(field);
  const unique = [...new Set(names)];
  if (unique.length === own.length && unique.every((n) => own.includes(n))) {
    return Object.keys(rest).length > 0 ? rest : null;
  }
  // keep the snapshot's order for the names it had, then the new ones
  const ordered = [...own.filter((n) => unique.includes(n)), ...unique.filter((n) => !own.includes(n))];
  rest[MONTHLY_PATH] = ordered.join(" ");
  return rest;
}

/** Every output name the draft writes, daily then monthly only: what a tracking process or a module reads. */
export const allOutputNames = (daily: readonly string[], monthly: readonly string[]): string[] => [
  ...daily,
  ...monthly.filter((n) => !daily.includes(n)),
];
