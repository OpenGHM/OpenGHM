/**
 * The catalogue's dataset shape, built on the generated spec types
 * (`./generated.ts`, from `schemas/snapshot-spec/metadata/1.0.0.json` —
 * never hand-edit that file). See
 * `docs/reference/metadata-format.md#the-gateways-catalogue` for what every
 * field here is and, for the legacy fields this replaces, why each was
 * dropped or where it's derived from instead.
 */
import type { OpenGHMSnapshotMetadata } from "./generated";
import type { OpenGHMModelInputMetadata } from "./generated-model-input";

export type SortOption = "relevance" | "newest" | "title-az" | "title-za";

/**
 * The catalogue route's sorts: the single-kind routes' four, and earliest
 * temporal coverage start first. `/datasets` and `/model-inputs` do not take
 * the last, so it is not in `SortOption`.
 */
export type CatalogueSortOption = SortOption | "coverage-start";

/** How the catalogue lays its cards out. A view of the same results, so it is not sent to the backend. */
export type CatalogueView = "list" | "grid";

// ─── WBM code versions ──────────────────────────────────────────────────────

/**
 * A snapshot's WBM code against the manifest of published code versions.
 * `current`: a new snapshot draft may start from it. `legacy`: it keeps working
 * and stays visible, but no new draft starts from it. `withdrawn`: known bad.
 * `unlisted`: its version is not in the list. `mismatch`: listed, but its tree
 * hash is not the listed one. `unknown`: the list could not be read (nothing is
 * refused) or the snapshot names no code.
 */
export type CodeState = "current" | "legacy" | "withdrawn" | "unlisted" | "mismatch" | "unknown";

/** One entry of `GET /api/v1/wbm-code` (`WbmCodeVersion` in the backend). */
export interface WbmCodeVersion {
  version: string;
  /** sha256 of the code tree: the identity; `version` is a name. */
  treeHash: string;
  status: "current" | "legacy" | "withdrawn";
  /** ISO date. */
  published: string;
  /** Why it was withdrawn; absent unless the manifest gives one. */
  reason?: string;
  /** The image a run on this version uses, pinned by digest (ADR 0050); absent when none is
   *  pinned, and such a version cannot be the basis of a draft. */
  container?: { image: string; version: string; digest: string };
}

/** `GET /api/v1/wbm-code` (`WbmCodeResponse`): `readable` is false, with empty lists, when the list could not be read. */
export interface WbmCodeResponse {
  versions: WbmCodeVersion[];
  /** The versions with status `current`. */
  current: string[];
  /** The versions a draft can start from without a snapshot (ADR 0050): `current` and with a
   *  pinned image. Absent from a backend that predates it. */
  startable?: string[];
  latest: string | null;
  readable: boolean;
}

// ─── Dataset ──────────────────────────────────────────────────────────────────

/**
 * A snapshot as the API returns it: every spec field, unchanged, plus the
 * three values the backend computes and never stores — see
 * `app/models/repository.py`'s `DatasetResponse`.
 */
export interface Dataset extends OpenGHMSnapshotMetadata {
  /** Where `uses.modelCode` stands against the published WBM code list
   *  (`app/services/wbm_code.py`): the picker offers only `current` and `unknown`. */
  codeState: CodeState;
  spatialResolutionDegrees: number;
  licenseUrl: string;
  /** `runtime.generatedAt`, exposed at the top level too — the default sort key. */
  generatedAt: string;
  /** Where a simulation of this snapshot may start, read from its init by the single
   *  snapshot route only (`DatasetDetailResponse`): `year` January 1, `month`
   *  the first of a month, `none` no rule, `null` the init could not be read.
   *  Absent on a list row. */
  runStartAlignment?: "year" | "month" | "none" | null;
  /** The year the init's multi-year aggregation starts in, which a simulation must
   *  reach (`lib/jobs/aggregation-window.ts`); `null` when the init sets none
   *  or could not be read. Absent on a list row. */
  aggregationStartYear?: number | null;
  /** What the snapshot's own init does after the simulation, read from it by the
   *  single snapshot route only: `none` the init has no post-processing settings,
   *  `standard` its `Run` is false, `climatology` its `Run` is true (WBM's
   *  post-processing runs after the simulation); `null` the init could not be read. Absent on a list row. */
  postProcessing?: "none" | "standard" | "climatology" | null;
  /** What the init's `PostProcessing` block sets, key by key as WBM reads it, from
   *  the single snapshot route only; `null` when `postProcessing` is `none` or
   *  `null`. Whether a setting takes effect is derived by the reader
   *  (`components/workspace/output-choice-field.tsx`). */
  postProcessingSettings?: PostProcessingSettings | null;
  /** Whether a draft may ask for climatology: the backend has it switched on
   *  (`CLIMATOLOGY_ENABLED`, off by default), the init has a post-processing run
   *  to turn on and the snapshot has a measured `postProcessingWalltime` to size
   *  the walltime by. Single snapshot route only; absent counts as false. */
  climatologyAvailable?: boolean;
}

