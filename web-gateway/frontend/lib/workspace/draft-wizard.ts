/**
 * The draft wizard's own vocabulary: its steps, what they are called, the URL
 * that names one, and which step owns which field. No React here, so both the
 * server page and the pure save logic (`draft-state.ts`) can use it.
 *
 * A new snapshot draft also has the Reproduce screen (`REPRODUCE_STEP`), which it opens at.
 *
 * Step 1, "Start from", is `/workspace/new` and is over once a draft exists, so only the steps of a
 * draft are addressable. They are the top-level groups of the parameter tree
 * (`web-gateway/backend/app/wbm_init/param_tree.yaml`, ADR 0052), in the tree's order: the physical
 * processes of a run, then Review. A backend test holds this list and the tree's groups together.
 * Earlier versions had other steps (Period & spin-up, Data, Model, Output, and before them Run):
 * `?step=` of those still opens the step that now holds what they held (`LEGACY_STEP_TARGET`).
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

/** The step before and the step after `step`; null at either end. */
export function neighbours(step: DraftStep): { back: DraftStep | null; next: DraftStep | null } {
  const i = DRAFT_STEPS.indexOf(step);
  return { back: i > 0 ? DRAFT_STEPS[i - 1] : null, next: i >= 0 && i < DRAFT_STEPS.length - 1 ? DRAFT_STEPS[i + 1] : null };
}

/** The first step of a draft: a new draft opens here (a code basis too: the river network is chosen first). */
export const FIRST_STEP: DraftStep = DRAFT_STEPS[0];

/** The step a stored draft opens at when `?step=` is missing or not one of
 *  ours. (A new snapshot draft passes `FIRST_STEP` instead.) */
const DEFAULT_STEP: DraftStep = "review";

/** The screen a new snapshot draft opens at (`?step=reproduce`): not one of the editing
 *  steps but a single-screen mode of the unsaved wizard that runs the snapshot as it is. It has no
 *  place in the numbered strip, and a stored draft does not have it (`parseStep` reads it as the
 *  default, Review). */
export const REPRODUCE_STEP = "reproduce";
export type WizardStep = DraftStep | typeof REPRODUCE_STEP;

export const START_STEP_LABEL = "Start from";
export const REPRODUCE_LABEL = "Reproduce";

/** What a screen of the wizard is called. */
export const stepLabel = (step: WizardStep): string => (step === REPRODUCE_STEP ? REPRODUCE_LABEL : STEP_LABELS[step]);

/** The longest name a new snapshot draft is given for itself. */
export const REPRODUCE_NAME_MAX = 100;

/** The name a Reproduce screen starts with: "Reproduce <snapshot title>", cut to `REPRODUCE_NAME_MAX`
 *  at a word end when it is longer and ended with an ellipsis. */
export function reproduceName(title: string): string {
  const full = `Reproduce ${title.trim()}`.trim();
  if (full.length <= REPRODUCE_NAME_MAX) return full;
  const cut = full.slice(0, REPRODUCE_NAME_MAX - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > "Reproduce ".length ? cut.slice(0, space) : cut).trimEnd()}…`;
}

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

/** The names the strip over the steps uses: short, so that eight fit on one line. The page title of a step is its
 *  long name (`STEP_LABELS`). */
export const STEP_SHORT_LABELS: Record<DraftStep, string> = {
  region_period: "Region",
  climate: "Climate",
  land: "Land",
  rivers_groundwater: "Rivers",
  water_use: "Water use",
  outputs: "Outputs",
  review: "Review",
};

/** The retired steps' names and the step that took over what each held: a link or a bookmark that
 *  still says `period`, `data`, `model`, `output` or the older `run` opens that step, and the address
 *  bar is rewritten. `review` is both an old and a current name. */
const LEGACY_STEP_TARGET: Readonly<Record<string, DraftStep>> = {
  period: "region_period",
  data: "region_period",
  model: "land",
  output: "outputs",
  run: "land",
};

const firstOf = (raw: string | string[] | null | undefined): string | null | undefined => (Array.isArray(raw) ? raw[0] : raw);

/** A step named by `?step=`: ours, or a retired name read as the step that took over. */
function stepOf(value: string | null | undefined): DraftStep | null {
  if (value == null) return null;
  return DRAFT_STEPS.find((step) => step === value) ?? LEGACY_STEP_TARGET[value] ?? null;
}

/** `?step=` as Next hands it over (a repeated key is an array). Anything that
 *  is not a step is the default, so a stale or hand-typed link still opens. */
export function parseStep(
  raw: string | string[] | null | undefined,
  fallback: DraftStep = DEFAULT_STEP
): DraftStep {
  return stepOf(firstOf(raw)) ?? fallback;
}

/** `?step=` of a new snapshot draft: the steps, or Reproduce, which is also what an address
 *  without a (known) step opens. */
export function parseNewStep(
  raw: string | string[] | null | undefined,
  fallback: WizardStep = REPRODUCE_STEP
): WizardStep {
  const value = firstOf(raw);
  if (value === REPRODUCE_STEP) return REPRODUCE_STEP;
  return stepOf(value) ?? fallback;
}

/** True when `raw` names a retired step, so the address bar can be rewritten to the step that
 *  replaced it. */
export function isLegacyStep(raw: string | string[] | null | undefined): boolean {
  const value = firstOf(raw);
  return value != null && value in LEGACY_STEP_TARGET && !DRAFT_STEPS.some((step) => step === value);
}

export function stepHref(id: string, step: DraftStep): string {
  return `/workspace/${encodeURIComponent(id)}?step=${step}`;
}

/** The address of a step of a snapshot draft that is not saved yet:
 *  `/workspace/new/<snapshot id>?step=...`. The same steps as a stored
 *  draft's, under the snapshot's id because there is no job id. */
export function newStepHref(datasetId: string, step: WizardStep): string {
  return `/workspace/new/${encodeURIComponent(datasetId)}?step=${step}`;
}

/** The address of a step of a new snapshot draft that starts from a WBM code version and is not
 *  saved yet: `/workspace/new/code/<name>/<version>?step=...`. A code basis has no Reproduce. */
export function newCodeStepHref(name: string, version: string, step: DraftStep): string {
  return `${newCodeWizardPath(name, version)}?step=${step}`;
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
export const FIELD_STEP: Record<DraftField, DraftStep> = {
  modelInput: "review",
  start: "region_period",
  end: "region_period",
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
