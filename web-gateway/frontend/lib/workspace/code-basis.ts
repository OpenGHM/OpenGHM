/**
 * What a draft that starts from a WBM code version asks for (ADR 0050 section 4): the pure rules of
 * its Data and Period steps. Nothing here touches React or the network.
 *
 * Such a draft starts empty, so the wizard asks for what WBM cannot run without, in the order the
 * network decides them: the river network first (it fixes the grid), then the required slots:
 * precipitation, air temperature (a mean, or a minimum and a maximum), soil available water
 * capacity and rooting depth, each one dataset chosen among the published ones. The backend's
 * checklist (`app/wbm_init/required.py`) is the judge of what is missing; this file only says where
 * each slot lives on screen and what a problem with it is about.
 */
import { isRealDate, type RunStartAlignment } from "@/lib/jobs/run-start";
import type { CheckFinding } from "@/lib/jobs/types";
import {
  effectiveValue,
  hasCandidates,
  indexByPath,
  resetPath,
  type CustomParams,
  type DatasetCandidate,
  type ModelParameters,
  type ParamField,
} from "@/lib/workspace/model-parameters";
import { NETWORK_PATH } from "@/lib/workspace/dataset-choices";

// ─── The slots ───────────────────────────────────────────────────────────────

export const PRECIP_PATH = "MT_Precip.Primary";
export const AIR_MEAN_PATH = "MT_airT.Primary";
export const AIR_MIN_PATH = "MT_airT.airTmin";
export const AIR_MAX_PATH = "MT_airT.airTmax";
export const SOIL_PATH = "soilAWCapacity";
export const ROOTING_PATH = "rootingDepth";

/** An input a draft from a WBM code version must choose: what it is called, and the init keys that fill it. */
export interface Slot {
  id: "precipitation" | "air-temperature" | "soil" | "rooting-depth";
  title: string;
  /** What WBM reads it as, one line under the title. */
  hint: string;
  /** The keys the slot is written to: one, or a minimum and a maximum. */
  paths: readonly string[];
}

export type AirTemperatureForm = "mean" | "min-max";

/** The inputs after the river network, in the order WBM's own checklist asks for
 *  them. Air temperature is shown for the form that is in use (`airTemperatureForm`). Soil is the
 *  available water capacity only: no dataset of the second form (field capacity and wilting point)
 *  is published. */
export function slotsFor(form: AirTemperatureForm): Slot[] {
  return [
    { id: "precipitation", title: "Precipitation", hint: "Daily or monthly, in mm.", paths: [PRECIP_PATH] },
    form === "mean"
      ? { id: "air-temperature", title: "Air temperature", hint: "Mean daily temperature.", paths: [AIR_MEAN_PATH] }
      : {
          id: "air-temperature",
          title: "Air temperature",
          hint: "Minimum and maximum daily temperature, both.",
          paths: [AIR_MIN_PATH, AIR_MAX_PATH],
        },
    { id: "soil", title: "Soil available water capacity", hint: "In mm per metre of soil.", paths: [SOIL_PATH] },
    { id: "rooting-depth", title: "Rooting depth", hint: "In mm.", paths: [ROOTING_PATH] },
  ];
}

/** What an input a code-basis draft must choose is, one line under it while nothing is chosen. */
export const SLOT_HINTS: Readonly<Record<string, string>> = {
  [NETWORK_PATH]: "The river network: it fixes the grid, the extent and the resolution.",
  [PRECIP_PATH]: "Daily or monthly, in mm.",
  [AIR_MEAN_PATH]: "Mean daily temperature.",
  [AIR_MIN_PATH]: "Minimum daily temperature.",
  [AIR_MAX_PATH]: "Maximum daily temperature.",
  [SOIL_PATH]: "In mm per metre of soil.",
  [ROOTING_PATH]: "In mm.",
};

/** Which form of air temperature the draft gives: the minimum and maximum when either is set and no
 *  mean is, else the mean (also while nothing is set). */
export function airTemperatureForm(custom: CustomParams | null): AirTemperatureForm {
  const set = (path: string) => (custom?.[path] ?? "").trim() !== "";
  return !set(AIR_MEAN_PATH) && (set(AIR_MIN_PATH) || set(AIR_MAX_PATH)) ? "min-max" : "mean";
}

