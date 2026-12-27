import type { CheckFinding } from "@/lib/jobs/types";
import type { DraftField, SubmitProblem } from "@/lib/workspace/draft-state";
import { NETWORK_PATH } from "@/lib/workspace/dataset-choices";
import { AIR_MAX_PATH, AIR_MEAN_PATH, AIR_MIN_PATH, PRECIP_PATH, REQUIRED_INPUT, ROOTING_PATH, SOIL_PATH, requiredProblemText } from "@/lib/workspace/code-basis";
import { FIELD_STEP, PARAMETERS_ANCHOR, PROCESSES_ANCHOR, TREE_STEPS, WHEN_ANCHOR, type Anchor, type DraftStep } from "@/lib/workspace/draft-wizard";
import { placeByPath } from "@/lib/workspace/placement";
import { indexByPath, stepsByPath, type ModelParameters } from "@/lib/workspace/model-parameters";

/** The rule a refusal of the draft's model parameters has among the checks (the backend's `invalid_custom_params`). */
const INVALID_CUSTOM_PARAMS = "invalid_custom_params";

/** The init key paths of the two run period inputs. */
const RUN_START = "MT_Code_Name.Run_Start";
const RUN_END = "MT_Code_Name.Run_End";

/**
 * The field of the wizard that mends a failed rule, from the init key paths it concerns: the
 * run start or end, else the output variables, else a model parameter (a key the draft
 * changed, or a spin-up key). None when the rule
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

/** The step of the keys a wizard knows without the tree: the run period and the spin-up, the river network and
 *  the inputs a draft from a WBM code version must choose (ADR 0050). */
const KNOWN_STEP: Readonly<Record<string, DraftStep>> = {
  [NETWORK_PATH]: "region_period",
  [PRECIP_PATH]: "climate",
  [AIR_MEAN_PATH]: "climate",
  [AIR_MIN_PATH]: "climate",
  [AIR_MAX_PATH]: "climate",
  [SOIL_PATH]: "land",
  [ROOTING_PATH]: "land",
};

/**
 * The step that holds the control for a model parameter (`custom`) problem, from the init key
 * paths it is about: the top-level group of the tree that holds the key (ADR 0052), the first key the tree
 * places deciding. Without the tree (or for a key it lacks) a spin-up or run-period key, the river network
 * and the inputs a code basis must choose are known, and anything else is on `FIELD_STEP.custom`.
 */
export function customStep(paths: readonly string[], tree: ModelParameters | null = null): DraftStep {
  const steps = tree ? stepsByPath(tree.groups) : null;
  for (const path of paths) {
    const step = stepOfPath(path, steps);
    if (step) return step;
  }
  return "land";
}

/** The step of one key: the tree's group, else what is known without the tree; null when neither says. */
function stepOfPath(path: string, steps: ReadonlyMap<string, string> | null): DraftStep | null {
  const group = steps?.get(path);
  const step = TREE_STEPS.find((s) => s === group);
  if (step) return step;
  if (path.startsWith("Spinup.") || path.startsWith("MT_Code_Name.")) return "region_period";
  if (path in KNOWN_STEP) return KNOWN_STEP[path];
  return null;
}

/**
 * Where the control for a model parameter problem is on the settings page (ADR 0055): like `customStep`, but a key the page
 * groups by role is in the section of that role. A process (a module of the tree, and what is below it) is in Processes
 * (the anchor of its first step), a calibration coefficient and a parameter of the two process groups are in Model
 * parameters; any other key is in the section of its group.
 */
export function customAnchor(paths: readonly string[], tree: ModelParameters | null = null): Anchor {
  const places = tree ? placeByPath(tree) : null;
  const steps = tree ? stepsByPath(tree.groups) : null;
  for (const path of paths) {
    const place = places?.get(path);
    if (path.startsWith("Spinup.")) return WHEN_ANCHOR;
    if (place?.kind === "process" || place?.kind === "routing") return PROCESSES_ANCHOR;
    if (place?.kind === "coefficient" || place?.kind === "parameter") return PARAMETERS_ANCHOR;
    const step = stepOfPath(path, steps);
    if (step) return step;
  }
  return FIELD_STEP.custom;
}

/**
 * A dataset coverage finding as a person would say it. The backend names the dataset by its code and the init key that
 * reads it, and the file by its container path ("The dataset glacier_RDI40_6min_1981_m read by Glaciers.glMelt has no file
 * for 1981-01-01: /wbm/data/glaciers/glacier_RDI40_6min_1981_m.nc is not in the snapshot's model inputs. Its files run
 * up to 1980-12-31."): the field's own name stands for both ("Glacier runoff has no file for 1981-01-01. Its files run
 * up to 1980-12-31."), one sentence for each dataset. A message of another shape is returned as it is.
 */
