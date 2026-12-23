/**
 * The Model parameters of a draft: the resolved parameter tree the gateway
 * serves for a snapshot (`GET /api/v1/repository/datasets/{id}/model-parameters`),
 * and the pure rules for editing a draft's `parameters.custom_params` with it.
 *
 * `custom_params` maps an init key path (`wbmParam.alpha`) to a string. A module
 * is switched off by `""` on its own path; a scalar field set to `""` is removed from
 * the snapshot's init, so WBM's default applies (`isRemoved`). A module the snapshot has off is
 * switched on by the keys it requires: a block module (`Glaciers`) by its fields,
 * each dataset chosen from the model input's `candidates`; a module that is itself
 * a dataset (`Impervious`) by a value on its own path. A key that equals the snapshot's
 * current value is not kept: the backend drops it on save, so the editor never
 * writes one, and the draft holds only real changes.
 *
 * Nothing here touches React or the network (`use-model-parameters.ts` fetches).
 * The wire names stay as the backend sends them (`code_version`, `switch_off`,
 * `show_if`).
 */

import type { DatasetFork } from "@/lib/jobs/types";
import { canonicalForks, forkAt, forkPaths, forkSummary, withFork, withoutFork } from "@/lib/workspace/dataset-forks";

export type FieldType =
  | "number"
  | "int"
  | "enum"
  | "bool01"
  | "string"
  | "date"
  | "dataset"
  | "file"
  | "list"
  | "column"
  | "block"
  | "flag";

export type Tier = "basic" | "advanced";

export interface FieldOption {
  value: string;
  label: string;
}

/** A dataset of the snapshot's model input that a field can be given: the wire
 *  shape of an entry of `candidates`. */
export interface DatasetCandidate {
  /** The data init as a run init writes it: the value of the key. */
  value: string;
  name: string;
  /** `Code_Name`: not unique in a model input, so `value` is the identity. */
  code: string;
  time_series: string;
  unit: string;
  /** Why WBM cannot read it for this field (shown, and not chosen); null when it can. */
  disabled: string | null;
  /** What a copy of it repairs, when WBM 23.9.0 refuses the file itself (a `Code_Name` that is not
   *  its file name, a non-ASCII byte): it is chosen together with a copy that sets nothing (ADR
   *  0039). Null or absent when the file is read as it is. */
  repair?: string | null;
  /** Where the dataset comes from (ADR 0046). On the candidates of a field of a module that is on: the datasets
   *  of the field's subcategory from every model input of the catalogue. On those of a module being switched on:
   *  the datasets in the field's unit, the inputs the snapshot links first, then the catalogue's other inputs. */
  model_input?: { id: string; name: string; category: string };
  subcategory?: string;
  /** The coverage the model input declares (`null` for a climatology); the files are the truth. */
  temporal_coverage?: { start: string; end: string } | null;
  /** Where it is, as the metadata declares: the model input's extent for a dataset, the `networks[]` entry's own box
   *  for a river network. Null when none is declared (the card then shows no map). */
  spatial_coverage?: { north: number; south: number; east: number; west: number } | null;
  /** The field reads this dataset now. */
  current?: boolean;
  /** The snapshot links the model input that publishes it. Choosing a dataset of another input adds that input to
   *  the draft's model inputs on save (ADR 0046). */
  linked?: boolean;
  /** Only on the candidates of a file field (ADR 0047): what kind of file it is. */
  kind?: "raster" | "table" | "block";
  /** Only on a `block` candidate (`Reservoirs`): the descriptor's top-level text keys, the settings the run reads from
   *  it. They are shown, not edited. */
  block?: Record<string, string> | null;
  /** Only on a file candidate that is a river network its model input lists (`networks[]`): what the
   *  entry states. Either is null when it does not say. */
  network?: { resolution: { value: number; unit: string } | null; cells: number | null } | null;
  /** Only on a file candidate of a paired field: `{partner path: the partner's value}` from the same
   *  descriptor, which is set together with `value`. Null when the field has no partner. */
  with?: Record<string, string> | null;
}

/** The columns of one table file as its header names them (`ParamField.table_columns`). */
export interface TableColumns {
  names: string[];
  /** Why the names could not be had (the table is not ASCII, repeats a name...); null when they were. */
  note: string | null;
}

