/**
 * Where each key of the parameter tree is drawn on the settings page (ADR 0055): the tree's groups are unchanged
 * (ADR 0052), but the page groups its keys by role. Every key has exactly one place:
 *
 * - a **process**: a module of the tree and what is below it, wherever the tree puts it (open-water evaporation in
 *   Climate, glaciers in Land, irrigation in Water use, source water tracking in Outputs). It is a row of Processes
 *   while it is on, and its settings are in that row's drawer;
 * - a **coefficient**: a parameter the tree gives a calibration range (`calibration`), in or out of a module. It is a
 *   row of Model parameters, and only counts as applying when what it needs is on;
 * - the **routing method**: `Routing.method`, the one enum that decides how water moves down the river network. It is a
 *   row at the top of Processes (above the list of what is on); the other routing keys stay parameters;
 * - a **parameter**: every other key of the two process groups (Rivers, lakes and groundwater; Water use), which have no
 *   section of their own. They are in the All parameters drawer of Model parameters;
 * - a **section** key: every other key, drawn by the section of its own group as a row or under "More settings in this
 *   section" (Where and when, Climate, Land surface and soil, Outputs).
 *
 * Pure: no React, no network.
 */

import {
  allModules,
  pathsBelow,
  type ModelParameters,
  type ParamField,
  type ParamGroup,
  type ParamModule,
  type ParamNode,
} from "@/lib/workspace/model-parameters";

/** The groups of the tree that have no section on the settings page: what they hold is in Processes (the modules),
 *  Model parameters (the coefficients) and the All parameters drawer (the rest). */
export const PARAMETER_GROUPS: readonly string[] = ["rivers_groundwater", "water_use"];

/** The init key of the river routing method: a row of its own at the top of Processes. */
export const ROUTING_METHOD_PATH = "Routing.method";

export type Place =
  | { kind: "section"; step: string }
  | { kind: "routing" }
  | { kind: "process"; module: string }
  | { kind: "coefficient" }
  | { kind: "parameter"; step: string };

/** A parameter the tree gives a calibration range. */
export const isCoefficient = (field: ParamField): boolean => field.calibration != null;

/** One field with where it stands in the tree, for the lists that are made from it. */
export interface Placed {
  field: ParamField;
  /** The top-level group of the tree. */
  step: string;
  /** The group or module key the field is directly in: what the tree's expressions about it are read in. */
  parent: string;
  /** The fields and groups beside it, for reading its `show_if`. */
  siblings: readonly ParamNode[];
  /** The first group below the step it is under (the label of its part of the model); null when it is straight in the step. */
  group: ParamGroup | null;
  /** The module it belongs to (innermost), when it is below one. */
  owner: ParamModule | null;
  place: Place;
}

/** Every field of the tree with its place, in the tree's order. */
export function placedFields(tree: ModelParameters): Placed[] {
  const found: Placed[] = [];
  const walk = (
    nodes: readonly ParamNode[],
    step: string,
    parent: string,
    group: ParamGroup | null,
    owner: ParamModule | null
  ) => {
    for (const node of nodes) {
      if (node.kind === "field") {
        const place: Place = isCoefficient(node)
          ? { kind: "coefficient" }
          : node.path === ROUTING_METHOD_PATH && !owner
            ? { kind: "routing" }
            : owner
              ? { kind: "process", module: owner.path }
              : PARAMETER_GROUPS.includes(step)
                ? { kind: "parameter", step }
                : { kind: "section", step };
        found.push({
          field: node,
          step,
          parent,
          siblings: nodes,
          group,
          owner,
          place,
        });
      } else if (node.kind === "module") {
        walk(node.children, step, node.key, group, node);
      } else {
        walk(node.children, step, node.key, group ?? node, owner);
      }
    }
  };
  for (const top of tree.groups) {
    if (top.kind === "group") walk(top.children, top.key, top.key, null, null);
  }
  return found;
}

/** The place of every key of the tree, by init key path: its fields and its modules. */
export function placeByPath(tree: ModelParameters): Map<string, Place> {
  const found = new Map<string, Place>();
  for (const { field, place } of placedFields(tree)) found.set(field.path, place);
  for (const mod of allModules(tree.groups)) found.set(mod.path, { kind: "process", module: mod.path });
  return found;
}

/** The keys a section of that group must not draw because another part of the page does: the modules and what is below
 *  them, and the coefficients, for the groups that have a section; every key but the group's own section keys. */
export function keysElsewhere(tree: ModelParameters): Set<string> {
  const elsewhere = new Set<string>();
  for (const [path, place] of placeByPath(tree)) if (place.kind !== "section") elsewhere.add(path);
  return elsewhere;
}

/** Every path below a module, itself included, for what a process owns. */
export const processPaths = (mod: ParamModule): string[] => pathsBelow(mod);

/** The nodes without the fields and modules whose init key path is in `hidden` (a group left with nothing is empty, and draws nothing). */
export function withoutPaths(nodes: readonly ParamNode[], hidden: ReadonlySet<string> | undefined): ParamNode[] {
  if (!hidden || hidden.size === 0) return [...nodes];
  return nodes.flatMap((node): ParamNode[] => {
    if (node.kind !== "group" && hidden.has(node.path)) return [];
    if (node.kind === "field") return [node];
    const children = withoutPaths(node.children, hidden);
    const same = children.length === node.children.length && children.every((child, k) => child === node.children[k]);
    return same ? [node] : [{ ...node, children }];
  });
}
