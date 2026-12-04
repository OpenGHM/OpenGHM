/**
 * The tracking outputs of the Outputs section: WBM has no switch for its tracking processes (water age, runoff and
 * primary-source tracking, irrigation re-use, water temperature); it turns one on from the output names asked for
 * (`derived_modules`). So they are chosen as outputs, one small group per process, and the process shows in Processes
 * as On from an output.
 *
 * A group lists the names the tree suggests for its process (`suggested_outputs`), except those the snapshot's own list
 * already holds (they stay in the main list). A process the tree suggests no name for (green and blue water, endorheic
 * lake components) is not offered. Where the draft cannot run a process, its outputs are listed, disabled, with the
 * reason; one already chosen can still be unticked. Where WBM would cancel it, the group carries a warning and the
 * outputs stay choosable.
 *
 * Pure: no React, no network.
 */

import {
  allFields,
  allModules,
  effectiveValue,
  moduleIsOn,
  type CustomParams,
  type DerivedRequirement,
  type ModelParameters,
} from "@/lib/workspace/model-parameters";
import { sentenceCase } from "@/lib/workspace/process-list";

export interface TrackingOption {
  name: string;
  /** Why it cannot be chosen in this draft; null when it can. */
  disabled: string | null;
}

export interface TrackingGroup {
  key: string;
  name: string;
  /** What choosing any of its outputs makes WBM do. */
  note: string;
  /** Set when WBM would cancel the process in this draft: the group says so. */
  warning: string | null;
  options: TrackingOption[];
}

const join = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/** Whether the draft meets one condition: a module is on, or a field (a block: one of its fields) has a value. */
export function requirementMet(
  req: DerivedRequirement,
  tree: ModelParameters,
  custom: CustomParams | null,
  opened?: ReadonlySet<string>
): boolean {
  const path = req.path;
  if (path === null) return false;
  const mod = allModules(tree.groups).find((m) => m.path === path);
  if (mod) return moduleIsOn(mod, custom, opened);
  if (req.kind === "module") return false;
  return allFields(tree.groups).some(
    (f) => (f.path === path || f.path.startsWith(`${path}.`)) && (effectiveValue(f, custom) ?? "").trim() !== ""
  );
}

const unmet = (
  reqs: readonly DerivedRequirement[] | undefined,
  tree: ModelParameters,
  custom: CustomParams | null,
  opened?: ReadonlySet<string>
): DerivedRequirement[] => (reqs ?? []).filter((r) => !requirementMet(r, tree, custom, opened));

const labels = (reqs: readonly DerivedRequirement[]): string =>
  join(reqs.map((r) => (r.kind === "module" ? `${sentenceCase(r.label)} on` : sentenceCase(r.label))));

/** The groups of tracking outputs to offer for the draft. `listed` are the names the snapshot's own list holds. */
export function trackingGroups(
  tree: ModelParameters | null,
  custom: CustomParams | null,
  listed: readonly string[],
  opened?: ReadonlySet<string>,
  /** The draft's variables: one chosen stays choosable to untick, whatever the draft lacks. */
  chosen: readonly string[] = []
): TrackingGroup[] {
  if (!tree) return [];
  const have = new Set(listed);
  const on = new Set(chosen);
  return (tree.derived_modules ?? []).flatMap((d): TrackingGroup[] => {
    const names = (d.suggested_outputs ?? []).filter((n) => !have.has(n));
    if (names.length === 0) return [];
    const missing = unmet(d.requires, tree, custom, opened);
    const warned = unmet(d.warn_unless, tree, custom, opened);
    const options = names.map((name): TrackingOption => {
      if (missing.length > 0) return { name, disabled: `Needs ${labels(missing)}` };
      const extra = Object.entries(d.requires_for_output ?? {})
        .filter(([suffix]) => name.endsWith(suffix))
        .flatMap(([, reqs]) => unmet(reqs, tree, custom, opened));
      return { name, disabled: extra.length > 0 ? `Needs ${labels(extra)}` : null };
    });
    // an option that is off and cannot be chosen is still listed, with its reason; a chosen one can be unticked
    return [
      {
        key: d.key,
        name: d.name,
        note: `Choosing any of these turns on ${sentenceCase(d.name)} in WBM: the run takes longer and needs more memory.`,
        warning:
          warned.length > 0
            ? `Without ${labels(warned)}, WBM cancels this and drops these outputs with no error.`
            : null,
        options: options.map((o) => (on.has(o.name) ? { ...o, disabled: null } : o)),
      },
    ];
  });
}
