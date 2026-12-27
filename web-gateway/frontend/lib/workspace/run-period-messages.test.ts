import { describe, expect, it } from "vitest";
import { describeSpan, periodMessages, serverStartProblem } from "@/lib/workspace/run-period-messages";
import { fakeDataset } from "@/lib/workspace/fixtures";

describe("describeSpan", () => {
  it("says whole years, whole months and otherwise days", () => {
    expect(describeSpan("2000-01-01", "2001-12-31")).toBe("2 years");
    expect(describeSpan("2001-01-01", "2001-12-31")).toBe("1 year");
    expect(describeSpan("2001-01-01", "2001-03-31")).toBe("3 months");
    expect(describeSpan("2001-01-15", "2001-01-15")).toBe("1 day");
    expect(describeSpan("2001-01-15", "2001-02-03")).toBe("20 days");
  });

  it("says nothing for dates that are not a period", () => {
    expect(describeSpan("", "2001-01-01")).toBeNull();
    expect(describeSpan("2001-02-01", "2001-01-01")).toBeNull();
    expect(describeSpan("2001-02-31", "2001-03-01")).toBeNull();
  });
});

describe("periodMessages", () => {
  const dataset = fakeDataset({ runStartAlignment: "year" });
  const base = { dataset, start: "2001-01-01", end: "2001-12-31", startRefusal: null, serverErrors: {} };

  it("is clean for dates that break nothing", () => {
    expect(periodMessages(base)).toEqual({ start: null, end: null, suggestion: null });
  });

  it("says a start the rule forbids and names the one it would allow", () => {
    const messages = periodMessages({ ...base, start: "2001-03-15" });
    expect(messages.start).toContain("Start on January 1.");
    expect(messages.suggestion).toBe("2001-01-01");
  });

  it("says a date outside the period the run must lie in, before the checks are asked", () => {
    const climate = { ...base, dataset: null, coverage: { start: "1980-01-01", end: "2024-12-31" }, coverageOf: "the climate data" as const };
    expect(periodMessages({ ...climate, start: "1979-01-01" }).start).toBe("This is before the climate data begins, on 1980-01-01.");
    expect(periodMessages({ ...climate, end: "2025-06-30" }).end).toBe("This is after the climate data ends, on 2024-12-31.");
    expect(periodMessages({ ...climate, start: "1980-01-01", end: "2024-12-31" })).toEqual({ start: null, end: null, suggestion: null });
    // a snapshot's own period is where it ran, not a bound
    expect(periodMessages({ ...climate, coverageOf: "the snapshot", end: "2025-06-30" }).end).toBeNull();
  });

  it("says the start rule of a draft from a code version at once, with a start inside the climate data", () => {
    const code = { ...base, dataset: null, alignment: "year" as const, settled: false, coverage: { start: "2000-01-01", end: "2015-12-31" }, coverageOf: "the climate data" as const };
    expect(periodMessages({ ...code, start: "2000-02-01" })).toMatchObject({ start: "Start on January 1.", suggestion: "2000-01-01" });
    expect(periodMessages({ ...code, start: "2001-01-01" })).toEqual({ start: null, end: null, suggestion: null });
    expect(periodMessages({ ...code, alignment: null, start: "2000-02-01" }).start).toBeNull();
  });

  it("says a date that does not exist and an end before the start", () => {
    expect(periodMessages({ ...base, start: "" }).start).toBe("Pick a start date.");
    expect(periodMessages({ ...base, end: "" }).end).toBe("Pick an end date.");
    expect(periodMessages({ ...base, start: "2001-06-01", end: "2001-01-01" }).end).toBe("The end date is before the start date.");
  });

  it("shows what the server and the checks said only about the dates they saw (`settled`)", () => {
    const said = { serverErrors: { start: "Not a date.", end: "Too late." }, checks: { start: "Check start.", end: null } };
    expect(periodMessages({ ...base, ...said })).toMatchObject({ start: "Not a date.", end: "Too late." });
    expect(periodMessages({ ...base, ...said, settled: false })).toMatchObject({ start: null, end: null });
    expect(periodMessages({ ...base, serverErrors: {}, checks: said.checks }).start).toBe("Check start.");
  });

  it("drops the sentence the suggestion button says from the server's refusal", () => {
    const refusal = { message: "Runs start on January 1. Start on 2001-01-01 instead.", suggestion: "2001-01-01" };
    expect(serverStartProblem(refusal).message).toBe("Runs start on January 1.");
    expect(serverStartProblem({ message: "No.", suggestion: null }).message).toBe("No.");
  });
});
