/**
 * A draft's dataset forks: a data `.init` edited as the run's own copy (ADR 0039).
 *
 * `parameters.forks` holds, per field that reads a dataset, the original and the values the copy
 * sets (`Var_Scale`, `Var_Offset`, `Units`, as text). The gateway names the copy and the run's
 * toolkit makes it; nothing here knows either. A fork with nothing to set is a repair: WBM 23.9.0
 * refuses some shipped descriptors for their `Code_Name` or a non-ASCII byte, and a copy fixes both.
 *
 * Pure rules for editing the list and for the words the Review step, the submit confirmation and
 * the job page use. Nothing here touches React or the network.
 */
import type { DatasetFork } from "@/lib/jobs/types";

export type { DatasetFork } from "@/lib/jobs/types";

/** The descriptor keys a copy may set, in the order they are shown and sent. */
export const FORK_KEYS = ["Var_Scale", "Var_Offset", "Units"] as const;
export type ForkKey = (typeof FORK_KEYS)[number];

const NUMBER_KEYS: readonly string[] = ["Var_Scale", "Var_Offset"];

/** WBM's own number form (`isNumber`): a digit before the point, so `.5` is not one. */
const WBM_NUMBER = /^[-+]?[0-9]+(\.[0-9]*)?([eE][-+]?[0-9]+(\.[0-9]*)?)?$/;

/** The backend refuses a value longer than this. */
const MAX_LENGTH = 256;

/** What `GET .../datasets/{id}/dataset-init` answers: the values of one data init of the snapshot's
 *  model input, as text (empty when the file has no such key). The Edit dataset panel shows them
 *  beside the values a copy sets. */
export interface DatasetInit {
  path: string;
  name: string;
  Code_Name: string;
  Units: string;
  Var_Scale: string;
  Var_Offset: string;
  Time_Series: string;
  Start_Date: string;
  End_Date: string;
}

export function forkAt(forks: readonly DatasetFork[] | null | undefined, path: string): DatasetFork | null {
  return forks?.find((f) => f.path === path) ?? null;
}

/** The forks sorted by field path with their values in the fixed key order, and `null` for none:
 *  two lists holding the same forks are the same text. */
export function canonicalForks(forks: readonly DatasetFork[] | null | undefined): DatasetFork[] | null {
  if (!forks || forks.length === 0) return null;
  return [...forks]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((f) => ({
      path: f.path,
      original: f.original,
      set: Object.fromEntries(
        [...Object.keys(f.set)]
          .sort((a, b) => order(a) - order(b) || (a < b ? -1 : 1))
          .map((key) => [key, f.set[key]])
      ),
    }));
}

/** `after` when it holds other forks than `before` (none and an empty list are the same), else `undefined`: what an
 *  `update(custom, forks)` takes to leave the forks as they are, so a change of values writes no `forks` key. */
export function forksIfChanged(
  before: readonly DatasetFork[] | null | undefined,
  after: readonly DatasetFork[] | null | undefined
): DatasetFork[] | null | undefined {
  const next = canonicalForks(after);
  return JSON.stringify(next) === JSON.stringify(canonicalForks(before)) ? undefined : next;
}

const order = (key: string): number => {
  const at = (FORK_KEYS as readonly string[]).indexOf(key);
  return at < 0 ? FORK_KEYS.length : at;
};

/** The list with `fork` in place of the one for its field, or added. */
export function withFork(forks: readonly DatasetFork[] | null | undefined, fork: DatasetFork): DatasetFork[] | null {
  return canonicalForks([...(forks ?? []).filter((f) => f.path !== fork.path), fork]);
}

/** The list without the fork of `path`. */
export function withoutFork(forks: readonly DatasetFork[] | null | undefined, path: string): DatasetFork[] | null {
  return canonicalForks((forks ?? []).filter((f) => f.path !== path));
}

/** The list without the forks of any of `paths`. */
export function withoutForks(
  forks: readonly DatasetFork[] | null | undefined,
  paths: readonly string[]
): DatasetFork[] | null {
  const gone = new Set(paths);
  return canonicalForks((forks ?? []).filter((f) => !gone.has(f.path)));
}

/** The paths of the forks. */
export const forkPaths = (forks: readonly DatasetFork[] | null | undefined): string[] =>
  (forks ?? []).map((f) => f.path);

/** The message for one value of a copy, as the backend would give it, or null when it is fine. The
 *  backend decides; this is only so the panel can say it as the person types. */
export function forkValueProblem(key: ForkKey, value: string): string | null {
  const text = value.trim();
  if (text === "") return null; // not set: the original's value stays
  if (!/^[\x20-\x7e]*$/.test(value)) {
    return key === "Units" && /[\x00-\x1f\x7f]/.test(value)
      ? "Units must be a single line of text."
      : "Use ASCII characters only: WBM cannot read anything else.";
  }
  if (value.length > MAX_LENGTH) return `At most ${MAX_LENGTH} characters.`;
  if (!NUMBER_KEYS.includes(key)) return null;
  if (!WBM_NUMBER.test(text)) return "Use a number like 1.1 or 2e-3.";
  const number = Number(text);
  if (!Number.isFinite(number)) return "The number is too large.";
  if (key === "Var_Scale" && number === 0) return "WBM reads a Var_Scale of 0 as 1, so it cannot be used.";
  return null;
}

