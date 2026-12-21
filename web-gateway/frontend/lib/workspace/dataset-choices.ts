/**
 * A draft chooses its datasets, and its model inputs follow (ADR 0046): the pure rules the wizard's
 * Datasets card needs. Nothing here touches React or the network.
 *
 * The parameter tree offers a field it marks (`fit: subcategory`) the published datasets of its
 * subcategory from every model input of the catalogue (`DatasetCandidate.model_input`, `.linked`,
 * `.current`). A choice writes `custom_params[field path]` like any other edit, so the Model
 * parameters section shows the same value; what is added here is the draft's list of model inputs
 * (`model_input_ids`), which the server keeps in step on every save and which the wizard previews so
 * that the checks, the published answer and the model parameters are asked about the right inputs
 * before anything is saved. The preview mirrors `app/services/draft_inputs.py`:
 *
 * - **Add.** A dataset chosen from an input the list lacks adds that input, at the end.
 * - **Remove.** An input the draft added that no choice reads any more is dropped. An input of the
 *   snapshot is never dropped, only replaced.
 * - **Replace.** An input of the snapshot may be swapped for another of its category; every field
 *   that read a dataset of the old one moves to the dataset of the same subcategory in the new one
 *   when exactly one has it, and is left for the person to choose otherwise.
 */
import type { DatasetFork } from "@/lib/jobs/types";
import { canonicalForks, forkAt, withFork, withoutFork } from "@/lib/workspace/dataset-forks";
import {
  allModules,
  chooseDataset,
  effectiveValue,
  hasCandidates,
  indexByPath,
  isFileField,
  moduleIsOn,
  pruneColumns,
  resetPath,
  setFieldValue,
  type CustomParams,
  type DatasetCandidate,
  type ModelParameters,
  type ParamField,
  type ParamNode,
} from "@/lib/workspace/model-parameters";

/** A published model input as the wizard names it. */
export interface InputInfo {
  id: string;
  name: string;
  /** The model input's one category (ADR 0045); empty when unknown. */
  category: string;
}

export type CategoryOf = (id: string) => string;

/** A candidate that belongs to the catalogue-wide choice of a marked field. */
const isChoice = (c: DatasetCandidate): boolean => c.model_input !== undefined;

/** Whether the tree marks this field: it is offered datasets of its subcategory. */
export const isMarked = (field: ParamField): boolean => (field.candidates ?? []).some(isChoice);

/** What a marked field is called in the Datasets card: the subcategory of its datasets
 *  ("Precipitation"), which tells `MT_Precip.Primary` from `MT_airT.Primary` where both are labelled
 *  "Primary dataset"; the tree's label where the candidates name none. */
export const fieldTitle = (field: ParamField): string =>
  isFileField(field)
    ? field.label
    : (field.candidates ?? []).find((c) => isChoice(c) && c.subcategory)?.subcategory ?? field.label;

/** The init path of the river network: the file whose change the compute note is about (ADR 0047). */
export const NETWORK_PATH = "Network";

/** The heading the file fields' rows sit under. */
export const FILES_CATEGORY = "Files";

/** The path a candidate is read by, as the final component: for a small mono line that tells two
 *  descriptors of the same file apart. */
export const initName = (value: string): string => value.slice(value.lastIndexOf("/") + 1);

// ─── The model inputs the tree names ─────────────────────────────────────────

/** The inputs the candidates of the tree come from, by id. */
export function inputsOfTree(tree: ModelParameters | null): Map<string, InputInfo> {
  const found = new Map<string, InputInfo>();
  if (!tree) return found;
  const visit = (nodes: readonly ParamNode[]) => {
    for (const node of nodes) {
      if (node.kind === "field") {
        for (const c of node.candidates ?? []) {
          if (c.model_input && !found.has(c.model_input.id)) {
            found.set(c.model_input.id, { id: c.model_input.id, name: c.model_input.name, category: c.model_input.category });
          }
        }
      } else {
        // a module whose own key is chosen (Impervious, Reservoirs) carries its candidates
        if (node.kind === "module") {
          for (const c of node.candidates ?? []) {
            if (c.model_input && !found.has(c.model_input.id)) {
              found.set(c.model_input.id, { id: c.model_input.id, name: c.model_input.name, category: c.model_input.category });
            }
          }
        }
        visit(node.children);
      }
    }
  };
  visit(tree.groups);
  return found;
}