export interface ParamField {
  kind: "field";
  key: string;
  label: string;
  doc: string | null;
  tier: Tier;
  /** The init key path: the key of `custom_params`. */
  path: string;
  type: FieldType;
  editable: boolean;
  /** `"number"` on a dataset field that WBM also accepts as a constant number: the
   *  wizard edits it as a number, which replaces the dataset for every grid cell.
   *  Null or absent for every other field. */
  edit_as?: "number" | null;
  /** The tree says a module that is on must set it. */
  required?: boolean;
  /** The field takes a data `.init` and the draft can edit the dataset it reads as its own copy
   *  (a fork). Whether it reads one now is for its value to say. */
  forkable?: boolean;
  /** The tree says the data is meant to cover only part of the river network (a mask, the aquifers): the chooser
   *  does not mark a dataset for covering a smaller area than the network. */
  covers_part?: boolean;
  /** The init key paths of the dataset fields that must share one grid with this one (this field included; the tree's
   *  `same_grid` of a module: the glacier melt, area and volume). The chooser marks a dataset of a different grid. */
  same_grid?: string[];
  /** The datasets of the model input in this field's unit that it is given one from, in a
   *  module the snapshot has off and the draft can switch on. Null or absent otherwise: a
   *  field the tree gives no unit has none, and takes a constant where `edit_as` says so. */
  candidates?: DatasetCandidate[] | null;
  /** A column field: the init path of the table file field whose header names the columns it is chosen among
   *  (`Runoff_mask.attFile` for the ID and name columns). Null or absent for every other field. */
  column_of?: string | null;
  /** A column field of a module that is on or can be switched on: the columns of each table the table field is
   *  offered, by the table's value (its file as the draft writes it), each with the reason the names could not be
   *  had (`note`, with no `names`). Null or absent when the field is not chosen here. */
  table_columns?: Record<string, TableColumns> | null;
  /** A column field: the table the snapshot reads now (the value of `column_of`), null when it reads none. */
  column_table?: string | null;
  /** The snapshot init's value as text; null means the key is absent. */
  current: string | null;
  /** WBM's default, resolved for the code version. */
  default: string | number | null;
  unit: string | null;
  options: FieldOption[] | null;
  min: number | null;
  max: number | null;
  /** True when `min` itself is refused (the value must be greater than it). Absent in older fixtures: false. */
  min_exclusive?: boolean;
  /** The range a calibration usually stays in: a hint, not a limit. */
  calibration: [number, number] | null;
  /** Where the calibration range comes from, shown with it. */
  calibration_source: string | null;
  /** The tree's own expression, shown and never evaluated. */
  show_if: string | null;
}

export interface ParamModule {
  kind: "module";
  key: string;
  name: string;
  doc: string | null;
  tier: Tier;
  /** The module's own init key. */
  path: string;
  /** Read from the snapshot's init. */
  state: "on" | "off";
  /** The tree allows switching it off and it is on. */
  switch_off: boolean;
  /** The snapshot has it off and everything it requires can be given from the model input. */
  switch_on?: boolean;
  /** Why not, as a sentence, when it is off and `switch_on` is false. */
  switch_on_reason?: string | null;
  /** The module reads data the category list has no label for and the snapshot has it off: the wizard does not
   *  show it (it shows once the draft has it on). */
  switch_on_hidden?: boolean;
  /** A module that is itself a dataset can have its dataset copied (`ParamField.forkable`). */
  forkable?: boolean;
  /** A module that is itself a dataset (`Impervious`) is switched on by choosing one of these
   *  (datasets in its unit), or by a constant where `edit_as` is `"number"`. */
  candidates?: DatasetCandidate[] | null;
  /** A block module that is on (`Reservoirs`): the descriptor it reads now and its block's settings, shown and not edited. */
  block?: { name: string; values: Record<string, string> } | null;
  edit_as?: "number" | null;
  /** The bounds of the constant a module that is itself a dataset takes (`Impervious`: 0 to 1). */
  min?: number | null;
  max?: number | null;
  /** A module that is itself a dataset and that the snapshot has on: what its key holds now (the snapshot's
   *  dataset path, which need not be one of `candidates`, or its constant). Null or absent otherwise. */
  current?: string | null;
  /** The output variables that need this module: switching it off is refused while the draft lists one. */
  unlocks_outputs?: string[];
  children: ParamNode[];
}

/** A process with no init key: an output variable of the draft turns it on (`on_if`: a regex over the
 *  names, or a list of suffixes). Served beside the tree as `derived_modules`. */
export interface DerivedModule {
  key: string;
  name: string;
  doc: string | null;
  on_if: { output_match?: string; output_suffix?: string[] };
  /** The output names the Outputs section offers for it (none: the tree lists no name, it is not offered). */
  suggested_outputs?: string[];
  /** What must hold in the draft for any of its outputs to run. */
  requires?: DerivedRequirement[];
  /** What an output ending in the suffix also needs (`_pg`: glaciated-area runoff on). */
  requires_for_output?: Record<string, DerivedRequirement[]>;
  /** What WBM cancels the process without, dropping its outputs with no error. */
  warn_unless?: DerivedRequirement[];
}

/** A condition of a derived module, resolved to the init key path the draft is read at: a module that is on
 *  (`module`) or a field, or block of fields starting with `path`, that has a value (`field`). A null path is a node
 *  this WBM version's tree does not have: not met. */
export interface DerivedRequirement {
  path: string | null;
  kind: "module" | "field";
  label: string;
}

export interface ParamGroup {
  kind: "group";
  key: string;
  label: string;
  doc: string | null;
  tier: Tier;
  children: ParamNode[];
}

