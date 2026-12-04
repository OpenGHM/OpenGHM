import { describe, expect, it } from "vitest";
import { describeRunPeriodLimits, RUN_DATES_UNCHECKED } from "@/lib/jobs/run-period";
import { fakeDataset } from "@/lib/workspace/fixtures";

describe("what the run period's drawer says by itself", () => {
  it("says nothing when the model's rules were read, whatever they are", () => {
    for (const runStartAlignment of ["year", "month", "none"] as const) {
      expect(describeRunPeriodLimits(fakeDataset({ runStartAlignment, aggregationStartYear: 2001 }))).toBeNull();
    }
  });

  it("says the rules could not be read, when they could not", () => {
    const line = describeRunPeriodLimits(fakeDataset({ runStartAlignment: null }));
    expect(line).toBe(RUN_DATES_UNCHECKED.charAt(0).toUpperCase() + RUN_DATES_UNCHECKED.slice(1));
    expect(line).toMatch(/^Couldn't read the model's date rules just now/);
    expect(describeRunPeriodLimits(fakeDataset({ runStartAlignment: undefined }))).toBe(line);
  });

  it("says nothing without a snapshot", () => {
    expect(describeRunPeriodLimits(null)).toBeNull();
  });
});
