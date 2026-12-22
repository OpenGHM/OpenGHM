/**
 * The page's own search (ADR 0056): "Search settings or init keys" finds a row, a process, a coefficient or any other
 * parameter of the parameter tree across every section, by its label or by its init key, and says where it is and how to
 * bring it into view. Pure: no React, no DOM. The index is made from the tree and the page's rows (`STEP_ROWS`), and
 * does not depend on the draft: what a pick does with the draft's state (a process that is on is a row, one that is off
 * is in the Add a process drawer) is decided when it is picked (`resolveTarget`).
 */

import { SETTINGS_SECTIONS, type Anchor, type SectionId } from "@/lib/workspace/draft-wizard";
import { allModules, type ModelParameters } from "@/lib/workspace/model-parameters";
import { placedFields } from "@/lib/workspace/placement";
import { STEP_ROWS } from "@/lib/workspace/setting-rows";

/** What an entry is, for the small word beside it. */
export type SearchKind = "setting" | "process" | "coefficient" | "parameter" | "section";

/** Where an entry leads. */
export type SearchTarget =
  /** A row of a section (its `data-setting-row`), or the section's own element when the row is not drawn. `advanced`
   *  is set when the row's parameter is an advanced one, which the page draws only once Show advanced is on. */
  | { kind: "row"; rowId: string; advanced?: boolean }
  /** A process: its row while it is on, the Add a process drawer while it is off. */
  | { kind: "process"; path: string }
  /** A setting of a process: the process row's Edit drawer while it is on, else the Add a process drawer. */
  | { kind: "process-setting"; path: string; module: string }
  /** A coefficient: its row of Model parameters while it applies, else the All parameters drawer. */
  | { kind: "coefficient"; path: string }
  /** A parameter of the two process groups: the All parameters drawer. */
  | { kind: "parameter"; path: string }
  /** A key under "More settings in this section" of a section. */
  | { kind: "more"; path: string; advanced: boolean }
  /** The section itself. */
  | { kind: "section" };

export interface SearchEntry {
  id: string;
  label: string;
  /** The init key paths it stands for, shown in small mono type. */
  keys: readonly string[];
  kind: SearchKind;
  section: SectionId;
  /** The step the section is anchored to (for scrolling to the section when nothing finer is found). */
  anchor: Anchor;
  target: SearchTarget;
  /** What the search reads, lower case: the label, the keys, the key names, the part of the model and the help. */
  haystack: string;
}

const section = (id: SectionId) => SETTINGS_SECTIONS.find((s) => s.id === id) ?? SETTINGS_SECTIONS[0];

/** The rows the page draws that are not tree fields: the run period, the output variables and post-processing. */
const SLOT_ENTRIES: Readonly<Record<string, { label: string; keys: readonly string[] }>> = {
  period: { label: "Run period", keys: ["MT_Code_Name.Run_Start", "MT_Code_Name.Run_End"] },
  variables: { label: "Output variables", keys: ["Output_vars"] },
  postprocessing: { label: "Post-processing", keys: ["PostProcessing.Run"] },
};

/** What the Compute section holds: it has no row of the tree, so the search lists what a person looks for there and leads
 *  to the section (cores, the memory they give, the time limit, the input cache). */
const COMPUTE_ENTRIES: readonly { id: string; label: string; keys: readonly string[]; words: string }[] = [
  { id: "cores", label: "Cores", keys: ["slurm_config.cores"], words: "cpu processors parallel slurm" },
  { id: "memory", label: "Memory", keys: [], words: "ram gigabytes gb out of memory cores give" },
  { id: "walltime", label: "Estimated run time and time limit", keys: ["slurm_config.walltime"], words: "walltime wall time duration how long limit slurm" },
  { id: "cache", label: "Input cache", keys: [], words: "spool cache inputs again faster" },
];

const lower = (...parts: readonly (string | null | undefined)[]): string =>
  parts
    .filter((part): part is string => !!part)
    .join(" ")
    .toLowerCase();

/** The last name of an init key path: `wbmParam.alpha` is `alpha`. */
const keyName = (path: string): string => path.slice(path.lastIndexOf(".") + 1);

/**
 * Every thing the page can bring into view, from the tree: the rows of the sections (with their keys), the processes,
 * the coefficients and parameters, the other keys of a section, and the sections themselves. A key that is a row's is
 * found by the row, not twice. Without a tree only the rows and the sections are listed (a tree that could not be read
 * has no keys to search).
 */