export type ParamNode = ParamGroup | ParamModule | ParamField;

export interface ModelParameters {
  /** The snapshot's WBM version: "22.1.1", "23.9.0" or "26.10.0". */
  code_version: string;
  groups: ParamNode[];
  derived_modules?: DerivedModule[];
}

export type CustomParams = Record<string, string>;

/** The backend's 422 for a bad `custom_params` (`PATCH /jobs/{id}` and submit). */
export const INVALID_CUSTOM_PARAMS = "invalid_custom_params";
/** The backend's 503 when the snapshot's init could not be read. */
export const INIT_UNAVAILABLE = "init_unavailable";

/** The types the wizard edits; the others are shown, not changed. */
const EDITABLE_TYPES: ReadonlySet<FieldType> = new Set(["number", "int", "enum", "bool01", "string", "date"]);

/** A number as WBM reads it (`isNumber`): a digit before the point, so `.5` is not one. A browser number input hands
 *  `.5` over as typed, and the backend refuses it, so the wizard writes the leading zero: `.5` is `0.5`, `-.5` is
 *  `-0.5`. Anything else is returned as it came. */
export const withLeadingZero = (text: string): string => text.replace(/^([-+]?)\.(?=[0-9])/, "$10.");

/** What a number box hands over for text the browser cannot read as a number (`5e`, `1e400`: `value` is `""` and
 *  `validity.badInput` is set). It is not a number, so `numberProblem` refuses it, and it is not `""`, which means
 *  "remove the key from the init". */
export const UNREADABLE_NUMBER = "?";

const NUMBER_TEXT = /^[-+]?[0-9]+(\.[0-9]*)?([eE][-+]?[0-9]+)?$/;
const INT_TEXT = /^[-+]?[0-9]+$/;
const shortNumber = (x: number): string => String(Number(x.toPrecision(6)));

/**
 * What is wrong with a number typed for a field, in the backend's words (`wbm_init/validate.py`), or null: text that
 * is not a number (or not a whole one for an int), one too large to hold, one outside the field's `min` and `max`.
 * Empty text is not a problem (it removes the key). Only a field typed as a number or an int, or a dataset edited as a constant (`edit_as`), is checked.
 */
export function numberProblem(field: ParamField, text: string | null | undefined): string | null {
  const constant = field.edit_as === "number";
  if (text == null || (!constant && field.type !== "number" && field.type !== "int")) return null;
  // A space around the number is not part of it (a pasted " 7 "): the number is what is between them.
  const t = text.trim();
  if (t === "") return null;
  // A dataset edited as a constant also holds a dataset path once one is chosen (one of the field's datasets, or the
  // snapshot's own): that is not judged. Any other text is a constant the person typed, and has to be a number.
  if (constant && t !== UNREADABLE_NUMBER && !NUMBER_TEXT.test(t)) {
    const dataset = t === field.current || (field.candidates ?? []).some((c) => c.value === t) || (!hasCandidates(field) && t.startsWith("/"));
    if (dataset) return null;
  }
  const whole = field.type === "int";
  if (!(whole ? INT_TEXT : NUMBER_TEXT).test(t)) return whole ? "Use a whole number." : "Use a number like 0.5 or 2e-3.";
  const n = Number(t);
  if (!Number.isFinite(n)) return "The number is too large.";
  const { min, max } = field;
  if (field.min_exclusive && min != null && n <= min) return `Must be greater than ${shortNumber(min)}.`;
  if (min != null && max != null && !(min <= n && n <= max)) return `Must be between ${shortNumber(min)} and ${shortNumber(max)}.`;
  if (min != null && n < min) return `Must be at least ${shortNumber(min)}.`;
  if (max != null && n > max) return `Must be at most ${shortNumber(max)}.`;
  return null;
}

/** What is wrong with any value written into the init, whatever its field (the backend's check, `validate._check`): WBM
 *  reads only ASCII. Null when it is fine. */
export function customValueProblem(text: string | null | undefined): string | null {
  if (text == null) return null;
  return /^[\x00-\x7f]*$/.test(text) ? null : "Use ASCII characters only: WBM cannot read anything else.";
}

/** The `numberProblem`s of the numbers a draft has changed among `fields`, by path: what keeps a drawer's Apply off. */
export function changedNumberProblems(
  fields: readonly ParamField[],
  custom: CustomParams | null | undefined
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fields) {
    if (!isChanged(f.path, custom)) continue;
    const message = numberProblem(f, custom![f.path]);
    if (message) out[f.path] = message;
  }
  return out;
}

/** Whether a field is given a dataset from the model input (a module being switched on). */
export const hasCandidates = (field: ParamField): boolean => field.candidates != null && field.candidates.length > 0;

/** A field that takes a file and not a data `.init` (ADR 0047: the river network, the mask, the basin IDs,
 *  the crop table): its candidates say what kind of file they are. It has no fork. */
export const isFileField = (field: ParamField): boolean => (field.candidates ?? []).some((c) => c.kind !== undefined);

