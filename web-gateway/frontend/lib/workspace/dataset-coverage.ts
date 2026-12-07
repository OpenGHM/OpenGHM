import { allFields, effectiveValue, type CustomParams, type ModelParameters, type DatasetCandidate, type ParamField } from "@/lib/workspace/model-parameters";

/**
 * How a dataset lies over the draft's river network (`POST /repository/dataset-coverage`, the same call the submit's
 * rules `network_not_covered` and `network_partly_covered` make): `covers`, `partial` (half of the network's box or
 * more, not all of it), `smaller` (under half of it), or `unknown` (the gateway cannot tell: no mark).
 */
export type CoverageState = "covers" | "partial" | "smaller" | "unknown";

/** The size of a cell of a dataset's first file along x and along y, in the unit of the file's coordinates. */
export interface CellSize {
  x: number;
  y: number;
}

export interface DatasetRef {
  model_input_id: string;
  value: string;
}

export interface DatasetCoverageResponse {
  network_known: boolean;
  datasets: { model_input_id: string; value: string; state: CoverageState; share: number | null; cell?: CellSize | null }[];
}

/** What the chooser knows of one dataset: how it lies over the network and the size of its cells (null: unreadable). */
export interface DatasetInfo {
  state: CoverageState;
  cell: CellSize | null;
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

/** A cell size as the chip says it: "6 arc-min", "30 arc-sec"; a size that is not in degrees (a projected grid) as its
 *  number. The backend's `_arc` says the same in words. */
export function gridLabel(cell: CellSize): string {
  const one = (deg: number): string => {
    if (deg > 2) return `${Number(deg.toPrecision(4))}`;
    const minutes = deg * 60;
    return minutes >= 0.99 ? `${Number(minutes.toPrecision(4))} arc-min` : `${Number((deg * 3600).toPrecision(4))} arc-sec`;
  };
  const x = one(cell.x);
  return Math.abs(cell.x - cell.y) <= GRID_TOLERANCE * cell.y ? x : `${x} by ${one(cell.y)}`;
}

/** WBM compares the cell sizes of a `same_grid` module's datasets and stops when they differ by more than this share
 *  of the second one's (`cross_rules._GRID_TOLERANCE`). */
const GRID_TOLERANCE = 0.0001;

export const cellsDiffer = (a: CellSize, b: CellSize): boolean =>
  Math.abs(a.x - b.x) > GRID_TOLERANCE * b.x || Math.abs(a.y - b.y) > GRID_TOLERANCE * b.y;

/** A dataset another field of the same-grid group reads now: the field's name and the dataset as the backend asks for it. */
export interface GridPeer {
  label: string;
  ref: DatasetRef;
}

/** The fields the tree says share a grid with `field` that already read a listed dataset (the draft's own, else the
 *  snapshot's): the datasets a candidate of `field` is compared to. Empty for a field with no such group. */
export function gridPeers(field: ParamField, fields: readonly ParamField[], custom: CustomParams | null): GridPeer[] {
  const group = field.same_grid ?? [];
  const peers: GridPeer[] = [];
  for (const other of fields) {
    if (other.path === field.path || !group.includes(other.path)) continue;
    const value = effectiveValue(other, custom);
    const input = value ? (other.candidates ?? []).find((c) => c.value === value)?.model_input : undefined;
    if (value && input) peers.push({ label: other.label, ref: { model_input_id: input.id, value } });
  }
  return peers;
}

/** What the card says of a candidate whose cells differ from a peer's: "Different grid from the glacier melt
 *  discharge"; one entry per peer it differs from. Nothing when either grid is unread. */
export function gridMarks(cell: CellSize | null | undefined, peers: readonly GridPeer[], infos: Record<string, DatasetInfo>): string[] {
  if (!cell) return [];
  return peers.flatMap((p) => {
    const other = infos[refKey(p.ref)]?.cell;
    return other && cellsDiffer(cell, other)
      ? [`Different grid from the ${p.label.charAt(0).toLowerCase()}${p.label.slice(1)} (${gridLabel(other)})`]
      : [];
  });
}

/** What a chooser needs to mark the datasets of its field: the draft's river network and the datasets the field's
 *  same-grid peers read. */
export interface GridContext {
  network: DatasetRef | null;
  peers: GridPeer[];
}

export function gridContext(tree: ModelParameters | null, custom: CustomParams | null, field: ParamField): GridContext {
  const fields = tree ? allFields(tree.groups) : [];
  const net = fields.find((f) => f.path === "Network");
  return {
    network: net ? networkRef(effectiveValue(net, custom) ?? "", net.candidates) : null,
    peers: gridPeers(field, fields, custom),
  };
}
