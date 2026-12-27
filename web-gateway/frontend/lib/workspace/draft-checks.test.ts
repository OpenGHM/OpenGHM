import { describe, expect, it } from "vitest";
import type { CheckFinding } from "@/lib/jobs/types";
import { checkField, checkProblems, customAnchor, customStep, dateMessages, readableCoverage, withoutRepeats } from "./draft-checks";
import { fakeModelParameters, fakeParamField } from "./fixtures";
import { allFields, changedPaths, type ModelParameters } from "./model-parameters";

/** A tree whose top-level groups are steps and whose fields are the given init key paths (ADR 0052). */
const treeOf = (steps: Record<string, string[]>): ModelParameters => ({
  code_version: "23.9.0",
  groups: Object.entries(steps).map(([key, paths]) => ({
    kind: "group" as const,
    key,
    label: key,
    doc: null,
    tier: "basic" as const,
    children: paths.map((path) => fakeParamField(path, { key: path })),
  })),
});
const TREE = treeOf({
  region_period: ["Network", "Spinup.Start", "Spinup.End"],
  climate: ["MT_Precip.Primary"],
  land: ["wbmParam.alpha"],
  outputs: ["Runoff_mask.attFile", "Runoff_mask.maskFile"],
});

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
      { field: "end", step: "when", message: "ends late" },
      { field: "variables", step: "outputs", message: "needs a block" },
      { step: "region_period", message: "no network" },
    ]);
  });

  it("sends a model parameter problem to the step of the tree group that holds the key", () => {
    expect(
      checkProblems(
        [finding(["Spinup.Start"], "s"), finding(["MT_Precip.Primary"], "p"), finding(["wbmParam.alpha"], "a")],
        { "Spinup.Start": "2000-01-01", "MT_Precip.Primary": "x", "wbmParam.alpha": "1" },
        TREE
      )
    ).toEqual([
      { field: "custom", step: "when", label: "Spin-up", message: "s" },
      { field: "custom", step: "climate", message: "p" },
      { field: "custom", step: "land", message: "a" },
    ]);
  });

  it("files a dataset that does not cover the spin-up under the spin-up, in When", () => {
    const glacier = finding(["Glaciers.glMelt", "Spinup.End", "Glaciers.glVolume"], "g");
    expect(checkProblems([glacier], { "Spinup.Start": "2013-01-01", "Spinup.End": "2013-12-31" }, TREE)).toEqual([
      { field: "custom", step: "when", label: "Spin-up", message: "g" },
    ]);
    // a key the draft changed itself is what the finding is about
    expect(checkProblems([glacier], { "Spinup.End": "2013-12-31", "Glaciers.glMelt": "x" }, TREE)[0].label).toBeUndefined();
  });

  it("names the key a refusal of the parameters is about, so two refused keys can be told apart", () => {
    const refused = (path: string, message: string): CheckFinding => ({ rule: "invalid_custom_params", level: "error", message, paths: [path] });
    const tree = treeOf({ land: ["wbmParam.alpha", "Spinup.Loops"] });
    const problems = checkProblems(
      [refused("wbmParam.alpha", "Must be between 0 and 1."), refused("Spinup.Loops", "Use a whole number."), refused("wbmParam.other", "Must be between 0 and 1.")],
      { "wbmParam.alpha": "7", "Spinup.Loops": "3.5", "wbmParam.other": "9" },
      tree
    );
    // a field of the tree by its label (the fixture's is its key), a key it lacks by the key
    expect(problems.map((p) => p.label)).toEqual(["wbmParam.alpha", "Spinup.Loops", "wbmParam.other"]);
    // a rule's own finding says what it is about itself
    expect(checkProblems([finding(["wbmParam.alpha"], "x")], { "wbmParam.alpha": "7" }, tree)[0].label).toBeUndefined();
  });

  it("links a required input a code basis lacks to the step of its key, with or without the tree", () => {
    const required = (paths: string[]): CheckFinding => ({ rule: "required_input", level: "error", message: "m", paths });
    expect(
      checkProblems(
        [required(["Network"]), required(["MT_Precip.Primary"]), required(["MT_airT.Primary"]), required(["soilAWCapacity"]), required(["rootingDepth"])],
        null
      ).map((p) => p.step)
    ).toEqual(["region_period", "climate", "climate", "land", "land"]);
    expect(checkProblems([required(["MT_Precip.Primary"])], null, TREE)[0].step).toBe("climate");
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
  it("is the first step for a key the tree does not place, and without a key or a tree", () => {
    expect(customStep(["wbmParam.beta"], TREE)).toBe("land");
    expect(customStep([], TREE)).toBe("land");
    expect(customStep(["MT_Windy.Primary"], null)).toBe("land");
  });

  it("is Region and period for a spin-up or run-period key, with or without the tree", () => {
    expect(customStep(["Spinup.Loops"], null)).toBe("region_period");
    expect(customStep(["MT_Code_Name.Calendar"], null)).toBe("region_period");
    expect(customStep(["wbmParam.alpha", "Spinup.End"], TREE)).toBe("land");
    expect(customStep(["Spinup.End"], TREE)).toBe("region_period");
  });

  it("is the top-level group of the tree that holds the key", () => {
    expect(customStep(["MT_Precip.Primary"], TREE)).toBe("climate");
    expect(customStep(["wbmParam.alpha"], TREE)).toBe("land");
    expect(customStep(["Network"], TREE)).toBe("region_period");
    expect(customStep(["Runoff_mask.attFile"], TREE)).toBe("outputs");
    expect(customStep(["Runoff_mask.maskFile"], TREE)).toBe("outputs");
  });

  it("knows the river network and the inputs a code basis must choose without the tree", () => {
    expect(customStep(["Network"], null)).toBe("region_period");
    expect(customStep(["MT_Precip.Primary"], null)).toBe("climate");
    expect(customStep(["rootingDepth"], null)).toBe("land");
  });

  it("is decided by the first key the tree places", () => {
    expect(customStep(["wbmParam.beta", "MT_Precip.Primary", "Spinup.Start"], TREE)).toBe("climate");
  });
});