/** A column of a table the draft chooses (`column_of`), of a module that is on or can be switched on: it is chosen
 *  among the columns in the table's header. */
export const isColumnField = (field: ParamField): boolean =>
  field.type === "column" && field.column_of != null && field.table_columns != null;

/** A field the wizard may change: the tree says so, and its type is a scalar, or
 *  it is a dataset edited as a constant number (`edit_as`) or chosen from the
 *  model input (`candidates`), or a column chosen from its table's header. */
export const isEditableField = (field: ParamField): boolean =>
  field.editable && (EDITABLE_TYPES.has(field.type) || field.edit_as === "number" || hasCandidates(field) || isColumnField(field));

/** What a column field is chosen among now: the table the draft reads (`table`: its own choice of the table field,
 *  else the snapshot's), and its columns, or why there are none. `table` is null while the draft has chosen no
 *  table: the person chooses the polygons first. */
export interface ColumnChoice {
  table: string | null;
  names: string[] | null;
  note: string | null;
}

export function columnChoice(field: ParamField, custom: CustomParams | null | undefined): ColumnChoice | null {
  if (!isColumnField(field)) return null;
  const table = (has(custom, field.column_of!) ? custom![field.column_of!] : field.column_table ?? "") || null;
  if (table === null) return { table: null, names: null, note: null };
  const found = field.table_columns?.[table];
  if (!found) return { table, names: null, note: "The columns of this table are not known." };
  return found.note ? { table, names: null, note: found.note } : { table, names: found.names, note: null };
}

/** `custom` without the column fields whose value is not a column of the table the draft reads now: choosing other
 *  polygons leaves the ID and name columns of the old table behind, which no table of the draft has. A column
 *  whose table is not known is left as it is. */
export function pruneColumns(tree: ModelParameters | null, custom: CustomParams | null): CustomParams | null {
  if (!tree || !custom) return custom;
  const next = { ...custom };
  for (const field of allFields(tree.groups)) {
    if (!isColumnField(field) || !has(next, field.path)) continue;
    const choice = columnChoice(field, next);
    if (choice?.names && !choice.names.includes(next[field.path])) delete next[field.path];
  }
  return orNull(next);
}

/** The type the wizard treats a field as: a dataset edited as a number is a number. */
export const valueType = (field: ParamField): FieldType => (field.edit_as === "number" ? "number" : field.type);

/** Whether a field is a dataset the draft would replace with a constant number. */
export const isConstantForDataset = (field: ParamField): boolean =>
  field.edit_as === "number" && isEditableField(field) && !hasCandidates(field);

const has = (custom: CustomParams | null | undefined, path: string): boolean =>
  custom != null && Object.prototype.hasOwnProperty.call(custom, path);

/** A scalar the wizard edits as itself: a number, a choice, a switch or a text (not a date, a dataset, a constant
 *  that replaces a dataset, a column). Only such a field can be removed from the init. */
const REMOVABLE_TYPES: ReadonlySet<FieldType> = new Set(["number", "int", "enum", "bool01", "string"]);
export const isScalarField = (field: ParamField): boolean =>
  field.editable && REMOVABLE_TYPES.has(field.type) && field.edit_as == null && !hasCandidates(field);

/** Whether the person may remove this key from the init: a scalar the snapshot sets and WBM does not require. */
export const isRemovable = (field: ParamField): boolean =>
  isScalarField(field) && field.current !== null && field.required !== true;

/** Whether the draft removes this field from the init (`""` on a field's path): WBM's default applies. */
export const isRemoved = (field: ParamField, custom: CustomParams | null | undefined): boolean =>
  isScalarField(field) && has(custom, field.path) && custom![field.path] === "";

// ─── Reading the tree ────────────────────────────────────────────────────────

/** Every field of the tree, depth first, module children included. */
export function allFields(nodes: readonly ParamNode[]): ParamField[] {
  return nodes.flatMap((node) =>
    node.kind === "field" ? [node] : allFields(node.children)
  );
}

/** Every module of the tree, depth first. */
export function allModules(nodes: readonly ParamNode[]): ParamModule[] {
  return nodes.flatMap((node) =>
    node.kind === "module" ? [node, ...allModules(node.children)] : node.kind === "group" ? allModules(node.children) : []
  );
}

/** The fields and modules below a node, by init key path. */
export function pathsBelow(node: ParamNode): string[] {
  if (node.kind === "field") return [node.path];
  const own = node.kind === "module" ? [node.path] : [];
  return [...own, ...node.children.flatMap(pathsBelow)];
}

/** The top-level group of the tree with that key: a step of the wizard (ADR 0052). */
export function stepGroup(groups: readonly ParamNode[], key: string): ParamGroup | null {
  return groups.find((node): node is ParamGroup => node.kind === "group" && node.key === key) ?? null;
}

/** The step of every field and module of the tree, by init key path: the key of the top-level group that holds
 *  it. */
