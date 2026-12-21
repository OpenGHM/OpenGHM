import { describe, expect, it } from "vitest";
import type { CheckFinding } from "@/lib/jobs/types";
import { essentials } from "@/lib/workspace/essentials";

const need = (...paths: string[]): CheckFinding => ({ rule: "required_input", level: "error", message: "Choose one.", paths });
const period = (rule: string): CheckFinding => ({ rule, level: "error", message: "Period.", paths: ["MT_Code_Name.Run_Start"] });
const doneIds = (errors: CheckFinding[], variables: string[] = ["discharge"]) =>
  essentials({ errors, variables }).items.filter((i) => i.done).map((i) => i.id);

describe("essentials", () => {
  it("lists seven in order, with the rows revealSetting finds them by", () => {
    const { items } = essentials({ errors: [], variables: [] });
    expect(items.map((i) => [i.id, i.label, i.rowId])).toEqual([
      ["region", "region", "Network"],
      ["precipitation", "precipitation", "MT_Precip.Primary"],
      ["air-temperature", "air temperature", "MT_airT.Primary"],
      ["run-period", "run period", "period"],
      ["soil-water", "soil water", "soilAWCapacity"],
      ["rooting-depth", "rooting depth", "rootingDepth"],
      ["output-variables", "output variables", "variables"],
    ]);
  });

  it("is all done with no findings and some variables", () => {
    const result = essentials({ errors: [], variables: ["discharge"] });
    expect(result.left).toBe(0);
    expect(result.next).toBeNull();
  });

  it.each([
    ["Network", "region"],
    ["MT_Precip.Primary", "precipitation"],
    ["soilAWCapacity", "soil-water"],
    ["rootingDepth", "rooting-depth"],
  ])("%s missing leaves only %s", (path, id) => {
    const result = essentials({ errors: [need(path)], variables: ["discharge"] });
    expect(result.items.filter((i) => !i.done).map((i) => i.id)).toEqual([id]);
    expect(result.left).toBe(1);
    expect(result.next?.id).toBe(id);
  });

  it("reads each of the period's rules as the run period", () => {
    for (const rule of ["run_period_required", "run_start_not_aligned", "run_period_outside_forcing"]) {
      const result = essentials({ errors: [period(rule)], variables: ["discharge"] });
      expect(result.next?.id).toBe("run-period");
      expect(result.left).toBe(1);
    }
  });

  it("says a run period that is set but misaligned or outside the data needs fixing, not that it is missing", () => {
    expect(essentials({ errors: [period("run_period_required")], variables: ["discharge"] }).next?.label).toBe("run period");
    for (const rule of ["run_start_not_aligned", "run_period_outside_forcing"]) {
      expect(essentials({ errors: [period(rule)], variables: ["discharge"] }).next?.label).toBe("run period (needs fixing)");
    }
  });

  it("is one essential for the air temperature in the min-max form, whichever half is missing", () => {
    for (const path of ["MT_airT.airTmin", "MT_airT.airTmax"]) {
      const result = essentials({ errors: [need(path)], variables: ["discharge"] });
      expect(result.left).toBe(1);
      expect(result.next).toMatchObject({ id: "air-temperature", rowId: path });
    }
    const both = essentials({ errors: [need("MT_airT.airTmin"), need("MT_airT.airTmax")], variables: ["discharge"] });
    expect(both.left).toBe(1);
  });

  it("takes the mean's row when no air temperature is chosen", () => {
    expect(essentials({ errors: [need("MT_airT.Primary")], variables: ["x"] }).next?.rowId).toBe("MT_airT.Primary");
  });

  it("wants at least one output variable", () => {
    expect(doneIds([], [])).not.toContain("output-variables");
    expect(doneIds([], ["runoff"])).toContain("output-variables");
  });

  it("ignores findings that are no essential's and other rules on an essential's key", () => {
    const other: CheckFinding = { rule: "dataset_file_coverage", level: "error", message: "x", paths: ["MT_Precip.Primary"] };
    expect(essentials({ errors: [other, need("Spinup.Loops")], variables: ["x"] }).left).toBe(0);
  });

  it("makes next the first one left, in order, and counts all the ones left", () => {
    const result = essentials({
      errors: [need("rootingDepth", "MT_Precip.Primary"), period("run_period_required")],
      variables: [],
    });
    expect(result.left).toBe(4);
    expect(result.next?.id).toBe("precipitation");
    const later = essentials({ errors: [need("rootingDepth")], variables: [] });
    expect(later.next?.id).toBe("rooting-depth");
    expect(later.items.filter((i) => !i.done).map((i) => i.id)).toEqual(["rooting-depth", "output-variables"]);
  });
});