export interface PostProcessingSettings {
  /** `Run`: WBM post-processes after the simulation. */
  run: boolean;
  /** `Temporal_Aggregation`: daily to monthly to yearly files. */
  temporalAggregation: boolean;
  /** `Climatology`, WBM's default (true) when the init does not say. Climatology
   *  files are written only with `temporalAggregation`. */
  climatology: boolean;
  /** `Climatology` is absent or empty, so `climatology` is WBM's default. */
  climatologyDefault: boolean;
  /** `TA_multi_year_start` and `TA_multi_year_timestep`, both set: yearly
   *  climatologies over each `step`-year range from `start`. Set whatever
   *  `climatology` says; it takes effect only with climatology on. */
  multiYear: { start: number; step: number } | null;
  /** `Polygon_Aggregation` is set. */
  polygonAggregation: boolean;
  /** `Forks`; `null` when the init does not set it (WBM's default is 8). */
  forks: number | null;
}

// ─── Model input ───────────────────────────────────────────────────────────────

/**
 * A model input as the API returns it: every spec field, unchanged, plus
 * the one value the backend computes and never stores — see
 * `app/models/repository.py`'s `ModelInputResponse`. Sibling of `Dataset`
 * (ADR 0015, spec.md Decision 2) — both are published, immutable, citable
 * artifacts under the Data Repository.
 */
export interface ModelInput extends OpenGHMModelInputMetadata {
  licenseUrl: string;
  /** The distinct `datasets[].subcategory` values, in order of first appearance (the card's chips). */
  subcategories: string[];
}

export interface ModelInputFilterState {
  searchQuery: string;
  sortBy: SortOption;
  page: number;
}

export interface ModelInputListResponse {
  items: ModelInput[];
  totalCount: number;
  totalPages: number;
  page: number;
}

// ─── Catalogue (snapshots and model inputs in one list) ─────────────────────

/** What a catalogue row is: a snapshot or a model input. */
export type CatalogueKind = "snapshot" | "model-input";

/**
 * One row of `GET /repository/catalogue`: the same JSON the single-kind
 * routes return, plus `kind` so the list can tell them apart.
 */
export type CatalogueItem =
  | (Dataset & { kind: "snapshot" })
  | (ModelInput & { kind: "model-input" });

/** One checkbox in a facet group. `count` ignores that group's own selection. */
export interface CatalogueFacetOption {
  value: string;
  label: string;
  count: number;
  /** The `subcategory` facet only: the category the option sits under. */
  category?: string;
}

/** The facet keys that are repeatable query parameters with option lists. */
export type CatalogueFacetKey =
  | "type"
  | "category"
  | "subcategory"
  | "tag"
  | "keyword"
  | "creator"
  | "license"
  | "output"
  | "forcing"
  | "process"
  | "wbm";

export interface CatalogueFacets extends Record<CatalogueFacetKey, CatalogueFacetOption[]> {
  /** The earliest and latest year any item covers, or `null` when none has a period. */
  yearBounds: { min: number; max: number } | null;
  /** Each spatial resolution (degrees) and the items with it under every other filter; absent from an older response. */
  resolutions?: { degrees: number; count: number }[];
}

export interface CatalogueResponse {
  items: CatalogueItem[];
  totalCount: number;
  totalPages: number;
  page: number;
  facets: CatalogueFacets;
}

/**
 * Who may find an artifact in the catalogue: the envelope's `visibility`.
 * Separate from freezing, which every published artifact is.
 */
export type Visibility = "public" | "private";

/**
 * A catalogue item the signed-in user owns: the item plus the envelope's
 * `visibility` and `registeredAt` (an ISO timestamp, when this gateway learned
 * of the artifact). Spread over the union, so each kind keeps its own shape.
 */
export type MineItem = CatalogueItem & { visibility: Visibility; registeredAt: string };

/** `GET /repository/mine`: what the signed-in user published, newest registration first. No paging, no facets. */
export interface MineResponse {
  items: MineItem[];
}

/**
 * The catalogue's filters. Each facet key holds the selected option `value`s
 * and is also the query-parameter name (repeated, one per value): within one
 * facet the values are OR, across facets AND.
 */
export interface CatalogueFilterState extends Record<CatalogueFacetKey, string[]> {
  searchQuery: string;
  yearStart: number | null;
  yearEnd: number | null;
  /** Degrees. */
  spatialResMin: number | null;
  spatialResMax: number | null;
  /**
   * A bounding box in decimal degrees (EPSG:4326): the filter matches an item
   * whose spatial coverage overlaps it. All four are set or none is; `west`
   * above `east` crosses the antimeridian.
   */
  boxNorth: number | null;
  boxSouth: number | null;
  boxEast: number | null;
  boxWest: number | null;
  sortBy: CatalogueSortOption;
  /** Kept in the URL as `view=grid`; `list` is the default and is omitted. */
  view: CatalogueView;
  page: number;
}

// ─── Download links ───────────────────────────────────────────────────────────

/**
 * `GET /repository/datasets/{id}/links` — plain public HTTPS strings the
 * backend builds from `S3_PUBLIC_BASE_URL` and the bucket (no S3 call); see
 * `app/models/repository.py`'s `SnapshotLinks`. Hand-written: not part of
 * the snapshot spec.
 */
