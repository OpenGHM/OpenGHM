/**
 * How the "Data" step presents the dataset rows (`datasetRows`): a researcher thinks of where
 * (a region) and which climate forcing, and leaves the rest as the snapshot has it.
 * Pure rules, no React: which row is the region, which are the climate forcing, which belong to the
 * aggregation polygons of "Output", the rest by category; the region's name; and how a
 * dataset's temporal coverage sits against the draft's run period.
 */
import { resolutionText } from "@/lib/repository/catalogue-format";
import { isRealDate } from "@/lib/jobs/run-start";
import {
  FILES_CATEGORY,
  NETWORK_PATH,
  fieldTitle,
  initName,
  type DatasetRow,
} from "@/lib/workspace/dataset-choices";
import { isFileField, type DatasetCandidate, type ParamField } from "@/lib/workspace/model-parameters";

/** The basin ID raster: shown as a detail of the region. */
export const BASIN_PATH = "Runoff_mask.basinIDFile";
/** The polygon raster and its table: one choice, the polygons the outputs are summed over. */
export const MASK_PATH = "Runoff_mask.maskFile";
export const MASK_TABLE_PATH = "Runoff_mask.attFile";

/** What a river network's name says that a region's does not ("Wyoming 5 arc-minute flow direction"). */
const FLOW_DIRECTION = /\s+flow direction\b/gi;

/** A river network's name as a region: the name without its "flow direction"
 *  ("CONUS 5 arc-minute, Mississippi patched"). */
export function regionName(name: string): string {
  const stripped = name.replace(FLOW_DIRECTION, "").trim();
  return stripped === "" ? name : stripped;
}

/** What a row is called on the step: the region, the basin IDs and the aggregation polygons have
 *  names of their own; the rest are called what `fieldTitle` says. */
export function rowTitle(field: ParamField): string {
  if (field.path === NETWORK_PATH) return "Region";
  if (field.path === BASIN_PATH) return "Basin IDs";
  if (field.path === MASK_PATH || field.path === MASK_TABLE_PATH) return "Aggregation polygons";
  return fieldTitle(field);
}

/** The name of the dataset or file a row reads: the catalogue's name, else the file's name. A
 *  network is named as a region. */
export function rowName(row: DatasetRow): string {
  const name = row.candidate?.name ?? initName(row.value);
  return row.field.path === NETWORK_PATH ? regionName(name) : name;
}

/** The file a dataset row reads, for a row whose name is not already that file's: Review shows it beside the
 *  name, because datasets of one input can share a name (the glacier area files). A network and a file
 *  field name what they are. null when there is nothing to add. */
export function rowFile(row: DatasetRow): string | null {
  if (!row.value || !row.candidate || isFileField(row.field)) return null;
  const file = initName(row.value);
  return file === row.candidate.name ? null : file;
}

// ─── Coverage against the run period ─────────────────────────────────────────

export interface Period {
  start: string;
  end: string;
}

type Coverage = { start: string; end: string } | null | undefined;

/** The coverage as "1980–2018" (years only); null for none or a climatology. */
export function coverageYears(coverage: Coverage): string | null {
  if (!coverage) return null;
  const from = coverage.start.slice(0, 4);
  const to = coverage.end.slice(0, 4);
  return from === to ? from : `${from}–${to}`;
}

/** A coverage that is two real dates in order. */
function validCoverage(coverage: Coverage): coverage is { start: string; end: string } {
  return !!coverage && isRealDate(coverage.start) && isRealDate(coverage.end) && coverage.start <= coverage.end;
}

/** A run period that is two real dates in order; anything else is not a period yet. */
export function validPeriod(period: Period | null | undefined): period is Period {
  return !!period && isRealDate(period.start) && isRealDate(period.end) && period.start <= period.end;
}

export type CoverageState =
  /** The dataset covers the whole run period. */
  | "covers"
  /** It starts after the run does. */
  | "starts-after"
  /** It ends before the run does. */
  | "ends-before"
  /** It starts after the run does and ends before it does. */
  | "inside"
  /** A climatology: it has no dates. */
  | "climatology"
  /** Nothing to compare: the dataset's coverage or the period is not known. */
  | "unknown";

