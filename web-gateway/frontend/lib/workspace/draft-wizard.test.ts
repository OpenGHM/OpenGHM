import { describe, expect, it } from "vitest";
import { fakeDataset } from "@/lib/workspace/fixtures";
import {
  DRAFT_FIELDS,
  DRAFT_STEPS,
  TREE_STEPS,
  SETTINGS_SECTIONS,
  newCodeStepHref,
  newCodeWizardPath,
  newFromBasis,
  FIELD_LABELS,
  describeWithheld,
  FIRST_STEP,
  FIELD_STEP,
  STEP_LABELS,
  isLegacyStep,
  newStepHref,
  newWizardPath,
  parseAnchor,
  recommendedComputeFor,
  sectionElementId,
  sectionOfStep,
  stepHref,
} from "@/lib/workspace/draft-wizard";

describe("the steps", () => {
  it("are the tree's groups, in that order, then review, with the words a person reads", () => {
    expect(DRAFT_STEPS).toEqual([
      "region_period",
      "climate",
      "land",
      "rivers_groundwater",
      "water_use",
      "outputs",
      "review",
    ]);
    expect(TREE_STEPS).toEqual(DRAFT_STEPS.filter((s) => s !== "review"));
    expect(FIRST_STEP).toBe("region_period");
    expect(STEP_LABELS).toEqual({
      region_period: "Region and period",
      climate: "Climate",
      land: "Land surface and soil",
      rivers_groundwater: "Rivers, lakes and groundwater",
      water_use: "Water use",
      outputs: "Outputs",
      review: "Review",
    });
  });
});

describe("parseAnchor", () => {
  it.each(DRAFT_STEPS)("reads %s", (step) => {
    expect(parseAnchor(step)).toBe(step);
  });

  it("reads the retired steps as the steps that took over", () => {
    expect(parseAnchor("period")).toBe("region_period");
    expect(parseAnchor("data")).toBe("region_period");
    expect(parseAnchor("model")).toBe("land");
    expect(parseAnchor("run")).toBe("land");
    expect(parseAnchor("output")).toBe("outputs");
    expect(parseAnchor(["run", "review"])).toBe("land");
    for (const old of ["period", "data", "model", "output", "run", "reproduce"]) expect(isLegacyStep(old)).toBe(true);
    expect(isLegacyStep(["run"])).toBe(true);
    expect(isLegacyStep("land")).toBe(false);
    expect(isLegacyStep("review")).toBe(false);
    expect(isLegacyStep("outputs")).toBe(false);
    expect(isLegacyStep(null)).toBe(false);
  });

  it("opens at the top when the step is missing, not one of ours, or the retired Reproduce screen", () => {
    for (const raw of [undefined, null, "", "start", "Model", "model ", "../x", "reproduce", []]) {
      expect(parseAnchor(raw)).toBeNull();
    }
  });

  it("reads the first of a repeated key", () => {
    expect(parseAnchor(["outputs", "review"])).toBe("outputs");
    expect(parseAnchor(["data", "model"])).toBe("region_period");
    expect(parseAnchor(["nope", "model"])).toBeNull();
  });
});

describe("stepHref", () => {
  it("names the draft and the step", () => {
    expect(stepHref("abc-123", "outputs")).toBe("/workspace/abc-123?step=outputs");
  });

  it("round-trips through parseAnchor", () => {
    for (const step of DRAFT_STEPS) {
      const raw = new URL(stepHref("x", step), "http://h").searchParams.get("step");
      expect(parseAnchor(raw)).toBe(step);
    }
  });

  it("has no query for the top of the page", () => {
    expect(stepHref("abc-123", null)).toBe("/workspace/abc-123");
  });

  it("encodes an id that is not a plain path segment", () => {
    expect(stepHref("a/b?c", "land")).toBe("/workspace/a%2Fb%3Fc?step=land");
  });
});

describe("newStepHref", () => {
  it("names the snapshot and the step, under /workspace/new", () => {
    expect(newStepHref("snap-1", "land")).toBe("/workspace/new/snap-1?step=land");
    expect(newStepHref("snap-1", "review")).toBe("/workspace/new/snap-1?step=review");
  });

  it("encodes an id that is not a plain path segment, as the page's own path does", () => {
    expect(newStepHref("a/b?c", "outputs")).toBe("/workspace/new/a%2Fb%3Fc?step=outputs");
    expect(newWizardPath("a/b?c")).toBe("/workspace/new/a%2Fb%3Fc");
  });

  it("round-trips through parseAnchor, and has no query for the top of the page", () => {
    for (const step of DRAFT_STEPS) {
      const raw = new URL(newStepHref("x", step), "http://h").searchParams.get("step");
      expect(parseAnchor(raw)).toBe(step);
    }
    expect(newStepHref("snap-1", null)).toBe("/workspace/new/snap-1");
    expect(newCodeStepHref("wbm", "23.9.0", null)).toBe("/workspace/new/code/wbm/23.9.0");
  });
});

