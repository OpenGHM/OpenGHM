import type { CheckFinding } from "@/lib/jobs/types";
import type { DraftField, SubmitProblem } from "@/lib/workspace/draft-state";
import { isMarked, NETWORK_PATH } from "@/lib/workspace/dataset-choices";
import { REQUIRED_INPUT } from "@/lib/workspace/code-basis";
import { MASK_PATH, MASK_TABLE_PATH } from "@/lib/workspace/data-view";
import { FIELD_STEP, type DraftStep } from "@/lib/workspace/draft-wizard";
import { indexByPath, isFileField, type ModelParameters } from "@/lib/workspace/model-parameters";

/** The init key paths of the two run period inputs. */
const RUN_START = "MT_Code_Name.Run_Start";
const RUN_END = "MT_Code_Name.Run_End";

/**
 * The field of the wizard that mends a failed rule, from the init key paths it concerns: the
 * run start or end, else the output variables, else a model parameter (a key the draft
 * changed, or a spin-up key, which the Period step holds). None when the rule
 * is about what the snapshot's own init says and no field of the draft changes it.
 */
export function checkField(
  paths: readonly string[],
  customParams: Record<string, string> | null
): DraftField | undefined {
  if (paths.includes(RUN_START)) return "start";
  if (paths.includes(RUN_END)) return "end";
  if (paths.includes("Output_vars")) return "variables";
  if (paths.some((p) => p.startsWith("Spinup.") || (customParams !== null && p in customParams))) return "custom";
  return undefined;
}

/**
 * The step that holds the control for a model parameter (`custom`) problem, from the init key
 * paths it is about: a spin-up key (`Spinup.`) is on Period, the aggregation polygons' pair on
 * Output, a dataset or file the Data step offers (the tree marks it, or it is a file field or the
 * river network) on Data, and anything else, or no key, on Model. The first key that is not a
 * plain parameter decides. Without the tree a dataset key cannot be told from a parameter.
 */
export function customStep(paths: readonly string[], tree: ModelParameters | null = null): DraftStep {
  const index = tree ? indexByPath(tree) : null;
  for (const path of paths) {
    if (path.startsWith("Spinup.")) return "period";
    if (path === MASK_PATH || path === MASK_TABLE_PATH) return "output";
    const node = index?.get(path);
    if (path === NETWORK_PATH || (node?.kind === "field" && (isMarked(node) || isFileField(node)))) return "data";
  }
  return FIELD_STEP.custom;
}

/** The errors among the checks as problems the submit card lists: each with a Fix link
 *  to the field that mends it, or none when no field does. */
export function checkProblems(
  errors: readonly CheckFinding[],
  customParams: Record<string, string> | null,
  tree: ModelParameters | null = null
): SubmitProblem[] {
  return errors.map((error) => {
    // A required input a code-basis draft lacks (ADR 0050) is chosen on Data, whether or not the tree has loaded.
    if (error.rule === REQUIRED_INPUT) return { step: "data", message: error.message };
    const field = checkField(error.paths, customParams);
    if (field === "custom") return { field, step: customStep(error.paths, tree), message: error.message };
    if (field) return { field, step: FIELD_STEP[field], message: error.message };
    return { step: customStep(error.paths, tree), message: error.message };
  });
}

/** What the checks say about the run period, one text for each date input: the messages of
 *  the findings that concern that date, joined. Null when nothing does. */
export function dateMessages(findings: readonly CheckFinding[]): { start: string | null; end: string | null } {
  const about = (path: string) => {
    const messages = findings.filter((f) => f.paths.includes(path)).map((f) => f.message);
    return messages.length > 0 ? messages.join(" ") : null;
  };
  return { start: about(RUN_START), end: about(RUN_END) };
}