/** Whether the tree offers the minimum and maximum form: a published dataset for both. */
export function offersMinMax(tree: ModelParameters | null): boolean {
  if (!tree) return false;
  const index = indexByPath(tree);
  const has = (path: string) => {
    const node = index.get(path);
    return node?.kind === "field" && hasCandidates(node);
  };
  return has(AIR_MIN_PATH) && has(AIR_MAX_PATH);
}

/** Switch the air temperature to the other form: the keys of the form left are dropped, so the init
 *  carries only one (WBM reads the mean and ignores the minimum and maximum when both are there). */
export function withAirTemperatureForm(custom: CustomParams | null, form: AirTemperatureForm): CustomParams | null {
  const drop = form === "mean" ? [AIR_MIN_PATH, AIR_MAX_PATH] : [AIR_MEAN_PATH];
  return drop.reduce<CustomParams | null>((next, path) => resetPath(next, path), custom);
}

/** The field of the tree behind a slot key; null when the tree is not loaded or lacks it. */
export function slotField(tree: ModelParameters | null, path: string): ParamField | null {
  const node = tree ? indexByPath(tree).get(path) : undefined;
  return node?.kind === "field" ? node : null;
}

/** Every init key such an input stands for, river network included. */
export const REQUIRED_PATHS: readonly string[] = [
  NETWORK_PATH,
  PRECIP_PATH,
  AIR_MEAN_PATH,
  AIR_MIN_PATH,
  AIR_MAX_PATH,
  SOIL_PATH,
  ROOTING_PATH,
];

// ─── What the checks say ─────────────────────────────────────────────────────

/** The rules of the backend's checklist (`app/wbm_init/required.py`). */
export const REQUIRED_INPUT = "required_input";
export const PERIOD_REQUIRED = "run_period_required";
export const START_NOT_ALIGNED = "run_start_not_aligned";
export const PERIOD_OUTSIDE = "run_period_outside_forcing";

/** The checklist names the input and says WBM cannot run without it; the row already carries its title,
 *  so under an empty row that reads as one short to-do. Other messages (a minimum without its maximum) stay. */
function tidyMissing(path: string, message: string): string {
  if (!message.endsWith("WBM cannot run without one.")) return message;
  return path === NETWORK_PATH ? "Pick a river network. WBM needs one." : "Pick a dataset. WBM needs one.";
}

/** What each required row is called on the page, which the Run panel's list names the problem by. */
const ROW_TITLES: Readonly<Record<string, string>> = {
  [NETWORK_PATH]: "Region",
  [PRECIP_PATH]: "Precipitation",
  [AIR_MEAN_PATH]: "Air temperature",
  [AIR_MIN_PATH]: "Minimum air temperature",
  [AIR_MAX_PATH]: "Maximum air temperature",
  [SOIL_PATH]: "Soil water",
  [ROOTING_PATH]: "Rooting depth",
};

/**
 * A `required_input` finding as one line of the Run panel's list: the name of the row and what the row itself says
 * ("Soil water: pick a dataset."), not the backend's sentence. The air temperature offers a minimum and a maximum only
 * where the tree has datasets for both; where it has none, the dataset is just needed. A finding that is not "nothing
 * chosen" (a minimum without its maximum) keeps the checklist's words, under the row's name.
 */
export function requiredProblemText(
  path: string,
  message: string,
  tree: ModelParameters | null
): { label: string; message: string } {
  const label = ROW_TITLES[path] ?? path;
  if (!message.endsWith("WBM cannot run without one.")) return { label, message };
  if (path === NETWORK_PATH) return { label, message: "pick a river network." };
  if (path === AIR_MEAN_PATH && offersMinMax(tree)) {
    return { label, message: "pick a mean dataset, or both a minimum and a maximum." };
  }
  return { label, message: "pick a dataset." };
}

/** The messages of the checklist's `required_input` errors by init key: what each empty slot shows
 *  under itself. */
export function missingByPath(errors: readonly CheckFinding[]): Record<string, string> {
  const found: Record<string, string> = {};
  for (const error of errors) {
    if (error.rule !== REQUIRED_INPUT) continue;
    for (const path of error.paths) found[path] ??= tidyMissing(path, error.message);
  }
  return found;
}

/** Whether the checklist says an input is still missing. */
export const dataIncomplete = (errors: readonly CheckFinding[]): boolean =>
  errors.some((e) => e.rule === REQUIRED_INPUT);

