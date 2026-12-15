import { showIfHolds, type ShowIfScope } from "@/lib/workspace/show-if";
import {
  allFields,
  allModules,
  effectiveValue,
  moduleIsOn,
  type CustomParams,
  type ModelParameters,
  type ParamField,
  type ParamNode,
} from "@/lib/workspace/model-parameters";

/** The forms of a block that the tree writes as an `input_form` (or `mask_type`) choice that is no init key: which
 *  keys each form is given in. The choice is derived from what is set; the person makes it only while nothing is. */
export interface FormSpec {
  /** The key the tree's expressions name. */
  key: string;
  label: string;
  /** `offered: false` keeps a form readable (a draft that has its keys set is shown in it) but not offered as a
   *  choice: a block whose forms are offered fewer than two shows no choice. */
  options: { value: string; label: string; paths: readonly string[]; offered?: false }[];
}

/** The forms of a block the person may choose between. */
export const offeredForms = (spec: FormSpec): FormSpec["options"] => spec.options.filter((o) => o.offered !== false);
export const FORMS: Readonly<Record<string, FormSpec>> = {
  soil_water: {
    key: "input_form",
    label: "Soil water given as",
    options: [
      { value: "awc", label: "Available water capacity", paths: ["soilAWCapacity"] },
      // Not offered: WBM needs at least one of the two as a dataset, and the catalogue has no field capacity or
      // wilting point dataset. Offer it again once one is published.
      { value: "fc_wp", label: "Field capacity and wilting point", paths: ["FieldCap", "WiltingPoint"], offered: false },
    ],
  },
  air_temp: {
    key: "input_form",
    label: "Air temperature given as",
    options: [
      { value: "mean", label: "A mean", paths: ["MT_airT.Primary", "MT_airT.Secondary"] },
      { value: "min_max", label: "A minimum and a maximum", paths: ["MT_airT.airTmin", "MT_airT.airTmax"] },
    ],
  },
  source_water_by_land_area: {
    key: "mask_type",
    label: "Masks given as",
    options: [
      { value: "polygon", label: "Polygons", paths: ["Runoff_mask.maskFile", "Runoff_mask.attFile", "Runoff_mask.basinIDFile"] },
      { value: "sub_pixel", label: "Sub-pixel fractions", paths: ["Runoff_mask.maskList"] },
    ],
  },
};

export interface ShowEnv {
  tree: ModelParameters | null;
  custom: CustomParams | null;
  opened: ReadonlySet<string>;
  /** The form the person chose for a block that has none set, by the block's key. */
  chosen: Readonly<Record<string, string>>;
}

export const isSet = (v: string | null): boolean => v !== null && v.trim() !== "";

/** A field's value as the expressions read it: the draft's, else the snapshot's, else WBM's default. */
export function readValue(field: ParamField, custom: CustomParams | null): string {
  const v = effectiveValue(field, custom);
  if (v !== null) return v;
  return field.default === null || field.default === undefined ? "" : String(field.default);
}

/** The form of the block `parent` as it stands: the one that has a key set, else the person's choice, else the first. */
export function formOf(spec: FormSpec, env: ShowEnv, parent: string): string {
  const fields = env.tree ? allFields(env.tree.groups) : [];
  for (const o of spec.options) {
    if (o.paths.some((p) => isSet(fields.find((f) => f.path === p) ? effectiveValue(fields.find((f) => f.path === p)!, env.custom) : null))) {
      return o.value;
    }
  }
  return env.chosen[parent] ?? spec.options[0].value;
}

/** Whether no form of the block has anything set: only then is there a choice to make. */
export function formUnset(spec: FormSpec, env: ShowEnv): boolean {
  const fields = env.tree ? allFields(env.tree.groups) : [];
  return spec.options.every((o) =>
    o.paths.every((p) => {
      const f = fields.find((x) => x.path === p);
      return !f || !isSet(effectiveValue(f, env.custom));
    })
  );
}

/** What the tree's expressions are read against in the block `parent` whose nodes are `siblings`. */
export function scopeOf(siblings: readonly ParamNode[], env: ShowEnv, parent: string): ShowIfScope {
  const spec = FORMS[parent];
  const global = env.tree ? allFields(env.tree.groups) : [];
  const find = (key: string): ParamField | undefined =>
    siblings.find((n): n is ParamField => n.kind === "field" && n.key === key) ?? global.find((f) => f.key === key);
  const modules = env.tree ? allModules(env.tree.groups) : [];
  return {
    value: (key) => {
      if (spec && key === spec.key) return formOf(spec, env, parent);
      const f = find(key);
      return f ? readValue(f, env.custom) : null;
    },
    label: (key) => (spec && key === spec.key ? spec.label : (find(key)?.label ?? null)),
    optionLabel: (key, value) => {
      if (spec && key === spec.key) return spec.options.find((o) => o.value === value)?.label.toLowerCase() ?? value;
      return find(key)?.options?.find((o) => o.value === value)?.label ?? value;
    },
    moduleOn: (key) => {
      const m = modules.find((x) => x.key === key);
      return m ? moduleIsOn(m, env.custom, env.opened) : null;
    },
  };
}

/** The nodes without the fields that do not apply to the draft's current choices (the tree's `show_if`): a field the
 *  draft holds a value for, or has a message about, stays. A process's settings are read against the process. */
export function pruneInapplicable(
  nodes: readonly ParamNode[],
  env: ShowEnv,
  errors: Record<string, string>,
  parent: string
): ParamNode[] {
  const scope = scopeOf(nodes, env, parent);
  return nodes.flatMap((node): ParamNode[] => {
    if (node.kind === "field") {
      if (!node.show_if || showIfHolds(node.show_if, scope)) return [node];
      const held = env.custom != null && node.path in env.custom;
      return held || node.path in errors ? [node] : [];
    }
    const children = pruneInapplicable(node.children, env, errors, node.kind === "group" ? node.key : node.key);
    const same = children.length === node.children.length && children.every((c, i) => c === node.children[i]);
    return same ? [node] : [{ ...node, children }];
  });
}

