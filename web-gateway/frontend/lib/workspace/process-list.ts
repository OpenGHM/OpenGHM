/**
 * The processes of a draft as the Processes section lists them (ADR 0055): every module of the parameter tree, wherever
 * the tree puts it, and the processes an output variable of the draft turns on (`derived_modules`), each with the state
 * that decides how it is drawn:
 *
 * - `on`: the draft has it on. A row of the section, with a trash button (greyed with a reason while an output variable
 *   keeps it on) and, when it has settings, Edit;
 * - `switched_off`: the snapshot had it on and the draft switched it off. Its row stays, struck through, with Undo;
 * - `can_add`: off, and everything it needs can be chosen from the model input: Add in the drawer;
 * - `unavailable`: off, and the repository lacks what it needs: the reason is shown.
 *
 * A process an output turns on has no switch and is not offered to be added here: it is an entry only while a variable
 * of the draft turns it on (`on`, read-only, its tile points to Outputs). Choosing one of the outputs that would is
 * done in Outputs (`tracking-outputs.ts`).
 *
 * Pure: no React, no network.
 */

import { pruneInapplicable, type ShowEnv } from "@/components/workspace/model-parameters/show-env";
import { initName } from "@/lib/workspace/dataset-choices";
import { isCoefficient, withoutPaths } from "@/lib/workspace/placement";
import { requirementMet } from "@/lib/workspace/tracking-outputs";
import {
  allFields,
  allModules,
  derivedModuleOn,
  effectiveValue,
  hasCandidates,
  isColumnField,
  isConstantForDataset,
  isFileField,
  isSwitchedOn,
  moduleIsOn,
  resetModule,
  type CustomParams,
  type DerivedModule,
  type ModelParameters,
  type ParamField,
  type ParamModule,
} from "@/lib/workspace/model-parameters";

export type ProcessState = "on" | "switched_off" | "can_add" | "unavailable";

export interface ProcessEntry {
  /** The module's init key path, or `derived:<key>`. */
  id: string;
  name: string;
  doc: string | null;
  mod: ParamModule | null;
  derived: DerivedModule | null;
  state: ProcessState;
  /** What it needs to be added ("Needs crop area and crop parameters"), for one that can be. */
  needs: string | null;
  /** Why it cannot be added (`unavailable`), or which output it needs. */
  reason: string | null;
  /** The output variables of the draft that keep it on (it cannot be switched off while they are listed). */
  lockedBy: string[];
  /** The draft changes something of it, or switched it on. */
  changed: boolean;
  /** A process an output turns on that WBM cancels in this draft (its `warn_unless` is unmet): what is missing, in words.
   *  The row is listed, but says it does not run. */
  cancelled?: string | null;
}

/** The filters of the drawer. */
export type ProcessFilter = "all" | "on" | "can_add" | "unavailable";

/** The filter a state belongs to: a process the draft switched off is still "on" for the list (its row is there). */
export const filterOf = (state: ProcessState): Exclude<ProcessFilter, "all"> =>
  state === "switched_off" ? "on" : state;

/** A name inside a sentence: the words that start with a capital and go on in lower case are lower-cased, acronyms and
 *  names that mix digits and capitals are not ("Irrigated Crops" -> "irrigated crops", "3D Groundwater" stays "3D groundwater"). */
export const sentenceCase = (text: string): string => text.replace(/\b[A-Z](?=[a-z])/g, (c) => c.toLowerCase());

const join = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/** "an output ending _rr, _bf or _sm", "an output named streamAge": what turns a derived process on, in words. */
export function triggerText(derived: DerivedModule): string {
  const { output_match: match, output_suffix: suffixes } = derived.on_if;
  if (suffixes && suffixes.length > 0) return `An output ending ${join(suffixes)}`;
  const named = match?.match(/^\^(\w+)\$$/);
  if (named) return `An output named ${named[1]}`;
  return match ? `An output that matches ${match}` : "An output variable";
}

/** The output variables of the draft that turn a derived process on. */
/** "…_rr, …_bf and …_sm", "streamAge": the outputs that would turn a derived process on, short, for a reason. */
export function triggerNames(derived: DerivedModule): string {
  const { output_match: match, output_suffix: suffixes } = derived.on_if;
  if (suffixes && suffixes.length > 0) return suffixes.map((s) => `…${s}`).join(", ");
  const named = match?.match(/^\^(\w+)\$$/);
  return named ? named[1] : (match ?? "an output");
}

export function matchingVariables(derived: DerivedModule, variables: readonly string[]): string[] {
  return variables.filter((name) => derivedModuleOn(derived, [name]));
}

/** The one field of a module that is itself a dataset (`Impervious`): the module's own key, a choice among its
 *  candidates and, where it takes a number, a constant. Null for a module that is not. */
