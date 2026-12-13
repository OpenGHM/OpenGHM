import { describe, expect, it } from "vitest";
import { baseVariable, groupVariables, matchesVariable, type VariableItem } from "@/lib/workspace/variable-groups";

const items = (...names: string[]): VariableItem[] => names.map((name) => ({ name, title: null }));

describe("baseVariable", () => {
  it("is the name up to its first underscore", () => {
    expect(baseVariable("runoff_ps")).toBe("runoff");
    expect(baseVariable("IrrFlow_mm_pg")).toBe("IrrFlow");
    expect(baseVariable("runoff")).toBe("runoff");
    expect(baseVariable("glMelt")).toBe("glMelt");
    expect(baseVariable("_odd")).toBe("_odd");
  });
});

describe("groupVariables", () => {
  it("groups the names that share a base, in order of first appearance, and the rest after them", () => {
    const groups = groupVariables(
      items("runoff", "runoff_ps", "glMelt", "discharge", "irrRunoff", "discharge_ps", "runoff_pst")
    );
    expect(groups.map((g) => [g.base, g.items.map((i) => i.name)])).toEqual([
      ["runoff", ["runoff", "runoff_ps", "runoff_pst"]],
      ["discharge", ["discharge", "discharge_ps"]],
      [null, ["glMelt", "irrRunoff"]],
    ]);
  });

  it("has no trailing group when everything is grouped", () => {
    expect(groupVariables(items("a_x", "a_y")).map((g) => g.base)).toEqual(["a"]);
  });

  it("is a single 'other' group when nothing shares a base", () => {
    expect(groupVariables(items("a", "b"))).toEqual([{ base: null, items: items("a", "b") }]);
    expect(groupVariables([])).toEqual([]);
  });
});

describe("matchesVariable", () => {
  it("matches a part of the name or the title, ignoring case", () => {
    const item = { name: "soilMoist_ps", title: "Soil moisture (mm)" };
    expect(matchesVariable(item, "SOIL")).toBe(true);
    expect(matchesVariable(item, "moisture")).toBe(true);
    expect(matchesVariable(item, "_ps")).toBe(true);
    expect(matchesVariable(item, "runoff")).toBe(false);
    expect(matchesVariable(item, "  ")).toBe(true);
  });
});

describe("corner cases: the 54 output variables of a WBM v3 snapshot", () => {
  const V3 = [
    "runoff", "runoff_ps", "runoff_pu", "runoff_pr", "runoff_pg", "irrRunoff", "glMelt", "discharge", "discharge_ps",
    "discharge_pu", "discharge_pr", "soilMoist", "soilMoist_ps", "soilMoist_pg", "soilMoist_pr", "soilMoist_pu",
    "grdWater", "grndWater_ps", "grndWater_pu", "grndWater_pr", "grndWater_pg", "irrigationGross", "GrossIrr_ps",
    "GrossIrr_pu", "GrossIrr_pr", "GrossIrr_pg", "irrigationFlow", "IrrFlow_mm_ps", "IrrFlow_mm_pg", "IrrFlow_mm_pr",
    "IrrFlow_mm_pu", "irrigationGrwt", "IrrGrwt_mm_ps", "IrrGrwt_mm_pg", "IrrGrwt_mm_pr", "IrrGrwt_mm_pu",
    "irrigationExtra", "etIrrCrops", "etIrrCrops_mm_ps", "etIrrCrops_mm_pg", "etIrrCrops_mm_pr", "etIrrCrops_mm_pu",
    "runoff_pst", "runoff_irr", "runoff_rlt", "discharge_pst", "discharge_irr", "discharge_rlt", "grndWater_pst",
    "grndWater_irr", "grndWater_rlt", "dischMsk", "runoffMsk", "grndWtMsk",
  ];

  it("loses no variable to grouping, and tolerates an empty list, duplicates and an empty name", () => {
    const groups = groupVariables(items(...V3));
    expect(groups.flatMap((g) => g.items).map((i) => i.name).sort()).toEqual([...V3].sort());
    expect(groups.find((g) => g.base === "runoff")!.items).toHaveLength(8);
    // a name that differs only in case is another base
    expect(groups.find((g) => g.base === "IrrFlow")!.items).toHaveLength(4);
    // singles follow the groups, in the order they were given
    expect(groups[groups.length - 1].base).toBeNull();
    expect(groups[groups.length - 1].items.map((i) => i.name).slice(0, 3)).toEqual(["irrRunoff", "glMelt", "grdWater"]);
    expect(groupVariables([])).toEqual([]);
    expect(groupVariables(items("a_1", "a_2", "")).map((g) => g.base)).toEqual(["a", null]);
    expect(groupVariables(items("x_1", "x_1")).map((g) => g.items.length)).toEqual([2]);
  });
});
