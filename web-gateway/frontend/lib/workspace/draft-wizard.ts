/**
 * The draft page's own vocabulary: its steps, what they are called, the URL that names one, which
 * section of the page shows which step, and which step owns which field. No React here, so both the
 * server page and the pure save logic (`draft-state.ts`) can use it.
 *
 * A draft is one settings page (ADR 0053), not a walk through steps: the steps are the page's
 * anchors. They are the top-level groups of the parameter tree
 * (`web-gateway/backend/app/wbm_init/param_tree.yaml`, ADR 0052), in the tree's order: the physical
 * processes of a run, then Review, which is the Compute section and the Run panel. A backend test
 * holds this list and the tree's groups together. `/workspace/new` (the choice of a starting point)
 * is over once a draft exists. Earlier versions had other steps (Period & spin-up, Data, Model,
 * Output, Run, and the Reproduce screen): `?step=` of those still opens the page, at the section that
 * now holds what they held (`LEGACY_STEP_TARGET`), or at the top.
 */
import type { Recommended } from "@/lib/jobs/compute";
import type { JobBasis } from "@/lib/jobs/types";
import type { Dataset } from "@/lib/repository/types";

export const DRAFT_STEPS = [
  "region_period",
  "climate",
  "land",
  "rivers_groundwater",
  "water_use",
  "outputs",
  "review",
] as const;
export type DraftStep = (typeof DRAFT_STEPS)[number];

/** The steps that are a group of the parameter tree: every step but Review, whose tree group holds only the
 *  run's description (Review draws the rest itself). */
export type TreeStep = Exclude<DraftStep, "review">;
export const TREE_STEPS: readonly TreeStep[] = DRAFT_STEPS.filter((s): s is TreeStep => s !== "review");

/** The first step of a draft: a new draft opens here (a code basis too: the river network is chosen first). */
export const FIRST_STEP: DraftStep = DRAFT_STEPS[0];

/** The names of the tree's groups (`label` in param_tree.yaml), which name the steps. */
export const STEP_LABELS: Record<DraftStep, string> = {
  region_period: "Region and period",
  climate: "Climate",
  land: "Land surface and soil",
  rivers_groundwater: "Rivers, lakes and groundwater",
  water_use: "Water use",
  outputs: "Outputs",
  review: "Review",
};

/** The anchor of the Model parameters section: a section of the page that is no group of the tree (ADR 0055), so it has
 *  no step of its own. `?step=parameters` scrolls to it. */
export const PARAMETERS_ANCHOR = "parameters";

/** The anchor of the Processes section: the first step of the process groups, which the section answers for. */
export const PROCESSES_ANCHOR = "rivers_groundwater";

/** The anchor of the When section (Run period, Spin-up): the second half of the tree's `region_period` group, drawn after
 *  Climate because the run must lie inside the period the climate data covers. It has no step of its own either;
 *  `?step=region_period` stays the anchor of Where. */
export const WHEN_ANCHOR = "when";

/** What `?step=` can name: a step of the tree, or the Model parameters or When section. */
export type Anchor = DraftStep | typeof PARAMETERS_ANCHOR | typeof WHEN_ANCHOR;

/** Whether the anchor is a section that has no step of the tree under its name. */
export const isSectionAnchor = (anchor: Anchor): anchor is typeof PARAMETERS_ANCHOR | typeof WHEN_ANCHOR =>
  anchor === PARAMETERS_ANCHOR || anchor === WHEN_ANCHOR;

/** The sections of the settings page, in order (ADR 0053, 0055): what each holds of the steps above, and what the
 *  section and its link in the page's navigation are called. Processes holds every process (module) of the tree, wherever
 *  the tree puts it, and answers for the two process groups' own steps (`?step=rivers_groundwater` opens it); Model
 *  parameters is the calibration coefficients and the parameters of the groups that have no section of their own, and
 *  has no step. Review is the Compute section, with the Run panel beside it. `anchor` is what the section's link
 *  names in `?step=`. */
