import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { STEP_ROWS } from "@/lib/workspace/setting-rows";
import { coefficientItems, drawerParameters } from "@/lib/workspace/parameter-list";
import { keysElsewhere, placeByPath, placedFields, withoutPaths } from "@/lib/workspace/placement";
import { processEntries } from "@/lib/workspace/process-list";
import { allFields, allModules, pathsBelow, type ModelParameters } from "@/lib/workspace/model-parameters";
import {
  fakeIrrigationTree,
  fakeModelParameters,
  fakeParamField,
  fakeOnModuleDatasetTree,
  fakeRunoffMaskTree,
  fakeStepTree,
  fakeSwitchOnTree,
} from "@/lib/workspace/fixtures";

const SECTION_STEPS = ["region_period", "climate", "land", "outputs", "review"];

/**
 * Every key of a tree has one place (ADR 0055): a process, a coefficient, a parameter of the two process groups, or a
 * key of the section of its own group. This holds each list the page draws from to that: nothing a tree holds is in two
 * lists, and nothing is in none.
 */
function checkPartition(tree: ModelParameters) {
  const places = placeByPath(tree);
  const everyKey = tree.groups.flatMap((g) => pathsBelow(g));
  // a key is named once in the tree
  expect(new Set(everyKey).size).toBe(everyKey.length);
  expect(places.size).toBe(everyKey.length);

  const processes = processEntries(tree, null, []).filter((e) => e.mod);
  const coefficients = coefficientItems(tree, null, undefined).map((c) => c.placed.field.path);
  const parameters = drawerParameters(tree).map((p) => p.field.path);

  // each process is one entry, and owns what is below it but its coefficients
  expect(processes.map((e) => e.mod!.path).sort()).toEqual(
    allModules(tree.groups)
      .map((m) => m.path)
      .sort()
  );
  for (const mod of allModules(tree.groups)) {
    for (const field of allFields(mod.children)) {
      const place = places.get(field.path);
      expect(place?.kind === "process" ? place.module : "coefficient").toBe(field.calibration != null ? "coefficient" : mod.path);
    }
  }
  // each coefficient and each drawer parameter is listed once, and the lists share nothing
  expect(new Set(coefficients).size).toBe(coefficients.length);
  expect(new Set(parameters).size).toBe(parameters.length);
  expect(coefficients.filter((p) => parameters.includes(p))).toEqual([]);
  expect(coefficients.every((p) => places.get(p)?.kind === "coefficient")).toBe(true);
  expect(parameters.every((p) => places.get(p)?.kind === "parameter")).toBe(true);
  // the keys of a section are those of a group that has one, and a row names one of them
  for (const [path, place] of places) {
    if (place.kind === "section") expect(SECTION_STEPS).toContain(place.step);
    if (place.kind === "parameter") expect(["rivers_groundwater", "water_use"]).toContain(place.step);
    expect(path.length).toBeGreaterThan(0);
  }
  const elsewhere = keysElsewhere(tree);
  for (const [step, rows] of Object.entries(STEP_ROWS)) {
    for (const row of rows) {
      const path = row.kind === "dataset" || row.kind === "choice" ? row.path : null;
      if (path && places.has(path)) {
        expect(places.get(path)).toEqual({ kind: "section", step });
        expect(elsewhere.has(path)).toBe(false);
      }
    }
  }
  // the count: every key is in exactly one of the five
  const counts = {
    section: 0,
    routing: 0,
    process: 0,
    coefficient: 0,
    parameter: 0,
  };
  for (const place of places.values()) counts[place.kind] += 1;
  expect(counts.section + counts.routing + counts.process + counts.coefficient + counts.parameter).toBe(everyKey.length);
  return counts;
}

