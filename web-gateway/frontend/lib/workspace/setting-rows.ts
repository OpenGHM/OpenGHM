/**
 * Which parameters of a settings section are rows of their own (ADR 0054): the ones a researcher looks for first,
 * each with its title as the page says it. Everything else the tree places in the section stays reachable under
 * "More settings in this section". A row names init key paths (the tree's own `wbm` keys), so it follows the tree:
 * a path the tree lacks, or the filters hide, draws nothing.
 */

export type RowSpec =
  /** A dataset, a file or a constant chosen in the dataset drawer (`DatasetPicker`). */
  | { kind: "dataset"; path: string; title: string; hint?: string; part?: RowPart }
  /** A choice among a few named options, in a drawer of radio cards. */
  | { kind: "choice"; path: string; title: string; part?: RowPart }
  /** Several scalar fields edited together in one drawer (the spin-up). */
  | { kind: "fields"; id: string; title: string; paths: readonly string[]; part?: RowPart }
  /** A row the step draws itself (the run period, whose dates are the draft's own and not the tree's). */
  | { kind: "slot"; id: string; part?: RowPart }
  /** What the step puts above a group's fields (the choice between the forms of a block); drawn where it stands. */
  | { kind: "lead"; id: string };

/** The tree's `region_period` group is two sections of the page: Where (the network, the routing) and, after Climate,
 *  When (the run period, the spin-up), because the run must lie inside what the climate data covers. A row of that
 *  group says which; a step whose rows have no part is one section. */
export type RowPart = "where" | "when";

export const STEP_ROWS: Readonly<Record<string, readonly RowSpec[]>> = {
  region_period: [
    { kind: "dataset", path: "Network", title: "Region", part: "where" },
    { kind: "slot", id: "routing", part: "where" },
    { kind: "slot", id: "period", part: "when" },
    { kind: "fields", id: "spinup", title: "Spin-up", paths: ["Spinup.Loops", "Spinup.Start", "Spinup.End"], part: "when" },
  ],
  climate: [
    { kind: "dataset", path: "MT_Precip.Primary", title: "Precipitation" },
    { kind: "lead", id: "air_temp" },
    { kind: "dataset", path: "MT_airT.Primary", title: "Air temperature" },
    { kind: "dataset", path: "MT_airT.airTmin", title: "Minimum air temperature" },
    { kind: "dataset", path: "MT_airT.airTmax", title: "Maximum air temperature" },
    { kind: "choice", path: "PET", title: "Evapotranspiration method" },
  ],
  land: [
    { kind: "lead", id: "soil_water" },
    { kind: "dataset", path: "soilAWCapacity", title: "Soil water" },
    { kind: "dataset", path: "FieldCap", title: "Field capacity" },
    { kind: "dataset", path: "WiltingPoint", title: "Wilting point" },
    { kind: "dataset", path: "rootingDepth", title: "Rooting depth" },
    { kind: "choice", path: "wbmParam.Infiltration", title: "Infiltration method" },
  ],
  outputs: [
    { kind: "slot", id: "variables" },
    { kind: "choice", path: "wbmParam.outputScale", title: "Output scaling" },
    { kind: "slot", id: "postprocessing" },
  ],
};

/** The leads (forms of a block) a step's rows draw themselves, so the groups below do not draw them again. */
export function rowLeads(step: string): ReadonlySet<string> {
  return new Set((STEP_ROWS[step] ?? []).flatMap((spec) => (spec.kind === "lead" ? [spec.id] : [])));
}

/** A step that has rows. */
export const hasRows = (step: string): boolean => (STEP_ROWS[step] ?? []).length > 0;

/** The most spin-up loops the form takes: the parameter tree's `ui_max` for `Spinup.Loops` (WBM itself has no upper
 *  limit). Each loop steps the whole spin-up period again, so a count past it only ends at the run-time limit. */
export const MAX_SPINUP_LOOPS = 50;

/**
 * What a `fields` row's own check says about a value, or null: the number of spin-up loops cannot be negative or past
 * `MAX_SPINUP_LOOPS`
 * (docs/reference/wbm-init.md says WBM reads a non-number as 0 and has no upper limit, and nothing gives a negative
 * count a meaning, so it is refused rather than guessed).
 */
export function fieldsProblem(path: string, value: string | null): string | null {
  if (path !== "Spinup.Loops" || value === null) return null;
  // an emptied box is no count: the spin-up would silently be off, so it is asked for (0 says "no spin-up")
  if (value.trim() === "") return "Enter the number of spin-up loops, or 0 for no spin-up.";
  const n = Number(value.trim());
  if (!Number.isFinite(n)) return null;
  if (n < 0) return "The number of spin-up loops cannot be negative. Use 0 for no spin-up.";
  return n > MAX_SPINUP_LOOPS ? `At most ${MAX_SPINUP_LOOPS} spin-up loops: each repeats the whole spin-up period before the run.` : null;
}

/**
 * What the spin-up's fields say together that none says alone, or null: with loops, a start after the end ("10 loops over
 * 2003–2000") is no period, so the row cannot take it. Said on the end, from a reader of init key paths. A spin-up that is
 * off (no loops) or whose dates are not both set is left to the other checks.
 */
export function spinupOrderProblem(read: (path: string) => string | null): string | null {
  const loops = Number((read("Spinup.Loops") ?? "0").trim() || "0");
  if (!Number.isFinite(loops) || loops <= 0) return null;
  const [start, end] = [read("Spinup.Start")?.trim() ?? "", read("Spinup.End")?.trim() ?? ""];
  const date = /^\d{4}-\d{2}-\d{2}/;
  if (!date.test(start) || !date.test(end)) return null;
  return start > end ? "The spin-up ends before it starts. Choose an end after the start." : null;
}

const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

/**
 * What the fields of a `fields` row say together, as the row's value and its line, from a reader of init key paths.
 * The spin-up: "1 loop over 2000", "2 loops over 1990–1995" or "No spin-up".
 */
export function summarizeFields(id: string, read: (path: string) => string | null): { value: string; meta: string } {
  if (id !== "spinup") return { value: "", meta: "" };
  const loops = Number((read("Spinup.Loops") ?? "0").trim() || "0");
  const meta = "Settles soil moisture and groundwater before the run starts";
  if (fieldsProblem("Spinup.Loops", read("Spinup.Loops")) !== null) return { value: "Invalid number of loops", meta };
  if (!Number.isFinite(loops) || loops <= 0) return { value: "No spin-up", meta };
  const start = read("Spinup.Start")?.trim() ?? "";
  const end = read("Spinup.End")?.trim() ?? "";
  if (!start || !end) return { value: plural(loops, "loop"), meta };
  const [from, to] = [start.slice(0, 4), end.slice(0, 4)];
  return { value: `${plural(loops, "loop")} over ${from === to ? from : `${from}–${to}`}`, meta };
}