/** One model input a snapshot links; the name, slug and category are null when the catalogue does not hold it. */
export interface LinkedModelInput {
  id: string;
  /** `model-inputs/<id>/` */
  treeUrl: string;
  name: string | null;
  slug: string | null;
  category: string | null;
}

export interface SnapshotLinks {
  id: string;
  /** `snapshots/<id>/` — the whole tree, many files. */
  treeUrl: string;
  metadataUrl: string;
  sha256sumsUrl: string;
  /** `openghm snapshot fetch <id>` */
  fetchCommand: string;
  /** `uses.container.https` */
  containerUrl: string;
  /** `uses.modelInputs`, in the snapshot's order. */
  modelInputs: LinkedModelInput[];
  /** The container's bytes; null when the bucket did not say. */
  containerSize: number | null;
  /** What `wbm_output/` holds, folder by folder; empty when it could not be listed. */
  output: OutputFolder[];
}

/** One folder of a snapshot's output, `wbm_output/<run>/<name>/`, and the files under it. */
export interface OutputFolder {
  run: string;
  name: string;
  /** Relative to the snapshot's root; ends with `/`. */
  path: string;
  files: number;
  bytes: number;
}

/** `GET /repository/model-inputs/{id}/links` — `ModelInputLinks` in the backend. */
export interface ModelInputLinks {
  id: string;
  treeUrl: string;
  metadataUrl: string;
  sha256sumsUrl: string;
  /** `openghm model-input fetch <id>` */
  fetchCommand: string;
}

// ─── Browsing a published tree ────────────────────────────────────────────────

/** Which published tree a listing or a preview reads: `snapshots/<id>/` or `model-inputs/<id>/`. */
export type TreeKind = "snapshot" | "model_input";

export interface TreeFolder {
  name: string;
  /** Relative to the tree's root, ending with `/`. */
  path: string;
}

export interface TreeFile {
  name: string;
  /** Relative to the tree's root. */
  path: string;
  size: number;
  lastModified: string;
  /** The object's public HTTPS URL; the browser follows it directly. */
  url: string;
  /** False for a known binary extension: the backend does not read it for a preview. */
  previewable: boolean;
}

/**
 * `GET /repository/{datasets|model-inputs}/{id}/files` — one folder, one S3
 * page of it (`TreeListing` in the backend's `app/models/repository.py`).
 * Hand-written: not part of the snapshot spec.
 */
export interface TreeListing {
  id: string;
  path: string;
  folders: TreeFolder[];
  files: TreeFile[];
  /** The token for the folder's next page; null on the last. */
  nextCursor: string | null;
}

/**
 * `GET .../files/folder` — what a folder holds at any depth and whether a ZIP
 * of it is allowed (`FolderSummary` in the backend). `complete` is false when
 * the listing was cut off: the counts are what it had reached and `fits` is false.
 */
export interface FolderSummary {
  /** `""` for the tree's root, else ending with `/`. */
  path: string;
  /** The folder's public HTTPS URL, for its S3 command. */
  url: string;
  files: number;
  bytes: number;
  /** The most a ZIP may hold before compression. */
  limit_bytes: number;
  fits: boolean;
  complete: boolean;
}

/**
 * What the file browser's pieces (the table, the selection and its bar) read: a
 * published tree, or a run's output on Anvil scratch (ADR 0040), whose routes are
 * `/api/jobs/<id>/files/...` and whose rows have no public URL.
 */
export type FileSource = TreeKind | "run";

/**
 * A listed file. A published tree's also has its public URL and whether it can be
 * previewed (`TreeFile`); a run's has neither, since only the ZIP route reads it.
 */
export type ListedFile = Pick<TreeFile, "name" | "path" | "size" | "lastModified"> &
  Partial<Pick<TreeFile, "url" | "previewable">>;

/** What a folder holds, as a selection reads it: `FolderSummary`, whose `url` a run's folder has not. */
export type FolderTotal = Omit<FolderSummary, "url"> & { url?: string };

/** `GET /jobs/{id}/files` — one page of one folder of a run's output (`RunListing` in the backend). */
export interface RunListing {
  id: string;
  path: string;
  folders: TreeFolder[];
  files: ListedFile[];
  /** The offset of the folder's next page; null on the last. */
  nextCursor: string | null;
}

/** `GET .../files/preview` — a file's first bytes (`TreePreview` in the backend). */
export interface TreePreview {
  path: string;
  /** The object's whole size, not the preview's. */
  size: number;
  kind: "text" | "binary";
  text: string | null;
  truncated: boolean;
}

/**
 * Why a listing or a preview did not come: the backend's `detail.code`, or
 * `not_found` for an id the catalogue does not hold (a plain 404).
 */
export type TreeErrorCode =
  | "invalid_path"
  | "path_not_found"
  | "listing_unavailable"
  | "preview_unavailable"
  | "not_found";

/** A server action's answer: the data, or the code the UI shows a state for. */
export type TreeResult<T> = { ok: true; data: T } | { ok: false; code: TreeErrorCode };