/** The inputs known by id: the tree's candidates and the catalogue's listing, the listing winning. */
export function knownInputs(tree: ModelParameters | null, listed: readonly InputInfo[]): Map<string, InputInfo> {
  const found = inputsOfTree(tree);
  for (const info of listed) found.set(info.id, info);
  return found;
}

export const categoryOfInputs =
  (known: ReadonlyMap<string, InputInfo>): CategoryOf =>
  (id) =>
    known.get(id)?.category ?? "";

// ─── The fields that are chosen ──────────────────────────────────────────────

/** The marked fields of the modules that are on in this draft (the backend offers choices only for
 *  those), in the tree's order. */
export function markedFields(tree: ModelParameters | null, custom: CustomParams | null): ParamField[] {
  const found: ParamField[] = [];
  const visit = (nodes: readonly ParamNode[]) => {
    for (const node of nodes) {
      if (node.kind === "field") {
        if (isMarked(node) && hasCandidates(node)) found.push(node);
      } else if (node.kind === "module") {
        if (moduleIsOn(node, custom)) visit(node.children);
      } else visit(node.children);
    }
  };
  if (tree) visit(tree.groups);
  return found;
}

export interface DatasetRow {
  field: ParamField;
  /** What the field reads in this draft: the draft's own, else the snapshot's. */
  value: string;
  /** The catalogue's dataset for `value`; null for one it does not list (a constant, a file the
   *  snapshot's own init names). */
  candidate: DatasetCandidate | null;
  /** The group the row sits in: the category of the dataset's model input. */
  category: string;
  /** The draft changes it. */
  changed: boolean;
  /** It reads a dataset of a model input this run no longer uses (an input was replaced and the
   *  field had no single match): it needs a choice. */
  orphan: boolean;
}

/** One row per marked field that reads a dataset now. `listed` is the run's list of model inputs. */
export function datasetRows(
  tree: ModelParameters | null,
  custom: CustomParams | null,
  listed: readonly string[]
): DatasetRow[] {
  const rows: DatasetRow[] = [];
  for (const field of markedFields(tree, custom)) {
    const value = effectiveValue(field, custom);
    if (value === null || value.trim() === "") continue;
    // the snapshot's own value may name the data file itself (`NETCDF:<file>:<var>`): the backend marks the dataset that
    // reads that file `current`
    const candidate =
      (field.candidates ?? []).find((c) => c.value === value && isChoice(c)) ??
      (value === field.current ? (field.candidates ?? []).find((c) => c.current === true && isChoice(c)) : undefined) ??
      null;
    const category = isFileField(field)
      ? FILES_CATEGORY
      : candidate?.model_input?.category ??
      (field.candidates ?? []).find(isChoice)?.model_input?.category ??
      "Other";
    const own = candidate?.model_input;
    rows.push({
      field,
      value,
      candidate,
      category,
      changed: custom !== null && Object.prototype.hasOwnProperty.call(custom, field.path),
      orphan: own !== undefined && listed.length > 0 && !listed.includes(own.id),
    });
  }
  // The files come first, the river network before the others (stable: the rest keep the tree's order).
  const rank = (r: DatasetRow) => (r.field.path === NETWORK_PATH ? 0 : isFileField(r.field) ? 1 : 2);
  return rows.sort((a, b) => rank(a) - rank(b));
}

/** The draft reads another river network than the snapshot's. */
export const networkChanged = (rows: readonly DatasetRow[]): boolean =>
  rows.some((r) => r.field.path === NETWORK_PATH && r.changed && r.value !== r.field.current);

