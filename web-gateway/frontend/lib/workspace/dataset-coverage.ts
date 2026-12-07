import type { DatasetCandidate, ParamField } from "@/lib/workspace/model-parameters";

/**
 * How a dataset lies over the draft's river network (`POST /repository/dataset-coverage`, the same call the submit's
 * rules `network_not_covered` and `network_partly_covered` make): `covers`, `partial` (half of the network's box or
 * more, not all of it), `smaller` (under half of it), or `unknown` (the gateway cannot tell: no mark).
 */
export type CoverageState = "covers" | "partial" | "smaller" | "unknown";

export interface DatasetRef {
  model_input_id: string;
  value: string;
}

export interface DatasetCoverageResponse {
  network_known: boolean;
  datasets: { model_input_id: string; value: string; state: CoverageState; share: number | null }[];
}

/** The draft's river network as the backend asks for it: the model input that holds the file and the file. */
export function networkRef(value: string, candidates: readonly DatasetCandidate[] | null | undefined): DatasetRef | null {
  const input = (candidates ?? []).find((c) => c.value === value)?.model_input;
  return value !== "" && input ? { model_input_id: input.id, value } : null;
}

/** Whether the chooser of this field asks where the datasets lie: any dataset or file field except the network itself
 *  and the fields the tree marks `covers_part` (a mask, the aquifers), which are meant to cover part of it. */
export const judgesCoverage = (field: ParamField): boolean => field.path !== "Network" && field.covers_part !== true;

/** The refs of the candidates the chooser lists that can be asked about: a dataset has the model input that holds it. */
export function candidateRefs(candidates: readonly DatasetCandidate[]): DatasetRef[] {
  return candidates.flatMap((c) => (c.model_input && c.disabled === null ? [{ model_input_id: c.model_input.id, value: c.value }] : []));
}

export const refKey = (ref: DatasetRef): string => `${ref.model_input_id}\u0000${ref.value}`;

/** What the card says of a dataset that does not cover the network, in a few words; null: nothing to say. */
export function coverageMark(state: CoverageState | undefined): string | null {
  if (state === "smaller") return "Covers a smaller area than this network";
  if (state === "partial") return "Covers only part of this network";
  return null;
}
