/**
 * What the Model parameters section lists (ADR 0055): the calibration coefficients of the tree (the parameters it gives a
 * `calibration` range), and which of them apply to the draft's setup; and the parameters of the groups that have no
 * section of their own, for the All parameters drawer. A coefficient applies when the process it belongs to is on and its
 * `show_if` holds for what the draft chose, or when the draft holds a value or a message for it. Pure: no React, no network.
 */

import { scopeOf, type ShowEnv } from "@/components/workspace/model-parameters/show-env";
import { describeShowIf, showIfHolds } from "@/lib/workspace/show-if";
import { placedFields, type Placed } from "@/lib/workspace/placement";
import { moduleIsOn, type CustomParams, type ModelParameters } from "@/lib/workspace/model-parameters";

export interface CoefficientItem {
  placed: Placed;
  applies: boolean;
  /** Why it does not apply, in words: "Needs Temperature downscaling by lapse rate", "Used when velocity method is AASH". */
  why: string | null;
}

/** Every coefficient of the tree, in the tree's order, with whether it applies to the draft. */
export function coefficientItems(
  tree: ModelParameters,
  custom: CustomParams | null,
  opened: ReadonlySet<string> | undefined,
  errors: Record<string, string> = {}
): CoefficientItem[] {
  const env: ShowEnv = { tree, custom, opened: opened ?? new Set(), chosen: {} };
  return placedFields(tree)
    .filter((placed) => placed.place.kind === "coefficient")
    .map((placed) => {
      const { field, owner } = placed;
      const held = (custom != null && field.path in custom) || field.path in errors;
      const ownerOn = owner === null || moduleIsOn(owner, custom, opened);
      const scope = scopeOf(placed.siblings, env, placed.parent);
      const shown = showIfHolds(field.show_if, scope);
      if ((ownerOn && shown) || held) return { placed, applies: true, why: null };
      const why = !ownerOn && owner ? `Needs ${owner.name}` : (describeShowIf(field.show_if, scope) ?? "Does not apply to these choices");
      return { placed, applies: false, why };
    });
}

/** The parameters of the groups that have no section: the keys of the All parameters drawer, in the tree's order. */
export function drawerParameters(tree: ModelParameters): Placed[] {
  return placedFields(tree).filter((placed) => placed.place.kind === "parameter");
}

/** The sources the calibration ranges of these coefficients come from, without repeats. */
export function rangeSources(items: readonly CoefficientItem[]): string[] {
  return [...new Set(items.flatMap((i) => (i.placed.field.calibration_source ? [i.placed.field.calibration_source] : [])))];
}