/** Whether the coverage holds the run period, and the short line that says so when it does not. */
export function coverageState(coverage: Coverage | undefined, period: Period | null | undefined): {
  state: CoverageState;
  message: string | null;
} {
  if (coverage === null) return { state: "climatology", message: null };
  if (!validCoverage(coverage) || !validPeriod(period)) return { state: "unknown", message: null };
  const late = coverage.start > period.start;
  const early = coverage.end < period.end;
  if (late && early) {
    return { state: "inside", message: `Covers only ${coverage.start} to ${coverage.end} of your run` };
  }
  if (late) return { state: "starts-after", message: `Starts ${coverage.start}, after your run starts` };
  if (early) return { state: "ends-before", message: `Ends ${coverage.end}, before your run ends` };
  return { state: "covers", message: null };
}

/** True when the dataset covers the run period, false when it does not, null when that is not known
 *  (and for a climatology, which has no dates to fall short of). */
export function coversPeriod(coverage: Coverage | undefined, period: Period | null | undefined): boolean | null {
  const { state } = coverageState(coverage, period);
  if (state === "covers") return true;
  if (state === "unknown" || state === "climatology") return null;
  return false;
}

/** `candidates` with those that fall short of the run period after those that cover it or cannot be
 *  compared; each part keeps its order. */
export function coveringFirst<T extends { temporal_coverage?: DatasetCandidate["temporal_coverage"] }>(
  candidates: readonly T[],
  period: Period | null | undefined
): T[] {
  const short = (c: T) => coversPeriod(c.temporal_coverage, period) === false;
  return [...candidates.filter((c) => !short(c)), ...candidates.filter(short)];
}

const DAY_MS = 86_400_000;

/** The span every coverage of `coverages` and the run period lie in: one axis for bars that are
 *  compared side by side. Null when none of them has two dates. */
export function sharedAxis(coverages: readonly (Coverage | undefined)[], period: Period | null | undefined): Period | null {
  const spans = coverages.filter(validCoverage) as Period[];
  if (validPeriod(period)) spans.push(period);
  if (spans.length === 0) return null;
  const start = spans.map((s) => s.start).sort()[0];
  const end = spans.map((s) => s.end).sort().at(-1) as string;
  return { start, end };
}
const dayMs = (iso: string): number => Date.parse(iso);

export interface CoverageBarLayout {
  /** The axis's own ends, as years: what the bar's two labels say. */
  axis: { from: number; to: number };
  /** The dataset's coverage on the axis, as fractions (0 to 1). */
  coverage: { from: number; to: number };
  /** The run period on the same axis; null when the dates do not make a period. */
  period: { from: number; to: number } | null;
  /** The period lies inside the coverage. */
  covered: boolean;
}

/**
 * Where the coverage and the run period sit on one axis. The axis runs over both, so a period that
 * leaves the coverage is seen leaving it. `axis` widens it to a span several bars share (the
 * picker's candidates, so their bars can be compared). Null when the coverage is not two dates (a
 * climatology has none).
 */
export function coverageBarLayout(
  coverage: Coverage | undefined,
  period: Period | null | undefined,
  axis?: Period | null
): CoverageBarLayout | null {
  if (!validCoverage(coverage)) return null;
  const valid = validPeriod(period);
  const shared = validPeriod(axis);
  const lo = Math.min(dayMs(coverage.start), valid ? dayMs(period.start) : Infinity, shared ? dayMs(axis.start) : Infinity);
  const hi =
    Math.max(dayMs(coverage.end), valid ? dayMs(period.end) : -Infinity, shared ? dayMs(axis.end) : -Infinity) + DAY_MS;
  const at = (ms: number) => (ms - lo) / (hi - lo);
  return {
    axis: { from: new Date(lo).getUTCFullYear(), to: new Date(hi - DAY_MS).getUTCFullYear() },
    coverage: { from: at(dayMs(coverage.start)), to: at(dayMs(coverage.end) + DAY_MS) },
    period: valid ? { from: at(dayMs(period.start)), to: at(dayMs(period.end) + DAY_MS) } : null,
    covered: coversPeriod(coverage, period) !== false,
  };
}

// ─── What a row says about itself ────────────────────────────────────────────

const capitalised = (text: string): string => (text === "" ? text : text[0].toUpperCase() + text.slice(1));