describe("where each key of the tree is drawn", () => {
  it.each([
    ["the step tree", fakeStepTree],
    ["the model parameters", fakeModelParameters],
    ["the switch-on tree", fakeSwitchOnTree],
    ["the irrigation tree", fakeIrrigationTree],
    ["the runoff mask tree", fakeRunoffMaskTree],
    ["the module-dataset tree", fakeOnModuleDatasetTree],
  ])("gives every key of %s exactly one place", (_name, make) => {
    checkPartition(make());
  });

  it("makes a coefficient of a calibration range, in or out of a process, and a process of every module", () => {
    const tree = fakeModelParameters();
    const places = placeByPath(tree);
    expect(places.get("wbmParam.alpha")).toEqual({ kind: "coefficient" });
    expect(places.get("Glaciers")).toEqual({
      kind: "process",
      module: "Glaciers",
    });
    expect(places.get("Glaciers.glMelt")).toEqual({
      kind: "process",
      module: "Glaciers",
    });
    expect(places.get("Spinup.Loops")).toEqual({
      kind: "section",
      step: "region_period",
    });
  });

  it("gives the routing method a place of its own and leaves the other routing keys among the parameters", () => {
    const tree = fakeModelParameters();
    tree.groups.push({
      kind: "group",
      key: "rivers_groundwater",
      label: "Rivers, lakes and groundwater",
      doc: null,
      tier: "basic",
      children: [
        {
          kind: "group",
          key: "routing",
          label: "River routing",
          doc: null,
          tier: "basic",
          children: [
            fakeParamField("Routing.method", { key: "method", type: "enum" }),
            fakeParamField("Routing.velocity_method", {
              key: "velocity_method",
            }),
          ],
        },
      ],
    });
    const places = placeByPath(tree);
    expect(places.get("Routing.method")).toEqual({ kind: "routing" });
    expect(places.get("Routing.velocity_method")).toEqual({
      kind: "parameter",
      step: "rivers_groundwater",
    });
    // the All parameters drawer lists the other key only
    expect(drawerParameters(tree).map((p) => p.field.path)).toEqual(["Routing.velocity_method"]);
    expect(checkPartition(tree).routing).toBe(1);
  });

  it("puts every other key of the two process groups among the parameters, and none of the groups that have a section", () => {
    const tree = fakeSwitchOnTree();
    const kinds = new Map(placedFields(tree).map((p) => [p.field.path, p.place.kind]));
    const land = tree.groups.find((g) => g.key === "land")!;
    const loose = allFields(land.kind === "group" ? land.children.filter((n) => n.kind !== "module") : []);
    for (const field of loose) expect(kinds.get(field.path)).toBe("section");
  });

  it("leaves out of a section what the page draws elsewhere, and a group that is left with nothing is empty", () => {
    const tree = fakeModelParameters();
    const land = tree.groups.find((g) => g.key === "land")!;
    const left = withoutPaths(land.kind === "group" ? land.children : [], keysElsewhere(tree));
    const paths = left.flatMap((n) => pathsBelow(n));
    expect(paths).not.toContain("wbmParam.alpha");
    expect(paths).not.toContain("Glaciers");
    expect(paths).not.toContain("Glaciers.glMelt");
    expect(paths).toContain("wbmParam.Infiltration");
    // the group that held the process only is left with nothing, and so draws nothing
    const glaciers = left.find((n) => n.kind === "group" && n.key === "glaciers");
    expect(glaciers?.kind === "group" ? glaciers.children : null).toEqual([]);
  });
});

/**
 * The same check against the trees the gateway really serves, which are too large to keep in the repository: point
 * `OPENGHM_TREE_DIR` at a directory with `tree-<version>.json` (the body of `GET /api/v1/repository/wbm-code/<version>/
 * model-parameters`) to run it.
 */
const dir = process.env.OPENGHM_TREE_DIR;
describe.skipIf(!dir)("the trees the gateway serves", () => {
  for (const version of ["22.1.1", "23.9.0", "26.10.0"]) {
    it(`gives every key of WBM ${version} exactly one place`, () => {
      const file = join(dir as string, `tree-${version}.json`);
      expect(existsSync(file)).toBe(true);
      const tree = JSON.parse(readFileSync(file, "utf8")) as ModelParameters;
      const counts = checkPartition(tree);
      // the calibration coefficients are the 12 the tree carries ranges for
      expect(counts.coefficient).toBe(12);
      expect(counts.process).toBeGreaterThan(0);
    });
  }
});
