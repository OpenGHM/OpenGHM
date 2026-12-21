import { describe, expect, it } from "vitest";
import { STEP_ROWS, hasRows, rowLeads, summarizeFields, fieldsProblem, spinupOrderProblem } from "@/lib/workspace/setting-rows";
import { DRAFT_STEPS } from "@/lib/workspace/draft-wizard";

describe("the rows of a section (ADR 0054)", () => {
  it("are for the sections that have rows (phase two's three, and Outputs), and only those steps", () => {
    expect(Object.keys(STEP_ROWS).sort()).toEqual(["climate", "land", "outputs", "region_period"]);
    for (const step of Object.keys(STEP_ROWS)) expect(DRAFT_STEPS as readonly string[]).toContain(step);
    expect(hasRows("climate")).toBe(true);
    expect(hasRows("outputs")).toBe(true);
    expect(hasRows("rivers_groundwater")).toBe(false);
  });

  it("name each row once", () => {
    for (const rows of Object.values(STEP_ROWS)) {
      const keys = rows.map((r) => (r.kind === "dataset" || r.kind === "choice" ? r.path : r.kind === "fields" ? r.id : `${r.kind}:${r.id}`));
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it("say which forms of a block the rows draw themselves", () => {
    expect([...rowLeads("climate")]).toEqual(["air_temp"]);
    expect([...rowLeads("land")]).toEqual(["soil_water"]);
    expect([...rowLeads("region_period")]).toEqual([]);
    expect([...rowLeads("outputs")]).toEqual([]);
  });
});

describe("the spin-up as one line", () => {
  const read = (values: Record<string, string>) => (path: string) => values[path] ?? null;

  it("says no spin-up for no loops, and for none that is a number", () => {
    expect(summarizeFields("spinup", read({})).value).toBe("No spin-up");
    expect(summarizeFields("spinup", read({ "Spinup.Loops": "0" })).value).toBe("No spin-up");
    expect(summarizeFields("spinup", read({ "Spinup.Loops": "x" })).value).toBe("No spin-up");
  });

  it("does not call a negative number of loops no spin-up: it is invalid", () => {
    expect(fieldsProblem("Spinup.Loops", "-1")).toMatch(/cannot be negative/);
    expect(fieldsProblem("Spinup.Loops", "0")).toBeNull();
    expect(fieldsProblem("Spinup.Loops", "50")).toBeNull();
    expect(fieldsProblem("Spinup.Loops", "51")).toMatch(/At most 50 spin-up loops/);
    expect(fieldsProblem("Spinup.Loops", "99999999999")).toMatch(/At most 50/);
    expect(fieldsProblem("Spinup.Loops", " 3 ")).toBeNull();
    // an emptied box is no count, not "no spin-up"
    expect(fieldsProblem("Spinup.Loops", "")).toMatch(/Enter the number of spin-up loops/);
    expect(fieldsProblem("Spinup.Loops", "  ")).toMatch(/Enter the number/);
    expect(fieldsProblem("Spinup.Loops", null)).toBeNull();
    expect(fieldsProblem("Spinup.Start", "-1")).toBeNull();
    expect(summarizeFields("spinup", read({ "Spinup.Loops": "-1" })).value).toBe("Invalid number of loops");
  });

  it("says the loops and the years they run over", () => {
    expect(summarizeFields("spinup", read({ "Spinup.Loops": "1", "Spinup.Start": "2000-01-01", "Spinup.End": "2000-12-31" })).value).toBe("1 loop over 2000");
    expect(summarizeFields("spinup", read({ "Spinup.Loops": "10", "Spinup.Start": "1990-01-01", "Spinup.End": "1995-12-31" })).value).toBe("10 loops over 1990–1995");
    expect(summarizeFields("spinup", read({ "Spinup.Loops": "2", "Spinup.Start": "1990-01-01" })).value).toBe("2 loops");
  });
});

describe("spinupOrderProblem", () => {
  const read = (v: Record<string, string>) => (path: string) => v[path] ?? null;
  it("refuses a spin-up that starts after it ends, only while it has loops", () => {
    const dates = { "Spinup.Start": "2003-01-01", "Spinup.End": "2000-12-31" };
    expect(spinupOrderProblem(read({ "Spinup.Loops": "10", ...dates }))).toMatch(/ends before it starts/);
    expect(spinupOrderProblem(read({ "Spinup.Loops": "0", ...dates }))).toBeNull();
    expect(spinupOrderProblem(read({ "Spinup.Loops": "10", "Spinup.Start": "2000-01-01", "Spinup.End": "2000-12-31" }))).toBeNull();
    expect(spinupOrderProblem(read({ "Spinup.Loops": "10", "Spinup.Start": "2003-01-01" }))).toBeNull();
  });
});
