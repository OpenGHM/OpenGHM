/**
 * The query a list page should be at when `page` asks for a page the list does not have (`?page=9999` on 4 results):
 * the same query with the last page (no `page` for the first), or null when the page exists or the answer is unknown.
 * The page then redirects, so the list never shows a count beside "nothing here" with no pager to get back.
 */
export function clampedQuery(
  raw: Record<string, string | string[] | undefined>,
  page: number,
  answer: { totalPages: number } | null
): Record<string, string | string[] | undefined> | null {
  if (!answer || !Number.isFinite(page)) return null;
  const last = Math.max(1, answer.totalPages);
  if (page <= last) return null;
  const rest = { ...raw };
  delete rest.page;
  return last === 1 ? rest : { ...rest, page: String(last) };
}
