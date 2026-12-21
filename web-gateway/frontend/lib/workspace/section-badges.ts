import type { CheckFinding } from "@/lib/jobs/types";
import { PERIOD_REQUIRED, PERIOD_OUTSIDE, REQUIRED_INPUT, START_NOT_ALIGNED } from "@/lib/workspace/code-basis";
import { customAnchor } from "@/lib/workspace/draft-checks";
import { SETTINGS_SECTIONS, sectionOfStep, type Anchor, type SectionId } from "@/lib/workspace/draft-wizard";
import { placeByPath } from "@/lib/workspace/placement";
import { processEntries } from "@/lib/workspace/process-list";
import { allModules, type CustomParams, type ModelParameters } from "@/lib/workspace/model-parameters";

/** What a section's link in the page's navigation says beside its name. `attention` is something to do. */
export interface SectionBadge {
  text: string;
  tone: "attention" | "info";
}

const PERIOD_RULES: readonly string[] = [PERIOD_REQUIRED, START_NOT_ALIGNED, PERIOD_OUTSIDE];

/** The processes that are on, as the Processes section lists them: the modules of the tree that are on, wherever it
 *  puts them, and the processes the draft's output variables turn on (source water tracking), for the "N on". */
function processesOn(tree: ModelParameters, custom: CustomParams | null | undefined, variables: readonly string[]): number {
  return processEntries(tree, custom ?? null, variables).filter((entry) => entry.state === "on").length;
}

/**
 * The small badges of the navigation (ADR 0053):
 * - "N left" on a section of a draft that starts from a WBM code version, for each input the checklist still
 *   says is missing there (`required_input`), and on When for a run period that is not settled;
 * - "N changed" on Where for the routing method, and on When for the run period the draft changes;
 * - "N on" on Processes, for the processes that are on, with "N changed" for the process settings the draft changes;
 * - "N changed" on Model parameters, for the coefficients and parameters the draft changes ("N set" from a WBM code version);
 * - "Fix" on a section that holds something wrong the client knows of, when it has no "N left";
 * - "N core(s)" on Compute, once the cores are known.
 * A section with nothing to say has no badge.
 */
export function sectionBadges({
  tree,
  custom,
  errors,
  isCode,
  cores,
  problemSteps = [],
  periodChanged = false,
  variables = [],
}: {
  tree: ModelParameters | null;
  custom: CustomParams | null | undefined;
  /** The errors among the draft's checks. */
  errors: readonly CheckFinding[];
  isCode: boolean;
  cores: number | null;
  /** The steps that hold something wrong the client knows of (what the strip's dots used to flag). */
  problemSteps?: readonly Anchor[];
  /** The run period differs from the snapshot's (`draftChanges(...).run`): it counts as one change of When. */
  periodChanged?: boolean;
  /** The draft's output variables: some turn processes on, which the Processes section lists and counts. */
  variables?: readonly string[];
}): Partial<Record<SectionId, SectionBadge>> {
  const badges: Partial<Record<SectionId, SectionBadge>> = {};
  if (isCode) {
    for (const section of SETTINGS_SECTIONS) {
      const left = errors.filter(
        (e) =>
          (e.rule === REQUIRED_INPUT && sectionOfStep(customAnchor(e.paths, tree)) === section.id) ||
          (section.id === "when" && PERIOD_RULES.includes(e.rule))
      ).length;
      if (left > 0) badges[section.id] = { text: `${left} left`, tone: "attention" };
    }
  }
  for (const section of SETTINGS_SECTIONS) {
    if (!badges[section.id] && problemSteps.some((step) => sectionOfStep(step) === section.id)) {
      badges[section.id] = { text: "Fix", tone: "attention" };
    }
  }
  if (tree && !badges.processes) {
    const on = processesOn(tree, custom, variables);
    const places = custom ? placeByPath(tree) : null;
    const switches = new Set(allModules(tree.groups).map((mod) => mod.path));
    // the settings of processes are changed in this section; from a WBM code version they are just set
    const changed =
      !isCode && custom && places
        ? Object.keys(custom).filter((path) => {
            const kind = places.get(path)?.kind;
            return kind === "process" && !switches.has(path);
          }).length
        : 0;
    if (on > 0 || changed > 0) {
      const parts = [on > 0 ? `${on} on` : "", changed > 0 ? `${changed} changed` : ""].filter(Boolean);
      badges.processes = { text: parts.join(" · "), tone: "info" };
    }
  }
  if (!isCode && !badges.where) {
    // the routing method is a row of Where
    const places = tree && custom ? placeByPath(tree) : null;
    const routing = places && custom ? Object.keys(custom).filter((path) => places.get(path)?.kind === "routing").length : 0;
    if (routing > 0) badges.where = { text: `${routing} changed`, tone: "info" };
  }
  if (!isCode && !badges.when && periodChanged) badges.when = { text: "1 changed", tone: "info" };
  if (tree && custom && !badges.parameters) {
    const places = placeByPath(tree);
    const n = Object.keys(custom).filter((path) => {
      const kind = places.get(path)?.kind;
      return kind === "coefficient" || kind === "parameter";
    }).length;
    // a draft from a WBM code version has no snapshot to change from: what it sets is just set
    if (n > 0) badges.parameters = { text: `${n} ${isCode ? "set" : "changed"}`, tone: "info" };
  }
  if (cores !== null && !badges.compute) badges.compute = { text: `${cores} ${cores === 1 ? "core" : "cores"}`, tone: "info" };
  return badges;
}
