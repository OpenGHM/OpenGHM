/**
 * Run storage on Anvil scratch (ADR 0058): the words for sizes, the share of a limit used, and the
 * sentences the run page and the Review card use. Pure: no React, no network.
 */

import type { FilesState, StorageCheck } from "@/lib/jobs/types";

/** `312 GB`, `1.2 TB`, `45 MB`: decimal units, as the backend and Anvil count (`describe_bytes`). */
export function describeBytes(value: number): string {
  const units: [string, number][] = [
    ["TB", 1e12],
    ["GB", 1e9],
    ["MB", 1e6],
    ["kB", 1e3],
  ];
  for (const [i, [unit, size]] of units.entries()) {
    if (value >= size) {
      // 999.6 MB reads as 1000 MB once rounded: say 1 GB.
      if (i > 0 && value / size >= 999.5) {
        const [up, upSize] = units[i - 1];
        return `${(value / upSize).toFixed(1).replace(/\.0$/, "")} ${up}`;
      }
      const n = value / size;
      if (n >= 100 || unit === "kB" || unit === "MB") return `${Math.round(n)} ${unit}`;
      return `${n.toFixed(1).replace(/\.0$/, "")} ${unit}`;
    }
  }
  return `${Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0} B`;
}

/** `1,100`. */
export const describeCount = (n: number): string => n.toLocaleString("en-US");

/** The share of `quota` that `used` is, 0 to 100 (a limit of 0 is full when anything is used). */
export function usagePercent(used: number, quota: number): number {
  if (quota <= 0) return used > 0 ? 100 : 0;
  return Math.min(100, Math.max(0, (used / quota) * 100));
}

/** Days on the calendar from `now` to `iso`, in UTC as `dateOf` writes the date beside it; 0 when it is today or past. */
export function daysUntil(iso: string, now: Date = new Date()): number {
  const day = (d: Date) => Math.floor(d.getTime() / 86_400_000);
  return Math.max(0, day(new Date(iso)) - day(now));
}

/** "today", "in 1 day", "in 19 days". */
const inDays = (days: number): string => (days === 0 ? "today" : `in ${days} ${days === 1 ? "day" : "days"}`);

/** Whether a run's directories are no longer on Anvil: Anvil's purge or the gateway's retention. */
export const filesGone = (files: FilesState | null | undefined): boolean => files === "purged" || files === "expired";

/** What a run says about its files' retention: the verdict fields of a job (ADR 0058). */
export interface RetentionFacts {
  files_expire_at?: string | null;
  files_expired_at?: string | null;
  retention_hold?: boolean;
  storage_bytes?: number | null;
  storage_files?: number | null;
}

export const EMPTY_RETENTION = { files_expire_at: null, files_expired_at: null, retention_hold: false } as const;

const dateOf = (iso: string): string =>
  new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });

/** What the run page says about when the files go, or null when it says nothing. */
export function retentionSentence(
  run: RetentionFacts & { files: FilesState | null },
  now: Date = new Date()
): string | null {
  if (run.files === "expired") {
    return run.files_expired_at ? `The files were deleted on ${dateOf(run.files_expired_at)}.` : "The files were deleted.";
  }
  if (run.files !== "present") return null;
  if (run.retention_hold) return "An administrator is keeping these files.";
  if (!run.files_expire_at) return null;
  const when = inDays(daysUntil(run.files_expire_at, now));
  return `Files will be deleted on ${dateOf(run.files_expire_at)} (${when}). Download or publish what you want to keep.`;
}

/**
 * What a cancelled run's page says about the files it wrote, or null when they are gone (the page says that
 * elsewhere). A run past its deletion date no longer promises they stay: the gateway's sweep removes them
 * (ADR 0058) and Anvil's own 30-day purge may already have.
 */
export function cancelledFilesSentence(
  run: RetentionFacts & { files: FilesState | null },
  now: Date = new Date()
): string | null {
  if (filesGone(run.files)) return null;
  if (run.retention_hold) return "An administrator is keeping any files it wrote.";
  if (run.files_expire_at) {
    if (new Date(run.files_expire_at).getTime() <= now.getTime()) {
      return `Any files it wrote were due to be deleted on ${dateOf(run.files_expire_at)}, so they may already be gone.`;
    }
    return `Any files it wrote will be deleted on ${dateOf(run.files_expire_at)} (${inDays(daysUntil(run.files_expire_at, now))}), or sooner if you delete this snapshot draft.`;
  }
  return "Any files it wrote stay on Anvil until you delete this snapshot draft or they are removed after the retention period.";
}

/** `312 GB, 1,100 files`, or null when the run's size is not known. */
export function describeRunSize(bytes: number | null | undefined, files: number | null | undefined): string | null {
  if (bytes == null || files == null) return null;
  return `${describeBytes(bytes)}, ${describeCount(files)} ${files === 1 ? "file" : "files"}`;
}

/** The line under the Review card's estimate: what the run needs and what is used, or null with no estimate. */
export function storageLine(storage: StorageCheck | null | undefined): string | null {
  if (!storage || storage.estimated_bytes == null) return null;
  const base = `This run is estimated to use about ${describeBytes(storage.estimated_bytes)} of run storage. You have used ${describeBytes(storage.used_bytes)} of ${describeBytes(storage.quota_bytes)}.`;
  return storage.exempt ? `${base} Admins are not limited, so this is for information.` : base;
}

/** The runs list header's line. */
export function usageLine(storage: StorageCheck): string {
  return storage.exempt
    ? `${describeBytes(storage.used_bytes)} used. Admins are not limited.`
    : `${describeBytes(storage.used_bytes)} of ${describeBytes(storage.quota_bytes)} used`;
}

const GB = 1e9;

/** A limit in bytes as the number a person types in a field of gigabytes (decimal): `1000` for 1 TB. */
export const bytesToGb = (bytes: number): string => String(Number((bytes / GB).toFixed(3)));

/**
 * What a person typed as a limit, for the API: an empty field is null (the default), else a whole number
 * (`gb` is in decimal gigabytes, so 1.5 is 1.5e9 bytes). `undefined` is not a number or is negative.
 */
export function parseLimit(text: string, unit: "gb" | "files"): number | null | undefined {
  const t = text.trim();
  if (t === "") return null;
  if (!/^\d+(\.\d+)?$/.test(t)) return undefined;
  const n = Number(t);
  if (!Number.isFinite(n)) return undefined;
  return unit === "gb" ? Math.round(n * GB) : Number.isInteger(n) ? n : undefined;
}
