/** Where "Back to Data Repository" goes: the catalogue as the person left it, filters included. */

const KEY = "openghm:catalogue-query";
const CATALOGUE = "/repository";

/** Remember the catalogue's query string (no leading "?"; empty when no filter is set). */
export function rememberCatalogueQuery(query: string): void {
  try {
    const q = query.replace(/^\?/, "");
    if (q) window.sessionStorage.setItem(KEY, q);
    else window.sessionStorage.removeItem(KEY);
  } catch {
    // No sessionStorage (server, privacy mode): the link falls back to the plain catalogue.
  }
}

/** The remembered query string, or "" when none is stored or storage is unavailable. */
export function recalledCatalogueQuery(): string {
  try {
    return window.sessionStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

/** `/repository`, plus `?<query>` when the catalogue left filters behind. Always on /repository. */
export function catalogueReturnHref(): string {
  const q = recalledCatalogueQuery().replace(/^\?/, "");
  return q ? `${CATALOGUE}?${q}` : CATALOGUE;
}