/** A caution for a value of a copy that WBM accepts but that is rarely meant, or null. A negative `Var_Scale`
 *  flips the sign of every value read (WBM takes any number; the docs set no sign), so it is said, not refused. */
export function forkValueWarning(key: ForkKey, value: string): string | null {
  if (key !== "Var_Scale" || forkValueProblem(key, value) !== null) return null;
  const text = value.trim();
  return text !== "" && Number(text) < 0
    ? "A negative Var_Scale flips the sign of every value the dataset gives, which is rarely what a rate or an amount needs."
    : null;
}

/** The file name of a data init path. */
export const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** What a copy sets, as the lists read it: `Var_Scale 1.1, Units mm/day`. */
export function describeSet(set: Readonly<Record<string, string>>): string {
  return Object.keys(set)
    .sort((a, b) => order(a) - order(b))
    .map((key) => `${key} ${set[key]}`)
    .join(", ");
}

/** The line a fork has in the Review step, the submit confirmation and the job page: the original
 *  it copies and what it sets (`copy of merra2_prectotcorr_d.init, Var_Scale 1.1`); a copy that sets
 *  nothing says it repairs. */
export function forkSummary(fork: DatasetFork): string {
  const what = describeSet(fork.set);
  return `copy of ${fileName(fork.original)}${what ? `, ${what}` : " (repaired)"}`;
}

/** A number as a person types it: digits with an optional point and exponent, signed or not. */
const PLAIN_NUMBER = /^[-+]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][-+]?[0-9]+)?$/;

/** A number as text without the float noise of a product (`86400 × 1.1` is `95040.00000000001`). */
const clean = (number: number): string => String(Number(number.toPrecision(12)));

/** The original's number, or null when it is empty or not a finite one. */
function originalNumber(original: string): number | null {
  const text = original.trim();
  if (!PLAIN_NUMBER.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

/** The `Var_Scale` a multiplier makes: the original's `Var_Scale` times `factor`, as text. `Var_Scale`
 *  is the whole factor WBM applies (`value × Var_Scale + Var_Offset`), so a change of x% of the data
 *  is the original times 1 + x/100: `86400` times `1.1` is `95040`. Null when either is not a finite
 *  number. */
export function scaleFromFactor(original: string, factor: string): string | null {
  const base = originalNumber(original);
  const text = factor.trim();
  if (base === null || !PLAIN_NUMBER.test(text)) return null;
  const product = base * Number(text);
  return Number.isFinite(product) ? clean(product) : null;
}

/** The multiplier a `Var_Scale` is of the original's, as text (`95040` over `86400` is `1.1`), or
 *  `""` when either is not a finite number or the original is 0. */
export function factorFromScale(original: string, scale: string): string {
  const base = originalNumber(original);
  const text = scale.trim();
  if (base === null || base === 0 || !WBM_NUMBER.test(text)) return "";
  const ratio = Number(text) / base;
  return Number.isFinite(ratio) ? clean(ratio) : "";
}

const readNumber = (text: string): number | null => {
  const t = text.trim();
  if (!WBM_NUMBER.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

/** Whether a value of the copy says what the original already has: the same number (`86400` and `86400.0`; an
 *  `Var_Offset` of `0` where the original sets none, WBM's offset being 0) or the same units after trimming. Such a
 *  value is not a change. */
export function equalsOriginal(key: ForkKey, value: string, original: string): boolean {
  const text = value.trim();
  const from = original.trim();
  if (key === "Units") return text === from;
  const number = readNumber(text);
  if (number === null) return false;
  if (from === "") return key === "Var_Offset" && number === 0;
  return number === readNumber(from);
}

/** The values of a copy without those that equal the original's (`original` null: not known yet, nothing is dropped). */
export function withoutUnchanged(
  set: Readonly<Record<string, string>>,
  original: Readonly<Partial<Record<ForkKey, string>>> | null
): Record<string, string> {
  if (original === null) return { ...set };
  return Object.fromEntries(
    Object.entries(set).filter(([key, value]) => !(FORK_KEYS as readonly string[]).includes(key) || !equalsOriginal(key as ForkKey, value, original[key as ForkKey] ?? ""))
  );
}

/** Whether a value of any copy is one the backend would refuse (`forkValueProblem`): what keeps Apply off. */
export const forksHaveProblems = (forks: readonly DatasetFork[] | null | undefined): boolean =>
  (forks ?? []).some((f) => FORK_KEYS.some((key) => key in f.set && forkValueProblem(key, f.set[key]) !== null));

/** The forks with their `Units` trimmed: the text is trimmed when it is saved, not as it is typed. */
export function withTrimmedUnits(forks: readonly DatasetFork[] | null | undefined): DatasetFork[] | null {
  if (!forks) return null;
  return forks.map((f) => ("Units" in f.set ? { ...f, set: { ...f.set, Units: f.set.Units.trim() } } : f));
}
