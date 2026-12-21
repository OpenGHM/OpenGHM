import type { AuditFilters } from "@/lib/admin/types";

/** The audit log's address for `filters`: only what is set, and a page only when one is
 *  asked for (a page offset from one filter rarely means anything under another). */
export function auditHref(basePath: string, filters: AuditFilters, page?: number): string {
  const search = new URLSearchParams();
  if (filters.category) search.set("category", filters.category);
  if (filters.actor_id) search.set("actor_id", filters.actor_id);
  if (filters.date_from) search.set("date_from", filters.date_from);
  if (filters.date_to) search.set("date_to", filters.date_to);
  if (page !== undefined && page > 1) search.set("page", String(page));
  const query = search.toString();
  return query ? `${basePath}?${query}` : basePath;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A `YYYY-MM-DD` from the address bar, or undefined for anything else: the
 *  backend answers 422 to a malformed day, which the page would show as a failure. */
export function parseDay(raw: string | undefined): string | undefined {
  if (!raw || !DAY.test(raw)) return undefined;
  // Date.parse rolls 2026-02-30 over to March 2 instead of refusing it, so the
  // day must survive a round trip; the backend's calendar starts at year 1.
  const parsed = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) return undefined;
  return raw >= "0001-01-01" ? raw : undefined;
}

/** A date filter in the address that is not a real day (`date_from=garbage`): the page drops it
 *  from the address rather than ignore it silently. */
export function hasInvalidDay(raw: string | undefined): boolean {
  return Boolean(raw) && parseDay(raw) === undefined;
}
