import { describe, expect, it } from "vitest";
import { fakeDataset } from "@/lib/workspace/fixtures";
import {
  DRAFT_FIELDS,
  DRAFT_STEPS,
  TREE_STEPS,
  neighbours,
  newCodeStepHref,
  newCodeWizardPath,
  newFromBasis,
  FIELD_LABELS,
  FIRST_STEP,
  FIELD_STEP,
  START_STEP_LABEL,
  STEP_LABELS,
  isLegacyStep,
  newStepHref,
  newWizardPath,
  parseNewStep,
  parseStep,
  reproduceName,
  REPRODUCE_NAME_MAX,
  recommendedComputeFor,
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
    expect(START_STEP_LABEL).toBe("Start from");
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

describe("parseStep", () => {
  it.each(DRAFT_STEPS)("reads %s", (step) => {
    expect(parseStep(step)).toBe(step);
  });

  it("reads the retired steps as the steps that took over", () => {
    expect(parseStep("period")).toBe("region_period");
    expect(parseStep("data")).toBe("region_period");
    expect(parseStep("model")).toBe("land");
    expect(parseStep("run")).toBe("land");
    expect(parseStep("output")).toBe("outputs");
    expect(parseStep(["run", "review"])).toBe("land");
    for (const old of ["period", "data", "model", "output", "run"]) expect(isLegacyStep(old)).toBe(true);
    expect(isLegacyStep(["run"])).toBe(true);
    expect(isLegacyStep("land")).toBe(false);
    expect(isLegacyStep("review")).toBe(false);
    expect(isLegacyStep("outputs")).toBe(false);
    expect(isLegacyStep(null)).toBe(false);
  });

  it("opens at Review when the step is missing or not one of ours", () => {
    for (const raw of [undefined, null, "", "start", "Model", "model ", "../x"]) {
      expect(parseStep(raw)).toBe("review");
    }
  });

  it("reads the first of a repeated key", () => {
    expect(parseStep(["outputs", "review"])).toBe("outputs");
    expect(parseStep(["data", "model"])).toBe("region_period");
    expect(parseStep(["nope", "model"])).toBe("review");
    expect(parseStep([])).toBe("review");
  });
});

describe("stepHref", () => {
  it("names the draft and the step", () => {
    expect(stepHref("abc-123", "outputs")).toBe("/workspace/abc-123?step=outputs");
  });

  it("round-trips through parseStep", () => {
    for (const step of DRAFT_STEPS) {
      const raw = new URL(stepHref("x", step), "http://h").searchParams.get("step");
      expect(parseStep(raw)).toBe(step);
    }
  });

  it("encodes an id that is not a plain path segment", () => {
    expect(stepHref("a/b?c", "land")).toBe("/workspace/a%2Fb%3Fc?step=land");
  });
});

describe("parseStep with a fallback", () => {
  it("opens a new snapshot draft at Region and period when the step is missing or not one of ours", () => {
    for (const raw of [undefined, null, "", "start", "../x", []]) {
      expect(parseStep(raw, FIRST_STEP)).toBe("region_period");
    }
  });

  it("still reads a step that is named", () => {
    expect(parseStep("review", "region_period")).toBe("review");
    expect(parseStep("outputs", "review")).toBe("outputs");
    expect(parseStep("run", "review")).toBe("land");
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

  it("round-trips through parseStep", () => {
    for (const step of DRAFT_STEPS) {
      const raw = new URL(newStepHref("x", step), "http://h").searchParams.get("step");
      expect(parseStep(raw, FIRST_STEP)).toBe(step);
    }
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
      expect(DRAFT_STEPS).toContain(FIELD_STEP[field]);
      expect(FIELD_LABELS[field].length).toBeGreaterThan(0);
    }
  });

  it("are edited where the wizard puts them", () => {
    expect(FIELD_STEP).toEqual({
      start: "region_period",
      end: "region_period",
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

describe("Reproduce", () => {
  it("is what a new draft opens at without a step, and is read from ?step=reproduce", () => {
    expect(parseNewStep(undefined)).toBe("reproduce");
    expect(parseNewStep("bogus")).toBe("reproduce");
    expect(parseNewStep("reproduce")).toBe("reproduce");
    expect(parseNewStep("outputs")).toBe("outputs");
    expect(parseNewStep("output")).toBe("outputs");
    expect(parseNewStep("run")).toBe("land");
    expect(newStepHref("snap-1", "reproduce")).toBe("/workspace/new/snap-1?step=reproduce");
  });

  it("is not a step of a stored draft", () => {
    expect(parseStep("reproduce")).toBe("review");
    expect(DRAFT_STEPS).not.toContain("reproduce");
  });

  it("names the draft Reproduce and the title, cut at a word to the limit with an ellipsis", () => {
    expect(reproduceName(" Colorado 2000 ")).toBe("Reproduce Colorado 2000");
    const long = reproduceName("word ".repeat(60));
    expect(long.length).toBeLessThanOrEqual(REPRODUCE_NAME_MAX);
    expect(long.endsWith("word…")).toBe(true);
  });
});

describe("the order of the steps", () => {
  it("is the same for a snapshot basis and a code basis: Region and period first, Review last", () => {
    expect(DRAFT_STEPS[0]).toBe("region_period");
    expect(DRAFT_STEPS.at(-1)).toBe("review");
  });

  it("gives each step's neighbours", () => {
    expect(neighbours("region_period")).toEqual({ back: null, next: "climate" });
    expect(neighbours("climate")).toEqual({ back: "region_period", next: "land" });
    expect(neighbours("outputs")).toEqual({ back: "water_use", next: "review" });
    expect(neighbours("review")).toEqual({ back: "outputs", next: null });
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