export function buildSearchIndex(tree: ModelParameters | null): SearchEntry[] {
  const entries: SearchEntry[] = [];
  const rowKeys = new Set<string>();
  const placed = tree ? placedFields(tree) : [];
  const have = new Set(placed.map((p) => p.field.path));
  const advancedKeys = new Set(placed.filter((p) => p.field.tier === "advanced").map((p) => p.field.path));
  for (const mod of tree ? allModules(tree.groups) : []) have.add(mod.path);

  for (const sec of SETTINGS_SECTIONS) {
    entries.push({
      id: `section:${sec.id}`,
      label: sec.label,
      keys: [],
      kind: "section",
      section: sec.id,
      anchor: sec.anchor,
      target: { kind: "section" },
      haystack: lower(sec.label, "section"),
    });
  }

  const compute = section("compute");
  for (const item of COMPUTE_ENTRIES) {
    entries.push({
      id: `compute:${item.id}`,
      label: item.label,
      keys: item.keys,
      kind: "setting",
      section: compute.id,
      anchor: compute.anchor,
      target: { kind: "section" },
      haystack: lower(item.label, ...item.keys, item.words, "compute"),
    });
  }

  for (const [step, specs] of Object.entries(STEP_ROWS)) {
    const stepSection = SETTINGS_SECTIONS.find((s) => (s.steps as readonly string[]).includes(step));
    if (!stepSection) continue;
    for (const spec of specs) {
      // a row of the `region_period` group may be in When, the second half of it
      const sec = "part" in spec && spec.part === "when" ? section("when") : stepSection;
      let rowId: string;
      let label: string;
      let keys: readonly string[];
      if (spec.kind === "dataset" || spec.kind === "choice") {
        rowId = spec.path;
        label = spec.title;
        keys = [spec.path];
      } else if (spec.kind === "fields") {
        rowId = spec.id;
        label = spec.title;
        keys = spec.paths;
      } else if (spec.kind === "slot") {
        const slot = SLOT_ENTRIES[spec.id];
        if (!slot) continue;
        rowId = spec.id;
        label = slot.label;
        keys = slot.keys;
      } else {
        continue;
      }
      // a row of the tree only when the tree has it (a slot is the page's own)
      if (spec.kind !== "slot" && tree && !keys.some((k) => have.has(k))) continue;
      for (const key of keys) rowKeys.add(key);
      entries.push({
        id: `row:${rowId}`,
        label,
        keys,
        kind: "setting",
        section: sec.id,
        anchor: sec.anchor,
        // a row of an advanced parameter is not drawn until Show advanced is on: the pick turns it on
        target:
          (spec.kind === "dataset" || spec.kind === "choice") && keys.every((k) => advancedKeys.has(k))
            ? { kind: "row", rowId, advanced: true }
            : { kind: "row", rowId },
        haystack: lower(label, ...keys, ...keys.map(keyName)),
      });
    }
  }
  if (!tree) return entries;

  for (const mod of allModules(tree.groups)) {
    entries.push({
      id: `process:${mod.path}`,
      label: mod.name,
      keys: [mod.path],
      kind: "process",
      section: "processes",
      anchor: section("processes").anchor,
      target: { kind: "process", path: mod.path },
      haystack: lower(mod.name, mod.path, mod.key, mod.doc, "process"),
    });
  }

  for (const placed of placedFields(tree)) {
    const { field, place, owner, group } = placed;
    if (rowKeys.has(field.path)) continue;
    const base = { id: `field:${field.path}`, label: field.label, keys: [field.path] as readonly string[] };
    const reads = lower(field.label, field.path, keyName(field.path), group?.label, owner?.name, field.doc);
    if (place.kind === "coefficient") {
      entries.push({
        ...base,
        kind: "coefficient",
        section: "parameters",
        anchor: section("parameters").anchor,
        target: { kind: "coefficient", path: field.path },
        haystack: lower(reads, "coefficient calibration"),
      });
    } else if (place.kind === "parameter") {
      entries.push({
        ...base,
        kind: "parameter",
        section: "parameters",
        anchor: section("parameters").anchor,
        target: { kind: "parameter", path: field.path },
        haystack: reads,
      });
    } else if (place.kind === "routing") {
      entries.push({
        ...base,
        kind: "setting",
        section: "where",
        anchor: section("where").anchor,
        target: { kind: "row", rowId: field.path },
        haystack: lower(reads, "river routing"),
      });
    } else if (place.kind === "process") {
      entries.push({
        ...base,
        kind: "setting",
        section: "processes",
        anchor: section("processes").anchor,
        target: { kind: "process-setting", path: field.path, module: place.module },
        haystack: reads,
      });
    } else {
      const sec = SETTINGS_SECTIONS.find((s) => (s.steps as readonly string[]).includes(place.step));
      if (!sec) continue;
      entries.push({
        ...base,
        kind: "setting",
        section: sec.id,
        anchor: sec.anchor,
        target: { kind: "more", path: field.path, advanced: field.tier === "advanced" },
        haystack: reads,
      });
    }
  }
  return entries;
}

/** Among entries of the same score, a section or a process (what a name is about) comes before a setting, a setting before a
 *  coefficient, and a coefficient before a parameter: "irrig" lists the Irrigated Crops process before its growth rate. */