export function stepsByPath(groups: readonly ParamNode[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const node of groups) {
    if (node.kind !== "group") continue;
    for (const path of pathsBelow(node)) found.set(path, node.key);
  }
  return found;
}

/** A field or module of the tree, by init key path. */
export function indexByPath(tree: ModelParameters): Map<string, ParamField | ParamModule> {
  const found = new Map<string, ParamField | ParamModule>();
  for (const field of allFields(tree.groups)) found.set(field.path, field);
  for (const mod of allModules(tree.groups)) found.set(mod.path, mod);
  return found;
}

// ─── Values ──────────────────────────────────────────────────────────────────

/** Whether two values of a field are the same, as WBM would read them: text
 *  after trimming, and numbers (and 0/1 flags) by value. */
export function sameValue(
  type: FieldType,
  a: string | number | null | undefined,
  b: string | number | null | undefined
): boolean {
  if (a == null || b == null) return a == null && b == null;
  const x = String(a).trim();
  const y = String(b).trim();
  if (x === y) return true;
  if (type === "number" || type === "int" || type === "bool01") {
    if (x === "" || y === "") return false;
    const nx = Number(x);
    const ny = Number(y);
    return Number.isFinite(nx) && Number.isFinite(ny) && nx === ny;
  }
  return false;
}

/** The value a field has in this draft: the draft's own, else the snapshot's.
 *  Null when neither has one. */
export function effectiveValue(field: ParamField, custom: CustomParams | null | undefined): string | null {
  return has(custom, field.path) ? custom![field.path] : field.current;
}

/** Whether the draft changes this key (a field or a module). */
export function isChanged(path: string, custom: CustomParams | null | undefined): boolean {
  return has(custom, path);
}

/** Whether WBM's default is worth showing: there is one, and it is not the
 *  value the snapshot already has. */
export function defaultDiffers(field: ParamField): boolean {
  return field.default !== null && !sameValue(valueType(field), field.current, field.default);
}

/** Whether a module is on in this draft: switched off by `""`, else as the
 *  snapshot's init has it; a module the snapshot has off is on once the draft
 *  sets something of it, or while it is `opened` (switched on, nothing chosen yet). */
export function moduleIsOn(
  mod: ParamModule,
  custom: CustomParams | null | undefined,
  opened?: ReadonlySet<string>
): boolean {
  if (has(custom, mod.path)) return custom![mod.path] !== "";
  if (mod.state === "on") return true;
  return opened?.has(mod.path) === true || mod.children.flatMap(pathsBelow).some((path) => has(custom, path));
}

/** Whether one of the draft's output variables turns a derived module on. */
export function derivedModuleOn(mod: DerivedModule, variables: readonly string[]): boolean {
  const { output_match: match, output_suffix: suffixes } = mod.on_if;
  let re: RegExp | null = null;
  try {
    re = match ? new RegExp(match) : null;
  } catch {
    re = null;
  }
  return variables.some((name) => (re ? re.test(name) : false) || (suffixes ?? []).some((end) => name.endsWith(end)));
}

/** The human water-use modules (by key) that the natural-flow preset switches off. */
export const HUMAN_WATER_USE_MODULES: readonly string[] = [
  "irrigated_crops",
  "reservoirs",
  "inter_basin_transfers",
  "water_demand",
];

/** The human water-use modules the draft has on and can switch off, as the module's own switch would:
 *  the snapshot's own modules that are on, and the ones the draft switched on. */
export function naturalFlowModules(
  nodes: readonly ParamNode[],
  custom: CustomParams | null | undefined,
  opened?: ReadonlySet<string>
): ParamModule[] {
  return allModules(nodes).filter(
    (mod) =>
      HUMAN_WATER_USE_MODULES.includes(mod.key) &&
      moduleIsOn(mod, custom, opened) &&
      (isSwitchedOn(mod, custom, opened) || mod.switch_off)
  );
}

/** What the natural-flow preset changes: `custom` as each module's own off switch would leave it (a
 *  module the draft switched on goes back to its reset; one the snapshot has on is switched off), the
 *  output variables the modules unlock and the draft still lists (`removedVariables`, which the
 *  backend would refuse the switch-off for), and `variables` without them. */
export function planNaturalFlow(
  mods: readonly ParamModule[],
  custom: CustomParams | null,
  variables: readonly string[],
  opened?: ReadonlySet<string>
): { custom: CustomParams | null; variables: string[]; removedVariables: string[] } {
  let next = custom;
  for (const mod of mods) next = isSwitchedOn(mod, custom, opened) ? resetModule(next, mod) : switchOffModule(next, mod);
  const needed = new Set(mods.flatMap((mod) => mod.unlocks_outputs ?? []));
  const removedVariables = variables.filter((name) => needed.has(name));
  return { custom: next, variables: variables.filter((name) => !needed.has(name)), removedVariables };
}

