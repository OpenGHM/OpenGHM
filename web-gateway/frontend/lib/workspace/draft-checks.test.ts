import { describe, expect, it } from "vitest";
import type { CheckFinding } from "@/lib/jobs/types";
import { checkField, checkProblems, customStep, dateMessages } from "./draft-checks";
import { fakeChoiceTree, fakeFileTree, fakeModelParameters } from "./fixtures";
import { changedPaths } from "./model-parameters";

const finding = (paths: string[], message = "m"): CheckFinding => ({
  rule: "r",
  level: "error",
  message,
  paths,
});

describe("checkField", () => {
  it("is the run start or the run end when the rule concerns one", () => {
    expect(checkField(["MT_Precip.Primary", "MT_Code_Name.Run_End"], null)).toBe("end");
    expect(checkField(["MT_Code_Name.Run_Start"], null)).toBe("start");
    // the start comes first when both are concerned
    expect(checkField(["MT_Code_Name.Run_End", "MT_Code_Name.Run_Start"], null)).toBe("start");
  });

  it("is the output variables for a rule about the output list", () => {
    expect(checkField(["Output_vars", "Runoff_mask"], null)).toBe("variables");
  });

  it("is the model parameters for a spin-up date or a key the draft changed", () => {
    expect(checkField(["MT_Precip.Primary", "Spinup.Start"], null)).toBe("custom");
    expect(checkField(["Routing.method"], { "Routing.method": "Muskingum" })).toBe("custom");
  });

  it("is the model parameters for a field whose dataset the draft copies", () => {
    expect(checkField(["MT_Precip.Primary"], changedPaths({ custom_params: null, forks: [{ path: "MT_Precip.Primary", original: "/wbm/data/x.init", set: {} }] }))).toBe("custom");
    expect(checkField(["MT_Precip.Primary"], changedPaths({ custom_params: null }))).toBeUndefined();
  });

  it("is none for a rule about what only the snapshot's init says", () => {
    expect(checkField(["Routing.method"], null)).toBeUndefined();
    expect(checkField(["Network", "Routing"], { "wbmParam.alpha": "3" })).toBeUndefined();
    expect(checkField([], null)).toBeUndefined();
  });
});

describe("checkProblems", () => {
  it("makes a problem of each error, with the field and the step that mend it", () => {
    expect(
      checkProblems(
        [finding(["MT_Code_Name.Run_End"], "ends late"), finding(["Output_vars"], "needs a block"), finding(["Network"], "no network")],
        null
      )
    ).toEqual([
      { field: "end", step: "period", message: "ends late" },
      { field: "variables", step: "output", message: "needs a block" },
      { step: "data", message: "no network" },
    ]);
  });

  it("sends a model parameter problem to the step that holds the key: spin-up to Period, a dataset to Data", () => {
    const tree = fakeChoiceTree();
    expect(
      checkProblems(
        [finding(["Spinup.Start"], "s"), finding(["MT_Precip.Primary"], "p"), finding(["wbmParam.alpha"], "a")],
        { "Spinup.Start": "2000-01-01", "MT_Precip.Primary": "x", "wbmParam.alpha": "1" },
        tree
      )
    ).toEqual([
      { field: "custom", step: "period", message: "s" },
      { field: "custom", step: "data", message: "p" },
      { field: "custom", step: "model", message: "a" },
    ]);
  });

  it("makes none from no errors", () => {
    expect(checkProblems([], null)).toEqual([]);
  });
});

describe("dateMessages", () => {
  it("is the messages that concern each date, or null", () => {
    const out = dateMessages([
      finding(["MT_Code_Name.Run_End"], "ends late"),
      finding(["MT_Code_Name.Run_End", "MT_Code_Name.Run_Start"], "also starts early"),
      finding(["Output_vars"], "no date"),
    ]);
    expect(out).toEqual({ start: "also starts early", end: "ends late also starts early" });
    expect(dateMessages([])).toEqual({ start: null, end: null });
  });
});

describe("customStep", () => {
  it("is Model for a plain parameter, and without a key or a tree", () => {
    expect(customStep(["wbmParam.alpha"], fakeModelParameters())).toBe("model");
    expect(customStep([], fakeModelParameters())).toBe("model");
    expect(customStep(["MT_Precip.Primary"], null)).toBe("model");
  });

  it("is Period for a spin-up key, with or without the tree", () => {
    expect(customStep(["Spinup.Loops"], null)).toBe("period");
    expect(customStep(["wbmParam.alpha", "Spinup.End"], fakeModelParameters())).toBe("period");
  });

  it("is Data for a dataset the tree marks, a file field and the river network", () => {
    expect(customStep(["MT_Precip.Primary"], fakeChoiceTree())).toBe("data");
    expect(customStep(["Network"], null)).toBe("data");
    expect(customStep(["Network"], fakeFileTree())).toBe("data");
  });

  it("is Output for the aggregation polygons' pair", () => {
    expect(customStep(["Runoff_mask.attFile"], fakeFileTree())).toBe("output");
    expect(customStep(["Runoff_mask.maskFile"], null)).toBe("output");
  });

  it("is decided by the first key that is not a plain parameter", () => {
    expect(customStep(["wbmParam.alpha", "MT_Precip.Primary", "Spinup.Start"], fakeChoiceTree())).toBe("data");
  });
});
