import type { ModelInput } from "@/lib/repository/types";

type Dataset = ModelInput["datasets"][number];

export interface ModelInputSource {
  /** 1-based, in order of first appearance in `datasets`. */
  n: number;
  citation: string;
  /** The datasets citing it, in order: code and init path (a code is not unique). */
  datasets: { code: string; init: string }[];
}

/**
 * The distinct citation strings of a model input's datasets, numbered from 1
 * in the order they first appear. The datasets table's "[n]" and the Sources
 * section both come from this one numbering.
 */
export function buildSources(datasets: readonly Pick<Dataset, "code" | "init" | "citation">[]): ModelInputSource[] {
  const byCitation = new Map<string, ModelInputSource>();
  for (const d of datasets) {
    let source = byCitation.get(d.citation);
    if (!source) {
      source = { n: byCitation.size + 1, citation: d.citation, datasets: [] };
      byCitation.set(d.citation, source);
    }
    source.datasets.push({ code: d.code, init: d.init });
  }
  return [...byCitation.values()];
}

/** citation -> its number, for the table's "[n]" links. */
export function sourceNumbers(sources: readonly ModelInputSource[]): Map<string, number> {
  return new Map(sources.map((s) => [s.citation, s.n]));
}
