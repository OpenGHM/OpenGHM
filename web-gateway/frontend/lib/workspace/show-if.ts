/**
 * The tree's `show_if` expressions, which say when a field or group applies ("input_form == awc", "loops > 0",
 * "pet_method in [Penman-Monteith, FAO-56]", "not sw_gw_ratio", "params is empty",
 * "land.land_cover.land_cover_et@enabled or ..."). The backend serves them as text; the wizard reads the small
 * grammar below so that a field that does not apply to the draft's current choice is not laid out, and says the
 * rest in words. An expression it cannot read applies (when unsure, the field is shown). No React here.
 */

/** What an expression is read against: the values of the keys beside the node, and which processes are on. */
export interface ShowIfScope {
  /** The draft's value of the node's sibling (or any) key `key`; null when the tree has no such key. */
  value: (key: string) => string | null;
  /** The label of a key, and of one of its options, for the words. */
  label: (key: string) => string | null;
  optionLabel: (key: string, value: string) => string;
  /** Whether the process with this tree key is on; null when the tree has none. */
  moduleOn: (key: string) => boolean | null;
}

const empty = (v: string | null): boolean => v === null || v.trim() === "" || v.trim() === "0";
const norm = (v: string): string => v.trim().toLowerCase();

/** One atom: true, false, or null when it is not in the grammar. */
function atom(text: string, scope: ShowIfScope): boolean | null {
  const t = text.trim();
  let m: RegExpMatchArray | null;
  if ((m = t.match(/^([\w.]+)@enabled$/))) return scope.moduleOn(m[1].split(".").pop() as string);
  if ((m = t.match(/^not\s+(\w+)$/))) {
    const v = scope.value(m[1]);
    return v === null ? null : empty(v);
  }
  if ((m = t.match(/^(\w+)\s+is\s+empty$/))) {
    const v = scope.value(m[1]);
    return v === null ? null : v.trim() === "";
  }
  if ((m = t.match(/^(\w+)\s+in\s+\[(.*)\]$/))) {
    const v = scope.value(m[1]);
    return v === null ? null : m[2].split(",").map(norm).includes(norm(v));
  }
  if ((m = t.match(/^(\w+)\s*(==|!=)\s*(\S+)$/))) {
    const v = scope.value(m[1]);
    if (v === null) return null;
    const same = norm(v) === norm(m[3]) || (Number.isFinite(Number(v)) && v.trim() !== "" && Number(v) === Number(m[3]));
    return m[2] === "==" ? same : !same;
  }
  if ((m = t.match(/^(\w+)\s*>\s*(-?\d+(?:\.\d+)?)$/))) {
    const v = scope.value(m[1]);
    return v === null || v.trim() === "" ? (v === null ? null : false) : Number(v) > Number(m[2]);
  }
  return null;
}

/** Whether the node applies. `or` of `and`s of atoms; an atom outside the grammar counts as true. */
export function showIfHolds(expr: string | null | undefined, scope: ShowIfScope): boolean {
  if (!expr) return true;
  return expr.split(/\s+or\s+/).some((conj) => conj.split(/\s+and\s+/).every((a) => atom(a, scope) ?? true));
}

/** The condition in words ("Used when Infiltration method is HBV"), or null when it is not one of the plain shapes. */
export function describeShowIf(expr: string | null | undefined, scope: ShowIfScope): string | null {
  if (!expr) return null;
  const m = expr.trim().match(/^(\w+)\s*(==|in)\s*(.+)$/);
  if (!m || /\s(or|and)\s/.test(expr)) {
    const n = expr.trim().match(/^(\w+)\s*>\s*0$/);
    const label = n ? scope.label(n[1]) : null;
    return label ? `Used when ${label.toLowerCase()} is above 0` : null;
  }
  const label = scope.label(m[1]);
  if (!label) return null;
  const values =
    m[2] === "==" ? [m[3]] : m[3].replace(/^\[|\]$/g, "").split(",").map((v) => v.trim());
  const options = values.map((v) => scope.optionLabel(m[1], v)).join(" or ");
  // "Soil water given as" reads "soil water is given as ..."
  return label.endsWith(" given as")
    ? `Used when ${label.slice(0, -" given as".length).toLowerCase()} is given as ${options}`
    : `Used when ${label.toLowerCase()} is ${options}`;
}
