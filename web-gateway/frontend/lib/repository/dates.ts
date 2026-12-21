/**
 * `December 12, 2026`, read in UTC. The detail pages render on the server, so
 * a zone-less format would print the host's day (a KST host turns
 * 2026-12-12T16:30:00Z into December 13); one zone keeps every date on the
 * page, and every viewer, on the same day.
 */
export function formatUtcLongDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}
