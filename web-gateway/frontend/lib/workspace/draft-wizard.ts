/**
 * The draft wizard's own vocabulary: its steps, what they are called, the URL
 * that names one, and which step owns which field. No React here, so both the
 * server page and the pure save logic (`draft-state.ts`) can use it.
 *
 * Step 1, "Start from", is `/workspace/new` and is over once a draft exists, so
 * only the three steps of a draft are addressable: "Region & data" (where, when
 * and which climate forcing), "Model & output" and "Review & submit". There
 * used to be a "Model & input" step, then "Run settings" held everything; `?step=model`
 * still opens and is read as Region & data (what it showed was the data), and
 * `?step=run` is Model & output.
 */
import type { Recommended } from "@/lib/jobs/compute";
import type { Dataset } from "@/lib/repository/types";

export const DRAFT_STEPS = ["data", "run", "review"] as const;
export type DraftStep = (typeof DRAFT_STEPS)[number];

/** The first step of a draft: a new snapshot draft opens here. */
export const FIRST_STEP: DraftStep = DRAFT_STEPS[0];

/** The step a stored draft opens at when `?step=` is missing or not one of
 *  ours. (A new snapshot draft passes `FIRST_STEP` instead.) */
const DEFAULT_STEP: DraftStep = "review";

export const START_STEP_LABEL = "Start from";

export const STEP_LABELS: Record<DraftStep, string> = {
  data: "Region & data",
  run: "Model & output",
  review: "Review & submit",
};

/** The retired step's name: a link or a bookmark that still says it opens Region & data,
 *  where what it showed now lives. */
const RETIRED_STEP = "model";

/** `?step=` as Next hands it over (a repeated key is an array). Anything that
 *  is not a step is the default, so a stale or hand-typed link still opens. */
export function parseStep(
  raw: string | string[] | null | undefined,
  fallback: DraftStep = DEFAULT_STEP
): DraftStep {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === RETIRED_STEP) return "data";
  return DRAFT_STEPS.find((step) => step === value) ?? fallback;
}

/** True when `raw` names the retired step, so the address bar can be rewritten
 *  to the step that replaced it. */
export function isRetiredStep(raw: string | string[] | null | undefined): boolean {
  return (Array.isArray(raw) ? raw[0] : raw) === RETIRED_STEP;
}

/** `retired` is the old "model" step, accepted so that a caller that still
 *  names it gets the address of Region & data. */
export function stepHref(id: string, step: DraftStep | typeof RETIRED_STEP): string {
  const target: DraftStep = step === RETIRED_STEP ? "data" : step;
  return `/workspace/${encodeURIComponent(id)}?step=${target}`;
}

/** The address of a step of a snapshot draft that is not saved yet:
 *  `/workspace/new/<snapshot id>?step=...`. The same steps as a stored
 *  draft's, under the snapshot's id because there is no job id. */
export function newStepHref(datasetId: string, step: DraftStep): string {
  return `/workspace/new/${encodeURIComponent(datasetId)}?step=${step}`;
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

/** Where a field is edited: what a problem with it links to. */
export const FIELD_STEP: Record<DraftField, DraftStep> = {
  modelInput: "data",
  start: "data",
  end: "data",
  variables: "run",
  spatial: "run",
  custom: "run",
  postProcessing: "run",
  cores: "run",
  name: "data",
  description: "data",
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