/** A dataset without dates whose time step says it is a climatology (`yearly_clim`, `monthly_clim`). */
const isClimatology = (candidate: DatasetCandidate): boolean =>
  candidate.temporal_coverage === null && /clim/i.test(candidate.time_series);

/** What a river network states about itself: "5 arc-min · 67,480 cells" (each part only when known);
 *  empty for a file that is not a listed network. */
export function networkFacts(candidate: DatasetCandidate | null): string {
  const n = candidate?.network;
  if (!n) return "";
  return [n.resolution ? resolutionText(n.resolution) : "", n.cells != null ? `${n.cells.toLocaleString("en-US")} cells` : ""]
    .filter((part) => part !== "")
    .join(" · ");
}

/** The short line under a dataset's name: "Daily · mm/day · 1980–2018"; "Climatology · mm/day" for a
 *  climatology, whose coverage is no dates. Empty for a file, except a river network (`networkFacts`). */
export function describeMeta(candidate: DatasetCandidate | null, fallbackUnit: string | null = null): string {
  if (candidate?.kind !== undefined) return networkFacts(candidate);
  if (!candidate) return (fallbackUnit ?? "").trim();
  const step = isClimatology(candidate) ? "Climatology" : capitalised(candidate.time_series.trim().replace(/_/g, " "));
  return [step, candidate.unit.trim(), coverageYears(candidate.temporal_coverage) ?? ""]
    .filter((part) => part !== "")
    .join(" · ");
}

// ─── Grouping the rows ───────────────────────────────────────────────────────

/** The category a row is listed under when it is not one of the step's own: the category of the model
 *  input it comes from. (`datasetRows` files every file under "Files"; a crop file belongs with the
 *  crops.) */
export function rowCategory(row: DatasetRow): string {
  if (row.category !== FILES_CATEGORY) return row.category;
  return (
    row.candidate?.model_input?.category ??
    (row.field.candidates ?? []).find((c) => c.model_input !== undefined)?.model_input?.category ??
    "Other"
  );
}

export interface DataView {
  /** The river network, presented as the region. */
  region: DatasetRow | null;
  /** The basin ID raster, a detail of the region. */
  basin: DatasetRow | null;
  /** The polygon raster and its table, which are chosen together: the raster's row stands for both
   *  (the table's when the raster has none). `changed` is true when either is. */
  polygons: { row: DatasetRow; changed: boolean } | null;
  /** The climate forcing: precipitation, air temperature. */
  climate: DatasetRow[];
  /** Everything else, by category in the order they first appear. */
  others: { category: string; rows: DatasetRow[] }[];
}

const isClimate = (category: string): boolean => category.trim().toLowerCase() === "climate";

/** Sort the rows of `datasetRows` into what the steps show. Each row is in exactly one place, and
 *  the table of the polygon pair is folded into the raster's row. */
export function viewRows(rows: readonly DatasetRow[]): DataView {
  const view: DataView = { region: null, basin: null, polygons: null, climate: [], others: [] };
  const mask = rows.find((r) => r.field.path === MASK_PATH) ?? null;
  const table = rows.find((r) => r.field.path === MASK_TABLE_PATH) ?? null;
  const own = mask ?? table;
  if (own) view.polygons = { row: own, changed: (mask?.changed ?? false) || (table?.changed ?? false) };
  for (const row of rows) {
    const path = row.field.path;
    if (path === NETWORK_PATH) view.region = row;
    else if (path === BASIN_PATH) view.basin = row;
    else if (path === MASK_PATH || path === MASK_TABLE_PATH) continue;
    else {
      const category = rowCategory(row);
      if (!isFileField(row.field) && isClimate(category)) view.climate.push(row);
      else {
        const group = view.others.find((g) => g.category === category);
        if (group) group.rows.push(row);
        else view.others.push({ category, rows: [row] });
      }
    }
  }
  return view;
}

/** One line for a collapsed group: the datasets in use, and whether the draft changed any. */
export function groupSummary(rows: readonly DatasetRow[]): { names: string; changed: number } {
  return {
    names: rows.map((r) => rowName(r)).join(", "),
    changed: rows.filter((r) => r.changed).length,
  };
}
