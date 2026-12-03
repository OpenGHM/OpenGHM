import { describe, expect, it } from "vitest";
import { coefficientItems, drawerParameters, rangeSources } from "@/lib/workspace/parameter-list";
import { fakeModelParameters, fakeParamField } from "@/lib/workspace/fixtures";
import { allModules, type ModelParameters, type ParamField } from "@/lib/workspace/model-parameters";

/** The tree of the fixtures with a coefficient inside Glaciers (a process) and one that needs a routing method. */
function tree(): ModelParameters {
  const base = fakeModelParameters();
  const glaciers = allModules(base.groups)[0];
  glaciers.children.push(
    fakeParamField("Glaciers.melt_factor", { key: "melt_factor", label: "Melt factor", type: "number", editable: true, calibration: [1, 5], calibration_source: "A source" })
  );
  const land = base.groups.find((g) => g.key === "land");
  if (land?.kind !== "group") throw new Error("land");
  const gated: ParamField = fakeParamField("Routing.aas_b", {
    key: "aas_b", label: "At-a-site width exponent", type: "number", editable: true, calibration: [0, 0.25], show_if: "velocity_method == AASH",
  });
  const method: ParamField = fakeParamField("Routing.method", {
    key: "velocity_method", label: "Velocity method", type: "enum", editable: true, current: "Constant",
    options: [{ value: "Constant", label: "Constant" }, { value: "AASH", label: "AASH" }],
  });
  base.groups.push({
    kind: "group",
    key: "rivers_groundwater",
    label: "Rivers, lakes and groundwater",
    doc: null,
    tier: "basic",
    children: [method, gated],
  });
  return base;
}

describe("the coefficients of the tree", () => {
  it("lists the parameters that have a calibration range, in or out of a process, in the tree's order", () => {
    expect(coefficientItems(tree(), null, undefined).map((c) => c.placed.field.path)).toEqual([
      "wbmParam.alpha",
      "Glaciers.melt_factor",
      "Routing.aas_b",
    ]);
  });

  it("applies when what it needs is on, and says what it needs when it is not", () => {
    const off = coefficientItems(tree(), { Glaciers: "" }, undefined);
    expect(off.map((c) => [c.placed.field.path, c.applies])).toEqual([
      ["wbmParam.alpha", true],
      ["Glaciers.melt_factor", false],
      ["Routing.aas_b", false],
    ]);
    expect(off[1].why).toBe("Needs Runoff from Glaciated Areas");
    expect(off[2].why).toBe("Used when velocity method is AASH");
    const on = coefficientItems(tree(), { "Routing.method": "AASH" }, undefined);
    expect(on.map((c) => c.applies)).toEqual([true, true, true]);
  });

  it("keeps a coefficient that does not apply any more as long as the draft holds a value or a message for it", () => {
    const held = coefficientItems(tree(), { "Glaciers": "", "Glaciers.melt_factor": "2" }, undefined);
    expect(held[1].applies).toBe(true);
    const refused = coefficientItems(tree(), null, undefined, { "Routing.aas_b": "Enter a number." });
    expect(refused[2].applies).toBe(true);
  });

  it("applies once the process is opened, with nothing chosen yet", () => {
    const base = tree();
    const glaciers = allModules(base.groups)[0];
    glaciers.state = "off";
    expect(coefficientItems(base, null, undefined)[1].applies).toBe(false);
    expect(coefficientItems(base, null, new Set([glaciers.path]))[1].applies).toBe(true);
  });

  it("names the sources of the ranges once", () => {
    const items = coefficientItems(tree(), null, undefined);
    expect(rangeSources(items)).toEqual(["Grogan et al. 2022, Table 1", "A source"]);
  });
});

describe("the parameters of the drawer", () => {
  it("are those of the two process groups that are no process's, no coefficient and not the routing method", () => {
    // Routing.method is a row of Processes (placement.ts), so the drawer holds nothing else of this tree
    expect(drawerParameters(tree()).map((p) => p.field.path)).toEqual([]);
  });
});