export function ownDatasetField(mod: ParamModule): ParamField | null {
  const candidates = mod.candidates ?? [];
  if (candidates.length === 0 && mod.edit_as !== "number") return null;
  return {
    kind: "field",
    key: mod.key,
    // a module whose key holds the path of a descriptor (`Reservoirs`) is given one, not a dataset
    label: candidates[0]?.kind === "block" ? `${mod.name} data` : "Dataset",
    doc: null,
    tier: mod.tier,
    path: mod.path,
    type: "dataset",
    editable: true,
    required: true,
    forkable: mod.forkable === true,
    edit_as: mod.edit_as ?? null,
    candidates,
    // a module the snapshot has on reads this now; one the draft switches on reads nothing yet
    current: mod.state === "on" ? (mod.current ?? null) : null,
    default: null,
    unit: null,
    options: null,
    min: mod.min ?? null,
    max: mod.max ?? null,
    calibration: null,
    calibration_source: null,
    show_if: null,
  };
}

/** The fields a process must be given before it is added: its own dataset, and the datasets, files, columns and constants
 *  (a dataset a number replaces) its settings require, as the draft's choices make them apply (a form of a block that is not chosen needs nothing). The
 *  calibration coefficients (`coefficients`, by init key path) are not its to be given. */
export function requiredChoices(
  tree: ModelParameters | null,
  mod: ParamModule,
  custom: CustomParams | null = null,
  coefficients: ReadonlySet<string> = new Set()
): ParamField[] {
  const env: ShowEnv = { tree, custom, opened: new Set(), chosen: {} };
  const nodes = pruneInapplicable(withoutPaths(mod.children, coefficients), env, {}, mod.key);
  const own = ownDatasetField(mod);
  const needed = allFields(nodes).filter(
    (f) =>
      f.required === true &&
      !isCoefficient(f) &&
      ((f.editable && hasCandidates(f)) || isColumnField(f) || isConstantForDataset(f))
  );
  return [...(own ? [own] : []), ...needed];
}

/** "Needs crop area, crop parameters and irrigation efficiency", or null when it needs nothing chosen. A process that is
 *  itself a dataset the repository publishes none of (`Impervious`) can only be given a number: it says so. */
export function needsText(tree: ModelParameters | null, mod: ParamModule): string | null {
  const choices = requiredChoices(tree, mod);
  const own = choices.find((f) => f.path === mod.path);
  if (own && !hasCandidates(own) && own.edit_as === "number" && choices.length === 1) {
    return "Needs a constant: no dataset for it is published yet";
  }
  const labels = choices.map((f) =>
    f.path === mod.path ? (f.candidates?.[0]?.kind === "block" ? "a table" : "a dataset") : sentenceCase(f.label)
  );
  return labels.length > 0 ? `Needs ${join(labels)}` : null;
}

/** What a process is set to, for its row: the dataset it reads, as a person names it, else nothing. */
export function processValue(mod: ParamModule, custom: CustomParams | null): string | null {
  const named = (value: string | null | undefined, field: { candidates?: ParamField["candidates"] }): string | null => {
    if (value == null || value.trim() === "") return null;
    return field.candidates?.find((c) => c.value === value)?.name ?? (value.includes("/") ? initName(value) : value);
  };
  if (mod.path in (custom ?? {}) && custom![mod.path] !== "") return named(custom![mod.path], mod);
  if (mod.state === "on" && mod.current) return named(mod.current, mod);
  const values = allFields(mod.children)
    .filter((f) => f.required === true && (hasCandidates(f) || isFileField(f)))
    .flatMap((f) => {
      const value = f.path in (custom ?? {}) ? custom![f.path] : f.current;
      const text = named(value, f);
      return text ? [text] : [];
    });
  if (values.length === 0) return null;
  return values.length > 2 ? `${values.slice(0, 2).join(", ")} and ${values.length - 2} more` : values.join(", ");
}

/** The first sentence of a text: what a process simulates. */
export function firstSentence(text: string | null | undefined): string | null {
  if (!text) return null;
  return text.split(/(?<=[.!?])\s+/)[0] ?? text;
}

/** The glacier module and the suffix of the outputs that track its water: the backend's `_GLACIER_MODULE` and
 *  `_GLACIER_TRACKING_SUFFIX`. */
const GLACIER_MODULE = "Glaciers";
const GLACIER_TRACKING_SUFFIX = "_pg";

/**
 * `custom` with back on every module the snapshot has on that the draft switched off while one of `names` needs it
 * (an output the module unlocks, or a glacier tracking `*_pg` output for the glaciers). The backend refuses a switch-off
 * next to such an output, so ticking one in Outputs brings its module back rather than leaving a refused save.
 */