/** Whether the draft switches on a module the snapshot has off. */
export function isSwitchedOn(
  mod: ParamModule,
  custom: CustomParams | null | undefined,
  opened?: ReadonlySet<string>
): boolean {
  return mod.state === "off" && moduleIsOn(mod, custom, opened);
}

/** A constant as the init writes it: `00012` and `1e3` are `12` and `1000`, `1e-3` is `0.001`. Text that is no finite
 *  number is returned as it is. */
export function normalNumber(text: string): string {
  const t = text.trim();
  return isPlainNumber(t) ? String(Number(t)) : text;
}

const isPlainNumber = (t: string): boolean => /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(t) && Number.isFinite(Number(t));

/** A value as a person reads it: an option's label, a flag as On/Off, and the
 *  unit after a number. `null` is "Not set". */
export function displayValue(field: ParamField, value: string | number | null): string {
  if (value === null || value === undefined) return "Not set";
  const text = String(value);
  const dataset = field.candidates?.find((c) => c.value === text);
  if (dataset) return dataset.name;
  if (field.type === "enum") {
    const option = field.options?.find((o) => o.value === text);
    return option ? option.label : text;
  }
  if (field.type === "bool01") {
    if (text === "1") return "On";
    if (text === "0") return "Off";
    return text;
  }
  // A constant given to a dataset field is shown as the init writes it ("00012" is 12).
  if (field.edit_as === "number" && isPlainNumber(text.trim())) {
    return `${normalNumber(text)}${field.unit ? ` ${field.unit}` : ""}`;
  }
  // A path (a dataset a constant replaces) is no number: no unit after it.
  if (valueType(field) === "number" || field.type === "int") {
    if (field.unit && text !== "" && Number.isFinite(Number(text))) return `${text} ${field.unit}`;
  }
  return text;
}

// ─── Editing custom_params ───────────────────────────────────────────────────

/** An empty `custom_params` is none: the draft stores `null`. */
function orNull(custom: CustomParams): CustomParams | null {
  return Object.keys(custom).length === 0 ? null : custom;
}

/** Set a field to `value`. A value equal to the snapshot's current one removes
 *  the key instead (it would not be a change). */
export function setFieldValue(
  custom: CustomParams | null,
  field: ParamField,
  typed: string
): CustomParams | null {
  const next = { ...custom };
  // A number is kept without the spaces around it (a pasted " 7 "): WBM and the backend read the number alone.
  const value = valueType(field) === "number" || field.type === "int" ? typed.trim() : typed;
  // An emptied constant is the dataset back, an emptied choice is no choice: nothing to change.
  const emptied = (field.edit_as === "number" || hasCandidates(field)) && value.trim() === "";
  // A key the snapshot does not set runs with WBM's default: the default typed is not a change either. (A required
  // key, of a module being switched on, is written even then: the module needs it.)
  const isDefault =
    field.current === null && field.required !== true && field.default !== null && value.trim() !== "" &&
    isScalarField(field) && sameValue(valueType(field), value, field.default);
  if (emptied || isDefault || sameValue(valueType(field), value, field.current)) delete next[field.path];
  else next[field.path] = value;
  return orNull(next);
}

/** Choose a dataset for a field of a module being switched on, and the dataset forks that go with
 *  it: a dataset that only a copy can use (`candidate.repair`) is chosen with a copy that sets
 *  nothing, and a copy of any other dataset than the one now chosen goes. */
export function chooseDataset(
  custom: CustomParams | null,
  forks: readonly DatasetFork[] | null | undefined,
  field: ParamField,
  value: string
): { custom: CustomParams | null; forks: DatasetFork[] | null } {
  const next = setFieldValue(custom, field, value);
  // A copy of the dataset now chosen stays (with what it sets); any other goes.
  const same = forkAt(forks, field.path)?.original === value;
  let kept = same ? (forks ?? null) : withoutFork(forks, field.path);
  if (field.candidates?.find((c) => c.value === value)?.repair && forkAt(kept, field.path) === null) {
    kept = withFork(kept, { path: field.path, original: value, set: {} });
  }
  return { custom: next, forks: canonicalForks(kept) };
}

/** Put a key back to the snapshot's value. */
export function resetPath(custom: CustomParams | null, path: string): CustomParams | null {
  if (!has(custom, path)) return custom;
  const next = { ...custom };
  delete next[path];
  return orNull(next);
}

/** Switch a module off: `""` on its own path. What its children were set to goes
 *  with it, since an off module has no children for WBM to read. */
export function switchOffModule(custom: CustomParams | null, mod: ParamModule): CustomParams | null {
  const next = { ...custom };
  for (const path of mod.children.flatMap(pathsBelow)) delete next[path];
  next[mod.path] = "";
  return orNull(next);
}

/** Switch a module the snapshot has off on: each required scalar starts at WBM's
 *  default. The datasets it requires are chosen by the person (`setFieldValue`);
 *  until then the module is only `opened`, and the backend refuses a save that
 *  leaves one out. */