export function readableCoverage(message: string, tree: ModelParameters | null): string {
  // The backend joins the findings of one rule into one message, a sentence for each dataset ("The dataset a read by
  // X has no data for D: it covers S. The dataset b read by Y has no data for D: it covers S."): each is said on its own.
  const sentences = message.split(/(?<=\.)\s+(?=The dataset \S+ read by )/);
  if (sentences.length > 1) return sentences.map((s) => readableCoverage(s, tree)).join(" ");
  const found = /^The dataset (\S+) read by (\S+?)(?: \([^)]*\))? has no (file|data) (for|at its Start_Date) (.+?)(?:: ([\s\S]*))?$/.exec(message);
  if (!found) return message;
  const [, code, key, what, how, when, rest] = found;
  const node = tree ? indexByPath(tree).get(key) : undefined;
  // a dataset field is named by what it holds ("Glacier runoff", the subcategory of its datasets), as its row is, not by its role ("Primary dataset")
  const label = node ? (node.kind === "module" ? node.name : (node.candidates?.find((c) => c.subcategory)?.subcategory ?? node.label)) : `The dataset ${code}`;
  if (how === "for") {
    // "<path> is not in the snapshot's model inputs. Its files run up to D." / "it covers SPAN."
    const tail = rest?.replace(/^\S+ is not in the snapshot's model inputs\.\s*/, "").trim() ?? "";
    return `${label} has no ${what} for ${when}.${tail ? ` ${tail.replace(/^it(?= covers|s files cover)/, "It")}` : ""}`;
  }
  // at its Start_Date: WBM opens the first file to read the grid
  return `${label} has no file at its start ${when}, and WBM opens it to read the grid.`;
}

/** The errors among the checks as problems the submit card lists: each with a Fix link
 *  to the field that mends it, or none when no field does. */
export function checkProblems(
  errors: readonly CheckFinding[],
  customParams: Record<string, string> | null,
  tree: ModelParameters | null = null
): SubmitProblem[] {
  return errors.map((error) => {
    // A required input a code-basis draft lacks (ADR 0050) is chosen in the step of its key, tree or not.
    if (error.rule === REQUIRED_INPUT) {
      const text = requiredProblemText(error.paths[0] ?? "", error.message, tree);
      return { step: customAnchor(error.paths, tree), label: text.label, message: text.message };
    }
    const said = readableCoverage(error.message, tree);
    const field = checkField(error.paths, customParams);
    if (field === "custom") {
      // The backend refuses a key with a bare message ("Must be between 0 and 1."): with two keys refused, the lines
      // must say which is which. A rule's own finding names what it is about in its text.
      const named = error.rule === INVALID_CUSTOM_PARAMS && error.paths.length === 1 ? error.paths[0] : null;
      const node = named !== null && tree ? indexByPath(tree).get(named) : undefined;
      const label = named === null ? undefined : node ? (node.kind === "module" ? node.name : node.label) : named;
      // A finding that is the draft's only because of a spin-up date (a dataset that does not cover the spin-up) is
      // mended in When, and is about the spin-up, not about the model parameters it would otherwise be filed under.
      if (named === null && bySpinup(error.paths, customParams)) {
        return { field, step: WHEN_ANCHOR, label: "Spin-up", message: said };
      }
      return { field, step: customAnchor(error.paths, tree), message: said, ...(label ? { label } : {}) };
    }
    if (field) return { field, step: FIELD_STEP[field], message: said };
    return { step: customAnchor(error.paths, tree), message: said };
  });
}

/** Whether a finding concerns the draft only through a spin-up key: it names one, and no other key the draft changed. */
function bySpinup(paths: readonly string[], customParams: Record<string, string> | null): boolean {
  const spinup = (p: string) => p.startsWith("Spinup.");
  return paths.some(spinup) && !paths.some((p) => !spinup(p) && customParams !== null && p in customParams);
}

/** `own` followed by the `checked` problems that say something `own` does not already say (the same field and the
 *  same words: the client and the backend both refuse an empty output list), so the Run panel lists a problem once. */
export function withoutRepeats(own: readonly SubmitProblem[], checked: readonly SubmitProblem[]): SubmitProblem[] {
  const key = (p: SubmitProblem) => `${p.field ?? ""}\u0000${p.label ?? ""}\u0000${p.message}`;
  const said = new Set(own.map(key));
  // An empty output list is one problem, however each side words it (plain, or with the monthly-only words).
  const emptyList = (p: SubmitProblem) => p.field === "variables" && EMPTY_LIST_WORDS.includes(p.message);
  const ownEmpty = own.some(emptyList);
  return [...own, ...checked.filter((p) => !said.has(key(p)) && !(ownEmpty && emptyList(p)))];
}

const EMPTY_LIST_WORDS = [
  "Choose at least one output variable.",
  "Keep at least one output variable daily: WBM needs one in its main list.",
];

/** What the checks say about the run period, one text for each date input: the messages of
 *  the findings that concern that date, joined. Null when nothing does. */
export function dateMessages(
  findings: readonly CheckFinding[],
  tree: ModelParameters | null = null
): { start: string | null; end: string | null } {
  const about = (path: string) => {
    const messages = findings.filter((f) => f.paths.includes(path)).map((f) => readableCoverage(f.message, tree));
    return messages.length > 0 ? messages.join(" ") : null;
  };
  return { start: about(RUN_START), end: about(RUN_END) };
}