/** The note under a changed river network: what the run needs is not estimated for it. */
export const NETWORK_NOTE =
  "The time and memory a run needs depend on the river network, and are not estimated yet for another one. " +
  "The run keeps the snapshot's compute request and builds a spool for this network on its first run.";

/** The note under the river network of a draft from a WBM code version: it has no snapshot to keep a request from, and
 *  the estimate (`estimate_from_cells`) is made from the network's cells and the days of the run. */
export const NETWORK_CODE_NOTE =
  "The run's time and memory are estimated from the cells of this river network and the length of the run.";

/** The note under a changed river network when the estimate is scaled to it. */
export const NETWORK_SCALED_NOTE =
  "The run time and cores are raised when this river network is larger than the snapshot's and kept at the snapshot's measured values when it is smaller. The run builds a spool for it on its first run.";

/**
 * Choose a file for a file field (ADR 0047): `value` is written, and so is the file of the field it is
 * paired with (`candidate.with`: the mask's raster and its table come from one descriptor, and the server
 * refuses a mismatched pair). A file field has no fork. The columns the draft chose of the table it leaves are
 * dropped when the new table does not have them (`pruneColumns`: `tree` says which fields are columns).
 */
export function chooseFile(
  tree: ModelParameters | null,
  custom: CustomParams | null,
  field: ParamField,
  value: string
): CustomParams | null {
  let next = setFieldValue(custom, field, value);
  const partners = field.candidates?.find((c) => c.value === value)?.with ?? null;
  const index = tree ? indexByPath(tree) : null;
  for (const [path, partnerValue] of Object.entries(partners ?? {})) {
    const partner = index?.get(path);
    if (partner?.kind === "field") next = setFieldValue(next, partner, partnerValue);
    else next = { ...next, [path]: partnerValue };
  }
  // the columns chosen of the old table are not the new one's (the mask's ID and name columns)
  return pruneColumns(tree, next);
}

/** Take a file field back to the snapshot's file, and its partner with it. */
export function resetFile(tree: ModelParameters | null, custom: CustomParams | null, field: ParamField): CustomParams | null {
  let next = resetPath(custom, field.path);
  const partners = new Set((field.candidates ?? []).flatMap((c) => Object.keys(c.with ?? {})));
  for (const path of partners) next = resetPath(next, path);
  return pruneColumns(tree, next);
}

/** The rows grouped by category, in the order the categories first appear. */
export function groupRows(rows: readonly DatasetRow[]): { category: string; rows: DatasetRow[] }[] {
  const groups: { category: string; rows: DatasetRow[] }[] = [];
  for (const row of rows) {
    const group = groups.find((g) => g.category === row.category);
    if (group) group.rows.push(row);
    else groups.push({ category: row.category, rows: [row] });
  }
  return groups;
}

/** The dataset a field of the snapshot reads, as a person names it: the catalogue's name, else the
 *  file's name. */
export function snapshotDatasetName(field: ParamField): string {
  const own = (field.candidates ?? []).find((c) => c.current === true && isChoice(c));
  if (own) return own.name;
  const byValue = (field.candidates ?? []).find((c) => c.value === field.current && isChoice(c));
  if (byValue) return byValue.name;
  return field.current ? initName(field.current) : "not set";
}

// ─── What a choice changes ───────────────────────────────────────────────────

/** What a choice (or a swap of a model input) changes: the parameters it changes (`forks` only when
 *  the copies change too) and, for a swap, the run's whole list of model inputs after it. */
export interface DatasetsChange {
  custom: CustomParams | null;
  forks?: DatasetFork[] | null;
  modelInputIds?: string[];
}

/** Choosing `value` for `field`: a file is written with the file it is paired with, a dataset drops
 *  the copy the draft had of the one it replaces. */