/** Whether it says the period is not settled (missing, not aligned, outside the forcing). */
export const periodIncomplete = (errors: readonly CheckFinding[]): boolean =>
  errors.some((e) => e.rule === PERIOD_REQUIRED || e.rule === START_NOT_ALIGNED || e.rule === PERIOD_OUTSIDE);

// ─── The period the forcing allows ───────────────────────────────────────────

export interface Coverage {
  start: string;
  end: string;
}

export interface ForcingCoverage extends Coverage {
  /** The datasets that limit it, named: "MERRA2 Precipitation" or "A and B". */
  limitedBy: string;
}

/** The candidate a field reads in this draft: the catalogue's dataset for its value. */
function chosen(field: ParamField | null, custom: CustomParams | null): DatasetCandidate | null {
  if (!field) return null;
  const value = effectiveValue(field, custom);
  if (!value) return null;
  const listed = (field.candidates ?? []).filter((c) => c.model_input !== undefined);
  // a snapshot's own value may name the data file itself: the backend marks the dataset that reads it `current`
  return listed.find((c) => c.value === value) ?? (value === field.current ? (listed.find((c) => c.current === true) ?? null) : null);
}

/**
 * The common coverage of the forcing the draft chose: the latest start and the earliest end of its
 * precipitation and air-temperature datasets, as their model inputs declare them. Null when none of
 * the chosen datasets states one (nothing chosen yet, or climatologies). The backend judges the
 * run period against the same figures (`run_period_outside_forcing`); this is what the Period step
 * offers while the person picks it.
 */
export function forcingCoverage(tree: ModelParameters | null, custom: CustomParams | null): ForcingCoverage | null {
  const paths = airTemperatureForm(custom) === "mean" ? [PRECIP_PATH, AIR_MEAN_PATH] : [PRECIP_PATH, AIR_MIN_PATH, AIR_MAX_PATH];
  const found = paths
    .map((path) => chosen(slotField(tree, path), custom))
    .filter((c): c is DatasetCandidate => c !== null && c.temporal_coverage != null);
  if (found.length === 0) return null;
  const covers = found.map((c) => ({ name: c.name, ...(c.temporal_coverage as Coverage) }));
  const latestStart = covers.reduce((a, b) => (b.start > a.start ? b : a));
  const earliestEnd = covers.reduce((a, b) => (b.end < a.end ? b : a));
  return {
    start: latestStart.start,
    end: earliestEnd.end,
    limitedBy: latestStart.name === earliestEnd.name ? latestStart.name : `${latestStart.name} and ${earliestEnd.name}`,
  };
}

/** The whole years inside a coverage, as a run period (January 1 of the first to December 31 of the last):
 *  the period the Period step offers in one click. Null when no whole year fits. A run starts on the
 *  first day of an output file, which is January 1 for the default file size of one year. */
export function wholeYears(coverage: Coverage): Coverage | null {
  if (!isRealDate(coverage.start) || !isRealDate(coverage.end)) return null;
  const startYear = Number(coverage.start.slice(0, 4)) + (coverage.start.slice(5) === "01-01" ? 0 : 1);
  const endYear = Number(coverage.end.slice(0, 4)) - (coverage.end.slice(5) === "12-31" ? 0 : 1);
  if (endYear < startYear) return null;
  return { start: `${startYear}-01-01`, end: `${endYear}-12-31` };
}

/** Where a run of a draft from a code version may start: the first day of an output file, as the backend judges it
 *  (`required._period`). `File_Size` is a year when the draft sets none; with a `Time_Series` there is no rule. */
export function codeStartAlignment(custom: CustomParams | null): RunStartAlignment {
  if (custom?.["MT_Code_Name.Time_Series"]) return null;
  const size = custom?.["MT_Code_Name.File_Size"] || "year";
  return size === "year" || size === "month" ? size : "none";
}

// ─── Spin-up ─────────────────────────────────────────────────────────────────

const LOOPS = "Spinup.Loops";
const SPINUP_START = "Spinup.Start";
const SPINUP_END = "Spinup.End";

/** Ten loops over the first year of the run: GMD's "at least 10 years" recommendation (ADR 0050 section 4),
 *  read as loops. */
export const DEFAULT_SPINUP_LOOPS = 10;

/** A UTC date at `y`-`m`-`d` (`m` 1 to 12; day 0 is the day before the month's first). `Date.UTC` reads a year under 100 as
 *  19xx, which turned a run starting in year 1 into a spin-up ending in 1901. */