describe("recommendedComputeFor", () => {
  it("is the snapshot's own recommendation", () => {
    expect(recommendedComputeFor(fakeDataset())).toEqual({ cores: 16, walltime: "15:00" });
  });

  it("is null when the snapshot is not known", () => {
    expect(recommendedComputeFor(null)).toBeNull();
  });
});

describe("the fields", () => {
  it("each belong to a step and have a label", () => {
    for (const field of DRAFT_FIELDS) {
      expect([...DRAFT_STEPS, "when"]).toContain(FIELD_STEP[field]);
      expect(FIELD_LABELS[field].length).toBeGreaterThan(0);
    }
  });

  it("are edited where the wizard puts them", () => {
    expect(FIELD_STEP).toEqual({
      start: "when",
      end: "when",
      modelInput: "review",
      custom: "land",
      spatial: "region_period",
      variables: "outputs",
      postProcessing: "outputs",
      cores: "review",
      name: "review",
      description: "review",
    });
  });
});

describe("the sections of the settings page", () => {
  it("are Where, Climate, When, Land surface and soil, Processes, Model parameters, Outputs and Compute, in that order", () => {
    expect(SETTINGS_SECTIONS.map((s) => s.label)).toEqual([
      "Where",
      "Climate",
      "When",
      "Land surface and soil",
      "Processes",
      "Model parameters",
      "Outputs",
      "Compute",
    ]);
  });

  it("name what their link opens: a step, and for Model parameters the anchor that is no step", () => {
    expect(SETTINGS_SECTIONS.map((s) => s.anchor)).toEqual([
      "region_period",
      "climate",
      "when",
      "land",
      "rivers_groundwater",
      "parameters",
      "outputs",
      "review",
    ]);
    expect(sectionOfStep("parameters")).toBe("parameters");
    expect(parseAnchor("parameters")).toBe("parameters");
    expect(stepHref("job-1", "parameters")).toBe("/workspace/job-1?step=parameters");
  });

  it("hold every step once, in the steps' order: the two process groups share Processes, Review is Compute", () => {
    expect(SETTINGS_SECTIONS.flatMap((s) => s.steps)).toEqual([...DRAFT_STEPS]);
    expect(sectionOfStep("rivers_groundwater")).toBe("processes");
    expect(sectionOfStep("water_use")).toBe("processes");
    expect(sectionOfStep("review")).toBe("compute");
    expect(sectionOfStep("region_period")).toBe("where");
  });

  it("have an element id each", () => {
    expect(new Set(SETTINGS_SECTIONS.map((s) => sectionElementId(s.id))).size).toBe(SETTINGS_SECTIONS.length);
  });
});

describe("the order of the steps", () => {
  it("is the same for a snapshot basis and a code basis: Region and period first, Review last", () => {
    expect(DRAFT_STEPS[0]).toBe("region_period");
    expect(DRAFT_STEPS.at(-1)).toBe("review");
  });

  it("addresses an unsaved code draft by its version", () => {
    expect(newCodeStepHref("wbm", "23.9.0", "region_period")).toBe("/workspace/new/code/wbm/23.9.0?step=region_period");
    expect(newCodeWizardPath("wbm", "23.9.0")).toBe("/workspace/new/code/wbm/23.9.0");
  });

  it("starts a new draft from what a job started from", () => {
    expect(newFromBasis({ kind: "code", name: "wbm", version: "23.9.0" }).href).toBe(
      "/workspace/new/code/wbm/23.9.0?step=region_period"
    );
    expect(newFromBasis({ kind: "snapshot", id: "abc" }).href).toBe("/workspace/new/abc?step=region_period");
  });
});

describe("describeWithheld", () => {
  it("names the fields, and the model parameters that were left out by their labels", () => {
    expect(describeWithheld(["cores"])).toBe("These settings weren't saved: Cores.");
    expect(describeWithheld(["cores", "custom"], ["Irrigation.ExtraCoeff", "Irrigation.IrrSearchDist"], (k) => (k === "Irrigation.ExtraCoeff" ? "Withdrawal factor outside aquifers" : null))).toBe(
      "These settings weren't saved: Cores, Model parameters (Withdrawal factor outside aquifers, Irrigation.IrrSearchDist)."
    );
    expect(describeWithheld(["custom"])).toBe("These settings weren't saved: Model parameters.");
  });
});