export function chooseChange(
  tree: ModelParameters | null,
  custom: CustomParams | null,
  forks: readonly DatasetFork[] | null,
  field: ParamField,
  value: string
): DatasetsChange {
  if (isFileField(field)) return { custom: chooseFile(tree, custom, field, value) };
  const next = chooseDataset(custom, forks, field, value);
  if (JSON.stringify(next.forks) === JSON.stringify(canonicalForks(forks))) return { custom: next.custom };
  return { custom: next.custom, forks: next.forks };
}

/** What the person did to the run's own copy of a dataset while choosing it (the picker's Edit dataset): nothing, or the
 *  copy they ended with (null for none). */
export type ForkEdit = { edited: false } | { edited: true; fork: DatasetFork | null };

/**
 * What applying the picker changes: the choice of `value` (or, with `reset`, the way back to the snapshot's dataset),
 * and, where the person edited the dataset's copy in the picker, that copy in place of the one the choice would keep.
 * A copy of another dataset than `value` is not kept (the copy belongs to the dataset it was made of).
 */
export function applyChoice(
  tree: ModelParameters | null,
  custom: CustomParams | null,
  forks: readonly DatasetFork[] | null,
  field: ParamField,
  value: string,
  edit: ForkEdit = { edited: false },
  reset = false
): DatasetsChange {
  const base = reset ? resetChange(tree, custom, forks, field) : chooseChange(tree, custom, forks, field, value);
  if (reset || !edit.edited || isFileField(field)) return base;
  const from = base.forks !== undefined ? base.forks : (forks ?? null);
  const wanted = edit.fork !== null && edit.fork.original === value ? withFork(from, edit.fork) : withoutFork(from, field.path);
  const next = canonicalForks(wanted);
  return JSON.stringify(next) === JSON.stringify(canonicalForks(forks)) ? { custom: base.custom } : { custom: base.custom, forks: next };
}

/** Taking `field` back to the snapshot's dataset (a file's partner goes with it). */
export function resetChange(
  tree: ModelParameters | null,
  custom: CustomParams | null,
  forks: readonly DatasetFork[] | null,
  field: ParamField
): DatasetsChange {
  if (isFileField(field)) return { custom: resetFile(tree, custom, field) };
  if (forkAt(forks, field.path) !== null) return { custom: resetPath(custom, field.path), forks: withoutFork(forks, field.path) };
  return { custom: resetPath(custom, field.path) };
}

/** The title of the picker for a field. */
export function pickerTitle(field: ParamField): string {
  if (field.path === NETWORK_PATH) return "Region";
  if (field.path === "Runoff_mask.maskFile" || field.path === "Runoff_mask.attFile") return "Aggregation polygons";
  return fieldTitle(field);
}

// ─── The candidates of a field, as the picker groups them ─────────────────────

export interface CandidateGroup {
  input: InputInfo;
  /** The run uses this input (or the choice of one of its datasets would not add anything). */
  linked: boolean;
  candidates: DatasetCandidate[];
}

/** The choice candidates of a field grouped by model input: the inputs the run uses first, each
 *  group in the order the backend sent. */
export function candidateGroups(field: ParamField, listed: readonly string[]): CandidateGroup[] {
  const groups = new Map<string, CandidateGroup>();
  for (const c of field.candidates ?? []) {
    if (!c.model_input) continue;
    const input = c.model_input;
    let group = groups.get(input.id);
    if (!group) {
      group = { input: { id: input.id, name: input.name, category: input.category }, linked: listed.includes(input.id), candidates: [] };
      groups.set(input.id, group);
    }
    group.candidates.push(c);
  }
  return [...groups.values()].sort((a, b) => Number(b.linked) - Number(a.linked));
}

/** The note on a candidate whose input the run does not use yet. */
export function addsNote(input: InputInfo): string {
  return `adds ${input.name}${input.category ? ` (${input.category})` : ""} to this run's model inputs`;
}

// ─── The list of model inputs ────────────────────────────────────────────────