const KIND_RANK: Readonly<Record<SearchKind, number>> = { section: 0, process: 0, setting: 1, coefficient: 2, parameter: 3 };

/** The score of an entry for the words of a query, or null when a word is missing: a label that starts with the query,
 *  then one that contains it, then an init key, then anything else the entry says. Lower is better. */
function score(entry: SearchEntry, words: readonly string[], whole: string): number | null {
  if (!words.every((word) => entry.haystack.includes(word))) return null;
  const label = entry.label.toLowerCase();
  if (label === whole) return 0;
  if (label.startsWith(whole)) return 1;
  if (words.every((word) => label.includes(word))) return 2;
  const keys = entry.keys.map((k) => k.toLowerCase());
  if (keys.some((k) => k === whole || keyName(k) === whole)) return 3;
  if (words.every((word) => keys.some((k) => k.includes(word)))) return 4;
  return 5;
}

/** A group of the results: one section's entries, best first. */
export interface SearchGroup {
  section: SectionId;
  label: string;
  entries: SearchEntry[];
}

/** How many results are listed at most: the rest is a narrower query away. */
export const MAX_RESULTS = 40;

/**
 * What a query finds, grouped by section (the section with the best match first, then the page's order) and best first within a group. A query is words, each of
 * which must appear in the entry; nothing is found for an empty one. `more` says how many matches the limit left out.
 */
export function searchSettings(
  index: readonly SearchEntry[],
  query: string
): { groups: SearchGroup[]; shown: number; more: number } {
  const whole = query.trim().toLowerCase();
  if (whole === "") return { groups: [], shown: 0, more: 0 };
  const words = whole.split(/\s+/);
  const scored = index.flatMap((entry) => {
    const s = score(entry, words, whole);
    return s === null ? [] : [{ entry, s }];
  });
  scored.sort(
    (a, b) =>
      a.s - b.s ||
      KIND_RANK[a.entry.kind] - KIND_RANK[b.entry.kind] ||
      a.entry.label.length - b.entry.label.length ||
      a.entry.label.localeCompare(b.entry.label)
  );
  const kept = scored.slice(0, MAX_RESULTS);
  const groups: (SearchGroup & { best: number })[] = [];
  for (const sec of SETTINGS_SECTIONS) {
    const inSection = kept.filter((k) => k.entry.section === sec.id);
    if (inSection.length > 0) {
      groups.push({ section: sec.id, label: sec.label, entries: inSection.map((k) => k.entry), best: inSection[0].s });
    }
  }
  // a section whose best match is a name match is listed before one that only mentions the words; ties keep the page's order
  groups.sort((a, b) => a.best - b.best);
  return { groups: groups.map(({ section, label, entries }) => ({ section, label, entries })), shown: kept.length, more: scored.length - kept.length };
}

/** What a pick does, given what the page shows now. */
export type Resolved =
  | { kind: "row"; rowId: string; open: boolean; advanced?: boolean }
  | { kind: "reveal"; path: string; advanced: boolean }
  | { kind: "section" };

/**
 * The action for an entry that is picked: the id of the row to scroll to (and whether to open its drawer), a key to ask
 * the page's closed parts to show, or the section. `processOn` and `applies` say what the draft's state makes of a
 * process and of a coefficient; `rowIdOfProcess` is how the page names a process row, `ADD_PROCESS` and `ALL_PARAMETERS`
 * the buttons of the two drawers.
 */
export function resolveTarget(
  entry: SearchEntry,
  state: {
    processOn: (path: string) => boolean;
    applies: (path: string) => boolean;
    processRowId: (path: string) => string;
    addProcessId: string;
    allParametersId: string;
    coefficientRowId: (path: string) => string;
  }
): Resolved {
  const target = entry.target;
  switch (target.kind) {
    case "row":
      return target.advanced ? { kind: "row", rowId: target.rowId, open: false, advanced: true } : { kind: "row", rowId: target.rowId, open: false };
    case "process":
      return state.processOn(target.path)
        ? { kind: "row", rowId: state.processRowId(target.path), open: false }
        : { kind: "row", rowId: state.addProcessId, open: true };
    case "process-setting":
      return state.processOn(target.module)
        ? { kind: "row", rowId: state.processRowId(target.module), open: true }
        : { kind: "row", rowId: state.addProcessId, open: true };
    case "coefficient":
      return state.applies(target.path)
        ? { kind: "row", rowId: state.coefficientRowId(target.path), open: true }
        : { kind: "row", rowId: state.allParametersId, open: true };
    case "parameter":
      return { kind: "row", rowId: state.allParametersId, open: true };
    case "more":
      return { kind: "reveal", path: target.path, advanced: target.advanced };
    default:
      return { kind: "section" };
  }
}