export const SETTINGS_SECTIONS = [
  { id: "where", label: "Where", steps: ["region_period"], anchor: "region_period" },
  { id: "climate", label: "Climate", steps: ["climate"], anchor: "climate" },
  { id: "when", label: "When", steps: [], anchor: WHEN_ANCHOR },
  { id: "land", label: "Land surface and soil", steps: ["land"], anchor: "land" },
  { id: "processes", label: "Processes", steps: ["rivers_groundwater", "water_use"], anchor: PROCESSES_ANCHOR },
  { id: "parameters", label: "Model parameters", steps: [], anchor: PARAMETERS_ANCHOR },
  { id: "outputs", label: "Outputs", steps: ["outputs"], anchor: "outputs" },
  { id: "compute", label: "Compute", steps: ["review"], anchor: "review" },
] as const satisfies readonly { id: string; label: string; steps: readonly DraftStep[]; anchor: Anchor }[];
export type SectionId = (typeof SETTINGS_SECTIONS)[number]["id"];

/** The section of the page that shows `step` (or the anchor of the Model parameters section). */
export function sectionOfStep(step: Anchor): SectionId {
  if (step === PARAMETERS_ANCHOR) return "parameters";
  if (step === WHEN_ANCHOR) return "when";
  return (SETTINGS_SECTIONS.find((section) => (section.steps as readonly DraftStep[]).includes(step)) ?? SETTINGS_SECTIONS[0]).id;
}

/** The id of a section's element on the page, which the navigation scrolls to. */
export const sectionElementId = (id: SectionId): string => `draft-section-${id}`;

/** The retired steps' names and the step that took over what each held: a link or a bookmark that
 *  still says `period`, `data`, `model`, `output` or the older `run` opens that step, and the address
 *  bar is rewritten. `review` is both an old and a current name. */
const LEGACY_STEP_TARGET: Readonly<Record<string, DraftStep>> = {
  period: "region_period",
  data: "region_period",
  model: "land",
  output: "outputs",
  run: "land",
  processes: "rivers_groundwater",
  compute: "review",
};

/** The screen a new snapshot draft used to open at (`?step=reproduce`); it opens the page at the top now. */
const RETIRED_SCREEN = "reproduce";

const firstOf = (raw: string | string[] | null | undefined): string | null | undefined => (Array.isArray(raw) ? raw[0] : raw);

/** A step named by `?step=`: ours, or a retired name read as the step that took over. */
function stepOf(value: string | null | undefined): Anchor | null {
  if (value == null) return null;
  if (value === PARAMETERS_ANCHOR) return PARAMETERS_ANCHOR;
  if (value === WHEN_ANCHOR) return WHEN_ANCHOR;
  return DRAFT_STEPS.find((step) => step === value) ?? LEGACY_STEP_TARGET[value] ?? null;
}

/** `?step=` as the page's anchor: the step whose section the page opens at, or null for the top.
 *  Anything that is not a step (the retired Reproduce screen included) is the top. */
export function parseAnchor(raw: string | string[] | null | undefined): Anchor | null {
  return stepOf(firstOf(raw));
}

/** True when `raw` names a retired step, so the address bar can be rewritten to the step that
 *  replaced it (or, for the retired Reproduce screen, to the page without a step). */
export function isLegacyStep(raw: string | string[] | null | undefined): boolean {
  const value = firstOf(raw);
  return value != null && (value === RETIRED_SCREEN || (value in LEGACY_STEP_TARGET && !DRAFT_STEPS.some((step) => step === value)));
}

/** The query that names a step: nothing for the top of the page. */
const stepQuery = (step: Anchor | null): string => (step === null ? "" : `?step=${step}`);

export function stepHref(id: string, step: Anchor | null): string {
  return `/workspace/${encodeURIComponent(id)}${stepQuery(step)}`;
}

/** The address of a step of a snapshot draft that is not saved yet:
 *  `/workspace/new/<snapshot id>?step=...`. The same steps as a stored
 *  draft's, under the snapshot's id because there is no job id. */
