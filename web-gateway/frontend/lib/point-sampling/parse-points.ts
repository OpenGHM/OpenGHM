import { MAX_POINTS, POINT_ID_PATTERN, type PointInput } from "@/lib/point-sampling/types";

export interface ParseProblem {
  /** 1-based line of the pasted text; null for a problem of the whole paste. */
  line: number | null;
  message: string;
}

export interface ParsedPoints {
  points: PointInput[];
  problems: ParseProblem[];
}

/** A field as a finite number, or null: "", "abc", "1e999" and "0x10" are not numbers here. */
export function toNumber(text: string): number | null {
  const t = text.trim();
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** The fields of a line: tabs if it has any, else commas or semicolons, else runs of blanks. */
function fieldsOf(line: string): string[] {
  const trimmed = line.trim();
  if (trimmed.includes("\t")) return trimmed.split("\t").map((f) => f.trim());
  if (/[,;]/.test(trimmed)) return trimmed.split(/[,;]/).map((f) => f.trim());
  return trimmed.split(/\s+/);
}

/** The words that open a header line (case-insensitive), so a header is told from a row with a bad id. */
function looksLikeHeader(fields: string[]): boolean {
  if (fields.length < 3) return false;
  return toNumber(fields[1]) === null && toNumber(fields[2]) === null;
}

export function idProblem(id: string): string | null {
  if (id === "") return "The ID is empty.";
  if (!POINT_ID_PATTERN.test(id)) {
    return id.length > 40
      ? "The ID is longer than 40 characters."
      : `The ID "${id}" may use only letters, digits, dot, underscore and hyphen.`;
  }
  if (id.toLowerCase() === "date") return `The ID "${id}" is taken: it names the date column of the result.`;
  return null;
}

export function lonProblem(text: string): string | null {
  const n = toNumber(text);
  if (n === null) return "Longitude must be a number.";
  return n < -180 || n > 180 ? "Longitude must be between -180 and 180." : null;
}

export function latProblem(text: string): string | null {
  const n = toNumber(text);
  if (n === null) return "Latitude must be a number.";
  return n < -90 || n > 90 ? "Latitude must be between -90 and 90." : null;
}

/**
 * Points from pasted text: one per line, `id,lon,lat`, separated by commas, semicolons, tabs or blanks (a
 * paste from a spreadsheet is tab-separated). A first line whose longitude and latitude are not numbers is a
 * header and is skipped; blank lines are skipped. Every bad line is reported with its number, a repeated id
 * (ignoring case, also against the `existing` ids already in the table) is reported with the id named, and more
 * than `max` points in all is one problem of the whole paste.
 */
export function parsePoints(
  text: string,
  { max = MAX_POINTS, existing = [] }: { max?: number; existing?: readonly string[] } = {}
): ParsedPoints {
  const points: PointInput[] = [];
  const problems: ParseProblem[] = [];
  const seen = new Map<string, number>();
  const inTable = new Set(existing.map((id) => id.toLowerCase()));
  let first = true;
  text.split(/\r\n|\r|\n/).forEach((raw, index) => {
    const line = index + 1;
    if (raw.trim() === "") return;
    const fields = fieldsOf(raw);
    const isFirst = first;
    first = false;
    if (isFirst && looksLikeHeader(fields)) return;
    if (fields.length !== 3) {
      problems.push({
        line,
        message: `Line ${line}: expected an ID, a longitude and a latitude, but found ${fields.length} value${fields.length === 1 ? "" : "s"}.`,
      });
      return;
    }
    const [id, lon, lat] = fields;
    const bad = idProblem(id) ?? lonProblem(lon) ?? latProblem(lat);
    if (bad) {
      problems.push({ line, message: `Line ${line}: ${bad}` });
      return;
    }
    const key = id.toLowerCase();
    if (inTable.has(key)) {
      problems.push({ line, message: `Line ${line}: the ID "${id}" is already in the table.` });
      return;
    }
    const earlier = seen.get(key);
    if (earlier !== undefined) {
      problems.push({ line, message: `Line ${line}: the ID "${id}" is already used on line ${earlier}.` });
      return;
    }
    seen.set(key, line);
    points.push({ id, lon: Number(lon), lat: Number(lat) });
  });
  if (points.length === 0 && problems.length === 0) {
    problems.push({ line: null, message: "There is nothing to add. Paste one point per line: ID, longitude, latitude." });
  }
  const total = existing.length + points.length;
  if (total > max) {
    problems.push({
      line: null,
      message: `That makes ${total} points; the most one sampling takes is ${max}.`,
    });
  }
  return { points, problems };
}