/** `{base input absent from `listed`: the non-base input of its category that stands in its place}`,
 *  each stand-in used once (`draft_inputs.standing_replacements`). */
export function standingReplacements(
  base: readonly string[],
  listed: readonly string[],
  categoryOf: CategoryOf
): Map<string, string> {
  const standing = new Map<string, string>();
  const used = new Set<string>();
  for (const old of base) {
    if (listed.includes(old)) continue;
    const category = categoryOf(old);
    const stand = listed.find((n) => !base.includes(n) && !used.has(n) && categoryOf(n) === category);
    if (stand !== undefined) {
      standing.set(old, stand);
      used.add(stand);
    }
  }
  return standing;
}

/** The model inputs the datasets this draft sets (and the originals of its copies) come from, in the
 *  order a save reads them: the keys of `custom_params` sorted, then the copies. A path two inputs
 *  hold is read from the one already in `listed`. */
export function readsOf(
  tree: ModelParameters | null,
  custom: CustomParams | null,
  forks: readonly DatasetFork[] | null | undefined,
  listed: readonly string[]
): string[] {
  if (!tree) return [];
  const holders = new Map<string, string[]>();
  // the fields of the modules this draft switches on too: their datasets can come from an input it does not link
  for (const field of markedFields(tree, custom)) {
    for (const c of field.candidates ?? []) {
      if (!c.model_input) continue;
      const ids = holders.get(c.value) ?? [];
      if (!ids.includes(c.model_input.id)) ids.push(c.model_input.id);
      holders.set(c.value, ids);
    }
  }
  // and the modules that are on with a key of their own chosen (the dam descriptor of Reservoirs)
  for (const mod of allModules(tree.groups)) {
    if (!moduleIsOn(mod, custom)) continue;
    for (const c of mod.candidates ?? []) {
      if (!c.model_input) continue;
      const ids = holders.get(c.value) ?? [];
      if (!ids.includes(c.model_input.id)) ids.push(c.model_input.id);
      holders.set(c.value, ids);
    }
  }
  const values: string[] = [
    ...Object.keys(custom ?? {})
      .sort()
      .map((path) => (custom as CustomParams)[path]),
    ...(canonicalForks(forks) ?? []).map((f) => f.original),
  ];
  const read: string[] = [];
  for (const value of values) {
    const owners = holders.get(value);
    if (!owners) continue;
    const owner = owners.find((o) => listed.includes(o)) ?? owners[0];
    if (!read.includes(owner)) read.push(owner);
  }
  return read;
}

/** The list after a save (`draft_inputs.reconcile`): `listed` with the inputs the choices read added
 *  at its end, and each input the draft added that nothing reads, and that stands in no base input's
 *  place, dropped. The inputs of the snapshot are never dropped. */
export function reconcileList(
  base: readonly string[],
  listed: readonly string[],
  read: readonly string[],
  categoryOf: CategoryOf
): string[] {
  const grown = [...listed, ...read.filter((i) => !listed.includes(i))];
  const stands = new Set(standingReplacements(base, grown, categoryOf).values());
  return grown.filter((i) => base.includes(i) || stands.has(i) || read.includes(i));
}

/** The run's list of model inputs for a draft: `own` (the draft's stored list, or null for the
 *  snapshot's) kept in step with what the choices read. */
export function effectiveList(
  base: readonly string[],
  own: readonly string[] | null,
  tree: ModelParameters | null,
  custom: CustomParams | null,
  forks: readonly DatasetFork[] | null | undefined,
  categoryOf: CategoryOf
): string[] {
  const listed = own && own.length > 0 ? own : base;
  return reconcileList(base, listed, readsOf(tree, custom, forks, listed), categoryOf);
}

/** What a draft stores: null when the list is its snapshot's own, in its order. */
export const storedList = (base: readonly string[], list: readonly string[]): string[] | null =>
  list.length === base.length && list.every((id, i) => id === base[i]) ? null : [...list];