export function switchOnModule(custom: CustomParams | null, mod: ParamModule): CustomParams | null {
  const next = { ...custom };
  for (const field of allFields(mod.children)) {
    if (field.required && field.editable && EDITABLE_TYPES.has(field.type) && field.default !== null && !has(next, field.path)) {
      next[field.path] = String(field.default);
    }
  }
  return orNull(next);
}

/** Take a module the draft switched on back off: everything set of it goes. */
export function resetModule(custom: CustomParams | null, mod: ParamModule): CustomParams | null {
  const next = { ...custom };
  for (const path of pathsBelow(mod)) delete next[path];
  return orNull(next);
}

/** The paths of `custom` (and the fields of `forks`) that are changes to something below `node`
 *  (itself included). */
export function changedBelow(
  node: ParamNode,
  custom: CustomParams | null | undefined,
  forks?: readonly DatasetFork[] | null
): string[] {
  const copied = new Set(forkPaths(forks));
  return pathsBelow(node).filter((path) => has(custom, path) || copied.has(path));
}

/** Every init key path the draft changes: its custom parameters and the fields it forks. */
export function changedPaths(parameters: {
  custom_params: CustomParams | null;
  forks?: readonly DatasetFork[] | null;
}): Record<string, string> {
  return {
    ...Object.fromEntries(forkPaths(parameters.forks).map((path) => [path, ""])),
    ...parameters.custom_params,
  };
}

// ─── Showing what changed ────────────────────────────────────────────────────

export interface ChangedEntry {
  /** `switched_on` is the line for a module the draft switches on: it has no key of its own
   *  (a block module is on by its fields), so it has no value. `fork` is a field whose dataset the
   *  run copies: `value` is the original and `shown` says what the copy sets. */
  kind: "change" | "switched_on" | "fork";
  path: string;
  /** The tree's name for it; null when the tree is not loaded or lacks the key. */
  label: string | null;
  /** The value as stored. */
  value: string;
  /** What a person reads: "switched off", an option's label, "2.5 mm". For a chosen dataset the whole
   *  sentence, "<was> → <now> (<its model input>)"; `choice` has it in parts. */
  shown: string;
  /** A dataset chosen among the model inputs, in the parts the list leads with. */
  choice?: DatasetChoice;
}

/** A chosen dataset: its name and model input, and what the snapshot had instead (null when it had none). */
export interface DatasetChoice {
  was: string | null;
  now: string;
  input: string | null;
}

/** What a choice among the datasets of every model input changes, as the Review step says it:
 *  "<snapshot's dataset> → <chosen dataset> (<its model input>)". */
function describeDatasetChange(
  field: Pick<ParamField, "candidates" | "current">,
  chosen: DatasetCandidate,
  fromCode = false
): { shown: string; choice: DatasetChoice } {
  const own = field.candidates?.find((c) => c.current === true && c.model_input !== undefined);
  let was: string | null = own?.name ?? (field.current ? field.current.slice(field.current.lastIndexOf("/") + 1) : null);
  let now = chosen.name;
  // Two descriptors of one dataset differ in their dates alone: say them.
  const years = (c: DatasetCandidate | undefined) =>
    c?.temporal_coverage ? ` (${c.temporal_coverage.start.slice(0, 4)}–${c.temporal_coverage.end.slice(0, 4)})` : "";
  if (was === now) {
    was += years(own);
    now += years(chosen);
  }
  const input = chosen.model_input ? ` (${chosen.model_input.name})` : "";
  const choice: DatasetChoice = { was, now, input: chosen.model_input?.name ?? null };
  // A draft that starts from a WBM code version has nothing before it: the dataset is just the choice.
  if (fromCode && was === null) return { shown: `${now}${input}`, choice };
  return { shown: `${was ?? "not set"} → ${now}${input}`, choice };
}

/** What the draft changes, one entry per key, in key order. With the tree, a
 *  key has its label and a readable value (a dataset by its name), and a module
 *  the draft switches on has a line of its own before its keys. */
