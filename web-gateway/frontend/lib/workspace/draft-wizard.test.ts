import { describe, expect, it } from "vitest";
import { fakeDataset } from "@/lib/workspace/fixtures";
import {
  CODE_STEPS,
  DRAFT_FIELDS,
  DRAFT_STEPS,
  firstStepOf,
  neighbours,
  newCodeStepHref,
  newCodeWizardPath,
  newFromBasis,
  stepsOf,
  FIELD_LABELS,
  FIRST_STEP,
  FIELD_STEP,
  START_STEP_LABEL,
  STEP_LABELS,
  isRetiredStep,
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
  it("are period, data, model, output and review, in that order, with the words a person reads", () => {
    expect(DRAFT_STEPS).toEqual(["period", "data", "model", "output", "review"]);
    expect(FIRST_STEP).toBe("period");
    expect(START_STEP_LABEL).toBe("Start from");
    expect(STEP_LABELS).toEqual({
      period: "Period & spin-up",
      data: "Data",
      model: "Model",
      output: "Output",
      review: "Review & submit",
    });
  });
});

describe("parseStep", () => {
  it.each(["period", "data", "model", "output", "review"] as const)("reads %s", (step) => {
    expect(parseStep(step)).toBe(step);
  });

  it("reads the retired run step as Model, and model and data as the steps they now are", () => {
    expect(parseStep("run")).toBe("model");
    expect(parseStep(["run", "review"])).toBe("model");
    expect(isRetiredStep("run")).toBe(true);
    expect(isRetiredStep(["run"])).toBe(true);
    expect(isRetiredStep("model")).toBe(false);
    expect(isRetiredStep("data")).toBe(false);
    expect(isRetiredStep(null)).toBe(false);
  });

  it("opens at Review when the step is missing or not one of ours", () => {
    for (const raw of [undefined, null, "", "start", "Model", "model ", "../x"]) {
      expect(parseStep(raw)).toBe("review");
    }
  });

  it("reads the first of a repeated key", () => {
    expect(parseStep(["output", "review"])).toBe("output");
    expect(parseStep(["data", "model"])).toBe("data");
    expect(parseStep(["nope", "model"])).toBe("review");
    expect(parseStep([])).toBe("review");
  });
});

describe("stepHref", () => {
  it("names the draft and the step", () => {
    expect(stepHref("abc-123", "output")).toBe("/workspace/abc-123?step=output");
  });

  it("points a caller that still says run at Model", () => {
    expect(stepHref("abc-123", "run")).toBe("/workspace/abc-123?step=model");
  });

  it("round-trips through parseStep", () => {
    for (const step of DRAFT_STEPS) {
      const raw = new URL(stepHref("x", step), "http://h").searchParams.get("step");
      expect(parseStep(raw)).toBe(step);
    }
  });

  it("encodes an id that is not a plain path segment", () => {
    expect(stepHref("a/b?c", "model")).toBe("/workspace/a%2Fb%3Fc?step=model");
  });
});

describe("parseStep with a fallback", () => {
  it("opens a new snapshot draft at Period & spin-up when the step is missing or not one of ours", () => {
    for (const raw of [undefined, null, "", "start", "../x", []]) {
      expect(parseStep(raw, FIRST_STEP)).toBe("period");
    }
  });

  it("still reads a step that is named", () => {
    expect(parseStep("review", "period")).toBe("review");
    expect(parseStep("output", "review")).toBe("output");
    expect(parseStep("run", "review")).toBe("model");
  });
});

describe("newStepHref", () => {
  it("names the snapshot and the step, under /workspace/new", () => {
    expect(newStepHref("snap-1", "model")).toBe("/workspace/new/snap-1?step=model");
    expect(newStepHref("snap-1", "review")).toBe("/workspace/new/snap-1?step=review");
  });

  it("encodes an id that is not a plain path segment, as the page's own path does", () => {
    expect(newStepHref("a/b?c", "output")).toBe("/workspace/new/a%2Fb%3Fc?step=output");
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
      start: "period",
      end: "period",
      modelInput: "data",
      custom: "model",
      spatial: "model",
      variables: "output",
      postProcessing: "output",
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
    expect(parseNewStep("output")).toBe("output");
    expect(parseNewStep("run")).toBe("model");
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

describe("the order of the steps by basis", () => {
  it("is Period first for a snapshot basis and Data first for a code basis, Review last in both", () => {
    expect(stepsOf(false)).toEqual(["period", "data", "model", "output", "review"]);
    expect(stepsOf(true)).toEqual(["data", "period", "model", "output", "review"]);
    expect(firstStepOf(false)).toBe("period");
    expect(firstStepOf(true)).toBe("data");
  });

  it("gives each step's neighbours in its basis's order", () => {
    expect(neighbours(true, "data")).toEqual({ back: null, next: "period" });
    expect(neighbours(true, "period")).toEqual({ back: "data", next: "model" });
    expect(neighbours(false, "period")).toEqual({ back: null, next: "data" });
    expect(neighbours(false, "data")).toEqual({ back: "period", next: "model" });
    expect(neighbours(true, "review")).toEqual({ back: "output", next: null });
  });

  it("has the same five steps, so ?step= reads the same words", () => {
    expect([...CODE_STEPS].sort()).toEqual([...DRAFT_STEPS].sort());
  });

  it("addresses an unsaved code draft by its version", () => {
    expect(newCodeStepHref("wbm", "23.9.0", "data")).toBe("/workspace/new/code/wbm/23.9.0?step=data");
    expect(newCodeWizardPath("wbm", "23.9.0")).toBe("/workspace/new/code/wbm/23.9.0");
  });

  it("starts a new draft from what a job started from", () => {
    expect(newFromBasis({ kind: "code", name: "wbm", version: "23.9.0" }).href).toBe("/workspace/new/code/wbm/23.9.0?step=data");
    expect(newFromBasis({ kind: "snapshot", id: "abc" }).href).toBe("/workspace/new/abc?step=period");
  });
});