export function newStepHref(datasetId: string, step: Anchor | null): string {
  return `${newWizardPath(datasetId)}${stepQuery(step)}`;
}

/** The address of a step of a new snapshot draft that starts from a WBM code version and is not
 *  saved yet: `/workspace/new/code/<name>/<version>?step=...`. */
export function newCodeStepHref(name: string, version: string, step: Anchor | null): string {
  return `${newCodeWizardPath(name, version)}${stepQuery(step)}`;
}

export function newCodeWizardPath(name: string, version: string): string {
  return `/workspace/new/code/${encodeURIComponent(name)}/${encodeURIComponent(version)}`;
}

/** Where a new draft starts from what a job started from: its snapshot's first step, or its WBM
 *  version's. `label` is the link's text. */
export function newFromBasis(basis: JobBasis): { href: string; label: string } {
  return basis.kind === "code"
    ? { href: newCodeStepHref(basis.name, basis.version, FIRST_STEP), label: "New from this WBM version" }
    : { href: newStepHref(basis.id, FIRST_STEP), label: "New from this model snapshot" };
}

/** The path of that wizard without its query, for telling its own links from others. */
export function newWizardPath(datasetId: string): string {
  return `/workspace/new/${encodeURIComponent(datasetId)}`;
}

/** The snapshot's own `recommendedCompute`, shown as what an empty cores field
 *  means and behind the estimated run time. Null when the snapshot could not be
 *  loaded. */
export function recommendedComputeFor(snapshot: Dataset | null): Recommended | null {
  return snapshot ? snapshot.simulation.recommendedCompute : null;
}

/** Everything of a draft the wizard saves one field at a time. */
export const DRAFT_FIELDS = [
  "modelInput",
  "start",
  "end",
  "variables",
  "spatial",
  "custom",
  "postProcessing",
  "cores",
  "name",
  "description",
] as const;
export type DraftField = (typeof DRAFT_FIELDS)[number];

/** Where a field is edited: what a problem with it links to. A model parameter (`custom`) is
 *  in the step of the tree group that holds its key (`customStep` in `draft-checks.ts`), the first
 *  one here when the tree is not known. */
export const FIELD_STEP: Record<DraftField, Anchor> = {
  modelInput: "review",
  start: WHEN_ANCHOR,
  end: WHEN_ANCHOR,
  variables: "outputs",
  spatial: "region_period",
  custom: "land",
  postProcessing: "outputs",
  cores: "review",
  name: "review",
  description: "review",
};

export const FIELD_LABELS: Record<DraftField, string> = {
  modelInput: "Model input",
  start: "Start date",
  end: "End date",
  variables: "Output variables",
  spatial: "Spatial subset",
  custom: "Model parameters",
  postProcessing: "Post-processing",
  cores: "Cores",
  name: "Name",
  description: "Description",
};

/** The names of the settings a save left out, the model parameters with the ones that were refused in brackets. */
export function withheldNames(
  withheld: readonly DraftField[],
  customKeys: readonly string[] = [],
  labelOf: (key: string) => string | null = () => null
): string {
  return withheld
    .map((field) => {
      if (field !== "custom" || customKeys.length === 0) return FIELD_LABELS[field];
      const labels = [...new Set(customKeys.map((key) => labelOf(key) ?? key))];
      return `${FIELD_LABELS[field]} (${labels.join(", ")})`;
    })
    .join(", ");
}

/**
 * The toast for a save that left settings out: "These settings weren't saved: Cores, Model parameters (Withdrawal
 * factor outside aquifers, Stream search distance)." The model parameters are named by the label the tree gives
 * each key (the key itself where the tree is not known).
 */
export function describeWithheld(
  withheld: readonly DraftField[],
  customKeys: readonly string[] = [],
  labelOf: (key: string) => string | null = () => null
): string {
  return `These settings weren't saved: ${withheldNames(withheld, customKeys, labelOf)}.`;
}