export function describeChanges(
  custom: CustomParams | null | undefined,
  tree: ModelParameters | null,
  forks?: readonly DatasetFork[] | null,
  /** The draft starts from a WBM code version: no "not set →" before a chosen dataset. */
  fromCode = false
): ChangedEntry[] {
  if (!custom && !(forks && forks.length > 0)) return [];
  custom = custom ?? {};
  const index = tree ? indexByPath(tree) : null;
  const copied = new Map((forks ?? []).map((f) => [f.path, f]));
  const keys = [...new Set([...Object.keys(custom), ...copied.keys()])];
  const entries: ChangedEntry[] = keys.map((path) => {
    const fork = copied.get(path);
    if (fork) {
      const node = index?.get(path);
      const label = node ? (node.kind === "module" ? node.name : node.label) : null;
      return { kind: "fork", path, label, value: fork.original, shown: forkSummary(fork) };
    }
    const value = custom[path];
    const node = index?.get(path);
    if (!node) return { kind: "change", path, label: null, value, shown: value };
    if (node.kind === "module") {
      const dataset = node.candidates?.find((c) => c.value === value);
      // a module that is on and given another dataset: "<snapshot's dataset> → <chosen> (<its model input>)", as a field's
      if (value !== "" && dataset?.model_input !== undefined && node.state === "on") {
        return {
          kind: "change", path, label: node.name, value,
          ...describeDatasetChange({ candidates: node.candidates, current: node.current ?? null }, dataset, fromCode),
        };
      }
      return { kind: "change", path, label: node.name, value, shown: value === "" ? "switched off" : (dataset?.name ?? value) };
    }
    const chosen = node.candidates?.find((c) => c.value === value && c.model_input !== undefined);
    if (chosen) {
      // named by what the dataset is ("Precipitation"), as the Datasets card does, not by the tree's "Primary dataset"
      return { kind: "change", path, label: isFileField(node) ? node.label : chosen.subcategory || node.label, value, ...describeDatasetChange(node, chosen, fromCode) };
    }
    if (isRemoved(node, custom)) {
      const wbm = node.default !== null ? ` (WBM default ${displayValue(node, node.default)})` : "";
      return { kind: "change", path, label: node.label, value, shown: `removed${wbm}` };
    }
    return { kind: "change", path, label: node.label, value, shown: displayValue(node, value) };
  });
  if (tree) {
    for (const mod of allModules(tree.groups)) {
      if (isSwitchedOn(mod, custom) && !has(custom, mod.path) && !copied.has(mod.path)) {
        entries.push({ kind: "switched_on", path: mod.path, label: mod.name, value: "", shown: "switched on" });
      }
    }
  }
  return entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.kind === "switched_on" ? -1 : 1));
}

// ─── The 422 ─────────────────────────────────────────────────────────────────

/** The per-key messages of an `invalid_custom_params` refusal, or null when the
 *  failure is anything else. (`describeFailure` puts the map in `fieldErrors`.) */
export function customParamErrors(failure: {
  code?: string;
  fieldErrors?: Record<string, string>;
}): Record<string, string> | null {
  if (failure.code !== INVALID_CUSTOM_PARAMS) return null;
  const errors = failure.fieldErrors;
  return errors && Object.keys(errors).length > 0 ? errors : null;
}

/** Whether a failure from the fetch means "this snapshot has no readable
 *  parameters", as opposed to a failure of the call. */
export function isInitUnavailable(failure: { status?: number; code?: string }): boolean {
  return failure.code === INIT_UNAVAILABLE || failure.status === 503;
}

// ─── The calibration bar ─────────────────────────────────────────────────────

/** Where the parts of a calibration bar sit, as percentages of its width. */
export interface CalibrationBar {
  /** The calibration band: where it starts and how wide it is. */
  band: { left: number; width: number };
  /** The snapshot's value, null when it is no number. */
  snapshot: number | null;
  /** The value the draft has, null when it is no number. */
  current: number | null;
  /** Whether that value is outside the band (a hint, not an error). */
  outside: boolean;
}

/** A number box's text as a number: null for an empty box or what is no finite number. */
function finiteOrNull(text: string | null): number | null {
  if (text === null || text.trim() === "") return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

/**
 * The geometry of the bar under a number field that has a calibration range: a track whose ends are
 * the band padded by a quarter of its width on each side, pushed out to hold the field's own bounds
 * and both values, but never by more than one and a half band widths, so a bound far away (or none)
 * does not squash the band. A value beyond the track is drawn at its end.
 */
export function calibrationBar(
  calibration: readonly [number, number],
  bounds: { min: number | null; max: number | null },
  snapshot: string | null,
  current: string | null
): CalibrationBar {
  const [lo, hi] = calibration;
  const span = hi - lo > 0 ? hi - lo : Math.max(Math.abs(lo) * 0.25, 1);
  const snap = finiteOrNull(snapshot);
  const now = finiteOrNull(current);
  const reach = (n: number | null): number | null =>
    n === null ? null : Math.min(Math.max(n, lo - span * 1.5), hi + span * 1.5);
  const ends = [lo - span * 0.25, hi + span * 0.25, reach(bounds.min), reach(bounds.max), reach(snap), reach(now)].filter(
    (n): n is number => n !== null
  );
  const start = Math.min(...ends);
  const width = Math.max(...ends) - start;
  const at = (n: number | null): number | null =>
    n === null ? null : Math.min(Math.max(((n - start) / width) * 100, 0), 100);
  const left = at(lo) as number;
  return {
    band: { left, width: (at(hi) as number) - left },
    snapshot: at(snap),
    current: at(now),
    outside: now !== null && (now < lo || now > hi),
  };
}

/** The name the tree gives an init key; null where it has none, or the tree is not loaded. */
export function labelOfKey(tree: ModelParameters | null, key: string): string | null {
  const node = tree ? indexByPath(tree).get(key) : undefined;
  return node && "label" in node ? node.label : (node?.name ?? null);
}
