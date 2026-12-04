/**
 * A model input's subcategories as chips show them: the distinct non-empty `subcategory` values of its
 * `datasets[]`, in order of first appearance (the backend's `distinct_subcategories` computes the same list
 * for the catalogue item's `subcategories`).
 */

/** The distinct, non-empty `subcategory` of each dataset, in order of first appearance. */
export function distinctSubcategories(datasets: readonly { subcategory?: string | null }[]): string[] {
  const seen = new Set<string>();
  for (const d of datasets) if (d.subcategory) seen.add(d.subcategory);
  return [...seen];
}

/** The first `max` subcategories to show as chips, and how many more there are. */
export function splitSubcategories(
  subcategories: readonly string[],
  max: number
): { shown: string[]; more: number; hidden: string[] } {
  return {
    shown: subcategories.slice(0, max),
    more: Math.max(0, subcategories.length - max),
    hidden: subcategories.slice(max),
  };
}