/** Two lists of model inputs hold the same inputs, whatever their order: what decides whether a
 *  save has anything to send for the list. */
export const sameInputs = (a: readonly string[] | null, b: readonly string[] | null): boolean => {
  const x = [...(a ?? [])].sort();
  const y = [...(b ?? [])].sort();
  return x.length === y.length && x.every((id, i) => id === y[i]);
};

/** The inputs of `list` the snapshot does not link and that stand in no base input's place: the ones a
 *  choice added. */
export function addedInputs(base: readonly string[], list: readonly string[], categoryOf: CategoryOf): string[] {
  const stands = new Set(standingReplacements(base, list, categoryOf).values());
  return list.filter((i) => !base.includes(i) && !stands.has(i));
}

// ─── Replacing an input of the snapshot ──────────────────────────────────────

export interface SwapSlot {
  /** The input of the snapshot the slot belongs to. */
  base: string;
  /** The input in the slot now: `base`, or the one standing in its place. */
  occupant: InputInfo;
  /** The other inputs of the occupant's category it can be swapped for, the snapshot's own first. */
  others: InputInfo[];
}

/** For each input the snapshot links, the other published inputs of its category that could take its
 *  place. A slot with none offers nothing. */
export function swapSlots(
  base: readonly string[],
  listed: readonly string[],
  catalogue: ReadonlyMap<string, InputInfo>,
  categoryOf: CategoryOf
): SwapSlot[] {
  const stands = standingReplacements(base, listed, categoryOf);
  const slots: SwapSlot[] = [];
  for (const b of base) {
    const occupantId = stands.get(b) ?? b;
    if (!listed.includes(occupantId)) continue;
    const occupant = catalogue.get(occupantId);
    if (!occupant || occupant.category === "") continue;
    const others = [...catalogue.values()].filter(
      (i) => i.id !== occupantId && i.category === occupant.category && !listed.includes(i.id)
    );
    const own = catalogue.get(b);
    if (occupantId !== b && own && !others.some((i) => i.id === b)) others.unshift(own);
    others.sort((x, y) => Number(y.id === b) - Number(x.id === b));
    if (others.length > 0) slots.push({ base: b, occupant, others });
  }
  return slots;
}

export interface Swapped {
  listed: string[];
  custom: CustomParams | null;
  forks: DatasetFork[] | null;
  /** The fields that read a dataset of the old input and have no single match in the new one. */
  unmatched: string[];
}

/** Units spelled differently (`mm/day`, `mm day-1`) are not told apart for a swap's match. */
const unitKey = (unit: string): string => unit.toLowerCase().replace(/\s+/g, "");

/**
 * Put `next` in the place of `old` in the list and repoint the fields as the server will
 * (`draft_inputs.repoint`): a marked field that reads a dataset of `old` is given the dataset of the
 * same subcategory in `next` when exactly one has that subcategory and a unit that agrees (or, of
 * several, the one the snapshot itself reads: the way back to an input of the snapshot); its copy
 * follows with the values it sets. A field with no single match is left as it is.
 */
export function swapInput(
  tree: ModelParameters | null,
  listed: readonly string[],
  custom: CustomParams | null,
  forks: readonly DatasetFork[] | null | undefined,
  old: string,
  next: string
): Swapped {
  const after = listed.map((id) => (id === old ? next : id));
  let nextCustom: CustomParams | null = custom;
  let nextForks: DatasetFork[] = [...(forks ?? [])];
  const unmatched: string[] = [];
  for (const field of markedFields(tree, custom)) {
    const value = effectiveValue(field, nextCustom);
    if (value === null || value === "") continue;
    const read = (field.candidates ?? []).find((c) => c.value === value && c.model_input?.id === old);
    if (!read) continue;
    const matches = (field.candidates ?? []).filter(
      (c) =>
        c.model_input?.id === next &&
        read.subcategory !== undefined &&
        c.subcategory === read.subcategory &&
        (!read.unit || !c.unit || unitKey(read.unit) === unitKey(c.unit))
    );
    // Two datasets of the subcategory is no match, unless one of them is the dataset the snapshot itself
    // reads (going back to an input of the snapshot): that one is the person's own starting point.
    const own = matches.length > 1 ? matches.filter((c) => c.current === true) : matches;
    if (own.length !== 1) {
      unmatched.push(field.path);
      continue;
    }
    const target = own[0].value;
    nextCustom = setFieldValue(nextCustom, field, target);
    nextForks = nextForks.map((f) => (f.path === field.path && f.original === value ? { ...f, original: target } : f));
  }
  return { listed: after, custom: nextCustom, forks: canonicalForks(nextForks), unmatched };
}