export function switchBackOnForOutputs(
  tree: ModelParameters,
  custom: CustomParams | null,
  names: readonly string[],
  opened?: ReadonlySet<string>
): CustomParams | null {
  let next = custom;
  for (const mod of allModules(tree.groups)) {
    if (mod.state !== "on" || moduleIsOn(mod, next, opened)) continue;
    const unlocked = new Set(mod.unlocks_outputs ?? []);
    if (names.some((name) => unlocked.has(name) || (mod.path === GLACIER_MODULE && name.endsWith(GLACIER_TRACKING_SUFFIX)))) {
      next = resetModule(next, mod);
    }
  }
  return next;
}

/**
 * Every process of the tree for the draft as it stands, in the tree's order, the processes an output turns on after.
 * `opened` are the modules switched on that have nothing chosen yet (`moduleIsOn`).
 */
export function processEntries(
  tree: ModelParameters,
  custom: CustomParams | null,
  variables: readonly string[],
  opened?: ReadonlySet<string>
): ProcessEntry[] {
  const modules = allModules(tree.groups).map((mod): ProcessEntry => {
    const on = moduleIsOn(mod, custom, opened);
    const switchedOff = mod.state === "on" && !on;
    const unlocked = new Set(mod.unlocks_outputs ?? []);
    // the backend also refuses to switch the glaciers off while a primary-source glacier tracking output (`*_pg`) is
    // listed (`validate._outputs_need`), though the tree does not say the module unlocks it
    const lockedBy = on
      ? variables.filter((name) => unlocked.has(name) || (mod.path === GLACIER_MODULE && name.endsWith(GLACIER_TRACKING_SUFFIX)))
      : [];
    const changed = switchedOff || isSwitchedOn(mod, custom, opened) || (mod.path in (custom ?? {}));
    const base = { id: mod.path, name: mod.name, doc: mod.doc, mod, derived: null, lockedBy, changed };
    if (on) return { ...base, state: "on", needs: null, reason: null };
    if (switchedOff) return { ...base, state: "switched_off", needs: null, reason: null };
    if (mod.switch_on === true) return { ...base, state: "can_add", needs: needsText(tree, mod), reason: null };
    return { ...base, state: "unavailable", needs: null, reason: mod.switch_on_reason ?? "Not available for this snapshot yet." };
  });
  // a process an output turns on is listed while one of the draft's variables does; it is chosen in Outputs
  const derived = (tree.derived_modules ?? []).flatMap((d): ProcessEntry[] => {
    const by = matchingVariables(d, variables);
    if (by.length === 0) return [];
    const missing = (d.warn_unless ?? []).filter((r) => !requirementMet(r, tree, custom, opened));
    return [
      {
        id: `derived:${d.key}`,
        name: d.name,
        doc: d.doc,
        mod: null,
        derived: d,
        state: "on",
        needs: null,
        reason: `${triggerText(d)} turns it on. Change the outputs in Outputs.`,
        lockedBy: by,
        changed: false,
        cancelled:
          missing.length > 0
            ? join(missing.map((r) => (r.kind === "module" ? `${sentenceCase(r.label)} is off` : `${sentenceCase(r.label)} is not set`)))
            : null,
      },
    ];
  });
  return [...modules, ...derived];
}

/** How many of each filter, for the chips of the drawer. */
export function processCounts(entries: readonly ProcessEntry[]): Record<ProcessFilter, number> {
  const counts: Record<ProcessFilter, number> = { all: entries.length, on: 0, can_add: 0, unavailable: 0 };
  for (const entry of entries) counts[filterOf(entry.state)] += 1;
  return counts;
}

/** The entries a search and a filter leave: the search looks in the name, the init key and what it needs or says. */
export function filterProcesses(entries: readonly ProcessEntry[], filter: ProcessFilter, query: string): ProcessEntry[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((entry) => {
    if (filter !== "all" && filterOf(entry.state) !== filter) return false;
    if (words.length === 0) return true;
    const texts = [entry.name, entry.mod?.path, entry.mod?.key, entry.derived?.key, entry.needs, entry.reason, entry.doc]
      .filter((text): text is string => text != null)
      .map((text) => text.toLowerCase());
    // every word must be somewhere in the entry, in any order
    return words.every((word) => texts.some((text) => text.includes(word)));
  });
}

/** The column of a polygon table that holds the IDs (`colID`) and the one that holds the names (`colName`) must differ:
 *  WBM leaves the ID column out of the attributes it looks names up in. The message, by the path of the name column,
 *  when the draft picks the same one for both (the backend's `runoff_mask_columns` refuses it too). */
export function sameColumnProblems(fields: readonly ParamField[], custom: CustomParams | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of fields) {
    if (!name.path.endsWith(".colName")) continue;
    const id = fields.find((f) => f.path === `${name.path.slice(0, -".colName".length)}.colID`);
    if (!id) continue;
    const a = (effectiveValue(id, custom) ?? "").trim();
    const b = (effectiveValue(name, custom) ?? "").trim();
    if (a !== "" && a === b) out[name.path] = `Choose a column other than the ID column (${a}).`;
  }
  return out;
}
