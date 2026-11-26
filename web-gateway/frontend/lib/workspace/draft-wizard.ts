/**
 * The draft wizard's own vocabulary: its steps, what they are called, the URL
 * that names one, and which step owns which field. No React here, so both the
 * server page and the pure save logic (`draft-state.ts`) can use it.
 *
 * A new snapshot draft also has the Reproduce screen (`REPRODUCE_STEP`), which it opens at.
 *
 * Step 1, "Start from", is `/workspace/new` and is over once a draft exists, so
 * only the five steps of a draft are addressable, in the order a hydrologist
 * decides them: "Period & spin-up", "Data" (region and datasets), "Model"
 * (modules, then the parameters), "Output" and "Review & submit". Earlier
 * versions had three steps; `?step=run` (Model & output then) still opens and is
 * read as Model.
 */
import type { Recommended } from "@/lib/jobs/compute";
import type { JobBasis } from "@/lib/jobs/types";
import type { Dataset } from "@/lib/repository/types";

export const DRAFT_STEPS = ["period", "data", "model", "output", "review"] as const;
export type DraftStep = (typeof DRAFT_STEPS)[number];

/** A draft that starts from a WBM code version asks for its inputs first, because the river network
 *  decides the grid the period and everything else is read on (ADR 0050 section 4): Data before Period. */
export const CODE_STEPS: readonly DraftStep[] = ["data", "period", "model", "output", "review"];

/** The steps of a draft in the order it is edited: a snapshot basis's (`DRAFT_STEPS`) or a code basis's. */
export const stepsOf = (code: boolean): readonly DraftStep[] => (code ? CODE_STEPS : DRAFT_STEPS);

/** The step before and the step after `step` in that order; null at either end. */
export function neighbours(code: boolean, step: DraftStep): { back: DraftStep | null; next: DraftStep | null } {
  const steps = stepsOf(code);
  const i = steps.indexOf(step);
  return { back: i > 0 ? steps[i - 1] : null, next: i >= 0 && i < steps.length - 1 ? steps[i + 1] : null };
}

/** The first step of a draft: a new snapshot draft opens here. */
export const FIRST_STEP: DraftStep = DRAFT_STEPS[0];

/** The first step of the draft's own order: Period for a snapshot basis, Data for a code basis. */
export const firstStepOf = (code: boolean): DraftStep => stepsOf(code)[0];

/** The step a stored draft opens at when `?step=` is missing or not one of
 *  ours. (A new snapshot draft passes `FIRST_STEP` instead.) */
const DEFAULT_STEP: DraftStep = "review";

/** The screen a new snapshot draft opens at (`?step=reproduce`): not one of the five editing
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

export const STEP_LABELS: Record<DraftStep, string> = {
  period: "Period & spin-up",
  data: "Data",
  model: "Model",
  output: "Output",
  review: "Review & submit",
};

/** The retired step's name and the step that took over what it held: a link or a bookmark
 *  that still says `run` opens Model, and the address bar is rewritten. */
const RETIRED_STEP = "run";
const RETIRED_STEP_TARGET: DraftStep = "model";

/** `?step=` as Next hands it over (a repeated key is an array). Anything that
 *  is not a step is the default, so a stale or hand-typed link still opens. */
export function parseStep(
  raw: string | string[] | null | undefined,
  fallback: DraftStep = DEFAULT_STEP
): DraftStep {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === RETIRED_STEP) return RETIRED_STEP_TARGET;
  return DRAFT_STEPS.find((step) => step === value) ?? fallback;
}

/** `?step=` of a new snapshot draft: the five steps, or Reproduce, which is also what an address
 *  without a (known) step opens. */
export function parseNewStep(
  raw: string | string[] | null | undefined,
  fallback: WizardStep = REPRODUCE_STEP
): WizardStep {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === REPRODUCE_STEP) return REPRODUCE_STEP;
  if (value === RETIRED_STEP) return RETIRED_STEP_TARGET;
  return DRAFT_STEPS.find((step) => step === value) ?? fallback;
}

/** True when `raw` names the retired step, so the address bar can be rewritten
 *  to the step that replaced it. */
export function isRetiredStep(raw: string | string[] | null | undefined): boolean {
  return (Array.isArray(raw) ? raw[0] : raw) === RETIRED_STEP;
}

/** `retired` is the old "run" step, accepted so that a caller that still
 *  names it gets the address of Model. */
export function stepHref(id: string, step: DraftStep | typeof RETIRED_STEP): string {
  const target: DraftStep = step === RETIRED_STEP ? RETIRED_STEP_TARGET : step;
  return `/workspace/${encodeURIComponent(id)}?step=${target}`;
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

/** Where a new draft starts from what a job started from: its snapshot's Period & spin-up, or its WBM
 *  version's Data. `label` is the link's text. */
export function newFromBasis(basis: JobBasis): { href: string; label: string } {
  return basis.kind === "code"
    ? { href: newCodeStepHref(basis.name, basis.version, firstStepOf(true)), label: "New from this WBM version" }
    : { href: newStepHref(basis.id, firstStepOf(false)), label: "New from this model snapshot" };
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
 *  on Model unless its key says otherwise (`customStep` in `draft-checks.ts`: a spin-up key is
 *  on Period, a dataset or file key on Data). */
export const FIELD_STEP: Record<DraftField, DraftStep> = {
  modelInput: "data",
  start: "period",
  end: "period",
  variables: "output",
  spatial: "model",
  custom: "model",
  postProcessing: "output",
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