describe("customAnchor", () => {
  /** Land holds a coefficient and a process with a setting; Water use holds a plain parameter. */
  const tree = (): ModelParameters => {
    const base = treeOf({ land: ["Glaciers.melt"], water_use: ["wbmParam.irrGm"] });
    const land = base.groups[0];
    if (land.kind !== "group") throw new Error("group");
    land.children = [
      fakeParamField("wbmParam.alpha", { key: "alpha", calibration: [1, 20] }),
      fakeParamField("Impervious.x", { key: "x" }),
    ].slice(0, 1);
    land.children.push({
      kind: "module",
      key: "glaciers",
      name: "Glaciers",
      doc: null,
      tier: "basic",
      path: "Glaciers",
      state: "on",
      switch_off: true,
      children: [fakeParamField("Glaciers.melt", { key: "melt" })],
    });
    return base;
  };

  it("sends a process's key to Processes, a coefficient or a parameter of the process groups to Model parameters", () => {
    expect(customAnchor(["Glaciers.melt"], tree())).toBe("rivers_groundwater");
    expect(customAnchor(["Glaciers"], tree())).toBe("rivers_groundwater");
    expect(customAnchor(["wbmParam.alpha"], tree())).toBe("parameters");
    expect(customAnchor(["wbmParam.irrGm"], tree())).toBe("parameters");
  });

  it("is customStep for any other key, and for no tree", () => {
    expect(customAnchor(["Spinup.Start"], tree())).toBe("when");
    expect(customAnchor(["Network"], null)).toBe("region_period");
    expect(customAnchor(["MT_Windy.Primary"], null)).toBe("land");
    expect(customAnchor([], tree())).toBe("land");
  });

  it("takes the first key the page places, as customStep does", () => {
    expect(customAnchor(["Spinup.Start", "wbmParam.alpha"], tree())).toBe("when");
    expect(customAnchor(["wbmParam.alpha", "Spinup.Start"], tree())).toBe("parameters");
  });

  it("is where a problem's Fix link goes", () => {
    const problems = checkProblems([finding(["wbmParam.alpha"])], null, tree());
    expect(problems[0].step).toBe("parameters");
    expect(customStep(["wbmParam.alpha"], tree())).toBe("land");
  });
});

describe("withoutRepeats", () => {
  const own = { field: "variables" as const, step: "outputs" as const, message: "Choose at least one output variable." };

  it("lists a problem the client and the checks both say once", () => {
    const checked = [{ ...own }, { step: "land" as const, message: "Something else." }];
    expect(withoutRepeats([own], checked)).toEqual([own, { step: "land", message: "Something else." }]);
  });

  it("keeps two problems of one field that say the same words about different keys", () => {
    const a = { field: "custom" as const, step: "parameters" as const, label: "Alpha", message: "Must be between 0 and 1." };
    const b = { ...a, label: "Beta" };
    expect(withoutRepeats([], [a, b])).toEqual([a, b]);
    expect(withoutRepeats([a], [a, b])).toEqual([a, b]);
  });

  it("lists an empty output list once when the sides word it differently", () => {
    const monthly = { ...own, message: "Keep at least one output variable daily: WBM needs one in its main list." };
    expect(withoutRepeats([monthly], [{ ...own }])).toEqual([monthly]);
    expect(withoutRepeats([own], [{ ...monthly }])).toEqual([own]);
  });

  it("keeps a problem of the same field that says something else", () => {
    const other = { ...own, message: "Output variables must be names." };
    expect(withoutRepeats([own], [other])).toEqual([own, other]);
  });
});