/** A copy of the field's dataset the run makes (Edit dataset): a choice of another dataset drops it. */
export const hasCopy = (forks: readonly DatasetFork[] | null | undefined, field: ParamField): boolean =>
  forkAt(forks, field.path) !== null;

// ─── What to tell the person ─────────────────────────────────────────────────

/** Precipitation and air temperature that come from different model inputs: a run usually takes both
 *  from one climate product. Null when they agree or one is not read. */
export function mixedProducts(rows: readonly DatasetRow[]): { precipitation: string; temperature: string } | null {
  const of = (label: string) =>
    rows.find((r) => r.candidate?.subcategory === label && r.candidate.model_input !== undefined)?.candidate ?? null;
  const rain = of("Precipitation");
  const temp = of("Mean daily air temperature");
  if (!rain?.model_input || !temp?.model_input) return null;
  if (rain.model_input.id === temp.model_input.id) return null;
  return { precipitation: rain.model_input.name, temperature: temp.model_input.name };
}

/** One line for a model input of the run: its name, category, and how the draft came by it. */
export interface InputLine {
  id: string;
  name: string;
  category: string;
  /** `added`: a chosen dataset needs it. `replaces`: it stands in for an input of the snapshot. */
  kind: "same" | "added" | "replaces";
  replaces?: string;
}

/** The run's model inputs as lines, naming what the draft added and what it replaces. */
export function describeInputs(
  base: readonly string[],
  list: readonly string[],
  known: ReadonlyMap<string, InputInfo>,
  categoryOf: CategoryOf
): InputLine[] {
  const stands = standingReplacements(base, list, categoryOf);
  const replaced = new Map([...stands].map(([old, now]) => [now, old]));
  return list.map((id) => {
    const info = known.get(id);
    const name = info?.name ?? id.slice(0, 8);
    const category = info?.category ?? "";
    const old = replaced.get(id);
    if (old !== undefined) return { id, name, category, kind: "replaces", replaces: known.get(old)?.name ?? old.slice(0, 8) };
    if (!base.includes(id)) return { id, name, category, kind: "added" };
    return { id, name, category, kind: "same" };
  });
}

/** The run uses other model inputs than the snapshot's. */
export const listDiffers = (base: readonly string[], list: readonly string[]): boolean => !sameInputs(base, list);

/**
 * What the drawer starts with selected: the value the row reads when it is one of the listed datasets; else the dataset
 * the backend says the field reads now (`current`), whose value is spelled differently from the init's (a layer suffix,
 * a path); else WBM's default when that is listed. The value itself when none of these is a card (a constant, a file the
 * catalogue does not list).
 */
export function startingValue(field: ParamField, value: string): string {
  const candidates = field.candidates ?? [];
  if (candidates.some((c) => c.value === value)) return value;
  // a constant the draft holds is the current choice, not the snapshot's dataset it replaced
  if (field.edit_as === "number" && value.trim() !== "" && Number.isFinite(Number(value))) return value;
  const now = candidates.find((c) => c.current === true);
  if (now) return now.value;
  if (value === "" && field.default !== null && field.default !== undefined) {
    const fallback = String(field.default);
    if (candidates.some((c) => c.value === fallback)) return fallback;
  }
  return value;
}