function utcDate(y: number, m: number, d: number): Date {
  const date = new Date(0);
  date.setUTCFullYear(y, m - 1, d);
  return date;
}

const iso = (y: number, m: number, d: number) =>
  `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

/** The spin-up a run that starts on `start` gets by default: ten loops over its first year, from the
 *  start to the day before its anniversary. Null when `start` is not a real date. */
export function defaultSpinup(start: string): Record<string, string> | null {
  if (!isRealDate(start)) return null;
  const [y, m, d] = start.split("-").map(Number);
  const last = new Date(utcDate(y + 1, m, d).getTime() - 86_400_000);
  return {
    [LOOPS]: String(DEFAULT_SPINUP_LOOPS),
    [SPINUP_START]: start,
    [SPINUP_END]: iso(last.getUTCFullYear(), last.getUTCMonth() + 1, last.getUTCDate()),
  };
}

/**
 * The custom parameters after the run start moved from `before` to `after`: the default spin-up for the
 * new start when the draft has none yet, or when what it has is the default for the old start and the
 * person has not touched it. A spin-up the person edited (a loop count of their own, another period)
 * stays as it is.
 */
export function withSpinupDefault(custom: CustomParams | null, before: string, after: string): CustomParams | null {
  const wanted = defaultSpinup(after);
  if (!wanted) return custom;
  const has = (key: string) => custom !== null && Object.prototype.hasOwnProperty.call(custom, key);
  if (!has(LOOPS) && !has(SPINUP_START) && !has(SPINUP_END)) return { ...custom, ...wanted };
  const old = defaultSpinup(before);
  const untouched =
    old !== null && custom?.[SPINUP_START] === old[SPINUP_START] && custom?.[SPINUP_END] === old[SPINUP_END];
  return untouched ? { ...custom, [SPINUP_START]: wanted[SPINUP_START], [SPINUP_END]: wanted[SPINUP_END] } : custom;
}

const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const firstOfMonth = (index: number) => iso(Math.floor(index / 12), (index % 12) + 1, 1);
const lastOfMonth = (index: number) => {
  const last = utcDate(Math.floor(index / 12), (index % 12) + 2, 0);
  return iso(last.getUTCFullYear(), last.getUTCMonth() + 1, last.getUTCDate());
};

/**
 * The custom parameters after the run end moved to `runEnd`: a spin-up that ends after the run does is cut
 * back to the run's last month (WBM ends it on that month's last day). WBM itself does not tie the spin-up to
 * the run, but a spin-up reaching past the run's end is leftover data from a longer run, not a choice. A spin-up
 * that is off (no loops), has no dates, or starts after the run ends is left alone (the Period checks name that).
 * Back at the tree's own value the key is dropped, so the draft shows no change.
 */
export function withSpinupWithinRunEnd(
  custom: CustomParams | null,
  tree: ModelParameters | null,
  runEnd: string,
  before: string | null = null,
): CustomParams | null {
  if (!isRealDate(runEnd)) return custom;
  const has = (key: string) => custom !== null && Object.prototype.hasOwnProperty.call(custom, key);
  const read = (key: string) => (has(key) ? custom![key] : (slotField(tree, key)?.current ?? null));
  const [start, end, loops] = [read(SPINUP_START), read(SPINUP_END), read(LOOPS)];
  if (!start || !end || !isRealDate(start) || !isRealDate(end)) return custom;
  if (loops !== null && !(Number(loops) > 0)) return custom;
  const snapStart = slotField(tree, SPINUP_START)?.current ?? null;
  const snapEnd = slotField(tree, SPINUP_END)?.current ?? null;
  // A spin-up that an earlier-ending run period cut to that run's last month is derived, not the person's: when the
  // run end moves later (`before` is the run end it moves from), it gets the snapshot's length back, as far as the
  // new run end allows.
  if (
    before !== null &&
    isRealDate(before) &&
    has(SPINUP_END) &&
    snapStart &&
    snapEnd &&
    isRealDate(snapStart) &&
    isRealDate(snapEnd) &&
    monthIndex(runEnd) > monthIndex(before) &&
    end === lastOfMonth(monthIndex(before))
  ) {
    const wanted = monthIndex(snapEnd) + monthIndex(start) - monthIndex(snapStart);
    if (wanted > monthIndex(end)) {
      const value = lastOfMonth(Math.min(wanted, monthIndex(runEnd)));
      return slotField(tree, SPINUP_END)?.current === value ? resetPath(custom, SPINUP_END) : { ...custom, [SPINUP_END]: value };
    }
  }
  if (monthIndex(end) <= monthIndex(runEnd) || monthIndex(start) > monthIndex(runEnd)) return custom;
  const value = lastOfMonth(monthIndex(runEnd));
  return slotField(tree, SPINUP_END)?.current === value ? resetPath(custom, SPINUP_END) : { ...custom, [SPINUP_END]: value };
}

/** The spin-up a code draft has while the person has not set one, for a run of `start` to `end`: the default for the
 *  start (`defaultSpinup`), ended no later than the run's last month nor the forcing `coverage`'s end. Null when
 *  `start` is not a real date. */
function derivedCodeSpinup(start: string, end: string, coverage: Coverage | null): { start: string; end: string } | null {
  const wanted = defaultSpinup(start);
  if (!wanted) return null;
  let last = wanted[SPINUP_END];
  if (isRealDate(end) && monthIndex(last) > monthIndex(end) && monthIndex(start) <= monthIndex(end)) last = lastOfMonth(monthIndex(end));
  if (coverage && isRealDate(coverage.end) && coverage.end >= start && last > coverage.end) last = coverage.end;
  return { start: wanted[SPINUP_START], end: last };
}

/**
 * A code draft's custom parameters after the run period moved from `before` to `after`: while the spin-up is not the
 * person's own (the draft has none, or it is what the old period derives, `derivedCodeSpinup`), it is the derived one
 * for the new period, so a period shortened and then lengthened, or moved and moved back, ends up with the spin-up a
 * fresh draft with that period has. Null when the spin-up is the person's (or a date is not real): the rules of
 * `withSpinupFollowingStart` and `withSpinupWithinRunEnd` then apply.
 */
export function withDerivedCodeSpinup(
  custom: CustomParams | null,
  tree: ModelParameters | null,
  before: { start: string; end: string },
  after: { start: string; end: string },
  coverage: Coverage | null = null,
): CustomParams | null | undefined {
  const wanted = derivedCodeSpinup(after.start, after.end, coverage);
  if (!wanted) return undefined;
  const has = (key: string) => custom !== null && Object.prototype.hasOwnProperty.call(custom, key);
  const none = !has(LOOPS) && !has(SPINUP_START) && !has(SPINUP_END);
  const old = derivedCodeSpinup(before.start, before.end, coverage);
  const untouched = old !== null && custom?.[SPINUP_START] === old.start && custom?.[SPINUP_END] === old.end;
  if (!none && !untouched) return undefined;
  let next = none ? { ...custom, [LOOPS]: String(DEFAULT_SPINUP_LOOPS) } : custom;
  for (const [key, value] of [[SPINUP_START, wanted.start], [SPINUP_END, wanted.end]] as const) {
    next = (slotField(tree, key)?.current ?? null) === value ? resetPath(next, key) : { ...next, [key]: value };
  }
  return next;
}

/**
 * The custom parameters after the run start moved from `before` to `after`, with the spin-up moving along
 * unless the person set one of their own. WBM repeats the spin-up period `Loops` times before the run and does
 * not tie it to the run; the convention here is that it covers the run's first year, so its state matches the
 * run's start.
 *
 * - A draft from a code version (`fromCode`) has the default spin-up (`defaultSpinup`) written when it has none
 *   yet, and moved when it is still the default for the old start.
 * - A snapshot draft's spin-up is the draft's own value for the key, else the tree's current one. It follows
 *   when it is attached to the old start (it starts in the old start's month): both dates move by the months
 *   the start moved, keeping the length and the loop count. Back at what the snapshot has, the keys are dropped
 *   so the draft shows no change. A spin-up that is not attached, or that is off (no loops), stays.
 * - The moved spin-up is kept inside the forcing `coverage` when it is given: it still starts in the run
 *   start's month, and its end is cut at the coverage's end.
 * - `runEnd` is the run's end before this change. A spin-up cut to it (`withSpinupWithinRunEnd`) is derived, not
 *   the person's: a code draft's default cut short still follows the start, and a snapshot draft's is treated like
 *   one cut at the coverage, so a run period made shorter and then restored gets the snapshot's length again.
 */
export function withSpinupFollowingStart(
  custom: CustomParams | null,
  tree: ModelParameters | null,
  before: string,
  after: string,
  coverage: Coverage | null = null,
  fromCode = false,
  runEnd: string | null = null,
): CustomParams | null {
  if (!isRealDate(after)) return custom;
  const has = (key: string) => custom !== null && Object.prototype.hasOwnProperty.call(custom, key);
  let start: string;
  let end: string;
  if (fromCode) {
    const wanted = defaultSpinup(after)!;
    const old = defaultSpinup(before);
    const none = !has(LOOPS) && !has(SPINUP_START) && !has(SPINUP_END);
    // The default also counts when the run's end cut it short (`withSpinupWithinRunEnd`): that is the run's doing,
    // not a spin-up of the person's own, so a later start still moves it.
    const cutEnd =
      old !== null && runEnd !== null && isRealDate(runEnd) && isRealDate(old[SPINUP_END]) &&
      monthIndex(old[SPINUP_END]) > monthIndex(runEnd) && monthIndex(old[SPINUP_START]) <= monthIndex(runEnd)
        ? lastOfMonth(monthIndex(runEnd))
        : null;
    const untouched =
      old !== null &&
      custom?.[SPINUP_START] === old[SPINUP_START] &&
      (custom?.[SPINUP_END] === old[SPINUP_END] || (cutEnd !== null && custom?.[SPINUP_END] === cutEnd));
    if (!none && !untouched) return custom;
    start = wanted[SPINUP_START];
    end = wanted[SPINUP_END];
    if (none) custom = { ...custom, [LOOPS]: wanted[LOOPS] };
  } else {
    if (!isRealDate(before)) return custom;
    const read = (key: string) => {
      const field = slotField(tree, key);
      return has(key) ? custom![key] : (field?.current ?? null);
    };
    const [oldStart, oldEnd, loops] = [read(SPINUP_START), read(SPINUP_END), read(LOOPS)];
    if (!oldStart || !oldEnd || !isRealDate(oldStart) || !isRealDate(oldEnd)) return custom;
    if (loops !== null && !(Number(loops) > 0)) return custom;
    if (oldStart.slice(0, 7) !== before.slice(0, 7)) return custom;
    const delta = monthIndex(after) - monthIndex(before);
    start = firstOfMonth(monthIndex(oldStart) + delta);
    end = lastOfMonth(monthIndex(oldEnd) + delta);
    // A spin-up that the coverage cut short is not the length the snapshot has. When the draft's is exactly what
    // moving the snapshot's own spin-up to `before` gives (cut at the coverage), it is derived, not the person's:
    // move the snapshot's, so moving back (or on to a start with room) gets its length again instead of the cut one.
    const snapStart = slotField(tree, SPINUP_START)?.current ?? null;
    const snapEnd = slotField(tree, SPINUP_END)?.current ?? null;
    if (snapStart && snapEnd && isRealDate(snapStart) && isRealDate(snapEnd) && has(SPINUP_END) && snapEnd >= snapStart) {
      const shift = (months: number, date: string) => monthIndex(date) + months;
      const derivedEnd = (to: string) => {
        const e = lastOfMonth(shift(monthIndex(to) - monthIndex(snapStart), snapEnd));
        return coverage && isRealDate(coverage.end) && coverage.end >= to && e > coverage.end ? coverage.end : e;
      };
      // the run's own end cuts it too (`withSpinupWithinRunEnd`): that cut is derived as well
      const cutAtRunEnd = (e: string) =>
        runEnd !== null && isRealDate(runEnd) && monthIndex(e) > monthIndex(runEnd) && monthIndex(runEnd) >= monthIndex(oldStart)
          ? lastOfMonth(monthIndex(runEnd))
          : e;
      if (oldEnd === cutAtRunEnd(derivedEnd(before)) && oldStart.slice(0, 7) === before.slice(0, 7)) {
        end = derivedEnd(after);
        if (coverage && isRealDate(coverage.end) && coverage.end >= start && end > coverage.end) end = coverage.end;
      }
    }
  }
  if (coverage && isRealDate(coverage.end) && coverage.end >= start && end > coverage.end) end = coverage.end;
  let next = custom;
  for (const [key, value] of [[SPINUP_START, start], [SPINUP_END, end]] as const) {
    const current = slotField(tree, key)?.current ?? null;
    next = current === value ? resetPath(next, key) : { ...next, [key]: value };
  }
  return next;
}