describe("readableCoverage", () => {
  const tree = fakeModelParameters();
  const RAW =
    "The dataset glacier_RDI40_6min_1981_m read by Glaciers.glMelt has no file for 1981-01-01: " +
    "/wbm/data/glaciers/glacier_RDI40_6min_1981_m.nc is not in the snapshot's model inputs. Its files run up to 1980-12-31.";

  it("names the dataset by what its field holds, with no container path and no dataset code", () => {
    expect(readableCoverage(RAW, tree)).toBe("Glacier melt has no file for 1981-01-01. Its files run up to 1980-12-31.");
    const gaps = "The dataset g read by Glaciers.glMelt has no data for 2013-01-01: its files cover 1980 and 2000–2009.";
    expect(readableCoverage(gaps, tree)).toBe("Glacier melt has no data for 2013-01-01. Its files cover 1980 and 2000–2009.");
  });

  it("names a dataset field by the subcategory of its datasets when they have one, as its row does", () => {
    const named = structuredClone(tree);
    const field = allFields(named.groups).find((f) => f.path === "Glaciers.glMelt")!;
    field.candidates = [{ ...(field.candidates?.[0] ?? ({ value: "x", label: "x", disabled: null } as never)), subcategory: "Glacier runoff" }];
    expect(readableCoverage(RAW, named)).toBe("Glacier runoff has no file for 1981-01-01. Its files run up to 1980-12-31.");
  });

  it("says a date the dataset does not cover and what it covers, and the first file WBM needs", () => {
    expect(
      readableCoverage("The dataset g read by Glaciers.glMelt has no data for 1975-01-01: it covers Jan 1980 \u2013 Dec 2012.", tree)
    ).toBe("Glacier melt has no data for 1975-01-01. It covers Jan 1980 \u2013 Dec 2012.");
    expect(
      readableCoverage(
        "The dataset g read by Glaciers.glMelt has no file at its Start_Date (1980-01-01): WBM opens /wbm/x.nc when it starts, to read the grid, and it is not in the snapshot's model inputs.",
        tree
      )
    ).toBe("Glacier melt has no file at its start (1980-01-01), and WBM opens it to read the grid.");
  });

  it("leaves another message, and a key the tree does not have, as the dataset's code", () => {
    expect(readableCoverage("Output_vars is empty.", tree)).toBe("Output_vars is empty.");
    expect(readableCoverage(RAW.replace("Glaciers.glMelt", "Nope.key"), tree)).toMatch(/^The dataset glacier_RDI40_6min_1981_m has no file for 1981-01-01\./);
  });

  it("says each dataset of a message that joins several", () => {
    const joined =
      "The dataset merra2_prectotcorr_d read by Glaciers.glMelt has no data for 2025-01-01: it covers 1 Jan 1980 \u2013 31 Dec 2024. " +
      "The dataset merra2_t2m_d read by Nope.key has no data for 2025-01-01: it covers 1 Jan 1980 \u2013 31 Dec 2024.";
    expect(readableCoverage(joined, tree)).toBe(
      "Glacier melt has no data for 2025-01-01. It covers 1 Jan 1980 \u2013 31 Dec 2024. " +
        "The dataset merra2_t2m_d has no data for 2025-01-01. It covers 1 Jan 1980 \u2013 31 Dec 2024."
    );
  });

  it("is said in the date fields and the submit problems, one sentence for each dataset", () => {
    const two = [finding(["MT_Code_Name.Run_Start"], RAW), finding(["MT_Code_Name.Run_Start"], RAW.replace("glMelt", "glRatio"))];
    const text = dateMessages(two, tree).start!;
    expect(text).not.toContain("/wbm/");
    expect(text).toContain("Glacier melt has no file for 1981-01-01. Its files run up to 1980-12-31.");
    expect(checkProblems([finding(["MT_Code_Name.Run_Start"], RAW)], null, tree)[0]!.message).not.toContain("/wbm/");
  });
});
