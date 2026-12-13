/**
 * Numeric URL parameters, read strictly. A shared link with a hand-edited or
 * mangled number (`1e21`, `0x7e4`, `1999.5`, ` `) must not reach the backend,
 * whose integer params answer 422 and would blank the whole page: such a value
 * is treated as absent instead.
 */

/** The largest page number the backend accepts (it caps `page` at this). */
export const MAX_PAGE = 1_000_000;

/** The largest integer a URL param may carry; keeps `String(n)` free of exponents. */
const MAX_SAFE_DIGITS = 15;

/**
 * The longest decimal a URL param may carry. Longer than an integer's limit on
 * purpose: the resolution presets are written with `String(5 / 60)`
 * ("0.08333333333333333", 19 chars), and those links must round-trip. Digits
 * and one dot only, so `String(n)` of the result is never an exponent.
 */
const MAX_DECIMAL_LENGTH = 32;

/** A non-negative integer written only with ASCII digits, else `null`. */
export function parseUintParam(v: string | null | undefined): number | null {
  if (v == null || !/^\d+$/.test(v) || v.length > MAX_SAFE_DIGITS) return null;
  return Number(v);
}

/** A non-negative decimal (`0.25`) written plainly, else `null`. */
export function parseDecimalParam(v: string | null | undefined): number | null {
  if (v == null || !/^\d+(\.\d+)?$/.test(v) || v.length > MAX_DECIMAL_LENGTH) return null;
  return Number(v);
}

/** A page number: a whole number from 1 to `MAX_PAGE`; anything else is page 1 (above the cap, the cap). */
export function parsePageNumber(v: string | null | undefined): number {
  if (v == null || !/^\d+$/.test(v)) return 1;
  const n = v.length > MAX_SAFE_DIGITS ? MAX_PAGE : Number(v);
  return n < 1 ? 1 : Math.min(n, MAX_PAGE);
}

/**
 * One query parameter as a string. A repeated key (`?q=a&q=b`) reaches a page as
 * an array, and a string method called on it (`.trim()`) is a crash that blanks
 * the page; the first value is the one used, as everywhere else.
 */
export function firstParam(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}
