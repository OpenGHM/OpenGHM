import { describe, expect, it } from "vitest";
import { describeRunPeriodLimits, endYearOptions, RUN_DATES_UNCHECKED, startYearOptions } from "@/lib/jobs/run-period";
import type { Dataset } from "@/lib/repository/types";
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

describe("corner cases: a run period inside a snapshot that starts and ends mid-year", () => {
  const snapshot = (over: Partial<Dataset> = {}, start = "2000-03-15", end = "2009-06-30") => {
    const d = fakeDataset({ runStartAlignment: "year", ...over });
    d.simulation.temporalCoverage = { start, end };
    return d;
  };

  it("offers the snapshot's own edges for the cut-short first and last year, and honours the aggregation year", () => {
    const d = snapshot();
    const cov = d.simulation.temporalCoverage;
    const starts = startYearOptions(d, cov, "2009-06-30");
    expect(starts[0]).toEqual({ value: "2000-03-15", year: 2000 });
    expect(starts[1]).toEqual({ value: "2001-01-01", year: 2001 });
    expect(starts).toHaveLength(10);
    const ends = endYearOptions(d, cov, "2000-03-15");
    expect(ends[0]).toEqual({ value: "2000-12-31", year: 2000 });
    expect(ends[ends.length - 1]).toEqual({ value: "2009-06-30", year: 2009 });
    // a window year of 2005: no start after it, and no end before its December 31
    const w = snapshot({ aggregationStartYear: 2005 });
    expect(startYearOptions(w, cov, "2009-06-30").map((o) => o.year)).toEqual([2000, 2001, 2002, 2003, 2004, 2005]);
    expect(endYearOptions(w, cov, "2000-03-15").map((o) => o.year)).toEqual([2005, 2006, 2007, 2008, 2009]);
    // one year, cut short on both sides: one option each, the snapshot's own dates
    const one = snapshot({}, "2004-02-29", "2004-11-30");
    expect(startYearOptions(one, one.simulation.temporalCoverage, "2004-11-30")).toEqual([{ value: "2004-02-29", year: 2004 }]);
    expect(endYearOptions(one, one.simulation.temporalCoverage, "2004-02-29")).toEqual([{ value: "2004-11-30", year: 2004 }]);
    // a coverage that is not two real dates, and no snapshot, offer nothing
    expect(startYearOptions(d, { start: "2000-02-30", end: "2001-01-01" }, "2001-01-01")).toEqual([]);
    expect(endYearOptions(null, null, "2001-01-01")).toEqual([]);
  });
});
