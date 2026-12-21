import { describe, expect, it } from "vitest";
import type { CheckFinding } from "@/lib/jobs/types";
import { sectionBadges } from "@/lib/workspace/section-badges";
import { fakeIrrigationTree, fakeModelParameters, fakeParamField } from "@/lib/workspace/fixtures";

const finding = (rule: string, paths: string[]): CheckFinding => ({ rule, level: "error", message: "m", paths });
const base = { tree: null, custom: null, errors: [], isCode: false, cores: null } as const;

describe("sectionBadges", () => {
  it("has none for a draft with nothing to say", () => {
    expect(sectionBadges(base)).toEqual({});
  });

  it("says 1 changed on When for a run period that differs from the snapshot's, not for a code draft", () => {
    expect(sectionBadges({ ...base, periodChanged: true }).when).toEqual({ text: "1 changed", tone: "info" });
    expect(sectionBadges({ ...base, isCode: true, periodChanged: true }).when).toBeUndefined();
  });

  it("says how many cores the run asks for on Compute, in the singular for one", () => {
    expect(sectionBadges({ ...base, cores: 1 }).compute).toEqual({ text: "1 core", tone: "info" });
    expect(sectionBadges({ ...base, cores: 8 }).compute).toEqual({ text: "8 cores", tone: "info" });
  });

  it("counts the processes that are on in Processes, and none when none are", () => {
    const tree = fakeIrrigationTree();
    expect(sectionBadges({ ...base, tree }).processes).toBeUndefined();
    // a module the snapshot has off is on once the draft sets its key
    expect(sectionBadges({ ...base, tree, custom: { Irrigation: "1" } }).processes).toEqual({ text: "1 on", tone: "info" });
  });

  it("counts the processes that are on wherever the tree puts them, glaciers under Land among them", () => {
    const tree = fakeModelParameters();
    expect(sectionBadges({ ...base, tree }).processes).toEqual({ text: "1 on", tone: "info" });
    expect(sectionBadges({ ...base, tree, custom: { Glaciers: "" } }).processes).toBeUndefined();
  });

  it("counts the processes an output variable turns on too, as many as the Processes section lists", () => {
    const tree = {
      ...fakeModelParameters(),
      derived_modules: [{ key: "water_age", name: "Water age", doc: null, on_if: { output_match: "^streamAge$" } }],
    };
    expect(sectionBadges({ ...base, tree }).processes).toEqual({ text: "1 on", tone: "info" });
    expect(sectionBadges({ ...base, tree, variables: ["streamAge"] }).processes).toEqual({ text: "2 on", tone: "info" });
  });

  it("marks the routing method the draft changes on Where and when, and says nothing of it from a code version", () => {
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
          children: [fakeParamField("Routing.method", { key: "method", type: "enum" })],
        },
      ],
    });
    expect(sectionBadges({ ...base, tree, custom: { "Routing.method": "Muskingum" } }).where).toEqual({
      text: "1 changed",
      tone: "info",
    });
    expect(sectionBadges({ ...base, tree, custom: { "Routing.method": "Muskingum" } }).processes).toEqual({
      text: "1 on",
      tone: "info",
    });
    expect(sectionBadges({ ...base, tree, isCode: true, custom: { "Routing.method": "Muskingum" } }).where).toBeUndefined();
  });

  it("counts the coefficients and parameters the draft changes on Model parameters, and the keys a code draft sets", () => {
    const tree = fakeModelParameters();
    expect(sectionBadges({ ...base, tree }).parameters).toBeUndefined();
    expect(sectionBadges({ ...base, tree, custom: { "wbmParam.alpha": "7" } }).parameters).toEqual({
      text: "1 changed",
      tone: "info",
    });
    expect(sectionBadges({ ...base, tree, isCode: true, custom: { "wbmParam.alpha": "7" } }).parameters).toEqual({
      text: "1 set",
      tone: "info",
    });
    // a key of a process or of a section is not a parameter
    expect(sectionBadges({ ...base, tree, custom: { "Spinup.Loops": "2", "Glaciers.glMelt": "x" } }).parameters).toBeUndefined();
  });

  it("flags Model parameters for a problem in a coefficient, and counts what a code basis lacks there", () => {
    expect(sectionBadges({ ...base, problemSteps: ["parameters"] }).parameters).toEqual({ text: "Fix", tone: "attention" });
    const tree = fakeModelParameters();
    const badges = sectionBadges({ ...base, tree, isCode: true, errors: [finding("required_input", ["wbmParam.alpha"])] });
    expect(badges.parameters).toEqual({ text: "1 left", tone: "attention" });
  });

  it("counts the inputs a code-basis draft still lacks, by the section of their key", () => {
    const errors = [
      finding("required_input", ["Network"]),
      finding("required_input", ["Network"]),
      finding("required_input", ["MT_Precip.Primary"]),
      finding("something_else", ["Network"]),
    ];
    const badges = sectionBadges({ ...base, isCode: true, errors });
    expect(badges.where).toEqual({ text: "2 left", tone: "attention" });
    expect(badges.land).toBeUndefined();
  });

  it("counts an unsettled run period under When", () => {
    const badges = sectionBadges({ ...base, isCode: true, errors: [finding("run_period_required", ["MT_Code_Name.Run_Start"])] });
    expect(badges.when).toEqual({ text: "1 left", tone: "attention" });
  });

  it("says nothing of missing inputs for a draft that is not from a WBM code version", () => {
    expect(sectionBadges({ ...base, errors: [finding("required_input", ["Network"])] }).where).toBeUndefined();
  });

  it("flags a section that holds a problem the client knows of, but never over its 'N left'", () => {
    const flagged = sectionBadges({ ...base, problemSteps: ["outputs", "water_use"], cores: 4 });
    expect(flagged.outputs).toEqual({ text: "Fix", tone: "attention" });
    expect(flagged.processes).toEqual({ text: "Fix", tone: "attention" });
    expect(flagged.compute).toEqual({ text: "4 cores", tone: "info" });
    const left = sectionBadges({
      ...base,
      isCode: true,
      errors: [finding("required_input", ["Network"])],
      problemSteps: ["region_period"],
    });
    expect(left.where?.text).toBe("1 left");
  });

  it("puts a problem in Compute in place of the cores", () => {
    expect(sectionBadges({ ...base, problemSteps: ["review"], cores: 4 }).compute).toEqual({ text: "Fix", tone: "attention" });
  });
});
