/** Whether `text` holds every whitespace-separated word of `query`, in any order and any case. An empty
 *  query matches everything. The list's backend search (`GET /jobs?q=`) reads a query the same way. */
export function matchesWords(text: string, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = text.toLowerCase();
  return words.every((word) => hay.includes(word));
}
